/**
 * Adaptive bitrate: estimate throughput from segment downloads, then pick the
 * rendition the connection can sustain. Down-switches happen at once; up-switches
 * wait for a healthy buffer and a pause since the last switch, to avoid flapping.
 */

/** Exponentially weighted moving average, weighted by sample duration. */
class Ewma {
  private readonly alpha: number;
  private estimate = 0;
  private totalWeight = 0;

  constructor(halfLifeSeconds: number) {
    this.alpha = Math.exp(Math.log(0.5) / halfLifeSeconds);
  }

  sample(weight: number, value: number): void {
    const adjusted = this.alpha ** weight;
    this.estimate = value * (1 - adjusted) + adjusted * this.estimate;
    this.totalWeight += weight;
  }

  /** Corrects the bias towards the initial zero while there are few samples. */
  value(): number {
    return this.estimate / (1 - this.alpha ** this.totalWeight);
  }

  get weight(): number {
    return this.totalWeight;
  }
}

export interface ThroughputOptions {
  fastHalfLife?: number;
  slowHalfLife?: number;
  /** Small downloads are dominated by latency, not bandwidth. */
  minBytes?: number;
}

/**
 * Two EWMAs, fast and slow, and the lower of the two: drops show up quickly,
 * while a single fast download does not inflate the estimate.
 */
export class ThroughputEstimator {
  private readonly fast: Ewma;
  private readonly slow: Ewma;
  private readonly minBytes: number;

  constructor(options: ThroughputOptions = {}) {
    this.fast = new Ewma(options.fastHalfLife ?? 3);
    this.slow = new Ewma(options.slowHalfLife ?? 9);
    this.minBytes = options.minBytes ?? 16_000;
  }

  sample(bytes: number, milliseconds: number): void {
    if (bytes < this.minBytes || milliseconds <= 0) return;
    const seconds = milliseconds / 1000;
    const bitsPerSecond = (bytes * 8) / seconds;
    this.fast.sample(seconds, bitsPerSecond);
    this.slow.sample(seconds, bitsPerSecond);
  }

  /** Bits per second, or null before the first usable sample. */
  estimate(): number | null {
    if (this.fast.weight === 0) return null;
    return Math.min(this.fast.value(), this.slow.value());
  }
}

export interface AbrInput {
  /** Bandwidths in bits per second, sorted from lowest to highest. */
  bandwidths: readonly number[];
  current: number;
  estimate: number | null;
  /** Seconds buffered ahead of the playhead. */
  bufferAhead: number;
  now: number;
  lastSwitchAt: number;
}

export interface AbrConfig {
  /** Only use this fraction of the estimate, as headroom. */
  safety: number;
  /** Buffer needed before switching up, in seconds. */
  upBuffer: number;
  /** Minimum time between up-switches, in milliseconds. */
  upCooldown: number;
  /** Below this buffer, drop straight to the lowest rendition. */
  panicBuffer: number;
}

export const DEFAULT_ABR: AbrConfig = {
  safety: 0.8,
  upBuffer: 10,
  upCooldown: 8000,
  panicBuffer: 2,
};

export interface AbrDecision {
  index: number;
  reason: string;
}

export function chooseVariant(input: AbrInput, config: AbrConfig = DEFAULT_ABR): AbrDecision {
  const { bandwidths, current, estimate, bufferAhead } = input;
  if (estimate === null) return { index: current, reason: 'no throughput estimate yet' };

  let ideal = 0;
  bandwidths.forEach((bandwidth, i) => {
    if (bandwidth <= estimate * config.safety) ideal = i;
  });

  if (ideal < current) {
    if (bufferAhead < config.panicBuffer) {
      return { index: 0, reason: 'buffer nearly empty: lowest rendition' };
    }
    return { index: ideal, reason: 'throughput below current rendition' };
  }
  if (ideal > current) {
    if (bufferAhead < config.upBuffer) {
      return { index: current, reason: 'waiting for buffer before switching up' };
    }
    if (input.now - input.lastSwitchAt < config.upCooldown) {
      return { index: current, reason: 'too soon after last switch' };
    }
    // One step at a time: a single fast download should not jump to the top.
    return { index: current + 1, reason: 'throughput allows a higher rendition' };
  }
  return { index: current, reason: 'current rendition fits' };
}

/** Starting rendition: the highest that fits a conservative default estimate. */
export function initialVariant(bandwidths: readonly number[], assumedBps = 2_000_000): number {
  let index = 0;
  bandwidths.forEach((bandwidth, i) => {
    if (bandwidth <= assumedBps) index = i;
  });
  return index;
}
