# Tags for screen readers

A page of a PDF file has only letters, lines and pictures at their positions. Tags say what they are: a title, a
paragraph, a cell of a table. Screen readers need that to read a document aloud, and so do programs that show its text
in another way, such as on a small screen. In many countries, documents of public offices have to have tags.

## Make a document with tags

Say it when you create the document. Then everything that you draw gets a tag:

```ts
const pdf = PdfDocument.create({ tagged: true });
const page = pdf.addPage();

pdf.info.title = "Water bill";
pdf.language = "en";

page.drawText("Water bill", { x: 40, y: 40, size: 24, font, tag: "H1" });
page.drawText("Please pay by 31 January.", { x: 40, y: 80, font });
page.drawText("Page 1", { x: 40, y: 800, font, tag: "Artifact" });
```

Text without a `tag` is a paragraph. An `Artifact` is something that nobody has to hear, such as the number of the
page. Lines, areas and pictures are that by default.

Screen readers say the title first, and need the language to pronounce the text. A `tag` can have a language of its
own: `{ name: "P", language: "th" }`.

## Pictures

Say with `alt` what a picture shows. You do not have to: without it, or with `alt: ""` as in HTML, screen readers leave
the picture out, which is right for decoration:

```ts
page.drawImage(logo, { x: 40, y: 40, height: 40, alt: "Water works of Chiang Mai" });

// Several drawings can be one picture
page.drawGroup({ x: 40, y: 100, alt: "You used 12 m³ in May, and 18 m³ in June" }, chart => {
  chart.drawRectangle({ x: 0, y: 60, width: 30, height: 120 });
  chart.drawRectangle({ x: 40, y: 0, width: 30, height: 180 });
});
```

## Lists and tables

