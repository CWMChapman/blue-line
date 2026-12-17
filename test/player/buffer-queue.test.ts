import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BufferQueue } from '../../src/player/buffer-queue.ts';
import { initSegment, mediaSegment } from '../../src/transmux/mp4.ts';
import { FakeMediaSource, VIDEO_TRACK, type FakeSourceBuffer } from '../helpers/fake-mse.ts';

const fragment = (second: number) =>
  mediaSegment(second + 1, VIDEO_TRACK, second * 90000, [
    { data: new Uint8Array(10), duration: 90000, compositionOffset: 0, keyframe: true },
  ]);

function makeQueue(): { queue: BufferQueue; buffer: FakeSourceBuffer; source: FakeMediaSource } {
  const source = new FakeMediaSource();
  source.readyState = 'open';
  const buffer = source.addSourceBuffer('video/mp4; codecs="avc1.64001f"');
  return { queue: new BufferQueue(buffer as unknown as SourceBuffer), buffer, source };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('BufferQueue', () => {
  it('runs operations one at a time, in order', async () => {
    const { queue, buffer } = makeQueue();
    const done = Promise.all([
      queue.append(initSegment(VIDEO_TRACK)),
      queue.append(fragment(0)),
      queue.setTimestampOffset(10),
      queue.append(fragment(1)),
      queue.remove(0, 5),
    ]);
    await vi.runAllTimersAsync();
    await done;
    expect(buffer.log).toEqual(['init', 'media@0', 'media@11', 'remove 0-5']);
    expect(buffer.ranges).toEqual([[11, 12]]);
    expect(queue.idle).toBe(true);
  });

  it('rejects an append the browser could not decode, then carries on', async () => {
    const { queue, buffer, source } = makeQueue();
    source.onAppend = (_b, data) =>
      data.length > 100 && buffer.log.length === 1 ? 'decode' : 'ok';
    const init = queue.append(initSegment(VIDEO_TRACK));
    const bad = queue.append(fragment(0));
    const good = queue.append(fragment(1));
    // Expectations are attached before the timers run: a promise that rejects
    // with nothing waiting on it yet counts as an unhandled rejection.
    const outcome = Promise.all([
      expect(init).resolves.toBeUndefined(),
      expect(bad).rejects.toThrow('could not decode'),
      expect(good).resolves.toBeUndefined(),
    ]);
    await vi.runAllTimersAsync();
    await outcome;
  });

  it('cancels queued operations, but not the one already running', async () => {
    const { queue, buffer } = makeQueue();
    const running = queue.append(initSegment(VIDEO_TRACK));
    const queued = queue.append(fragment(0));
    queue.clearPending();
    const outcome = Promise.all([
      expect(running).resolves.toBeUndefined(),
      expect(queued).rejects.toMatchObject({ name: 'AbortError' }),
    ]);
    await vi.runAllTimersAsync();
    await outcome;
    expect(buffer.log).toEqual(['init']);
  });

  it('skips an empty removal', async () => {
    const { queue, buffer } = makeQueue();
    await queue.remove(5, 5);
    expect(buffer.log).toEqual([]);
  });

  it('drain resolves after everything queued before it', async () => {
    const { queue, buffer } = makeQueue();
    void queue.append(initSegment(VIDEO_TRACK));
    void queue.append(fragment(0));
    const drained = queue.drain().then(() => buffer.log.length);
    await vi.runAllTimersAsync();
    expect(await drained).toBe(2);
  });

  it('turns a full buffer into a rejected QuotaExceededError', async () => {
    const { queue, source } = makeQueue();
    source.onAppend = () => 'quota';
    await expect(queue.append(fragment(0))).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(queue.idle).toBe(true);
  });
});
