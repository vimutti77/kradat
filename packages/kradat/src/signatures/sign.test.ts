import { makePdf, makeTrueType, ONE_PAGE } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { addTextBoxAnnotation } from "../annotations/add-comments";
import { getAnnotations } from "../annotations/annotation";
import { updateAnnotation } from "../annotations/update-annotation";
import type { PdfDocument } from "../document/document";
import { flattenPdf } from "../document/flatten";
import { loadPdf } from "../document/load";
import type { PdfPage } from "../document/page";
import { protectPdf } from "../document/protect";
import { savePdf } from "../document/save";
import { loadFont } from "../fonts/font";
import { addSignatureField, addTextField } from "../forms/add-field";
import { fillForm } from "../forms/fill-form";
import { flattenForm } from "../forms/flatten-form";
import { getSignatureField, getTextField } from "../forms/get-fields";
import { updateField } from "../forms/update-field";
import { plainBytes } from "../syntax/bytes";
import type { PdfError } from "../syntax/errors";
import { extractText } from "../text/extract-text";
import { Asn1, concat, encode, integer, octetString, sequence } from "./asn1";
import { checkSignatures } from "./check-signatures";
import { loadP12 } from "./p12";
import { sign, type SignOptions } from "./sign";
import { createSigner, type Signer } from "./signer";
import { source } from "./web-crypto";

const { subtle } = crypto;

const signerFrom = (name: string, password = "secret"): Promise<Signer> =>
  loadP12(readFileSync(`packages/kradat/fixtures/signatures/${name}.p12`), password);

const load = (): PdfDocument => loadPdf(makePdf({ objects: ONE_PAGE }));

const failure = (promise: Promise<unknown>): Promise<PdfError> =>
  promise.then(
    () => {
      throw new Error("It worked");
    },
    error => error as PdfError,
  );

function flattened(file: Uint8Array): PdfPage {
  const pdf = loadPdf(file);

  flattenForm(pdf);

  return pdf.pages[0];
}

/** The parts of a signature that tests look at, and the bytes that it is for */
function read(file: Uint8Array, name = "Signature1") {
  const dict = getSignatureField(loadPdf(file), name).signature;
  const [, end, start, length] = dict?.array("ByteRange") as number[];
  const content = Asn1.read(dict?.string("Contents")?.bytes as Uint8Array);
  const data = content.at(1).at(0);
  const info = data.items[data.items.length - 1].at(0);

  return {
    dict,
    data: Uint8Array.from([...file.subarray(0, end), ...file.subarray(start, start + length)]),
    certificates: data.tagged(0)?.items ?? [],
    info,
    // They are signed as a set, and stored as `[0]`
    signed: encode(0x31, info.at(3).content),
    algorithm: info.at(4),
    signature: info.at(5).octets,
    timestamp: info.tagged(1)?.at(0),
  };
}

/** The value of one of the attributes that are signed */
const attribute = (signed: Uint8Array, id: string): Asn1 | undefined =>
  Asn1.read(signed)
    .items.find(item => item.at(0).oid === id)
    ?.at(1)
    .at(0);

const CASES: Record<string, { password?: string; hash: string; algorithm: string }> = {
  rsa: { hash: "SHA-256", algorithm: "1.2.840.113549.1.1.1" },
  "p256-3des": { hash: "SHA-256", algorithm: "1.2.840.10045.4.3.2" },
  "p384-aes128": { hash: "SHA-384", algorithm: "1.2.840.10045.4.3.3" },
  "p521-3des-pbes2": { hash: "SHA-512", algorithm: "1.2.840.10045.4.3.4" },
  "ed25519-empty": { password: "", hash: "SHA-512", algorithm: "1.3.101.112" },
};

