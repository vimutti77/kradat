/** Checks who has issued a certificate. */

import { PdfError } from "../syntax/errors";
import { fitsKey, isWeak, readAlgorithm } from "./algorithms";
import type { Certificate } from "./certificate";

/** Whether a certificate was signed with the key of another one. */
export async function checkIssuer(
  certificate: Certificate,
  { publicKey }: Certificate,
): Promise<"weak" | "unsupported" | "wrong-issuer" | undefined> {
  try {
    const { data, algorithm: id, signature } = certificate.proof;
    const algorithm = readAlgorithm(id, undefined);
    const fits = algorithm && (await fitsKey(publicKey, algorithm, signature, data));

    if (fits === undefined) {
      return "unsupported";
    }

    if (!fits) {
      return "wrong-issuer";
    }

    return isWeak(publicKey, algorithm) ? "weak" : undefined;
  } catch (error) {
    // One of the two is damaged. There can be others that are not
    if (error instanceof PdfError) {
      return "wrong-issuer";
    }

    throw error;
  }
}
