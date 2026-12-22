// The times an agent types, as minutes past midnight.

/**
 * "10am", "10:00am", "10:00 AM", "17:00" and "10:00". Null when nothing was
 * given. Throws on anything else: a limit that is quietly ignored comes back as
 * schedules that break it.
 */
export function parseTime(raw) {
  const typed = String(raw ?? "").trim();
  if (!typed) return null;
  const match = /^(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?(?:m\.?)?$/i.exec(typed);
  const hour = Number(match?.[1]);
  const minute = Number(match?.[2] ?? 0);
  const half = match?.[3]?.toLowerCase();
  const unreadable = () => new Error(`"${typed}" is not a time I can read. Use a form like "9:30am" or "17:00".`);
  if (!match || minute > 59 || (!half && !match[2])) throw unreadable();
  if (half) {
    if (hour < 1 || hour > 12) throw unreadable();
    return (hour % 12 + (half === "p" ? 12 : 0)) * 60 + minute;
  }
  if (hour > 23) throw unreadable();
  // No class starts at 5 in the morning, so a bare 5:00 most likely means the evening.
  if (hour < 7) throw new Error(`"${typed}" could be morning or evening. Add am or pm.`);
  return hour * 60 + minute;
}

/** A busy block, refused when it would cover nothing. */
export function parseBlock({ start, end }) {
  const block = { start: parseTime(start), end: parseTime(end) };
  if (block.start == null || block.end == null || block.start >= block.end) {
    throw new Error(`A busy time has to start before it ends: "${start}" to "${end}".`);
  }
  return block;
}
