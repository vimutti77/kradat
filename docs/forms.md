# Forms

This guide shows how to fill in a form, how to add fields and buttons, how to receive what people send, and how to
flatten a form so that nobody can change it.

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

For a text or an option, you can also pass a number. `null` clears a field, and `undefined` leaves it as it is.

If the form does not have a field with that name, or a field does not accept the value, the error lists the names or
values that exist.

## List the fields

```ts try=formFile
for (const field of k.getFields(k.loadPdf(formFile))) {
  console.log(field.name, field.type, field.label, field.value, field.places);
}
```

`getFields(pdf)` returns the fields of all pages. `getFormValues(pdf)` returns only the names and the values, in the
form that `fillForm()` takes, with `null` where nothing is chosen. You can save them, for example as JSON, and fill them
in again later.

## Field types

| `type`      | Get it with                    | `value`                                               |
| ----------- | ------------------------------ | ----------------------------------------------------- |
| `text`      | `getTextField(pdf, name)`      | A string, empty if nobody filled it in                |
| `checkbox`  | `getCheckbox(pdf, name)`       | `true` or `false`                                     |
| `radio`     | `getRadioGroup(pdf, name)`     | The `value` of one of `options`, or `undefined`       |
| `dropdown`  | `getDropdown(pdf, name)`       | The `value` of one of `options`, or `undefined`       |
| `list`      | `getListBox(pdf, name)`        | A list with the `value` of each chosen option         |
| `button`    | `getButton(pdf, name)`         | None. `button.text` is the text on it                 |
| `signature` | `getSignatureField(pdf, name)` | None, but `field.isSigned` says if someone has signed |

If a field has options, you can also pass the label that people see, such as "Japan" for "JP".

`getField(pdf, name)` returns a field of any type, or `undefined` if there is none. The other functions throw an error
if there is no field with that name and type.

```ts try=formFile
const pdf = k.loadPdf(formFile);
const type = k.getDropdown(pdf, "customer.type");

console.log(type.options.map(({ label }) => label));
k.updateField(type, { value: type.options[0].value, readOnly: true });
```

