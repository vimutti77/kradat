/** Finds the cells of tables that take several rows, for tables that are divided (ISO 32000-1, 14.8.5.7). */

import { attributeSetsOf, kidsOf, type TagTree } from "../graphics/tags";
import { deref, type PdfDict, type PdfValue, toDict } from "../syntax/values";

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
