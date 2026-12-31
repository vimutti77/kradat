import { makePdf, ONE_PAGE } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import {
  authority,
  type CertificateOptions,
  certify,
  clock,
  confirmDocument,
  forUses,
  halfAuthority,
  may,
  nameOf,
  nameRules,
  other,
  otherNames,
  type Owner,
  unknownRule,
} from "../../fixtures/signatures/authority";
import type { PdfDocument } from "../document/document";
import { loadPdf } from "../document/load";
import { savePdf } from "../document/save";
import { saveSignedPdf } from "../document/save-signed";
import { PdfDict, PdfName, PdfStream } from "../syntax/values";
import { Certificate } from "./certificate";
import {
  checkSignatures,
  type CheckSignaturesOptions,
  type SignatureCheck,
} from "./check-signatures";
import { sign, type SignOptions } from "./sign";

const load = (): PdfDocument => loadPdf(makePdf({ objects: ONE_PAGE }));
const NOW = new Date("2026-06-01");

const root = await certify("Root", { isAuthority: true });
const office = await certify("Office", { isAuthority: true, issuer: root });

/** Sign with a certificate, and say what comes out of checking that. */
async function check(
  owner: Owner,
  { between = [], ...options }: SignOptions & { between?: readonly Owner[] } = {},
  trust: CheckSignaturesOptions = {},
): Promise<SignatureCheck> {
  const certificates = [owner, ...between].map(({ certificate }) => certificate);
  const file = await sign(load(), { ...owner, certificates }, { date: NOW, ...options });
  const [found] = await checkSignatures(file, {
    ...{ trustedCertificates: [root.certificate], date: NOW, checkRevocation: false },
    ...trust,
  });

  expect(found.problems).toEqual([]);
  expect(found.isTrusted).toBe(found.trustProblem === undefined);

  return found;
}

/** What is wrong with a certificate from an office, whose own certificate is from the root. */
async function problemWith(
  person: CertificateOptions & { name?: Uint8Array },
  issuer: CertificateOptions | Owner = office,
): Promise<string | undefined> {
  const between =
    "certificate" in issuer
      ? issuer
      : await certify("Limited", { isAuthority: true, issuer: root, ...issuer });
  const owner = await certify(person.name ?? "Mali", { issuer: between, ...person });

  return (await check(owner, { between: [between] })).trustProblem;
}

