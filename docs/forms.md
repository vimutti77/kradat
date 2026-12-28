# Forms

`pdf.form` has the fields of a document, on all of its pages.

## Fill in a form

```ts
const pdf = PdfDocument.load(formFile);

pdf.form.fill({
  "customer.name": "Mali",
  "customer.type": "Company",
  delivery: "post",
  agree: true,
});

const bytes = pdf.save();
```

A name or a value that the form does not know is an error, which says what there is. To see all fields
of a form that you do not know yet:

```ts
for (const field of PdfDocument.load(formFile).form) {
  console.log(field.name, field.type, field.label, field.value, field.places);
}
```

`form.values` has only the names and the values, as `fill()` takes them.

## Kinds of fields

| `type`      | Get it with                 | `value`                                                |
| ----------- | --------------------------- | ------------------------------------------------------ |
| `text`      | `form.textField(name)`      | A text, empty if nobody filled it in                   |
| `checkbox`  | `form.checkbox(name)`       | `true` or `false`                                      |
| `radio`     | `form.radioGroup(name)`     | One of the texts in `options`, or `undefined`          |
| `dropdown`  | `form.dropdown(name)`       | The `value` of one of `options`, or `undefined`        |
| `list`      | `form.listField(name)`      | A list with the `value` of each chosen option          |
| `button`    | `form.get(name)`            | None                                                   |
| `signature` | `form.signatureField(name)` | None, but `field.signature` says if someone has signed |

For fields with options you can also give what people see, such as "Japan" for "JP". `form.get()`
gives a field of any kind, or `undefined`. The other methods throw an error if there is no such field.

```ts
const { form } = PdfDocument.load(formFile);
const type = form.dropdown("customer.type");

console.log(type.options.map(({ label }) => label));
type.value = type.options[0].value;
type.readOnly = true;
```

## Fonts

A text is written with the font that the form has for the field. Many forms have only one for Latin
letters, so say which fonts to use for all others, before you fill it in:

```ts
const { form } = PdfDocument.load(formFile);

form.fonts = [font];
form.textField("customer.name").value = "Νίκος Παπαδόπουλος";
form.textField("customer.name").setStyle({ size: 10, color: "#003366", align: "right" });
```

If no font has a letter, you get an error with the code `missing-glyph`, and the field stays as it was.

## Add fields

```ts
const { form } = pdf;
// People can type every letter of the font, so the document needs all of it
const font = Font.load(fontFile, { subset: false });
const field = { page, x: 40, width: 200, height: 22, font };

form.addTextField("customer.name", {
  ...field,
  y: 40,
  stroke: "#888",
  label: "Name of the customer",
});
form.addTextField("customer.address", {
  ...field,
  y: 70,
  height: 60,
  fill: "#eef",
  multiline: true,
});
form.addTextField("taxId", { ...field, y: 140, maxLength: 13, comb: true, value: "0105536000001" });
form.addDropdown("country", {
  ...field,
  y: 170,
  options: [
    { value: "JP", label: "日本" },
    { value: "DE", label: "Deutschland" },
  ],
  value: "JP",
});
form.addCheckbox("agree", { page, x: 40, y: 200, width: 14, height: 14, stroke: "#888" });
form.addRadioGroup("delivery", {
  stroke: "#888",
  options: [
    { page, x: 40, y: 230, width: 14, height: 14, value: "post" },
    { page, x: 40, y: 250, width: 14, height: 14, value: "pickup" },
  ],
});
```

A dot in a name puts the field below another one: `customer.name` and `customer.address` belong
together. Without a `size`, the text gets the largest one that fits. `addListField()` adds a field that shows
its options as a list.

`form.addSignatureField()` adds a field to [sign](signatures.md) in later. `setLook()` shows a drawing there, such as a
picture of a signature by hand:

```ts
const field = pdf.form.addSignatureField("manager", {
  page,
  x: 40,
  y: 280,
  width: 160,
  height: 50,
});
const look = pdf.createStamp({ width: 160, height: 50 });

look.drawImage(logo, { x: 0, y: 0, height: 50 });
field.setLook(look);
```

## Make them a part of the page

```ts
const pdf = PdfDocument.load(formFile);

pdf.form.fill({ "customer.name": "Mali" });
pdf.form.flatten();
```

After that, nobody can change what is filled in. `field.flatten()` does it for one field, and
`pdf.flatten()` for the form and the comments together. `field.remove()` takes a field away.

## Good to know

- Scripts in a document are not run. If it adds up numbers with them, fill in the total as well.
- Some files have their form twice, the second time in an old format (XFA). That one is removed as soon
  as you change something, because it would still have the old values.
- When you [merge documents](documents.md), fields whose name is taken get another one.
