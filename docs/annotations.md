# Links and comments

Links and comments lie on top of a page, and are not a part of it: people can click on them, change them
and remove them. PDF files call them annotations, and `page.annotations` has those of a page.
[Form fields](forms.md) are not among them.

## Add links

A link leads to a web address, or to a place in the document:

```ts
page.annotations.addLink({ x: 40, y: 40, width: 100, height: 20 }, { url: "https://example.com" });

// All text that was found leads to a place in the document
for (const match of page.readText().find("INV-001")) {
  page.annotations.addLink(match, { page: pdf.pages[0], y: 300 });
}
```

## Highlight and comment

```ts
const [match] = page.readText().find("Water bill");

page.annotations.addMarkup(match, { contents: "Is this right?", author: "Mali" });
page.annotations.addMarkup(match, { style: "underline", color: "#00f" });
page.annotations.addNote({ x: 300, y: 40, contents: "Call them" });
page.annotations.addTextBox("Checked", { x: 40, y: 100, stroke: "#c00" });
```

The `style` of `addMarkup()` is `highlight`, `underline`, `strikeout` or `squiggly`. `addNote()` puts a small
sign on the page that shows its text, and `addTextBox()` the text itself.

Lines and shapes point to something, or go around it:

```ts
const comments = page.annotations;

comments.addLine({ from: { x: 200, y: 90 }, to: { x: 260, y: 60 }, end: "closedArrow" });
comments.addRectangle({
  x: 260,
  y: 40,
  width: 80,
  height: 24,
  strokeWidth: 2,
  contents: "Too much?",
});
comments.addEllipse({ x: 100, y: 200, radius: 20, stroke: "#06c", fill: "#cdf", opacity: 0.5 });
```

They have a red line if you do not give a color. `addPolygon()` takes the corners of an area, and `addInk()` the
points of lines that somebody drew. A line can start and end with `openArrow`, `closedArrow`, `circle`, `square`,
`diamond`, `butt` or `slash`.

A comment can also look like anything that you can [draw](drawing.md):

```ts
const stamp = pdf.createStamp({ width: 120, height: 30 });

stamp.drawText("APPROVED", { x: 8, y: 5, size: 18, color: "#080" });
page.annotations.addStamp(stamp, { x: 400, y: 40, width: 120, author: "Mali" });
```

Files can be on a page as well, as a paper clip that people open:

```ts
page.annotations.addFile("prices.csv", new TextEncoder().encode("Tea,20"), {
  x: 300,
  y: 80,
  mimeType: "text/csv",
  contents: "The prices of last year",
});
```

`annotation.file` has the `name` and the `data` of it. These files are not in `pdf.attachments`, which has
[those of the whole document](documents.md#attachments).

## Read, change and remove

```ts
const text = page.readText();

for (const annotation of page.annotations) {
  console.log(annotation.type, annotation.author, annotation.contents, annotation.box);

  if (annotation.type === "highlight") {
    console.log(text.textIn(annotation.box));
    annotation.contents = "Done";
  } else {
    annotation.remove();
  }
}
```

Comments can be answers to others. `annotation.replies` has the answers to one, and `annotation.replyTo` is the
comment that one answers. `reply()` adds an answer:

```ts
const note = page.annotations.addNote({ x: 300, y: 120, contents: "Is this right?" });

note.reply("Yes, I have asked them", { author: "Mali" });
```

Viewers for reviews show answers in a list next to the page. Nothing of them is on the page itself, and some
viewers, such as those of browsers, do not show them.

## Flatten: make them a part of the page

```ts
const left = page.annotations.flatten();
```

After that, nobody can move or remove them. Of a file, only the paper clip is left. Two kinds stay as they are:

- Links
- Comments of which nobody can say what they look like, such as a note without an icon in the file. You get them back,
  to decide what to do.

`pdf.flatten()` does it on all pages, and for the form as well.

## In the API

[Links and comments](api.md#links-and-comments)
