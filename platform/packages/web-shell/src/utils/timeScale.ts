const monthOf = (date: Date) => date.getUTCFullYear() * 12 + date.getUTCMonth();
const yearOf = (month: number) => Math.floor(month / 12);

export function shiftDay(at: Date, days: number) {
  const result = new Date(at);
  result.setUTCDate(at.getUTCDate() + days);
  return result;
}

export function previousDates(at: Date, dates: string[], count: number) {
  const today = at.toISOString().slice(0, 10);
  const prior = [...new Set(dates.filter((d) => d < today))].sort().reverse().slice(0, count);
  // When there are no earlier entries, still allow calendar navigation.
  return prior.length
    ? prior.map((day) => new Date(day + "T23:59:59.999Z"))
    : Array.from({ length: count }, (_, i) => shiftDay(at, -i - 1));
}

// Only the calendar extends beyond the historical cutoff. Never request later
// activity to build the scale. Keep remote eras legible, with "Now" separate.
export function timeScale(now: Date, focus: Date, first?: string) {
  const current = monthOf(now);
  const selected = monthOf(focus);
  const start = first ? monthOf(new Date(first)) : NaN;
  const earliest = Number.isFinite(start) ? Math.min(selected, start) : selected - 24;
  const last = current - selected > 12 * 12 ? selected + 24 : current;
  const firstMonth = Math.max(0, yearOf(Math.min(earliest, last - 12)) * 12);
  const months = last - firstMonth;
  // Thin the drawn marks over long periods; navigation still has monthly precision.
  const stride = months < 120 ? 1 : months < 300 ? 3 : Math.ceil(months / 120 / 12) * 12;
  const ticks = [];
  for (let offset = 0; offset <= months; offset += stride) {
    ticks.push({
      offset,
      year: yearOf(firstMonth + offset),
      major: offset % 12 === 0,
      quarter: offset % 3 === 0,
    });
  }

  function endOfMonth(offset: number) {
    const month = firstMonth + offset;
    const date = new Date(0);
    date.setUTCFullYear(yearOf(month), (month % 12) + 1, 0);
    date.setUTCHours(23, 59, 59, 999);
    return date > now ? now : date;
  }
  return { ticks, months, stride, selected: selected - firstMonth, endOfMonth };
}
