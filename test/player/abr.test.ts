import { describe, expect, it } from 'vitest';
import {
  ThroughputEstimator,
  chooseVariant,
  initialVariant,
  type AbrInput,
} from '../../src/player/abr.ts';

const MBPS = 1_000_000;

describe('ThroughputEstimator', () => {
  it('has no estimate before samples', () => {
    expect(new ThroughputEstimator().estimate()).toBeNull();
  });

  it('measures a steady connection accurately', () => {
    const estimator = new ThroughputEstimator();
    for (let i = 0; i < 5; i++) estimator.sample(1_250_000, 1000); // 10 Mbps
    expect(estimator.estimate()).toBeCloseTo(10 * MBPS, -3);
  });

  it('is accurate after a single sample (bias correction)', () => {
    const estimator = new ThroughputEstimator();
    estimator.sample(500_000, 1000); // 4 Mbps
    expect(estimator.estimate()).toBeCloseTo(4 * MBPS, -3);
  });

  it('reacts quickly to a drop', () => {
    const estimator = new ThroughputEstimator();
    for (let i = 0; i < 10; i++) estimator.sample(1_250_000, 1000); // 10 Mbps
    estimator.sample(125_000, 1000); // 1 Mbps for one second
    estimator.sample(125_000, 1000);
    expect(estimator.estimate()).toBeLessThan(7 * MBPS);
  });

  it('is not inflated by one fast download', () => {
    const estimator = new ThroughputEstimator();
    for (let i = 0; i < 10; i++) estimator.sample(250_000, 1000); // 2 Mbps
    estimator.sample(2_500_000, 1000); // 20 Mbps once
    expect(estimator.estimate()).toBeLessThan(5 * MBPS);
  });

  it('ignores tiny downloads, which measure latency rather than bandwidth', () => {
    const estimator = new ThroughputEstimator();
    estimator.sample(2_000, 1);
    expect(estimator.estimate()).toBeNull();
  });
});

describe('chooseVariant', () => {
  const bandwidths = [0.5 * MBPS, 1 * MBPS, 2.5 * MBPS, 5 * MBPS];
  const base: AbrInput = {
    bandwidths,
    current: 1,
    estimate: null,
    bufferAhead: 20,
    now: 100_000,
    lastSwitchAt: 0,
  };

  it('keeps the current rendition without an estimate', () => {
    expect(chooseVariant(base).index).toBe(1);
  });

  it('switches down at once when throughput falls', () => {
    expect(chooseVariant({ ...base, current: 3, estimate: 1.5 * MBPS }).index).toBe(1);
  });

  it('drops to the lowest rendition when the buffer is nearly empty', () => {
    const decision = chooseVariant({ ...base, current: 3, estimate: 3 * MBPS, bufferAhead: 1 });
    expect(decision.index).toBe(0);
  });

  it('switches up one step when the buffer is healthy', () => {
    expect(chooseVariant({ ...base, current: 0, estimate: 20 * MBPS }).index).toBe(1);
  });

  it('waits for buffer before switching up', () => {
    const decision = chooseVariant({ ...base, current: 0, estimate: 20 * MBPS, bufferAhead: 4 });
    expect(decision.index).toBe(0);
    expect(decision.reason).toMatch(/buffer/);
  });

  it('waits after a recent switch before switching up again', () => {
    const decision = chooseVariant({
      ...base,
      current: 0,
      estimate: 20 * MBPS,
      lastSwitchAt: base.now - 2000,
    });
    expect(decision.index).toBe(0);
  });

  it('keeps headroom: 2.5 Mbps needs more than 2.5 Mbps of throughput', () => {
    expect(chooseVariant({ ...base, current: 2, estimate: 2.6 * MBPS }).index).toBe(1);
    expect(chooseVariant({ ...base, current: 2, estimate: 3.2 * MBPS }).index).toBe(2);
  });

  it('a scripted session: fast start, congestion, recovery', () => {
    const estimator = new ThroughputEstimator();
    let current = initialVariant(bandwidths);
    let lastSwitchAt = 0;
    const history: number[] = [];
    // [throughput Mbps, buffer seconds] per segment, at 6 s per segment.
    const script: Array<[number, number]> = [
      [10, 6],
      [10, 12],
      [10, 18],
      [10, 24],
      [10, 30],
      [0.8, 24],
      [0.8, 18],
      [0.8, 12],
      [10, 14],
      [10, 20],
      [10, 26],
      [10, 30],
      [10, 30],
    ];
    script.forEach(([mbps, bufferAhead], i) => {
      const seconds = 2;
      estimator.sample((mbps * MBPS * seconds) / 8, seconds * 1000);
      const now = i * 6000;
      const decision = chooseVariant({
        bandwidths,
        current,
        estimate: estimator.estimate(),
        bufferAhead,
        now,
        lastSwitchAt,
      });
      if (decision.index !== current) lastSwitchAt = now;
      current = decision.index;
      history.push(current);
    });
    // Starts at 1 Mbps; climbs one step per cooldown once the buffer allows.
    expect(history.slice(0, 5)).toEqual([1, 1, 2, 2, 3]);
    expect(Math.min(...history.slice(5, 8))).toBeLessThanOrEqual(1); // backs off under congestion
    expect(history[history.length - 1]).toBe(3); // and recovers
  });
});

describe('initialVariant', () => {
  it('starts at the highest rendition under the assumed bandwidth', () => {
    expect(initialVariant([0.5 * MBPS, 1 * MBPS, 2.5 * MBPS])).toBe(1);
    expect(initialVariant([3 * MBPS, 5 * MBPS])).toBe(0);
  });
});
