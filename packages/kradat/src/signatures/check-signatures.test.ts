import { bytesOf, makePdf, makePdfText, ONE_PAGE, textOf, xrefLines } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import type { PdfDocument } from "../document/document";
import { loadPdf } from "../document/load";
import { protectPdf } from "../document/protect";
import { savePdf } from "../document/save";
import { saveSignedPdf } from "../document/save-signed";
import { updateInfo } from "../document/update-info";
import { addSignatureField } from "../forms/add-field";
import { getSignatureField } from "../forms/get-fields";
import { drawText } from "../graphics/draw-text";
import { plainBytes } from "../syntax/bytes";
import type { PdfError } from "../syntax/errors";
import { PdfName } from "../syntax/values";
import { curveIn, toFileFormat } from "./algorithms";
import { Asn1, encode, NULL, oid, sequence, setOf } from "./asn1";
import { Certificate, isSameCertificate } from "./certificate";
import { checkSignatures, type SignatureCheck } from "./check-signatures";
import { signedAttributes, signedData } from "./cms";
import { loadP12 } from "./p12";
import { sign } from "./sign";
import type { Signer } from "./signer";
import { source } from "./web-crypto";

const { subtle } = crypto;

const fixture = (name: string): Uint8Array =>
  readFileSync(`packages/kradat/fixtures/signatures/${name}`);
const signerFrom = (name: string, password = "secret"): Promise<Signer> =>
  loadP12(fixture(`${name}.p12`), password);
const load = (): PdfDocument => loadPdf(makePdf({ objects: ONE_PAGE }));

const rsa = await signerFrom("rsa");

/** Check a file with a single signature. */
async function checkOne(file: Uint8Array): Promise<SignatureCheck> {
  const checks = await checkSignatures(file);

  expect(checks).toHaveLength(1);

  return checks[0];
}

/** A certificate that nobody has signed, for any key */
function certificateFor(publicKey: Uint8Array, name: string): Certificate {
  const algorithm = sequence(oid("1.2.840.113549.1.1.11"), NULL);
  const nameOf = (text: string): Uint8Array =>
    sequence(setOf(sequence(oid("2.5.4.3"), encode(0x0c, new TextEncoder().encode(text)))));
  const date = encode(0x17, bytesOf("261231235959Z"));

  return new Certificate(
    sequence(
      sequence(
        encode(0x02, Uint8Array.of(7)),
        ...[algorithm, nameOf("Nobody"), sequence(date, date), nameOf(name), publicKey],
      ),
      algorithm,
      encode(0x03, new Uint8Array(1)),
    ),
  );
}

interface Forgery {
  /** Move the start and the end of what the signature leaves out, and the end of the file */
  shift?: [from: number, to: number, end: number];
  /** What comes after the numbers that say which bytes are signed */
  more?: string;
  /** Sign these attributes */
  attributes?: (data: Uint8Array) => Promise<Uint8Array>;
  /** Say that someone else has signed */
  claims?: Certificate;
  /** Change the finished signature */
  change?: (signature: Uint8Array) => Uint8Array;
  timestamp?: Uint8Array;
  /** Another field with the same name in front of the signed one, as damaged files have it */
  hasTwin?: boolean;
}

/** Sign without any of the checks that `sign()` and `saveSignedPdf()` do. */
async function forge(forgery: Forgery, signer = rsa): Promise<Uint8Array> {
  const size = 8000;
  const room = "9".repeat(60);
  const text = makePdfText({
    objects: {
      ...ONE_PAGE,
      1: `<</Type/Catalog/Pages 2 0 R/AcroForm<</SigFlags 3/Fields[${forgery.hasTwin ? "6 0 R " : ""}4 0 R]>>>>`,
      4: "<</FT/Sig/T(seller)/V 5 0 R>>",
      6: "<</FT/Sig/T(seller)>>",
      5: `<</Filter/X/SubFilter/ETSI.CAdES.detached/ByteRange[${room}]/Name<41>/Contents<${"0".repeat(size)}>/Prop(ok)>>`,
    },
  });
  const { change = same => same, claims, timestamp, more = "" } = forgery;
  const [moveFrom, moveTo, moveEnd] = forgery.shift ?? [0, 0, 0];
  const start = text.indexOf("/Contents<") + "/Contents".length;
  const from = start + moveFrom;
  const to = start + size + 2 + moveTo;
  const length = text.length - to + moveEnd;
  const file = text.replace(room, [0, from, to, length, more].join(" ").padEnd(room.length));
  const data = bytesOf(file.slice(0, from) + file.slice(to, to + length));
  const attributes = await (forgery.attributes?.(data) ?? signedAttributes(data, signer));
  const signature = plainBytes(await signer.sign(source(attributes)));
  const curve = curveIn(signer.certificates[0].publicKey.at(0));
  const made = change(
    signedData({
      signer: { ...signer, certificates: [claims ?? signer.certificates[0]] },
      signature: curve ? toFileFormat(signature, curve) : signature,
      ...{ attributes, timestamp },
    }),
  );
  const digits = [...made].map(byte => byte.toString(16).padStart(2, "0")).join("");

  return bytesOf(
    file.slice(0, start + 1) + digits.padEnd(size, "0") + file.slice(start + 1 + size),
  );
}