describe("sign", () => {
  for (const [name, { password, hash, algorithm }] of Object.entries(CASES)) {
    it(`signs with ${name}.p12`, async () => {
      const signer = await signerFrom(name, password);
      const file = await sign(load(), signer);
      const parts = read(file);
      const [own] = signer.certificates;
      const certificate = attribute(parts.signed, "1.2.840.113549.1.9.16.2.47")?.at(0).at(0);

      expect(attribute(parts.signed, "1.2.840.113549.1.9.4")?.octets).toEqual(
        new Uint8Array(await subtle.digest(hash, parts.data)),
      );
      expect(certificate?.items.at(-1)?.octets).toEqual(
        new Uint8Array(await subtle.digest(hash, source(own.bytes))),
      );
      // The name of the hash has to be left out if it is SHA-256
      expect(certificate?.items).toHaveLength(hash === "SHA-256" ? 1 : 2);
      expect(parts.algorithm.at(0).oid).toBe(algorithm);
      expect(parts.certificates).toHaveLength(2);
    });
  }

  // `sign()` compares the signature with the certificate by itself, and this is not that code
  it("makes signatures that Web Crypto accepts", async () => {
    const signer = await signerFrom("rsa");
    const { signed, signature } = read(await sign(load(), signer));
    const key = await subtle.importKey(
      "spki",
      source(signer.certificates[0].publicKey.bytes),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );

    expect(await subtle.verify("RSASSA-PKCS1-v1_5", key, source(signature), source(signed))).toBe(
      true,
    );
  });

  // It was a RangeError
  it("needs a valid date", async () => {
    await expect(
      sign(load(), await signerFrom("rsa"), { date: new Date("31/12/2026") }),
    ).rejects.toThrow("The date has to be a valid Date, and cannot be an invalid one");
  });

  it("says who has signed, when, where and why", async () => {
    const file = await sign(load(), await signerFrom("rsa"), {
      reason: "ตรวจรับงานแล้ว",
      location: "กรุงเทพฯ",
      contact: "02 123 4567",
      date: new Date("2026-12-31T23:59:59+07:00"),
    });
    const { dict } = read(file);

    expect(dict?.name("Filter")).toBe("Adobe.PPKLite");
    expect(dict?.name("SubFilter")).toBe("ETSI.CAdES.detached");
    expect(dict?.text("Name")).toBe("มะลิ ใจดี");
    expect(dict?.text("Reason")).toBe("ตรวจรับงานแล้ว");
    expect(dict?.text("Location")).toBe("กรุงเทพฯ");
    expect(dict?.text("ContactInfo")).toBe("02 123 4567");
    expect(dict?.text("M")).toBe("D:20261231165959Z");
  });

  it("lets several people sign", async () => {
    const pdf = load();

    addSignatureField(
      pdf,
      { name: "buyer", page: pdf.pages[0] },
      { x: 10, y: 10, width: 80, height: 30 },
    );

    const first = await sign(pdf, await signerFrom("rsa"), { field: "buyer" });
    const second = await sign(loadPdf(first), await signerFrom("p256-3des"));

    expect(second.subarray(0, first.length)).toEqual(first);
    expect(read(second, "buyer").data).toEqual(read(first, "buyer").data);
    expect(read(second).dict?.text("Name")).toBe("Somchai");
  });

  // A font has only the letters that are used. The next letter wrote it again, in the part that was signed
  it("stays valid if the document gets letters that its fonts did not have", async () => {
    const pdf = load();
    const [page] = pdf.pages;
    const signer = await signerFrom("rsa");
    const font = loadFont(
      makeTrueType([
        { width: 500 },
        { chars: "A", width: 600, box: [50, 0, 550, 500] },
        { chars: "B", width: 600, box: [50, 0, 450, 500] },
        { chars: "C", width: 600, box: [50, 0, 350, 500] },
      ]),
    );

    for (const [i, name] of ["seller", "buyer"].entries()) {
      addTextField(pdf, { name, page, x: 10, y: 10 + i * 30, width: 80, height: 20 }, { font });
    }

    fillForm(pdf, { seller: "A" });
    await sign(pdf, signer, { allowedChanges: "forms" });
    fillForm(pdf, { buyer: "BC" });

    const file = await sign(pdf, signer);

    expect((await checkSignatures(file)).map(({ isIntact }) => isIntact)).toEqual([true, true]);
    expect(extractText(flattened(file)).text).toBe("A\nBC");
  });

  // The document continued with another font, because the first one is signed. Whoever opened the file later looked for
  // the letters in only one of the two, so names lost letters
  it("finds all letters of a font that got new ones after a signature", async () => {
    const pdf = load();
    const [page] = pdf.pages;
    const signer = await signerFrom("rsa");
    const font = loadFont(
      makeTrueType([
        { width: 500 },
        { chars: "A", width: 600, box: [50, 0, 550, 500] },
        { chars: "B", width: 600, box: [50, 0, 450, 500] },
        { chars: "C", width: 600, box: [50, 0, 350, 500] },
      ]),
    );
    const at = { page, x: 10, width: 80, height: 20 };

    for (const [i, name] of ["seller", "buyer"].entries()) {
      addTextField(pdf, { name, y: 10 + i * 30, ...at }, { font });
    }

    const box = addTextBoxAnnotation(page, { text: "A", x: 100, y: 10 }, { font, width: 90 });

    fillForm(pdf, { seller: "A" });
    await sign(pdf, signer, { allowedChanges: "comments" });
    fillForm(pdf, { buyer: "BC" });
    updateAnnotation(box, { contents: "CB" });

    const file = await sign(pdf, signer);

    for (const values of [{ buyer: "BC" }, { buyer: "B" }, { seller: "" }]) {
      const warnings: string[] = [];
      const again = loadPdf(file, { onWarning: ({ message }) => warnings.push(message) });

      fillForm(again, values);
      updateField(getTextField(again, "buyer"), { align: "right" });
      updateAnnotation(
        getAnnotations(again.pages[0]).find(({ type }) => type === "FreeText")!,
        {
          contents: "BC",
        },
      );

      const { seller, buyer } = { seller: "A", buyer: "BC", ...values };
      const whole = loadPdf(savePdf(again, { incremental: false }));

      flattenPdf(whole);

      const { text } = extractText(whole.pages[0]);

      expect(text.split(/\s+/).toSorted()).toEqual(
        [seller, buyer, "BC"].filter(Boolean).toSorted(),
      );
      expect(warnings.filter(message => !message.includes("signature"))).toEqual([]);
    }
  });

  it("signs protected documents", async () => {
    const pdf = load();

    protectPdf(pdf, { userPassword: "secret" });

    const file = await sign(pdf, await signerFrom("rsa"), { reason: "Agreed" });
    const again = loadPdf(file, { password: "secret" });
    const { signature } = getSignatureField(again, "Signature1");

    expect(signature?.text("Reason")).toBe("Agreed");
    expect(Asn1.read(signature?.string("Contents")?.bytes as Uint8Array).at(0).oid).toBe(
      "1.2.840.113549.1.7.2",
    );
  });

  it("signs with keys from Web Crypto", async () => {
    const [certificate] = (await signerFrom("rsa")).certificates;
    const { privateKey, publicKey } = await subtle.generateKey(
      {
        name: "RSA-PSS",
        hash: "SHA-512",
        modulusLength: 2048,
        publicExponent: Uint8Array.of(1, 0, 1),
      },
      true,
      ["sign", "verify"],
    );
    // As if the certificate were for the new key
    const own = Object.create(certificate, {
      publicKey: { value: Asn1.read(new Uint8Array(await subtle.exportKey("spki", publicKey))) },
    });
    const signer = await createSigner({ key: privateKey, certificates: [own] });
    const { signed, signature, algorithm } = read(await sign(load(), signer));
    const params = { name: "RSA-PSS", saltLength: 64 };

    expect(signer.algorithm as unknown).toEqual({ name: "RSA-PSS", hash: "SHA-512" });
    expect(algorithm.at(0).oid).toBe("1.2.840.113549.1.1.10");
    expect(algorithm.at(1).at(2).at(0).integer).toBe(64);
    expect(await subtle.verify(params, publicKey, source(signature), source(signed))).toBe(true);
  });

  it("takes both formats of ECDSA signatures", async () => {
    const signer = await signerFrom("p256-3des");
    let made = new Uint8Array(0);
    const service: Signer = {
      ...signer,
      sign: async data => {
        const raw = plainBytes(await signer.sign(data));

        made = Uint8Array.from(sequence(integer(raw.subarray(0, 32)), integer(raw.subarray(32))));

        return made;
      },
    };

    // Each number has a zero at the start, or is shorter, in some of them
    for (let i = 0; i < 20; i++) {
      const { signature } = read(await sign(load(), service));

      expect(signature).toEqual(made);
    }
  });

  it("notices signatures that nobody would accept", async () => {
    const signer = await signerFrom("rsa");
    const other = await signerFrom("p256-3des");
    const original = makePdf({ objects: ONE_PAGE });
    const pdf = loadPdf(original);
    const attempt = (changes: Partial<Signer>): Promise<PdfError> =>
      failure(sign(pdf, { ...signer, ...changes }));
    // What services that want a hash do with one
    const hashed = await attempt({
      sign: async data => signer.sign(new Uint8Array(await subtle.digest("SHA-256", source(data)))),
    });

    expect(hashed.code).toBe("invalid-use");
    expect(hashed.message).toContain('does not match the certificate of "มะลิ ใจดี"');
    expect((await attempt({ certificates: other.certificates })).message).toContain(
      'The certificate of "Somchai" does not belong to a key for RSASSA-PKCS1-v1_5',
    );
    expect((await attempt({ certificates: [] })).message).toContain("needs the certificate");
    expect((await attempt({ sign: () => Promise.reject(new Error("Wrong PIN")) })).message).toBe(
      "Wrong PIN",
    );
    expect(pdf.isSigned).toBe(false);
    expect(savePdf(pdf, { incremental: true })).toEqual(original);
  });
});

