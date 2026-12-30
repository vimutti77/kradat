# Signatures

A digital signature shows who has signed a document, and what has changed since. Kradat makes signatures, and
[checks them](#check-signatures).

To sign, you need a certificate with its key. Most of them come as a `.p12` or `.pfx` file. If your key is
[in a cloud service or on a card](#sign-with-a-key-in-a-cloud-service-or-on-a-card), that works as well.

## Sign a document

```ts
import * as k from "kradat";

const signer = await k.loadP12(p12File, "password");
const pdf = k.loadPdf(file);

const bytes = await k.sign(pdf, signer, { reason: "Approved", location: "Bangkok" });
```

`sign()` gives you the signed file, so you do not need `savePdf()`. If the password is wrong, you get an
error with the code `password`.

## Show the signature on the page

The example above does not change how the page looks: viewers show the signature only in their list. To show
it on the page too, add a field, draw what you like for it, and sign in this field:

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

If the document has a field for your signature already, take that one with `getSignatureField(pdf, name)`.

## Add a timestamp

The date is that of the computer that signs, which can be wrong. A timestamp server confirms it, so that
others can see later that the certificate was still valid then:

```ts
const signer = await k.loadP12(p12File, "password");
const bytes = await k.sign(pdf, signer, { timestamp: "http://timestamp.digicert.com" });
```

The server gets only a hash of the signature, not the document.

In a browser, a page cannot reach most of these servers. In that case, or if the server wants a password, send
the request yourself:

```ts
const signer = await k.loadP12(p12File, "password");
const bytes = await k.sign(pdf, signer, {
  timestamp: async request => {
    const response = await fetch("/api/timestamp", { method: "POST", body: request });

    return new Uint8Array(await response.arrayBuffer());
  },
});
```

An error with the code `network` says that the server did not answer as it should.

To confirm only that a document was there at this time, without a signature of yours, use `timestampPdf()`. It gives
you the file, as `sign()` does:

```ts
const bytes = await k.timestampPdf(pdf, "http://timestamp.digicert.com");
```

## Keep signatures checkable for years

Certificates expire, and authorities forget about them then. With the `level` `B-LT`, the file has everything that others
need to check the signature after that: all certificates, and what the authorities say about them today.

```ts
const signer = await k.loadP12(p12File, "password");
const bytes = await k.sign(pdf, signer, {
  timestamp: "http://timestamp.digicert.com",
  level: "B-LT",
});
```

This asks each authority if it has [revoked a certificate](#revoked-certificates), so it takes some requests more. If
one does not answer, you get an error with the code `network`, and the document is not signed. It does not work with
certificates that you have made yourself, because there is nobody to ask about them.

The levels are those of PAdES, the standard of the EU:

| `level` | What the signature has                                                                      |
| ------- | ------------------------------------------------------------------------------------------- |
| `B-B`   | Who has signed what. This is the default without a `timestamp`                              |
| `B-T`   | A server has [confirmed the date](#add-a-timestamp) too. The default with a `timestamp`     |
| `B-LT`  | The file has all that others need to check it later, until the server's certificate expires |
| `B-LTA` | A second timestamp protects all of that. You can add a new one before it expires            |

For files that are signed already, and for contracts that have to last even longer, there is `extendSignatures()`:

```ts
const bytes = await k.extendSignatures(contractFile, k.parseCertificates(authoritiesFile), {
  timestamp: "http://timestamp.digicert.com",
  level: "B-LTA",
});
```

The certificates are those of [the authorities that you trust](#find-out-who-it-was). It adds what is missing, and a
timestamp for the whole document. The signatures can be checked for as long as
the certificate of that timestamp is valid, which is often ten years. Do the same again before it expires, and you get
the next ten. Without a `timestamp`, the level is `B-LT`.

Signatures that [cannot be trusted](#find-out-who-it-was) stay as they are. For each of them, there is a warning in
the console, or `onWarning(warning)` gets it if you have that option. If there is no other signature, you get an error. And
if an authority does not answer, you get one with the code `network`, so that nothing is missing in the new file.

## Sign more than once

Each signature is for the document as it was at that time. `sign()` and `savePdf()` add later changes behind
it, so the earlier signatures stay valid. If there is more to do than to sign, the first signature has to allow
that:

```ts
const pdf = k.loadPdf(formFile);
const signer = await k.loadP12(p12File, "password");

await k.sign(pdf, signer, { field: "seller", allowedChanges: "forms" });
k.fillForm(pdf, { agree: true });

const bytes = await k.sign(pdf, signer, { field: "buyer" });
```

| `allowedChanges` | What others may do                |
| ---------------- | --------------------------------- |
| `nothing`        | Nothing that people see           |
| `forms`          | Fill in the form and sign         |
| `comments`       | The same, and comment on the text |

Without it, others may sign, but programs do not agree on what else is fine.

### When signatures would break

If the file is damaged, or if you call `protectPdf()`, Kradat cannot add changes behind the file, and has to
write it anew. That breaks the signatures that it has. `sign()` throws an error then. `savePdf()` only gives a
[warning](documents.md#what-is-no-reason-to-stop), because there can be no other way, so check it before:

```ts
if (pdf.isSigned && !pdf.canSaveIncrementally) {
  console.log("Saving would break the signatures");
}
```

## Check signatures

`checkSignatures()` says who has signed a file, and if it was changed after that:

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

The oldest signature comes first, and without any, the list is empty. Give it the bytes of the file, not
a `PdfDocument`. If the file has a password, call `checkSignatures(file, { password })`.

### Find out who it was

**The name in a certificate proves nothing.** Anyone can make a certificate with any name, and sign with it.
So `isIntact` says that the document is as it was signed, but not that the name is true.

There are authorities that find out who somebody is, and vouch for that with a certificate. Say which ones you
trust, and `isTrusted` tells if one of them knows who has signed, and has not [revoked](#revoked-certificates) that:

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

Kradat has no list of authorities, because only you know which ones count for your documents. Many countries, and the
EU, publish theirs. Most authorities have their certificates on their website.

You can also trust a single person. This is only true if the signature is from the certificate that you got from them:

```ts
const [seller] = k.parseCertificates(certificateFile);
const signatures = await k.checkSignatures(contractFile, { trustedCertificates: [seller] });
const hasSellerSigned = signatures.some(({ isTrusted }) => isTrusted);
```

`trustProblem` says why a certificate cannot be trusted. That can be so even if the signature is intact, and the other
way around:

| `trustProblem`       | What it means                                                                                                          |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `unknown`            | Nobody that you trust vouches for it. Also if you do not say whom you trust, or if a certificate in between is missing |
| `expired`            | It, or one that vouches for it, [was not valid](#when-it-was-signed) at that time                                      |
| `revoked`            | It, or one that vouches for it, [was revoked](#revoked-certificates) before that time                                  |
| `revocation-unknown` | Nobody says [whether it was revoked](#revoked-certificates)                                                            |
| `wrong-use`          | It, or one that vouches for it, is only for something else, such as a web server                                       |
| `weak`               | It was signed with SHA-1 or a short RSA key, so others could have made it up                                           |
| `unsupported`        | It has rules that Kradat does not know, or the platform does not know how it was signed                                |

### Revoked certificates

If somebody has stolen a key, the authority revokes its certificate. **What nobody knows is not trusted**, so
`checkRevocation` says how to find out:

| `checkRevocation` | What Kradat does                                                                                |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| `online`          | It asks the authorities about what the file does not say                                        |
| `offline`         | It makes no requests, and only looks into the file. This is the default                         |
| `false`           | It does not look for it at all, so `isTrusted` can be `true` for a certificate that was revoked |

- `offline` is enough for signatures that [last for years](#keep-signatures-checkable-for-years), since what the
  authorities have said is in the file. Most other files do not have that, and so `isTrusted` is `false`.
- `false` is for companies that make their own certificates, if nobody can be asked about them:

```ts
const signatures = await k.checkSignatures(contractFile, {
  trustedCertificates: k.parseCertificates(authoritiesFile),
  checkRevocation: false,
});
```

`signature.revocation` has what came out of it:

| `revocation` | What it means                                                                                |
| ------------ | -------------------------------------------------------------------------------------------- |
| `good`       | Neither the certificate nor one that vouches for it was revoked when the document was signed |
| `revoked`    | One of them was                                                                              |
| `unknown`    | Nobody says it for that time, or nobody was asked                                            |

If you trust a single person, nobody has to say anything about that certificate. So `revocation` is `unknown` then, and
`isTrusted` can still be `true`.

For the server of a [timestamp](#when-it-was-signed), it is enough that its certificate was good when the timestamp was
made. If its key was stolen after that, only `online` finds out.

A page in a browser cannot reach most authorities. Send the requests over a server of yours then. Let it forward them
only to authorities that you know, so that nobody can use it for something else:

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

`sign()` and `extendSignatures()` have this option too, and use it for the timestamp server as well.

### When it was signed

`signature.date` is only what the computer of the signer said. If a server has confirmed it, there is
a `signature.timestamp`, with a `date`, an `isIntact` and an `isTrusted` of its own. For the last one, the authority of the
server has to be in `trustedCertificates` too.

This matters because certificates expire, after three years for example. A certificate has to be valid on the date
that a trusted server has confirmed. If there is none, it has to be valid now. If you know by yourself when a document was
signed, for example because you have got it then, say so:

```ts
const [signature] = await k.checkSignatures(contractFile, {
  trustedCertificates: k.parseCertificates(authoritiesFile),
  date: new Date("2026-03-01"),
});
```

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
const [first] = await k.checkSignatures(contractFile);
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

The certificate of the key has to be the first one. After it come those of the authorities that vouch for it,
for viewers that do not know them.

## Sign with a key in a cloud service or on a card

Write a signer of your own. Its `sign()` gets the bytes to sign. They are not hashed yet, so do that first if
the service wants a hash:

```ts
const bytes = await k.sign(pdf, {
  certificates: k.parseCertificates(certificateFile),
  algorithm: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
  sign: async data => cloud.sign(data),
});
```

The signature can be a `Uint8Array` or an `ArrayBuffer`. Kradat checks that it fits the certificate. If the service has used another key, or has signed
something else, you get an error, and not a file that nobody accepts.

## Good to know

- In browsers, signing and checking work only on pages with HTTPS, and on `localhost`.
- Viewers trust only certificates from authorities that they know. With others, such as those that you make
  yourself, they say that they do not know who has signed.
- Signatures follow PAdES (`ETSI.CAdES.detached`), the standard of the EU. They can use RSA, ECDSA (P-256, P-384 and
  P-521) and Ed25519, but few viewers know the last one.
- With the level `B-LTA`, the last timestamp comes after the signature. If only that one fails, the error says so, and
  the document stays signed. `extendSignatures()` can add the timestamp later.
- Not every timestamp server works with `B-LT` and `B-LTA`. In December 2026, those of DigiCert, Sectigo, GlobalSign,
  SSL.com, Entrust and Certum did. That of Apple did not: what its authority says is signed with SHA-1, and proves nothing.
- Only authorities that `trustedCertificates` has or vouches for are asked if a certificate was revoked. So nobody can make your
  server send requests with a file of theirs.
- Checking knows the older formats as well, and timestamps for whole documents. DSA, SHA-3, Ed448 and the
  Brainpool curves are `unsupported`, since most platforms do not have them in Web Crypto.

## In the API

[Signing](api.md#signing) · [Checking signatures](api.md#checking-signatures) · [Adding fields](api.md#adding-fields)
