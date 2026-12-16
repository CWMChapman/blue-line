/** Parses `itunes:duration`: `H:MM:SS`, `MM:SS` or plain seconds. */
export function parseDuration(text: string | null | undefined): number | null {
  const value = text?.trim();
  if (!value) return null;
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value);

  const parts = value.split(':');
  if (parts.length > 3 || !parts.every((part) => /^\d+(\.\d+)?$/.test(part))) return null;
  return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// RFC 822 names, plus the US zones podcast tools still emit. Minutes east of UTC.
const ZONES: Record<string, number> = {
  UT: 0,
  UTC: 0,
  GMT: 0,
  Z: 0,
  EST: -300,
  EDT: -240,
  CST: -360,
  CDT: -300,
  MST: -420,
  MDT: -360,
  PST: -480,
  PDT: -420,
};

const RFC822 =
  /^(?:[a-z]{3,},?\s+)?(\d{1,2})\s+([a-z]{3,})\s+(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([+-]\d{4}|[a-z]+)?$/i;

/**
 * Parses an RSS `pubDate` (RFC 822, as found in the wild), or ISO 8601.
 * Engines differ in what `Date.parse` accepts, so RFC 822 is parsed by hand.
 */
export function parseDate(text: string | null | undefined): Date | null {
  const value = text?.trim();
  if (!value) return null;

  const match = RFC822.exec(value);
  if (match) {
    const [, day, monthName, yearText, hour, minute, second, zone] = match;
    const month = MONTHS.indexOf((monthName ?? '').slice(0, 3).toLowerCase());
    let year = Number(yearText);
    if (year < 100) year += year < 50 ? 2000 : 1900;
    if (month === -1 || Number(day) < 1 || Number(day) > 31) return null;

    let offsetMinutes = 0;
    if (zone && /^[+-]\d{4}$/.test(zone)) {
      const sign = zone.startsWith('-') ? -1 : 1;
      offsetMinutes = sign * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3, 5)));
    } else if (zone) {
      const known = ZONES[zone.toUpperCase()];
      if (known === undefined) return null;
      offsetMinutes = known;
    }

    const ms = Date.UTC(
      year,
      month,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second ?? 0),
    );
    // Date.UTC rolls 31 Feb over into March; treat that as invalid.
    if (new Date(ms).getUTCDate() !== Number(day)) return null;
    return new Date(ms - offsetMinutes * 60_000);
  }

  if (/^\d{4}-\d{2}-\d{2}/.test(value)) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}
