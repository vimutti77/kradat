/** Finds the cells of tables that take several rows, for tables that are divided (ISO 32000-1, 14.8.5.7). */

import { attributeSetsOf, kidsOf, type TagTree } from "../graphics/tags";
import { firstIndex } from "../syntax/name-tree";
import { deref, PdfDict, PdfName, type PdfValue, toDict } from "../syntax/values";

/** Rows are in these */
export const ROW_GROUPS = new Set<string | undefined>(["Table", "THead", "TBody", "TFoot"]);
/** More than any table has. In damaged files, thousands of cells can go on to the last row */
const MAX_COLUMNS = 1000;

/** A cell that takes the rows from `first` to `last` */
interface TallCell {
  cell: PdfDict;
  first: number;
  last: number;
}

/** What a table needs to be divided. */
export interface TableRows {
  /** The number of each row */
  readonly numbers: ReadonlyMap<PdfDict, number>;
  /** The column that each cell begins in */
  readonly columns: ReadonlyMap<PdfDict, number>;
  readonly tall: readonly TallCell[];
}

export function readTable(table: PdfDict, tree: TagTree): TableRows {
  const rows = rowsOf(table, tree, kidsOf);
  const columns = new Map<PdfDict, number>();
  const tall: TallCell[] = [];
  let above: Array<{ last: number; from: number; to: number }> = [];

  for (const [number, row] of rows.entries()) {
    let column = 0;

    above = above.filter(({ last }) => last >= number);

    const here = [...above].sort((a, b) => a.from - b.from);

    for (const cell of kidsOf(row).map(toDict)) {
      if (!cell) {
        continue;
      }

      for (const { from, to } of here) {
        if (from <= column && column < to) {
          column = to;
        }
      }

      columns.set(cell, column);

      const width = spanOf(cell, "ColSpan", tree);
      const last = Math.min(number + spanOf(cell, "RowSpan", tree), rows.length) - 1;

      if (last > number && above.length < MAX_COLUMNS) {
        tall.push({ cell, first: number, last });
        above.push({ last, from: column, to: column + width });
      }

      column += width;
    }
  }

  return { numbers: new Map(rows.map((row, i) => [row, i])), columns, tall };
}

/**
 * Find out what the cells that take several rows become if only some of these rows are left. The rows would not have the
 * same number of cells without them.
 *
 * @param rows Those that are left
 */
export function divideRows(
  rows: readonly PdfDict[],
  { numbers, tall }: TableRows,
): {
  /** How many rows a cell takes now, if that is not as before */
  heights: Map<PdfDict, number>;
  /** The cells that rows need from one above that is not left */
  added: Map<PdfDict, PdfDict[]>;
} {
  const heights = new Map<PdfDict, number>();
  const added = new Map<PdfDict, PdfDict[]>();
  const indexOf = (number: number) =>
    firstIndex(rows.length, i => (numbers.get(rows[i]) ?? 0) >= number);

  for (const { cell, first, last } of tall) {
    const from = indexOf(first);
    const height = indexOf(last + 1) - from;

    if (height > 0 && height <= last - first) {
      heights.set(cell, height);
    }

    if (height > 0 && numbers.get(rows[from]) !== first) {
      const cells = added.get(rows[from]) ?? [];

      cells.push(cell);
      added.set(rows[from], cells);
    }
  }

  return { heights, added };
}

/** The cells of a row, from left to right. */
export const inOrder = (cells: readonly PdfDict[], { columns }: TableRows): PdfDict[] =>
  [...cells].sort((a, b) => (columns.get(a) ?? 0) - (columns.get(b) ?? 0));

/**
 * Keep the columns of tables right when some of their rows go, together with their page.
 *
 * @param elements All elements, before some of them go
 * @returns What to call after that
 */
export function keepColumns(tree: TagTree, elements: Iterable<PdfDict>): () => void {
  const tables = [...elements]
    .filter(element => tree.typeOf(element) === "Table")
    .map(table => [table, readTable(table, tree)] as const)
    .filter(([, { tall }]) => tall.length > 0);

  return () => {
    for (const [table, before] of tables) {
      const { heights, added } = divideRows(rowsOf(table, tree, kidsOf), before);

      for (const [row, cells] of added) {
        const own = kidsOf(row).flatMap(kid => toDict(kid) ?? []);
        // What they say was on the page that is gone
        const copies = new Map(cells.map(cell => [cell, emptyCell(cell, tree, row)]));

        for (const [cell, copy] of copies) {
          setHeight(copy, heights.get(cell), tree);
        }

        row.set(
          "K",
          inOrder([...own, ...cells], before).map(cell => {
            const copy = copies.get(cell);

            return copy ? tree.objects.add(copy) : (tree.objects.refOf(cell) ?? cell);
          }),
        );
      }

      for (const [cell, height] of heights) {
        setHeight(cell, height, tree);
      }
    }
  };
}

/** A cell with nothing in it, which takes as much space as another one. */
function emptyCell(cell: PdfDict, { objects }: TagTree, row: PdfDict): PdfDict {
  const copy = new PdfDict({ Type: PdfName.of("StructElem"), P: objects.refOf(row) ?? row });

  for (const key of ["S", "NS", "C", "A", "Lang"]) {
    copy.set(key, cell.raw(key));
  }

  return copy;
}

/** Let a cell take fewer rows. Other cells can have the same attributes. */
function setHeight(cell: PdfDict, height: number | undefined, tree: TagTree): void {
  if (height === undefined) {
    return;
  }

  const { own, ofClasses } = attributeSetsOf(cell, tree.dict);
  const sets = own.map(set => set.clone());
  let set = sets.find(item => item.has("RowSpan")) ?? sets.find(item => item.name("O") === "Table");

  if (!set) {
    set = new PdfDict({ O: PdfName.of("Table") });
    sets.push(set);
  }

  // A class of the cell can still say how many there were
  set.set(
    "RowSpan",
    height > 1 || ofClasses.some(item => item.has("RowSpan")) ? height : undefined,
  );
  cell.set("A", sets.length > 1 ? sets : sets[0]);
}

/** The rows of a table, with what `partsOf` gives of each element. */
export function rowsOf(
  table: PdfDict,
  tree: TagTree,
  partsOf: (element: PdfDict) => readonly PdfValue[],
): PdfDict[] {
  const partsWith = (element: PdfDict, isWanted: (type: string | undefined) => boolean) =>
    partsOf(element).flatMap(part => {
      const dict = toDict(part);

      return dict?.has("S") && isWanted(tree.typeOf(dict)) ? [dict] : [];
    });

  return partsWith(table, type => type === "TR" || ROW_GROUPS.has(type)).flatMap(part =>
    tree.typeOf(part) === "TR" ? [part] : partsWith(part, type => type === "TR"),
  );
}

function spanOf(cell: PdfDict, key: "ColSpan" | "RowSpan", tree: TagTree): number {
  const { own, ofClasses } = attributeSetsOf(cell, tree.dict);
  const span = deref([...own, ...ofClasses].find(set => set.has(key))?.get(key));

  return typeof span === "number" ? Math.floor(span) : 1;
}
