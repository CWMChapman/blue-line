import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HlsPlayer } from '../../src/player/hls-player.ts';
import {
  BASE,
  FakeMediaSource,
  FakeVideo,
  buildStream,
  fakeNetwork,
  installFakeMse,
  type FakeNetwork,
  type StreamSpec,
} from '../helpers/fake-mse.ts';

const LADDER = [{ bandwidth: 500_000 }, { bandwidth: 1_500_000 }, { bandwidth: 3_000_000 }];

interface Harness {
  player: HlsPlayer;
  video: FakeVideo;
  network: FakeNetwork;
  errors: string[];
  source: () => FakeMediaSource;
}

function setup(spec: Partial<StreamSpec> = {}, bandwidth = Infinity): Harness {
  const network = fakeNetwork(
    buildStream({ renditions: LADDER, segmentDuration: 4, segmentCount: 30, ...spec }),
  );
  network.bandwidth = bandwidth;
  const video = new FakeVideo();
  const player = new HlsPlayer(video.asElement(), network.net);
  const errors: string[] = [];
  player.onError = (message) => errors.push(message);
  return {
    player,
    video,
    network,
    errors,
    source: () => {
      const source = FakeMediaSource.instances[0];
      if (!source) throw new Error('no MediaSource yet');
      return source;
    },
  };
}

async function start(h: Harness, url = `${BASE}master.m3u8`): Promise<void> {
  void h.player.load(url);
  await vi.advanceTimersByTimeAsync(50);
}

/** Moves the playhead forward the way playback does, letting the loop run. */
async function playTo(h: Harness, time: number, step = 1): Promise<void> {
  while (h.video.currentTime < time) {
    h.video.play(Math.min(time, h.video.currentTime + step));
    await vi.advanceTimersByTimeAsync(step * 1000);
  }
}

const segmentRequests = (h: Harness, rendition: string) =>
  h.network.requests.filter(
    (url) => url.startsWith(`${BASE}${rendition}/`) && url.endsWith('.m4s'),
  );

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
  });
  installFakeMse();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('HlsPlayer startup', () => {
  it('creates one SourceBuffer, appends the init segment first, and sets the duration', async () => {
    const h = setup();
    await start(h);

    const source = h.source();
    expect(source.sourceBuffers).toHaveLength(1);
    expect(source.sourceBuffers[0]!.mime).toBe('video/mp4; codecs="avc1.64001f"');
    expect(source.sourceBuffers[0]!.log[0]).toBe('init');
    expect(source.duration).toBe(120);
    expect(h.errors).toEqual([]);
  });

  it('starts on the highest rendition under the 2 Mbps default estimate', async () => {
    const h = setup();
    await start(h);
    expect(segmentRequests(h, 'v1')[0]).toBe(`${BASE}v1/0.m4s`);
    expect(h.player.stats().rendition?.index).toBe(1);
  });

  it('lines media time up with playlist time when media starts later than zero', async () => {
    const h = setup({ mediaStart: 10 });
    await start(h);

    const buffer = h.source().sourceBuffers[0]!;
    expect(buffer.timestampOffset).toBe(-10);
    expect(buffer.ranges[0]?.[0]).toBe(0);
    expect(h.player.stats().timeOffset).toBe(10);
  });

  it('buffers up to the 30 s target and then waits', async () => {
    const h = setup();
    await start(h);
    await vi.advanceTimersByTimeAsync(5000);

    const buffer = h.source().sourceBuffers[0]!;
    expect(buffer.ranges).toEqual([[0, 32]]); // 8 × 4 s: the last fetch starts at 28 s ahead
    expect(segmentRequests(h, 'v1')).toHaveLength(8);
  });

  it('gives a separate audio rendition its own SourceBuffer', async () => {
    const h = setup({ separateAudio: true });
    await start(h);
    await vi.advanceTimersByTimeAsync(1000);

    const mimes = h.source().sourceBuffers.map((b) => b.mime);
    expect(mimes).toEqual(['video/mp4; codecs="avc1.64001f"', 'audio/mp4; codecs="mp4a.40.2"']);
    for (const buffer of h.source().sourceBuffers) expect(buffer.ranges[0]?.[0]).toBe(0);
  });

  it('refuses live playlists with a clear message', async () => {
    const h = setup({ live: true });
    await start(h);
    expect(h.errors).toEqual(['Live streams are not supported.']);
  });

  it('reports when no rendition can be decoded', async () => {
    const h = setup();
    FakeMediaSource.supported = () => false;
    await start(h);
    expect(h.errors[0]).toMatch(/codecs this browser can play/);
  });
});

