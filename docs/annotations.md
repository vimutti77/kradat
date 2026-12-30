# Links and comments

Links and comments lie on top of a page, and are not a part of it: people can click on them, change them
and remove them. PDF files call them annotations, and `getAnnotations(page)` gives those of a page.
[Form fields](forms.md) are not among them.

## Add links

A link leads to a web address, or to a place in the document. A text can have one, or a part of it:

```ts try=page
import * as k from "kradat";

const link = { url: "https://example.com" };

k.drawText(page, { text: ["Read more on ", { text: "our site", link }, "."], x: 40, y: 700 });
```

The link goes with the text to the next line, and into groups. A [stamp](drawing.md#watermarks-logos-and-other-stamps) has its links on each page that
you draw it on, such as the address of your site in a letterhead. Where a [`clip`](drawing.md#groups-and-layers) or the
edge of a stamp cuts off the text, nobody can click on it. Text in comments and form fields cannot have links.

Links are blue and underlined, unless the part has a `color` or an `underline` of its own. `linkStyle` is for all of them:
for those of a document, or of one text, such as a table of contents:

```ts try
const pdf = k.createPdf({ linkStyle: { color: "#c00", underline: true } });
const [contents, chapter] = [k.addPage(pdf), k.addPage(pdf)];

k.drawText(
  contents,
  { text: [{ text: "1  Introduction", link: { page: chapter } }], x: 40, y: 40 },
  { linkStyle: false },
);
```

With `false`, links look like the other text, and with `"auto"` as they do by default.

Anything else on a page can have a link too:

```ts try=billPage
import * as k from "kradat";

k.addLink(page, {
  area: { x: 40, y: 40, width: 100, height: 20 },
  target: { url: "https://example.com" },
});

// All text that was found leads to a place in the document
for (const match of k.findText(page, "INV-001")) {
  k.addLink(page, { area: match, target: { page: pdf.pages[0], y: 300 } });
}
```

## Highlight and comment

```ts try=billPage
const [match] = k.findText(page, "Water bill");

k.addMarkup(page, match, { contents: "Is this right?", author: "Mali" });
k.addMarkup(page, match, { style: "Underline", color: "#00f" });
k.addNote(page, { x: 300, y: 40, contents: "Call them" });
k.addTextBoxAnnotation(page, { text: "Checked", x: 40, y: 100 }, { stroke: "#c00" });
```

The `style` of `addMarkup()` is `Highlight`, `Underline`, `StrikeOut` or `Squiggly`. `addNote()` puts a small
sign on the page that shows its text, and `addTextBoxAnnotation()` the text itself.

Lines and shapes point to something, or go around it:

```ts try=billPage
k.addLineAnnotation(
  page,
  { from: { x: 200, y: 90 }, to: { x: 260, y: 60 } },
  { end: "ClosedArrow" },
);
k.addRectangleAnnotation(
  page,
  { x: 260, y: 40, width: 80, height: 24 },
  { strokeWidth: 2, contents: "Too much?" },
);
k.addEllipseAnnotation(
  page,
  { x: 100, y: 200, radius: 20 },
  { stroke: "#06c", fill: "#cdf", opacity: 0.5 },
);
```

They have a red line if you do not give a color. `addPolygonAnnotation()` takes the corners of an area,
`addPolyLineAnnotation()` those of a line, and `addInkAnnotation()` the points of lines that somebody drew by hand:

```ts try=billPage
const corners = [
  { x: 100, y: 90 },
  { x: 140, y: 90 },
  { x: 140, y: 120 },
];

k.addPolyLineAnnotation(page, corners, { start: "Circle", end: "OpenArrow", fill: "#fff" });
k.addInkAnnotation(page, [corners], { stroke: "#00f", strokeWidth: 2 });
```

A line can start and end with `OpenArrow`, `ClosedArrow`, `ROpenArrow` and `RClosedArrow` for the same the other way
round, `Circle`, `Square`, `Diamond`, `Butt` or `Slash`. Closed ones have the color of the line inside, or that of `fill`.

A comment can also look like anything that you can [draw](drawing.md):

```ts try=billPage
const stamp = k.createStamp(pdf, { width: 120, height: 30 });

k.drawText(stamp, { text: "APPROVED", x: 8, y: 5 }, { fontSize: 18, color: "#080" });
k.addStampAnnotation(page, { stamp, x: 400, y: 40 }, { width: 120, author: "Mali" });
```

Files can be on a page as well, as a paper clip that people open:

```ts try=billPage
k.addFileAnnotation(
  page,
  { name: "prices.csv", data: new TextEncoder().encode("Tea,20"), x: 300, y: 80 },
  { mimeType: "text/csv", contents: "The prices of last year" },
);
```

`annotation.file` has the `name` and the `data` of it. `getAttachments()` does not give these files, but only
[those of the whole document](documents.md#attachments), although viewers such as Acrobat list both together.

## Read, change and remove

```ts
const text = k.extractText(page);

for (const annotation of k.getAnnotations(page)) {
  console.log(annotation.type, annotation.author, annotation.contents, annotation.box);

  if (annotation.type === "Highlight") {
    console.log(k.extractTextIn(text, annotation));
    k.updateAnnotation(annotation, { contents: "Done" });
  } else {
    k.removeAnnotation(annotation.page, annotation);
  }
}
```

A text box shows its new `contents` right away, in one look for all words. The font stays. If it does not have all of the
letters, the text gets one that all viewers have, and there is a warning. If that does not have them either, what
happens is [the same as for other text](drawing.md#letters-that-are-missing). To write them, remove the box, and add another
one with a `font`. The size of the box stays as well, but one that you have just added without a `height` grows with the text.

The `type` has the name that it has in PDF files. Most say what they are, but some differ from the functions that add them:

| Added with                 | `type`                                              |
| -------------------------- | --------------------------------------------------- |
| `addNote()`                | `Text`                                              |
| `addTextBoxAnnotation()`   | `FreeText`                                          |
| `addRectangleAnnotation()` | `Square`                                            |
| `addEllipseAnnotation()`   | `Circle`                                            |
| `addMarkup()`              | Its `style`: `Highlight`, or `StrikeOut`, and so on |
| `addFileAnnotation()`      | `FileAttachment`                                    |

Comments can be answers to others. `annotation.replies` has the answers to one, and `annotation.replyTo` is the
comment that one answers. `addReply()` adds an answer:

```ts try=billPage
const note = k.addNote(page, { x: 300, y: 120, contents: "Is this right?" });

k.addReply(note, "Yes, I have asked them", { author: "Mali" });
```

Programs for reviews, such as Acrobat, list the answers with the comment. Nothing of them is on the page itself, and
some viewers, such as those of browsers, do not show them. In documents with [tags](accessibility.md), they are read
right after the comment.

## Flatten: make them a part of the page

```ts
const left = k.flattenAnnotations(page);
```

After that, nobody can move or remove them. The answers to a comment go with it, and so do hidden comments. These stay as they
are:

- Links and files, because nobody could open them after that. `removeAnnotation()` takes one away, and
  `flattenAnnotation()` leaves only the paper clip of a file.
- Comments of which nobody can say what they look like, such as a note without an icon in the file, or a text box with
  letters that no font of the file has. You get them back, to decide what to do.

`flattenPdf()` does it on all pages, and for the form as well. It gives you what is left on any of them:

```ts
for (const { page, type, contents } of k.flattenPdf(pdf)) {
  console.log(pdf.pages.indexOf(page) + 1, type, contents);
}
```

## In the API

[Annotations](api.md#annotations)
