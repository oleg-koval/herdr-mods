// Pure: ISO week keys in local time. Weeks start on Monday; the week-year is the year that holds
// the week's Thursday, so 2027-01-03 still belongs to 2026-W53.

const DAY_MS = 86_400_000;
const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

// A "YYYY-MM-DD" string is that local date, not UTC midnight (which new Date(string) would give).
function toLocalDate(input) {
  if (input instanceof Date) return input;
  const m = typeof input === "string" ? LOCAL_DATE.exec(input) : null;
  if (!m) return new Date(input);
  const [y, mo, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(y, mo - 1, day);
  // The Date constructor rolls "2026-02-30" over to March; an impossible date is an error instead.
  if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== day) return new Date(NaN);
  return d;
}

export function isoWeekKey(input) {
  const d = toLocalDate(input);
  if (Number.isNaN(d.getTime())) throw new RangeError("isoWeekKey: invalid date");
  const mondayBased = (d.getDay() + 6) % 7;
  // Calendar arithmetic in UTC so a DST change cannot shift a day.
  const thursday = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() - mondayBased + 3));
  const year = thursday.getUTCFullYear();
  const dayOfYear = Math.round((thursday - Date.UTC(year, 0, 1)) / DAY_MS);
  const week = 1 + Math.floor(dayOfYear / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}
