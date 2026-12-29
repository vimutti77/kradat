import { PdfError } from "kradat";

import { Asn1, sameBytes } from "./asn1";

/** Names in certificates (RFC 5280, 4.1.2.4), the best one for people first */
const NAMES = ["2.5.4.3", "2.5.4.10", "2.5.4.11"];
/** A hash of the key, which signatures can have instead of a name (4.2.1.2) */
const KEY_ID = "2.5.29.14";

/** A certificate says whose key it is, and who vouches for that (RFC 5280). */
export class Certificate {
  /** Whose certificate it is, such as "Mali Jaidee" or "Example Co., Ltd." */
  readonly name: string;
  /** Who has issued it */
  readonly issuerName: string;
  /** The first moment that it is for */
  readonly validFrom: Date;
  /** The last moment that it is for */
  readonly validTo: Date;
  /** The number that its issuer has given to it, as hexadecimal digits */
  readonly serialNumber: string;
  /** @internal The number as it is in the certificate */
  readonly serial: Uint8Array;
  /** @internal The name of the issuer as it is in the certificate */
  readonly issuer: Uint8Array;
  /** @internal The key that checks signatures */
  readonly publicKey: Asn1;
  /** @internal What signatures can call it by, if it has that */
  readonly keyId: Uint8Array | undefined;

  constructor(
    /** The certificate in the format DER */
    readonly bytes: Uint8Array,
  ) {
    const { items } = Asn1.read(bytes).at(0);
    // The version comes first, but can be left out
    const [serial, , issuer, validity, subject, publicKey, ...others] =
      items[0]?.tag === 0xa0 ? items.slice(1) : items;

    if (!publicKey) {
      throw new PdfError("invalid-file", "This is not a certificate");
    }

    this.serial = serial.bytes;
    this.serialNumber = [...serial.content]
      .map(byte => byte.toString(16).padStart(2, "0"))
      .join("");
    this.issuer = issuer.bytes;
    this.issuerName = nameIn(issuer);
    this.name = nameIn(subject);
    this.validFrom = validity.at(0).date;
    this.validTo = validity.at(1).date;
    this.publicKey = publicKey;

    const extensions = others.find(({ tag }) => tag === 0xa3)?.at(0).items ?? [];
    const keyId = extensions.find(extension => extension.at(0).oid === KEY_ID);

    // The value comes last, and is ASN.1 once more
    this.keyId = keyId && Asn1.read(keyId.at(keyId.items.length - 1).octets).octets;
  }

  /**
   * Whether this is the same certificate, to find out if someone you know has signed. Names and
   * serial numbers do not tell: anyone can make a certificate that has the same ones.
   *
   * @param other The certificate that you know
   */
  equals(other: Certificate | undefined): boolean {
    return other !== undefined && sameBytes(this.bytes, other.bytes);
  }
}

/**
 * Read a file with certificates: a single one (DER), or any number of them as text (PEM).
 *
 * @param file The bytes of the file, or its text
 */
export function readCertificates(file: Uint8Array | ArrayBuffer | string): Certificate[] {
  const bytes = typeof file === "string" ? undefined : new Uint8Array(file);
  const text = typeof file === "string" ? file : new TextDecoder().decode(bytes);
  const parts = [
    ...text.matchAll(/-----BEGIN CERTIFICATE-----([\sA-Za-z0-9+/=]+)-----END CERTIFICATE-----/g),
  ];

  if (parts.length === 0) {
    if (!bytes) {
      throw new PdfError("invalid-file", "The text has no certificate");
    }

    return [new Certificate(bytes)];
  }

  return parts.map(([, base64]) => {
    const binary = atob(base64.replace(/\s+/g, ""));

    return new Certificate(Uint8Array.from(binary, char => char.charCodeAt(0)));
  });
}

function nameIn(name: Asn1): string {
  const parts = new Map(
    name.items.flatMap(({ items }) => items.map(part => [part.at(0).oid, part.at(1).text])),
  );

  return NAMES.map(id => parts.get(id)).find(text => text !== undefined) ?? "";
}
