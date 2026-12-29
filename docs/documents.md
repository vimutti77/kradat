# Documents and pages

## Open and save

Kradat takes the bytes of a file and gives bytes back. It does not read or write files itself, because
Bun, Node.js and browsers each do that in their own way:

|         | Read                                 | Write                               |
| ------- | ------------------------------------ | ----------------------------------- |
| Bun     | `await Bun.file("in.pdf").bytes()`   | `await Bun.write("out.pdf", bytes)` |
| Node.js | `readFileSync("in.pdf")`             | `writeFileSync("out.pdf", bytes)`   |
| Browser | `await input.files[0].arrayBuffer()` | A `Blob`, to download or upload     |

```ts
import { PdfDocument } from "kradat";

const pdf = PdfDocument.load(file);

pdf.info.title = "Water bill";
pdf.language = "en";

const bytes = pdf.save();
```

There is no `await` here: only [signatures](signatures.md) and the start of some plugins are asynchronous. For large files on a web page, use
[a Web Worker](#in-a-web-worker).

`save()` writes the whole document anew, and leaves out what is not used any more. It has two options:

| Option          | Default                              | What it does                                                                                                         |
| --------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `incremental`   | `true` for documents with signatures | Adds the changes behind the original file, so that signatures stay valid. `pdf.canSaveIncrementally` says if it can. |
| `objectStreams` | `true`                               | Packs objects together, for smaller files. Very old readers need `false`.                                            |

## Add, move and remove pages

Pages are counted from 0.

```ts
const pdf = PdfDocument.create();

pdf.addPage(); // A4
pdf.addPage({ size: "letter", landscape: true });
pdf.addPage({ size: { width: mm(80), height: mm(200) }, at: 0 });

pdf.movePage(0, 2);
pdf.removePage(1);
pdf.pages[0].rotation = 90;
```

All measures are in points of 1/72 inch. `mm()` and `inch()` turn others into them.

`page.width` and `page.height` are those that people see, after cropping and rotation. Only the
boxes that define a page, such as `page.cropBox`, are in the coordinates of PDF files, where `y`
goes up.

## Merge and split

```ts
const all = PdfDocument.merge([file, otherFile]);

// Pages 2 and 3 of one document in front of another
const { pages, renamedFields } = pdf.addPagesFrom(PdfDocument.load(file), { pages: [1, 2], at: 0 });

// A new document from some of the pages
const part = pdf.extractPages([0]);
```

What comes along with the pages:

- Links, comments, form fields, layers, and the bookmarks that lead to the pages
- Attachments, if you take all pages
- Not [signatures](signatures.md): they are only valid in the document that was signed

A field or an attachment gets another name if there is one with its name already. `renamedFields` and
`renamedAttachments` list them.

## Protect with a password

```ts
pdf.protect({
  userPassword: "to open it",
  ownerPassword: "to change it",
  permissions: { copy: false, print: false },
});

const copy = PdfDocument.load(pdf.save(), { password: "to open it" });

copy.protection; // { permissions: { copy: false, … }, isOwner: false }
```

`pdf.unprotect()` takes the protection away.

Only the user password keeps people from reading a document. Permissions are a request to viewers, and
not all of them respect it.

## Black out names and numbers

A black box over a name hides nothing: the text below it can still be copied. `redact()` takes everything out of a part
of a page, and covers it after that:

```ts
for (const page of pdf.pages) {
  page.redact(page.readText().find(/\d{3}-\d{2}-\d{4}/));
}

// A box in points, such as on a page that is only a picture
pdf.pages[0].redact({ x: 400, y: 40, width: 150, height: 60 }, { fill: "#fff" });

const file = pdf.save();
```

This is gone from the file for good:

- Letters that are in the area with a part of them. All others stay where they are.
- Text that nobody sees, such as the one that a scanner puts behind its picture, and what is in hidden layers.
- Lines and shapes, and the pixels of pictures. The rest of a picture stays as sharp as it is.
- Comments and links in the area, and the words that [tags](accessibility.md) have for it.
- Form fields, as a whole: also their other places, because these have the same value.

Look at the result before you send it to somebody, and think of these:

- Only this part of this page is taken out. The same name can be on other pages, in `pdf.info`, in bookmarks, in attachments
  and in the name of the file.
- The space that is left tells how long the text was.
- Pictures with JPEG 2000 or JBIG2 can only go as a whole. If a part of one is in the area, `redact()` gives a `PdfError`
  with the code `unsupported`, and changes nothing.

The file has to be written anew after that, because the original would still be in it: `pdf.canSaveIncrementally` is
`false`, and earlier signatures end.

## Bookmarks

```ts
const chapter = pdf.bookmarks.add({ title: "Chapter 1", page: pdf.pages[0] });

chapter.add({ title: "Section 1.1", page: pdf.pages[0], y: 300 });
chapter.add({ title: "Website", url: "https://example.com" });

for (const bookmark of pdf.bookmarks) {
  console.log(bookmark.title, bookmark.destination?.page, bookmark.children.length);
}
```

## Attachments

```ts
pdf.attachments.add("data.xml", new TextEncoder().encode("<a/>"), {
  mimeType: "text/xml",
  relationship: "Data",
});

for (const { name, data } of pdf.attachments) {
  console.log(name, data.length);
}
```

## Errors

What a caller can cause is a `PdfError`. Its `code` tells [the cases](api.md#errors) apart:

```ts
try {
  PdfDocument.load(protectedFile);
} catch (error) {
  if (error instanceof PdfError && error.code === "password") {
    console.log("Ask for the password");
  }
}
```

## In a Web Worker

Kradat works on the thread that calls it. With a large file, a web page does not react until the work is done.
A [Web Worker](https://developer.mozilla.org/docs/Web/API/Web_Workers_API) is a thread of its own, so the page
goes on.

The worker gets bytes, and sends bytes back. This is a file `pdf-worker.ts`:

```ts
import { PdfDocument } from "kradat";

self.onmessage = ({ data: files }) => {
  const bytes = PdfDocument.merge(files).save();

  self.postMessage(bytes);
};
```

The page starts it, sends the files, and gets the answer later:

```ts
const worker = new Worker(new URL("./pdf-worker.ts", import.meta.url), { type: "module" });

worker.onmessage = ({ data }) => console.log(`The new file has ${data.length} bytes`);
worker.onerror = ({ message }) => console.log(`That did not work: ${message}`);

worker.postMessage([file, otherFile]);
```

- Send the bytes of a file, not a `PdfDocument`. Only plain data can go from one thread to the other.
- This works in Bun as well. In Node.js, `Worker` and `parentPort` come from
  [`node:worker_threads`](https://nodejs.org/api/worker_threads.html), and get their messages with
  `on("message", data => …)`.

## What the classes do not cover

`pdf.objects`, `pdf.catalog` and `page.dict` give you [the objects of the file](api.md#the-objects-of-a-file),
to read and to change.

## In the API

[Open and save](api.md#open-and-save) · [Pages](api.md#pages) · [Information](api.md#information) ·
[Bookmarks](api.md#bookmarks) · [Attachments](api.md#attachments) · [Errors](api.md#errors)
