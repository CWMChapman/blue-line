/**
 * Small shims for DOM APIs that old TV engines (around Chrome 53) lack and
 * that Babel and core-js do not cover. Imported first by main.ts; each one
 * only installs itself when the API is missing.
 */

type Insertable = Node | string;

function toNode(item: Insertable): Node {
  return typeof item === 'string' ? document.createTextNode(item) : item;
}

// ParentNode.append (Chrome 54) and replaceChildren (Chrome 86).
for (const proto of [Element.prototype, Document.prototype, DocumentFragment.prototype]) {
  if (!('append' in proto)) {
    Object.defineProperty(proto, 'append', {
      configurable: true,
      writable: true,
      value(this: ParentNode, ...items: Insertable[]) {
        for (const item of items) (this as unknown as Node).appendChild(toNode(item));
      },
    });
  }
  if (!('replaceChildren' in proto)) {
    Object.defineProperty(proto, 'replaceChildren', {
      configurable: true,
      writable: true,
      value(this: ParentNode, ...items: Insertable[]) {
        const node = this as unknown as Node;
        while (node.firstChild) node.removeChild(node.firstChild);
        for (const item of items) node.appendChild(toNode(item));
      },
    });
  }
}

// AbortController (Chrome 66). Old fetch ignores the signal, so requests run
// to completion, but the player already discards stale results by generation.
if (typeof window.AbortController === 'undefined') {
  class LegacyAbortSignal {
    aborted = false;
    reason: unknown = undefined;
    onabort: (() => void) | null = null;
    addEventListener(): void {}
    removeEventListener(): void {}
  }
  class LegacyAbortController {
    readonly signal = new LegacyAbortSignal();
    abort(reason?: unknown): void {
      if (this.signal.aborted) return;
      this.signal.aborted = true;
      this.signal.reason = reason;
      this.signal.onabort?.();
    }
  }
  // Only the parts this app uses; typed loosely on purpose.
  (window as unknown as { AbortController: unknown }).AbortController = LegacyAbortController;
}
