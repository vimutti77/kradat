# Documents and pages

## Open and save

kradat takes the bytes of a file and gives bytes back. Where they come from is up to you: a file,
`fetch()`, or an `<input type="file">`. Nothing here is asynchronous.

```ts
import { PdfDocument } from "kradat";

const pdf = PdfDocument.load(file);

pdf.info.title = "Water bill";
pdf.language = "th";

const bytes = pdf.save();
```

`save()` writes the whole document anew, and leaves out what nothing uses. Two options change that:

| Option          | Default                              | What it does                                                                                                           |
| --------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `incremental`   | `true` for documents with signatures | Writes the changes behind the original file, so that signatures stay valid. `pdf.canSaveIncrementally` says if it can. |
| `objectStreams` | `true`                               | Packs objects together, for smaller files. Very old readers need `false`.                                              |

## Pages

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

Links, comments, form fields, layers and the bookmarks of the pages come along. Attachments do so if all
pages are taken. Fields and attachments whose name is taken get a new one, and are listed in
`renamedFields` and `renamedAttachments`. [Signatures](signatures.md) stay behind: they are only valid
in the document that was signed.

## Passwords

```ts
pdf.protect({
  userPassword: "to open it",
  ownerPassword: "to change it",
  permissions: { copy: false, print: false },
});

const copy = PdfDocument.load(pdf.save(), { password: "to open it" });

copy.protection; // { permissions: { copy: false, … }, isOwner: false }
```

`pdf.unprotect()` takes the protection away. Permissions are a request to viewers, which not all of
them respect: only the user password keeps people from reading a document.

## Bookmarks and attachments

```ts
const chapter = pdf.bookmarks.add({ title: "Chapter 1", page: pdf.pages[0] });

chapter.add({ title: "Section 1.1", page: pdf.pages[0], y: 300 });
chapter.add({ title: "Website", url: "https://example.com" });

pdf.attachments.add("data.xml", new TextEncoder().encode("<a/>"), {
  mimeType: "text/xml",
  relationship: "Data",
});

for (const { name, data } of pdf.attachments) {
  console.log(name, data.length);
}
```

## Errors

What a caller can cause is a `PdfError` with a `code` to tell the cases apart.

```ts
try {
  PdfDocument.load(protectedFile);
} catch (error) {
  if (error instanceof PdfError && error.code === "password") {
    console.log("Ask for the password");
  }
}
```

## What the classes do not cover

`pdf.objects`, `pdf.catalog` and `page.dict` give the objects of the file themselves, to read and to
change.
