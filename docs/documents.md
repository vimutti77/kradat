# Documents and pages

## Open and save

Kradat takes the bytes of a file and gives bytes back. It does not read or write files itself, because
Bun, Node.js and browsers each do that in their own way:

|         | Read                                 | Write                               |
| ------- | ------------------------------------ | ----------------------------------- |
| Bun     | `await Bun.file("in.pdf").bytes()`   | `await Bun.write("out.pdf", bytes)` |
| Node.js | `readFileSync("in.pdf")`             | `writeFileSync("out.pdf", bytes)`   |
| Browser | `await input.files[0].arrayBuffer()` | A `Blob`, to download or upload     |

```ts try=file
import * as k from "kradat";

const pdf = k.loadPdf(file);

k.updateInfo(pdf, { title: "Water bill" });
k.updatePdf(pdf, { language: "en" });

const bytes = k.savePdf(pdf);
```

There is no `await` here: only [signatures](signatures.md) and the start of some plugins are asynchronous. For large files on a web page, use
[a Web Worker](#in-a-web-worker).

`savePdf()` writes the whole document anew, and leaves out what is not used any more. It has two options:

| Option          | Default                              | What it does                                                                                                         |
| --------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `incremental`   | `true` for documents with signatures | Adds the changes behind the original file, so that signatures stay valid. `pdf.canSaveIncrementally` says if it can. |
| `objectStreams` | `true`, but `false` for PDF/A-1      | Packs objects together, for smaller files. Very old readers need `false`.                                            |

## Add, move and remove pages

Pages are counted from 0.

```ts
const pdf = k.createPdf();

k.addPage(pdf); // A4
k.addPage(pdf, { size: "letter", landscape: true });
k.addPage(pdf, { size: { width: k.mm(80), height: k.mm(200) }, at: 0 });

k.movePage(pdf, { page: pdf.pages[0], to: 2 });
k.removePage(pdf, pdf.pages[1]);
k.updatePage(pdf.pages[0], { rotation: 90 });
```

All measures are in points of 1/72 inch. `mm()` and `inch()` turn others into them.

`page.width` and `page.height` are those that people see, after cropping and rotation. Only the
boxes that define a page, such as `page.cropBox`, are in the coordinates of PDF files, where `y`
goes up.

## Number the pages

Viewers can show other numbers than 1, 2, 3, such as those that are printed on the pages of a book. People
can go to a page by them.

```ts
const pdf = k.createPdf();

for (let i = 0; i < 8; i++) {
  k.addPage(pdf);
}

k.updatePdf(pdf, {
  pageLabels: [
    { from: 0, style: "LowerRoman" }, // i, ii, iii
    { from: 3 }, // 1, 2, 3
    { from: 6, prefix: "A-" }, // A-1, A-2
  ],
});

pdf.pages.map(page => page.label); // ["i", "ii", "iii", "1", "2", "3", "A-1", "A-2"]
```

`from` is the first page of each part, counted from 0 like everywhere else. A part can also `start` at another
number than 1. This changes only what viewers say about the pages:
[draw the numbers](../README.md#change-a-file-such-as-to-add-page-numbers) on them yourself.

The pages have to exist. If you do not know how many there will be, start each part when you add its first page:

```ts
const pdf = k.loadPdf(file);
const first = k.addPage(pdf);

k.updatePdf(pdf, {
  pageLabels: [...pdf.pageLabels, { from: pdf.pages.indexOf(first), prefix: "B-" }],
}); // …, B-1
```

When you add a page, all others keep their numbers, because these can be printed on them. The new page goes on from the one
in front of it. With `shiftPageLabels`, it takes the number of the page that was there, and all behind it go up by one:

```ts
const pdf = k.loadPdf(file);

k.updatePdf(pdf, { pageLabels: [{ from: 0, style: "LowerRoman" }, { from: 1 }] }); // i, 1, 2

k.addPage(pdf, { at: 1 }); // i, ii, 1, 2
k.addPage(pdf, { at: 3, shiftPageLabels: true }); // i, ii, 1, 2, 3
```

If you did not number the pages, and the file does not do so either, they are always counted 1, 2, 3. When you move or
remove a page, those of the same part are counted anew. To remove pages and keep the numbers of the others, take the
others with `extractPages()`.

A cover in front of all pages is "1", and the others stay as they are. It can also have a name, or no number:

```ts
const pdf = k.loadPdf(file);

k.addPage(pdf, { at: 0 });

k.updatePdf(pdf, {
  pageLabels: [
    { from: 0, style: "None", prefix: "Cover" },
    { from: 1, style: "LowerRoman" }, // i, ii, iii, …
  ],
});
```

Pages of another document keep the numbers that they had there, if one of the two documents has others than
1, 2, 3. They can also go on with the numbers that are there:

```ts
const book = k.loadPdf(file);

k.updatePdf(book, { pageLabels: [{ from: 0, style: "LowerRoman" }, { from: 1 }] }); // i, 1, 2

k.mergePdfs([book, otherFile]); // i, 1, 2, 1, 2, …
k.mergePdfs([book, otherFile], { continuePageLabels: true }); // i, 1, 2, 3, 4, …

k.extractPages(book, [2]); // 2
k.extractPages(book, [2], { keepPageLabels: false }); // 1
```

## Merge and split

```ts
const all = k.mergePdfs([file, otherFile]);

// Pages 2 and 3 of one document in front of another
const { pages, renamedFields } = k.addPagesFrom(pdf, k.loadPdf(file), { pages: [1, 2], at: 0 });

// A new document from some of the pages
const part = k.extractPages(pdf, [0]);
```

A page can be there twice, as with `[0, 1, 0]`. The number of a page that does not exist is an error, also in production.

What comes along with the pages:

- Links, comments, form fields, layers, and the bookmarks that lead to the pages. If a link leads to a page that is left out,
  nothing happens with a click on it, and there is a warning
- [Tags](accessibility.md#merge-and-split) for screen readers, except with `keepTags: false`
- Attachments, if you take all pages, in any order. Otherwise they stay behind, and there is a warning
- Not [signatures](signatures.md): they are only valid in the document that was signed. There is a warning for that, too

Pictures and fonts that are the same in several of the documents, such as a logo, are in the file only once. This also makes a
single file smaller if a program has put the same picture into it for each page: `mergePdfs([file])` has it only once. But
that is a new document, without the signatures, the password, and the `info` such as the title.

A field or an attachment gets another name if there is one with its name already, such as `name (2)`. `addPagesFrom()` lists
them in `renamedFields` and `renamedAttachments`. The others give only a document, so there is a
[warning](#what-is-no-reason-to-stop).

If fields with the same name are meant to be the same, such as the customer in a contract and in the letter with it, make
them one. Then it is enough to fill it in once:

```ts
const pdf = k.mergePdfs([file, otherFile], { mergeFields: true });
```

- If only one of them is filled in, all places show that. Everything else is as in the first document, such as the
  `label`, or whether the field is `required`. There is a warning if the other one had more to say.
- Nothing that somebody filled in gets lost: fields with different values still get different names, and there is a warning.
  It is the same if they are not of the same kind, have different options or scripts, or are for signatures. A total is
  only one field if everything that it adds up is, so that each page shows its own.

## Protect with a password

```ts try=bill
k.protectPdf(pdf, {
  userPassword: "to open it",
  ownerPassword: "to change it",
  permissions: { copy: false, print: false },
});

const copy = k.loadPdf(k.savePdf(pdf), { password: "to open it" });

copy.protection; // { permissions: { copy: false, … }, isOwner: false }
```

`unprotectPdf()` takes the protection away.

If a password is empty, everyone can open the document. So it is an error, also in production, if the `userPassword` is there but
has no value, such as `userPassword: process.env.PDF_PASSWORD` without that setting, or if neither a password nor the
`permissions` keep anybody from anything. To let everyone open it, leave the `userPassword` out. Without an `ownerPassword`,
nobody has one.

Only the user password keeps people from reading a document. Permissions are a request to viewers, and
not all of them respect it.

## Black out names and numbers

A black box over a name hides nothing: the text below it can still be copied. `redact()` takes everything out of parts
of pages, and covers them after that:

```ts try=bill
import * as k from "kradat";

// On all pages
k.redact(pdf, k.findText(pdf, /\d{3}-\d{2}-\d{4}/));

// A box on one page, in points, such as on a page that is only a picture
k.redact(pdf.pages[0], { x: 400, y: 40, width: 150, height: 60 }, { fill: "#fff" });

const file = k.savePdf(pdf);
```

The areas are black if you set no other `fill`. With `fill: false` nothing covers them. Then you see what `redact()` leaves
there: the color or the gradient behind the text. In a picture, the pixels that are gone are black, or gray in a JPEG.

With `text`, everybody sees what was there:

```ts
k.redact(pdf, k.findText(pdf, "Mali Jaidee"), { text: "[Name]" });
k.redact(pdf, k.findText(pdf, /\S+@\S+/), {
  text: "[Mail]",
  fill: "#eee",
  color: "#c00",
  fontSize: 8,
});
```

The text is at the left of the area, or where `align` says, and fills its height if you set no `fontSize`. If it does not fit,
it is smaller, so that it never covers what is next to it. Below 4 points there is a warning. For a name on two lines, it is
on one of them. Without a `color`, it is white or black, whichever is easier to read. It takes a `font` as
[other text](api.md#options-for-text) does. In documents with [tags](accessibility.md), screen readers read it where the
name was, also in the middle of a sentence.

This is gone from the file for good:

- Letters that are in the area with a part of them. All others stay where they are.
- Text that nobody sees, such as the one that a scanner puts behind its picture, and what is in hidden layers.
- What other programs keep in the file: small pictures of its pages, the original of the program that made it, and the
  second version that some forms have for old programs (XFA).
- The part of a line or a shape that is in the area, if it begins, ends or has a corner there. What only goes through the area
  stays whole, because it tells nothing about what was there.
- The pixels of pictures. The rest of a picture stays as sharp as it is.
- Comments and links in the area, and the words that [tags](accessibility.md) have for it. One that only touches the edge of the
  area stays, because the box of a comment is a little larger than what it shows.
- Form fields, as a whole: also their other places, because these have the same value.

Look at the result before you send it to somebody, and think of these:

- Only these parts of these pages are taken out. The same name can be in `pdf.info`, in `getBookmarks(pdf)`, in
  `getAttachments(pdf)`, in the words for a picture elsewhere, and in the name of the file. `findText()` finds no text that
  is part of a picture.
- The space that is left tells how wide the text was, also with a `text` on it. Whoever has a list of names can find out
  which of them fit, as [a study](https://petsymposium.org/popets/2023/popets-2023-0069.pdf) shows. If that is a
  danger, make a new document with other words instead.
- Pictures with JPEG 2000 or JBIG2 have other data after that, which often takes more space. They look the same.
- Pictures that Kradat cannot read, such as damaged ones, can only go as a whole. If a part of one is in the area, that is
  a `PdfError` during development, and nothing changes. In production, all of the picture goes, with a warning.
- An area that cannot be, such as with `NaN` as its `x`, is always an error, also in production, and nothing is removed.
  Otherwise a name could stay in a file that you send away.
- In documents with [tags](accessibility.md), the words for a picture are gone if a part of it is, because they can tell
  what was there. [`setTargetStandards()`](accessibility.md#pdfua-check-it) finds pictures that have none.

The file has to be written anew after that, because the original would still be in it: `pdf.canSaveIncrementally` is
`false`, and earlier signatures end.

### Let somebody check it first

A program finds too much, or not all of it. So mark what it finds, and let somebody look at the file, in any viewer that
can add and remove highlights:

```ts
for (const match of k.findText(pdf, /\d{3}-\d{2}-\d{4}/)) {
  k.addMarkup(match.page, match, { contents: "Remove this" });
}

const toCheck = k.savePdf(pdf);
```

When the file is back, take out what is marked. Some viewers have marks only for this, such as Acrobat, with the type
`Redact`:

```ts
const checked = k.loadPdf(file);

for (const page of checked.pages) {
  const marks = k
    .getAnnotations(page)
    .filter(({ type, contents }) => type === "Redact" || contents === "Remove this");

  k.redact(checked, marks, { text: "[Number]" });
}
```

The marks are gone after that. Marks of the type `Redact` can say how their area looks then: the color, the text and its
font, size, color and side. `redact()` does that, with your options instead of it if you give some. Such a mark without a
color leaves the area empty, as in other programs. There is a warning if a mark wants its text to be repeated until the area
is full, or has a drawing of its own for it: `redact()` writes the text once, and does not use the drawing.

## Bookmarks

```ts try=bill
const chapter = k.addBookmark(pdf, "Chapter 1", { target: { page: pdf.pages[0] } });

k.addBookmark(chapter, "Section 1.1", { target: { page: pdf.pages[0], y: 300 } });
k.addBookmark(chapter, "Website", { target: { url: "https://example.com" } });

for (const bookmark of k.getBookmarks(pdf)) {
  console.log(bookmark.title, bookmark.target?.page, bookmark.children.length);
}
```

`updateBookmark()` changes the `title`, `target`, `bold`, `italic`, `color` and `open` of a bookmark. With `null` as its
`target`, it leads to nowhere:

```ts
const bookmark = k.addBookmark(pdf, "Chapter 2", { target: { page: pdf.pages[0] } });

k.updateBookmark(bookmark, { bold: true, target: { page: pdf.pages[0], y: 100 } });
```

Bookmarks and [links](annotations.md#add-links) can also say how much of the page to show. `zoom: 1.5` is 150%. With `fit`
in place of it, the viewer zooms until something fits into its window:

```ts
const [page] = pdf.pages;

k.addBookmark(pdf, "Overview", { target: { page, fit: "Fit" } });
k.addBookmark(pdf, "Map", {
  target: { page, fit: "FitR", x: 40, y: 200, width: 300, height: 200 },
});
```

| `fit`                          | What fits into the window                                     |
| ------------------------------ | ------------------------------------------------------------- |
| `"Fit"`                        | The whole page                                                |
| `"FitH"`                       | Its width, with `y` at the top                                |
| `"FitV"`                       | Its height, with `x` at the left edge                         |
| `"FitR"`                       | The area of `x`, `y`, `width` and `height`                    |
| `"FitB"`, `"FitBH"`, `"FitBV"` | As the first three, but without the empty margins of the page |

If a page is turned by 90 or 270 degrees, files cannot say a `y` with `FitH`, or an `x` with `FitV`.

## Attachments

```ts
k.addAttachment(
  pdf,
  { name: "data.xml", data: new TextEncoder().encode("<a/>") },
  { mimeType: "text/xml", relationship: "Data" },
);

for (const { name, data } of k.getAttachments(pdf)) {
  console.log(name, data.length);
}
```

Each file has a name of its own. If it is taken, that is [an error during development](#what-is-no-reason-to-stop). In
production there is a warning, and the new file gets another one, such as `data (2).xml`. To replace a file, remove the
old one first:

```ts
k.removeAttachment(pdf, "data.xml");
k.addAttachment(pdf, { name: "data.xml", data: new TextEncoder().encode("<b/>") });
```

`removeAttachment()` also takes what `getAttachments()` gives. Nothing happens if there is no such file.

Those are for the whole document. Files can also be [on a page](annotations.md#highlight-and-comment), as a comment. This gets all of
them:

```ts
const onPages = pdf.pages.flatMap(page => k.getAnnotations(page).flatMap(({ file }) => file ?? []));

const files = [...k.getAttachments(pdf), ...onPages];
```

The `name` can be anything that the file says, also a path such as `../../settings.json`. Take only the last part of it if
you save the files of other people.

## Documents that follow standards

`setTargetStandards(pdf, ["PDF/A-3u"])` makes documents for archives, and `PDF/UA-1` is for those that
everyone can read. The guides for [PDF/A](pdf-a.md) and [screen readers](accessibility.md#pdfua-check-it) say what they
need. `pdf.standards` is what a file says that it follows. If you
[change such a file](pdf-a.md#files-that-you-have), have it checked again.

## Errors

What a caller can cause is a `PdfError`. Its `code` tells [the cases](api.md#errors) apart:

```ts
try {
  k.loadPdf(protectedFile);
} catch (error) {
  if (error instanceof k.PdfError && error.code === "password") {
    console.log("Ask for the password");
  }
}
```

### What is no reason to stop

Kradat can go on without some things: [letters that no font has](drawing.md#letters-that-are-missing), what
[standards](#documents-that-follow-standards) do not allow, [tags](accessibility.md#the-tags) that do not exist or are in
the wrong place, [images](reading-text.md#images) that it cannot read, [links](annotations.md#add-links) in comments, and
wrong values for [what you draw](drawing.md), pages, comments, form fields and attachments. That should show up while you develop, and not
stop your program later. So it depends on `NODE_ENV` what happens:

- With `development` or `test`, they are an error.
- With `production`, or if it is not set, there is a warning in the console. In a browser without a bundler, there is
  no `NODE_ENV`, so it is the same there.

Tools that make one file of your app put the value into it. Look at what yours does: for browsers, esbuild writes
[`development` if you do not use `minify`](https://esbuild.github.io/api/#platform), and then a wrong color stops the app of
your customers. With `onError`, it is the same everywhere.

To decide yourself, use `onError`. If you throw the error, that stops. If not, Kradat goes on:

```ts
const pdf = k.loadPdf(formFile, {
  onError: error => {
    if (error.code === "standard") {
      throw error;
    }

    console.error(error.message);
  },
  onWarning: warning => console.log(warning.message),
});
```

`onWarning` gets the warnings, so that you can send them to your log. Some of them are about no mistake at all, but about what
can be different from what you expect, such as a shadow in an SVG file that Kradat cannot draw, pages without tags, or
drawings on a page that was removed, which only [`drawPage()`](drawing.md#watermarks-logos-and-other-stamps) can still show.
These are warnings while you develop as well, and never go to `onError`. Without `onWarning`, all warnings go to the console.

`createPdf()`, `mergePdfs()` and `extractPages()` have the same options. What `extractPages()` gives goes on with those of the
document that the pages come from, if you do not say something else.

Many values come from data, such as the color of a customer, or a photo that someone uploaded. This is what takes the place
of one that cannot be:

| Wrong                                                               | Instead                                |
| ------------------------------------------------------------------- | -------------------------------------- |
| A color that is none, such as `#red`                                | Black                                  |
| Parts of a color, or an `opacity`, that do not go from 0 to 1       | The nearest number                     |
| The width of a line, or its dashes                                  | A line that is 1 wide, or without gaps |
| A word that an option does not know, such as `align: "middle"`      | As without this option                 |
| The `fontSize`, `letterSpacing` or `rise` of a text                 | As without it                          |
| A `width` of a text below 0                                         | Lines that do not end                  |
| A font that is none                                                 | As without it                          |
| The `width` of a table or a column that is no number, or too small  | As wide as the cells need              |
| A `height` without space for a line or a row, also on the next page | One is drawn, and goes further down    |
| The path of an SVG                                                  | As much of it as can be read           |
| A `clip`                                                            | Nothing is cut off                     |
| An image or an [SVG file](drawing.md#svg-files) that is damaged     | An empty space                         |
| The size of a [pattern](drawing.md#patterns)                        | An area without it                     |
| A position that is no number, or a shape without enough points      | It is left out                         |
| `pdf.pageLabels` from a page that does not exist, or two from one   | They are left out                      |
| The `size` of a new page                                            | `a4`                                   |
| The `rotation` of a page                                            | It stays as it was                     |
| A box such as the `cropBox`, also without an area or off the paper  | It stays as it was                     |
| A `text` and a `stamp` for the same button                          | Both stay as they were                 |
| The size of the text in a form field                                | As without it                          |
| What a button does                                                  | Nothing, or what it did before         |
| A comment or a link on a page that was removed                      | It is left out                         |
| A change to a field, a bookmark or a comment that was removed       | Nobody will see it                     |
| A link or a bookmark that leads to a page that was removed          | As without the page                    |
| A bookmark below one that was removed                               | It is not in the document either       |
| The name of a new field or attachment, if it is taken               | One with a number, such as `a (2).txt` |
| `null`, or an empty text where no text belongs, such as `link: ""`  | As without it                          |
| A text that is none, such as a number, `null` or `NaN`              | The number as a text, or none          |
| A property such as `pdf.info.title`, or one of the XMP metadata     | It stays as it was                     |

Only `undefined` means that something is not given. Data from a database often has `null` instead, so write
`color: customer.color ?? undefined` if that is no mistake. Cells of tables and the values of `fillForm()` can be `null`, and are
empty then. In the [functions with `update`](api.md#change-what-is-there), it takes something away. A text is no number, and not `true` or `false` either: `width: "200"` and `bold: "false"` are as without them.

In a part of a text, or in a cell of a table, it is as in what is around it: a part with the color `#red` has that of the
whole text, and a cell that of its column or of the table.

Some mistakes are always an error, because nobody would see in time what went wrong: a place for
[`redact()`](#black-out-names-and-numbers) that is none, passwords, `permissions` and the `algorithm` of `protectPdf()`, the
`as` of [`flattenLayers()`](drawing.md#remove-hidden-layers), what [signatures](signatures.md) allow and how they are
checked, values for form fields, and the `data` of an attachment that is no file. It is the same for what a function cannot
go on without, such as the files of `mergePdfs()`, the options of a dropdown, or the stamp of `drawStamp()`.

## Show it on a web page

Kradat makes documents, but does not show them. Browsers can do that, in a frame of your page:

```ts
const frame = document.createElement("iframe");

frame.src = URL.createObjectURL(new Blob([k.savePdf(pdf)], { type: "application/pdf" }));
document.body.append(frame);
```

Each browser has buttons of its own around the document, and those of phones often show nothing or only the first page.
[PDF.js](https://mozilla.github.io/pdf.js/) draws a page as a picture, which looks the same everywhere, and you can put
your own buttons around it. Install `pdfjs-dist`, and give it the bytes:

```ts
import * as k from "kradat";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";

// Here is how tools such as Vite find the other half of it, which runs in a thread of its own
GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.mjs", import.meta.url).href;

const canvas = document.createElement("canvas");
/** How many pixels a point has */
const scale = 1.5;

async function show() {
  const shown = await getDocument({ data: k.savePdf(pdf) }).promise;
  // It counts pages from 1
  const page = await shown.getPage(1);
  const viewport = page.getViewport({ scale });

  canvas.width = viewport.width;
  canvas.height = viewport.height;
  await page.render({ canvas, viewport }).promise;
}

document.body.append(canvas);
await show();
```

Both count from the top left corner of the page as people see it. So this puts a text where somebody clicks, and shows
the page again:

```ts
canvas.onclick = async ({ offsetX, offsetY }) => {
  k.drawText(pdf.pages[0], { text: "Approved", x: offsetX / scale, y: offsetY / scale });
  await show();
};
```

- PDF.js keeps the bytes that it gets, and they are gone for you. If you still need them, give it `bytes.slice()`.
- On sharp screens, multiply the size of the canvas and the `scale` for PDF.js by `devicePixelRatio`, and set the width
  of the canvas on the page with CSS.

## In a Web Worker

Kradat works on the thread that calls it. With a large file, a web page does not react until the work is done.
A [Web Worker](https://developer.mozilla.org/docs/Web/API/Web_Workers_API) is a thread of its own, so the page
goes on.

The worker gets bytes, and sends bytes back. This is a file `pdf-worker.ts`:

```ts
import * as k from "kradat";

self.onmessage = ({ data: files }) => {
  const bytes = k.savePdf(k.mergePdfs(files));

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
