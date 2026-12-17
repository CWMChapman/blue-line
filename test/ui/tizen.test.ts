import { describe, expect, it, vi } from 'vitest';
import { REMOTE_KEYS, registerRemoteKeys } from '../../src/ui/tizen.ts';

describe('registerRemoteKeys', () => {
  it('registers the media, Info and color keys the app handles', () => {
    const registerKey = vi.fn();
    expect(registerRemoteKeys({ tvinputdevice: { registerKey } })).toEqual(REMOTE_KEYS);
    expect(registerKey.mock.calls.map((call) => call[0])).toEqual(REMOTE_KEYS);
    expect(REMOTE_KEYS).toEqual(
      expect.arrayContaining(['MediaPlayPause', 'MediaRewind', 'Info', 'ColorF0Red']),
    );
  });

  it('skips keys the TV does not have and registers the rest', () => {
    const registerKey = vi.fn((name: string) => {
      if (name === 'Info') throw new Error('not supported');
    });
    const registered = registerRemoteKeys({ tvinputdevice: { registerKey } });
    expect(registered).not.toContain('Info');
    expect(registered).toHaveLength(REMOTE_KEYS.length - 1);
  });

  it('does nothing outside a Tizen app', () => {
    expect(registerRemoteKeys(undefined)).toEqual([]);
    expect(registerRemoteKeys({})).toEqual([]);
  });
});
