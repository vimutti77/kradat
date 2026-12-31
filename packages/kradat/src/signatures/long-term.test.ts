import { makePdf, ONE_PAGE } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import {
  answerAbout,
  authority,
  type CertificateOptions,
  certify,
  clock,
  forUses,
  listAt,
  listOf,
  may,
  moreAt,
  neverRevoked,
  type Owner,
} from "../../fixtures/signatures/authority";
import type { PdfDocument } from "../document/document";
import { loadPdf } from "../document/load";
import { protectPdf } from "../document/protect";
import { savePdf } from "../document/save";
import { updateInfo } from "../document/update-info";
import { drawRectangle } from "../graphics/draw-shapes";
import { PdfError } from "../syntax/errors";
import { octetString, oid, sequence, setOf, tagged } from "./asn1";
import { type Certificate, isSameCertificate } from "./certificate";
import {
  checkSignatures,
  type CheckSignaturesOptions,
  type SignatureCheck,
} from "./check-signatures";
import { Id } from "./cms";
import { readStore } from "./document-store";
import {
  extendSignatures,
  type ExtendSignaturesOptions,
  type SignatureLevel,
  timestampPdf,
} from "./long-term";
import type { SendRequest } from "./online";
import { sign, type SignOptions } from "./sign";
import type { Signer } from "./signer";
import { source } from "./web-crypto";

const NOW = new Date("2026-06-01");
/** After the certificates of people and servers have expired */
const [IN_2029, IN_2040] = [new Date("2029-06-01"), new Date("2040-06-01")];

const at = (name: string) => ({
  answers: `http://${name}.example/answers`,
  issuer: `http://${name}.example/issuer`,
  list: `http://${name}.example/list`,
});

/** A certificate that says where to ask about it, and where that of its issuer is */
const make = (name: string, issuer: Owner, more: CertificateOptions = {}): Promise<Owner> => {
  const { answers, issuer: from } = at(name);

  return certify(name, {
    issuer,
    extensions: [may.sign, moreAt({ answers, issuer: from })],
    to: new Date("2028-01-01"),
    ...more,
  });
};

const root = await certify("root", { isAuthority: true });
const office = await certify("office", {
  issuer: root,
  extensions: [authority(), may.vouch, listAt(at("office").list)],
});
const mali = await make("mali", office);
const forTimestamps = [may.sign, forUses("1.3.6.1.5.5.7.3.8")];
const server = await make("server", root, {
  extensions: [...forTimestamps, moreAt({ answers: at("server").answers })],
});
const trustedCertificates = [root.certificate];

const load = (): PdfDocument => loadPdf(makePdf({ objects: ONE_PAGE }));

/** What authorities answer, if nothing else is said */
async function network(
  date: Date,
  changes: Record<string, Uint8Array | undefined> = {},
): Promise<{ send: SendRequest; asked: string[] }> {
  const asked: string[] = [];
  const until = new Date(+date + 86_400_000);
  const answers: Record<string, Uint8Array | undefined> = {
    [at("mali").answers]: await answerAbout(mali.certificate, office, { from: date, until }),
    [at("mali").issuer]: office.certificate.bytes,
    [at("office").list]: await listOf(root, [], { from: date, until }),
    [at("server").answers]: await answerAbout(server.certificate, root, { from: date, until }),
    ...changes,
  };

  return {
    asked,
    send: async request => {
      const answer = answers[request.url];

      asked.push(request.url);

      return answer ? new Response(source(answer)) : new Response("", { status: 404 });
    },
  };
}

const signer = { ...mali, certificates: [mali.certificate] };
/** The same with the one who vouches for Mali */
const complete = { ...mali, certificates: [mali, office].map(({ certificate }) => certificate) };
const timestamp = clock({ ...server, certificates: [server, root].map(o => o.certificate) }, NOW);

