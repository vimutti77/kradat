/** What every library has to do. The tests check that the files are right. */

/** The files that the tasks start with. Each call gives new bytes, because Kradat knows files again */
export interface Files {
  /** Liberation Sans, which comes with PDF.js */
  font: () => Uint8Array;
  /** Has the letters of `THAI`, `HEBREW` and `ARABIC`, each as a box */
  letters: () => Uint8Array;
  /** 512 × 512, with transparency */
  picture: () => Uint8Array;
  /** 100 pages of text */
  report: () => Uint8Array;
  /** 20 pages of text */
  article: () => Uint8Array;
  /** 10 pages of text, for which one needs `PASSWORD` */
  secret: () => Uint8Array;
  /** 10 files of 10 pages */
  chapters: () => Uint8Array[];
  /** A page with 100 empty text fields: field0, field1... */
  form: () => Uint8Array;
}

type File = Uint8Array | Promise<Uint8Array>;
type Answer<T> = T | Promise<T>;

export interface Tasks {
  "Create a file with one line": () => File;
  /** From the bytes of the font on. Only the letters that are used get into the file */
  "Write 10 pages with a font": () => File;
  /** With line endings between words */
  "Write 10 pages of Thai": () => File;
  /** From right to left */
  "Write 10 pages of Hebrew": () => File;
  /** From right to left, with the forms of the letters that the font has rules for */
  "Write 10 pages of Arabic": () => File;
  /** Each cell has a frame and a number in Helvetica */
  "Draw a table of 1000 cells": () => File;
  "Draw a PNG of 512 × 512": () => File;
  /** Gives the width of the last page */
  "Open 100 pages": () => Answer<number>;
  /** Gives the width of the last page */
  "Open 10 pages with a password": () => Answer<number>;
  /** Without a change, some libraries give back the file that they got */
  "Change the title of 100 pages": () => File;
  "Merge 10 files of 10 pages": () => File;
  /** All have the same names, so the fields need others */
  "Merge 50 forms of 100 fields": () => File;
  "Fill in and flatten 100 fields": () => File;
  "Read the text of 20 pages": () => Answer<string>;
  /** Gives how often `WORD` is there */
  "Find a word on 20 pages": () => Answer<number>;
}

export interface Library {
  name: string;
  /** Leaves out what the library cannot do */
  tasks: (files: Files) => Partial<Tasks>;
}

export const LINE = "Water for the office";
export const TITLE = "Report";
export const PASSWORD = "secret";
export const WORD = "mountain";

/** About a page of text each */
export const THAI =
  "น้ำดื่มสำหรับสำนักงาน พร้อมส่งถึงชั้นสอง ที่อยู่เดิม กรุณาชำระภายในสิ้นเดือนนี้ ".repeat(30);
export const HEBREW = "מים למשרד עם משלוח לקומה השנייה (חשבונית INV-001). ".repeat(40);
export const ARABIC = "مياه للمكتب مع التوصيل إلى الطابق الثاني (فاتورة INV-001). ".repeat(40);

/** Where the text of a page goes, in points */
export const TEXT = { x: 40, y: 40, width: 515, size: 10, lineHeight: 12 };

export const PAGES = Array.from({ length: 100 }, (_, i) => textOf(i));

export const CELLS = Array.from({ length: 1000 }, (_, i) => ({
  text: String(i),
  x: 40 + (i % 20) * 25,
  y: 40 + Math.floor(i / 20) * 15,
  width: 25,
  height: 15,
}));

export const PICTURE = { x: 40, y: 40, width: 200, height: 200 };

export const FIELDS = Array.from({ length: 100 }, (_, i) => ({
  name: `field${i}`,
  value: `Value ${i}`,
  x: 40 + (i % 4) * 130,
  y: 40 + Math.floor(i / 4) * 28,
  width: 120,
  height: 20,
}));

/** About half a page of words, which are others on each page but the same in each run. */
function textOf(page: number): string {
  const words =
    `water office second floor delivery invoice month payment address customer the of and to in for
    with on by from please before after order number total amount received signed copy original each
    every new old large small open closed morning evening paper letter report meeting question answer
    table window garden river mountain city country people family school teacher student music`.split(
      /\s+/,
    );
  let state = page + 1;
  let text = `Page ${page + 1}.`;

  while (text.length < 3000) {
    // The numbers of Park and Miller, which are random enough for this
    state = (state * 48271) % 0x7fffffff;
    text += ` ${words[state % words.length]}`;
  }

  return text;
}
