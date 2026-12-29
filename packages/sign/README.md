# @kradat/sign

Digital signatures for PDF files with [Kradat](../../README.md), in Bun, Node.js and browsers.

```sh
npm install kradat @kradat/sign
```

```ts
import { readP12, sign } from "@kradat/sign";
import { PdfDocument } from "kradat";

const signer = await readP12(p12File, "password");
const bytes = await sign(PdfDocument.load(file), { signer, reason: "Approved" });
```

And it says who has signed a file, and if it was changed after that:

```ts
import { checkSignatures, readCertificates } from "@kradat/sign";

const signatures = await checkSignatures(contractFile, {
  trustedCertificates: readCertificates(authoritiesFile),
  checkRevocation: "online",
});

for (const signature of signatures) {
  console.log(signature.certificate?.name, signature.isIntact, signature.isTrusted);
}
```

**Anyone can make a certificate with any name.** `isTrusted` is only true if somebody whom you trust vouches for it,
and has not revoked that: see [Find out who it was](https://vimutti77.github.io/kradat/guides/signatures.html#find-out-who-it-was).

It reads `.p12` and `.pfx` files, also old ones from Windows, and works with keys from Web Crypto, from
cloud services and on cards. A timestamp server can confirm the date, and signatures can be
[checked for years](https://vimutti77.github.io/kradat/guides/signatures.html#keep-signatures-checkable-for-years),
also after the certificates have expired. See [Signatures](https://vimutti77.github.io/kradat/guides/signatures.html) for all of it.

## License

[Apache-2.0](../../LICENSE.md)
