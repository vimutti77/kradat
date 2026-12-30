import { copyOfBytes } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { Asn1, sameBytes } from "./asn1";

/** Names in certificates (RFC 5280, 4.1.2.4), the best one for people first */
const NAMES = ["2.5.4.3", "2.5.4.10", "2.5.4.11"];
/** A hash of the key, which signatures can have instead of a name (4.2.1.2) */
const KEY_ID = "2.5.29.14";
const EMAIL = "1.2.840.113549.1.9.1";

/** What a certificate says apart from whose it is (4.2). Lists of revoked ones have them, too (5.2) */
export interface Extension {
  /** Who does not know what it means may not trust the rest */
  isCritical: boolean;
  /** In ASN.1 once more */
  value: Uint8Array;
}

/** A certificate says who owns a key, and which authority has confirmed this (RFC 5280) */
export class Certificate {
  /** The owner of the certificate, such as "Mali Jaidee" or "Example Co., Ltd." */
  readonly name: string;
  /** The authority that issued the certificate */
  readonly issuerName: string;
  /** The start of its validity */
  readonly validFrom: Date;
  /** The end of its validity */
  readonly validTo: Date;
  /** The serial number from the issuer, as hexadecimal digits */
  readonly serialNumber: string;
  /** @internal The number as it is in the certificate */
  readonly serial: Uint8Array;
  /** @internal The name of the issuer as it is in the certificate */
  readonly issuer: Uint8Array;
  /** @internal The key that checks signatures */
  readonly publicKey: Asn1;
  /** @internal What signatures can call it by, if it has that */
  readonly keyId: Uint8Array | undefined;
  /** @internal The parts of its name, in a way that can be compared */
  readonly names: readonly string[];
  /** @internal The same for the one who has issued it */
  readonly issuerNames: readonly string[];
  /** @internal The addresses in its name, where old certificates have them */
  readonly emails: readonly string[];
  /** @internal By their kind. Only version 3 has them */
  readonly extensions: ReadonlyMap<string, Extension>;

  /** @internal */
  constructor(
    /** The certificate in the format DER */
    readonly bytes: Uint8Array,
  ) {
    const { items } = Asn1.read(bytes).at(0);
    const hasVersion = items[0]?.tag === 0xa0;
    // The version comes first, but can be left out
    const [serial, , issuer, validity, subject, publicKey, ...others] = hasVersion
      ? items.slice(1)
      : items;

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

    this.names = comparable(subject);
    this.issuerNames = comparable(issuer);
    this.emails = subject.items
      .flatMap(({ items }) => items)
      .filter(part => part.at(0).oid === EMAIL)
      .map(part => part.at(1).text);

    this.extensions = readExtensions(others.find(({ tag }) => tag === 0xa3)?.at(0));
    this.keyId = this.extension(KEY_ID)?.octets;
  }

  /** @internal What an extension says, if it is there */
  extension(id: string): Asn1 | undefined {
    const extension = this.extensions.get(id);

    return extension && Asn1.read(extension.value);
  }

  /** @internal What its issuer has signed, how, and the signature */
  get proof(): { data: Uint8Array; algorithm: Asn1; signature: Uint8Array } {
    const all = Asn1.read(this.bytes);

    return { data: all.at(0).bytes, algorithm: all.at(1), signature: all.at(2).bits };
  }
}

/**
 * Compare two certificates, for example to find out whether somebody you know signed a document. Do
 * not compare names or serial numbers, because anyone can make a certificate with the same ones.
 *
 * @param one A certificate, such as from a signature. If it is undefined, the result is false
 * @param other The certificate that you know
 */
export const isSameCertificate = (
  one: Certificate | undefined,
  other: Certificate | undefined,
): boolean => one !== undefined && other !== undefined && sameBytes(one.bytes, other.bytes);

/** The certificate in some bytes, or none if they are damaged. */
export function certificatesIn(bytes: Uint8Array): Certificate[] {
  try {
    return [new Certificate(bytes)];
  } catch (error) {
    if (error instanceof PdfError) {
      return [];
    }

    throw error;
  }
}

/**
 * Parse a file with certificates: a single one (DER), or any number of them as text (PEM).
 *
 * @param file The bytes of the file, or its text
 */
export function parseCertificates(file: Uint8Array | ArrayBuffer | string): Certificate[] {
  const bytes = typeof file === "string" ? undefined : copyOfBytes(file);
  const text = typeof file === "string" ? file : new TextDecoder().decode(bytes);
  const parts = [
    ...text.matchAll(/-----BEGIN CERTIFICATE-----([\sA-Za-z0-9+/=]+)-----END CERTIFICATE-----/g),
  ];

  if (parts.length === 0) {
    if (!bytes) {
      throw new PdfError(
        "invalid-file",
        `The text has no certificate${text.includes("-----BEGIN") ? "" : ". It has to be what is in the file, and not its name"}`,
      );
    }

    return [new Certificate(bytes)];
  }

  return parts.map(([, base64]) => {
    const binary = atob(base64.replace(/\s+/g, ""));

    return new Certificate(Uint8Array.from(binary, char => char.charCodeAt(0)));
  });
}

/** What is said by each kind of extension */
export const readExtensions = (list: Asn1 | undefined): Map<string, Extension> =>
  new Map(
    (list?.items ?? []).map(extension => [
      extension.at(0).oid,
      {
        isCritical: extension.items.length > 2 && isTrue(extension.at(1)),
        value: extension.at(extension.items.length - 1).octets,
      },
    ]),
  );

export const isTrue = (value: Asn1 | undefined): boolean =>
  value?.tag === 0x01 && value.content.some(byte => byte !== 0);

/**
 * The parts of a name, from the country down to the person. Certificates can write the same name in
 * other letters, and with other spaces (RFC 5280, 7.1).
 */
export const comparable = (name: Asn1): string[] =>
  name.items.map(({ items }) =>
    JSON.stringify(
      items
        .map(part => [part.at(0).oid, simplify(part.at(1).text)])
        .toSorted(([a], [b]) => (a < b ? -1 : 1)),
    ),
  );

export const simplify = (text: string): string =>
  text.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");

function nameIn(name: Asn1): string {
  const parts = new Map(
    name.items.flatMap(({ items }) => items.map(part => [part.at(0).oid, part.at(1).text])),
  );

  return NAMES.map(id => parts.get(id)).find(text => text !== undefined) ?? "";
}