const signFor = async (
  level: SignatureLevel,
  send?: SendRequest,
  { by = signer, ...options }: SignOptions & { by?: Signer } = {},
): Promise<Uint8Array<ArrayBuffer>> =>
  sign(load(), by, { date: NOW, timestamp, level, fetch: send, ...options });

const problem = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    return error instanceof PdfError ? `${error.code}: ${error.message}` : String(error);
  }

  return "";
};

const check = (file: Uint8Array, options: CheckSignaturesOptions = {}): Promise<SignatureCheck[]> =>
  checkSignatures(file, { trustedCertificates, date: NOW, ...options });

describe("levels", () => {
  const levelsOf = async (options: SignOptions, date = NOW) => {
    const pdf = load();

    await sign(pdf, signer, { date: NOW, ...options });

    const store = readStore(pdf);
    const found = await check(savePdf(pdf), { date });

    return {
      hasEvidence: store.proofs.length > 0,
      types: found.map(({ type }): string => type),
      hasTimestamp: found[0].timestamp !== undefined,
      trusted: found.map(({ isTrusted }) => isTrusted),
    };
  };

  it("add up", async () => {
    const { send } = await network(NOW);
    const [none, one, two] = [{}, { timestamp }, { timestamp, fetch: send }];
    const plain = { hasEvidence: false, types: ["signature"], trusted: [false] };

    expect(await levelsOf(none)).toEqual({ ...plain, hasTimestamp: false });
    expect(await levelsOf({ ...none, level: "B-B" })).toEqual({ ...plain, hasTimestamp: false });
    expect(await levelsOf(one)).toEqual({ ...plain, hasTimestamp: true });
    expect(await levelsOf({ ...one, level: "B-T" })).toEqual({ ...plain, hasTimestamp: true });
    expect(await levelsOf({ ...two, level: "B-LT" })).toEqual({
      ...{ hasEvidence: true, types: ["signature"], hasTimestamp: true, trusted: [true] },
    });
    expect(await levelsOf({ ...two, level: "B-LTA" })).toEqual({
      ...{ hasEvidence: true, types: ["signature", "timestamp"], hasTimestamp: true },
      trusted: [true, true],
    });
  });

  it("have to fit the timestamp", async () => {
    const pdf = load();
    const attempt = (options: SignOptions) => problem(() => sign(pdf, signer, { ...options }));

    expect(await attempt({ level: "B-T" })).toContain("level B-T needs a timestamp");
    expect(await attempt({ level: "B-LTA" })).toContain("level B-LTA needs a timestamp");
    expect(await attempt({ level: "B-B", timestamp })).toContain(
      "level B-B cannot have a timestamp",
    );
    // Without types, it would be B-T, and somebody finds that out years later
    expect(await attempt({ level: "LTA" as SignatureLevel, timestamp })).toContain(
      'There is no level "LTA"',
    );
    expect(pdf.isSigned).toBe(false);
  });

  it("have a last timestamp that can be checked for years as well", async () => {
    const later = await certify("later", {
      issuer: root,
      extensions: [...forTimestamps, moreAt({ answers: at("later").answers })],
      to: new Date("2039-01-01"),
    });
    const { send } = await network(NOW, {
      [at("later").answers]: await answerAbout(later.certificate, root, { from: NOW }),
    });
    const servers = [server, later].map(({ certificate, ...owner }) =>
      clock({ ...owner, certificates: [certificate, root.certificate] }, NOW),
    );
    const file = await sign(load(), signer, {
      date: NOW,
      level: "B-LTA",
      fetch: send, // The second one is for the document
      timestamp: request => (servers.shift() ?? timestamp)(source(request)),
    });
    const found = await check(file, { date: IN_2029 });

    expect(servers).toEqual([]);
    expect(found.map(({ isTrusted, revocation }) => [isTrusted, revocation])).toEqual([
      [true, "good"],
      [true, "good"],
    ]);
    expect(found[0].laterChanges).toEqual([{ type: "timestamp", field: found[1].field }]);
    expect(found[1].laterChanges).toEqual([]);
  });

  it("tell if only the last timestamp is missing", async () => {
    const pdf = load();
    const { send } = await network(NOW);
    const sources = [timestamp];
    const attempt = () =>
      sign(pdf, signer, {
        date: NOW,
        level: "B-LTA",
        fetch: send,
        timestamp: async request => sources.pop()?.(request) ?? new Uint8Array(0),
      });

    // Nobody should sign it again then
    expect(await problem(attempt)).toBe(
      "network: The document is signed, but the timestamp for all of it is missing: " +
        "The timestamp server did not return a timestamp",
    );
    expect((await check(savePdf(pdf))).map(({ isTrusted }) => isTrusted)).toEqual([true]);
  });

  it("send all requests as the caller wants", async () => {
    const { send, asked } = await network(NOW);
    const url = "http://server.example/time";
    const viaServer: SendRequest = async request =>
      request.url === url
        ? new Response(source(await timestamp(new Uint8Array(await request.arrayBuffer()))))
        : send(request);
    const file = await sign(load(), signer, {
      date: NOW,
      level: "B-LTA",
      timestamp: url,
      fetch: viaServer,
    });

    expect((await check(file)).map(({ isTrusted }) => isTrusted)).toEqual([true, true]);
    // Mali, the office twice, and the server of both timestamps
    expect(asked).toHaveLength(5);
  });
});

