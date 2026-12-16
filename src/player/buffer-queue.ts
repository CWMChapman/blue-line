import { toRanges, type Range } from './buffer.ts';

type Operation =
  | { kind: 'append'; data: Uint8Array }
  | { kind: 'remove'; start: number; end: number }
  | { kind: 'timestampOffset'; value: number }
  | { kind: 'changeType'; type: string };

interface Pending {
  op: Operation;
  resolve: () => void;
  reject: (error: unknown) => void;
}

/**
 * A SourceBuffer accepts one operation at a time: appendBuffer and remove are
 * asynchronous and finish with `updateend`, and starting another meanwhile
 * throws. This queue runs operations in order and gives each a promise.
 */
export class BufferQueue {
  readonly sourceBuffer: SourceBuffer;
  private readonly queue: Pending[] = [];
  private current: Pending | null = null;
  // MSE fires `error` and then `updateend` for a failed append.
  private failed = false;

  constructor(sourceBuffer: SourceBuffer) {
    this.sourceBuffer = sourceBuffer;
    sourceBuffer.addEventListener('updateend', this.onUpdateEnd);
    sourceBuffer.addEventListener('error', this.onError);
  }

  get idle(): boolean {
    return this.current === null && this.queue.length === 0 && !this.sourceBuffer.updating;
  }

  /** Buffered ranges, or none if the SourceBuffer was detached. */
  buffered(): Range[] {
    try {
      return toRanges(this.sourceBuffer.buffered);
    } catch {
      return [];
    }
  }

  append(data: Uint8Array): Promise<void> {
    return this.enqueue({ kind: 'append', data });
  }

  remove(start: number, end: number): Promise<void> {
    return this.enqueue({ kind: 'remove', start, end });
  }

  setTimestampOffset(value: number): Promise<void> {
    return this.enqueue({ kind: 'timestampOffset', value });
  }

  changeType(type: string): Promise<void> {
    return this.enqueue({ kind: 'changeType', type });
  }

  /** Drops queued (not yet started) operations, for example on a seek. */
  clearPending(): void {
    const dropped = this.queue.splice(0);
    for (const pending of dropped) pending.reject(new DOMException('Cancelled', 'AbortError'));
  }

  /** Resolves once everything queued so far has run. */
  async drain(): Promise<void> {
    await this.enqueue({ kind: 'timestampOffset', value: Number.NaN });
  }

  destroy(): void {
    this.clearPending();
    this.sourceBuffer.removeEventListener('updateend', this.onUpdateEnd);
    this.sourceBuffer.removeEventListener('error', this.onError);
  }

  private enqueue(op: Operation): Promise<void> {
    return new Promise((resolve, reject) => {
      this.queue.push({ op, resolve, reject });
      this.next();
    });
  }

  private next(): void {
    if (this.current || this.sourceBuffer.updating) return;
    const pending = this.queue.shift();
    if (!pending) return;
    this.current = pending;
    const { op } = pending;
    try {
      switch (op.kind) {
        case 'append':
          this.sourceBuffer.appendBuffer(op.data as Uint8Array<ArrayBuffer>);
          return; // finishes on updateend
        case 'remove':
          if (op.end > op.start) {
            this.sourceBuffer.remove(op.start, op.end);
            return;
          }
          break;
        case 'timestampOffset':
          if (!Number.isNaN(op.value)) this.sourceBuffer.timestampOffset = op.value;
          break;
        case 'changeType':
          // Not in older engines; same-family codec changes work without it.
          if (typeof this.sourceBuffer.changeType === 'function') {
            this.sourceBuffer.changeType(op.type);
          }
          break;
      }
      this.finish(null);
    } catch (error) {
      this.finish(error);
    }
  }

  private finish(error: unknown): void {
    const pending = this.current;
    this.current = null;
    if (pending) {
      if (error) pending.reject(error);
      else pending.resolve();
    }
    this.next();
  }

  private readonly onUpdateEnd = () => {
    const failed = this.failed;
    this.failed = false;
    this.finish(failed ? new Error('The browser could not decode a media segment.') : null);
  };

  private readonly onError = () => {
    this.failed = true;
  };
}