describe("trust", () => {
  it("comes from an authority, over others in between", async () => {
    const mali = await certify("Mali", { issuer: office });
    const trusts = async (...trustedCertificates: Certificate[]): Promise<string | undefined> =>
      (await check(mali, { between: [office] }, { trustedCertificates })).trustProblem;
    // Anyone can make one with the same name
    const wrongRoot = await certify("Root", { isAuthority: true });

    expect(await trusts(root.certificate)).toBeUndefined();
    expect(await trusts(wrongRoot.certificate, root.certificate)).toBeUndefined();
    expect(await trusts(office.certificate)).toBeUndefined();
    expect(await trusts(mali.certificate)).toBeUndefined();
    expect(await trusts()).toBe("unknown");
    expect(await trusts(wrongRoot.certificate)).toBe("unknown");
    // Without the one in between, nobody knows where it comes from
    expect((await check(mali)).trustProblem).toBe("unknown");
  });

  it("needs a signature that is intact", async () => {
    const mali = await certify("Mali", { issuer: root });
    const file = await sign(load(), mali, { objectStreams: false });
    const options = { trustedCertificates: [root.certificate], checkRevocation: false } as const;
    const [before] = await checkSignatures(file, options);

    file[new TextDecoder("latin1").decode(file).indexOf("200 100")]++;

    const [after] = await checkSignatures(file, options);

    expect(before.isTrusted).toBe(true);
    expect(after.isIntact).toBe(false);
    expect(after.isTrusted).toBe(false);
    expect(after.trustProblem).toBeUndefined();
  });

  it("finds the ones in between that somebody has added to the document", async () => {
    const mali = await certify("Mali", { issuer: office });
    const pdf = loadPdf(await sign(load(), mali));
    const certs = [office.certificate.bytes, Uint8Array.of(1, 2, 3)].map(bytes =>
      pdf.objects.add(new PdfStream(new PdfDict(), bytes)),
    );

    pdf.catalog.set("DSS", new PdfDict({ Certs: certs }));

    const [found] = await checkSignatures(savePdf(pdf), {
      ...{ trustedCertificates: [root.certificate], checkRevocation: false },
    });

    expect(found.isTrusted).toBe(true);
  });

  it("goes around certificates that are damaged", async () => {
    // Its key is none anymore: the name of the kind of key (06) is not a name
    const id = [6, 7, 0x2a, 0x86, 0x48, 0xce, 0x3d, 2, 1];
    const { bytes } = office.certificate;
    const at = bytes.findIndex((_, i) => id.every((byte, j) => bytes[i + j] === byte));
    const damaged = { ...office, certificate: new Certificate(bytes.with(at, 5)) };
    const mali = await certify("Mali", { issuer: office });

    expect((await check(mali, { between: [damaged] })).trustProblem).toBe("unknown");
    expect((await check(mali, { between: [damaged, office] })).isTrusted).toBe(true);
  });

  it("compares names as people read them", async () => {
    const PRINTABLE = 0x13;
    const spelled = await certify(nameOf([["2.5.4.3", "Big  Office 1"]], PRINTABLE), {
      isAuthority: true,
      issuer: root,
    });
    const mali = await certify("Mali", {
      issuer: { ...spelled, name: nameOf([["2.5.4.3", "big office １ "]]) },
    });

    expect((await check(mali, { between: [spelled] })).isTrusted).toBe(true);
  });

  it("needs certificates that are valid", async () => {
    const [old, late] = [new Date("2021-01-01"), new Date("2027-01-01")];

    expect(await problemWith({ to: old })).toBe("expired");
    expect(await problemWith({ from: late })).toBe("expired");
    expect(await problemWith({}, { to: old })).toBe("expired");

    const mali = await certify("Mali", { issuer: root, to: old });
    const then = { trustedCertificates: [root.certificate], date: new Date("2020-06-01") };

    expect((await check(mali, {}, then)).isTrusted).toBe(true);
    // That somebody is trusted does not change it
    expect((await check(mali, {}, { trustedCertificates: [mali.certificate] })).trustProblem).toBe(
      "expired",
    );
  });

  it("does not come from people, or from those that may only vouch for a few", async () => {
    const person = await certify("Somchai", { issuer: root });

    expect(await problemWith({}, person)).toBe("wrong-use");
    expect(await problemWith({}, { extensions: [authority(), may.sign] })).toBe("wrong-use");
    expect(await problemWith({}, { extensions: [halfAuthority, may.vouch] })).toBe("wrong-use");
    // Without extensions, it cannot say that it is an authority. The caller can
    expect(await problemWith({}, { extensions: [] })).toBe("wrong-use");

    const veryOld = await certify("Very old", { extensions: [] });
    const mali = await certify("Mali", { issuer: veryOld });

    expect((await check(mali, {}, { trustedCertificates: [veryOld.certificate] })).isTrusted).toBe(
      true,
    );

    const old = await certify("Old", { extensions: [may.vouch] });
    const somchai = await certify("Somchai", { issuer: old });

    expect((await check(somchai, {}, { trustedCertificates: [old.certificate] })).isTrusted).toBe(
      true,
    );
    expect(await problemWith({}, { extensions: [may.vouch] })).toBe("wrong-use");
    // Somebody who is trusted is not an authority for that
    for (const extensions of [[may.sign], [forUses("1.3.6.1.5.5.7.3.4")]]) {
      const friend = await certify("Friend", { extensions });
      const stranger = await certify("Stranger", { issuer: friend });

      expect(
        (await check(stranger, {}, { trustedCertificates: [friend.certificate] })).trustProblem,
      ).toBe("wrong-use");
    }
  });

  it("does not go over more steps than an authority allows", async () => {
    const first = await certify("First", {
      issuer: root,
      extensions: [authority(0), may.vouch],
    });
    const second = await certify("Second", { issuer: first, isAuthority: true });
    // A new certificate that it has issued to itself does not count
    const renewed = await certify("First", { issuer: first, isAuthority: true });
    const [direct, indirect, afterRenewal] = await Promise.all(
      [first, second, renewed].map(issuer => certify("Mali", { issuer })),
    );

    expect((await check(direct, { between: [first] })).isTrusted).toBe(true);
    expect((await check(indirect, { between: [first, second] })).trustProblem).toBe("wrong-use");
    expect((await check(afterRenewal, { between: [first, renewed] })).isTrusted).toBe(true);
  });

  it("is not for certificates of web servers", async () => {
    const [server, client, email, documents] = [1, 2, 4, 36].map(
      number => `1.3.6.1.5.5.7.3.${number}`,
    );
    const problemFor = (...ids: string[]): Promise<string | undefined> =>
      problemWith({ extensions: [may.sign, forUses(...ids)] });

    expect(await problemFor(server)).toBe("wrong-use");
    expect(await problemFor(server, client)).toBe("wrong-use");
    expect(await problemFor(client)).toBeUndefined();
    expect(await problemFor(server, email)).toBeUndefined();
    expect(await problemFor(documents)).toBeUndefined();
    // Countries have some of their own
    expect(await problemFor("1.2.3.4")).toBeUndefined();
    expect(await problemWith({ extensions: [may.vouch] })).toBe("wrong-use");
    expect(await problemWith({}, { extensions: [authority(), may.vouch, forUses(server)] })).toBe(
      "wrong-use",
    );
  });

  it("respects the names that an authority may vouch for", async () => {
    const company = nameOf([
      ["2.5.4.6", "TH"],
      ["2.5.4.10", "Example"],
    ]);
    const mali = nameOf([
      ["2.5.4.6", "th"],
      ["2.5.4.10", "EXAMPLE"],
      ["2.5.4.3", "Mali"],
    ]);
    const stranger = nameOf([
      ["2.5.4.6", "TH"],
      ["2.5.4.10", "Example 2"],
      ["2.5.4.3", "Mali"],
    ]);
    const withEmail = (name: Uint8Array, ...emails: string[]): CertificateOptions & object => ({
      ...{ name, extensions: [may.sign, otherNames(...emails.map(other.email))] },
    });
    const rules = (...lists: Parameters<typeof nameRules>): CertificateOptions => ({
      extensions: [authority(), may.vouch, nameRules(...lists)],
    });
    const onlyCompany = rules([other.person(company)]);
    const onlyServer = rules([other.email("example.com")], [other.email("boss@example.com")]);

    expect(await problemWith({ name: mali }, onlyCompany)).toBeUndefined();
    expect(await problemWith({ name: stranger }, onlyCompany)).toBe("wrong-use");
    expect(await problemWith({ name: mali }, rules([], [other.person(company)]))).toBe("wrong-use");
    expect(await problemWith(withEmail(mali, "mali@example.com"), onlyServer)).toBeUndefined();
    expect(await problemWith(withEmail(mali, "mali@a.example.com"), onlyServer)).toBe("wrong-use");
    expect(await problemWith(withEmail(mali, "Boss@example.com"), onlyServer)).toBe("wrong-use");
    expect(
      await problemWith(
        withEmail(mali, "mali@example.com", "mali@a.example.com"),
        rules([other.email(".example.com"), other.email("mali@example.com")]),
      ),
    ).toBeUndefined();

    // Old certificates have the address in the name
    const old = nameOf([["1.2.840.113549.1.9.1", "mali@example.org"]]);

    expect(await problemWith({ name: old }, onlyServer)).toBe("wrong-use");

    const site = { extensions: [may.sign, otherNames(other.domain("www.example.com"))] };

    expect(await problemWith(site, rules([other.domain("example.com")]))).toBeUndefined();
    expect(await problemWith(site, rules([other.domain("ample.com")]))).toBe("wrong-use");

    const address = { extensions: [may.sign, otherNames(other.address(10, 0, 0, 1))] };
    const network = rules([other.address(10, 0, 0, 0, 255, 0, 0, 0)]);

    expect(await problemWith(address, network)).toBe("unsupported");
    expect(await problemWith(site, network)).toBeUndefined();
    expect(await problemWith(address, rules([other.domain("example.com")]))).toBeUndefined();
  });

  it("ends at rules that nobody knows, and at signatures that others can make", async () => {
    expect(await problemWith({ extensions: [may.sign, unknownRule] })).toBe("unsupported");
    expect(await problemWith({}, { extensions: [authority(), may.vouch, unknownRule] })).toBe(
      "unsupported",
    );

    const strict = await certify("Strict", { extensions: [authority(), may.vouch, unknownRule] });
    const mali = await certify("Mali", { issuer: strict });

    expect(
      (await check(mali, {}, { trustedCertificates: [strict.certificate] })).trustProblem,
    ).toBe("unsupported");
    expect(await problemWith({ isOld: true })).toBe("weak");
    expect(await problemWith({}, { isOld: true })).toBe("weak");
  });

  it("is found also if authorities vouch for each other", async () => {
    // An authority with an old and a new certificate, and one that has the same name by chance
    const { key } = office;
    const sameName = await certify("Office", { isAuthority: true, issuer: root });
    const old = await certify("Office", {
      ...{ isAuthority: true, issuer: root, key, to: new Date("2021-01-01") },
    });
    const partner = await certify("Partner", { isAuthority: true });
    const forPartner = await certify("Partner", {
      ...{ isAuthority: true, issuer: office, key: partner.key },
    });
    const byPartner = await certify("Office", { isAuthority: true, issuer: partner, key });
    const mali = await certify("Mali", { issuer: office });
    const between = [byPartner, forPartner, sameName, old, office];

    expect((await check(mali, { between })).isTrusted).toBe(true);
    expect((await check(mali, { between: between.slice(0, -1) })).trustProblem).toBe("expired");
  });

  it("is not looked for without end", async () => {
    // Each of them says that all others vouch for it
    const { key } = await certify("Same", { isAuthority: true });
    const self = await certify("Same", { isAuthority: true, key });
    const between = await Promise.all(
      Array.from({ length: 12 }, () => certify("Same", { isAuthority: true, key, issuer: self })),
    );
    const mali = await certify("Mali", { issuer: self });

    expect((await check(mali, { between })).trustProblem).toBe("unknown");
  });
});