describe("signing for a long term", () => {
  it("keeps certificates, and what authorities say about them", async () => {
    const { send, asked } = await network(NOW);
    const file = await signFor("B-LT", send);
    const { certificates, proofs } = readStore(loadPdf(file));
    const [found] = await check(file, { date: new Date("2027-12-01") });

    // The one of the office was not there, and was downloaded
    expect(certificates.map(({ name }) => name)).toEqual(["mali", "office", "server", "root"]);
    expect(proofs.map(({ kind }) => kind)).toEqual(["answer", "answer", "list"]);
    expect(asked).toHaveLength(4);
    expect(found.isTrusted).toBe(true);
    expect(found.revocation).toBe("good");
    // What was added is behind the signature
    expect(found.isIntact).toBe(true);
    expect(found.laterChanges).toEqual([]);
    expect(found.timestamp?.isTrusted).toBe(true);
  });

  it("stays the same document for what comes after it", async () => {
    const pdf = load();
    const { send } = await network(NOW);

    await sign(pdf, signer, { date: NOW, timestamp, level: "B-LT", fetch: send });
    updateInfo(pdf, { title: "Later" });

    const found = await check(
      await sign(pdf, signer, { date: NOW, timestamp, level: "B-LT", fetch: send }),
    );
    const { certificates, proofs } = readStore(pdf);

    expect(found.map(({ isTrusted, revocation }) => [isTrusted, revocation])).toEqual([
      [true, "good"],
      [true, "good"],
    ]);
    // Nothing is there twice
    expect(certificates).toHaveLength(4);
    expect(proofs).toHaveLength(3);
  });

  it("does not sign if something is missing", async () => {
    const pdf = load();
    const { list } = at("office");
    const { answers } = at("mali");
    const revoked = await answerAbout(mali.certificate, office, { revoked: NOW });
    const noUrls = await certify("mali", { issuer: root });
    const attempt = async (
      changes: Record<string, Uint8Array | undefined>,
      { by = signer, ...options }: SignOptions & { by?: Signer } = {},
    ) => {
      const { send } = await network(NOW, changes);

      return problem(() => sign(pdf, by, { timestamp, level: "B-LT", fetch: send, ...options }));
    };

    expect(await attempt({}, { timestamp: undefined })).toBe(
      "invalid-use: A signature of the level B-LT needs a timestamp",
    );
    expect(await attempt({ [answers]: undefined })).toBe(`network: ${answers} cannot be reached`);
    expect(await attempt({ [answers]: revoked })).toBe(
      'invalid-use: The certificate of "mali" was revoked',
    );
    expect(await attempt({ [list]: mali.certificate.bytes })).toContain(
      `network: ${list} did not return a trusted answer`,
    );
    // A list without anything in it
    expect(await attempt({ [list]: Uint8Array.of(0x30, 2, 0x30, 0) })).toContain("network: ");
    expect(await attempt({ [at("mali").issuer]: root.certificate.bytes })).toContain("network: ");
    expect(await attempt({}, { by: noUrls })).toContain('certificate of "root" is missing');
    expect(
      await attempt(
        {},
        { by: { ...noUrls, certificates: [noUrls, root].map(o => o.certificate) } },
      ),
    ).toContain("has no address to ask");
    expect(pdf.isSigned).toBe(false);
    expect(pdf.catalog.has("DSS")).toBe(false);
  });

  it("needs nothing about certificates that nobody revokes", async () => {
    const short = await certify("server", {
      issuer: root,
      extensions: [...forTimestamps, neverRevoked],
    });
    const certificates = [short.certificate, root.certificate];
    const { send, asked } = await network(NOW);
    const [found] = await check(
      await signFor("B-LT", send, { timestamp: clock({ ...short, certificates }, NOW) }),
    );

    expect(found.timestamp?.revocation).toBe("good");
    expect(asked).toHaveLength(3);
  });

  it("needs the certificate of the timestamp server", async () => {
    const { send } = await network(NOW);

    expect(
      await problem(() =>
        signFor("B-LT", send, { timestamp: clock(server, NOW, { isBare: true }) }),
      ),
    ).toBe("network: The timestamp server did not send its certificate");
  });

  it("finds the right one among similar issuers", async () => {
    const sameName = await certify("office", { issuer: root, isAuthority: true });
    const sameKey = await certify("other", { issuer: root, isAuthority: true, key: office.key });
    const { send } = await network(NOW);

    for (const other of [sameName, sameKey]) {
      const certificates = [mali, other, office].map(({ certificate }) => certificate);
      const file = await signFor("B-LT", send, { by: { ...mali, certificates } });

      expect(isSameCertificate(readStore(loadPdf(file)).certificates[1], office.certificate)).toBe(
        true,
      );
    }
  });

  it("does not go around in circles", async () => {
    const extensions = [authority(), may.vouch, neverRevoked];
    const first = await certify("first", { isAuthority: true });
    const second = await certify("second", { issuer: first, extensions });
    const again = await certify("first", { issuer: second, extensions, key: first.key });
    const own = await certify("mali", { issuer: second, extensions: [may.sign, neverRevoked] });
    const certificates = [own, second, again].map(({ certificate }) => certificate);
    const { send } = await network(NOW);

    expect(await problem(() => signFor("B-LT", send, { by: { ...own, certificates } }))).toBe(
      'invalid-use: The chain of certificates that confirm "mali" is too long',
    );
  });

  it("finds the issuer in a file with several certificates", async () => {
    // As it is in the files `.p7c` of authorities: a signature that nobody has made (RFC 5751, 3.7)
    const several = sequence(
      oid(Id.signedData),
      tagged(
        0,
        sequence(
          ...[octetString(new Uint8Array(1)), setOf(), sequence(oid(Id.data))],
          tagged(0, root.certificate.bytes, office.certificate.bytes),
          setOf(),
        ),
      ),
    );
    const { send } = await network(NOW, { [at("mali").issuer]: several });
    const [found] = await check(await signFor("B-LT", send));

    expect(found.revocation).toBe("good");
  });
});

