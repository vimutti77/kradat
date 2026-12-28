/** Dates in PDF files: `D:20261231235959+07'00'` (ISO 32000-1, 7.9.4). */

const PATTERN =
  /^\s*(?:D:)?(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?\s*(?:([+-Z])(?:(\d\d)'?(\d\d)?)?)?/;

/** Read a date. Without a time zone, it counts as UTC. */
export function parseDate(text: string | undefined): Date | undefined {
  const match = PATTERN.exec(text ?? "");

  if (!match) {
    return undefined;
  }

  const [year, month = 1, day = 1, hour = 0, minute = 0, second = 0] = match
    .slice(1, 7)
    .map(part => (part === undefined ? undefined : Number(part)));
  const offset = (Number(match[8] ?? 0) * 60 + Number(match[9] ?? 0)) * (match[7] === "-" ? -1 : 1);
  const time = Date.UTC(year ?? 0, month - 1, day, hour, minute, second) - offset * 60_000;

  return Number.isNaN(time) ? undefined : new Date(time);
}

/** Write a date, in UTC. */
export const formatDate = (date: Date): string =>
  `D:${date.toISOString().replace(/\..*/, "").replace(/\D/g, "")}Z`;

/** Write a date as XMP has it, without fractions of a second. */
export const formatXmpDate = (date: Date): string => date.toISOString().replace(/\.\d+/, "");
