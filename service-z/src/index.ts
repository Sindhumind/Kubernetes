import 'dotenv/config';
import express, { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import client from 'prom-client';

const PORT = Number(process.env.PORT) || 3002;
const prisma = new PrismaClient();

// Prometheus Metrics Setup
const register = new client.Registry();
client.collectDefaultMetrics({ register });

const uploadsTotalGauge = new client.Gauge({
  name: 'uploads_total',
  help: 'Total number of completed image uploads processed',
  registers: [register],
});

const uploadsFailedTotalGauge = new client.Gauge({
  name: 'uploads_failed_total',
  help: 'Total number of failed image uploads',
  registers: [register],
});

const avgProcessingTimeGauge = new client.Gauge({
  name: 'avg_processing_time_seconds',
  help: 'Overall average image processing time in seconds',
  registers: [register],
});

const operationErrorsGauge = new client.Gauge({
  name: 'operation_errors_total',
  help: 'Failed uploads count per operation type',
  labelNames: ['operation'],
  registers: [register],
});

const operationAvgLatencyGauge = new client.Gauge({
  name: 'operation_avg_processing_time_seconds',
  help: 'Average processing latency in seconds per operation type',
  labelNames: ['operation'],
  registers: [register],
});

async function computeAnalytics() {
  const [completedCount, failedCount, avgAll, grouped] = await Promise.all([
    prisma.job.count({ where: { status: 'completed' } }),
    prisma.job.count({ where: { status: 'failed' } }),
    prisma.job.aggregate({
      where: { status: 'completed', durationSec: { not: null } },
      _avg: { durationSec: true },
    }),
    prisma.job.groupBy({
      by: ['operation', 'status'],
      _count: { _all: true },
      _avg: { durationSec: true },
    }),
  ]);

  const errorsByOperation: Record<string, number> = {
    resize: 0,
    grayscale: 0,
    watermark: 0,
  };

  const avgLatencyByOperation: Record<string, number> = {
    resize: 0,
    grayscale: 0,
    watermark: 0,
  };

  for (const row of grouped) {
    const op = row.operation.toLowerCase();
    if (row.status === 'failed') {
      errorsByOperation[op] = (errorsByOperation[op] || 0) + row._count._all;
    } else if (row.status === 'completed') {
      avgLatencyByOperation[op] = Number((row._avg.durationSec ?? 0).toFixed(4));
    }
  }

  const avgProcessingTimeSec = Number((avgAll._avg.durationSec ?? 0).toFixed(4));

  return {
    totalUploadsProcessed: completedCount,
    totalFailed: failedCount,
    avgProcessingTimeSec,
    errorsByOperation,
    avgLatencyByOperation,
  };
}

const app = express();

app.get('/health', (_req: Request, res: Response) => {
  res.status(200).send('OK');
});

app.get('/ready', async (_req: Request, res: Response) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).send('READY');
  } catch {
    res.status(500).send('NOT READY');
  }
});

app.get('/analytics', async (_req: Request, res: Response) => {
  try {
    const stats = await computeAnalytics();
    res.json(stats);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/metrics', async (_req: Request, res: Response) => {
  try {
    const stats = await computeAnalytics();
    uploadsTotalGauge.set(stats.totalUploadsProcessed);
    uploadsFailedTotalGauge.set(stats.totalFailed);
    avgProcessingTimeGauge.set(stats.avgProcessingTimeSec);

    for (const [op, count] of Object.entries(stats.errorsByOperation)) {
      operationErrorsGauge.set({ operation: op }, count);
    }
    for (const [op, avgSec] of Object.entries(stats.avgLatencyByOperation)) {
      operationAvgLatencyGauge.set({ operation: op }, avgSec);
    }

    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  } catch (err: any) {
    res.status(500).send(err.message);
  }
});

app.listen(PORT, () => {
  console.log(`Service Z (Analytics) running on port ${PORT}`);
});
