import { bytesOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { parseCertificates } from "./certificate";

const pem = readFileSync("packages/kradat/fixtures/signatures/ca.pem", "utf8");

describe("parseCertificates", () => {
  it("reads a certificate as text or as bytes", () => {
    const [certificate] = parseCertificates(pem);

    expect(certificate.name).toBe("kradat Test CA");
    expect(certificate.issuerName).toBe("kradat Test CA");
    expect(certificate.validTo.getTime() - certificate.validFrom.getTime()).toBe(
      36_500 * 24 * 3600 * 1000,
    );
    expect(certificate.serialNumber).toMatch(/^[0-9a-f]{38,40}$/);
    expect(parseCertificates(certificate.bytes)[0].serialNumber).toBe(certificate.serialNumber);
    expect(parseCertificates(bytesOf(pem))[0].bytes).toEqual(certificate.bytes);
  });

  it("reads several, with other text in between", () => {
    expect(parseCertificates(`subject=One\n${pem}\nsubject=Two\r\n${pem}`)).toHaveLength(2);
  });

  it("refuses everything else", () => {
    expect(() => parseCertificates("hello")).toThrow("no certificate");
    expect(() => parseCertificates(bytesOf("hello"))).toThrow("ASN.1");
    expect(() => parseCertificates(Uint8Array.of(0x30, 2, 0x30, 0))).toThrow("not a certificate");
  });
});
