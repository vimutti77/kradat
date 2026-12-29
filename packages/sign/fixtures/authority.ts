/** Makes certificates and timestamps for tests, with everything that can be wrong with them. */

import { hashId } from "../src/algorithms";
import { Asn1, encode, integer, octetString, oid, sequence, setOf, Tag, tagged } from "../src/asn1";
import { Certificate } from "../src/certificate";
import { Id } from "../src/cms";
import type { Signer } from "../src/signer";
import { digest, source } from "../src/web-crypto";

/** Somebody with a certificate and its key */
export interface Owner extends Signer {
  certificate: Certificate;
  /** As it is in the certificate */
  name: Uint8Array;
  key: CryptoKeyPair;
}

export interface CertificateOptions {
  /** Who vouches for it. Defaults to itself */
  issuer?: Owner;
  key?: CryptoKeyPair;
  from?: Date;
  to?: Date;
  /** Whether it may vouch for others */
  isAuthority?: boolean;
  /** Instead of those that authorities and people have */
  extensions?: readonly Uint8Array[];
  /** Use SHA-1 to vouch for it */
  isOld?: boolean;
}

const CURVE = { name: "ECDSA", namedCurve: "P-256" } as const;
const TRUE = encode(0x01, Uint8Array.of(0xff));

let count = 0;

const text = (tag: number, value: string): Uint8Array =>
  encode(tag, new TextEncoder().encode(value));

const time = (date: Date): Uint8Array =>
  text(Tag.generalizedTime, date.toISOString().replace(/[-:T]|\.\d+/g, ""));

/** A name of parts, such as `["2.5.4.3", "Mali"]`. The tag is how their letters are written */
export const nameOf = (parts: readonly (readonly [string, string])[], tag = 0x0c): Uint8Array =>
  sequence(...parts.map(([id, value]) => setOf(sequence(oid(id), text(tag, value)))));

const extension = (id: string, value: Uint8Array, isCritical = false): Uint8Array =>
  sequence(oid(id), ...(isCritical ? [TRUE] : []), octetString(value));

export const may = {
  sign: extension("2.5.29.15", encode(Tag.bitString, Uint8Array.of(6, 0xc0)), true),
  vouch: extension("2.5.29.15", encode(Tag.bitString, Uint8Array.of(1, 0x06)), true),
};

export const forUses = (...ids: readonly string[]): Uint8Array =>
  extension("2.5.29.37", sequence(...ids.map(oid)));

/** That it is an authority, and how many can be between it and a person */
export const authority = (...maxBetween: readonly number[]): Uint8Array =>
  extension("2.5.29.19", sequence(TRUE, ...maxBetween.map(integer)), true);

/** The same for one that forgets to say that it is one, which has no meaning */
export const halfAuthority = extension("2.5.29.19", sequence(integer(1)), true);

/** Another name of the owner, or one in the rules of an authority */
export const other = {
  email: (value: string): Uint8Array => text(0x81, value),
  domain: (value: string): Uint8Array => text(0x82, value),
  address: (...bytes: readonly number[]): Uint8Array => encode(0x87, Uint8Array.from(bytes)),
  person: (name: Uint8Array): Uint8Array => encode(0xa4, name),
};

export const otherNames = (...names: readonly Uint8Array[]): Uint8Array =>
  extension("2.5.29.17", sequence(...names));

/** The names that an authority may vouch for, and those that it may not */
export const nameRules = (
  allowed: readonly Uint8Array[],
  forbidden: readonly Uint8Array[] = [],
): Uint8Array =>
  extension(
    "2.5.29.30",
    sequence(
      ...[allowed, forbidden].flatMap((names, i) =>
        names.length > 0 ? [tagged(i, ...names.map(name => sequence(name)))] : [],
      ),
    ),
    true,
  );

export const unknownRule = extension("1.2.3.4", integer(1), true);

