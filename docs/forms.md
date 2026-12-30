# Forms

`getFields(pdf)` gives the fields of a document, on all of its pages.

## Fill in a form

```ts try=formFile
import * as k from "kradat";

const pdf = k.loadPdf(formFile);

k.fillForm(pdf, {
  "customer.name": "Mali",
  "customer.type": "Company",
  delivery: "post",
  agree: true,
});

const bytes = k.savePdf(pdf);
```

A text or an option can also be a number. `null` clears a field, and `undefined` leaves it as it is.

If the form does not have a name or a value, you get an error that says which ones there are.

## See what a form has

```ts try=formFile
for (const field of k.getFields(k.loadPdf(formFile))) {
  console.log(field.name, field.type, field.label, field.value, field.places);
}
```

`getFormValues(pdf)` gives only the names and the values, as `fillForm()` takes them, with `null` where nothing is chosen. You can
save them, also as JSON, and fill them in again later.

## Kinds of fields

| `type`      | Get it with                    | `value`                                               |
| ----------- | ------------------------------ | ----------------------------------------------------- |
| `text`      | `getTextField(pdf, name)`      | A text, empty if nobody filled it in                  |
| `checkbox`  | `getCheckbox(pdf, name)`       | `true` or `false`                                     |
| `radio`     | `getRadioGroup(pdf, name)`     | The `value` of one of `options`, or `undefined`       |
| `dropdown`  | `getDropdown(pdf, name)`       | The `value` of one of `options`, or `undefined`       |
| `list`      | `getListBox(pdf, name)`        | A list with the `value` of each chosen option         |
| `button`    | `getButton(pdf, name)`         | None. `button.text` is what is written on it          |
| `signature` | `getSignatureField(pdf, name)` | None, but `field.isSigned` says if someone has signed |

If a field has options, you can also give the text that people see, such as "Japan" for "JP".

`getField(pdf, name)` gives a field of any kind, or `undefined`. The other functions throw an error if there is no
such field.

```ts try=formFile
const pdf = k.loadPdf(formFile);
const type = k.getDropdown(pdf, "customer.type");

console.log(type.options.map(({ label }) => label));
k.updateField(type, { value: type.options[0].value, readOnly: true });
```

