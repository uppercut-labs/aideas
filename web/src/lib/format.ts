/** Dates in the reader's locale: relative within a week, a date after that. */

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

export function when(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const elapsed = date.getTime() - now.getTime();
  if (Math.abs(elapsed) >= 7 * 86_400_000) {
    return dateOnly.format(date);
  }
  for (const [unit, size] of UNITS) {
    if (Math.abs(elapsed) >= size) {
      return relative.format(Math.round(elapsed / size), unit);
    }
  }
  return "just now";
}

/** The exact time, for a title attribute or a screen reader. */
export function exact(iso: string): string {
  return dateTime.format(new Date(iso));
}

export function date(iso: string): string {
  return dateOnly.format(new Date(iso));
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Straight double quotes in stored text ("Created "Plant shop".") shown as curly ones. */
export function curlyQuotes(text: string): string {
  return text.replace(/"([^"]*)"/g, "“$1”");
}
