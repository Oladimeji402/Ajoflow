/**
 * What a member should have paid by now, from their join date and the cooperative's plan.
 *
 * Simple running-balance model: expected = (due dates since joining) x plan amount; outstanding = expected - paid.
 * Part payments and advance payments therefore just work. Dates are compared in UTC.
 */
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function utcDay(d: Date) { return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); }

export function periodsElapsed(frequency: "Weekly" | "Monthly", dueDay: string, joinedAt: Date, now: Date = new Date()): number {
  const from = utcDay(joinedAt);
  const to = utcDay(now);
  if (to <= from) return 0;
  let count = 0;

  if (frequency === "Weekly") {
    const idx = WEEKDAYS.findIndex((w) => dueDay.toLowerCase().startsWith(w.slice(0, 3)));
    const weekday = idx >= 0 ? idx : 5; // default Friday
    for (let t = from + 86400000; t <= to; t += 86400000) if (new Date(t).getUTCDay() === weekday) count++;
    return count;
  }

  const parsed = parseInt(dueDay, 10);
  const day = Number.isFinite(parsed) && parsed >= 1 && parsed <= 31 ? parsed : 1;
  let y = joinedAt.getUTCFullYear();
  let m = joinedAt.getUTCMonth();
  const endY = now.getUTCFullYear();
  const endM = now.getUTCMonth();
  while (y < endY || (y === endY && m <= endM)) {
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const due = Date.UTC(y, m, Math.min(day, last));
    if (due > from && due <= to) count++;
    m++; if (m > 11) { m = 0; y++; }
  }
  return count;
}

export type Dues = { periods: number; expected: number; paid: number; outstanding: number; periodsBehind: number };

export function computeDues(plan: { amount: number; frequency: "Weekly" | "Monthly"; dueDay: string }, joinedAt: string | null, paid: number, now = new Date()): Dues {
  const periods = joinedAt ? periodsElapsed(plan.frequency, plan.dueDay, new Date(joinedAt), now) : 0;
  const expected = periods * plan.amount;
  const outstanding = Math.max(0, Math.round((expected - paid) * 100) / 100);
  return { periods, expected, paid, outstanding, periodsBehind: plan.amount > 0 ? Math.ceil(outstanding / plan.amount) : 0 };
}
