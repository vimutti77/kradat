# Signatures

A digital signature shows who has signed a document, and what has changed since. The package `@kradat/sign`
makes signatures, and [checks them](#check-signatures).

To sign, you need a certificate with its key. Most of them come as a `.p12` or `.pfx` file. If your key is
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
it, so the earlier signatures stay valid. If there is more to do than to sign, the first signature has to allow
that:

```ts
const pdf = PdfDocument.load(formFile);
const signer = await readP12(p12File, "password");

await sign(pdf, { signer, field: "seller", allowedChanges: "forms" });
pdf.form.fill({ agree: true });

const bytes = await sign(pdf, { signer, field: "buyer" });
```

| `allowedChanges` | What others may do                |
| ---------------- | --------------------------------- |
| `nothing`        | Nothing                           |
| `forms`          | Fill in the form and sign         |
| `comments`       | The same, and comment on the text |

Without it, others may sign, but programs do not agree on what else is fine.

### When signatures would break

If the file is damaged, or if you call `pdf.protect()`, Kradat cannot add changes behind the file, and has to
write it anew. That breaks the signatures that it has. `sign()` throws an error then, but `pdf.save()` does
not, so check it before:

```ts
if (pdf.isSigned && !pdf.canSaveIncrementally) {
  console.log("Saving would break the signatures");
}
```

## Check signatures

`checkSignatures()` says who has signed a file, and if it was changed after that:

```ts
import { checkSignatures } from "@kradat/sign";

for (const signature of await checkSignatures(contractFile)) {
  const name = signature.certificate?.name;

  if (signature.isIntact) {
    console.log(`Signed by ${name} on ${signature.date?.toLocaleDateString()}`);
  } else {
    console.log(`Something is wrong with the signature of ${name}`, signature.problems);
  }
}
```

The oldest signature comes first, and without any, the list is empty. Give it the bytes of the file, not
a `PdfDocument`. If the file has a password, call `checkSignatures(file, { password })`.

### Find out who it was

**The name in a certificate proves nothing.** Anyone can make a certificate with any name, and sign with it.
Kradat does not check who has issued a certificate, if it has expired, or if it was revoked. So `isIntact`
says that the document is as it was signed, but not that the name is true.

If you know who should have signed, compare with the certificate that you got from them:

```ts
const [seller] = readCertificates(certificateFile);
const signatures = await checkSignatures(contractFile);
const hasSellerSigned = signatures.some(
  ({ isIntact, certificate }) => isIntact && seller.equals(certificate),
);
```

The same goes for the date. `signature.date` is only what the computer of the signer said. If a server has
confirmed it, there is a `signature.timestamp`, with an `isIntact`, a `certificate` and a `date` of its own.

### What can be wrong

A signature is intact if it has no `problems`. These are possible:

| Problem             | What it means                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| `changed`           | What was signed is not the same any more                                                              |
| `later-changes`     | Something was added behind it that [the signature does not allow](#what-was-changed-after-it)         |
| `damaged`           | The signature cannot be read, or is not for the whole document                                        |
| `wrong-certificate` | It was not made with the key of the certificate that comes with it                                    |
| `weak`              | It uses SHA-1 or a short RSA key, as old ones do. Others could make one that looks the same           |
| `unsupported`       | The platform does not know how it was made, so nobody can tell. An example is Ed25519 in old browsers |

### What was changed after it

More signatures are always fine, unless `allowedChanges` is `nothing`. So are changes of information such as the
title. If someone has filled in a field or added a comment, the signature has to allow it. All else is
a problem.

`laterChanges` has all changes, also the allowed ones, so you can decide for yourself. This accepts that the field
`agree` was filled in, even if the signature does not allow it:

```ts
const [first] = await checkSignatures(contractFile);
const isFine =
  first.problems.every(problem => problem === "later-changes") &&
  first.laterChanges.every(
    change =>
      ["signature", "timestamp", "info"].includes(change.type) ||
      (change.type === "field" && change.field === "agree"),
  );
```

| `type`                   | What was changed                                                | Has     |
| ------------------------ | --------------------------------------------------------------- | ------- |
| `signature`, `timestamp` | Someone else has signed, or a server has confirmed the date     | `field` |
| `field`                  | A field was filled in, or looks different                       | `field` |
| `comment`                | A comment or a link was added, changed or removed               | `page`  |
| `page`                   | What is on a page. Also if the page was added, moved or removed | `page`  |
| `info`                   | What the document says about itself, such as its title          |         |
| `other`                  | Anything else, such as attachments, scripts or new fields       | `entry` |

`page` counts from 0. `entry` is where the change is in `pdf.catalog`, such as `Names` for attachments.

To see what someone has signed, open the file as it was then:

```ts
const [first] = await checkSignatures(contractFile);

writeFileSync("as-signed.pdf", first.signedFile);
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

- In browsers, signing and checking work only on pages with HTTPS, and on `localhost`.
- Viewers trust only certificates from authorities that they know. With others, such as those that you make
  yourself, they say that they do not know who has signed.
- Signatures follow PAdES (`ETSI.CAdES.detached`), the standard of the EU, on the level B-B, or B-T with
  a timestamp. They can use RSA, ECDSA (P-256, P-384 and P-521) and Ed25519, but few viewers know the
  last one.
- Checking knows the older formats as well, and timestamps for whole documents. DSA, SHA-3, Ed448 and the
  Brainpool curves are `unsupported`, since most platforms do not have them in Web Crypto.

## In the API

[Signing](api.md#signing) · [Checking signatures](api.md#checking-signatures) · [Adding fields](api.md#adding-fields)
