import { describe, expect, it } from 'vitest';
import { clampIndex, moveFocus } from '../../src/ui/focus.ts';
import { formatBitrate, formatClock, formatDate, formatDuration } from '../../src/ui/format.ts';
import { pickLocale, strings } from '../../src/ui/i18n.ts';
import { keyToAction } from '../../src/ui/keys.ts';

describe('keyToAction', () => {
  it.each([
    [{ keyCode: 37 }, 'left'],
    [{ keyCode: 40 }, 'down'],
    [{ keyCode: 13 }, 'ok'],
    [{ keyCode: 27 }, 'back'],
    [{ keyCode: 8 }, 'back'],
    [{ keyCode: 10009 }, 'back'], // Tizen
    [{ keyCode: 461 }, 'back'], // webOS
    [{ keyCode: 415 }, 'play'],
    [{ keyCode: 32 }, 'playPause'],
    [{ key: 'ArrowUp' }, 'up'], // no keyCode
    [{ key: 'MediaPlayPause' }, 'playPause'],
    [{ keyCode: 73, key: 'i' }, 'info'],
    [{ keyCode: 457 }, 'info'], // Info
    [{ keyCode: 403 }, 'info'], // Tizen red (remotes without Info reach it on screen)
    [{ keyCode: 406 }, 'info'], // Tizen blue
    [{ keyCode: 10252 }, 'playPause'], // Tizen MediaPlayPause
  ] as const)('%j is %s', (event, action) => {
    expect(keyToAction(event, false)).toBe(action);
  });

  it('ignores unknown keys and modified keys', () => {
    expect(keyToAction({ keyCode: 65, key: 'a' }, false)).toBeNull();
    expect(keyToAction({ keyCode: 37, ctrlKey: true }, false)).toBeNull();
  });

  it('leaves text-editing keys to a text field, but not up, down, Enter or Escape', () => {
    expect(keyToAction({ keyCode: 37 }, true)).toBeNull();
    expect(keyToAction({ keyCode: 8 }, true)).toBeNull();
    expect(keyToAction({ keyCode: 32 }, true)).toBeNull();
    expect(keyToAction({ keyCode: 73 }, true)).toBeNull();
    expect(keyToAction({ keyCode: 40 }, true)).toBe('down');
    expect(keyToAction({ keyCode: 13 }, true)).toBe('ok');
    expect(keyToAction({ keyCode: 27 }, true)).toBe('back');
  });
});

describe('moveFocus', () => {
  it('moves through a list', () => {
    expect(moveFocus(0, 5, 1, 'down')).toBe(1);
    expect(moveFocus(4, 5, 1, 'down')).toBeNull();
    expect(moveFocus(0, 5, 1, 'up')).toBeNull();
    expect(moveFocus(2, 5, 1, 'left')).toBeNull();
  });

  it('moves through a grid', () => {
    // 0 1 2
    // 3 4 5
    // 6 7
    expect(moveFocus(1, 8, 3, 'right')).toBe(2);
    expect(moveFocus(2, 8, 3, 'right')).toBeNull();
    expect(moveFocus(3, 8, 3, 'left')).toBeNull();
    expect(moveFocus(4, 8, 3, 'up')).toBe(1);
    expect(moveFocus(4, 8, 3, 'down')).toBe(7);
    expect(moveFocus(5, 8, 3, 'down')).toBe(7); // into the short last row
    expect(moveFocus(7, 8, 3, 'right')).toBeNull();
    expect(moveFocus(7, 8, 3, 'down')).toBeNull();
  });

  it('handles an empty grid and non-movement actions', () => {
    expect(moveFocus(0, 0, 1, 'down')).toBeNull();
    expect(moveFocus(0, 3, 1, 'ok')).toBeNull();
  });

  it('clamps indexes', () => {
    expect(clampIndex(5, 3)).toBe(2);
    expect(clampIndex(-1, 3)).toBe(0);
    expect(clampIndex(4, 0)).toBe(0);
  });
});

describe('formatting', () => {
  it('formats durations for lists in English and Danish', () => {
    expect(formatDuration(3723, 'en')).toBe('1 hr 2 min');
    expect(formatDuration(3600, 'en')).toBe('1 hr');
    expect(formatDuration(45, 'en')).toBe('1 min');
    expect(formatDuration(3723, 'da')).toMatch(/^1 t\.? 2 min\.?$/);
    expect(formatDuration(null, 'en')).toBe('');
  });

  it('formats clock times', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(123.9)).toBe('2:03');
    expect(formatClock(3723)).toBe('1:02:03');
    expect(formatClock(Number.NaN)).toBe('0:00');
  });

  it('formats dates per locale', () => {
    const date = new Date('2026-12-15T10:00:00Z');
    expect(formatDate(date, 'en-GB')).toBe('15 Dec 2026');
    expect(formatDate(date, 'da')).toBe('15. dec. 2026');
    expect(formatDate(null, 'en')).toBe('');
  });

  it('formats bitrates', () => {
    expect(formatBitrate(4_210_000, 'en')).toBe('4.2 Mbit/s');
    expect(formatBitrate(4_210_000, 'da')).toBe('4,2 Mbit/s');
    expect(formatBitrate(null, 'en')).toBe('–');
  });
});

describe('locale', () => {
  it('prefers ?lang, then browser languages', () => {
    expect(pickLocale('?lang=da', ['en-US'])).toBe('da');
    expect(pickLocale('', ['da-DK', 'en'])).toBe('da');
    expect(pickLocale('', ['fr-FR', 'en-GB'])).toBe('en');
    expect(pickLocale('', ['fr-FR'])).toBe('en');
  });

  it('has the same strings in both languages', () => {
    expect(Object.keys(strings('da')).sort()).toEqual(Object.keys(strings('en')).sort());
    expect(strings('da').episodes(3, '3')).toBe('3 afsnit');
  });
});
