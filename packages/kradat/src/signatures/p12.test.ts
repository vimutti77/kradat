import { bytesOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

import type { PdfError } from "../syntax/errors";
import { Asn1, concat, encode, integer, NULL, octetString, oid, sequence, tagged } from "./asn1";
import { loadP12 } from "./p12";
import { source } from "./web-crypto";

const DATA = oid("1.2.840.113549.1.7.1");
const ENCRYPTED_DATA = oid("1.2.840.113549.1.7.6");

const load = (name: string): Uint8Array =>
  readFileSync(`packages/kradat/fixtures/signatures/${name}.p12`);

const failure = (promise: Promise<unknown>): Promise<PdfError> =>
  promise.then(
    () => {
      throw new Error("It worked");
    },
    error => error as PdfError,
  );

/** What the files made by OpenSSL are encrypted with, their password, and whose key they have */
const FILES = {
  rsa: { about: "AES-256", password: "secret", owner: "มะลิ ใจดี" },
  "rsa-windows": { about: "Triple DES and RC2", password: "รหัส-123", owner: "มะลิ ใจดี" },
  "p256-3des": { about: "Triple DES, SHA-384", password: "secret", owner: "Somchai" },
  "p384-aes128": { about: "AES-128, SHA-512", password: "secret", owner: "Somying" },
  "p521-3des-pbes2": { about: "Triple DES, no check", password: "secret", owner: "Somsak" },
  "ed25519-empty": { about: "an empty password", password: "", owner: "Suda" },
};

const ALGORITHMS = {
  rsa: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
  "rsa-windows": { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
  "p256-3des": { name: "ECDSA", hash: "SHA-256" },
  "p384-aes128": { name: "ECDSA", hash: "SHA-384" },
  "p521-3des-pbes2": { name: "ECDSA", hash: "SHA-512" },
  "ed25519-empty": { name: "Ed25519" },
};

describe("loadP12", () => {
  for (const [name, { about, password, owner }] of Object.entries(FILES)) {
    it(`reads ${name}.p12 with ${about}`, async () => {
      const signer = await loadP12(load(name), password);

      expect(signer.certificates.map(certificate => certificate.name)).toEqual([
        owner,
        "kradat Test CA",
      ]);
      expect(signer.algorithm as unknown).toEqual(ALGORITHMS[name as keyof typeof ALGORITHMS]);
      expect((await signer.sign(bytesOf("data"))).byteLength).toBeGreaterThan(63);
      expect((await failure(loadP12(load(name), "wrong"))).code).toBe("password");
    });
  }

  it("takes an ArrayBuffer, too", async () => {
    const { buffer } = Uint8Array.from(load("rsa"));

    expect((await loadP12(buffer, "secret")).certificates).toHaveLength(2);
  });

  // As old versions of Java and Firefox write them
  it("reads files in many parts that do not say their length", async () => {
    const open = (tag: number, ...parts: Uint8Array[]): Uint8Array =>
      concat([Uint8Array.of(tag, 0x80), ...parts, new Uint8Array(2)]);
    const { items } = Asn1.read(load("rsa-windows"));
    const { octets } = items[1].at(1).at(0);
    const parts = Array.from({ length: Math.ceil(octets.length / 1000) }, (_, i) =>
      octetString(octets.subarray(i * 1000, (i + 1) * 1000)),
    );
    const file = open(
      0x30,
      items[0].bytes,
      open(0x30, items[1].at(0).bytes, open(0xa0, open(0x24, ...parts))),
      items[2].bytes,
    );

    expect((await loadP12(file, "รหัส-123")).certificates).toHaveLength(2);
  });

  // Some programs take no bytes for an empty password, and others the zero that ends a text
  it("knows both kinds of an empty password", async () => {
    const content = sequence();
    const salt = new Uint8Array(64).fill(7);
    // RFC 7292, appendix B.2 with one round
    const key = createHash("sha1").update(new Uint8Array(64).fill(3)).update(salt).digest();
    const check = Uint8Array.from(createHmac("sha1", key).update(content).digest());
    const mac = sequence(
      sequence(sequence(oid("1.3.14.3.2.26"), NULL), octetString(check)),
      octetString(salt),
    );
    const file = sequence(integer(3), sequence(DATA, tagged(0, octetString(content))), mac);

    expect((await failure(loadP12(file, ""))).message).toContain("no key");
    expect((await failure(loadP12(file, "x"))).code).toBe("password");
  });

  // The key was looked for with SHA-1 if the file says how large it is
  it("reads everything that a file can say about its encryption", async () => {
    const { certificates } = await loadP12(load("p256-3des"), "secret");
    const { privateKey } = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const exported = new Uint8Array(await crypto.subtle.exportKey("pkcs8", privateKey));
    const bag = (type: number, value: Uint8Array): Uint8Array =>
      sequence(oid(`1.2.840.113549.1.12.10.1.${type}`), tagged(0, value));
    const certificate = sequence(
      oid("1.2.840.113549.1.9.22.1"),
      tagged(0, octetString(certificates[0].bytes)),
    );
    const content = sequence(bag(1, exported), bag(6, sequence(bag(3, certificate))));
    const [salt, iv] = [new Uint8Array(8).fill(1), new Uint8Array(16).fill(2)];
    const secret = await crypto.subtle.importKey("raw", source(bytesOf("pw")), "PBKDF2", false, [
      "deriveKey",
    ]);
    const key = await crypto.subtle.deriveKey(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: 10 },
      secret,
      { name: "AES-CBC", length: 256 },
      false,
      ["encrypt"],
    );
    const data = await crypto.subtle.encrypt({ name: "AES-CBC", iv }, key, source(content));
    const prf = sequence(oid("1.2.840.113549.2.9"), NULL);
    const algorithm = sequence(
      oid("1.2.840.113549.1.5.13"),
      sequence(
        sequence(
          oid("1.2.840.113549.1.5.12"),
          sequence(octetString(salt), integer(10), integer(32), prf),
        ),
        sequence(oid("2.16.840.1.101.3.4.1.42"), octetString(iv)),
      ),
    );
    const encrypted = sequence(DATA, algorithm, encode(0x80, new Uint8Array(data)));
    const safe = sequence(sequence(ENCRYPTED_DATA, tagged(0, sequence(integer(0), encrypted))));
    const file = sequence(integer(3), sequence(DATA, tagged(0, octetString(safe))));
    const signer = await loadP12(file, "pw");

    expect(signer.certificates[0].name).toBe("Somchai");
    expect(await signer.sign(bytesOf("data"))).toHaveLength(64);
  });

  it("says what is wrong with other files", async () => {
    const wrap = (type: Uint8Array, content: Uint8Array): Uint8Array =>
      sequence(integer(3), sequence(type, tagged(0, octetString(content))));

    expect((await failure(loadP12(bytesOf("%PDF-1.7"), ""))).code).toBe("invalid-file");
    expect((await failure(loadP12(wrap(DATA, sequence()), ""))).message).toContain("no key");

    const signed = await failure(loadP12(wrap(oid("1.2.840.113549.1.7.2"), sequence()), ""));

    expect(signed.code).toBe("unsupported");

    const algorithm = sequence(oid("1.2.840.113549.1.12.1.1"), sequence());
    const encrypted = sequence(integer(0), sequence(DATA, algorithm, encode(0x80)));
    const rc4 = sequence(sequence(ENCRYPTED_DATA, tagged(0, encrypted)));

    expect((await failure(loadP12(wrap(DATA, rc4), ""))).message).toContain(
      "1.2.840.113549.1.12.1.1",
    );
  });

  it("does not calculate forever", async () => {
    const mac = sequence(
      sequence(sequence(oid("1.3.14.3.2.26")), octetString(new Uint8Array(20))),
      octetString(new Uint8Array(8)),
      integer(0x7fffffff),
    );
    const content = sequence(DATA, tagged(0, octetString(sequence())));

    expect((await failure(loadP12(sequence(integer(3), content, mac), ""))).code).toBe(
      "unsupported",
    );
  });
});
