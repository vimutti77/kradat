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

page.drawText("Water bill", { x: 40, y: 40, size: 24, font, tag: "h1" });
page.drawText("Please pay by 31 January.", { x: 40, y: 80, font });
page.drawText("Page 1", { x: 40, y: 800, font, tag: "artifact" });
```

Text without a `tag` is a paragraph. An `artifact` is something that nobody has to hear, such as the number of the
page. Lines, areas and pictures are that by default.

Screen readers say the title first, and need the language to pronounce the text. A `tag` can have a language of its
own: `{ name: "p", language: "th" }`.

## Pictures

Say with `alt` what a picture shows. Without it, screen readers leave it out, which is right for decoration:

```ts
page.drawImage(logo, { x: 40, y: 40, height: 40, alt: "Water works of Chiang Mai" });

// Several drawings can be one picture
page.drawGroup({ x: 40, y: 100, alt: "You used 12 m³ in May, and 18 m³ in June" }, chart => {
  chart.drawRectangle({ x: 0, y: 60, width: 30, height: 120 });
  chart.drawRectangle({ x: 40, y: 0, width: 30, height: 180 });
});
```

## Lists and tables

What you draw in a [group](drawing.md#groups-and-layers) with a `tag` is inside of that tag. Text in a list is an item, and text
in a row is a cell:

```ts
const pdf = PdfDocument.create({ tagged: true });
const page = pdf.addPage();
const rows = [
  ["Water", "12 m³", "240.00"],
  ["Service", "", "30.00"],
];

page.drawGroup({ x: 40, y: 40, tag: "table" }, table => {
  table.drawGroup({ tag: "tr" }, row => {
    for (const [i, title] of ["", "Used", "Price"].entries()) {
      row.drawText(title, { x: i * 100, y: 0, font, tag: "th" });
    }
  });

  for (const [n, cells] of rows.entries()) {
    table.drawGroup({ y: 20 + n * 20, tag: "tr" }, row => {
      row.drawLine({ from: { x: 0, y: 0 }, to: { x: 300, y: 0 } });

      for (const [i, text] of cells.entries()) {
        // The first cell is the title of its row
        row.drawText(text, {
          x: i * 100,
          y: 4,
          font,
          tag: i > 0 ? "td" : { name: "th", scope: "row" },
        });
      }
    });
  }
});
```

Draw empty cells too, so that all rows have the same number of them. A cell can take the space of several, with
`colSpan` and `rowSpan`: `{ name: "td", colSpan: 2 }`.

In front of an item, a sign or a number is a `label`:

```ts
page.drawGroup({ x: 40, y: 200, tag: "ul" }, list => {
  for (const [i, text] of ["Cash", "Bank transfer"].entries()) {
    list.drawGroup({ y: i * 16, tag: "li" }, item => {
      item.drawText("•", { x: 0, y: 0, font, tag: "label" });
      item.drawText(text, { x: 12, y: 0, font });
    });
  }
});
```

## The tags

They have the names of HTML:

| Tag                       | What it is                                                                   |
| ------------------------- | ---------------------------------------------------------------------------- |
| `h1` to `h6`              | Titles. Leave out no level: an `h3` comes after an `h2`                      |
| `p`                       | A paragraph                                                                  |
| `blockquote`              | A quote of one or more paragraphs                                            |
| `section`, `div`          | Parts of a document                                                          |
| `ul`, `ol`                | A list, and one with numbers. `li` is an item, and `label` is in front of it |
| `table`                   | With `tr` for rows, `th` for the titles of columns or rows, and `td`         |
| `thead`, `tbody`, `tfoot` | Groups of rows. A table with one of them needs a `tbody`                     |
| `caption`                 | The title of a table or of a list. It comes first                            |
| `figure`                  | A picture. That is what everything with an `alt` is if it has no `tag`       |
| `a`, `span`, `code`       | Parts of a text: a link, any other part, and code                            |
| `artifact`                | Nothing that has to be read                                                  |

## The order

Screen readers read in the order in which you draw. For another order, and for what is drawn in several parts, add the
tags yourself, and draw into them:

```ts
const pdf = PdfDocument.create({ tagged: true });
const contents = pdf.tags.add("section");
const paragraph = pdf.tags.add("p");
let rest = longText;

