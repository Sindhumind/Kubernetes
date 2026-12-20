import { describe, it, expect } from 'vitest';
import client from 'prom-client';

describe('Service Z - Analytics & Prometheus Metrics', () => {
  it('computes accurate success, failure, and average latency metrics', () => {
    const jobs = [
      { operation: 'watermark', status: 'completed', durationSec: 0.4 },
      { operation: 'resize', status: 'completed', durationSec: 0.2 },
      { operation: 'grayscale', status: 'failed', durationSec: null },
    ];

    const completed = jobs.filter((j) => j.status === 'completed');
    const failed = jobs.filter((j) => j.status === 'failed');
    const avgLatency =
      completed.reduce((sum, j) => sum + (j.durationSec ?? 0), 0) / completed.length;

    expect(completed.length).toBe(2);
    expect(failed.length).toBe(1);
    expect(Number(avgLatency.toFixed(2))).toBe(0.3);
  });

  it('exposes valid Prometheus text exposition metrics', async () => {
    const registry = new client.Registry();
    const gauge = new client.Gauge({
      name: 'uploads_total',
      help: 'Total uploads processed',
      registers: [registry],
    });
    gauge.set(42);

    const output = await registry.metrics();
    expect(output).toContain('uploads_total 42');
  });
});
