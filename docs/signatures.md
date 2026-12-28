# Signatures

A digital signature shows who has signed a document, and what has changed since. To sign, you need:

- The package `@kradat/sign`
- A certificate with its key. Most of them come as a `.p12` or `.pfx` file. If your key is
  [in a cloud service or on a card](#sign-with-a-key-in-a-cloud-service-or-on-a-card), that works as well.

## Sign a document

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

`sign()` gives you the signed file, so you do not need `pdf.save()`. If the password is wrong, you get an
error with the code `password`.

## Show the signature on the page

The example above does not change how the page looks: viewers show the signature only in their list. To show
it on the page too, add a field, draw what you like for it, and sign in this field:

```ts
const signer = await readP12(p12File, "password");
const date = new Date();
const size = { width: 200, height: 50 };
const field = pdf.form.addSignatureField("manager", { page, x: 40, y: 700, ...size });
const look = pdf.createStamp(size);

look.drawText(`${signer.certificates[0].name}\n${date.toLocaleDateString()}`, {
  x: 60,
  y: 8,
  font,
  size: 12,
});
look.drawImage(logo, { x: 0, y: 0, height: 50 });
field.setLook(look);

const bytes = await sign(pdf, { signer, date, field: "manager" });
```

If the document has a field for your signature already, take that one with `pdf.form.signatureField(name)`.

## Add a timestamp

The date is that of the computer that signs, which can be wrong. A timestamp server confirms it, so that
others can see later that the certificate was still valid then:

```ts
const signer = await readP12(p12File, "password");
const bytes = await sign(pdf, { signer, timestamp: "http://timestamp.digicert.com" });
```

The server gets only a hash of the signature, not the document.

In a browser, a page cannot reach most of these servers. In that case, or if the server wants a password, send
the request yourself:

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

## Sign more than once

Each signature is for the document as it was at that time. `sign()` and `pdf.save()` add later changes behind
it, so all signatures stay valid:

```ts
const pdf = PdfDocument.load(formFile);
const signer = await readP12(p12File, "password");

await sign(pdf, { signer, field: "seller" });
pdf.form.fill({ agree: true });

const bytes = await sign(pdf, { signer, field: "buyer" });
```

Viewers tell people that the document was changed after a signature. The first signature can say which changes
are allowed:

```ts
const signer = await readP12(p12File, "password");
const bytes = await sign(pdf, { signer, allowedChanges: "forms" });
```

| `allowedChanges` | What others may do                |
| ---------------- | --------------------------------- |
| `nothing`        | Nothing                           |
| `forms`          | Fill in the form and sign         |
| `comments`       | The same, and comment on the text |

### When signatures would break

If the file is damaged, or if you call `pdf.protect()`, Kradat cannot add changes behind the file, and has to
write it anew. That breaks the signatures that it has. `sign()` throws an error then, but `pdf.save()` does
not, so check it before:

```ts
if (pdf.isSigned && !pdf.canSaveIncrementally) {
  console.log("Saving would break the signatures");
}
```

## Sign with a key from Web Crypto

The key does not have to be exportable:

```ts
const { privateKey } = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  false,
  ["sign", "verify"],
);
const certificates = readCertificates(certificateFile);
const signer = await createSigner({ key: privateKey, certificates });
```

The certificate of the key has to be the first one. After it come those of the authorities that vouch for it,
for viewers that do not know them.

## Sign with a key in a cloud service or on a card

Write a signer of your own. Its `sign()` gets the bytes to sign. They are not hashed yet, so do that first if
the service wants a hash:

```ts
const bytes = await sign(pdf, {
  signer: {
    certificates: readCertificates(certificateFile),
    algorithm: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    sign: async data => cloud.sign(data),
  },
});
```

Kradat checks that the signature fits the certificate. If the service has used another key, or has signed
something else, you get an error, and not a file that nobody accepts.

## Good to know

- In browsers, signing works only on pages with HTTPS, and on `localhost`.
- Viewers trust only certificates from authorities that they know. With others, such as those that you make
  yourself, they say that they do not know who has signed.
- Signatures follow PAdES (`ETSI.CAdES.detached`), the standard of the EU, on the level B-B, or B-T with
  a timestamp. They can use RSA, ECDSA (P-256, P-384 and P-521) and Ed25519, but few viewers know the
  last one.
- Kradat cannot check signatures yet. See the [roadmap](roadmap.md).

## In the API

[Signing](api.md#signing) · [Adding fields](api.md#adding-fields)