// It goes on on the next page, but is one paragraph
while (rest) {
  const box = { x: 40, y: 40, width: 200, height: 100 };

  ({ rest } = pdf.addPage().drawText(rest, { ...box, font, tag: paragraph }));
}

// It is drawn last, but read first
pdf.addPage({ at: 0 }).drawText("Contents", { x: 40, y: 40, font, tag: contents.add("h1") });
```

`pdf.tags` is what all tags are in. Each tag has `add()` for those inside of it.

## Links and form fields

Put a link into the tag of its text, and a field to where it belongs:

```ts
const pdf = PdfDocument.create({ tagged: true });
const page = pdf.addPage();
const paragraph = pdf.tags.add("p");
const { width } = page.drawText("Pay on ", { x: 40, y: 40, font, tag: paragraph });
// Added after the text in front of it, because that is the order for reading
const link = paragraph.add("a");
const area = page.drawText("our page", { x: 40 + width, y: 40, font, tag: link });

page.annotations.addLink(
  { x: 40 + width, y: 40, width: area.width, height: area.height },
  { url: "https://example.com/pay" },
  { tag: link, contents: "Pay the water bill" },
);
pdf.form.addTextField("name", {
  ...{ page, x: 40, y: 80, width: 200, height: 20 },
  label: "Your name",
  tag: pdf.tags.add("p"),
});
```

The `contents` of a link say where it leads to. By default, that is the web address, so a link to a page needs them. A
field needs a `label`. Without a `tag`, links, fields and comments come after everything that is there already.

When you [flatten](forms.md#flatten-make-them-a-part-of-the-page) a form or comments, their tags stay, and say what they were.

## Files that you open

`pdf.tagged` says if a document has tags. If it has, what you draw on it gets tags in the same way. Kradat cannot give
tags to a document that has none, because only people know what is what.

Pages that come from another document lose their tags, also with `PdfDocument.merge()`. To put a whole page into another
one, use `drawPage()` with an `alt`.

## PDF/UA: check it

The standard for such documents is PDF/UA (ISO 14289-1). Set it, and `save()` tells you what is missing:

```ts
const pdf = PdfDocument.create({ tagged: true });

pdf.standards = ["PDF/UA-1"];
pdf.info.title = "Water bill";
pdf.language = "en";
pdf.addPage().drawImage(logo, { x: 40, y: 40, tag: "figure" });

try {
  pdf.save();
} catch (error) {
  if (error instanceof PdfError && error.code === "standard") {
    // Page 1: it has a picture without words for it. Give it an "alt"
    console.log(error.message);
  }
}
```

Kradat looks for:

- **The document**: a title, a language, and tags for everything that is not decoration.
- **Tags**: titles without gaps between their levels, tables with the same number of cells in all rows, and lists and
  tables with only what belongs in them.
- **Words**: for pictures, links, comments and form fields.
- **Fonts** that are in the file. Take a [font file](drawing.md#font-files), and not a standard font.
- **Passwords**: only with the `algorithm` `aes-128`, because `aes-256` is newer than the standard, and only if screen readers
  can read the document.

No program can check if the tags are right, or if the `alt` says what is in the picture. Listen to your document with a
screen reader, such as [NVDA](https://www.nvaccess.org). For files from other programs, [veraPDF](https://verapdf.org) and
[PAC](https://pac.pdf-accessibility.org) check more rules, and are free.

For archives and offices, a document can follow [PDF/A](pdf-a.md) as well: `pdf.standards = ["PDF/A-3a", "PDF/UA-1"]`.
