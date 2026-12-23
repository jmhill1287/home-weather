// Which scan the loop shows, and which it loads first. The loop goes by time rather than
// position, so it stays on a moment while scans load, new ones arrive, or the product changes.

/** The index of the time nearest `at`, or -1 if there are none. */
export function nearest(times: Date[], at: number): number {
  let best = -1;
  times.forEach((t, i) => {
    if (best < 0 || Math.abs(t.getTime() - at) < Math.abs(times[best].getTime() - at)) best = i;
  });
  return best;
}

/** Newest first, but with the one nearest the time on screen ahead of the rest. */
export function loadOrder<T>(items: T[], timeOf: (item: T) => Date, at: number | null): T[] {
  const order = [...items].reverse();
  if (at == null || !items.length) return order;
  const first = items[nearest(items.map(timeOf), at)];
  return [first, ...order.filter((item) => item !== first)];
}
