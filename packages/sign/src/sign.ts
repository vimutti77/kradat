import { type AllowedChanges, type PdfDocument, PdfError, PdfName, PdfString } from "kradat";

import { Asn1, integer, sequence } from "./asn1";
import { signedAttributes, signedData } from "./cms";
import { curveIn, KEY_TYPES, paramsOf, type Signer } from "./signer";
import { requestTimestamp, TIMESTAMP_SIZE, type TimestampSource } from "./timestamp";
import { source, subtle } from "./web-crypto";

export interface SignOptions {
  /** Who signs, such as what `readP12()` gives */
  signer: Signer;
  /**
   * The name of the field to sign. If there is none with the name, it is added, but cannot be
   * seen. Defaults to a new name.
   */
  field?: string;
  /** Why it is signed */
  reason?: string;
  /** Where it is signed, such as a city */
  location?: string;
  /** How to reach the one who signs, such as a phone number */
  contact?: string;
  /** When it is signed, as the computer knows it. Defaults to now */
  date?: Date;
  /** Let a server confirm the date, which nobody can change then */
  timestamp?: TimestampSource;
  /**
   * Certify the document: say for all later versions of it which changes are allowed. Only the
   * first signature can do that. `forms` is filling in and signing, `comments` is that as well.
   */
  allowedChanges?: AllowedChanges;
}

/**
 * Sign a document. Gives the signed file, as `pdf.save()` does. The document goes on from there, so
 * more signatures and later changes keep this one valid.
 */
export async function sign(pdf: PdfDocument, options: SignOptions): Promise<Uint8Array> {
  const { signer, field, allowedChanges, timestamp, date = new Date() } = options;
  const [certificate] = signer.certificates;
  const text = (value: string | undefined) =>
    value === undefined ? undefined : PdfString.ofText(value);

  if (!certificate) {
    throw new PdfError("invalid-use", "A signature needs the certificate of its key");
  }

  if (!KEY_TYPES[signer.algorithm.name].includes(certificate.publicKey.at(0).at(0).oid)) {
    throw new PdfError(
      "invalid-use",
      `The certificate of "${certificate.name}" is not for a key for ${signer.algorithm.name}`,
    );
  }

  // Everything but the signature itself has the same size each time, and that is never larger
  // than the key of the certificate and what is around it
  const sample = signedData({
    signer,
    attributes: await signedAttributes(new Uint8Array(0), signer),
    signature: new Uint8Array(certificate.publicKey.bytes.length + 64),
  });

  return pdf.saveSigned(
    {
      field,
      allowedChanges,
      size: sample.length + (timestamp === undefined ? 0 : TIMESTAMP_SIZE),
      entries: {
        Filter: PdfName.of("Adobe.PPKLite"),
        SubFilter: PdfName.of("ETSI.CAdES.detached"),
        M: PdfString.ofDate(date),
        Name: text(certificate.name),
        Reason: text(options.reason),
        Location: text(options.location),
        ContactInfo: text(options.contact),
      },
    },
    async data => {
      const attributes = await signedAttributes(data, signer);
      const signature = await makeSignature(attributes, signer);

      return signedData({
        signer,
        attributes,
        signature,
        timestamp:
          timestamp === undefined ? undefined : await requestTimestamp(signature, timestamp),
      });
    },
  );
}

/** Sign, and see if the signature is good. Others would only find out when they open the file. */
async function makeSignature(data: Uint8Array, signer: Signer): Promise<Uint8Array> {
  const { publicKey, name } = signer.certificates[0];
  const { algorithm } = signer;
  const made = await signer.sign(source(data));
  const id = publicKey.at(0);
  const curve = curveIn(id);
  let signature = made;
  let numbers = made;

  if (algorithm.name === "ECDSA") {
    // Web Crypto has the two numbers one after the other, and signatures have them in ASN.1
    if (curve && made.length === curve.size * 2) {
      signature = sequence(
        integer(made.subarray(0, curve.size)),
        integer(made.subarray(curve.size)),
      );
    } else if (curve) {
      numbers = joinNumbers(made, curve.size);
    }
  }

  let key: CryptoKey;

  try {
    key = await subtle().importKey(
      "spki",
      source(publicKey.bytes),
      algorithm.name === "ECDSA" ? { ...algorithm, namedCurve: curve?.name } : algorithm,
      false,
      ["verify"],
    );
  } catch {
    // The key is of a kind that a service or a device knows, but not the platform
    return signature;
  }

  if (!(await subtle().verify(paramsOf(algorithm), key, source(numbers), source(data)))) {
    throw new PdfError(
      "invalid-use",
      `The signature does not fit the certificate of "${name}". It is that of another key, or ` +
        "something else was signed, such as a hash of the bytes",
    );
  }

  return signature;
}

/** The two numbers of an ECDSA signature, each with as many bytes as the curve needs */
function joinNumbers(signature: Uint8Array, size: number): Uint8Array {
  const joined = new Uint8Array(size * 2);

  for (const i of [0, 1]) {
    const number = Asn1.read(signature).at(i).content;
    const start = number.findIndex(byte => byte !== 0);
    const bytes = number.subarray(Math.max(start, 0));

    joined.set(bytes, size * (i + 1) - bytes.length);
  }

  return joined;
}
