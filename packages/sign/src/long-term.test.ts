import { makePdf, ONE_PAGE } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { PdfDocument, PdfError } from "kradat";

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
} from "../fixtures/authority";
import { octetString, oid, sequence, setOf, tagged } from "./asn1";
import { type CheckOptions, checkSignatures, type SignatureCheck } from "./check-signatures";
import { Id } from "./cms";
import { readStore } from "./document-store";
import { addTimestamp, extendSignatures } from "./long-term";
import type { SendRequest } from "./online";
import { sign, type SignOptions } from "./sign";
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
const trusted = [root.certificate];

const load = (): PdfDocument => PdfDocument.load(makePdf({ objects: ONE_PAGE }));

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
  longTerm: SignOptions["longTerm"],
  options: Partial<SignOptions> = {},
): Promise<Uint8Array<ArrayBuffer>> =>
  sign(load(), { signer, date: NOW, timestamp, longTerm, ...options });

const problem = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    return error instanceof PdfError ? `${error.code}: ${error.message}` : String(error);
  }

  return "";
};

const check = (file: Uint8Array, options: CheckOptions = {}): Promise<SignatureCheck[]> =>
  checkSignatures(file, { trusted, date: NOW, ...options });

describe("signing for a long term", () => {
  it("keeps certificates, and what authorities say about them", async () => {
    const { send, asked } = await network(NOW);
    const file = await signFor(send);
    const { certificates, proofs } = readStore(PdfDocument.load(file));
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

    await sign(pdf, { signer, date: NOW, timestamp, longTerm: send });
    pdf.info.title = "Later";

    const found = await check(await sign(pdf, { signer, date: NOW, timestamp, longTerm: send }));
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
    const attempt = async (changes: Record<string, Uint8Array | undefined>, options = {}) => {
      const { send } = await network(NOW, changes);

      return problem(() => sign(pdf, { signer, timestamp, longTerm: send, ...options }));
    };

    expect(await attempt({}, { timestamp: undefined })).toContain("invalid-use: A signature for a");
    expect(await attempt({ [answers]: undefined })).toBe(`network: ${answers} cannot be reached`);
    expect(await attempt({ [answers]: revoked })).toBe(
      'invalid-use: The certificate of "mali" was revoked',
    );
    expect(await attempt({ [list]: mali.certificate.bytes })).toContain(
      `network: ${list} has nothing`,
    );
    // A list without anything in it
    expect(await attempt({ [list]: Uint8Array.of(0x30, 2, 0x30, 0) })).toContain("network: ");
    expect(await attempt({ [at("mali").issuer]: root.certificate.bytes })).toContain("network: ");
    expect(await attempt({}, { signer: noUrls })).toContain('certificate of "root" is missing');
    expect(
      await attempt(
        {},
        { signer: { ...noUrls, certificates: [noUrls, root].map(o => o.certificate) } },
      ),
    ).toContain("does not say who knows");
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
      await signFor(send, { timestamp: clock({ ...short, certificates }, NOW) }),
    );

    expect(found.timestamp?.revocation).toBe("good");
    expect(asked).toHaveLength(3);
  });

  it("needs the certificate of the timestamp server", async () => {
    const { send } = await network(NOW);

    expect(
      await problem(() => signFor(send, { timestamp: clock(server, NOW, { isBare: true }) })),
    ).toBe("network: The timestamp server has not sent its certificate");
  });

  it("finds the right one among similar issuers", async () => {
    const sameName = await certify("office", { issuer: root, isAuthority: true });
    const sameKey = await certify("other", { issuer: root, isAuthority: true, key: office.key });
    const { send } = await network(NOW);

    for (const other of [sameName, sameKey]) {
      const certificates = [mali, other, office].map(({ certificate }) => certificate);
      const file = await signFor(send, { signer: { ...mali, certificates } });

      expect(readStore(PdfDocument.load(file)).certificates[1].equals(office.certificate)).toBe(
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

    expect(await problem(() => signFor(send, { signer: { ...own, certificates } }))).toBe(
      'invalid-use: Too many vouch for "mali"',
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
    const [found] = await check(await signFor(send));

    expect(found.revocation).toBe("good");
  });
});

describe("timestamps for documents", () => {
  it("confirm that a document was there", async () => {
    const pdf = load();
    const file = await addTimestamp(pdf, timestamp);
    const [found] = await check(file);

    expect(found.type).toBe("timestamp");
    expect(found.isIntact).toBe(true);
    expect(found.isTrusted).toBe(true);
    expect(found.date).toEqual(NOW);
    expect(pdf.isSigned).toBe(true);
  });

  it("do not break signatures, also if these allow nothing", async () => {
    const pdf = load();

    await sign(pdf, { signer, allowedChanges: "nothing" });

    const [first, second] = await check(await addTimestamp(pdf, timestamp));

    expect(first.isIntact).toBe(true);
    expect(first.laterChanges).toEqual([{ type: "timestamp", field: second.field }]);
  });
});

describe("extending signatures", () => {
  it("adds what was missing, so that they can be checked after certificates have expired", async () => {
    const { send } = await network(NOW);
    const file = await signFor(false, { signer: complete });
    const longer = await extendSignatures(file, { trusted, date: NOW, online: send, timestamp });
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
    const { send } = await network(NOW);
    const signed = await signFor(send);
    const first = await extendSignatures(signed, {
      ...{ trusted, date: NOW, online: send },
      timestamp: clock({ ...later, certificates: [later.certificate] }, NOW),
    });

    // Without that, the first server is not valid anymore, and so nobody confirms the date
    expect((await check(signed, { date: IN_2029 }))[0].trustProblem).toBe("expired");
    expect((await check(first, { date: IN_2029 }))[0].isTrusted).toBe(true);
    expect((await check(first, { date: IN_2040 }))[0].isTrusted).toBe(false);

    const last = await certify("last", { issuer: root, extensions: forTimestamps });
    const { send: sendLater } = await network(IN_2029, {
      [at("later").answers]: await answerAbout(later.certificate, root, { from: IN_2029 }),
    });
    const second = await extendSignatures(first, {
      ...{ trusted, date: IN_2029, online: sendLater },
      timestamp: clock({ ...last, certificates: [last.certificate] }, IN_2029),
    });
    const found = await check(second, { date: IN_2040 });

    expect(found.map(({ isTrusted, revocation }) => [isTrusted, revocation])).toEqual([
      [true, "good"],
      [true, "good"],
      [true, "unknown"],
    ]);
  });

  it("needs all signatures to be fine", async () => {
    const { send } = await network(NOW);
    const extend = (file: Uint8Array, options = {}) =>
      problem(() => extendSignatures(file, { trusted, date: NOW, online: send, ...options }));
    const file = await signFor(false, { signer: complete });
    const broken = file.slice();

    broken[new TextDecoder("latin1").decode(file).indexOf("200 100")]++;

    expect(await extend(file)).toBe("");
    expect(await extend(broken)).toContain('"Signature1" cannot be trusted (changed)');
    expect(await extend(file, { trusted: [mali.certificate] })).toContain(
      'The timestamp of "Signature1" cannot be trusted (unknown)',
    );
    expect(await extend(file, { online: async () => new Response("", { status: 500 }) })).toContain(
      "network: The signature",
    );
    expect(await extend(makePdf({ objects: ONE_PAGE }))).toContain("has no signatures");
  });

  it("does not mind later changes, and does not hide them", async () => {
    const pdf = load();
    const { send } = await network(NOW);

    await sign(pdf, { signer: complete, date: NOW, timestamp });
    pdf.pages[0].drawRectangle({ x: 10, y: 10, width: 10, height: 10 });

    const longer = await extendSignatures(pdf.save({ incremental: true }), {
      ...{ trusted, date: NOW, online: send },
    });
    const [found] = await check(longer);

    expect(found.revocation).toBe("good");
    expect(found.problems).toEqual(["later-changes"]);
    expect(found.isTrusted).toBe(false);
  });

  it("works in protected documents", async () => {
    const pdf = load();
    const { send } = await network(NOW);

    pdf.protect({ userPassword: "secret" });

    const file = await sign(pdf, { signer: complete, date: NOW, timestamp });
    const password = "secret";
    const longer = await extendSignatures(file, { trusted, date: NOW, online: send, password });

    expect((await check(longer, { password }))[0].revocation).toBe("good");
  });
});
