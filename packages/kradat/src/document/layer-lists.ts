/** Copies how viewers list layers, and which of them exclude each other (ISO 32000-1, 8.11.4.3). */

import { sameValue } from "../syntax/store";
import {
  deref,
  type PdfArray,
  PdfDict,
  PdfRef,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";

/** The layers that came along, and what they are in the target */
type Copies = ReadonlyMap<PdfRef, PdfRef>;

/** Lists can be in each other. In damaged files, that can be any number, or a list in itself */
const MAX_DEPTH = 24;

/**
 * The copies of lists below a heading or a layer, for those that come later, such as with the next page. This is for
 * each target on its own, because pages can go into several ones in turn
 */
const homesIn = new WeakMap<PdfDict, WeakMap<PdfArray, Home>>();

interface Home {
  list: PdfValue[];
  /** The layer that they are below. Another copy of it has its own list */
  owner: PdfRef | undefined;
}

/** Whether two pages have the same owner of a list. One without the owner can need only what is in the list. */
const isSame = (owner: PdfRef | undefined, other: PdfRef | undefined): boolean =>
  owner === other || owner === undefined || other === undefined;

const isLayer = (item: PdfValue): item is PdfRef =>
  item instanceof PdfRef && item.value instanceof PdfDict;

/** Let copied layers be in the same lists as in the document that they come from. */
export function copyLists(from: PdfDict, to: PdfDict, copies: Copies): void {
  const order = from.array("Order");
  const groups = from.array("RBGroups");

  // Without a list, viewers do not show the names of layers, or show all of them
  if (order) {
    copyOrder(order, to, copies);
  }

  if (groups) {
    copyGroups(groups, to, copies);
  }

  for (const event of from.array("AS") ?? []) {
    copyEvent(toDict(event), to, copies);
  }
}

/** Put copied layers into the list that viewers show, below the same headings as before. */
function copyOrder(order: PdfArray, config: PdfDict, copies: Copies): void {
  const list = [...(config.array("Order") ?? [])];
  const listed = new Set(layersIn(list));
  const homes = homesIn.get(config) ?? new WeakMap<PdfArray, Home>();

  homesIn.set(config, homes);

  const copy = (from: PdfArray, to: PdfValue[], depth: number): void => {
    let owner: PdfRef | undefined;

    for (const item of from) {
      const inner = deref(item);

      if (isLayer(item)) {
        owner = copies.get(item);

        if (owner && !listed.has(owner)) {
          listed.add(owner);
          to.push(owner);
        }
      } else if (Array.isArray(inner) && depth < MAX_DEPTH) {
        const known = homes.get(inner);
        const heading = deref(inner[0] ?? null);
        const hasOwner = owner !== undefined && to.includes(owner);

        if (known && isSame(known.owner, owner) && to.includes(known.list)) {
          known.owner ??= owner;
          copy(inner, known.list, depth + 1);
        } else if (heading instanceof PdfString || hasOwner) {
          const home = heading instanceof PdfString ? [PdfString.ofText(heading.text)] : [];
          const { length } = home;

          copy(inner, home, depth + 1);

          if (home.length > length) {
            to.splice(hasOwner ? to.indexOf(owner!) + 1 : to.length, 0, home);
            homes.set(inner, { list: home, owner });
          }
        } else {
          // The layer that they belong to stays behind, so they take its place
          copy(inner, to, depth + 1);
        }

        owner = undefined;
      }
    }
  };

  copy(order, list, 0);
  config.set("Order", list);
}

/** Say of copied layers which of them exclude each other, as radio buttons do. */
function copyGroups(groups: PdfArray, config: PdfDict, copies: Copies): void {
  const all = (config.array("RBGroups") ?? []).map(group => layersIn(group));

  for (const group of groups) {
    const layers = layersIn(group).flatMap(layer => copies.get(layer) ?? []);
    const at = all.findIndex(known => layers.some(layer => known.includes(layer)));

    if (at >= 0) {
      all[at] = [...new Set([...all[at], ...layers])];
    } else if (layers.length > 1) {
      all.push(layers);
    }
  }

  config.set("RBGroups", all.length > 0 ? all : undefined);
}

/** Say when copied layers decide themselves whether they are shown, such as in print (8.11.4.4). */
function copyEvent(event: PdfDict | undefined, config: PdfDict, copies: Copies): void {
  const layers = layersIn(event?.array("OCGs") ?? []).flatMap(layer => copies.get(layer) ?? []);

  if (!event || layers.length === 0) {
    return;
  }

  const events = config.array("AS") ?? [];
  const same = events
    .map(toDict)
    .find(
      other =>
        other?.name("Event") === event.name("Event") &&
        sameValue(other?.get("Category") ?? null, event.get("Category") ?? null),
    );

  if (same) {
    same.set("OCGs", [...new Set([...layersIn(same.array("OCGs") ?? []), ...layers])]);
  } else {
    const copy = new PdfDict({
      Event: event.get("Event"),
      Category: event.array("Category")?.map(deref),
      OCGs: layers,
    });

    config.set("AS", [...events, copy]);
  }
}

/** All layers of a list, and of the lists in it. */
function layersIn(value: PdfValue, depth = 0): PdfRef[] {
  const list = deref(value);

  return Array.isArray(list) && depth <= MAX_DEPTH
    ? list.flatMap(item => (isLayer(item) ? [item] : layersIn(item, depth + 1)))
    : [];
}
