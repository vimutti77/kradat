/** Makes the files that the examples of the guides open: a bill, a price list, a form and a logo. */

import { makePng } from "@kradat/test-utils";
import {
  addCheckbox,
  addDropdown,
  addPage,
  addRadioGroup,
  addTextField,
  createPdf,
  drawImage,
  drawTable,
  drawText,
  savePdf,
  updateInfo,
} from "kradat";
import { deflateSync } from "node:zlib";

const bold = "Helvetica-Bold";
const title = { font: bold, fontSize: 16 } as const;

export function makeFiles(): Record<string, Uint8Array> {
  const logo = makeLogo();

  return {
    "logo.png": logo,
    "bill.pdf": makeBill(logo),
    "prices.pdf": makePrices(),
    "form.pdf": makeForm(),
  };
}

/** A white drop on a round ground, as in the pictures of the guides. */
function makeLogo(): Uint8Array {
  const size = 240;
  /** Each pixel is looked at in so many places, down and to the right, so that the edges are smooth */
  const places = 4;
  const rows: number[] = [];

  for (let y = 0; y < size; y++) {
    // The number of the predictor: none
    rows.push(0);

    for (let x = 0; x < size; x++) {
      let ground = 0;
      let drop = 0;

      for (let i = 0; i < places ** 2; i++) {
        // From -1 to 1
        const h = ((x + ((i % places) + 0.5) / places) / size) * 2 - 1;
        const v = ((y + (Math.floor(i / places) + 0.5) / places) / size) * 2 - 1;

        ground += Number(Math.hypot(h, v) < 1);
        drop += Number(isInDrop(h, v));
      }

      const white = ground && drop / ground;
      const mix = (color: number) => Math.round(color + (255 - color) * white);

      rows.push(mix(13), mix(122), mix(116), Math.round((ground / places ** 2) * 255));
    }
  }

  const data = deflateSync(Uint8Array.from(rows));

  return makePng({ width: size, height: size, bits: 8, type: 6, data });
}

/** A circle, and the lines from a point above that touch it. */
function isInDrop(x: number, y: number): boolean {
  const [top, middle, radius] = [-0.62, 0.26, 0.5];
  const height = middle - top;
  /** Where the lines touch the circle */
  const end = middle - radius ** 2 / height;
  const slope = radius / Math.sqrt(height ** 2 - radius ** 2);

  return (
    Math.hypot(x, y - middle) < radius || (y > top && y < end && Math.abs(x) < (y - top) * slope)
  );
}

function makeBill(logo: Uint8Array): Uint8Array {
  const pdf = createPdf();

  updateInfo(pdf, { title: "Water bill" });

  const page = addPage(pdf, { size: "a4" });

  drawImage(page, { image: logo, x: 40, y: 40 }, { height: 50 });
  drawText(
    page,
    { text: "Water bill", x: 555, y: 40 },
    { font: bold, fontSize: 22, align: "right" },
  );
  drawText(page, { text: "INV-001", x: 555, y: 70 }, { align: "right" });
  drawText(page, {
    text: "Mali Jaidee\n12 River Road\nBangkok\nCustomer number: 123-45-6789",
    x: 40,
    y: 115,
  });
  drawTable(
    page,
    {
      rows: [
        ["Water, 18 cubic metres", "54.00"],
        ["Service", "8.00"],
        [
          { text: "Total", font: bold },
          { text: "62.00", font: bold },
        ],
      ],
      x: 40,
      y: 200,
    },
    { width: 515, lines: "rows", columns: [{}, { align: "right" }] },
  );

  const readings = addPage(pdf, { size: "a4" });

  drawText(readings, { text: "Meter readings of INV-001", x: 40, y: 40 }, title);
  drawText(readings, { text: "December 1: 1204\nDecember 31: 1222", x: 40, y: 75 });

  const terms = addPage(pdf, { size: "a4" });

  drawText(terms, { text: "Terms", x: 40, y: 40 }, title);
  drawText(terms, { text: "Please pay within 30 days.", x: 40, y: 75 });

  return savePdf(pdf);
}

function makePrices(): Uint8Array {
  const pdf = createPdf();

  updateInfo(pdf, { title: "Prices" });

  const page = addPage(pdf, { size: "a4" });

  drawText(page, { text: "Prices", x: 40, y: 40 }, title);
  drawTable(
    page,
    {
      rows: [
        ["Water, for each cubic metre", "3.00"],
        ["Service, for each month", "8.00"],
      ],
      x: 40,
      y: 75,
    },
    { width: 300, columns: [{}, { align: "right" }] },
  );

  return savePdf(pdf);
}

function makeForm(): Uint8Array {
  const pdf = createPdf();

  updateInfo(pdf, { title: "Order" });

  const page = addPage(pdf, { size: "a4" });
  const field = { page, x: 140, width: 220, height: 22 };
  const box = { page, x: 140, width: 14, height: 14 };
  const stroke = "#888";
  const texts: Array<[text: string, x: number, y: number]> = [
    ["Name", 40, 90],
    ["Kind of customer", 40, 125],
    ["Delivery", 40, 160],
    ["By post", 162, 160],
    ["I pick it up", 162, 182],
    ["Terms", 40, 210],
    ["I have read them", 162, 210],
  ];

  drawText(page, { text: "Order", x: 40, y: 40 }, title);

  for (const [text, x, y] of texts) {
    drawText(page, { text, x, y });
  }

  addTextField(pdf, { ...field, name: "customer.name", y: 85 }, { stroke, label: "Name" });
  addDropdown(
    pdf,
    { ...field, name: "customer.type", y: 120, options: ["Person", "Company"] },
    { stroke, label: "Kind of customer" },
  );
  addRadioGroup(
    pdf,
    {
      name: "delivery",
      options: [
        { ...box, y: 158, value: "post" },
        { ...box, y: 180, value: "pickup" },
      ],
    },
    { stroke },
  );
  addCheckbox(pdf, { ...box, name: "agree", y: 208 }, { stroke });

  return savePdf(pdf);
}
