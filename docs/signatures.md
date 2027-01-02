# Signatures

This guide shows how to sign documents, how to add timestamps, how to keep signatures valid for years, and how to check
the signatures of a file.

A digital signature shows who signed a document, and whether the document has changed since then.

To sign, you need a certificate and its private key. Most certificates come as a `.p12` or `.pfx` file. You can also use
a key [in a cloud service or on a card](#sign-with-a-key-in-a-cloud-service-or-on-a-card).

## Sign a document

```ts
import * as k from "kradat";

const signer = await k.loadP12(p12File, "password");
const pdf = k.loadPdf(file);

const bytes = await k.sign(pdf, signer, { reason: "Approved", location: "Bangkok" });
```

`sign()` returns the signed file, so you do not need `savePdf()`. If the password is wrong, there is an error with the
code `password`.

## Show the signature on the page

The example above does not change the page: viewers show the signature only in their list of signatures. To show it on
the page as well, add a signature field, draw its look with a stamp, and sign in this field:

```ts
const signer = await k.loadP12(p12File, "password");
const date = new Date();
const size = { width: 200, height: 50 };
const field = k.addSignatureField(pdf, { name: "manager", page }, { x: 40, y: 700, ...size });
const look = k.createStamp(pdf, size);

k.drawText(
  look,
  { text: `${signer.certificates[0].name}\n${date.toLocaleDateString()}`, x: 60, y: 8 },
  { font, fontSize: 12 },
);
k.drawImage(look, { image: logo, x: 0, y: 0 }, { height: 50 });
k.updateField(field, { stamp: look });

const bytes = await k.sign(pdf, signer, { date, field: "manager" });
```

If the document already has a field for your signature, get it with `getSignatureField(pdf, name)`.

## Add a timestamp

The date of a signature comes from the computer that signs, and can be wrong. A timestamp server confirms the date, so
that others can later see that the certificate was still valid at that time:

```ts
const signer = await k.loadP12(p12File, "password");
const bytes = await k.sign(pdf, signer, { timestamp: "http://timestamp.digicert.com" });
```

The server only gets a hash of the signature, and not the document.

Web pages cannot reach most of these servers. In a browser, or if the server needs a password, send the request
yourself:

```ts
const signer = await k.loadP12(p12File, "password");
const bytes = await k.sign(pdf, signer, {
  timestamp: async request => {
    const response = await fetch("/api/timestamp", { method: "POST", body: request });

    return new Uint8Array(await response.arrayBuffer());
  },
});
```

If the server does not answer as expected, there is an error with the code `network`.

To prove only that a document existed at a certain time, without signing it, use `timestampPdf()`. Like `sign()`, it
returns the file:

```ts
const bytes = await k.timestampPdf(pdf, "http://timestamp.digicert.com");
```

## Long-term signatures

Certificates expire, and after that, the authorities that issued them often no longer have information about them. With
the `level` `B-LT`, the file contains everything that others need to check the signature later: all certificates, and
what the authorities say about them today.

```ts
const signer = await k.loadP12(p12File, "password");
const bytes = await k.sign(pdf, signer, {
  timestamp: "http://timestamp.digicert.com",
  level: "B-LT",
});
```

For this, Kradat asks each authority whether it has [revoked a certificate](#revoked-certificates), which takes a few
more requests. If an authority does not answer, there is an error with the code `network`, and the document is not
signed. This level does not work with certificates that you have made yourself, because there is no authority to ask.

The levels come from PAdES, the standard of the EU:

| `level` | What the signature contains                                                                               |
| ------- | --------------------------------------------------------------------------------------------------------- |
| `B-B`   | Who signed what. This is the default without a `timestamp`                                                |
| `B-T`   | Also a [timestamp](#add-a-timestamp) that confirms the date. This is the default with a `timestamp`       |
| `B-LT`  | Also everything that others need to check it later, until the certificate of the timestamp server expires |
| `B-LTA` | Also a second timestamp that protects all of this. You can add a new one before it expires                |

For files that are already signed, and for contracts that have to last even longer, use `extendSignatures()`:

```ts
const bytes = await k.extendSignatures(contractFile, k.parseCertificates(authoritiesFile), {
  timestamp: "http://timestamp.digicert.com",
  level: "B-LTA",
});
```

Pass the certificates of [the authorities that you trust](#check-who-signed). `extendSignatures()` adds what is
missing, and a timestamp for the whole document. Others can then check the signatures as long as the certificate of that
timestamp is valid, which is often ten years. Extend the file again before it expires, and you get the next ten years.
Without a `timestamp`, the level is `B-LT`.

Some signatures cannot be extended:

- If a signature [cannot be trusted](#check-who-signed), it stays as it is. There is a warning in the console, or in
  `onWarning`.
- If the file has no other signatures, there is an error.
- If an authority does not answer, there is an error with the code `network`, so that you never get a file with
  something missing.

## Keep the original file

For the first signature, `sign()` writes a new file, as [`savePdf()`](documents.md#open-and-save) does. The new file
contains nothing that you removed from the document. To keep the original file and add the signature at its end, use
`incremental: true`:

```ts
const signer = await k.loadP12(p12File, "password");
const bytes = await k.sign(k.loadPdf(file), signer, { incremental: true });
```

`sign()` and `timestampPdf()` have both options of `savePdf()`, with the same defaults.

## Sign more than once

Each signature covers the document as it was at that time. After the first signature, `sign()` and `savePdf()` add all
changes at the end of the file, so earlier signatures stay valid. If others have to do more than sign, the first
signature has to allow it:

```ts
const pdf = k.loadPdf(formFile);
const signer = await k.loadP12(p12File, "password");

await k.sign(pdf, signer, { field: "seller", allowedChanges: "forms" });
k.fillForm(pdf, { agree: true });

const bytes = await k.sign(pdf, signer, { field: "buyer" });
```

| `allowedChanges` | What others may do                       |
| ---------------- | ---------------------------------------- |
| `nothing`        | Nothing that changes what people see     |
| `forms`          | Fill in the form and sign                |
| `comments`       | Fill in the form, sign, and add comments |

Only the first signature can have `allowedChanges`. It applies to all later versions of the document, also after more
signatures. Without it, others may sign, but programs do not agree on which other changes are fine.

**If others sign on a page**, [add their signature fields](#show-the-signature-on-the-page) before the first signature. A
new field can cover the text that you signed. So `forms` and `comments` only allow new signature fields that nobody can
see.

### When signatures would break

If you change something that a signature does not allow, there is [an error during
development](documents.md#errors-in-development-and-production) when you save or sign the document. In production, there
is a warning, and Kradat saves the changes. The signature is then no longer valid. The message names the signature and
the changes, and the same changes make `checkSignatures()` report [`later-changes`](#changes-after-signing).

To avoid this error, do one of the following:

- Make all changes before the first signature.
- Allow filling in the form or adding comments with `allowedChanges`.
- Write a new file without valid signatures, with `incremental: false`. This is a warning, and no error.

If the file is damaged, or if you call `protectPdf()`, Kradat cannot add the changes at the end of the file, and has to
write a new file. That breaks the existing signatures. In this case, `sign()` throws an error. `savePdf()` only gives a
[warning](documents.md#errors-in-development-and-production), because there may be no other way. To find out before you save, check
this:

```ts
if (pdf.isSigned && !pdf.canSaveIncrementally) {
  console.log("Saving would break the signatures");
}
```

## Check signatures

`checkSignatures()` tells you who signed a file, and whether it was changed after that:

```ts
import * as k from "kradat";

for (const signature of await k.checkSignatures(contractFile)) {
  const name = signature.certificate?.name;

  if (signature.isIntact) {
    console.log(`Signed by ${name} on ${signature.date?.toLocaleDateString()}`);
  } else {
    console.log(`Something is wrong with the signature of ${name}`, signature.problems);
  }
}
```

The oldest signature comes first. If the file has no signatures, the list is empty. Pass the bytes of the file, and not
a `PdfDocument`. If the file has a password, call `checkSignatures(file, { password })`.

### Check who signed

**The name in a certificate proves nothing.** Anyone can make a certificate with any name, and sign with it. `isIntact`
only means that the document is the same as when it was signed. It does not mean that the name is true.

Certificate authorities check who somebody is, and confirm it with a certificate. Tell Kradat which authorities you
trust. `isTrusted` is `true` if one of them has confirmed the certificate, and has not [revoked](#revoked-certificates)
it:

```ts
const signatures = await k.checkSignatures(contractFile, {
  trustedCertificates: k.parseCertificates(authoritiesFile),
  checkRevocation: "online",
});

for (const signature of signatures) {
  const name = signature.certificate?.name;

  if (signature.isTrusted) {
    console.log(`This is from ${name}`);
  } else if (signature.isIntact) {
    console.log(`Someone says to be ${name}`, signature.trustProblem);
  }
}
```

Kradat has no list of authorities, because only you know which ones count for your documents. Many countries and the EU
publish such lists, and most authorities have their certificates on their website.

You can also trust a single person. In this example, `hasSellerSigned` is only `true` if the signature was made with the
certificate that you got from the seller:

```ts
const [seller] = k.parseCertificates(certificateFile);
const signatures = await k.checkSignatures(contractFile, { trustedCertificates: [seller] });
const hasSellerSigned = signatures.some(({ isTrusted }) => isTrusted);
```

`trustProblem` tells you why a certificate cannot be trusted. This is independent of `isIntact`: a signature can be
intact without being trusted, and the other way around:

| `trustProblem`       | What it means                                                                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unknown`            | No authority that you trust has confirmed it. This is also the result if you do not pass `trustedCertificates`, or if a certificate in between is missing |
| `expired`            | The certificate, or one above it, [was not valid](#when-it-was-signed) at that time                                                                       |
| `revoked`            | The certificate, or one above it, [was revoked](#revoked-certificates) before that time                                                                   |
| `revocation-unknown` | There is no information on [whether it was revoked](#revoked-certificates)                                                                                |
| `wrong-use`          | The certificate, or one above it, is only for something else, such as a web server                                                                        |
| `weak`               | The certificate was signed with SHA-1 or a short RSA key, so somebody could have forged it                                                                |
| `unsupported`        | The certificate has rules that Kradat does not know, or the platform does not support its algorithm                                                       |

### Revoked certificates

If a key is stolen, the authority revokes its certificate. **If there is no information about this, the certificate is
not trusted.** `checkRevocation` sets how Kradat finds out:

| `checkRevocation` | What Kradat does                                                                      |
| ----------------- | ------------------------------------------------------------------------------------- |
| `online`          | It looks in the file, and asks the authorities about the rest                         |
| `offline`         | It only looks in the file, and makes no requests. This is the default                 |
| `false`           | It does not check this at all, so `isTrusted` can be `true` for a revoked certificate |

- `offline` is enough for [long-term signatures](#long-term-signatures), because the file contains what
  the authorities said. Most other files do not contain this, so `isTrusted` is `false`.
- `false` is for companies that make their own certificates, and have no server to ask about them:

```ts
const signatures = await k.checkSignatures(contractFile, {
  trustedCertificates: k.parseCertificates(authoritiesFile),
  checkRevocation: false,
});
```

`signature.revocation` has the result:

| `revocation` | What it means                                                                     |
| ------------ | --------------------------------------------------------------------------------- |
| `good`       | Neither the certificate nor one above it was revoked when the document was signed |
| `revoked`    | One of them was revoked                                                           |
| `unknown`    | There is no information for that time, or Kradat did not ask                      |

If you trust a single person, Kradat does not need this information. `revocation` is then `unknown`, and `isTrusted` can
still be `true`.

For the certificate of a [timestamp](#when-it-was-signed) server, it is enough that it was good when the timestamp was
made. If its key was stolen after that, only `online` finds out.

Web pages cannot reach most authorities. In a browser, send the requests through your own server. The server should only
forward requests to authorities that you know, so that nobody can misuse it:

```ts
const signatures = await k.checkSignatures(contractFile, {
  trustedCertificates: k.parseCertificates(authoritiesFile),
  checkRevocation: "online",
  fetch: async request =>
    fetch(`/api/authorities?url=${encodeURIComponent(request.url)}`, {
      method: request.method,
      headers: request.headers,
      body: request.method === "POST" ? await request.arrayBuffer() : undefined,
    }),
});
```

`sign()` and `extendSignatures()` also have the `fetch` option, and use it for the timestamp server as well.

### When it was signed

`signature.date` is only the date of the signer's computer. If a server has confirmed it, `signature.timestamp` has its
own `date`, `isIntact` and `isTrusted`. For `isTrusted`, the authority of the timestamp server also has to be in
`trustedCertificates`.

This matters because certificates expire, for example after three years. A certificate has to be valid on the date that
a trusted server has confirmed. Without such a date, it has to be valid now. If you know when a document was signed, for
example because you received it on that day, pass the `date`:

```ts
const [signature] = await k.checkSignatures(contractFile, {
  trustedCertificates: k.parseCertificates(authoritiesFile),
  date: new Date("2026-03-01"),
});
```

### Problems of a signature

A signature is intact if it has no `problems`. These problems are possible:

| Problem             | What it means                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `changed`           | The signed content is no longer the same                                                                   |
| `later-changes`     | Something was added later that [the signature does not allow](#changes-after-signing)                      |
| `damaged`           | Kradat cannot read the signature, or it does not cover the whole document                                  |
| `wrong-certificate` | The signature was not made with the key of its certificate                                                 |
| `weak`              | The signature uses SHA-1 or a short RSA key, as old ones do, so somebody could have forged it              |
| `unsupported`       | The platform does not support the algorithm, so nobody can check it. An example is Ed25519 in old browsers |

### Changes after signing

Which changes are fine depends on the [`allowedChanges`](#sign-more-than-once) of the signature. If it has none, those of
the first signature count:

- **More signatures** are fine, unless the `allowedChanges` are `nothing`. With `forms` and `comments`, the signature
  field has to be in the document already, or nobody can see it. Otherwise, it could cover the signed text.
- **Timestamps, and information** such as the title, are always fine.
- **Filled in fields and new comments** are only fine if the signature allows them.
- **Everything else** is a problem.

`laterChanges` lists all changes, including the allowed ones, so you can decide for yourself. This example accepts that
somebody filled in the field `agree`, even if the signature does not allow it:

```ts
const [first] = await k.checkSignatures(contractFile);
const isFine =
  first.problems.every(problem => problem === "later-changes") &&
  first.laterChanges.every(
    change =>
      ["timestamp", "info"].includes(change.type) ||
      (change.type === "signature" && change.page === undefined) ||
      (change.type === "field" && change.field === "agree"),
  );
```

| `type`      | What was changed                                                     | Also has                            |
| ----------- | -------------------------------------------------------------------- | ----------------------------------- |
| `signature` | Somebody else signed                                                 | `field`, and `page` if it is new    |
| `timestamp` | A server confirmed the date                                          | `field`                             |
| `field`     | A field was filled in, or looks different                            | `field`                             |
| `comment`   | A comment or a link was added, changed or removed                    | `page`                              |
| `page`      | The content of a page changed, or a page was added, moved or removed | `page`                              |
| `info`      | Information about the document, such as its title                    |                                     |
| `other`     | Anything else, such as attachments, scripts or new fields            | `entry`, if the file is not damaged |

- **`page`** is the index of the page, starting at 0. A `signature` only has it if the signature field was added after this
  signature, and if people can see it.
- **`entry`** is the name of the changed entry in `pdf.catalog`, such as `Names` for attachments. If it is missing, the part of
  the file after the signature is damaged. Programs can then show different documents.

To see what somebody signed, open the file as it was at that time:

```ts
const [first] = await k.checkSignatures(contractFile);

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
const certificates = k.parseCertificates(certificateFile);
const signer = await k.createSigner({ key: privateKey, certificates });
```

The certificate of the key has to come first. After it, add the certificates of the authorities above it, for viewers
that do not know them.

## Sign with a key in a cloud service or on a card

Pass your own signer. Its `sign()` gets the bytes to sign. These are not hashed yet, so hash them first if the service
expects a hash:

```ts
const bytes = await k.sign(pdf, {
  certificates: k.parseCertificates(certificateFile),
  algorithm: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
  sign: async data => cloud.sign(data),
});
```

`sign()` can return a `Uint8Array` or an `ArrayBuffer`. Kradat checks that the signature matches the certificate. If the
service used another key, or signed something else, there is an error, and you do not get a file with an invalid
signature.

## Good to know

- **HTTPS:** in browsers, signing and checking only work on pages with HTTPS, and on `localhost`.
- **Your own certificates:** viewers only trust certificates from authorities that they know. For others, such as those
  that you make yourself, they say that the signer is unknown.
- **Algorithms:** signatures follow PAdES (`ETSI.CAdES.detached`), the standard of the EU. They can use RSA, ECDSA
  (P-256, P-384 and P-521) and Ed25519, but few viewers support Ed25519.
- **If the last timestamp fails:** with the level `B-LTA`, the second timestamp comes after the signature. If only this
  one fails, the error says so, and the document stays signed. `extendSignatures()` can add the timestamp later.
- **Timestamp servers:** not every server works with `B-LT` and `B-LTA`. In December 2026, those of DigiCert, Sectigo,
  GlobalSign, SSL.com, Entrust and Certum worked. Apple's did not, because the answers of its authority are signed with
  SHA-1, which proves nothing.
- **Requests:** Kradat only asks authorities that are in `trustedCertificates`, or that one of these has confirmed. So
  nobody can use a file to make your server send requests to other addresses.
- **Older signatures:** `checkSignatures()` also supports the older formats, and timestamps for whole documents. DSA,
  SHA-3, Ed448 and the Brainpool curves are `unsupported`, because Web Crypto does not have them on most platforms.

## In the API

[Signing](api.md#signing) · [Checking signatures](api.md#checking-signatures) · [Adding fields](api.md#adding-fields)
