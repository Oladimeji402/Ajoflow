import { periodsElapsed, computeDues } from "../lib/cooperatives/dues";

let failed = 0;
const d = (s: string) => new Date(`${s}T12:00:00Z`);
function check(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(64)} got ${JSON.stringify(got)}${ok ? "" : `, want ${JSON.stringify(want)}`}`);
}

// Monthly, due on the 5th
check("joined Jan 10, now Mar 20 -> Feb 5 and Mar 5", periodsElapsed("Monthly", "5th", d("2027-01-10"), d("2027-03-20")), 2);
check("joined Jan 3, now Jan 4 (due date not yet reached)", periodsElapsed("Monthly", "5th", d("2027-01-03"), d("2027-01-04")), 0);
check("joined Jan 3, now Jan 5 (due date reached)", periodsElapsed("Monthly", "5th", d("2027-01-03"), d("2027-01-05")), 1);
check("joined Jan 5 (the due day itself): first due is next month", periodsElapsed("Monthly", "5th", d("2027-01-05"), d("2027-01-31")), 0);
check("joined today", periodsElapsed("Monthly", "5th", d("2027-03-10"), d("2027-03-10")), 0);
check("join date in the future", periodsElapsed("Monthly", "5th", d("2027-04-10"), d("2027-03-10")), 0);
check("across a year end: joined Nov 20 2026, now Feb 10 2027", periodsElapsed("Monthly", "5th", d("2026-11-20"), d("2027-02-10")), 3);
// Month-end clamping
check("due on the 31st clamps to Feb 28: joined Jan 31, now Mar 1", periodsElapsed("Monthly", "31st", d("2027-01-31"), d("2027-03-01")), 1);
check("due on the 31st in a leap year: Feb 29", periodsElapsed("Monthly", "31st", d("2028-01-31"), d("2028-03-01")), 1);
check("unparseable due day falls back to the 1st", periodsElapsed("Monthly", "mid-month", d("2027-01-10"), d("2027-03-20")), 2);
// Weekly
check("weekly Friday: Tue Dec 1 2026 -> Tue Dec 15 = Fridays Dec 4, 11", periodsElapsed("Weekly", "Friday", d("2026-12-01"), d("2026-12-15")), 2);
check("weekly 'Fri' short form", periodsElapsed("Weekly", "Fri", d("2026-12-01"), d("2026-12-15")), 2);
check("weekly, joined ON the due weekday: first due is a week later", periodsElapsed("Weekly", "Friday", d("2026-12-04"), d("2026-12-10")), 0);
// Dues arithmetic
const plan = { amount: 5000, frequency: "Monthly" as const, dueDay: "5th" };
const now = d("2027-03-20");
check("2 periods, nothing paid -> owes 10000, 2 behind", computeDues(plan, "2027-01-10T08:00:00Z", 0, now), { periods: 2, expected: 10000, paid: 0, outstanding: 10000, periodsBehind: 2 });
check("part payment 7500 -> owes 2500, 1 behind", computeDues(plan, "2027-01-10T08:00:00Z", 7500, now).outstanding, 2500);
check("paid in advance (20000) -> owes 0, never negative", computeDues(plan, "2027-01-10T08:00:00Z", 20000, now).outstanding, 0);
check("no join date -> nothing due", computeDues(plan, null, 0, now).outstanding, 0);
check("kobo rounding: 0.1 + 0.2 style sums", computeDues({ amount: 100.1, frequency: "Monthly", dueDay: "5th" }, "2027-01-10T08:00:00Z", 100.2, now).outstanding, 100);

console.log(failed === 0 ? "\nAll dues checks passed." : `\n${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
