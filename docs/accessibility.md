# Tags for screen readers

A page of a PDF file has only letters, lines and pictures at their positions. Tags say what they are: a title, a
paragraph, a cell of a table. Screen readers need that to read a document aloud, and so do programs that show its text
in another way, such as on a small screen. In many countries, documents of public offices have to have tags. In the
European Union, many companies have to make what they offer accessible too, since June 2025: the
[European Accessibility Act](https://commission.europa.eu/strategy-and-policy/policies/justice-and-fundamental-rights/disability/european-accessibility-act-eaa_en)
names online shops, banks, e-books, and travel by plane, bus, train and ship, for example. Services of very small companies
are an exception.

## Make a document with tags

Say it when you create the document. Then everything that you draw gets a tag:

```ts
import * as k from "kradat";

const pdf = k.createPdf({ tagged: true });
const page = k.addPage(pdf);

k.updateInfo(pdf, { title: "Water bill" });
k.updatePdf(pdf, { language: "en" });

k.drawText(page, { text: "Water bill", x: 40, y: 40 }, { fontSize: 24, font, tag: "H1" });
k.drawText(page, { text: "Please pay by 31 January.", x: 40, y: 80 }, { font });
k.drawText(page, { text: "Page 1", x: 40, y: 800 }, { font, tag: "Artifact" });
```

Text without a `tag` is a paragraph. An `Artifact` is something that nobody has to hear, such as the number of the
page. Lines and areas are that by default.

Screen readers say the title first, and need the language to pronounce the text. A `tag` can have a language of its
own: `{ name: "P", language: "th" }`.

## Pictures

Say with `alt` what a picture shows. If it is only decoration, write `alt: ""` as in HTML, and screen readers leave it
out:

```ts
k.drawImage(page, { image: logo, x: 40, y: 40 }, { height: 40, alt: "Water works of Chiang Mai" });
k.drawImage(page, { image: flowers, x: 400, y: 40 }, { height: 40, alt: "" });

// Several drawings can be one picture
k.drawGroup(page, { x: 40, y: 100, alt: "You used 12 m³ in May, and 18 m³ in June" }, chart => {
  k.drawRectangle(chart, { x: 0, y: 60, width: 30, height: 120 });
  k.drawRectangle(chart, { x: 40, y: 0, width: 30, height: 180 });
});
```

Without `alt`, screen readers only say that there is a picture, and [the check for PDF/UA](#pdfua-check-it) finds it. So
you notice if you forgot one. In a group with an `alt`, pictures do not need their own.

[Stamps](drawing.md#watermarks-logos-and-other-stamps), pages of other files and [SVG files](drawing.md#svg-files) are
pictures too, and nobody hears the texts in them. A watermark on every page is decoration: `alt: ""`.

## Tables

[`drawTable()`](drawing.md#tables) says by itself what the rows and cells are, and where a table goes on on the next
page. Only say it if the cells of a column are the titles of their rows:

```ts
k.drawTable(
  page,
  {
    rows: [
      ["Water", "12 m³", "240.00"],
      ["Service", null, "30.00"],
    ],
    x: 40,
    y: 40,
  },
  { font, head: [["", "Used", "Price"]], columns: [{ tag: "TH" }] },
);
```

A single cell can have a `tag` too. With `tag: "Artifact"` for the table, nobody hears any of it.

## Lists and other groups

What you draw in a [group](drawing.md#groups-and-layers) with a `tag` is inside of that tag. That is also how you can
make a table without `drawTable()`: a `Table` with a `TR` for each row, and in it a `TH` or `TD` for each cell, also
for empty ones. For a cell over several columns, that is `{ name: "TD", colSpan: 2 }`.

In a list, everything that is not an item gets one of its own. In front of an item, a sign or a number is an `Lbl`:

```ts
k.drawGroup(page, { x: 40, y: 200, tag: "L" }, list => {
  for (const [i, text] of ["Cash", "Bank transfer"].entries()) {
    k.drawGroup(list, { y: i * 16, tag: "LI" }, item => {
      k.drawText(item, { text: "•", x: 0, y: 0 }, { font, tag: "Lbl" });
      k.drawText(item, { text, x: 12, y: 0 }, { font });
    });
  }
});
```

For a list with numbers, the `tag` is `{ name: "L", numbering: "Decimal" }`. The others are `Disc`, which is the default,
`Circle`, `Square`, `UpperRoman`, `LowerRoman`, `UpperAlpha`, `LowerAlpha` and `None`.

A table of contents is a `TOC`, and each of its lines a `TOCI`. With links to the pages, people can go there:

```ts
const pdf = k.createPdf({ tagged: true });
const first = k.addPage(pdf);
const chapters = [
  { title: "Prices", page: k.addPage(pdf) },
  { title: "Terms", page: k.addPage(pdf) },
];

k.drawGroup(first, { x: 40, y: 40, tag: "TOC" }, contents => {
  for (const [i, { title, page }] of chapters.entries()) {
    k.drawGroup(contents, { y: i * 20, tag: "TOCI" }, item => {
      k.drawText(item, { text: [{ text: title, link: { page } }], x: 0, y: 0 }, { font });
      k.drawText(item, { text: `${pdf.pages.indexOf(page) + 1}`, x: 200, y: 0 }, { font });
    });
  }
});
```

A footnote is a `Note`. It is at the end of the page, but belongs to its paragraph, so that people hear it there:

```ts
const pdf = k.createPdf({ tagged: true });
const page = k.addPage(pdf);
const price = k.addTag(pdf.tags, "P");
const { width } = k.drawText(
  page,
  { text: "It costs 120 baht", x: 40, y: 40 },
  { font, tag: price },
);

k.drawText(
  page,
  { text: "1", x: 40 + width, y: 38 },
  { fontSize: 7, font, tag: k.addTag(price, "Reference") },
);
k.drawText(
  page,
  { text: "1 With tax", x: 40, y: 780 },
  { fontSize: 8, font, tag: k.addTag(price, "Note") },
);
```

## The tags

They have the names of the PDF standard:

| Tag                       | What it is                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| `H1` to `H6`              | Titles. Leave out no level: an `H3` comes after an `H2`                                          |
| `P`                       | A paragraph                                                                                      |
| `BlockQuote`              | A quote of one or more paragraphs                                                                |
| `Sect`, `Div`             | Parts of a document                                                                              |
| `L`                       | A list. `LI` is an item, `Lbl` is in front of it, and `LBody`, which it gets by itself, the rest |
| `TOC`                     | A table of contents. `TOCI` is a line of it, which can have a `TOC` in it for what is below it   |
| `Table`                   | With `TR` for rows, `TH` for the titles of columns or rows, and `TD` for other cells             |
| `THead`, `TBody`, `TFoot` | Groups of rows. A table with one of them needs a `TBody`                                         |
| `Caption`                 | The title of a table, a list or a table of contents. It comes first                              |
| `Figure`                  | A picture. That is what everything with an `alt` is if it has no `tag`                           |
| `Link`, `Span`, `Code`    | Parts of a text: a link, any other part, and code                                                |
| `Note`                    | A footnote. A `Reference` is the sign in the text for it                                         |
| `Artifact`                | Nothing that has to be read                                                                      |

A tag that is where it cannot be, such as a `TD` outside of a `TR`, is
[no reason to stop](documents.md#what-is-no-reason-to-stop) in production. It stays there, but screen readers may not
understand it.

## The order

Screen readers read in the order in which you draw. For another order, and for what is drawn in several parts, add the
tags yourself, and draw into them:

```ts
const pdf = k.createPdf({ tagged: true });
const contents = k.addTag(pdf.tags, "Sect");
const paragraph = k.addTag(pdf.tags, "P");
const place = { x: 40, y: 40 };
const options = { width: 200, height: 100, font, tag: paragraph };

// It goes on on the next page, but is one paragraph
let { rest } = k.drawText(k.addPage(pdf), { ...place, text: longText }, options);

while (rest) {
  ({ rest } = k.drawText(k.addPage(pdf), { ...place, text: rest }, options));
}

// It is drawn last, but read first
k.drawText(
  k.addPage(pdf, { at: 0 }),
  { text: "Contents", x: 40, y: 40 },
  { font, tag: k.addTag(contents, "H1") },
);
```

`pdf.tags` is what all tags are in. `addTag(tag, name)` adds one inside of another.

## Links and form fields

A part of a text that has a `link` gets the tag `Link`. A field can say in which tag it belongs:

```ts
const pdf = k.createPdf({ tagged: true });
const page = k.addPage(pdf);
const link = { url: "https://example.com/pay" };

k.drawText(page, { text: ["Pay on ", { text: "our page", link }], x: 40, y: 40 }, { font });
k.addTextField(
  pdf,
  { name: "name", page, x: 40, y: 80, width: 200, height: 20 },
  { label: "Your name", tag: k.addTag(pdf.tags, "P") },
);
```

Something else that leads somewhere, such as a picture, is in a tag that you add:

```ts
const pdf = k.createPdf({ tagged: true });
const page = k.addPage(pdf);
const tag = k.addTag(pdf.tags, "Link");
const box = k.drawImage(
  page,
  { image: logo, x: 40, y: 40 },
  { width: 60, tag: k.addTag(tag, "Figure"), alt: "Our company" },
);

k.addLink(page, { area: box, target: { url: "https://example.com" } }, { tag });
```

The `contents` of a link say where it leads to. By default, that is the web address, or the text that leads to a page.
Other links to a page need them. A field needs a `label`. Without a `tag`, links, fields and comments come after everything that is there already.

When you [flatten](forms.md#flatten-make-them-a-part-of-the-page) a form or comments, their tags stay, and say what they were.

## Files that you open

`pdf.tagged` says if a document has tags. If it has, what you draw on it gets tags in the same way: a text is a paragraph
if you do not say what it is. Otherwise, nobody would hear it. With `autoTag: false`, only what you give a `tag` or an
`alt` gets one, and all others are an `Artifact`:

```ts
const pdf = k.loadPdf(file, { autoTag: false });

k.drawText(pdf.pages[0], { text: "Copy", x: 40, y: 40 }, { fontSize: 60, opacity: 0.2, font });
```

A document without tags stays without them. Kradat cannot give it any, because only people know what is what. If only
the new parts had tags, screen readers could leave out everything else.

## Merge and split

Pages take their tags along, also into another document. They are read in the order of the pages, wherever you put them:

```ts
const all = k.mergePdfs([file, otherFile]);
const part = k.extractPages(all, [1, 0]); // Page 2 is read first

k.movePage(all, { page: all.pages[1], to: 0 });
```

If only some files have tags, the merged document has those. But screen readers leave out pages without any, so there is a
warning that says which pages these are. It is the same for `addPagesFrom()`. The warning goes to the console, or to
`onWarning`:

```ts
const pdf = k.mergePdfs([file, otherFile], {
  // Pages 3 to 5 have no tags, so that screen readers leave them out
  onWarning: warning => console.log(warning.message),
});
```

- **Languages**: `pdf.language` is that of the first file that says one. If another file has a different one, its part says
  so. Without tags, nothing could say that, so there is only a `pdf.language` if it is the same in all files, and a warning if not.
- **What goes on from one page to the next**, such as a paragraph or a table, is divided where you divide the pages. With
  `movePage()`, it stays where it is.
- **Without tags**, files are smaller. If nobody needs them, use `keepTags: false` for `mergePdfs()` and `extractPages()`.
- **`drawPage()`** puts a whole page into another one, as a picture. Give it an `alt`, because its tags stay behind.

## PDF/UA: check it

The standard for such documents is PDF/UA (ISO 14289-1). With `setTargetStandards()`, `savePdf()` knows its rules, and tells
you what is missing:

```ts
import * as k from "kradat";

const pdf = k.createPdf({
  tagged: true,
  // Page 1: the form field "name" has no "label"
  onError: error => console.log(error.message),
});
const page = k.addPage(pdf);

k.updateInfo(pdf, { title: "Water bill" });
k.updatePdf(pdf, { language: "en" });
k.setTargetStandards(pdf, ["PDF/UA-1"]);
k.drawText(page, { text: "Water bill", x: 40, y: 40 }, { font, tag: "H1" });
k.addTextField(pdf, { name: "name", page, x: 40, y: 80, width: 200, height: 20 }, { font });

const bytes = k.savePdf(pdf);
```

If nothing is missing, the file says that it is
PDF/UA, and `pdf.standards` has `"PDF/UA-1"` in it. If something is missing, that is
[no reason to stop](documents.md#what-is-no-reason-to-stop) in production, but the file does not say it.

Kradat looks for:

- **The document**: a title, a language, and tags for everything that is not decoration.
- **Tags**: titles without gaps between their levels, tables with the same number of cells in all rows, and lists and
  tables with only what belongs in them.
- **Words**: for pictures, links, comments and form fields. A picture that is only decoration needs `alt: ""`.
- **Fonts** that are in the file. Take a [font file](drawing.md#font-files), and not a standard font.
- **Passwords**: only with the `algorithm` `aes-128` or `rc4-128`, because `aes-256` is newer than the standard, and only if screen
  readers may read the document. If you need `aes-256`, protect the document with it, and leave PDF/UA out. The tags stay in
  it, so screen readers read it as well. It only does not say that it is PDF/UA.

For archives and offices, a document can follow [PDF/A](pdf-a.md) as well: `["PDF/A-3a", "PDF/UA-1"]`. If it breaks the rules
of only one of them, it says that it follows the other one.

No program can check if the tags are right, or if the `alt` says what is in the picture. Listen to your document with a
screen reader, such as [NVDA](https://www.nvaccess.org). For files from other programs, [veraPDF](https://verapdf.org) and
[PAC](https://pac.pdf-accessibility.org) check more rules, and are free.
