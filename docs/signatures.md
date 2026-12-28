# Signatures

A digital signature shows who has signed a document, and that nobody has changed it since. For that you
need the package `@kradat/sign`, and a certificate with its key. Most of them come as a `.p12` or
`.pfx` file.

```ts
import { readP12, sign } from "@kradat/sign";
import { PdfDocument } from "kradat";

const signer = await readP12(p12File, "password");
const pdf = PdfDocument.load(file);

const bytes = await sign(pdf, {
  signer,
  reason: "Approved",
  location: "Bangkok",
});
```

`sign()` gives the signed file, as `pdf.save()` does. If the password is wrong, you get an error with the
code `password`.

## Show the signature

Without a `field`, nobody sees the signature on the page, but viewers list it. To show it, add a field,
and draw into it what you like:

```ts
const signer = await readP12(p12File, "password");
const date = new Date();
const size = { width: 200, height: 50 };
const field = pdf.form.addSignatureField("manager", { page, x: 40, y: 700, ...size });
const look = pdf.createStamp(size);

look.drawText(`${signer.certificates[0].name}\n${date.toLocaleDateString("th")}`, {
  x: 60,
  y: 8,
  font: thaiFont,
  size: 12,
});
look.drawImage(logo, { x: 0, y: 0, height: 50 });
field.setLook(look);

const bytes = await sign(pdf, { signer, date, field: "manager" });
```

If the document has a field for your signature already, give its name, and draw into
`pdf.form.signatureField(name)`.

## Let a server confirm the date

The date is that of the computer that signs, which can be wrong. A timestamp server confirms it, so that
others can see later that the certificate was still valid then:

```ts
const signer = await readP12(p12File, "password");
const bytes = await sign(pdf, { signer, timestamp: "http://timestamp.digicert.com" });
```

The server gets only a hash of the signature. Browsers do not let a page talk to most of these servers.
Then, or if the server wants a password, send the request yourself:

```ts
const signer = await readP12(p12File, "password");
const bytes = await sign(pdf, {
  signer,
  timestamp: async request => {
    const response = await fetch("/api/timestamp", { method: "POST", body: request });

    return new Uint8Array(await response.arrayBuffer());
  },
});
```

An error with the code `network` says that the server did not answer as it should.

## Several signatures, and changes after them

Each signature covers the document as it was then. What you change later is added behind it, also by
`pdf.save()`, so all signatures stay valid:

```ts
const signer = await readP12(p12File, "password");

await sign(pdf, { signer, field: "seller" });
pdf.form.fill({});

const bytes = await sign(pdf, { signer, field: "buyer" });
```

Viewers show that there are changes, and what they think of them. The first signature can say which ones
are fine:

```ts
const signer = await readP12(p12File, "password");
const bytes = await sign(pdf, { signer, allowedChanges: "forms" });
```

| `allowedChanges` | What others may do                |
| ---------------- | --------------------------------- |
| `nothing`        | Nothing                           |
| `forms`          | Fill in the form and sign         |
| `comments`       | The same, and comment on the text |

`pdf.isSigned` says if a document has signatures. If the file is damaged, or if you call `protect()`,
kradat has to write it anew, and signatures that it had are not valid any more.
`pdf.canSaveIncrementally` tells you before.

## Keys that are somewhere else

A key from Web Crypto works as well, also one that cannot be exported:

```ts
const { privateKey } = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  false,
  ["sign", "verify"],
);
const certificates = readCertificates(certificateFile);
const signer = await createSigner({ key: privateKey, certificates });
```

The certificate of the key has to be the first one. After it come those that vouch for it, which viewers
need if they do not know them.

If the key is in a cloud service or on a card, make your own signer. It gets the bytes to sign, which are
not hashed yet:

```ts
const bytes = await sign(pdf, {
  signer: {
    certificates: readCertificates(certificateFile),
    algorithm: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    sign: async data => cloud.sign(data),
  },
});
```

`sign()` compares the signature with the certificate. If the service has used another key, or has signed
something else, you get an error instead of a file that nobody accepts.

## Good to know

- Browsers have the cryptography for this only on pages with HTTPS, and on `localhost`.
- Viewers say that they do not know who has signed if the certificate is not from an authority that they
  trust. That is also so for certificates that you make yourself.
- Signatures follow PAdES (`ETSI.CAdES.detached`), the standard of the EU, on the level B-B, or B-T with
  a timestamp. They can use RSA, ECDSA (P-256, P-384 and P-521) and Ed25519, but few viewers know the
  last one.
- kradat cannot check signatures yet. See the [roadmap](roadmap.md).
