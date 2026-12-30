import { makePdf, ONE_PAGE } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import {
  answerAbout,
  type AnswerOptions,
  authority,
  certify,
  clock,
  confirmDocument,
  forUses,
  listAt,
  listOf,
  may,
  moreAt,
  neverRevoked,
  type Owner,
  saidBefore,
  scope,
  unknownRule,
} from "../../fixtures/signatures/authority";
import type { PdfDocument } from "../document/document";
import { loadPdf } from "../document/load";
import { savePdf } from "../document/save";
import { saveSignedPdf } from "../document/save-signed";
import { PdfDict, PdfName, PdfStream } from "../syntax/values";
import { Asn1 } from "./asn1";
import type { Certificate } from "./certificate";
import {
  checkSignatures,
  type CheckSignaturesOptions,
  type SignatureCheck,
} from "./check-signatures";
import type { SendRequest } from "./online";
import { sign } from "./sign";
import { source } from "./web-crypto";

const NOW = new Date("2026-06-01");
const BEFORE = new Date("2026-05-01");
const LATER = new Date("2026-07-01");

const root = await certify("Root", { isAuthority: true });
const office = await certify("Office", { isAuthority: true, issuer: root });
const mali = await certify("Mali", { issuer: root });

const ANSWERS = "http://root.example/answers";
const LIST = "http://root.example/list.crl";
const more = moreAt({ answers: ANSWERS });
const lists = listAt(LIST);
/** Somebody whose certificate says where to ask */
const owner = await certify("Mali", { issuer: root, extensions: [may.sign, more, lists] });

const load = (): PdfDocument => loadPdf(makePdf({ objects: ONE_PAGE }));

interface Store {
  answers?: readonly Uint8Array[];
  lists?: readonly Uint8Array[];
}

/** Sign, put something into the file for those who check it, and check it */
async function check(
  owner: Owner,
  { answers = [], lists = [] }: Store = {},
  options: CheckSignaturesOptions & { between?: Owner[] } = {},
): Promise<SignatureCheck> {
  const { between = [], ...rest } = options;
  const certificates = [owner, ...between].map(({ certificate }) => certificate);
  const pdf = loadPdf(await sign(load(), { ...owner, certificates }));
  const add = (items: readonly Uint8Array[]) =>
    items.map(bytes => pdf.objects.add(new PdfStream(new PdfDict(), bytes)));

  pdf.catalog.set("DSS", new PdfDict({ OCSPs: add(answers), CRLs: add(lists) }));

  const [found] = await checkSignatures(savePdf(pdf), {
    ...{ trustedCertificates: [root.certificate], date: NOW },
    ...rest,
  });

  expect(found.problems).toEqual([]);
  expect(found.isTrusted).toBe(found.trustProblem === undefined);
  expect(found.trustProblem === "revoked").toBe(found.revocation === "revoked");
  expect(found.isTrusted && found.revocation === "unknown").toBe(
    rest.checkRevocation === false || rest.trustedCertificates?.[0] === owner.certificate,
  );

  return found;
}

/** Options for asking authorities */
const online = (fetch: SendRequest) => ({ checkRevocation: "online", fetch }) as const;

/** What a list or an answer says about a certificate */
const saying = async (store: Store, owner = mali, date = NOW): Promise<string> =>
  (await check(owner, store, { date })).revocation;

const about = async (options?: AnswerOptions): Promise<string> =>
  saying({ answers: [await answerAbout(mali.certificate, root, options)] });

