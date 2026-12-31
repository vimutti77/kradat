/** Memory for one picture. All of it is free again for the next one. */

/** The data is damaged, or no WebP at all */
export const DAMAGED: i32 = -1;
/** There is not enough memory */
export const TOO_LARGE: i32 = -2;

/** Addresses have 32 bits */
const MAX_MEMORY: u64 = 0xffff0000;

let end: usize = 0;

export function freeAll(): void {
  end = (__heap_base + 15) & ~15;
}

/** Make sure that there is memory up to an address. Gives whether there is. */
function reach(address: u64): bool {
  if (address > MAX_MEMORY) {
    return false;
  }

  const missing = <i32>((address + 0xffff) >> 16) - memory.size();

  return missing <= 0 || memory.grow(missing) >= 0;
}

/** Gives the address of new memory, or 0 if there is not enough. What is in it can be anything. */
export function allocate(size: u64): usize {
  const start = end;
  const next = (<u64>start + size + 15) & ~15;

  if (!reach(next)) {
    return 0;
  }

  end = <usize>next;

  return start;
}

/** The same, with zeros in it */
export function allocateZeros(size: u64): usize {
  const start = allocate(size);

  if (start !== 0) {
    memory.fill(start, 0, <usize>size);
  }

  return start;
}

/** Give back what comes after an address, which has to be one that `allocate()` gave. */
export function freeFrom(start: usize): void {
  end = start;
}

/** Make the last memory that `allocate()` gave longer or shorter. Gives whether there is enough. */
export function resize(start: usize, size: u64): bool {
  end = start;

  return allocate(size) !== 0;
}
