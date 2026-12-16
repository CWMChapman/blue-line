import type { Action } from './keys.ts';

/**
 * Focus movement on a grid of `count` items laid out in `columns` columns,
 * row by row. A list is a grid with one column. Returns the new index, or
 * null when the move would leave the grid (so a parent can take it).
 */
export function moveFocus(
  index: number,
  count: number,
  columns: number,
  action: Action,
): number | null {
  if (count === 0) return null;
  const cols = Math.max(1, columns);
  const row = Math.floor(index / cols);
  const col = index % cols;
  const lastRow = Math.floor((count - 1) / cols);

  switch (action) {
    case 'left':
      return col > 0 ? index - 1 : null;
    case 'right':
      return col < cols - 1 && index + 1 < count ? index + 1 : null;
    case 'up':
      return row > 0 ? index - cols : null;
    case 'down':
      if (row >= lastRow) return null;
      // Moving down into a short last row lands on its last item.
      return Math.min(index + cols, count - 1);
    default:
      return null;
  }
}

/** Keeps an index in range after the item count changes. */
export function clampIndex(index: number, count: number): number {
  return count === 0 ? 0 : Math.min(Math.max(index, 0), count - 1);
}
