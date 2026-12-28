/** Classes of bytes in PDF syntax (ISO 32000-1, 7.2.2) */
export const REGULAR = 0;
export const SPACE = 1;
export const DELIMITER = 2;

/** The class of every byte value */
export const CHAR_CLASS = new Uint8Array(256);

for (const code of [0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]) {
  CHAR_CLASS[code] = SPACE;
}

for (const char of "()<>[]{}/%") {
  CHAR_CLASS[char.charCodeAt(0)] = DELIMITER;
}

/** Value of a hex digit by its byte, or -1 */
export const HEX_VALUE = new Int8Array(256).fill(-1);

for (let digit = 0; digit < 16; digit++) {
  const char = digit.toString(16);

  HEX_VALUE[char.charCodeAt(0)] = digit;
  HEX_VALUE[char.toUpperCase().charCodeAt(0)] = digit;
}

export const isDigit = (byte: number): boolean => byte >= 0x30 && byte <= 0x39;