describe("trust in dates", () => {
  const then = new Date("2020-06-01");
  const TIMESTAMPS = "1.3.6.1.5.5.7.3.8";
  const forTimestamps = { issuer: root, extensions: [may.sign, forUses(TIMESTAMPS)] };

  it("lets certificates expire after a server has confirmed when they were used", async () => {
    const server = await certify("Clock", forTimestamps);
    const mali = await certify("Mali", { issuer: root, to: new Date("2021-01-01") });
    const found = await check(mali, { date: then, timestamp: clock(server, then) });

    expect(found.isTrusted).toBe(true);
    expect(found.timestamp?.isTrusted).toBe(true);
    // Anyone can say that it was then
    expect((await check(mali, { date: then })).trustProblem).toBe("expired");
  });

  it("needs a server that is there for that", async () => {
    const mali = await certify("Mali", { issuer: root, to: new Date("2021-01-01") });
    const servers = await Promise.all([
      certify("Clock"),
      certify("Clock", { issuer: root }),
      certify("Clock", { issuer: root, extensions: [may.sign, forUses("1.3.6.1.5.5.7.3.4")] }),
      certify("Clock", { ...forTimestamps, to: new Date("2021-01-01") }),
    ]);
    const problems = ["unknown", "wrong-use", "wrong-use", "expired"];

    for (const [i, server] of servers.entries()) {
      const found = await check(mali, { timestamp: clock(server, then) });

      expect(found.timestamp?.isIntact).toBe(true);
      expect(found.timestamp?.trustProblem as string).toBe(problems[i]);
      expect(found.trustProblem).toBe("expired");
    }

    // The other way around, it cannot sign for a person
    expect((await check(await certify("Clock", forTimestamps))).trustProblem).toBe("wrong-use");
  });

  it("can come from a later timestamp for the whole document", async () => {
    // The first server is not valid anymore either, but the second one has seen it before that
    const mali = await certify("Mali", { issuer: root, to: new Date("2021-01-01") });
    const first = await certify("Clock", { ...forTimestamps, to: new Date("2022-01-01") });
    const second = await certify("Clock 2", forTimestamps);
    const signed = await sign(load(), mali, { timestamp: clock(first, then) });
    const options = {
      trustedCertificates: [root.certificate],
      date: NOW,
      checkRevocation: false,
    } as const;
    const confirmedBy = async (server: Owner): Promise<SignatureCheck[]> => {
      const file = await saveSignedPdf(loadPdf(signed), {
        size: 4096,
        entries: {
          Type: PdfName.of("DocTimeStamp"),
          Filter: PdfName.of("Adobe.PPKLite"),
          SubFilter: PdfName.of("ETSI.RFC3161"),
        },
        sign: data => confirmDocument(server, new Date("2021-06-01"), data),
      });

      return checkSignatures(file, options);
    };
    const [before] = await checkSignatures(signed, options);
    const [after, timestamp] = await confirmedBy(second);

    expect(before.trustProblem).toBe("expired");
    expect(timestamp.type).toBe("timestamp");
    expect(timestamp.isTrusted).toBe(true);
    expect(after.isTrusted).toBe(true);

    // Not from anyone, and not from people, who can say any date
    const [afterStranger, stranger] = await confirmedBy(
      await certify("Clock 2", { extensions: forTimestamps.extensions }),
    );
    const byFriend = await sign(loadPdf(signed), await certify("Friend", { issuer: root }), {
      date: new Date("2021-06-01"),
    });
    const [afterFriend, friend] = await checkSignatures(byFriend, options);

    expect(stranger.isIntact).toBe(true);
    expect(stranger.isTrusted).toBe(false);
    expect(afterStranger.trustProblem).toBe("expired");
    expect(friend.isTrusted).toBe(true);
    expect(afterFriend.trustProblem).toBe("expired");
  });
});
