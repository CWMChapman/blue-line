/**
 * Locale-aware formatting through Intl. Older engines lack unit formatting,
 * so durations fall back to a plain "1:02:03" clock.
 */

const unitSupport = (() => {
  try {
    new Intl.NumberFormat('en', { style: 'unit', unit: 'minute' }).format(1);
    return true;
  } catch {
    return false;
  }
})();

/** "1 hr 2 min" / "1 t. 2 min." for episode lists. */
export function formatDuration(seconds: number | null, locale: string): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '';
  if (!unitSupport) return formatClock(seconds);
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const unit = (value: number, name: 'hour' | 'minute') =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: name, unitDisplay: 'short' }).format(
      value,
    );
  if (hours === 0) return unit(Math.max(minutes, seconds > 0 ? 1 : 0), 'minute');
  return minutes === 0 ? unit(hours, 'hour') : `${unit(hours, 'hour')} ${unit(minutes, 'minute')}`;
}

/** "2:03" or "1:02:03", for the player. */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** "15 Dec 2026" / "15. dec. 2026". */
export function formatDate(date: Date | null, locale: string): string {
  if (!date) return '';
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function formatCount(n: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(n);
}

/** "4.2 Mbit/s" for the stats overlay. */
export function formatBitrate(bitsPerSecond: number | null, locale: string): string {
  if (bitsPerSecond === null) return '–';
  const mbps = bitsPerSecond / 1_000_000;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: mbps < 10 ? 1 : 0 }).format(mbps)} Mbit/s`;
}
