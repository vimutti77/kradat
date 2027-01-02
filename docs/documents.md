# Documents and pages

This guide shows how to open and save files, work with their pages, merge and split documents, protect and redact them,
and add bookmarks and attachments. It also explains [what happens after a mistake](#errors-in-development-and-production).

## Open and save

Kradat takes the bytes of a file and returns bytes. It does not read or write files itself, because Bun, Node.js and
browsers each do that in their own way:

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

These functions need no `await`. Only [signatures](signatures.md) and the setup of some plugins are asynchronous. For
large files on a web page, use [a Web Worker](#in-a-web-worker).

`savePdf()` writes a new file, and leaves out everything that the document no longer uses. It has two options:

| Option          | Default                              | What it does                                                                                                                               |
| --------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `incremental`   | `true` for documents with signatures | Keeps the original file and appends the changes, so that signatures stay valid. `pdf.canSaveIncrementally` tells whether that is possible. |
| `objectStreams` | `true`, but `false` for PDF/A-1      | Packs objects together, which makes the file smaller. Very old readers need `false`.                                                       |

With `incremental: true`, everything that you removed from the document is still in the file, and special programs can
show it. If you removed a page, an annotation, an attachment, a form field or a bookmark, there is
[a warning](#errors-in-development-and-production) when you save the document. To write a file without them, use
`incremental: false`.

## Add, move and remove pages

The first page has the index 0:

```ts
const pdf = k.createPdf();

k.addPage(pdf); // A4
k.addPage(pdf, { size: "letter", landscape: true });
k.addPage(pdf, { size: { width: k.mm(80), height: k.mm(200) }, at: 0 });

k.movePage(pdf, { page: pdf.pages[0], to: 2 });
k.removePage(pdf, pdf.pages[1]);
k.updatePage(pdf.pages[0], { rotation: 90 });
```

All measures are in points, which are 1/72 of an inch. `mm()` and `inch()` convert millimeters and inches to points.

`page.width` and `page.height` are the size that people see, after cropping and rotation. Only the boxes that define a
page, such as `page.cropBox`, use the coordinates of PDF files, where `y` goes up.

## Number the pages

By default, viewers number the pages 1, 2, 3. A document can have its own page numbers instead, such as those printed in
a book. Viewers show them, and people can use them to go to a page. In PDF files, they are called page labels:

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

`from` is the index of the first page of each part. A part can also `start` at a number other than 1. Page labels only
change what viewers show. To print numbers on the pages, [draw them](../README.md#add-page-numbers-to-a-file).

The pages have to exist before you label them. If you do not know how many there will be, start each part when you add
its first page:

```ts
const pdf = k.loadPdf(file);
const first = k.addPage(pdf);

k.updatePdf(pdf, {
  pageLabels: [...pdf.pageLabels, { from: pdf.pages.indexOf(first), prefix: "B-" }],
}); // …, B-1
```

When you add a page, all other pages keep their numbers, because the numbers can be printed on them. The new page
continues from the page before it. With `shiftPageLabels`, the new page takes the number of the page that was there, and
the numbers of all pages after it go up by one:

```ts
const pdf = k.loadPdf(file);

k.updatePdf(pdf, { pageLabels: [{ from: 0, style: "LowerRoman" }, { from: 1 }] }); // i, 1, 2

k.addPage(pdf, { at: 1 }); // i, ii, 1, 2
k.addPage(pdf, { at: 3, shiftPageLabels: true }); // i, ii, 1, 2, 3
```

Without page labels, pages are always numbered 1, 2, 3. When you move or remove a labeled page, the pages in the same
part are numbered again. To remove pages without changing the numbers of the others, extract the pages that you want to
keep with `extractPages()`.

If you add a cover in front of all pages, it gets the number 1, and the other pages keep theirs. You can also give the
cover a name, or no number:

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

When you combine documents and one of them has page labels, all pages keep the numbers that they had. Pages from another
document can also continue the numbering:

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

You can list a page twice, as in `[0, 1, 0]`. To duplicate a page in its own document, use
`addPagesFrom(pdf, pdf, { pages: [0] })`. The copy shares its images, fonts and layers with the original page. Bookmarks to this
page are copied too, but attachments and all other bookmarks are not, because the document already has them.

The index of a page that does not exist is always an error, also in production.

This is what happens to everything that belongs to the pages:

- **Links, comments, form fields and layers** come along. A link to a page that you left out does nothing, and there is a
  warning. If you copy pages one by one, each layer comes along only once. If you change a layer in between, such as hide it,
  the next pages get a layer of their own with the same name.
- **Bookmarks** come along if they lead to one of the pages, together with the bookmarks above them. If you take all
  pages, all bookmarks come along. To leave them out, set `keepBookmarks: false` in `addPagesFrom()`.
- **[Tags](accessibility.md#merge-and-split)** for screen readers come along too. To leave them out, set
  `keepTags: false` in `mergePdfs()` or `extractPages()`. `addPagesFrom()` copies them if the document that you add the
  pages to has tags.
- **Attachments** come along only if you take all pages, in any order. Otherwise, they are left out, and there is a
  warning. To copy an attachment with its description and its other details, use `addAttachment(part, file, file)` for
  each `file` from `getAttachments(pdf)`.
- **[Signatures](signatures.md)** are left out with a warning, because they are only valid in the document that was
  signed.
- **Private data of programs** (`PieceInfo`) is left out, unless you set `keepPieceInfo: true`. Programs such as
  Illustrator keep their own version of a page there. It makes files much larger, and can contain what was removed from
  the page. No viewer shows it.
- **Settings of the document** are left out, such as the page that a viewer opens first, and the `info`. Only
  `extractPages()` keeps two of them:
  - The settings for viewing and printing, such as printing on both sides of the paper. To leave them out, use
    `keepViewerPreferences: false`.
  - The color profile that print shops and PDF/A need. To leave it out, use `keepOutputIntents: false`.

To give away only some pages of a document, use `extractPages()`. The new file contains nothing of the other pages. After
`removePage()`, the content of the page is not in the file either, and neither are the names of places on this page. But
the titles of bookmarks and articles stay, because they belong to the document.

If several documents contain the same picture or font, such as a logo, the merged file stores it only once. That can
also shrink a single file, if a program stored the same picture again for each page: `mergePdfs([file])` keeps one copy.
But the result is a new document, without the signatures, the password, and the `info` such as the title.

If the name of a field or an attachment is already taken, the new one gets another name, such as `name (2)`.
`addPagesFrom()` lists these names in `renamedFields` and `renamedAttachments`. `mergePdfs()` and `extractPages()`
return only a document, so they report it with a [warning](#errors-in-development-and-production).

Sometimes fields with the same name mean the same thing, such as the customer in a contract and in the letter that comes
with it. Merge them into one field, so that people fill it in only once:

```ts
const pdf = k.mergePdfs([file, otherFile], { mergeFields: true });
```

- If only one of the fields is filled in, the merged field shows its value everywhere. Everything else comes from the
  first document, such as the `label`, or whether the field is `required`. If the other field had more settings, there
  is a warning.
- No value gets lost. Fields with different values keep separate names, and there is a warning. The same applies to
  fields of different types, with different options or scripts, and to signature fields.
- A field with a total is merged only if all fields that it adds up are merged too. Otherwise, each page keeps its own
  total.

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

`unprotectPdf()` removes the protection.

With an empty password, everyone could open the document. That is why these mistakes are always an error, also in
production:

- The `userPassword` is given but has no value, such as `userPassword: process.env.PDF_PASSWORD` when that variable is
  not set.
- Neither a password nor the `permissions` restrict anything.

A password can have all letters, also Thai or Chinese ones. The older algorithms `aes-128` and `rc4-128` only support the
letters of Western European languages. With other letters, there is always an error, because other programs could not open the file.

To let everyone open the document, leave out the `userPassword`. If you leave out the `ownerPassword`, nobody can open
the document as its owner.

Only the user password keeps people from reading a document. Permissions are a request to viewers, and not all viewers
respect them.

### Files with encrypted attachments

In some files, only the attachments are encrypted, and everybody can read the pages. `loadPdf()` opens such a file without
the password. You can read, change, sign and save the document, and the attachments stay as they are. If you do one of
the following without the password, there is an error with the code `password`, also in production:

- Read the `data` of an attachment.
- Add an attachment.
- Copy the attachments to another document, for example with `mergePdfs()`.
- Change the protection with `protectPdf()` or `unprotectPdf()`.

If this happens, ask for the password, and open the file again with it.

## Redact: black out names and numbers

A black box that you draw over a name hides nothing, because people can still copy the text below it. `redact()` removes
the content from the file, and then covers the area:

```ts try=bill
import * as k from "kradat";

// On all pages
k.redact(pdf, k.findText(pdf, /\d{3}-\d{2}-\d{4}/));

// A box on one page, in points, such as on a page that is only a picture
k.redact(pdf.pages[0], { x: 400, y: 40, width: 150, height: 60 }, { fill: "#fff" });

const file = k.savePdf(pdf);
```

The areas are black, unless you set another `fill`. With `fill: false`, nothing covers them, and you see what is left:
the color or the gradient behind the text. In pictures, the removed pixels are black, or gray in a JPEG.

With `text`, you can say what kind of content was there:

```ts
k.redact(pdf, k.findText(pdf, "Mali Jaidee"), { text: "[Name]" });
k.redact(pdf, k.findText(pdf, /\S+@\S+/), {
  text: "[Mail]",
  fill: "#eee",
  color: "#c00",
  fontSize: 8,
});
```

- **Position:** the text is on the left of the area, unless you set `align`. For a name that spans two lines, it is on
  one of them.
- **Size:** without a `fontSize`, the text fills the height of the area. If it does not fit, it gets smaller, so that it
  never covers what is next to it. Below 4 points, there is a warning.
- **Color:** without a `color`, the text is white or black, whichever is easier to read.
- **Font:** the `font` works as for [other text](api.md#options-for-text).
- **Screen readers:** in documents with [tags](accessibility.md), they read the text where the name was, even in the
  middle of a sentence.

`redact()` permanently removes:

- **Letters** that are at least partly in the area. All others stay where they are.
- **Invisible text**, such as the text that a scanner puts behind its picture, and text in hidden layers.
- **Copies that other programs keep in the file:** small previews of the pages, the original document of the program
  that made the file, and the second version that some forms have for old programs (XFA).
- **Lines and shapes** that begin, end or have a corner in the area: the part inside it. A line that only passes through
  the area stays whole, because it does not reveal what was there.
- **Pixels of pictures** in the area. The rest of a picture stays as sharp as it is.
- **Comments and links** in the area, and the text that [tags](accessibility.md) contain for it. If a file shows the same
  comment on several pages, `redact()` removes it from all of them. A comment that only touches the edge of the area
  stays, because the box of a comment is a little larger than what it shows.
- **Form fields**, always as a whole. They are also removed from all other places where they are shown, because these
  show the same value.

Check the result before you send it to somebody, and keep these limits in mind:

- **Other places:** `redact()` only changes the areas that you give it. The same name can also be in `pdf.info`, in
  `getBookmarks(pdf)`, in `getAttachments(pdf)`, in the alternative text of a picture, and in the name of the file.
- **Text that is not on the page itself:** `findText()` does not find text in form fields, in comments, or in a picture.
  Look for it in `getFormValues(pdf)` and `getAnnotations(page)`.
- **Width of the gap:** the empty space shows how wide the text was, even if you write another `text` on it. With a list
  of names, people can find out which of them fit, as [a
  study](https://petsymposium.org/popets/2023/popets-2023-0069.pdf) shows. If that is a risk, make a new document with
  other words instead.
- **JPEG 2000 and JBIG2 pictures** are stored in another format afterwards, which often takes more space. They look the
  same.
- **Unreadable pictures**, such as damaged ones, can only be removed as a whole. If a part of one is in the area, you
  get a `PdfError` during development, and nothing changes. In production, the whole picture is removed, with a warning.
- **Invalid areas**, such as an `x` that is `NaN` or a `width` of 0, are always an error, also in production, and nothing
  is removed. Otherwise, a name could stay in a file that you send away.
- **Rotated or cropped pages:** if you change the `rotation` or the `cropBox` of a page, the matches, lines, images and
  comments that you found before are still at the right place. A box with your own numbers is not, because it always means
  the page as it is now.
- **Alternative text:** in documents with [tags](accessibility.md), a picture loses its alternative text if a part of
  the picture is removed, because the text could reveal what was there.
  [`setTargetStandards()`](accessibility.md#check-a-document-for-pdfua) finds pictures without one.

After `redact()`, `savePdf()` has to write a new file, because the original would still contain the content. So
`pdf.canSaveIncrementally` is `false`, and earlier signatures are lost.

### Let somebody check it first

A search can find too much, or miss something. So highlight the matches first, and let somebody check the file. That
works in any viewer that can add and remove highlights:

```ts
for (const match of k.findText(pdf, /\d{3}-\d{2}-\d{4}/)) {
  k.addMarkup(match.page, match, { contents: "Remove this" });
}

const toCheck = k.savePdf(pdf);
```

When you get the file back, remove what is highlighted. Some viewers, such as Acrobat, have special marks for this, with
the type `Redact`:

```ts
const checked = k.loadPdf(file);

for (const page of checked.pages) {
  const marks = k
    .getAnnotations(page)
    .filter(({ type, contents }) => type === "Redact" || contents === "Remove this");

  k.redact(checked, marks, { text: "[Number]" });
}
```

`redact()` also removes the marks. A mark of the type `Redact` can define how its area looks afterwards: the fill color,
and the text with its font, size, color and alignment. `redact()` uses these settings, unless you pass your own options.

- If such a mark has no color, the area stays empty, as in other programs.
- If a mark asks for its text to be repeated until the area is full, or has its own drawing for the area, there is a
  warning. `redact()` writes the text once, and does not use the drawing.

## Bookmarks

```ts try=bill
const chapter = k.addBookmark(pdf, "Chapter 1", { target: { page: pdf.pages[0] } });

k.addBookmark(chapter, "Section 1.1", { target: { page: pdf.pages[0], y: 300 } });
k.addBookmark(chapter, "Website", { target: { url: "https://example.com" } });

for (const bookmark of k.getBookmarks(pdf)) {
  console.log(bookmark.title, bookmark.target?.page, bookmark.children.length);
}
```

`updateBookmark()` changes the `title`, `target`, `bold`, `italic`, `color` and `open` of a bookmark. With
`target: null`, the bookmark leads nowhere:

```ts
const bookmark = k.addBookmark(pdf, "Chapter 2", { target: { page: pdf.pages[0] } });

k.updateBookmark(bookmark, { bold: true, target: { page: pdf.pages[0], y: 100 } });
```

Bookmarks and [links](annotations.md#add-links) can also set how much of the page to show. `zoom: 1.5` is 150%. Use
`fit` instead of `zoom` to fit something into the window of the viewer:

```ts
const [page] = pdf.pages;

k.addBookmark(pdf, "Overview", { target: { page, fit: "Fit" } });
k.addBookmark(pdf, "Map", {
  target: { page, fit: "FitR", x: 40, y: 200, width: 300, height: 200 },
});
```

| `fit`                          | What fits into the window                                       |
| ------------------------------ | --------------------------------------------------------------- |
| `"Fit"`                        | The whole page                                                  |
| `"FitH"`                       | Its width, with `y` at the top                                  |
| `"FitV"`                       | Its height, with `x` at the left edge                           |
| `"FitR"`                       | The area of `x`, `y`, `width` and `height`                      |
| `"FitB"`, `"FitBH"`, `"FitBV"` | Like the first three, but without the empty margins of the page |

PDF files have a limit here: for a page that is rotated by 90 or 270 degrees, they cannot store `y` with `FitH`, or `x`
with `FitV`.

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

Each attachment needs a unique name. If the name is taken, you get [an error during
development](#errors-in-development-and-production). In production, there is a warning, and the new file gets another name, such as
`data (2).xml`. To replace a file, remove the old one first:

```ts
k.removeAttachment(pdf, "data.xml");
k.addAttachment(pdf, { name: "data.xml", data: new TextEncoder().encode("<b/>") });
```

`removeAttachment()` also accepts an attachment from `getAttachments()`. If the file does not exist, nothing happens.

These attachments belong to the whole document. Files can also be [on a page](annotations.md#highlight-and-comment), as
a comment. This gets all files of both kinds:

```ts
const onPages = pdf.pages.flatMap(page => k.getAnnotations(page).flatMap(({ file }) => file ?? []));

const files = [...k.getAttachments(pdf), ...onPages];
```

**Do not use the `name` as a path.** It comes from the file, and can be something like `../../settings.json`. If you
save attachments from files of other people, use only the last part of the name.

## Documents that follow standards

`setTargetStandards(pdf, ["PDF/A-3u"])` makes a document for archives, and `"PDF/UA-1"` one that is accessible for
everyone. The guides for [PDF/A](pdf-a.md) and [PDF/UA](accessibility.md#check-a-document-for-pdfua) explain what these standards
need. `pdf.standards` lists the standards that a file claims to follow. If you [change such a
file](pdf-a.md#existing-files), have it checked again.

## Errors

Mistakes that your code or a file can cause are a `PdfError`. Its `code` tells you [what went wrong](api.md#errors):

```ts
try {
  k.loadPdf(protectedFile);
} catch (error) {
  if (error instanceof k.PdfError && error.code === "password") {
    console.log("Ask for the password");
  }
}
```

### Errors in development and production

After some mistakes, Kradat can still finish the document:

- [Letters that no font has](drawing.md#letters-that-are-missing)
- Something that a [standard](#documents-that-follow-standards) does not allow
- [Tags](accessibility.md#available-tags) that do not exist or are in the wrong place
- [Images](reading-text.md#images) that Kradat cannot read
- [Links](annotations.md#add-links) in comments
- Changes that a [signature](signatures.md#when-signatures-would-break) does not allow
- Wrong values for [what you draw](drawing.md), pages, comments, form fields and attachments
- A document without pages, which most viewers cannot open

You want to notice such a mistake while you develop, but it should not stop your app later. So `NODE_ENV` decides what
happens:

- **`development` or `test`:** Kradat throws an error.
- **`production`, or not set:** Kradat continues, and writes a warning to the console. In a browser without a bundler,
  there is no `NODE_ENV`, so the same applies.

Bundlers write the value of `NODE_ENV` into your app, so check what yours does. For browsers, esbuild writes
[`development` unless you use `minify`](https://esbuild.github.io/api/#platform). A wrong color would then stop the app
of your customers. With `onError`, your app behaves the same everywhere.

To decide yourself, use `onError`. If you throw the error, Kradat stops. Otherwise, it continues:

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

`onWarning` receives the warnings, for example to send them to your log. Without it, they go to the console.

Some warnings are not about a mistake, but about a result that you may not expect. Examples are a shadow in an SVG file
that Kradat cannot draw, pages without tags, removed pages that are still in the file, or drawings on a removed page,
which only [`drawPage()`](drawing.md#watermarks-logos-and-other-stamps) can still show. These are warnings during
development too, and never go to `onError`.

`createPdf()`, `mergePdfs()` and `extractPages()` have the same options. A document from `extractPages()` uses the
options of the original document, unless you pass others.

Many values come from data, such as a color that a customer chose, or a photo that somebody uploaded. This is what
Kradat does with a wrong value when it continues:

| Wrong value                                                                 | What Kradat does                          |
| --------------------------------------------------------------------------- | ----------------------------------------- |
| A color that does not exist, such as `#red`                                 | Uses black                                |
| Parts of a color, or an `opacity`, outside of 0 to 1                        | Uses the nearest number                   |
| The width of a line, or its dashes                                          | Draws a line that is 1 wide, or solid     |
| An unknown word for an option, such as `align: "middle"`                    | Ignores the option                        |
| The `fontSize`, `letterSpacing` or `rise` of a text                         | Ignores the option                        |
| A negative `width` of a text                                                | Does not break the lines                  |
| A `font` that is not a font                                                 | Ignores the option                        |
| The `width` of a table or a column that is not a number, or too small       | Makes it as wide as the cells need        |
| A `height` without space for a line or a row, also on the next page         | Draws one, which goes beyond the `height` |
| The path of an SVG                                                          | Draws as much of it as it can read        |
| A `clip`                                                                    | Cuts nothing off                          |
| A damaged image or [SVG file](drawing.md#svg-files)                         | Leaves an empty space                     |
| A PNG or SVG file that ends too early, such as after an interrupted upload  | Draws the part that is there              |
| The size of a [pattern](drawing.md#patterns)                                | Draws the area without the pattern        |
| A position that is not a number, or a shape without enough points           | Leaves it out                             |
| `pdf.pageLabels` from a page that does not exist, or two from the same page | Leaves them out                           |
| The `size` of a new page                                                    | Uses `a4`                                 |
| The `rotation` of a page                                                    | Keeps the old one                         |
| A box such as the `cropBox`, also one without an area or off the paper      | Keeps the old one                         |
| Both a `text` and a `stamp` for the same button                             | Changes neither of them                   |
| The size of the text in a form field                                        | Ignores the option                        |
| The `action` of a button                                                    | Leaves it out, or keeps the old one       |
| A comment or a link on a page that was removed                              | Leaves it out                             |
| A change to a field, a bookmark or a comment that was removed               | Makes the change, but nobody sees it      |
| A link or a bookmark that leads to a page that was removed                  | Leaves out the page                       |
| A bookmark below one that was removed                                       | Leaves it out as well                     |
| The name of a new field or attachment that is already taken                 | Adds a number, such as `a (2).txt`        |
| An empty name of a layer or an attachment, or an empty title of a bookmark  | Leaves it empty                           |
| `null`, or an empty text where a text is needed, such as `link: ""`         | Ignores the option                        |
| Something else in place of a text, such as a number, `null` or `NaN`        | Writes the number as a text, or nothing   |
| `NaN` or a number in place of something else, such as a list or an object   | Ignores the option                        |
| A property such as `pdf.info.title`, or one of the XMP metadata             | Keeps the old one                         |

**`null` and `undefined` are different.** Only `undefined` means that you leave something out. Data from a database
often has `null` instead, so write `color: customer.color ?? undefined` if a missing value is fine. In some places,
`null` has a meaning of its own: it makes an empty cell in a table, clears a field in `fillForm()`, and removes a value
in the [functions with `update`](api.md#change-what-is-there).

**Text is not converted.** Kradat ignores `width: "200"` and `bold: "false"`, because a text is neither a number nor
`true` or `false`.

**Parts use the value of the whole.** If a part of a text has the color `#red`, it gets the color of the whole text. A
cell of a table gets the color of its column or of the table.

Some mistakes are always an error, also in production, because nobody would notice in time that something went wrong:

- An invalid area for [`redact()`](#redact-black-out-names-and-numbers)
- Passwords, `permissions` and the `algorithm` of `protectPdf()`
- The `as` of [`flattenLayers()`](drawing.md#remove-hidden-layers)
- What [signatures](signatures.md) allow, and how they are checked, such as an invalid `date`
- Values for form fields
- The `data` of an attachment that is not a file
- Anything that a function cannot work without, such as the files of `mergePdfs()`, the options of a dropdown, or the
  stamp of `drawStamp()`

## Show it on a web page

Kradat makes documents, but does not show them. The simplest way is to let the browser show the document in a frame:

```ts
const frame = document.createElement("iframe");

frame.src = URL.createObjectURL(new Blob([k.savePdf(pdf)], { type: "application/pdf" }));
document.body.append(frame);
```

Each browser adds its own buttons, and browsers on phones often show nothing, or only the first page.
[PDF.js](https://mozilla.github.io/pdf.js/) draws each page on a canvas instead. That looks the same everywhere, and you
can add your own buttons. Install `pdfjs-dist`, and pass it the bytes:

```ts
import * as k from "kradat";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";

// Bundlers such as Vite use this address to find the worker of PDF.js
GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.mjs", import.meta.url).href;

const canvas = document.createElement("canvas");
/** How many pixels a point has */
const scale = 1.5;

async function show() {
  const shown = await getDocument({ data: k.savePdf(pdf) }).promise;
  // PDF.js counts pages from 1
  const page = await shown.getPage(1);
  const viewport = page.getViewport({ scale });

  canvas.width = viewport.width;
  canvas.height = viewport.height;
  await page.render({ canvas, viewport }).promise;
}

document.body.append(canvas);
await show();
```

Kradat and PDF.js both measure from the top left corner of the page as people see it. So this code writes a text where
somebody clicks, and shows the page again:

```ts
canvas.onclick = async ({ offsetX, offsetY }) => {
  k.drawText(pdf.pages[0], { text: "Approved", x: offsetX / scale, y: offsetY / scale });
  await show();
};
```

- PDF.js takes over the bytes, so you cannot use them afterwards. If you still need them, pass `bytes.slice()`.
- On sharp screens, multiply the size of the canvas and the `scale` for PDF.js by `devicePixelRatio`, and set the width
  of the canvas on the page with CSS.

## In a Web Worker

Kradat runs on the thread that calls it, so a large file can block a web page until the work is done. In a [Web
Worker](https://developer.mozilla.org/docs/Web/API/Web_Workers_API), the work runs on another thread, and the page keeps
responding.

The worker receives bytes, and sends bytes back. Save this as `pdf-worker.ts`:

```ts
import * as k from "kradat";

self.onmessage = ({ data: files }) => {
  const bytes = k.savePdf(k.mergePdfs(files));

  self.postMessage(bytes);
};
```

The page starts the worker, sends it the files, and receives the result later:

```ts
const worker = new Worker(new URL("./pdf-worker.ts", import.meta.url), { type: "module" });

worker.onmessage = ({ data }) => console.log(`The new file has ${data.length} bytes`);
worker.onerror = ({ message }) => console.log(`That did not work: ${message}`);

worker.postMessage([file, otherFile]);
```

- Send the bytes of a file, not a `PdfDocument`, because only plain data can go from one thread to another.
- The same code works in Bun. In Node.js, import `Worker` and `parentPort` from
  [`node:worker_threads`](https://nodejs.org/api/worker_threads.html), and receive messages with
  `on("message", data => …)`.

## Read and change the raw objects

If no function does what you need, you can read and change [the objects of the file](api.md#the-objects-of-a-file)
directly, with `pdf.objects`, `pdf.catalog` and `page.dict`.

## In the API

[Open and save](api.md#open-and-save) · [Pages](api.md#pages) · [Information](api.md#information) ·
[Bookmarks](api.md#bookmarks) · [Attachments](api.md#attachments) · [Errors](api.md#errors)