describe("revoked certificates", () => {
  it("are found in answers of the authority", async () => {
    expect(await saying({})).toBe("unknown");
    expect(await about()).toBe("good");
    expect(await about({ hash: "SHA-256" })).toBe("good");
    expect(await about({ revoked: BEFORE })).toBe("revoked");
    // It was still fine when the document was signed
    expect(await about({ revoked: LATER, from: LATER })).toBe("good");
    // The authority does not know it
    expect(await about({ status: Uint8Array.of(0x82, 0) })).toBe("unknown");
    expect(await about({ extensions: [unknownRule] })).toBe("unknown");
    // Some programs only keep the part that is signed
    expect(
      await saying({
        answers: [
          Asn1.read(
            Asn1.read(await answerAbout(mali.certificate, root))
              .at(1)
              .at(0)
              .at(1).octets,
          ).bytes,
        ],
      }),
    ).toBe("good");
    // Others could make that up, but nobody would say that it was revoked
    expect(await about({ isOld: true })).toBe("unknown");
    expect(await about({ isOld: true, revoked: BEFORE })).toBe("revoked");
  });

  it("are found in lists of the authority", async () => {
    const list = async (...options: Parameters<typeof listOf>) =>
      saying({ lists: [await listOf(...options)] });

    expect(await list(root, [])).toBe("good");
    expect(await list(root, [[office.certificate, BEFORE]])).toBe("good");
    expect(
      await list(root, [
        [office.certificate, BEFORE],
        [mali.certificate, BEFORE],
      ]),
    ).toBe("revoked");
    expect(await list(root, [[mali.certificate, LATER]], { from: LATER })).toBe("good");
    expect(await list(root, [], { extensions: [unknownRule] })).toBe("unknown");
    // Another authority has another certificate with the same number
    expect(await list(office, [[mali.certificate, BEFORE]])).toBe("unknown");
    // An authority can have several names for a key
    expect(await list({ ...root, name: office.name }, [])).toBe("unknown");
  });

  it("need somebody who may say so", async () => {
    const stranger = await certify("Root", { isAuthority: true });
    const server = (
      extensions: readonly Uint8Array[],
      issuer = root,
      dates: { from?: Date; to?: Date } = {},
    ) => certify("Answers", { issuer, extensions, ...dates });
    const forAnswers = [may.sign, forUses("1.3.6.1.5.5.7.3.9")];

    expect(await about({ by: await server(forAnswers) })).toBe("good");
    expect(await about({ by: stranger, revoked: BEFORE })).toBe("unknown");
    expect(await about({ by: await server([may.sign]) })).toBe("unknown");
    expect(await about({ by: await server(forAnswers, stranger) })).toBe("unknown");
    expect(await about({ by: await server(forAnswers, root, { to: BEFORE }) })).toBe("unknown");
    expect(await about({ by: await server(forAnswers, root, { from: LATER }) })).toBe("unknown");
    expect(await about({ by: await server(forAnswers, { ...root, name: office.name }) })).toBe(
      "unknown",
    );
    expect(await saying({ lists: [await listOf(root, [], { by: stranger })] })).toBe("unknown");
  });

  it("are not those of others with the same number", async () => {
    const answerFor = async (issuer: Owner) =>
      saying({ answers: [await answerAbout(mali.certificate, issuer, { by: root })] });

    expect(await answerFor(root)).toBe("good");
    // Servers can answer for several authorities, which can have the same name or the same key
    expect(await answerFor({ ...root, name: office.name })).toBe("unknown");
    expect(await answerFor({ ...root, certificate: office.certificate })).toBe("unknown");
  });

  it("are not in lists of those that make none", async () => {
    const issuer = await certify("Root", {
      isAuthority: true,
      extensions: [authority(), may.onlyVouch],
    });
    const person = await certify("Mali", { issuer });
    const found = async (...revoked: [Certificate, Date][]) => {
      const trustedCertificates = [issuer.certificate];
      const list = await listOf(issuer, revoked);

      return (await check(person, { lists: [list] }, { trustedCertificates })).revocation;
    };

    expect(await found()).toBe("unknown");
    // Nobody would say that without a reason
    expect(await found([person.certificate, BEFORE])).toBe("revoked");
  });

  it("are known only for a time", async () => {
    const [monday, wednesday, friday] = ["2026-06-01", "2026-06-03", "2026-06-05"].map(
      day => new Date(day),
    );
    const at = (date: Date, store: Store) => saying(store, mali, date);
    const answers = [await answerAbout(mali.certificate, root, { from: wednesday })];
    const lists = [await listOf(root, [], { from: monday, until: wednesday })];

    // Whoever is fine on Wednesday was fine on Monday
    expect(await at(monday, { answers })).toBe("good");
    expect(await at(friday, { answers })).toBe("unknown");
    // Clocks differ, and some servers do not say how long it is true
    expect(await at(new Date(+wednesday + 60_000), { answers })).toBe("good");
    expect(await at(wednesday, { lists })).toBe("good");
    expect(await at(friday, { lists })).toBe("unknown");

    // The last one counts, wherever it is
    const revoked = [await answerAbout(mali.certificate, root, { revoked: monday, from: friday })];
    const sameDay = await answerAbout(mali.certificate, root, { from: friday });

    expect(await at(friday, { lists, answers: revoked })).toBe("revoked");
    expect(await at(friday, { lists, answers: [...revoked, ...answers] })).toBe("revoked");
    expect(await at(friday, { answers: [...revoked, sameDay] })).toBe("revoked");
    expect(await at(friday, { answers: [sameDay, ...revoked] })).toBe("revoked");
  });

  it("are not in lists anymore after they have expired", async () => {
    const person = await certify("Mali", { issuer: root, to: new Date("2026-06-15") });
    const from = LATER;

    expect(await saying({ lists: [await listOf(root, [], { from })] }, person)).toBe("unknown");
    expect(await saying({ lists: [await listOf(root, [])] }, person)).toBe("good");
  });

  it("can be in one of several lists", async () => {
    const [first, second] = ["http://root.example/1.crl", "http://root.example/2.crl"];
    const person = await certify("Mali", { issuer: root, extensions: [may.sign, listAt(first)] });
    const inList = async (
      extension: Uint8Array,
      revoked: readonly [typeof person.certificate, Date][] = [],
      who = person,
    ) => saying({ lists: [await listOf(root, revoked, { extensions: [extension] })] }, who);

    expect(await inList(scope(first))).toBe("good");
    expect(await inList(scope(second))).toBe("unknown");
    expect(await inList(scope(first), [], mali)).toBe("unknown");
    // For people, for authorities, for some reasons, of several authorities, and for something else
    expect(await inList(scope(undefined, 1))).toBe("good");
    expect(await inList(scope(undefined, 2))).toBe("unknown");
    expect(await inList(scope(undefined, 3))).toBe("unknown");
    expect(await inList(scope(undefined, 3), [[person.certificate, BEFORE]])).toBe("revoked");
    expect(await inList(scope(undefined, 4), [[person.certificate, BEFORE]])).toBe("unknown");
    expect(await inList(scope(undefined, 4))).toBe("unknown");
    expect(await inList(scope(undefined, 5))).toBe("unknown");
  });

  it("can be the one of an authority in between", async () => {
    const person = await certify("Mali", { issuer: office });
    const own = await answerAbout(person.certificate, office);
    const between = [office];
    const found = async (...answers: Uint8Array[]) =>
      (await check(person, { answers }, { between })).revocation;
    const inList = async (kind: number) => {
      const lists = [await listOf(root, [], { extensions: [scope(undefined, kind)] })];

      return (await check(person, { answers: [own], lists }, { between })).revocation;
    };

    expect(await found(own)).toBe("unknown");
    expect(await found(own, await answerAbout(office.certificate, root))).toBe("good");
    expect(await found(own, await answerAbout(office.certificate, root, { revoked: BEFORE }))).toBe(
      "revoked",
    );
    // Lists only for people, and only for authorities
    expect(await inList(1)).toBe("unknown");
    expect(await inList(2)).toBe("good");
  });

  it("do not matter for those that are too short-lived, and for those that you trust yourself", async () => {
    const person = await certify("Mali", { issuer: root, extensions: [may.sign, neverRevoked] });

    expect(await saying({}, person)).toBe("good");
    expect(
      await saying(
        { answers: [await answerAbout(person.certificate, root, { revoked: BEFORE })] },
        person,
      ),
    ).toBe("good");

    // Nobody can say it about this one, but the caller knows it
    const known = await check(mali, {}, { trustedCertificates: [mali.certificate] });

    expect(known.isTrusted).toBe(true);
    expect(known.revocation).toBe("unknown");
  });

  it("are looked for as the caller says", async () => {
    const revoked = [await answerAbout(owner.certificate, root, { revoked: BEFORE })];
    const problemWith = async (
      store: Store,
      checkRevocation?: CheckSignaturesOptions["checkRevocation"],
    ) => (await check(owner, store, { checkRevocation })).trustProblem;

    // What nobody knows is not trusted, also if nobody was asked
    expect(await problemWith({})).toBe("revocation-unknown");
    expect(await problemWith({}, "offline")).toBe("revocation-unknown");
    expect(await problemWith({ answers: revoked }, "offline")).toBe("revoked");
    // The authority of a company has nobody to ask
    expect(await problemWith({}, false)).toBeUndefined();
    expect(await problemWith({ answers: revoked }, false)).toBeUndefined();
  });

  it("matter for a server at the time of its timestamp", async () => {
    const extensions = [may.sign, forUses("1.3.6.1.5.5.7.3.8")];
    const server = await certify("Clock", { issuer: root, extensions });
    const person = await certify("Mali", { issuer: root, to: LATER });
    const inFile = async (...answers: Uint8Array[]) => {
      const pdf = load();
      const refs = answers.map(bytes => pdf.objects.add(new PdfStream(new PdfDict(), bytes)));

      pdf.catalog.set("DSS", new PdfDict({ OCSPs: refs }));

      const file = await sign(pdf, person, { timestamp: clock(server, NOW) });
      const [found] = await checkSignatures(file, {
        ...{ trustedCertificates: [root.certificate], date: new Date("2027-06-01") },
      });

      return [found.trustProblem, found.timestamp?.trustProblem, found.timestamp?.revocation];
    };
    const own = await answerAbout(person.certificate, root);
    const good = await answerAbout(server.certificate, root);
    const old = await answerAbout(server.certificate, root, { from: BEFORE });
    const revoked = await answerAbout(server.certificate, root, { revoked: LATER, from: LATER });

    // The answer was only for a day, but the timestamp is of that day. Otherwise, no file could be checked for years
    expect(await inFile(own, good)).toEqual([undefined, undefined, "good"]);
    expect(await inFile(own, old)).toEqual(["expired", "revocation-unknown", "unknown"]);
    // Whoever has stolen the key can make timestamps for any date
    expect(await inFile(own, good, revoked)).toEqual(["expired", "revoked", "revoked"]);
  });

  it("matter for a person now, if nobody has confirmed the date", async () => {
    // Whoever has stolen the key can say any date, and put an old answer into the file
    const pdf = load();
    const answer = await answerAbout(mali.certificate, root, { from: BEFORE });
    const answers = [pdf.objects.add(new PdfStream(new PdfDict(), answer))];

    pdf.catalog.set("DSS", new PdfDict({ OCSPs: answers }));

    const file = await sign(pdf, mali, { date: BEFORE });
    const [found] = await checkSignatures(file, {
      trustedCertificates: [root.certificate],
      date: NOW,
    });

    expect(found.date).toEqual(BEFORE);
    expect(found.trustProblem).toBe("revocation-unknown");
  });

  it("are found online after the timestamp was made", async () => {
    const extensions = [may.sign, forUses("1.3.6.1.5.5.7.3.8"), more];
    const server = await certify("Clock", { issuer: root, extensions });
    const attributes = [saidBefore({ answers: [await answerAbout(server.certificate, root)] })];
    const timestamp = clock(server, NOW, { attributes });
    const file = await sign(load(), mali, { timestamp });
    const revoked = await answerAbout(server.certificate, root, { revoked: LATER, from: LATER });
    const problemWith = async (checkRevocation: CheckSignaturesOptions["checkRevocation"]) => {
      const options = { trustedCertificates: [root.certificate], date: LATER, checkRevocation };
      const fetch = async () => new Response(source(revoked));

      return (await checkSignatures(file, { ...options, fetch }))[0].timestamp?.trustProblem;
    };

    expect(await problemWith("offline")).toBeUndefined();
    expect(await problemWith("online")).toBe("revoked");
  });

  it("are found in what other programs have signed with the document", async () => {
    const extensions = [may.sign, forUses("1.3.6.1.5.5.7.3.8")];
    const server = await certify("Clock", { issuer: root, extensions });
    const pdf = load();
    const attributes = [
      saidBefore({ answers: [await answerAbout(server.certificate, root)] }),
      saidBefore({ lists: [await listOf(root, [])] }),
    ];

    await saveSignedPdf(pdf, {
      size: 8000,
      entries: { Type: PdfName.of("DocTimeStamp"), SubFilter: PdfName.of("ETSI.RFC3161") },
      sign: data => confirmDocument(server, NOW, data, { attributes: attributes.slice(0, 1) }),
    });

    const [own] = await checkSignatures(savePdf(pdf), {
      trustedCertificates: [root.certificate],
      date: NOW,
    });
    const timestamp = clock(server, NOW, { attributes: attributes.slice(1) });
    const file = await sign(load(), mali, { timestamp });
    const [found] = await checkSignatures(file, {
      trustedCertificates: [root.certificate],
      date: NOW,
    });

    expect(own.revocation).toBe("good");
    // The list in the timestamp is for all of the authority
    expect([found.revocation, found.timestamp?.revocation]).toEqual(["good", "good"]);
  });

  it("do not matter if they are damaged", async () => {
    const [answer, list] = [await answerAbout(mali.certificate, root), await listOf(root, [])];
    const broken = [
      new Uint8Array(0),
      Uint8Array.of(0x30, 0),
      answer.subarray(0, 90),
      list.subarray(0, 90),
    ];

    expect(await saying({ answers: [...broken, list], lists: [...broken, answer] })).toBe(
      "unknown",
    );
    expect(await saying({ answers: [...broken, answer], lists: broken })).toBe("good");
  });

  it("count from the date on that the authority says", async () => {
    const server = await certify("Clock", {
      issuer: root,
      extensions: [may.sign, forUses("1.3.6.1.5.5.7.3.8"), neverRevoked],
    });
    const revoked = await answerAbout(owner.certificate, root, { revoked: NOW, from: LATER });
    const problemWith = async (timestamp?: Date) => {
      const file = await sign(load(), owner, {
        date: BEFORE,
        timestamp: timestamp && clock(server, timestamp),
      });
      const [found] = await checkSignatures(file, {
        ...{ trustedCertificates: [root.certificate], date: LATER },
        ...online(async () => new Response(source(revoked))),
      });

      return found.trustProblem;
    };

    expect(await problemWith(BEFORE)).toBeUndefined();
    expect(await problemWith(LATER)).toBe("revoked");
    // Whoever has stolen the key can say any date
    expect(await problemWith()).toBe("revoked");
  });
});

