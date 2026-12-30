/** Finds out which fields of two documents can become one, because they have the same name. */

import { type AnyField, toField } from "../forms/fields";
import type { FieldsByName, Form } from "../forms/form";
import { chainOf, type FieldNode, nameOf } from "../forms/form-objects";
import { isEmpty, isOnlyName, lostOf, whyNotOne } from "../forms/merge-fields";
import { PdfError } from "../syntax/errors";
import { deref, type PdfDict } from "../syntax/values";
import { findCalculation } from "./copy-calculations";

interface Copied {
  source: Form;
  target: Form;
  /** The fields that are copied */
  nodes: readonly FieldNode[];
  /** All fields of the source */
  all: readonly FieldNode[];
  /** The same, by their names and by those of the fields above them */
  byName: FieldsByName;
}

export class SameFields {
  /** The fields of the target that those of the source become one with */
  readonly merged = new Map<FieldNode, AnyField>();
  /** Those that need another name, because something in the target has theirs */
  private readonly apart = new Set<FieldNode>();
  private readonly groups = new Map<PdfDict, PdfDict | undefined>();

  constructor(private readonly copied: Copied) {
    const { source, target, nodes } = copied;
    // In damaged files, a field with a value can have others below it, which would lose their place
    const above = new Set(nodes.flatMap(({ chain }) => chain.slice(1)));

    for (const node of nodes) {
      const known = target.index.byName.get(node.name);

      if (!known) {
        if (this.isTaken(node.chain)) {
          this.apart.add(node);
        }

        continue;
      }

      const field = toField(target, known);
      const reason = above.has(node.chain[0])
        ? "one of them has other fields below it"
        : whyNotOne(field, toField(source, node));

      if (reason === undefined) {
        this.merged.set(node, field);
      } else {
        this.part(node, reason);
      }
    }

    this.checkCalculations();

    for (const [node, field] of this.merged) {
      const lost = lostOf(field, toField(source, node));

      if (lost.length > 0) {
        this.warn(
          `The field "${node.name}" was merged with another field of the same name, but does not have these settings of the other field: ${lost.join(", ")}`,
        );
      }
    }
  }

  /**
   * The field of the target that others can be below, if it is only a name for them like the one of
   * the source. A field that needs another name is not below it: a total can be that of the whole group.
   */
  groupFor(node: FieldNode, chain: readonly PdfDict[]): PdfDict | undefined {
    return this.apart.has(node) ? undefined : this.groupNamed(chain);
  }

  private groupNamed(chain: readonly PdfDict[]): PdfDict | undefined {
    const [from] = chain;

    if (!this.groups.has(from)) {
      const known = chain.every(isOnlyName) ? this.parentNamed(nameOf(chain)) : undefined;

      this.groups.set(from, known && chainOf(known).every(isOnlyName) ? known : undefined);
    }

    return this.groups.get(from);
  }

  /** Whether the target has something else with the name of a field, or of one above it. */
  private isTaken(chain: readonly PdfDict[]): boolean {
    const top = chain.findLastIndex((_, i) => !this.groupNamed(chain.slice(i)));
    const name = nameOf(chain.slice(top));

    return this.copied.target.index.byName.has(name) || this.parentNamed(name) !== undefined;
  }

  /** It takes long to look for a name in a large form, and most are not there. */
  private parentNamed(name: string): PdfDict | undefined {
    const { index, objects } = this.copied.target;

    return index.parents.has(name) ? objects.parentNamed(name) : undefined;
  }

  private part(node: FieldNode, reason: string): void {
    this.merged.delete(node);
    this.apart.add(node);
    this.warn(`The fields with the name "${node.name}" cannot be merged, because ${reason}`);
  }

  private warn(message: string): void {
    this.copied.target.objects.context.warn(new PdfError("invalid-use", message), [message]);
  }

  /**
   * A total is only the same if it is that of the same fields. Otherwise, the pages of one document
   * would show the total of the other.
   */
  private checkCalculations(): void {
    const { merged, apart } = this;
    const { target, nodes, all, byName } = this.copied;
    const reason = "they are calculated from fields that were not merged";
    const copied = new Set(nodes);
    const calculated = new Set(target.objects.dict?.array("CO")?.map(item => deref(item)));
    const neededBy = new Map<FieldNode, FieldNode[]>();
    // Nobody knows what these need
    const others: FieldNode[] = [];
    const isLost = (node: FieldNode): boolean => !copied.has(node) && !this.hasSame(node);
    let isAnyLost: boolean | undefined;

    for (const [node, field] of [...merged]) {
      const { holder, calculation } = findCalculation(node);

      if (!holder) {
        continue;
      }

      const needed = calculation?.fields.flatMap(name => byName.get(name) ?? []);

      if (!needed) {
        others.push(node);
      }

      for (const need of needed ?? []) {
        const known = neededBy.get(need);

        if (known) {
          known.push(node);
        } else {
          neededBy.set(need, [node]);
        }
      }

      if (
        calculated.has(field.dict) &&
        (needed?.some(isLost) ?? (isAnyLost ??= all.some(isLost)))
      ) {
        this.part(node, reason);
      }
    }

    // This gets longer on the way, because totals can be made of others
    for (const node of apart) {
      for (const total of [...(neededBy.get(node) ?? []), ...others.splice(0)]) {
        if (merged.has(total)) {
          this.part(total, reason);
        }
      }
    }
  }

  /** Whether the target has the value of a field that was not copied, so that totals stay as they are. */
  private hasSame(node: FieldNode): boolean {
    const { source, target } = this.copied;
    const known = target.index.byName.get(node.name);
    const other = toField(source, node);

    if (!known) {
      return isEmpty(other.value);
    }

    const field = toField(target, known);

    return !whyNotOne(field, other) && (isEmpty(other.value) || !isEmpty(field.value));
  }
}