describe("timestamps for documents", () => {
  it("confirm that a document was there", async () => {
    const pdf = load();
    const file = await timestampPdf(pdf, timestamp);
    const { send } = await network(NOW);
    const [found] = await check(file, { checkRevocation: "online", fetch: send });

    expect(found.type).toBe("timestamp");
    expect(found.isIntact).toBe(true);
    expect(found.isTrusted).toBe(true);
    expect(found.date).toEqual(NOW);
    expect(pdf.isSigned).toBe(true);
  });

  it("do not break signatures, also if these allow nothing", async () => {
    const pdf = load();

    await sign(pdf, signer, { allowedChanges: "nothing" });

    const [first, second] = await check(await timestampPdf(pdf, timestamp));

    expect(first.isIntact).toBe(true);
    expect(first.laterChanges).toEqual([{ type: "timestamp", field: second.field }]);
  });
});

describe("extending signatures", () => {
  // What was checked and what was extended could be two different files
  it("takes the file as it was given, also if it changes while this waits", async () => {
    const file = await signFor("B-T", undefined, { by: complete });
    const { send } = await network(NOW);
    const given = file.slice();
    const extended = extendSignatures(given, trustedCertificates, { date: NOW, fetch: send });

    given.fill(0);

    const longer = await extended;

    expect(longer.slice(0, file.length)).toEqual(file);
    expect((await check(longer)).map(({ isTrusted }) => isTrusted)).toEqual([true]);
  });

  it("adds what was missing, so that they can be checked after certificates have expired", async () => {
    const { send } = await network(NOW);
    const file = await signFor("B-T", undefined, { by: complete });
    const longer = await extendSignatures(file, trustedCertificates, {
      date: NOW,
      fetch: send,
      timestamp,
    });
    const [before] = await check(file);
    const [after, last] = await check(longer);

    expect(before.revocation).toBe("unknown");
    expect(before.timestamp?.revocation).toBe("unknown");
    expect([after.revocation, after.timestamp?.revocation]).toEqual(["good", "good"]);
    expect(last.type).toBe("timestamp");
    expect(after.signedFile).toEqual(file);
  });

  it("can be done again and again", async () => {
    const later = await certify("later", {
      issuer: root,
      extensions: [...forTimestamps, moreAt({ answers: at("later").answers })],
      to: new Date("2039-01-01"),
    });
    const laterAt = at("later").answers;
    const { send } = await network(NOW, {
      [laterAt]: await answerAbout(later.certificate, root, { from: NOW }),
    });
    const signed = await signFor("B-LT", send);
    const first = await extendSignatures(signed, trustedCertificates, {
      date: NOW,
      fetch: send,
      timestamp: clock({ ...later, certificates: [later.certificate] }, NOW),
    });

    // Without that, the first server is not valid anymore, and so nobody confirms the date
    expect((await check(signed, { date: IN_2029 }))[0].trustProblem).toBe("expired");
    // An invalid date is before and after nothing, so certificates were trusted that had expired or were revoked
    await expect(check(signed, { date: new Date("31/12/2029") })).rejects.toThrow(
      "The date has to be a valid Date",
    );

    expect((await check(first, { date: IN_2029 }))[0].isTrusted).toBe(true);
    expect((await check(first, { date: IN_2040 }))[0].isTrusted).toBe(false);

    const last = await certify("last", {
      issuer: root,
      extensions: [...forTimestamps, neverRevoked],
    });
    const { send: sendLater } = await network(IN_2029, {
      [laterAt]: await answerAbout(later.certificate, root, { from: IN_2029 }),
    });
    const second = await extendSignatures(first, trustedCertificates, {
      date: IN_2029,
      fetch: sendLater,
      timestamp: clock({ ...last, certificates: [last.certificate] }, IN_2029),
    });
    const found = await check(second, { date: IN_2040 });

    expect(found.map(({ isTrusted, revocation }) => [isTrusted, revocation])).toEqual([
      [true, "good"],
      [true, "good"],
      [true, "good"],
    ]);
  });

  it("needs a signature that is fine", async () => {
    const { send } = await network(NOW);
    const extend = (
      file: Uint8Array,
      options: ExtendSignaturesOptions = {},
      trusted: readonly Certificate[] = trustedCertificates,
    ) => problem(() => extendSignatures(file, trusted, { date: NOW, fetch: send, ...options }));
    const file = await signFor("B-T", undefined, { by: complete, objectStreams: false });
    const broken = file.slice();

    broken[new TextDecoder("latin1").decode(file).indexOf("200 100")]++;

    expect(await extend(file)).toBe("");
    expect(await extend(broken)).toBe(
      'invalid-use: The signature "Signature1" cannot be extended, because it cannot be trusted (changed)',
    );
    expect(await extend(file, {}, [mali.certificate])).toContain(
      'The timestamp of "Signature1" cannot be extended, because it cannot be trusted (unknown)',
    );
    // The certificate has only expired because nobody confirms when it was used
    expect(await extend(file, { date: IN_2029 }, [office.certificate])).toContain(
      'The timestamp of "Signature1" cannot be extended, because it cannot be trusted (unknown)',
    );
    expect(await extend(await signFor("B-B", undefined, { timestamp: undefined }))).toBe(
      'invalid-use: The signature "Signature1" cannot be extended, because it cannot be trusted (unknown)',
    );
    expect(
      await extend(await signFor("B-B", undefined, { by: complete, timestamp: undefined })),
    ).toContain("because it has no timestamp. B-LTA adds one");
    expect(await extend(file, { level: "B-LTA" })).toContain("B-LTA needs a timestamp");
    expect(await extend(file, { level: "B-LT", timestamp })).toContain("B-LT has no timestamp");
    expect(await extend(file, { level: "B-T" as "B-LT" })).toContain('to the level "B-T"');
    expect(await extend(file, { fetch: async () => new Response("", { status: 500 }) })).toContain(
      "network: The signature",
    );
    expect(await extend(makePdf({ objects: ONE_PAGE }))).toContain("has no signatures");
  });

  it("leaves out signatures that cannot be trusted, and says so", async () => {
    const pdf = load();
    const stranger = await certify("stranger", { extensions: [may.sign, neverRevoked] });
    const { send } = await network(NOW);

    await sign(pdf, stranger, { timestamp });

    const file = await sign(pdf, complete, { date: NOW, timestamp });
    const errors: string[] = [];
    const options = { date: NOW, fetch: send, timestamp };
    const longer = await extendSignatures(file, trustedCertificates, {
      ...options,
      onWarning: ({ code, message }) => errors.push(`${code}: ${message}`),
    });
    const [unknown, extended, last] = await check(longer, { date: new Date("2027-12-01") });
    const { certificates } = readStore(loadPdf(longer));

    expect(errors).toEqual([
      'invalid-use: The signature "Signature1" cannot be extended, because it cannot be trusted (unknown)',
    ]);
    expect([unknown.trustProblem, extended.isTrusted, last.isTrusted]).toEqual([
      "unknown",
      true,
      true,
    ]);
    expect(certificates.map(({ name }) => name).toSorted()).toEqual([
      ...["mali", "office", "root", "server"],
    ]);

    // Without it, that is a warning
    const { warn } = console;
    const warnings: string[] = [];

    console.warn = (message: string) => warnings.push(message);

    try {
      await extendSignatures(file, trustedCertificates, options);
    } finally {
      console.warn = warn;
    }

    expect(warnings).toEqual([
      'kradat: The signature "Signature1" cannot be extended, because it cannot be trusted (unknown)',
    ]);
    expect(
      await problem(() =>
        extendSignatures(file, trustedCertificates, {
          ...options,
          onWarning: warning => {
            throw warning;
          },
        }),
      ),
    ).toContain("(unknown)");
  });

  it("extends signatures without a timestamp with one for the document", async () => {
    const { send } = await network(NOW);
    const file = await signFor("B-B", undefined, { by: complete, timestamp: undefined });
    const longer = await extendSignatures(file, trustedCertificates, {
      date: NOW,
      fetch: send,
      timestamp,
    });
    const found = await check(longer, { date: new Date("2027-12-01") });

    expect(found.map(({ isTrusted }) => isTrusted)).toEqual([true, true]);
    // There is a date now, so what comes later needs no other one
    expect(
      await problem(() =>
        extendSignatures(longer, trustedCertificates, { date: NOW, fetch: send }),
      ),
    ).toBe("");

    // Anyone can say that it was there
    const stranger = await certify("stranger", { extensions: [...forTimestamps, neverRevoked] });
    const byStranger = await timestampPdf(loadPdf(file), clock(stranger, NOW));
    const attempt = () =>
      extendSignatures(byStranger, trustedCertificates, {
        date: NOW,
        fetch: send,
        onWarning: () => {},
      });

    expect(await problem(attempt)).toContain("because it has no timestamp");
  });

  it("extends timestamps, of signatures and of documents", async () => {
    // Another authority, so that no list of the first one is about the server as well
    const clocks = await certify("clocks", { isAuthority: true });
    const { answers } = at("own");
    const own = await certify("own", {
      issuer: clocks,
      extensions: [...forTimestamps, moreAt({ answers })],
    });
    const byOwn = clock({ ...own, certificates: [own.certificate] }, NOW);
    const { send } = await network(NOW, {
      [answers]: await answerAbout(own.certificate, clocks, { from: NOW }),
    });
    const known = [root, clocks].map(({ certificate }) => certificate);
    const files = [
      await signFor("B-T", undefined, { by: complete, timestamp: byOwn }),
      await timestampPdf(load(), byOwn),
    ];
    const later = { trustedCertificates: known, date: new Date("2027-12-01") };

    for (const file of files) {
      const [before] = await check(file, later);
      const [after] = await check(
        await extendSignatures(file, known, { date: NOW, fetch: send }),
        later,
      );

      expect([before.isTrusted, after.isTrusted]).toEqual([false, true]);
    }
  });

  it("does not need authorities for those that the caller trusts itself", async () => {
    const extensions = forTimestamps;
    const own = await certify("own", { issuer: await certify("company"), extensions });
    const known = [mali, own].map(({ certificate }) => certificate);
    const ownTimestamp = clock({ ...own, certificates: [own.certificate] }, NOW);
    const { send, asked } = await network(NOW);
    const file = await signFor("B-T", undefined, { timestamp: ownTimestamp });
    const longer = await extendSignatures(file, known, {
      date: NOW,
      fetch: send,
      timestamp: ownTimestamp,
    });

    expect(
      (await check(longer, { trustedCertificates: known })).map(({ isTrusted }) => isTrusted),
    ).toEqual([...[true, true]]);
    expect(asked).toEqual([]);
    expect(loadPdf(longer).catalog.has("DSS")).toBe(false);
  });

  it("does not mind later changes, and does not hide them", async () => {
    const pdf = loadPdf(makePdf({ objects: ONE_PAGE }), { onError: () => undefined });
    const { send } = await network(NOW);

    await sign(pdf, complete, { date: NOW, timestamp });
    drawRectangle(pdf.pages[0], { x: 10, y: 10, width: 10, height: 10 });

    const longer = await extendSignatures(
      savePdf(pdf, { incremental: true }),
      trustedCertificates,
      { date: NOW, fetch: send },
    );
    const [found] = await check(longer);

    expect(found.revocation).toBe("good");
    expect(found.problems).toEqual(["later-changes"]);
    expect(found.isTrusted).toBe(false);
  });

  it("works in protected documents", async () => {
    const pdf = load();
    const { send } = await network(NOW);

    protectPdf(pdf, { userPassword: "secret" });

    const file = await sign(pdf, complete, { date: NOW, timestamp });
    const password = "secret";
    const longer = await extendSignatures(file, trustedCertificates, {
      date: NOW,
      fetch: send,
      password,
    });

    expect((await check(longer, { password }))[0].revocation).toBe("good");
  });
});