/** Replace the first bytes of a kind by others of the same length. */
const replaced = (bytes: Uint8Array, before: Uint8Array, after: Uint8Array): Uint8Array =>
  bytesOf(textOf(bytes).replace(textOf(before), textOf(after)));

describe("checkSignatures", () => {
  it("accepts what sign() makes, with every kind of key", async () => {
    const cases: [string, string, string?][] = [
      ["rsa", "มะลิ ใจดี"],
      ["p256-3des", "Somchai"],
      ["p384-aes128", "Somying"],
      ["p521-3des-pbes2", "Somsak"],
      ["ed25519-empty", "Suda", ""],
    ];

    for (const [name, person, password] of cases) {
      const file = await sign(load(), await signerFrom(name, password));
      const check = await checkOne(file);

      expect(check.problems).toEqual([]);
      expect(check.isIntact).toBe(true);
      expect(check.certificate?.name).toBe(person);
      expect(check.certificates.map(certificate => certificate.name)).toEqual([
        person,
        "kradat Test CA",
      ]);
      expect(check.laterChanges).toEqual([]);
      expect(check.signedFile).toEqual(file);
    }
  });

  // It looked for the signature in the first field with this name, and said that it is damaged
  it("finds a signature if another field has the same name", async () => {
    const pdf = loadPdf(await forge({ hasTwin: true }));

    updateInfo(pdf, { title: "New" });

    const { problems, laterChanges } = await checkOne(savePdf(pdf, { incremental: true }));

    expect(problems).toEqual([]);
    expect(laterChanges).toEqual([{ type: "info" }]);
  });

  it("says what the signature says", async () => {
    const date = new Date("2026-12-31T23:59:59+07:00");
    const check = await checkOne(
      await sign(load(), rsa, {
        field: "seller",
        reason: "Agreed",
        location: "กรุงเทพฯ",
        contact: "02 123 4567",
        date,
        allowedChanges: "forms",
      }),
    );

    expect(check.type).toBe("signature");
    expect(check.field).toBe("seller");
    expect(check.reason).toBe("Agreed");
    expect(check.location).toBe("กรุงเทพฯ");
    expect(check.contact).toBe("02 123 4567");
    expect(check.date).toEqual(date);
    expect(check.allowedChanges).toBe("forms");
    expect(check.timestamp).toBeUndefined();
  });

  it("accepts what OpenSSL makes, in all formats of PDF files", async () => {
    const cases: [string, string[], string][] = [
      ["pss-key-id", [], "Key Id"],
      ["plain-open", [], "มะลิ ใจดี"],
      ["document-timestamp", [], "Clock"],
      // Good apart from the hash, which can be forged
      ["sha1", ["weak"], "มะลิ ใจดี"],
      ["hash-inside", ["weak"], "มะลิ ใจดี"],
      ["rsa-sha1", ["weak"], "มะลิ ใจดี"],
    ];

    for (const [name, problems, person] of cases) {
      const file = Uint8Array.from(fixture(`${name}.pdf`));
      const check = await checkOne(file);

      expect(check.problems as string[]).toEqual(problems);
      expect(check.certificate?.name).toBe(person);
      expect(check.type).toBe(name === "document-timestamp" ? "timestamp" : "signature");
      expect(check.date?.getUTCFullYear()).toBe(2026);

      // The size of the page
      file[textOf(file).indexOf("200 100")]++;
      expect((await checkOne(file)).problems).toContain("changed");
    }
  });

  it("checks timestamps for a signature", async () => {
    const file = fixture("with-timestamp.pdf");
    const { timestamp, isIntact, date } = await checkOne(file);

    expect(isIntact).toBe(true);
    expect(date).toEqual(new Date("2026-12-28T12:00:00Z"));
    expect(timestamp?.isIntact).toBe(true);
    expect(timestamp?.certificate?.name).toBe("Clock");
    expect((timestamp?.date?.getTime() ?? 0) > (date?.getTime() ?? 0)).toBe(true);

    // That of another signature, which says nothing about this one
    const contents = getSignatureField(
      loadPdf(fixture("document-timestamp.pdf")),
      "Signature1",
    ).signature?.string("Contents")?.bytes;
    const other = await checkOne(await forge({ timestamp: contents && Asn1.read(contents).bytes }));

    expect(other.isIntact).toBe(true);
    expect(other.timestamp?.problems).toEqual(["changed"]);
  });

  it("notices when what was signed has changed", async () => {
    const file = await sign(load(), rsa, { reason: "Agreed", objectStreams: false });
    const text = textOf(file);
    const { isIntact, problems, certificate } = await checkOne(
      bytesOf(text.replace("[0 0 200 100]", "[0 0 200 900]")),
    );

    expect(isIntact).toBe(false);
    expect(problems).toEqual(["changed"]);
    // It still says who has signed something
    expect(certificate?.name).toBe("มะลิ ใจดี");
  });

  it("does not believe other certificates", async () => {
    const [own] = rsa.certificates;
    const [other] = (await signerFrom("p256-3des")).certificates;
    const forgeries = [
      // With the same key, so the signature fits
      certificateFor(own.publicKey.bytes, "The Minister"),
      other,
    ];

    expect((await checkOne(await forge({}))).problems).toEqual([]);

    for (const claims of forgeries) {
      const { isIntact, problems } = await checkOne(await forge({ claims }));

      expect(isIntact).toBe(false);
      expect(problems).toEqual(["wrong-certificate"]);
    }
  });

  it("compares certificates as a whole", async () => {
    const [known] = rsa.certificates;
    const { certificate } = await checkOne(await sign(load(), rsa));
    const [one, other] = await Promise.all(
      [1, 2].map(async () => {
        const { publicKey } = await subtle.generateKey({ name: "Ed25519" }, true, [
          "sign",
          "verify",
        ]);

        return certificateFor(new Uint8Array(await subtle.exportKey("spki", publicKey)), "Mali");
      }),
    );

    expect(isSameCertificate(known, certificate)).toBe(true);
    expect(isSameCertificate(known, undefined)).toBe(false);
    // Anyone can make one with the name and the number of someone else
    expect([other.name, other.serialNumber]).toEqual([one.name, one.serialNumber]);
    expect(isSameCertificate(one, other)).toBe(false);
  });

  it("notices when a signature is not for the whole file", async () => {
    const shifts: [Forgery["shift"], string[]][] = [
      [[0, 0, 0], []],
      // Some programs sign the brackets, too
      [[1, -1, 0], []],
      [[0, "/Prop(ok)".length, 0], ["damaged"]],
      [[-"/Contents".length, 0, 0], ["damaged"]],
      // Another text in the same format
      [[-"<41>/Contents".length, -8002 - "/Contents".length, 0], ["damaged"]],
      [[0, 0, -"startxref\n1234\n%%EOF\n".length], ["damaged"]],
    ];

    for (const [shift, problems] of shifts) {
      expect((await checkOne(await forge({ shift }))).problems as string[]).toEqual(problems);
    }

    const text = textOf(await forge({}));
    const later = bytesOf(text.replace("/ByteRange[0 ", "/ByteRange[9 "));

    expect((await checkOne(later)).problems).toEqual(["damaged"]);
    // The usual parts, and then another one
    expect((await checkOne(await forge({ more: "1 1" }))).problems).toEqual(["damaged"]);
  });

  it("notices signatures that were copied", async () => {
    const pdf = loadPdf(await sign(load(), rsa, { field: "seller" }));
    const copy = addSignatureField(pdf, { name: "boss", page: pdf.pages[0] });

    copy.dict.set("V", getSignatureField(pdf, "seller").signature?.clone());

    const checks = await checkSignatures(savePdf(pdf));

    expect(checks.find(({ field }) => field === "boss")?.problems).toEqual(["damaged"]);
  });

  it("notices signatures that were put into the field of someone else", async () => {
    const pdf = loadPdf(makePdf({ objects: ONE_PAGE }), { onError: () => undefined });
    const [page] = pdf.pages;

    addSignatureField(pdf, { name: "seller", page });
    addSignatureField(pdf, { name: "buyer", page });
    // In the opposite order of the fields
    await sign(pdf, rsa, { field: "buyer" });
    await sign(pdf, await signerFrom("p256-3des"), { field: "seller" });

    const checks = await checkSignatures(savePdf(pdf));
    const [buyer, seller] = [getSignatureField(pdf, "buyer"), getSignatureField(pdf, "seller")];

    expect(checks.map(({ field, isIntact }) => `${field} ${isIntact}`)).toEqual([
      "buyer true",
      "seller true",
    ]);

    buyer.dict.set("V", seller.dict.raw("V"));

    const forged = (await checkSignatures(savePdf(pdf))).find(({ field }) => field === "buyer");

    expect(forged?.problems).toEqual(["damaged"]);
  });

  it("does not mind line ends that were added or lost", async () => {
    const file = await sign(load(), rsa);
    const longer = bytesOf(`${textOf(file)}\r\n\0`);
    const { isIntact, signedFile } = await checkOne(longer);

    expect(isIntact).toBe(true);
    expect(signedFile).toEqual(file);
    // This signature is for a line end that the file does not have
    expect((await checkOne(await forge({ shift: [0, 0, 1] }))).isIntact).toBe(true);
    expect((await checkOne(bytesOf(`${textOf(file)}9 0 obj`))).problems).toEqual(["later-changes"]);
  });

  it("checks each signature in the version that it was made for", async () => {
    const first = await sign(load(), rsa, { field: "z" });
    const pdf = loadPdf(first, { onError: () => undefined });

    drawText(pdf.pages[0], { text: "Added", x: 0, y: 0 });

    const second = await sign(pdf, await signerFrom("p256-3des"), { field: "a" });
    const checks = await checkSignatures(second);

    // The oldest one comes first
    expect(checks.map(({ field }) => field)).toEqual(["z", "a"]);
    expect(checks.map(({ isIntact }) => isIntact)).toEqual([false, true]);
    expect(checks[0].problems).toEqual(["later-changes"]);
    expect(checks[0].signedFile).toEqual(first);
    expect(checks[1].signedFile).toEqual(second);
  });

  it("opens protected documents", async () => {
    const pdf = load();

    protectPdf(pdf, { userPassword: "secret" });
    await sign(pdf, rsa, { field: "seller", reason: "Agreed" });
    updateInfo(pdf, { title: "New" });

    const file = savePdf(pdf);
    const [check] = await checkSignatures(file, { password: "secret" });

    expect(check.isIntact).toBe(true);
    expect(check.reason).toBe("Agreed");
    expect(check.laterChanges).toEqual([{ type: "info" }]);
    expect(
      await checkSignatures(file).then(
        () => "",
        (error: PdfError) => error.code,
      ),
    ).toBe("password");
  });

  it("notices when the protection has changed", async () => {
    const pdf = load();

    protectPdf(pdf, { userPassword: "secret", permissions: { print: false } });

    const file = textOf(await sign(pdf, rsa));
    const [encryption, num] =
      /(\d+) 0 obj\n<<(?:(?!endobj)[^])*?\/Filter\/Standard[^]*?endobj\n/.exec(file) ?? [];
    const root = /\/Root \d+ 0 R/.exec(file)?.[0];
    const id = /\/ID\[<[^\]]*\]/.exec(file)?.[0];
    const start = [...file.matchAll(/startxref\n(\d+)/g)].at(-1)?.[1];
    const update = `${encryption?.replace(/\/P -?\d+/, "/P -4")}`;
    const changed = bytesOf(
      `${file}${update}xref\n${xrefLines({ [Number(num)]: file.length })}trailer\n<<${root}${id}` +
        `/Encrypt ${num} 0 R/Prev ${start}/Size 99>>\nstartxref\n${file.length + update.length}\n%%EOF\n`,
    );
    const [check] = await checkSignatures(changed, { password: "secret" });

    expect(loadPdf(changed, { password: "secret" }).protection?.permissions.print).toBe(true);
    expect(check.laterChanges).toEqual([{ type: "other", entry: "Encrypt" }]);
  });

  it("says that signatures are weak if the hash of the document is", async () => {
    const attribute = (type: string, value: Uint8Array): Uint8Array =>
      sequence(oid(type), setOf(value));
    const sha256 = sequence(oid("2.16.840.1.101.3.4.2.1"));
    // As long as the other one
    const sha1 = sequence(oid("1.3.14.3.2.26"), NULL, NULL);
    // The signature itself has a good one
    const file = await forge(
      {
        attributes: async data =>
          setOf(
            attribute("1.2.840.113549.1.9.3", oid("1.2.840.113549.1.7.1")),
            attribute(
              "1.2.840.113549.1.9.4",
              encode(0x04, new Uint8Array(await subtle.digest("SHA-1", source(data)))),
            ),
          ),
        change: made => bytesOf(textOf(made).replaceAll(textOf(sha256), textOf(sha1))),
      },
      await signerFrom("p256-3des"),
    );

    expect((await checkOne(file)).problems).toEqual(["weak"]);
  });

  it("says that signatures are weak if their keys are short", async () => {
    const { privateKey, publicKey } = await subtle.generateKey(
      {
        ...{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        ...{ modulusLength: 1024, publicExponent: Uint8Array.of(1, 0, 1) },
      },
      true,
      ["sign", "verify"],
    );
    const spki = new Uint8Array(await subtle.exportKey("spki", publicKey));
    const signer: Signer = {
      certificates: [certificateFor(spki, "Old")],
      algorithm: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      sign: async data => new Uint8Array(await subtle.sign("RSASSA-PKCS1-v1_5", privateKey, data)),
    };

    expect((await checkOne(await forge({}, signer))).problems).toEqual(["weak"]);
  });

  it("does not fail with signatures that it cannot read", async () => {
    const sha256 = oid("2.16.840.1.101.3.4.2.1");
    const sha224 = oid("2.16.840.1.101.3.4.2.4");
    const cases: [string, Forgery["change"]][] = [
      [
        "unsupported",
        signature => bytesOf(textOf(signature).replaceAll(textOf(sha256), textOf(sha224))),
      ],
      ["damaged", () => new Uint8Array(0)],
      ["damaged", signature => signature.subarray(0, 700)],
      [
        "damaged",
        signature => replaced(signature, oid("1.2.840.113549.1.7.2"), oid("1.2.840.113549.1.7.3")),
      ],
      // The certificate has another number than the signature says
      [
        "damaged",
        signature =>
          replaced(signature, rsa.certificates[0].serial, encode(0x02, new Uint8Array(20))),
      ],
    ];

    for (const [problem, change] of cases) {
      const check = await checkOne(await forge({ change }));

      expect(check.isIntact).toBe(false);
      expect(check.problems as string[]).toEqual([problem]);
    }
  });

  it("gives an empty list for documents without a signature", async () => {
    const pdf = load();

    addSignatureField(pdf, { name: "seller", page: pdf.pages[0] });

    expect(await checkSignatures(savePdf(pdf))).toEqual([]);
    expect(await checkSignatures(source(makePdf({ objects: ONE_PAGE })).buffer)).toEqual([]);
  });

  // An `ArrayBuffer` was not copied, so a change in the meantime could be checked as well
  it("checks the file as it was given, also if it changes while this waits", async () => {
    const file = await sign(load(), rsa);

    for (const given of [file.slice(), file.slice().buffer]) {
      const checks = checkSignatures(given);

      new Uint8Array(given instanceof ArrayBuffer ? given : given.buffer).fill(0);

      const [{ isIntact, signedFile }] = await checks;

      expect(isIntact).toBe(true);
      expect(signedFile).toEqual(file);
    }
  });

  it("knows formats that only have another name", async () => {
    const file = await sign(load(), rsa);
    const pdf = load();

    // The same content, as Brazil calls it
    await saveSignedPdf(pdf, {
      size: 5000,
      entries: { SubFilter: PdfName.of("PBAD.PAdES") },
      sign: async data => {
        const attributes = await signedAttributes(data, rsa);

        return signedData({
          signer: rsa,
          attributes,
          signature: plainBytes(await rsa.sign(source(attributes))),
        });
      },
    });

    expect((await checkOne(savePdf(pdf))).isIntact).toBe(true);
    expect((await checkOne(file)).isIntact).toBe(true);
  });
});
