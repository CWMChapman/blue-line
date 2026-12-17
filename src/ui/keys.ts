/**
 * Maps keyboard and TV remote keys to app actions. Old TV engines predate
 * KeyboardEvent.key, so keyCode is the primary signal; `key` is a fallback.
 */

export type Action =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'ok'
  | 'back'
  | 'playPause'
  | 'play'
  | 'pause'
  | 'rewind'
  | 'fastForward'
  | 'info';

const BY_KEY_CODE: Record<number, Action> = {
  37: 'left',
  38: 'up',
  39: 'right',
  40: 'down',
  13: 'ok',
  27: 'back', // Escape
  8: 'back', // Backspace
  10009: 'back', // Samsung Tizen Return
  461: 'back', // LG webOS Back
  32: 'playPause', // Space
  179: 'playPause', // MediaPlayPause
  10252: 'playPause', // Tizen MediaPlayPause
  415: 'play', // MediaPlay (Tizen, webOS, HbbTV)
  19: 'pause', // MediaPause
  412: 'rewind', // MediaRewind
  417: 'fastForward', // MediaFastForward
  73: 'info', // I
  457: 'info', // Info (Tizen, webOS, HbbTV)
  // Many remotes have no Info key. The color keys are on every Samsung remote,
  // on its on-screen number pad if not as buttons.
  403: 'info', // ColorF0Red
  404: 'info', // ColorF1Green
  405: 'info', // ColorF2Yellow
  406: 'info', // ColorF3Blue
};

const BY_KEY: Record<string, Action> = {
  ArrowLeft: 'left',
  ArrowUp: 'up',
  ArrowRight: 'right',
  ArrowDown: 'down',
  Enter: 'ok',
  Escape: 'back',
  Backspace: 'back',
  GoBack: 'back',
  BrowserBack: 'back',
  ' ': 'playPause',
  MediaPlayPause: 'playPause',
  MediaPlay: 'play',
  MediaPause: 'pause',
  MediaRewind: 'rewind',
  MediaFastForward: 'fastForward',
  i: 'info',
  Info: 'info',
};

export interface KeyLike {
  key?: string;
  keyCode?: number;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

/**
 * The action for a key, or null to let the browser handle it. In a text
 * field, keys that edit text (left/right, Backspace, Space, letters) are left
 * to the field; up/down still move focus and Enter still submits.
 */
export function keyToAction(event: KeyLike, inTextField: boolean): Action | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  const action =
    (event.keyCode !== undefined ? BY_KEY_CODE[event.keyCode] : undefined) ??
    (event.key !== undefined ? BY_KEY[event.key] : undefined) ??
    null;
  if (!action || !inTextField) return action;

  const isBackspace = event.keyCode === 8 || event.key === 'Backspace';
  const editsText =
    action === 'left' ||
    action === 'right' ||
    action === 'playPause' ||
    action === 'info' ||
    isBackspace;
  return editsText ? null : action;
}
