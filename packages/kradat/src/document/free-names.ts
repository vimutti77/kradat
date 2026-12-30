/** Names for fields and files that come from other documents, where some can have the same. */

import { formOf } from "../forms/form";
import { deref, PdfDict } from "../syntax/values";
import { filesOf, withNumber } from "./attachments";
import type { PdfDocument } from "./document";

/**
 * It reads the names of a document once, and then knows those that it has given itself. To read all of
 * them again for each document takes most of the time when hundreds of files are merged.
 *
 * So it is only for as long as nothing else can change the names, such as within one call. Apps can
 * change them between two calls, also in the dictionaries.
 */
export class FreeNames {
  private taken: Set<string | undefined> | undefined;
  /** The number to try next for a name. All below it are taken */
  private readonly next = new Map<string, number>();

  /**
   * @param read Gives the names that are taken at the beginning
   * @param numbered Gives a name with a number
   */
  constructor(
    private readonly read: () => Iterable<string | undefined>,
    private readonly numbered: (name: string, number: number) => string,
  ) {}

  /** The name if nothing has it, or else the name with a number. After that, it is taken. */
  take(name: string): string {
    const taken = (this.taken ??= new Set(this.read()));
    let free = name;

    for (let i = this.next.get(name) ?? 2; taken.has(free); i++) {
      free = this.numbered(name, i);
      this.next.set(name, i + 1);
    }

    taken.add(free);

    return free;
  }
}

/** What copies from other documents can be called */
export interface NamesForCopies {
  readonly fields: FreeNames;
  readonly files: FreeNames;
}

export const namesForCopies = (pdf: PdfDocument): NamesForCopies => ({
  fields: new FreeNames(
    () => fieldNames(pdf),
    (name, number) => `${name} (${number})`,
  ),
  files: new FreeNames(() => filesOf(pdf).allNames, withNumber),
});

/** Only of the fields at the top, because the others get other names together with those. */
const fieldNames = ({ context }: PdfDocument): Array<string | undefined> =>
  (formOf(context).objects.dict?.array("Fields") ?? []).map(item => {
    const field = deref(item);

    return field instanceof PdfDict ? field.text("T") : undefined;
  });
