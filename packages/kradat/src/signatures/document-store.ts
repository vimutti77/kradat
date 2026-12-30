/** What a document has for those who check its signatures later on (ETSI EN 319 142-1, 5.4.2). */

import type { PdfDocument } from "../document/document";
import { decodeStream } from "../syntax/filters";
import { PdfDict, PdfName, PdfStream } from "../syntax/values";
import { sameBytes } from "./asn1";
import { certificatesIn } from "./certificate";
import type { Evidence, Proof } from "./revocation";

const KEYS: Record<Proof["kind"], string> = { answer: "OCSPs", list: "CRLs" };

function read(store: PdfDict | undefined, key: string): Uint8Array[] {
  return (store?.array(key) ?? []).flatMap(item => {
    const stream = new PdfDict({ item }).stream("item");

    return stream ? [decodeStream(stream).data] : [];
  });
}

export function readStore({ catalog }: PdfDocument): Evidence {
  const store = catalog.dict("DSS");

  return {
    certificates: read(store, "Certs").flatMap(certificatesIn),
    proofs: (["answer", "list"] as const).flatMap(kind =>
      read(store, KEYS[kind]).map(bytes => ({ kind, bytes })),
    ),
  };
}

/** Add what is not there yet. */
export function addToStore({ catalog, objects }: PdfDocument, evidence: readonly Evidence[]): void {
  const certificates = evidence.flatMap(item => item.certificates);
  const proofs = evidence.flatMap(item => item.proofs);
  const store = catalog.dict("DSS") ?? new PdfDict({ Type: PdfName.of("DSS") });
  const add = (key: string, items: readonly Uint8Array[]): void => {
    const known = read(store, key);
    const refs = [];

    for (const item of items) {
      if (!known.some(other => sameBytes(other, item))) {
        const stream = new PdfStream(new PdfDict(), item);

        // It is packed when the document is saved
        known.push(item);
        refs.push(objects.add(stream));
      }
    }

    if (refs.length > 0) {
      store.set(key, [...(store.array(key) ?? []), ...refs]);
    }
  };

  add(
    "Certs",
    certificates.map(({ bytes }) => bytes),
  );

  for (const kind of ["answer", "list"] as const) {
    add(
      KEYS[kind],
      proofs.filter(proof => proof.kind === kind).map(({ bytes }) => bytes),
    );
  }

  if (!catalog.has("DSS") && ["Certs", ...Object.values(KEYS)].some(key => store.has(key))) {
    catalog.set("DSS", objects.add(store));
  }
}
