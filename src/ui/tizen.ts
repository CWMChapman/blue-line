/**
 * Samsung TVs deliver only the D-pad, OK and Back to a web app by default.
 * Every other remote key reaches the page only after the app registers it.
 */

/** The `tizen` global, as far as this app uses it. */
export interface TizenGlobal {
  tvinputdevice?: { registerKey(name: string): void };
}

/** Keys with an action in keys.ts beyond the default ones. */
export const REMOTE_KEYS = [
  'MediaPlayPause',
  'MediaPlay',
  'MediaPause',
  'MediaRewind',
  'MediaFastForward',
  'Info',
  'ColorF0Red',
  'ColorF1Green',
  'ColorF2Yellow',
  'ColorF3Blue',
];

/**
 * Registers the remote keys the app handles and returns the ones the TV
 * accepted. A model without a key throws for it, so each is tried alone.
 */
export function registerRemoteKeys(tizen: TizenGlobal | undefined): string[] {
  const input = tizen?.tvinputdevice;
  if (!input) return [];
  return REMOTE_KEYS.filter((name) => {
    try {
      input.registerKey(name);
      return true;
    } catch {
      return false;
    }
  });
}
