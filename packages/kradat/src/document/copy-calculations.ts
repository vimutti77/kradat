/** Lets viewers go on calculating fields, such as a total, after they were copied to another document. */

import { textOf } from "../forms/field";
import type { FieldNode, FormObjects } from "../forms/form-objects";
import { readCalculation, writeCalculation } from "../forms/scripts";
import { deref, PdfDict, PdfString } from "../syntax/values";

interface CopiedForm {
  source: FormObjects;
  /** All fields of the source, also those that stay there */
  nodes: readonly FieldNode[];
  /** The same, from `indexOf()` */
  byName: FieldsByName;
  /** The fields that were copied, with their full names in the target */
  names: ReadonlyMap<FieldNode, string>;
  /** The copy of a field, or of a place where it is */
  copyOf: (dict: PdfDict) => PdfDict | undefined;
  /** What viewers calculate in the target already */
  known: ReadonlySet<unknown>;
}

/** Fields by their names, and by those of the fields above them, which stand for all below them */
export type FieldsByName = ReadonlyMap<string, readonly FieldNode[]>;

/** What viewers calculate */
interface Calculated {
  /** In this order */
  fields: PdfDict[];
  /** The names of those that they do not calculate anymore */
  leftOut: string[];
}

/**
 * The copies of the fields that viewers calculate (`/CO`, 12.7.2).
 *
 * Scripts have the names of other fields, which can be those of another document now, or of none.
 * The usual ones only list them, so that they get the new names. What others do is not known: they
 * stay only if everything that they can ask for is as it was. A field without its script keeps the
 * value that it has.
 */
export function copyCalculations({
  source,
  nodes,
  byName,
  names,
  copyOf,
  known,
}: CopiedForm): Calculated {
  const order = source.dict?.array("CO") ?? [];
  const result: Calculated = { fields: [], leftOut: [] };

  if (order.length === 0) {
    return result;
  }

  const isAsBefore =
    nodes.every(node => names.get(node) === node.name) && !hasScripts(source.catalog);
  const byDict = new Map(
    [...names.keys()].flatMap(node => [node.chain[0], ...node.widgets].map(dict => [dict, node])),
  );

  for (const item of order) {
    const listed = deref(item);
    const node = listed instanceof PdfDict ? byDict.get(listed) : undefined;
    const field = node && copyOf(node.chain[0]);

    if (!node || !field || known.has(field)) {
      continue;
    }

    const { holder, calculation } = findCalculation(node);
    const sources = calculation && namesInCopy(calculation.fields, byName, names);

    if (holder && !sources && !isAsBefore) {
      result.leftOut.push(names.get(node) ?? node.name);
      continue;
    }

    if (holder && sources && sources.join("\n") !== calculation?.fields.join("\n")) {
      setScript(copyOf(holder), writeCalculation({ ...calculation, fields: sources }));
    }

    result.fields.push(field);
  }

  return result;
}

export function indexOf(nodes: readonly FieldNode[]): FieldsByName {
  const index = new Map<string, FieldNode[]>();

  for (const node of nodes) {
    for (let { name } = node; name; name = name.slice(0, Math.max(name.lastIndexOf("."), 0))) {
      const known = index.get(name);

      if (known) {
        known.push(node);
      } else {
        index.set(name, [node]);
      }
    }
  }

  return index;
}

/** The names that these fields have now. Undefined if one of them was not copied. */
function namesInCopy(
  wanted: readonly string[],
  byName: FieldsByName,
  names: ReadonlyMap<FieldNode, string>,
): string[] | undefined {
  // Viewers skip a name that no field has. It is left out, because one of the target could have it
  const found = wanted.map(name => namesFor(name, byName, names));

  return found.some(({ isComplete }) => !isComplete)
    ? undefined
    : [...new Set(found.flatMap(({ copies }) => copies))];
}

/** The names of what a name stood for, and whether all of that was copied. */
export function namesFor(
  name: string,
  byName: FieldsByName,
  names: ReadonlyMap<FieldNode, string>,
): { copies: string[]; isComplete: boolean } {
  const nodes = byName.get(name) ?? [];
  const copies = new Set<string>();
  const groups = new Set<string>();

  for (const node of nodes) {
    const copy = names.get(node);
    const below = node.name.slice(name.length);

    if (copy !== undefined) {
      copies.add(copy);
      // Only the name at the top has changed. In damaged files, that one can have dots
      groups.add(copy.endsWith(below) ? copy.slice(0, copy.length - below.length) : copy);
    }
  }

  return {
    // Some of them can be in a group of the target now, and the others not
    copies: [...(groups.size > 1 ? copies : groups)],
    isComplete: nodes.every(node => names.has(node)),
  };
}

/** Which object has the script for the value of a field, and what that adds up. */
export function findCalculation({ chain, widgets }: FieldNode) {
  const holder = [...chain, ...widgets].find(dict => dict.dict("AA")?.has("C"));

  return { holder, calculation: calculationIn(holder) };
}

/** What the script for the value of a field adds up. Undefined if it does something else. */
function calculationIn(holder: PdfDict | undefined) {
  const action = holder?.dict("AA")?.dict("C");

  return action?.name("S") === "JavaScript" && !action.has("Next")
    ? readCalculation(textOf(action.get("JS")) ?? "")
    : undefined;
}

/** Whether there are scripts that stay with their document. Those of fields can call them */
function hasScripts(catalog: PdfDict | undefined): boolean {
  return (
    catalog?.dict("Names")?.has("JavaScript") === true ||
    catalog?.dict("OpenAction")?.name("S") === "JavaScript"
  );
}

/** Change what one field does, and no others that share the object with it. */
function setScript(field: PdfDict | undefined, script: string): void {
  const actions = field?.dict("AA");
  const action = actions?.dict("C");

  if (field && actions && action) {
    field.set("AA", actions.clone().set("C", action.clone().set("JS", PdfString.ofText(script))));
  }
}
