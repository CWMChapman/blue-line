import { reveal } from './dom.ts';
import { clampIndex, moveFocus } from './focus.ts';
import type { Action } from './keys.ts';

/**
 * Roving focus over a set of elements: one is focusable (tabindex 0) and
 * focused; arrow actions move it. Works with a mouse too: focusing an item by
 * click or Tab updates the index.
 */
export class FocusList {
  items: HTMLElement[] = [];
  index = 0;
  columns: number;
  onChange: ((index: number) => void) | null = null;

  constructor(columns = 1) {
    this.columns = columns;
  }

  set(items: HTMLElement[], index = this.index): void {
    this.items = items;
    items.forEach((item, i) => {
      item.tabIndex = -1;
      item.onfocus = () => this.track(i);
    });
    this.index = clampIndex(index, items.length);
    const current = this.items[this.index];
    if (current) current.tabIndex = 0;
  }

  /** Adds items at the end (for incremental rendering). */
  extend(items: HTMLElement[]): void {
    const start = this.items.length;
    items.forEach((item, i) => {
      item.tabIndex = -1;
      item.onfocus = () => this.track(start + i);
    });
    this.items = this.items.concat(items);
  }

  current(): HTMLElement | undefined {
    return this.items[this.index];
  }

  focus(index = this.index): void {
    const item = this.items[clampIndex(index, this.items.length)];
    if (!item) return;
    item.focus({ preventScroll: true });
    reveal(item);
  }

  /** Moves focus for an arrow action; false when it would leave the list. */
  move(action: Action): boolean {
    const next = moveFocus(this.index, this.items.length, this.columns, action);
    if (next === null) return false;
    this.focus(next);
    return true;
  }

  private track(index: number): void {
    const previous = this.items[this.index];
    if (previous) previous.tabIndex = -1;
    this.index = index;
    const current = this.items[index];
    if (current) current.tabIndex = 0;
    this.onChange?.(index);
  }
}