describe("asking authorities", () => {
  /** Answers requests, and remembers them */
  function serve(answers: Record<string, Uint8Array | number>): {
    asked: string[];
    send: SendRequest;
  } {
    const asked: string[] = [];

    return {
      asked,
      send: async request => {
        const answer = answers[request.url] ?? 404;

        asked.push(`${request.method} ${request.url}`);

        return typeof answer === "number"
          ? new Response("", { status: answer })
          : new Response(source(answer));
      },
    };
  }

  it("asks for one certificate first, and gets the list if that does not help", async () => {
    const good = await answerAbout(owner.certificate, root);
    const list = await listOf(root, [[owner.certificate, BEFORE]]);
    const first = serve({ [ANSWERS]: good, [LIST]: list });
    const second = serve({ [ANSWERS]: 500, [LIST]: list });
    const third = serve({ [ANSWERS]: await answerAbout(mali.certificate, root), [LIST]: 404 });

    expect((await check(owner, {}, online(first.send))).revocation).toBe("good");
    expect(first.asked).toEqual([`POST ${ANSWERS}`]);
    expect((await check(owner, {}, online(second.send))).revocation).toBe("revoked");
    expect(second.asked).toEqual([`POST ${ANSWERS}`, `GET ${LIST}`]);
    expect((await check(owner, {}, online(third.send))).revocation).toBe("unknown");
    expect(third.asked).toHaveLength(2);
  });

  it("uses fetch() if the caller has nothing else", async () => {
    const { asked, send } = serve({ [ANSWERS]: await answerAbout(owner.certificate, root) });
    const { fetch } = globalThis;

    globalThis.fetch = send as typeof fetch;

    try {
      expect((await check(owner, {}, { checkRevocation: "online" })).revocation).toBe("good");
      expect((await check(owner)).revocation).toBe("unknown");
    } finally {
      globalThis.fetch = fetch;
    }

    expect(asked).toEqual([`POST ${ANSWERS}`]);
  });

  it("sends a question that servers know", async () => {
    let type: string | null = null;
    let question = new Uint8Array(0);

    await check(
      owner,
      {},
      {
        checkRevocation: "online",
        fetch: async request => {
          if (request.method === "POST") {
            type = request.headers.get("Content-Type");
            question = new Uint8Array(await request.arrayBuffer());
          }

          return new Response("");
        },
      },
    );

    const id = Asn1.read(question).at(0).at(0).at(0).at(0);

    expect(type as unknown).toBe("application/ocsp-request");
    expect(id.at(0).at(0).oid).toBe("1.3.14.3.2.26");
    expect(id.at(3).bytes).toEqual(owner.certificate.serial);
  });

  it("does not ask if it knows that already, or if nobody could answer", async () => {
    const { asked, send } = serve({});
    const later = [await answerAbout(owner.certificate, root, { from: LATER })];
    const earlier = [await answerAbout(owner.certificate, root, { from: BEFORE, until: LATER })];

    const revoked = [await answerAbout(owner.certificate, root, { from: BEFORE, revoked: BEFORE })];

    await check(owner, { answers: later }, online(send));
    await check(owner, { answers: revoked }, online(send));
    await check(mali, {}, online(send));
    await check(owner, { answers: earlier });
    expect(asked).toEqual([]);

    // It could have been revoked in the meantime
    expect((await check(owner, { answers: earlier }, online(send))).revocation).toBe("good");
    expect(asked).toHaveLength(2);
  });

  // The addresses are in the file, and could be any in the network of a server that checks files of others
  it("asks only if somebody trusted has issued the certificate", async () => {
    const { asked, send } = serve({});
    const stranger = await certify("Root", { isAuthority: true });
    const other = await certify("Mali", { issuer: stranger, extensions: [may.sign, more, lists] });
    const expired = await certify("Mali", {
      ...{ issuer: root, to: BEFORE },
      extensions: [may.sign, more, lists],
    });

    expect((await check(other, {}, online(send))).trustProblem).toBe("unknown");
    expect((await check(expired, {}, online(send))).trustProblem).toBe("expired");
    expect(asked).toEqual([]);
  });

  it("asks only once about each certificate", async () => {
    const { asked, send } = serve({ [ANSWERS]: await answerAbout(owner.certificate, root) });
    const pdf = load();

    await sign(pdf, owner);

    const file = await sign(pdf, owner);
    const found = await checkSignatures(file, {
      ...{ trustedCertificates: [root.certificate], date: NOW },
      ...online(send),
    });

    expect(found.map(({ revocation }) => revocation)).toEqual(["good", "good"]);
    expect(asked).toHaveLength(1);
  });

  it("asks only over HTTP", async () => {
    const { asked, send } = serve({});
    const extensions = [may.sign, moreAt({ answers: "ldap://root.example" }), listAt("file:///x")];

    await check(await certify("Mali", { issuer: root, extensions }), {}, online(send));
    expect(asked).toEqual([]);
  });

  it("does not wait for the end of an answer that has none", async () => {
    const part = new Uint8Array(1 << 20);
    let count = 0;
    const send = async () =>
      new Response(
        new ReadableStream({
          pull: stream => {
            // Without a limit, it would end here
            if (++count > 1000) {
              stream.close();
            } else {
              stream.enqueue(part);
            }
          },
        }),
      );

    expect((await check(owner, {}, online(send))).revocation).toBe("unknown");
    // Both the answer and the list are given up
    expect(count).toBeLessThan(200);
  });

  it("does not mind errors of the network", async () => {
    const send = async () => {
      throw new TypeError("fetch failed");
    };

    expect((await check(owner, {}, online(send))).revocation).toBe("unknown");
  });
});