/** Make a key and a certificate for it. The name is one for people, or a whole one. */
export async function certify(
  owner: string | Uint8Array,
  options: CertificateOptions = {},
): Promise<Owner> {
  const { issuer, isAuthority = false, isOld = false } = options;
  const from = options.from ?? new Date("2020-01-01");
  const to = options.to ?? new Date("2099-12-31");
  const key = options.key ?? (await crypto.subtle.generateKey(CURVE, true, ["sign", "verify"]));
  const name = typeof owner === "string" ? nameOf([["2.5.4.3", owner]]) : owner;
  const algorithm = sequence(oid(isOld ? "1.2.840.10045.4.1" : "1.2.840.10045.4.3.2"));
  const extensions =
    options.extensions ?? (isAuthority ? [authority(), may.vouch] : [may.sign]);
  const data = sequence(
    ...(extensions.length > 0 ? [tagged(0, integer(2))] : []),
    ...[integer(++count), algorithm, issuer?.name ?? name, sequence(time(from), time(to)), name],
    new Uint8Array(await crypto.subtle.exportKey("spki", key.publicKey)),
    ...(extensions.length > 0 ? [tagged(3, sequence(...extensions))] : []),
  );
  const signature = await signWith(issuer?.key ?? key, data, isOld ? "SHA-1" : "SHA-256");
  const bits = encode(Tag.bitString, new Uint8Array(1), signature);
  const certificate = new Certificate(sequence(data, algorithm, bits));

  return {
    certificate,
    certificates: [certificate],
    ...{ name, key },
    algorithm: { name: "ECDSA", hash: "SHA-256" },
    sign: bytes => signWith(key, bytes),
  };
}

async function signWith(
  { privateKey }: CryptoKeyPair,
  data: Uint8Array,
  hash = "SHA-256",
): Promise<Uint8Array> {
  const made = await crypto.subtle.sign({ name: "ECDSA", hash }, privateKey, source(data));

  return sequence(integer(new Uint8Array(made, 0, 32)), integer(new Uint8Array(made, 32)));
}

/** Confirm that some bytes were there at a date (RFC 3161), for `timestamp` of `sign()`. */
export const clock =
  (server: Signer, date: Date) =>
  async (request: Uint8Array): Promise<Uint8Array> => {
    const [, imprint, nonce] = Asn1.read(request).items;

    return sequence(sequence(integer(0)), await confirm(server, date, imprint.bytes, nonce.bytes));
  };

/** The same without the request, for the date of a whole document. */
export const confirmDocument = async (
  server: Signer,
  date: Date,
  data: Uint8Array,
): Promise<Uint8Array> =>
  confirm(server, date, sequence(hashId("SHA-256"), octetString(await digest("SHA-256", data))));

async function confirm(
  { certificates, sign }: Signer,
  date: Date,
  imprint: Uint8Array,
  ...nonce: readonly Uint8Array[]
): Promise<Uint8Array> {
  const info = sequence(integer(1), oid("1.2.3"), imprint, integer(1), time(date), ...nonce);
  const attributes = [
    sequence(oid(Id.contentType), setOf(oid(Id.timestampInfo))),
    sequence(oid(Id.messageDigest), setOf(octetString(await digest("SHA-256", info)))),
  ];
  const [own] = certificates;
  const hash = hashId("SHA-256");

  return sequence(
    oid(Id.signedData),
    tagged(
      0,
      sequence(
        integer(3),
        setOf(hash),
        sequence(oid(Id.timestampInfo), tagged(0, octetString(info))),
        tagged(0, ...certificates.map(({ bytes }) => bytes)),
        setOf(
          sequence(
            ...[integer(1), sequence(own.issuer, own.serial), hash],
            encode(0xa0, Asn1.read(setOf(...attributes)).content),
            sequence(oid("1.2.840.10045.4.3.2")),
            octetString(await sign(source(setOf(...attributes)))),
          ),
        ),
      ),
    ),
  );
}
