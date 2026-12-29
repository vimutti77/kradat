import { dlopen, FFIType, ptr } from "bun:ffi";

/**
 * Keeps this program, and all that it starts, on the fast cores of processors that have slow ones
 * as well. On the slow cores of an Intel Core i9-12900K, the cases took about twice as long.
 *
 * Only Windows needs it here: macOS does not let programs choose, and Linux has `taskset`.
 *
 * @returns How many of how many logical processors that are, or nothing if they are all the same
 */
export function useFastCores(): { fast: number; all: number } | undefined {
  if (process.platform !== "win32") {
    return undefined;
  }

  const library = dlopen("kernel32.dll", {
    GetSystemCpuSetInformation: {
      args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
    GetCurrentProcess: { args: [], returns: FFIType.ptr },
    SetProcessAffinityMask: { args: [FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
  });

  const windows = library.symbols;

  try {
    const length = new Uint32Array(1);

    // Without room for the answer, it says how much it needs
    windows.GetSystemCpuSetInformation(null, 0, ptr(length), null, 0);

    const info = new Uint8Array(length[0]);

    if (!windows.GetSystemCpuSetInformation(ptr(info), info.length, ptr(length), null, 0)) {
      return undefined;
    }

    // SYSTEM_CPU_SET_INFORMATION: a size, a type and an ID of 4 bytes each, and then these
    const view = new DataView(info.buffer);
    const processors: { group: number; index: number; speed: number }[] = [];

    for (let at = 0; at < info.length; at += view.getUint32(at, true)) {
      processors.push({
        group: view.getUint16(at + 12, true),
        index: view.getUint8(at + 14),
        // Called EfficiencyClass, but more is faster
        speed: view.getUint8(at + 18),
      });
    }

    const top = Math.max(...processors.map(({ speed }) => speed));
    const fast = processors.filter(({ speed }) => speed === top);

    // A mask has 64 bits, and computers with more processors have them in groups
    if (fast.length === processors.length || processors.some(({ group }) => group > 0)) {
      return undefined;
    }

    const mask = fast.reduce((mask, { index }) => mask | (1n << BigInt(index)), 0n);
    const isSet = windows.SetProcessAffinityMask(windows.GetCurrentProcess(), mask);

    return isSet ? { fast: fast.length, all: processors.length } : undefined;
  } finally {
    library.close();
  }
}