describe('HlsPlayer loop', () => {
  it('evicts what is more than 20 s behind the playhead', async () => {
    const h = setup();
    await start(h);
    await playTo(h, 40);

    const buffer = h.source().sourceBuffers[0]!;
    expect(buffer.log.some((entry) => entry.startsWith('remove 0-'))).toBe(true);
    expect(buffer.ranges[0]![0]).toBeGreaterThanOrEqual(15);
    expect(buffer.ranges[0]![1]).toBeGreaterThanOrEqual(70);
  });

  it('calls endOfStream once every segment is appended', async () => {
    const h = setup({ segmentCount: 5 });
    await start(h);
    await vi.advanceTimersByTimeAsync(2000);

    expect(h.source().endOfStreamCalls).toBe(1);
    expect(h.source().readyState).toBe('ended');
  });

  it('jumps a small gap at the start instead of stalling', async () => {
    const h = setup({ mediaStart: 0 });
    await start(h);
    const buffer = h.source().sourceBuffers[0]!;
    // Pretend video starts 0.08 s in, as real streams often do.
    buffer.ranges = [[0.08, 32]];
    h.video.readyState = 1;
    await vi.advanceTimersByTimeAsync(300);

    expect(h.video.seeks).toEqual([0.09]);
  });
});

describe('HlsPlayer seeking', () => {
  it('flushes and reloads from the target when it is not buffered', async () => {
    const h = setup();
    await start(h);
    await vi.advanceTimersByTimeAsync(2000);

    h.video.currentTime = 81;
    await vi.advanceTimersByTimeAsync(2000);

    const buffer = h.source().sourceBuffers[0]!;
    expect(buffer.log).toContain('remove 0-end');
    expect(h.network.requests).toContain(`${BASE}v1/20.m4s`); // 80–84 s
    expect(buffer.ranges[0]![0]).toBe(80);
  });

  it('keeps the buffer and continues after it when the target is buffered', async () => {
    const h = setup();
    await start(h);
    await vi.advanceTimersByTimeAsync(2000);
    const before = h.network.requests.length;

    h.video.currentTime = 10;
    await vi.advanceTimersByTimeAsync(1000);

    const buffer = h.source().sourceBuffers[0]!;
    expect(buffer.log).not.toContain('remove 0-end');
    // Nothing below the buffered end is fetched again.
    const refetched = h.network.requests
      .slice(before)
      .filter((url) => /\/v1\/[0-7]\.m4s$/.test(url));
    expect(refetched).toEqual([]);
  });

  it('does not fetch a segment again when a seek lands inside the buffer', async () => {
    // One rendition, and a network as fast as it: each 4 s segment takes 4 s.
    const h = setup({ renditions: [{ bandwidth: 1_500_000 }] }, 1_500_000);
    await start(h);
    await vi.advanceTimersByTimeAsync(10_000); // 0–8 s buffered, segment 2 loading
    const buffer = h.source().sourceBuffers[0]!;
    expect(buffer.ranges).toEqual([[0, 8]]);

    h.video.currentTime = 3;
    await vi.advanceTimersByTimeAsync(2500); // segment 2's download would finish by now

    expect(h.network.requests.filter((url) => url.endsWith('/v0/2.m4s'))).toHaveLength(1);
    expect(buffer.ranges).toEqual([[0, 12]]);
  });

  it('still aborts the in-flight segment when the seek needs an earlier one first', async () => {
    // One rendition, and a network as fast as it: each 4 s segment takes 4 s.
    const h = setup({ renditions: [{ bandwidth: 1_500_000 }] }, 1_500_000);
    await start(h);
    await vi.advanceTimersByTimeAsync(10_000); // 0–8 s buffered, segment 2 loading
    const buffer = h.source().sourceBuffers[0]!;
    expect(buffer.ranges).toEqual([[0, 8]]);
    buffer.ranges = [
      [0, 4],
      [6, 8],
    ]; // a hole at 4–6 s
    const before = h.network.requests.length;

    h.video.currentTime = 1;
    await vi.advanceTimersByTimeAsync(100);

    expect(h.network.requests.slice(before)).toEqual([`${BASE}v0/1.m4s`]);
  });

  it('reopens after endOfStream when seeking back into unbuffered media', async () => {
    const h = setup({ segmentCount: 20 });
    await start(h);
    await playTo(h, 75, 5);
    expect(h.source().readyState).toBe('ended');

    h.video.currentTime = 2;
    await vi.advanceTimersByTimeAsync(100);
    expect(h.source().readyState).toBe('open');
    expect(h.source().sourceBuffers[0]!.ranges[0]![0]).toBe(0);
    // Playing to the end again ends the stream again.
    await playTo(h, 80, 5);
    expect(h.source().readyState).toBe('ended');
  });
});

