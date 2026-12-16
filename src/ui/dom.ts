type Child = Node | string | null | undefined | false;

interface Props {
  class?: string;
  text?: string;
  attrs?: Record<string, string>;
}

/**
 * Creates an element. Text always goes in through textContent, never as
 * markup, so feed content cannot inject HTML.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  children: Child[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.class) node.className = props.class;
  if (props.text !== undefined) node.textContent = props.text;
  for (const [name, value] of Object.entries(props.attrs ?? {})) node.setAttribute(name, value);
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Scrolls an element into view, smoothly unless the user asked for less motion. */
export function reveal(node: HTMLElement): void {
  try {
    node.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  } catch {
    node.scrollIntoView(false); // engines without the options form
  }
}

export function isTextField(node: Element | null): boolean {
  return node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement;
}

/** An image that hides itself if it fails to load (feed artwork often 404s). */
export function artwork(src: string | null, className: string): HTMLElement {
  const frame = el('div', { class: `${className} art-frame` });
  if (src) {
    const img = el('img', { attrs: { src, alt: '', loading: 'lazy', decoding: 'async' } });
    img.addEventListener('error', () => img.remove());
    frame.appendChild(img);
  }
  return frame;
}
