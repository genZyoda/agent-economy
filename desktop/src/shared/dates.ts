// Calendar-day helpers. Days are YYYY-MM-DD strings in the owner's time zone;
// comparing them as strings orders them correctly.

export function dayOf(date: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Whole days from `from` to `to` (both YYYY-MM-DD); negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.UTC(...ymd(to)) - Date.UTC(...ymd(from))) / 86_400_000);
}

export function addDays(day: string, n: number): string {
  const d = new Date(Date.UTC(...ymd(day)) + n * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function ymd(day: string): [number, number, number] {
  const [y = 1970, m = 1, d = 1] = day.split("-").map(Number);
  return [y, m - 1, d];
}

/** "Mon 1 Dec" for a YYYY-MM-DD day. */
export function shortDay(day: string): string {
  const d = new Date(Date.UTC(...ymd(day)));
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(d);
}

/** "Thursday 3 December" for a YYYY-MM-DD day. */
export function longDay(day: string): string {
  const d = new Date(Date.UTC(...ymd(day)));
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(d);
}

/** How long ago, in the largest sensible unit: "just now", "3 h", "2 days". */
export function age(sinceIso: string, now: Date): string {
  const ms = now.getTime() - Date.parse(sinceIso);
  if (!Number.isFinite(ms) || ms < 60_000) return "just now";
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? "1 day" : `${d} days`;
}

/** Midnight at the start of a day in the local zone, as ISO. */
export function startOfDayIso(day: string): string {
  const [y, m, d] = ymd(day);
  return new Date(y, m, d).toISOString();
}

export function minutesOf(time: string): number {
  const [h = 0, m = 0] = time.split(":").map(Number);
  return h * 60 + m;
}