What you draw in a [group](drawing.md#groups-and-layers) with a `tag` is inside of that tag. In a row,
everything that is not a cell gets one of its own, and in a list an item:

```ts
const pdf = PdfDocument.create({ tagged: true });
const page = pdf.addPage();
const rows = [
  ["Water", "12 m³", "240.00"],
  ["Service", "", "30.00"],
];

page.drawGroup({ x: 40, y: 40, tag: "Table" }, table => {
  table.drawGroup({ tag: "TR" }, row => {
    for (const [i, title] of ["", "Used", "Price"].entries()) {
      row.drawText(title, { x: i * 100, y: 0, font, tag: "TH" });
    }
  });

  for (const [n, cells] of rows.entries()) {
    table.drawGroup({ y: 20 + n * 20, tag: "TR" }, row => {
      row.drawLine({ from: { x: 0, y: 0 }, to: { x: 300, y: 0 } });

      for (const [i, text] of cells.entries()) {
        // The first cell is the title of its row
        row.drawText(text, {
          x: i * 100,
          y: 4,
          font,
          tag: i > 0 ? "TD" : { name: "TH", scope: "Row" },
        });
      }
    });
  }
});
```

Draw empty cells too, so that all rows have the same number of them. A cell can take the space of several, with
`colSpan` and `rowSpan`: `{ name: "TD", colSpan: 2 }`.

In front of an item, a sign or a number is an `Lbl`:

```ts
page.drawGroup({ x: 40, y: 200, tag: "L" }, list => {
  for (const [i, text] of ["Cash", "Bank transfer"].entries()) {
    list.drawGroup({ y: i * 16, tag: "LI" }, item => {
      item.drawText("•", { x: 0, y: 0, font, tag: "Lbl" });
      item.drawText(text, { x: 12, y: 0, font });
    });
  }
});
```

For a list with numbers, the `tag` is `{ name: "L", numbering: "Decimal" }`. The others are `Disc`, which is the default,
`Circle`, `Square`, `UpperRoman`, `LowerRoman`, `UpperAlpha`, `LowerAlpha` and `None`.

A table of contents is a `TOC`, and each of its lines a `TOCI`. With links to the pages, people can go there:

```ts
const pdf = PdfDocument.create({ tagged: true });
const first = pdf.addPage();
const chapters = [
  { title: "Prices", page: pdf.addPage() },
  { title: "Terms", page: pdf.addPage() },
];

first.drawGroup({ x: 40, y: 40, tag: "TOC" }, contents => {
  for (const [i, { title, page }] of chapters.entries()) {
    contents.drawGroup({ y: i * 20, tag: "TOCI" }, item => {
      item.drawText([{ text: title, link: { page } }], { x: 0, y: 0, font });
      item.drawText(`${pdf.pages.indexOf(page) + 1}`, { x: 200, y: 0, font });
    });
  }
});
```

A footnote is a `Note`. It is at the end of the page, but belongs to its paragraph, so that people hear it there:

```ts
const pdf = PdfDocument.create({ tagged: true });
const page = pdf.addPage();
const price = pdf.tags.add("P");
const { width } = page.drawText("It costs 120 baht", { x: 40, y: 40, font, tag: price });

page.drawText("1", { x: 40 + width, y: 38, size: 7, font, tag: price.add("Reference") });
page.drawText("1 With tax", { x: 40, y: 780, size: 8, font, tag: price.add("Note") });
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
const pdf = PdfDocument.create({ tagged: true });
const contents = pdf.tags.add("Sect");
const paragraph = pdf.tags.add("P");
let rest = longText;

// It goes on on the next page, but is one paragraph
while (rest) {
  const box = { x: 40, y: 40, width: 200, height: 100 };

  ({ rest } = pdf.addPage().drawText(rest, { ...box, font, tag: paragraph }));
}

// It is drawn last, but read first
pdf.addPage({ at: 0 }).drawText("Contents", { x: 40, y: 40, font, tag: contents.add("H1") });
```

`pdf.tags` is what all tags are in. Each tag has `add()` for those inside of it.

## Links and form fields

A part of a text that has a `link` gets the tag `Link`. A field can say in which tag it belongs:

```ts
const pdf = PdfDocument.create({ tagged: true });
const page = pdf.addPage();
const link = { url: "https://example.com/pay" };

page.drawText(["Pay on ", { text: "our page", link }], { x: 40, y: 40, font });
pdf.form.addTextField("name", {
  ...{ page, x: 40, y: 80, width: 200, height: 20 },
  label: "Your name",
  tag: pdf.tags.add("P"),
});
```

Something else that leads somewhere, such as a picture, is in a tag that you add:

```ts
const pdf = PdfDocument.create({ tagged: true });
const page = pdf.addPage();
const tag = pdf.tags.add("Link");
const place = { x: 40, y: 40, width: 60 };
const box = page.drawImage(logo, { ...place, tag: tag.add("Figure"), alt: "Our company" });

page.annotations.addLink(box, { url: "https://example.com" }, { tag });
```

The `contents` of a link say where it leads to. By default, that is the web address, or the text that leads to a page.
Other links to a page need them. A field needs a `label`. Without a `tag`, links, fields and comments come after everything that is there already.

When you [flatten](forms.md#flatten-make-them-a-part-of-the-page) a form or comments, their tags stay, and say what they were.

## Files that you open

`pdf.tagged` says if a document has tags. If it has, what you draw on it gets tags in the same way: a text is a paragraph
if you do not say what it is. Otherwise, nobody would hear it. With `autoTag: false`, only what you give a `tag` or an
`alt` gets one, and all others are an `Artifact`:

```ts
const pdf = PdfDocument.load(file, { autoTag: false });

pdf.pages[0].drawText("Copy", { x: 40, y: 40, size: 60, opacity: 0.2, font });
```

A document without tags stays without them. Kradat cannot give it any, because only people know what is what. If only
the new parts had tags, screen readers could leave out everything else.

Pages that come from another document lose their tags, also with `PdfDocument.merge()`. To put a whole page into another
one, use `drawPage()` with an `alt`.

## Check it

The standard for such documents is PDF/UA. Besides tags, it asks for a title, a language, and fonts that are in the file,
so take a [font file](drawing.md#font-files) and not a standard font. Kradat does not yet write into the file that it follows the
standard. Free programs check it: [veraPDF](https://verapdf.org) and [PAC](https://pac.pdf-accessibility.org).

They cannot check if the tags are right. Listen to your document with a screen reader, such as
[NVDA](https://www.nvaccess.org).
