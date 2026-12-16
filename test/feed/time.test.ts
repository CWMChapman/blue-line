import { describe, expect, it } from 'vitest';
import { parseDate, parseDuration } from '../../src/feed/time.ts';

describe('parseDuration', () => {
  it.each([
    ['1:02:03', 3723],
    ['62:03', 3723],
    ['01:02', 62],
    ['3723', 3723],
    ['3723.5', 3723.5],
    [' 45 ', 45],
    ['0:00:00', 0],
  ])('%s is %d seconds', (text, seconds) => {
    expect(parseDuration(text)).toBe(seconds);
  });

  it.each(['', 'abc', '1:2:3:4', '-5', '1:xx', '1::2', null])('%s is null', (text) => {
    expect(parseDuration(text)).toBeNull();
  });
});

describe('parseDate', () => {
  const utc = (iso: string) => new Date(iso).getTime();

  it.each([
    ['Tue, 15 Dec 2026 10:00:00 GMT', '2026-12-15T10:00:00Z'],
    ['Tue, 15 Dec 2026 10:00:00 +0000', '2026-12-15T10:00:00Z'],
    ['Tue, 15 Dec 2026 11:00:00 +0100', '2026-12-15T10:00:00Z'],
    ['15 Dec 2026 10:00:00 GMT', '2026-12-15T10:00:00Z'],
    ['Tue, 1 Dec 2026 10:00:00 GMT', '2026-12-01T10:00:00Z'],
    ['Tue, 15 Dec 2026 05:00:00 EST', '2026-12-15T10:00:00Z'],
    ['Tue, 15 Dec 2026 02:00:00 PST', '2026-12-15T10:00:00Z'],
    ['Tue, 15 Dec 2026 10:00 GMT', '2026-12-15T10:00:00Z'],
    ['Tue, 15 December 2026 10:00:00 GMT', '2026-12-15T10:00:00Z'],
    ['Tue, 15 Dec 2026 10:00:00 Z', '2026-12-15T10:00:00Z'],
    ['2026-12-15T10:00:00Z', '2026-12-15T10:00:00Z'],
    ['Wed, 15 Dec 2026 10:00:00 GMT', '2026-12-15T10:00:00Z'], // wrong weekday is ignored
  ])('%s', (text, iso) => {
    expect(parseDate(text)?.getTime()).toBe(utc(iso));
  });

  it.each(['', 'yesterday', 'Tue, 45 Dec 2026 10:00:00 GMT', null])('%s is null', (text) => {
    expect(parseDate(text)).toBeNull();
  });
});
