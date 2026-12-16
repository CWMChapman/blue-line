import type { Net } from '../net/net.ts';
import { el, isTextField } from './dom.ts';
import type { Locale, Strings } from './i18n.ts';
import { keyToAction, type Action } from './keys.ts';

export interface Screen {
  readonly element: HTMLElement;
  /** Handles an action; returns false to let the app take it (Back pops). */
  handle(action: Action): boolean;
  /** Called when the screen comes to the top, including on return. */
  show(): void;
  /** Called when the screen is removed for good. */
  destroy?(): void;
}

export interface Context {
  net: Net;
  locale: Locale;
  t: Strings;
  app: App;
}

/** A stack of screens, a key dispatcher and a live region for announcements. */
export class App {
  private readonly stage: HTMLElement;
  private readonly liveRegion: HTMLElement;
  private readonly stack: Screen[] = [];

  constructor(root: HTMLElement) {
    this.stage = el('div', { class: 'stage' });
    this.liveRegion = el('div', {
      class: 'visually-hidden',
      attrs: { 'aria-live': 'polite', 'aria-atomic': 'true' },
    });
    root.append(this.stage, this.liveRegion);
    window.addEventListener('keydown', this.onKeyDown);
  }

  get top(): Screen | undefined {
    return this.stack[this.stack.length - 1];
  }

  push(screen: Screen): void {
    if (this.top) this.top.element.hidden = true;
    this.stack.push(screen);
    this.stage.appendChild(screen.element);
    screen.show();
  }

  pop(): void {
    if (this.stack.length < 2) return;
    const screen = this.stack.pop();
    screen?.destroy?.();
    screen?.element.remove();
    const top = this.top;
    if (top) {
      top.element.hidden = false;
      top.show();
    }
  }

  /** Reads text to screen reader users without moving focus. */
  announce(text: string): void {
    // Clearing first makes repeated identical messages announce again.
    this.liveRegion.textContent = '';
    setTimeout(() => {
      this.liveRegion.textContent = text;
    }, 50);
  }

  private readonly onKeyDown = (event: KeyboardEvent) => {
    const action = keyToAction(event, isTextField(document.activeElement));
    if (!action || !this.top) return;
    const handled = this.top.handle(action);
    if (handled) {
      event.preventDefault();
    } else if (action === 'back' && this.stack.length > 1) {
      event.preventDefault();
      this.pop();
    }
  };
}