describe('HlsPlayer adaptive bitrate', () => {
  it('climbs one rendition at a time on a fast connection', async () => {
    const h = setup({}, 50_000_000);
    await start(h);
    await playTo(h, 30);

    const stats = h.player.stats();
    expect(stats.rendition?.index).toBe(2);
    expect(stats.switches).toBe(1);
    // The new rendition's init segment comes before its first fragment.
    const log = h.source().sourceBuffers[0]!.log;
    expect(log.filter((entry) => entry === 'init')).toHaveLength(2);
  });

  it('switches down at once when throughput drops', async () => {
    const h = setup({}, 1_000_000);
    await start(h);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.player.stats().rendition?.index).toBe(0);
    expect(h.player.stats().abrReason).toMatch(/throughput below|buffer nearly empty|fits/);
  });

  it('continues at the same media time after a switch', async () => {
    const h = setup({}, 50_000_000);
    await start(h);
    await playTo(h, 30);

    // Every segment index is requested from exactly one rendition, in order.
    const indexes = h.network.requests
      .filter((url) => url.endsWith('.m4s'))
      .map((url) => Number(/(\d+)\.m4s$/.exec(url)![1]));
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
    expect(new Set(indexes).size).toBe(indexes.length);
    expect(h.source().sourceBuffers[0]!.ranges).toHaveLength(1);
  });
});

describe('HlsPlayer errors', () => {
  it('retries a failed segment and carries on', async () => {
    const h = setup();
    let failures = 0;
    h.network.failWith = (url) => (url.endsWith('/v1/3.m4s') && failures++ < 2 ? 503 : null);
    await start(h);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(h.errors).toEqual([]);
    expect(h.network.requests.filter((url) => url.endsWith('/v1/3.m4s'))).toHaveLength(3);
    expect(h.source().sourceBuffers[0]!.ranges).toEqual([[0, 32]]);
  });

  it('gives up after three failures of the same segment', async () => {
    const h = setup();
    h.network.failWith = (url) => (url.endsWith('/v1/3.m4s') ? 503 : null);
    await start(h);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(h.errors).toEqual(['Segment request failed (503).']);
  });

  it('frees space behind the playhead and retries when the buffer is full', async () => {
    const h = setup();
    await start(h);
    await playTo(h, 12);
    let full = true;
    h.source().onAppend = (_buffer, data) => {
      if (full && data.length > 20_000) {
        full = false;
        return 'quota';
      }
      return 'ok';
    };
    await playTo(h, 16);

    // Normal eviction would not start until 25 s; this removal is the quota handler's.
    const buffer = h.source().sourceBuffers[0]!;
    const removal = buffer.log.find((entry) => entry.startsWith('remove 0-'));
    expect(removal).toBeDefined();
    expect(Number(removal!.slice('remove 0-'.length))).toBeLessThan(h.video.currentTime);
    expect(full).toBe(false);
    expect(buffer.ranges).toHaveLength(1);
    expect(h.errors).toEqual([]);
  });

  it('surfaces a segment the browser cannot decode', async () => {
    const h = setup();
    void h.player.load(`${BASE}master.m3u8`);
    await vi.advanceTimersByTimeAsync(0);
    h.source().onAppend = (_buffer, data) => (data.length > 20_000 ? 'decode' : 'ok');
    await vi.advanceTimersByTimeAsync(10_000);

    expect(h.errors).toEqual(['The browser could not decode a media segment.']);
  });
});

describe('HlsPlayer teardown', () => {
  it('stops loading after destroy', async () => {
    const h = setup();
    await start(h);
    h.player.destroy();
    const count = h.network.requests.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.network.requests.length).toBe(count);
    expect(h.video.src).toBe('');
  });
});
