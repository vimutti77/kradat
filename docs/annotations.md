# Links and comments

Annotations lie on top of a page, and are not a part of it: people can click on them, change them and
remove them. `page.annotations` has those of a page. [Form fields](forms.md) are
not among them.

## Links

```ts
page.annotations.addLink({ x: 40, y: 40, width: 100, height: 20 }, { url: "https://example.com" });

// All text that was found leads to a place in the document
for (const match of page.readText().find("INV-001")) {
  page.annotations.addLink(match, { page: pdf.pages[0], y: 300 });
}
```

## Comments

```ts
const [match] = page.readText().find("Water bill");

page.annotations.addMarkup(match, { contents: "Is this right?", author: "Mali" });
page.annotations.addMarkup(match, { style: "underline", color: "#00f" });
page.annotations.addNote({ x: 300, y: 40, contents: "Call them" });
page.annotations.addTextBox("ตรวจแล้ว", { x: 40, y: 100, font: thaiFont, stroke: "#c00" });
```

`style` is `highlight`, `underline`, `strikeout` or `squiggly`.

`addStamp()` takes a stamp of `pdf.createStamp()`, so a comment can look like anything that you can
draw.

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

## Make them a part of the page

```ts
const left = page.annotations.flatten();
```

After that, nobody can move or remove them. Links stay. So do annotations whose look the file does not
have: you get them back, to decide what to do. `pdf.flatten()` does it on all pages, and for the form
as well.
