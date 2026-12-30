/** What happens with a click, or with something else that people do (ISO 32000-1, 12.6). */

import { deref, PdfDict } from "../syntax/values";

/** All actions of an annotation, a page or a bookmark: those for a click, for events, and what comes after them. */
export function actionsIn(dict: PdfDict): Set<PdfDict> {
  // They can lead to each other in circles
  const found = new Set<PdfDict>();
  const left = [
    dict.get("A"),
    ...(dict.dict("AA")?.entries() ?? []).map(([, action]) => deref(action)),
  ];

  while (left.length > 0) {
    const action = left.pop();

    if (Array.isArray(action)) {
      left.push(...action.map(item => deref(item)));
    } else if (action instanceof PdfDict && !found.has(action)) {
      found.add(action);
      left.push(action.get("Next"));
    }
  }

  return found;
}

/** Where a dictionary says which place in the document it leads to: itself, or the actions in it. */
export function placesIn(dict: PdfDict): Array<[holder: PdfDict, key: "Dest" | "D"]> {
  return [
    ...(dict.has("Dest") ? [[dict, "Dest"] as [PdfDict, "Dest"]] : []),
    ...[...actionsIn(dict)].flatMap((action): Array<[PdfDict, "D"]> =>
      action.name("S") === "GoTo" && action.has("D") ? [[action, "D"]] : [],
    ),
  ];
}
