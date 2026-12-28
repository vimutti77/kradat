# @kradat/sign

Digital signatures for PDF files with [Kradat](../../README.md), in Bun, Node.js and browsers.

```ts
import { readP12, sign } from "@kradat/sign";
import { PdfDocument } from "kradat";

const signer = await readP12(p12File, "password");
const bytes = await sign(PdfDocument.load(file), { signer, reason: "Approved" });
```

It reads `.p12` and `.pfx` files, also old ones from Windows, and works with keys from Web Crypto, from
cloud services and on cards. A timestamp server can confirm the date. See
[Signatures](../../docs/signatures.md) for all of it.

## License

[Apache-2.0](../../LICENSE.md)
