/**
 * Business-hours evaluation for the IVR `hours` node. Uses Intl only (no tz database dependency):
 * the wall-clock time in the node's IANA time zone decides, holidays first.
 */
export interface WeeklyWindow {
  days: number[]; // 1 = Monday .. 7 = Sunday
  from: string; // HH:MM
  to: string; // HH:MM (exclusive)
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** Local calendar date (YYYY-MM-DD), ISO weekday and minutes since midnight in the zone. */
export function localParts(at: Date, timezone: string): { date: string; weekday: number; minutes: number } {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
  const p: Record<string, string> = {};
  for (const part of f.formatToParts(at)) p[part.type] = part.value;
  const hour = Number(p.hour) % 24;
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: WEEKDAYS[p.weekday ?? ''] ?? 1, minutes: hour * 60 + Number(p.minute) };
}

const toMinutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function isOpen(at: Date, timezone: string, weekly: readonly WeeklyWindow[], holidays: readonly string[] = []): boolean {
  const l = localParts(at, timezone);
  if (holidays.includes(l.date)) return false;
  return weekly.some((w) => w.days.includes(l.weekday) && l.minutes >= toMinutes(w.from) && l.minutes < toMinutes(w.to));
}
