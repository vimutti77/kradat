# Tags for screen readers

This guide shows how to make documents that screen readers can read aloud, with tags, alternative text and a language,
and how to check them for PDF/UA.

A PDF page only contains letters, lines and pictures at their positions. Tags say what they are: a title, a paragraph, a
cell of a table. Screen readers need tags to read a document aloud. Programs that show the text in another layout, such
as on a small screen, need them too.

In many countries, documents of public offices must have tags. In the European Union, many companies also have to make
their products and services accessible since June 2025. The [European Accessibility
Act](https://commission.europa.eu/strategy-and-policy/policies/justice-and-fundamental-rights/disability/european-accessibility-act-eaa_en)
names, for example, online shops, banks, e-books, and travel by plane, bus, train and ship. Services of very small
companies are exempt.

## Make a document with tags

Set `tagged: true` when you create the document. Then everything that you draw gets a tag:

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

Text without a `tag` is a paragraph. Use `Artifact` for things that nobody needs to hear, such as page numbers. Lines
and areas are artifacts by default.

Set the title and the language as well. Screen readers read the title first, and need the language to pronounce the
text. For text in another language, set it in the `tag`: `{ name: "P", language: "th" }`.

## Alternative text for pictures

Describe each picture with `alt`. For a decorative picture, use `alt: ""` as in HTML, and screen readers skip it:

```ts
k.drawImage(page, { image: logo, x: 40, y: 40 }, { height: 40, alt: "Water works of Chiang Mai" });
k.drawImage(page, { image: flowers, x: 400, y: 40 }, { height: 40, alt: "" });

// A group with an "alt" is a single picture for screen readers
k.drawGroup(page, { x: 40, y: 100, alt: "You used 12 m³ in May, and 18 m³ in June" }, chart => {
  k.drawRectangle(chart, { x: 0, y: 60, width: 30, height: 120 });
  k.drawRectangle(chart, { x: 40, y: 0, width: 30, height: 180 });
});
```

Without an `alt`, screen readers only say that there is a picture. [The check for PDF/UA](#check-a-document-for-pdfua) reports
pictures without an `alt`, so you notice if you forgot one. Pictures inside a group with an `alt` do not need their own.

[Stamps](drawing.md#watermarks-logos-and-other-stamps), pages of other files and [SVG files](drawing.md#svg-files) are
pictures too, and screen readers do not read the text inside them. For a watermark on every page, use `alt: ""`, because
it is decoration.

## Tables

[`drawTable()`](drawing.md#tables) adds the tags for rows and cells, and connects the parts of a table that continues on
the next page. You only have to add a `tag` if the cells of a column are the headers of their rows:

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

You can also set the `tag` of a single cell. With `tag: "Artifact"` for the whole table, screen readers skip it.

## Lists and other groups

To put several things into one tag, draw them in a [group](drawing.md#groups-and-layers) with a `tag`. You can also
build a table this way, without `drawTable()`: use a `Table` that contains a `TR` for each row, with a `TH` or `TD` for
each cell, including empty ones. For a cell over several columns, use `{ name: "TD", colSpan: 2 }`.

A list is an `L` that contains an `LI` for each item. If you draw something else directly into the list, it gets an `LI`
of its own. Use `Lbl` for the bullet or the number in front of an item:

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

For a numbered list, use the tag `{ name: "L", numbering: "Decimal" }`. The default is `Disc`. The others are `Circle`,
`Square`, `UpperRoman`, `LowerRoman`, `UpperAlpha`, `LowerAlpha` and `None`.

A table of contents is a `TOC` that contains a `TOCI` for each line. Add links, so that people can go to the pages:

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

A footnote is a `Note`. It is at the end of the page, but it belongs to a paragraph. Add the tag to that paragraph, so
that people hear the footnote there:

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

## Available tags

The names come from the PDF standard:

| Tag                       | What it is                                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `H1` to `H6`              | Headings. Do not skip a level: an `H3` comes after an `H2`                                                                                  |
| `P`                       | A paragraph                                                                                                                                 |
| `BlockQuote`              | A quote of one or more paragraphs                                                                                                           |
| `Sect`, `Div`             | Parts of a document                                                                                                                         |
| `L`                       | A list. It contains an `LI` for each item. In the item, `Lbl` is the bullet or number, and `LBody` is the rest. Kradat adds `LBody` for you |
| `TOC`                     | A table of contents. It contains a `TOCI` for each line, which can contain another `TOC` for the level below                                |
| `Table`                   | A table. It contains `TR` for rows, `TH` for headers of columns or rows, and `TD` for other cells                                           |
| `THead`, `TBody`, `TFoot` | Groups of rows. A table with one of them needs a `TBody`                                                                                    |
| `Caption`                 | The title of a table, a list or a table of contents. It comes first                                                                         |
| `Figure`                  | A picture. This is the default for everything with an `alt`                                                                                 |
| `Link`, `Span`, `Code`    | Parts of a text: a link, any other part, and code                                                                                           |
| `Note`                    | A footnote. `Reference` is the number in the text that refers to it                                                                         |
| `Artifact`                | Something that screen readers skip                                                                                                          |

If a tag is in a place where the standard does not allow it, such as a `TD` outside of a `TR`, there is [an error during
development](documents.md#errors-in-development-and-production). In production, there is a warning. The tag stays there, but screen
readers may not understand it.

## Reading order

Screen readers read everything in the order in which you draw it. To change this order, or to draw one paragraph in
several parts, add the tags yourself, and draw into them:

```ts
const pdf = k.createPdf({ tagged: true });
const contents = k.addTag(pdf.tags, "Sect");
const paragraph = k.addTag(pdf.tags, "P");
const place = { x: 40, y: 40 };
const options = { width: 200, height: 100, font, tag: paragraph };

// The text continues on the next page, but is one paragraph
let { rest } = k.drawText(k.addPage(pdf), { ...place, text: longText }, options);

while (rest) {
  ({ rest } = k.drawText(k.addPage(pdf), { ...place, text: rest }, options));
}

// This is drawn last, but read first
k.drawText(
  k.addPage(pdf, { at: 0 }),
  { text: "Contents", x: 40, y: 40 },
  { font, tag: k.addTag(contents, "H1") },
);
```

`pdf.tags` contains all tags of the document. `addTag(tag, name)` adds a new tag inside another one.

## Links and form fields

The part of a text that has a `link` gets the tag `Link`. For a form field, set the `tag` that it belongs to:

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

To turn something else into a link, such as a picture, add a `Link` tag yourself, and put both the picture and the link
into it:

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

- **Links:** `contents` says where a link leads. By default, this is the web address, or the text of a link to a page.
  If a link to a page has no text, set its `contents`.
- **Form fields** need a `label`.
- **Order:** without a `tag`, links, fields and comments are read after everything that is already there.

When you [flatten](forms.md#flatten-make-them-a-part-of-the-page) a form or comments, their tags stay, and still say
what they were.

## Existing files

`pdf.tagged` tells you whether a document has tags. If it does, everything that you draw on it gets a tag too, and text
is a paragraph by default. Without a tag, nobody would hear it. With `autoTag: false`, only things with a `tag` or an
`alt` get a tag, and everything else is an `Artifact`:

```ts
const pdf = k.loadPdf(file, { autoTag: false });

k.drawText(pdf.pages[0], { text: "Copy", x: 40, y: 40 }, { fontSize: 60, opacity: 0.2, font });
```

If a document has no tags, Kradat does not add any, because only people know what is a title and what is a paragraph. If
only the new parts had tags, screen readers could skip everything else.

## Merge and split

Pages keep their tags when you copy or move them, also into another document. Screen readers read them in the new order
of the pages:

```ts
const all = k.mergePdfs([file, otherFile]);
const part = k.extractPages(all, [1, 0]); // Page 2 is read first

k.movePage(all, { page: all.pages[1], to: 0 });
```

If only some of the files have tags, the merged document keeps those. Screen readers skip the pages without tags, so
there is a warning that lists these pages. `addPagesFrom()` does the same. The warning goes to the console, or to
`onWarning`:

```ts
const pdf = k.mergePdfs([file, otherFile], {
  // Pages 3 to 5 have no tags, so that screen readers leave them out
  onWarning: warning => console.log(warning.message),
});
```

- **Languages:** `pdf.language` is the language of the first file that has one. If another file has a different
  language, its tags keep it. Without tags, there is no place for a second language. The merged document then only has a
  `pdf.language` if all files have the same one, and there is a warning if they do not.
- **Paragraphs and tables over several pages** are split where you split the pages. With `movePage()`, they stay in one
  piece, in their old place in the reading order.
- **File size:** files without tags are smaller. If nobody needs the tags, use `keepTags: false` for `mergePdfs()` and
  `extractPages()`.
- **`drawPage()`** draws a whole page as a picture, without its tags. Give it an `alt`.

## Check a document for PDF/UA

PDF/UA (ISO 14289-1) is the standard for accessible PDF files. After `setTargetStandards()`, `savePdf()` checks its
rules, and tells you what is missing:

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

If nothing is missing, the file declares that it is PDF/UA, and `pdf.standards` contains `"PDF/UA-1"`. If something is
missing, there is [an error during development](documents.md#errors-in-development-and-production). In production, there is a
warning, and the file does not declare it.

Kradat checks:

- **The document:** it has a title and a language, and everything that is not decoration has a tag.
- **Tags:** headings do not skip a level, all rows of a table have the same number of cells, and lists and tables only
  contain what belongs in them.
- **Descriptions:** pictures, links, comments and form fields have one. A decorative picture needs `alt: ""`.
- **Fonts:** all fonts are in the file. Use a [font file](drawing.md#font-files), and not a standard font.
- **Passwords:** the `algorithm` is `aes-128` or `rc4-128`, because `aes-256` is newer than the standard, and screen
  readers are allowed to read the document. If you need `aes-256`, leave out PDF/UA. The tags stay in the file, so
  screen readers can still read it. It only does not declare that it is PDF/UA.

A document can follow [PDF/A](pdf-a.md) at the same time, for archives and public offices: `["PDF/A-3a", "PDF/UA-1"]`.
If it breaks the rules of one standard, it still declares the other one.

No program can check whether the tags are right, or whether an `alt` describes its picture. Listen to your document with
a screen reader, such as [NVDA](https://www.nvaccess.org). For files from other programs, use
[veraPDF](https://verapdf.org) or [PAC](https://pac.pdf-accessibility.org). Both are free, and check more rules.
