/**
 * Makes documents that OpenSSL 3 or later has signed, in ways that `sign()` does not: with old
 * formats, and with what other programs choose. Run it with `bun packages/kradat/fixtures/signatures/make-signed.ts`.
 * The key is that of `rsa.p12`.
 */

import { makePdf, ONE_PAGE } from "@kradat/test-utils";
import { loadPdf } from "../../src/document/load";
import { PdfName, PdfString } from "../../src/syntax/values";
import { saveSignedPdf } from "../../src/document/save-signed";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import { octetString } from "../../src/signatures/asn1";
import { parseCertificates } from "../../src/signatures/certificate";
import { loadP12 } from "../../src/signatures/p12";
import { sign } from "../../src/signatures/sign";

const HERE = import.meta.dirname;
const TMP = `${HERE}/tmp`;
const SIZE = 4096;

mkdirSync(TMP);

const openssl = (...args: string[]): void => {
  // Git Bash on Windows takes names in certificates for paths otherwise
  const env = { ...process.env, MSYS_NO_PATHCONV: "1", MSYS2_ARG_CONV_EXCL: "*" };
  const { status, stderr } = spawnSync("openssl", args, { cwd: TMP, env });

  if (status !== 0) {
    throw new Error(`openssl ${args.join(" ")}\n${String(stderr)}`);
  }
};

openssl(
  "pkcs12",
  "-in",
  "../rsa.p12",
  "-passin",
  "pass:secret",
  "-noenc",
  "-nocerts",
  "-out",
  "key",
);
openssl(
  "pkcs12",
  "-in",
  "../rsa.p12",
  "-passin",
  "pass:secret",
  "-clcerts",
  "-nokeys",
  "-out",
  "crt",
);

// Servers that confirm dates need a certificate that is only for that
writeFileSync(`${TMP}/serial`, "01");
writeFileSync(
  `${TMP}/ts.cnf`,
  [
    "[tsa]",
    "serial = serial",
    "signer_cert = clock.crt",
    "signer_key = clock.key",
    "signer_digest = sha256",
    "default_policy = 1.2.3.4",
    "digests = sha1, sha256, sha384, sha512",
    "ess_cert_id_alg = sha256",
  ].join("\n"),
);
openssl(
  ...["req", "-x509", "-newkey", "rsa:2048", "-noenc", "-keyout", "clock.key", "-out", "clock.crt"],
  ...["-days", "36500", "-subj", "/O=Example/CN=Clock"],
  ...["-addext", "extendedKeyUsage=critical,timeStamping"],
);

// The one in `rsa.p12` has no hash of its key. This one is long, to come after that of the clock
openssl(
  ...["req", "-x509", "-key", "key", "-out", "key-id.crt", "-days", "36500"],
  ...[
    "-subj",
    "/O=Example/OU=Everyone who has a certificate with a hash of the key/CN=Key Id",
    "-addext",
    "keyUsage=critical,digitalSignature",
  ],
);

/** A timestamp, with the certificate of the server */
function timestamp(data: Uint8Array, ...options: string[]): Uint8Array {
  writeFileSync(`${TMP}/data`, data);
  openssl("ts", "-query", "-data", "data", "-sha256", "-cert", "-out", "query");
  openssl(
    "ts",
    "-reply",
    "-config",
    "ts.cnf",
    "-section",
    "tsa",
    "-queryfile",
    "query",
    ...options,
    "-out",
    "reply",
  );

  return readFileSync(`${TMP}/reply`);
}

function cms(data: Uint8Array, certificate: string, ...options: string[]): Uint8Array {
  writeFileSync(`${TMP}/data`, data);
  openssl(
    ...["cms", "-sign", "-binary", "-in", "data", "-outform", "DER", "-out", "signature"],
    ...["-signer", certificate, "-inkey", "key", ...options],
  );

  return readFileSync(`${TMP}/signature`);
}

async function make(
  name: string,
  format: string,
  makeSignature: (data: Uint8Array) => Uint8Array,
  entries: Record<string, PdfString | PdfName> = {},
): Promise<void> {
  const file = await saveSignedPdf(loadPdf(makePdf({ objects: ONE_PAGE })), { size: SIZE, entries: {
        Filter: PdfName.of("Adobe.PPKLite"),
        SubFilter: PdfName.of(format),
        M: PdfString.ofDate(new Date("2026-12-28T12:00:00Z")),
        ...entries,
      }, sign: data => Promise.resolve(makeSignature(data)) });

  writeFileSync(`${HERE}/${name}.pdf`, file);
}

const hashOf = async (hash: string, data: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest(hash, Uint8Array.from(data)));

try {
  await make("sha1", "adbe.pkcs7.detached", data => cms(data, "crt", "-md", "sha1"));
  await make("pss-key-id", "adbe.pkcs7.detached", data =>
    cms(
      ...([data, "key-id.crt", "-keyid", "-certfile", "clock.crt", "-md", "sha384"] as const),
      ...["-keyopt", "rsa_padding_mode:pss", "-keyopt", "rsa_pss_saltlen:20"],
    ),
  );
  // Without a hash of the document, and with lengths that are only known at the end
  await make("plain-open", "adbe.pkcs7.detached", data =>
    cms(data, "crt", "-noattr", "-indef", "-stream"),
  );
  await make("document-timestamp", "ETSI.RFC3161", data => timestamp(data, "-token_out"), {
    Type: PdfName.of("DocTimeStamp"),
  });
  await make(
    "rsa-sha1",
    "adbe.x509.rsa_sha1",
    data => {
      writeFileSync(`${TMP}/data`, data);
      openssl("dgst", "-sha1", "-sign", "key", "-out", "signature", "data");

      return octetString(readFileSync(`${TMP}/signature`));
    },
    { Cert: new PdfString(parseCertificates(readFileSync(`${TMP}/crt`))[0].bytes) },
  );

  // The hash of the document is signed as if it were the document
  let hash = new Uint8Array(0);
  const document = loadPdf(makePdf({ objects: ONE_PAGE }));

  writeFileSync(
    `${HERE}/hash-inside.pdf`,
    await saveSignedPdf(document, { size: SIZE, entries: { Filter: PdfName.of("Adobe.PPKLite"), SubFilter: PdfName.of("adbe.pkcs7.sha1") }, sign: async data => {
        hash = Uint8Array.from(await hashOf("SHA-1", data));

        return cms(hash, "crt", "-md", "sha256", "-nodetach");
      } }),
  );

  writeFileSync(
    `${HERE}/with-timestamp.pdf`,
    await sign(loadPdf(makePdf({ objects: ONE_PAGE })), await loadP12(readFileSync(`${HERE}/rsa.p12`), "secret"), { date: new Date("2026-12-28T12:00:00Z"), timestamp: request => {
        writeFileSync(`${TMP}/query`, request);
        openssl(
          "ts",
          "-reply",
          "-config",
          "ts.cnf",
          "-section",
          "tsa",
          "-queryfile",
          "query",
          "-out",
          "reply",
        );

        return Promise.resolve(readFileSync(`${TMP}/reply`));
      } }),
  );
} finally {
  rmSync(TMP, { recursive: true });
}
