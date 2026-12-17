// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Net } from '../../src/net/net.ts';
import { App } from '../../src/ui/app.ts';
import { strings } from '../../src/ui/i18n.ts';
import { HomeScreen } from '../../src/ui/screens/home.ts';

function press(key: string) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

function setUp() {
  document.body.replaceChildren();
  // jsdom does no layout, so it has no scrollIntoView.
  Element.prototype.scrollIntoView = () => {};
  // Node's own localStorage global shadows jsdom's; give each test an empty one.
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  const root = document.createElement('main');
  document.body.append(root);
  const app = new App(root);
  const net = new Net({ proxyBase: null, fetch: vi.fn() });
  const home = new HomeScreen({ net, locale: 'en', t: strings('en'), app });
  const open = vi.spyOn(home, 'open').mockResolvedValue();
  app.push(home);
  const input = document.querySelector<HTMLInputElement>('.feed-input')!;
  return { home, open, input };
}

describe('HomeScreen focus on a TV', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('starts on the first feed card, not the address field', () => {
    const { input } = setUp();
    expect(document.activeElement).toBe(document.querySelector('.card'));
    expect(input.readOnly).toBe(true);
  });

  it('tells screen reader users how to edit the read-only field', () => {
    const { input } = setUp();
    const hintId = input.getAttribute('aria-describedby');
    expect(hintId).toBeTruthy();
    expect(document.getElementById(hintId!)?.textContent).toBe('Press OK to type an address.');
  });

  it('keeps the address field read-only when focus moves onto it', () => {
    const { input } = setUp();
    press('ArrowUp');
    expect(document.activeElement).toBe(input);
    expect(input.readOnly).toBe(true);
  });

  it('makes the address field editable when OK is pressed on it', () => {
    const { input, open } = setUp();
    press('ArrowUp');
    press('Enter');
    expect(input.readOnly).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(open).not.toHaveBeenCalled();
  });

  it('opens the typed feed on OK while editing', () => {
    const { input, open } = setUp();
    press('ArrowUp');
    press('Enter');
    input.value = 'https://example.com/feed.xml';
    press('Enter');
    expect(open).toHaveBeenCalledWith('https://example.com/feed.xml');
  });

  it('goes back to read-only when the field loses focus', () => {
    const { input } = setUp();
    press('ArrowUp');
    press('Enter');
    press('ArrowDown');
    expect(document.activeElement).toBe(document.querySelector('.card'));
    expect(input.readOnly).toBe(true);
  });

  it('lets a mouse or a keyboard type straight into the field', () => {
    const { input } = setUp();
    input.focus();
    input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(input.readOnly).toBe(false);
    input.blur();
    expect(input.readOnly).toBe(true);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }));
    expect(input.readOnly).toBe(false);
  });

  it('opens the focused card on OK', () => {
    const { open } = setUp();
    press('Enter');
    expect(open).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('demo/feed.xml'));
  });
});