describe("createSigner", () => {
  it("refuses keys that cannot sign, or not safely", async () => {
    const { certificates } = await signerFrom("rsa");
    const generate = (algorithm: object, usages: KeyUsage[]): Promise<CryptoKeyPair> =>
      subtle.generateKey(algorithm as EcKeyGenParams, false, usages);
    const rsa = { modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1) };
    const old = await generate({ ...rsa, name: "RSASSA-PKCS1-v1_5", hash: "SHA-1" }, [
      "sign",
      "verify",
    ]);
    const exchange = await generate({ name: "ECDH", namedCurve: "P-256" }, ["deriveBits"]);

    expect((await failure(createSigner({ key: old.privateKey, certificates }))).message).toContain(
      "SHA-1 are not safe",
    );
    expect((await failure(createSigner({ key: exchange.privateKey, certificates }))).code).toBe(
      "unsupported",
    );
    expect((await failure(createSigner({ key: old.privateKey, certificates: [] }))).code).toBe(
      "invalid-use",
    );
  });

  // All other functions took an `ArrayBuffer`, which is what `exportKey()` gives. Here, it was an error of JavaScript
  it("takes the bytes of a key, also in an ArrayBuffer", async () => {
    const { certificates } = await signerFrom("rsa");
    const algorithm = { name: "ECDSA", namedCurve: "P-256" };
    const keys = await subtle.generateKey(algorithm, true, ["sign", "verify"]);
    const exported = await subtle.exportKey("pkcs8", keys.privateKey);
    const data = Uint8Array.of(1, 2, 3);

    for (const key of [exported, new Uint8Array(exported)]) {
      const signer = await createSigner({ key, certificates });
      const signature = plainBytes(await signer.sign(data));

      expect(signer.algorithm as unknown).toEqual({ name: "ECDSA", hash: "SHA-256" });
      expect(
        await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, keys.publicKey, signature, data),
      ).toBe(true);
    }
  });

  // It was the error of the platform, which is another one everywhere
  it("says that a key is damaged", async () => {
    const { certificates } = await signerFrom("rsa");
    const kind = certificates[0].publicKey.at(0).bytes;
    const key = sequence(integer(0), kind, octetString(new Uint8Array(8)));

    expect((await failure(createSigner({ key, certificates }))).message).toBe("The key is damaged");
  });
});