`updateField()` changes the value, the look, and what the field says about itself. [What each kind has](api.md#change-a-field)
is in the API. What you leave out stays as it is, and `null` as the `value` clears the field.

## Fill in other letters than Latin ones

Each field has a font in the form, and many of them have only Latin letters. Say which fonts to use for all
others, before you fill it in. [Fonts](drawing.md#fonts) shows how to load one.

```ts
const pdf = k.loadPdf(formFile);
const name = k.getTextField(pdf, "customer.name");

k.setFormFonts(pdf, [font]);
k.updateField(name, {
  value: "Νίκος Παπαδόπουλος",
  fontSize: 10,
  color: "#003366",
  align: "right",
});
```

If no font has a letter, [the same happens as in drawings](drawing.md#letters-that-are-missing): an error during
development, which leaves the field as it was, and a box with a warning in production. Or `onError` decides.

Arabic, Khmer and the scripts of India need [a plugin](drawing.md#languages) as well, which `loadPdf()` takes.
Fields begin on the left, so give those for Arabic and Hebrew `align: "right"`.

## Add fields

```ts
// People can type every letter of the font, so the document needs all of it
const font = k.loadFont(fontFile, { subset: false });
const place = { page, x: 40, width: 200, height: 22 };

k.addTextField(
  pdf,
  { ...place, name: "customer.name", y: 40 },
  { font, stroke: "#888", label: "Name of the customer" },
);
k.addTextField(
  pdf,
  { ...place, name: "customer.address", y: 70, height: 60 },
  { font, fill: "#eef", multiline: true },
);
k.addTextField(
  pdf,
  { ...place, name: "taxId", y: 140 },
  { font, maxLength: 13, comb: true, value: "0105536000001" },
);
k.addDropdown(
  pdf,
  {
    ...place,
    name: "country",
    y: 170,
    options: [
      { value: "JP", label: "日本" },
      { value: "DE", label: "Deutschland" },
    ],
  },
  { font, value: "JP" },
);
k.addCheckbox(
  pdf,
  { name: "agree", page, x: 40, y: 200, width: 14, height: 14 },
  { stroke: "#888" },
);
k.addRadioGroup(
  pdf,
  {
    name: "delivery",
    options: [
      { page, x: 40, y: 230, width: 14, height: 14, value: "post" },
      { page, x: 40, y: 250, width: 14, height: 14, value: "pickup" },
    ],
  },
  { stroke: "#888" },
);
```

- A dot in a name makes a group: `customer.name` and `customer.address` belong together.
- If a name is taken, that is [an error during development](documents.md#what-is-no-reason-to-stop). In production there is
  a warning, and the field gets another name, such as `taxId (2)`. `field.name` tells which one.
- Without a `fontSize`, the text gets the largest one that fits, and at most 12 if the field has several lines.
- `addListBox()` adds a field that shows its options as a list.

### One field at several places

A name that is on each page of a contract has to be typed only once:

```ts
const customer = k.addTextField(
  pdf,
  { name: "customer", page, x: 40, y: 310, width: 200, height: 22 },
  { stroke: "#888", label: "Name of the customer" },
);
const next = k.addPage(pdf);

k.addFieldPlace(customer, { page: next, x: 40, y: 40, width: 200, height: 22 });
k.addFieldPlace(customer, { page: next, x: 40, y: 80, width: 120, height: 14 }, { fontSize: 9 });

k.updateField(customer, { value: "Mali" }); // At all three places
```

- The new place looks like the first one. `fontSize`, `color` and `align` of its text can be others.
- A radio group needs the `value` of the button as well, which has to be one that the group has.
- A field for a signature can only be at one place.
- Fields of documents that you [merge](documents.md#merge-and-split) can become one as well, with `mergeFields: true`.

### A field for a signature

`addSignatureField()` adds a field to [sign](signatures.md) later. A `stamp` shows a drawing in it, such as a
signature by hand:

```ts try=page,logo
const field = k.addSignatureField(
  pdf,
  { name: "manager", page },
  { x: 40, y: 280, width: 160, height: 50 },
);
const look = k.createStamp(pdf, { width: 160, height: 50 });

k.drawImage(look, { image: logo, x: 0, y: 0 }, { height: 50 });
k.updateField(field, { stamp: look });
```

With `stamp: null`, the field is empty again.

### A button

```ts try=page
const place = { page, y: 350, width: 90, height: 24 };

k.addButton(
  pdf,
  { ...place, name: "send", x: 40 },
  {
    text: "Send",
    fill: "#1a5fb4",
    color: "#fff",
    action: { type: "SubmitForm", url: "https://example.com/form" },
  },
);
k.addButton(
  pdf,
  { ...place, name: "reset", x: 140 },
  { text: "Start over", stroke: "#1a5fb4", action: { type: "ResetForm" } },
);
k.addButton(
  pdf,
  { ...place, name: "print", x: 240 },
  { text: "Print", stroke: "#1a5fb4", action: { type: "Print" }, print: false },
);
```

| `action`                      | What happens when somebody presses it                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| `{ type: "SubmitForm", url }` | The values go to [your server](#get-what-people-send)                                  |
| `{ type: "ResetForm" }`       | All fields get the value that you gave them, or none. With `fields: names`, only these |
| `{ type: "Print" }`           | The viewer asks how to print the document                                              |
| `{ url }`, `{ page, y }`      | A web page or a place in the document opens, as with [links](annotations.md#add-links) |

- With `print: false`, the button is not on paper, where nobody can press it.
- Without a `fontSize`, the text has 12 points, or less if it does not fit.
- Screen readers say the text, unless there is a `label`. A button with only a sign on it needs one.
- `updateField(button, { stamp })` shows a drawing on it instead of the text, as for signatures. With `stamp: null`, or another
  `text`, it shows a text again.
- `getButton(pdf, "send")` gets a button of a file. `updateField()` changes its `text`, and its `action`, which is what it does.
- Kradat adds no scripts, and [PDF/A](pdf-a.md) allows no actions at all.

## Get what people send

The button sends a POST request with the names and values in the format FDF. `parseFdf()` takes that apart on the server, and
`fillForm()` takes the values:

```ts
const { values } = k.parseFdf(await request.arrayBuffer());
const pdf = k.loadPdf(formFile);

k.fillForm(pdf, values);
```

As with all forms on the web, anybody can send anything. So check the values before you use them, also those of fields
that are `readOnly`.

- With `fields: ["customer.name"]` next to the `url`, the button sends only these. Without it, it sends all.
- If a field is `required` and empty, the viewer sends nothing.
- Chrome and Edge send only FDF, and show nothing of what the server answers. On `localhost`, they need the
  permission for local networks.
- Acrobat knows more: with `format: "HTML"` it sends the same as web pages, with `"XFDF"` XML, and with `"PDF"`
  the whole document. With a `url` such as `mailto:forms@example.com`, it sends an e-mail. If your server answers with FDF,
  Acrobat asks for `#FDF` at the end of the `url`.
- Firefox does not send forms, and some other viewers do not either. Say on the page where else people can send the file.

## Flatten: make them a part of the page

```ts try=formFile
const pdf = k.loadPdf(formFile);

k.fillForm(pdf, { "customer.name": "Mali" });
k.flattenForm(pdf);
```

After that, nobody can change what is filled in. `flattenField(pdf, field)` does it for one field, and
`flattenPdf(pdf)` for the form and the comments together. Buttons stay as pictures of themselves. If you do not
want that, take them out with `removeField(pdf, field)` before.

## Good to know

- Scripts in a document are not run. If it adds up numbers with them, fill in the total as well.
- Fields show numbers and percentages as the form asks for it: `1,234.50` for the value `1234.5`, or `1.234,50`. In such
  a field, `"1,234.50"` becomes `"1234.50"`, because viewers calculate with the value, and would take it for 1.234. For
  dates, give the text that people should see.
- Some files have their form twice, the second time in an old format (XFA). That one is removed as soon
  as you change something, because it would still have the old values.
- When you [merge documents](documents.md#merge-and-split), a field gets another name if there is one with its
  name already, or becomes one with that if you want. Viewers go on calculating a total from the fields of its own
  form. Only if a script does more than to add up fields, or if one of the fields is on a page that you did not take,
  the total keeps its value, and there is a warning.

## In the API

[Form](api.md#form) · [Fields](api.md#fields) · [Adding fields](api.md#adding-fields)
