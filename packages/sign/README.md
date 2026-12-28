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
import { checkSignatures } from "@kradat/sign";

for (const { isIntact, certificate, date } of await checkSignatures(contractFile)) {
  console.log(certificate?.name, date, isIntact);
}
```

**Anyone can make a certificate with any name.** This package does not check if a certificate can be trusted:
see [Find out who it was](../../docs/signatures.md#find-out-who-it-was).

It reads `.p12` and `.pfx` files, also old ones from Windows, and works with keys from Web Crypto, from
cloud services and on cards. A timestamp server can confirm the date. See
[Signatures](../../docs/signatures.md) for all of it.

## License

[Apache-2.0](../../LICENSE.md)