describe("timestamps", () => {
  const TOKEN = "1.2.840.113549.1.9.16.2.14";

  /** Answers like a server, but without a signature of its own */
  const answer =
    (changes: { status?: number; hash?: Uint8Array; nonce?: Uint8Array } = {}) =>
    async (request: Uint8Array): Promise<Uint8Array> => {
      const [, imprint, nonce] = Asn1.read(request).items;
      const { status = 0 } = changes;
      const hash = changes.hash
        ? sequence(imprint.at(0).bytes, octetString(changes.hash))
        : imprint.bytes;
      const id = imprint.at(0).at(0).bytes;
      const info = sequence(
        integer(1),
        id,
        hash,
        integer(5),
        encode(0x18),
        changes.nonce ?? nonce.bytes,
      );
      const content = sequence(id, encode(0xa0, octetString(info)));
      const token = sequence(id, encode(0xa0, sequence(integer(3), encode(0x31), content)));

      return sequence(sequence(integer(status)), token);
    };

  const signWith = async (timestamp: SignOptions["timestamp"]): Promise<Uint8Array> =>
    sign(load(), await signerFrom("rsa"), { timestamp });

  it("are put next to the signature that they are for", async () => {
    let imprint: Uint8Array | undefined;
    const file = await signWith(request => {
      imprint = Asn1.read(request).at(1).at(1).octets;

      return answer()(request);
    });
    const { signature, timestamp } = read(file);

    expect(timestamp?.at(0).oid).toBe(TOKEN);
    expect(new Uint8Array(await subtle.digest("SHA-256", source(signature)))).toEqual(
      Uint8Array.from(imprint ?? []),
    );
  });

  // Web Crypto and fetch() give this kind of bytes, so everyone who signs with them had to know it
  it("can be an ArrayBuffer, as the signature can", async () => {
    const signer = await signerFrom("rsa");
    const plain = (bytes: Uint8Array | ArrayBuffer): ArrayBuffer =>
      Uint8Array.from(plainBytes(bytes)).buffer;
    const file = await sign(
      load(),
      { ...signer, sign: async data => plain(await signer.sign(data)) },
      { timestamp: async request => plain(await answer()(request)) },
    );

    expect(read(file).timestamp?.at(0).oid).toBe(TOKEN);
  });

  it("come from a server", async () => {
    let seen = "";
    const server = createServer((request, response) => {
      const parts: Uint8Array[] = [];

      seen = `${request.method} ${request.headers["content-type"]}`;
      request.on("data", (part: Uint8Array) => parts.push(part));
      request.on("end", () => {
        response.statusCode = request.url === "/broken" ? 503 : 200;
        void answer()(concat(parts)).then(bytes => response.end(bytes));
      });
    });

    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));

    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      expect(read(await signWith(url)).timestamp).toBeDefined();
      expect(seen).toBe("POST application/timestamp-query");

      const broken = await failure(signWith(new URL("/broken", url)));

      expect(broken.code).toBe("network");
      expect(broken.message).toContain("503");
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }

    expect((await failure(signWith(url))).message).toContain("cannot be reached");
  });

  it("are refused if they are for something else", async () => {
    const wrong = [
      answer({ hash: new Uint8Array(32) }),
      answer({ nonce: integer(1) }),
      answer({ status: 2 }),
      () => Promise.resolve(new Uint8Array(0)),
      () => Promise.resolve(sequence(sequence(integer(0)))),
    ];

    for (const timestamp of wrong) {
      expect((await failure(signWith(timestamp))).code).toBe("network");
    }
  });
});
