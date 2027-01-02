# Links and comments

This guide shows how to add links, highlights, comments, shapes and files to a page, and how to read, change, remove and
flatten them.

Links and comments lie on top of the page, and are not part of its content. People can click on them, and change or
remove comments. PDF files call all of them annotations, and `getAnnotations(page)` returns those of a page. [Form
fields](forms.md) are not included.

## Add links

A link opens a web address, or a place in the document. A whole text can be a link, or only a part of it:

```ts try=page
import * as k from "kradat";

const link = { url: "https://example.com" };

k.drawText(page, { text: ["Read more on ", { text: "our site", link }, "."], x: 40, y: 700 });
```

The link follows the text to the next line, and into groups. A [stamp](drawing.md#watermarks-logos-and-other-stamps)
keeps its links on each page that you draw it on, such as the address of your site in a letterhead. Where a
[`clip`](drawing.md#groups-and-layers) or the edge of a stamp cuts off the text, the link does not work either. Text in
comments and form fields cannot have links.

Links are blue and underlined, unless that part of the text has its own `color` or `underline`. `linkStyle` changes the
look of all links, in a document or in one text, such as a table of contents:

```ts try
const pdf = k.createPdf({ linkStyle: { color: "#c00", underline: true } });
const [contents, chapter] = [k.addPage(pdf), k.addPage(pdf)];

k.drawText(
  contents,
  { text: [{ text: "1  Introduction", link: { page: chapter } }], x: 40, y: 40 },
  { linkStyle: false },
);
```

With `false`, links look like the rest of the text. With `"auto"`, they have the default look.

Any other area of a page can be a link too:

```ts try=billPage
import * as k from "kradat";

k.addLink(page, {
  area: { x: 40, y: 40, width: 100, height: 20 },
  target: { url: "https://example.com" },
});

// Turn every match into a link to a place in the document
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

The `style` of `addMarkup()` is `Highlight`, `Underline`, `StrikeOut` or `Squiggly`. `addNote()` adds an icon that opens
the text of the note. `addTextBoxAnnotation()` shows its text directly on the page.

Use lines and shapes to point to something, or to circle it:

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

Without a color, they have a red line. There are also functions for free shapes: `addPolygonAnnotation()` takes the
corners of an area, `addPolyLineAnnotation()` takes the points of a line with several parts, and `addInkAnnotation()`
takes the points of lines drawn by hand:

```ts try=billPage
const corners = [
  { x: 100, y: 90 },
  { x: 140, y: 90 },
  { x: 140, y: 120 },
];

k.addPolyLineAnnotation(page, corners, { start: "Circle", end: "OpenArrow", fill: "#fff" });
k.addInkAnnotation(page, [corners], { stroke: "#00f", strokeWidth: 2 });
```

The `start` and the `end` of a line can be `OpenArrow`, `ClosedArrow`, `Circle`, `Square`, `Diamond`, `Butt` or `Slash`.
`ROpenArrow` and `RClosedArrow` are arrows that point the other way. Closed shapes are filled with the color of the
line, or with `fill`.

A comment can also show anything that you can [draw](drawing.md), such as a rubber stamp:

```ts try=billPage
const stamp = k.createStamp(pdf, { width: 120, height: 30 });

k.drawText(stamp, { text: "APPROVED", x: 8, y: 5 }, { fontSize: 18, color: "#080" });
k.addStampAnnotation(page, { stamp, x: 400, y: 40 }, { width: 120, author: "Mali" });
```

You can also attach a file to a place on the page. It appears as a paper clip that people can open:

```ts try=billPage
k.addFileAnnotation(
  page,
  { name: "prices.csv", data: new TextEncoder().encode("Tea,20"), x: 300, y: 80 },
  { mimeType: "text/csv", contents: "The prices of last year" },
);
```

`annotation.file` has the `name` and the `data` of the file. `getAttachments()` does not return these files, but only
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

When you change the `contents` of a text box, it shows the new text right away:

- **Look:** all of the text gets the same look, in the font of the box.
- **Missing letters:** if the font does not have all of the letters, Kradat uses a font that all viewers have, and gives
  a warning. If that font does not have them either, [the same happens as with other
  text](drawing.md#letters-that-are-missing). To write such letters, remove the box, and add a new one with a `font`.
- **Size:** the box keeps its size. Only a box that you have just added without a `height` grows with its text.

`type` is the name that PDF files use. Some of these names differ from the functions that add the annotations:

| Added with                 | `type`                                              |
| -------------------------- | --------------------------------------------------- |
| `addNote()`                | `Text`                                              |
| `addTextBoxAnnotation()`   | `FreeText`                                          |
| `addRectangleAnnotation()` | `Square`                                            |
| `addEllipseAnnotation()`   | `Circle`                                            |
| `addMarkup()`              | Its `style`: `Highlight`, or `StrikeOut`, and so on |
| `addFileAnnotation()`      | `FileAttachment`                                    |

People can reply to a comment. `annotation.replies` has the replies to a comment, and `annotation.replyTo` is the
comment that a reply belongs to. `addReply()` adds a reply:

```ts try=billPage
const note = k.addNote(page, { x: 300, y: 120, contents: "Is this right?" });

k.addReply(note, "Yes, I have asked them", { author: "Mali" });
```

Programs for reviews, such as Acrobat, list the replies with the comment. The page itself does not show them, and some
viewers, such as those in browsers, do not show them at all. In documents with [tags](accessibility.md), screen readers
read them right after the comment.

## Flatten: make them a part of the page

```ts
const left = k.flattenAnnotations(page);
```

After that, nobody can move or remove the comments. Their replies and hidden comments are removed.
Two kinds of annotations stay as they are:

- **Links and files**, because nobody could open them anymore. `flattenAnnotations()` does not return them. To remove one,
  use `removeAnnotation()`. For a file, `flattenAnnotation()` keeps only the picture of the paper clip.
- **Comments without a known look**, such as a note that has no icon in the file, or a text box with letters that no
  font in the file has. `flattenAnnotations()` returns them, so that you can decide what to do with them.

`flattenPdf()` flattens the comments on all pages, and the form as well. It returns the comments without a known look of all
pages:

```ts
for (const { page, type, contents } of k.flattenPdf(pdf)) {
  console.log(pdf.pages.indexOf(page) + 1, type, contents);
}
```

## In the API

[Annotations](api.md#annotations)
