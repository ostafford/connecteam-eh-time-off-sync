const DAY_MS = 24 * 60 * 60_000;

/** The dates the Reconciliation poll lists: 60 days back to 300 ahead (ADR-0010). */
export function pollWindow(today: string): { startDate: string; endDate: string } {
  const day = Date.parse(`${today}T00:00:00Z`);
  const date = (offset: number) => new Date(day + offset * DAY_MS).toISOString().slice(0, 10);
  return { startDate: date(-60), endDate: date(300) };
}