`updateField()` changes the value, the look and the settings of a field. The API lists [the options for each
type](api.md#change-a-field). Options that you leave out stay as they are. A `value` of `null` clears the field.

## Fill in non-Latin text

Each field uses a font of the form, which often has only Latin letters. Before you fill in other text, set the fonts for
all other letters with `setFormFonts()`. [Fonts](drawing.md#fonts) shows how to load a font.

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

Without `setFormFonts()`, Kradat uses Helvetica if the font in the file does not have all letters of the new text. Many files
only contain the letters that they already use. The field then looks different, and there is a warning.

If no font has a letter, [the same happens as in drawings](drawing.md#letters-that-are-missing). During development,
there is an error, and the field stays as it was. In production, there is a warning, and the field shows a box instead
of the letter. With `onError`, you decide yourself.

Arabic, Khmer and the scripts of India also need [a plugin](drawing.md#languages), which you pass to `loadPdf()`. Text
in fields is aligned to the left by default, so use `align: "right"` for Arabic and Hebrew.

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
- If a name is already taken, there is [an error during development](documents.md#errors-in-development-and-production). In
  production, there is a warning, and the field gets another name, such as `taxId (2)`. `field.name` has the name that
  it got.
- Without a `fontSize`, the text is as large as the field allows. In fields with several lines, it has at most 12
  points.
- `addListBox()` adds a field that shows its options as a list.

### Show one field in several places

A field can appear in several places, so that people type a name only once for all pages of a contract:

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

- The new place looks like the first one. You can change the `fontSize`, the `color` and the `align` of its text.
- For a radio group, also pass the `value` of the button. It has to be one of the options of the group.
- A signature field can only be in one place.
- When you [merge](documents.md#merge-and-split) documents with `mergeFields: true`, fields with the same name become
  one field.

### Add a signature field

`addSignatureField()` adds a field that somebody can [sign](signatures.md) later. A `stamp` shows a drawing in the
field, such as a handwritten signature:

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

To make the field empty again, use `stamp: null`.

### Add a button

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

| `action`                      | What happens when people click the button                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `{ type: "SubmitForm", url }` | The viewer sends the values to [your server](#receive-submitted-forms)                                          |
| `{ type: "ResetForm" }`       | All fields go back to the value that you gave them, or become empty. `fields: names` limits this to some fields |
| `{ type: "Print" }`           | The viewer opens its print dialog                                                                               |
| `{ url }`, `{ page, y }`      | A web page or a place in the document opens, as with [links](annotations.md#add-links)                          |

- With `print: false`, the button does not appear on paper, where nobody can click it.
- Without a `fontSize`, the text has 12 points, or fewer if it does not fit.
- Screen readers read the text of the button, or its `label` if there is one. A button with only an icon needs a
  `label`.
- `updateField(button, { stamp })` shows a drawing on the button instead of the text. With `stamp: null`, or a new
  `text`, it shows text again.
- `getButton(pdf, "send")` returns a button of a file. `updateField()` can change its `text` and its `action`.
- Kradat never adds scripts. [PDF/A](pdf-a.md) does not allow any actions.

## Receive submitted forms

A button with the action `SubmitForm` sends a POST request with the names and values in the format FDF. On the server,
`parseFdf()` reads it, and `fillForm()` takes the values:

```ts
const { values } = k.parseFdf(await request.arrayBuffer());
const pdf = k.loadPdf(formFile);

k.fillForm(pdf, values);
```

As with every form on the web, anybody can send anything. Check the values before you use them, including those of
fields that are `readOnly`.

- **Only some fields:** with `fields: ["customer.name"]` next to the `url`, the button sends only these fields. By
  default, it sends all of them.
- **Required fields:** if a field is `required` and empty, the viewer sends nothing.
- **Chrome and Edge** can only send FDF, and do not show the answer of the server. To send to `localhost`, they need the
  permission for local networks.
- **Acrobat** supports more formats: `format: "HTML"` sends the same as a form on a web page, `"XFDF"` sends XML, and
  `"PDF"` sends the whole document. With a `url` such as `mailto:forms@example.com`, it sends an email. If your server
  answers with FDF, Acrobat needs `#FDF` at the end of the `url`.
- **Firefox** and some other viewers cannot send forms. Tell people on the page where else they can send the file.

## Flatten: make them a part of the page

```ts try=formFile
const pdf = k.loadPdf(formFile);

k.fillForm(pdf, { "customer.name": "Mali" });
k.flattenForm(pdf);
```

After that, nobody can change the values. `flattenField(pdf, field)` flattens a single field, and `flattenPdf(pdf)`
flattens the form and the comments together. Buttons stay on the page as pictures. To avoid that, remove them first with
`removeField(pdf, field)`.

## Good to know

- **Scripts:** Kradat does not run the scripts of a document. If a form adds up numbers with a script, fill in the total
  as well.
- **Numbers and dates:** fields show numbers and percentages in the format that the form defines, such as `1,234.50` or
  `1.234,50` for the value `1234.5`. In such a field, `"1,234.50"` becomes `"1234.50"`, because viewers calculate with
  the value, and would read it as 1.234. For dates, pass the text that people should see.
- **XFA:** some files contain their form twice, the second time in the old format XFA. Kradat removes the XFA form as
  soon as you change something, because it would still have the old values.
- **Merged documents:** when you [merge documents](documents.md#merge-and-split), a field whose name is already taken
  gets another name, or is combined with the existing field if you ask for that. Viewers still calculate each total from
  the fields of its own form. There are two exceptions, both with a warning, where the total keeps its value: a script
  that does more than add up fields, and a field on a page that you did not copy.

## In the API

[Form](api.md#form) · [Fields](api.md#fields) · [Adding fields](api.md#adding-fields)
