/** Names for form fields that come from other documents, where some can have the same. */

import type { FormObjects } from "../forms/form-objects";
import { deref, PdfDict } from "../syntax/values";

/**
 * It reads the names of a form once, and then knows those that it has given itself. To read all of
 * them again for each document takes most of the time when hundreds of forms are merged.
 *
 * So it is only for as long as nothing else can change the form, such as within one call. Apps can
 * change the names of fields between two calls, also in the dictionaries.
 */
export class FreeNames {
  private taken: Set<string | undefined> | undefined;
  /** The number to try next for a name. All below it are taken */
  private readonly next = new Map<string, number>();

  constructor(private readonly form: FormObjects) {}

  /** The name if no field has it, or else the name with a number. After that, it is taken. */
  take(name: string): string {
    const taken = (this.taken ??= this.read());
    let free = name;

    for (let i = this.next.get(name) ?? 2; taken.has(free); i++) {
      free = `${name} (${i})`;
      this.next.set(name, i + 1);
    }

    taken.add(free);

    return free;
  }

  /** Only of the fields at the top, because the others get other names together with those. */
  private read(): Set<string | undefined> {
    return new Set(
      (this.form.dict?.array("Fields") ?? []).map(item => {
        const field = deref(item);

        return field instanceof PdfDict ? field.text("T") : undefined;
      }),
    );
  }
}
