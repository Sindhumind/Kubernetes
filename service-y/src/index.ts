import 'dotenv/config';
import express, { Request, Response } from 'express';
import Redis from 'ioredis';
import sharp from 'sharp';
import { PrismaClient } from '@prisma/client';
import client from 'prom-client';
import fs from 'fs';
import path from 'path';

const PORT = Number(process.env.PORT) || 3001;
const REDIS_HOST = process.env.REDIS_HOST || 'redis-svc';
const REDIS_PORT = Number(process.env.REDIS_PORT) || 6379;
const REDIS_PASSWORD = process.env.REDIS_PASSWORD || undefined;
const REDIS_QUEUE_NAME = process.env.REDIS_QUEUE_NAME || 'image_queue';
const STORAGE_PATH = process.env.STORAGE_PATH || '/data/processed';
const RESIZE_WIDTH = Number(process.env.RESIZE_WIDTH) || 256;
const RESIZE_HEIGHT = Number(process.env.RESIZE_HEIGHT) || 256;

fs.mkdirSync(STORAGE_PATH, { recursive: true });

// Separate Redis clients: BRPOP blocks its socket, so /ready and /metrics use a dedicated client
const workerRedis = new Redis({
  host: REDIS_HOST,
  port: REDIS_PORT,
  password: REDIS_PASSWORD,
});
const helperRedis = new Redis({
  host: REDIS_HOST,
  port: REDIS_PORT,
  password: REDIS_PASSWORD,
});
const prisma = new PrismaClient();

// Prometheus Metrics Setup
const register = new client.Registry();
client.collectDefaultMetrics({ register });

const imagesProcessedTotal = new client.Counter({
  name: 'images_processed_total',
  help: 'Total number of images processed by operation and status',
  labelNames: ['operation', 'status'],
  registers: [register],
});

const processingTimeSeconds = new client.Histogram({
  name: 'processing_time_seconds',
  help: 'Image processing duration in seconds',
  labelNames: ['operation'],
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register],
});

const queueBacklogGauge = new client.Gauge({
  name: 'queue_backlog',
  help: 'Current number of jobs waiting in the Redis queue',
  registers: [register],
});

interface QueuePayload {
  jobId: string;
  operation: string;
  imageBase64: string;
}

function createWatermarkSvg(width: number, height: number): Buffer {
  const fontSize = Math.max(16, Math.floor(width / 10));
  const svg = `
    <svg width="${width}" height="${height}">
      <style>
        .watermark {
          fill: rgba(255, 255, 255, 0.75);
          stroke: rgba(0, 0, 0, 0.6);
          stroke-width: 1px;
          font-size: ${fontSize}px;
          font-family: sans-serif;
          font-weight: bold;
        }
      </style>
      <text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" class="watermark">K8s Demo</text>
    </svg>
  `;
  return Buffer.from(svg);
}

async function processJob(payload: QueuePayload): Promise<void> {
  const { jobId, operation, imageBase64 } = payload;
  const op = operation.toLowerCase();
  const startTime = Date.now();

  try {
    await prisma.job.update({
      where: { id: jobId },
      data: { status: 'processing' },
    });

    const inputBuffer = Buffer.from(imageBase64, 'base64');
    let transformer = sharp(inputBuffer);
    let extension = 'png';

    switch (op) {
      case 'grayscale':
        transformer = transformer.grayscale();
        break;
      case 'watermark': {
        const meta = await sharp(inputBuffer).metadata();
        const w = Math.max(meta.width || 256, 120);
        const h = Math.max(meta.height || 256, 60);
        transformer = transformer
          .resize(w, h)
          .composite([{ input: createWatermarkSvg(w, h), gravity: 'center' }]);
        break;
      }
      case 'webp':
        transformer = transformer.webp({ quality: 80 });
        extension = 'webp';
        break;
      case 'rotate':
        transformer = transformer.rotate(90);
        break;
      case 'resize':
      default:
        transformer = transformer.resize(RESIZE_WIDTH, RESIZE_HEIGHT, { fit: 'cover' });
        break;
    }

    const fileName = `${jobId}.${extension}`;
    const outputFilePath = path.join(STORAGE_PATH, fileName);
    await transformer.toFile(outputFilePath);

    const durationSec = Number(((Date.now() - startTime) / 1000).toFixed(3));
    const resultUrl = `/files/${fileName}`;

    await prisma.job.update({
      where: { id: jobId },
      data: {
        status: 'completed',
        resultUrl,
        durationSec,
      },
    });

    // Publish status/result path to Redis pub/sub channel
    await helperRedis.publish(
      'job_results',
      JSON.stringify({ jobId, operation: op, status: 'completed', resultUrl, durationSec })
    );

    imagesProcessedTotal.inc({ operation: op, status: 'completed' });
    processingTimeSeconds.observe({ operation: op }, durationSec);

    console.log(`[Worker] Completed job ${jobId} (${op}) in ${durationSec}s`);
  } catch (err: any) {
    const durationSec = Number(((Date.now() - startTime) / 1000).toFixed(3));
    console.error(`[Worker] Failed job ${jobId}:`, err.message);

    await prisma.job.update({
      where: { id: jobId },
      data: {
        status: 'failed',
        error: err.message,
        durationSec,
      },
    }).catch(() => {});

    await helperRedis.publish(
      'job_results',
      JSON.stringify({ jobId, operation: op, status: 'failed', error: err.message, durationSec })
    ).catch(() => {});

    imagesProcessedTotal.inc({ operation: op, status: 'failed' });
    processingTimeSeconds.observe({ operation: op }, durationSec);
  }
}

async function startWorkerLoop(): Promise<void> {
  console.log(`[Worker] Listening on Redis queue: ${REDIS_QUEUE_NAME}`);
  while (true) {
    try {
      const result = await workerRedis.brpop(REDIS_QUEUE_NAME, 5);
      if (result) {
        const [, rawPayload] = result;
        const payload: QueuePayload = JSON.parse(rawPayload);
        await processJob(payload);
      }
    } catch (err: any) {
      console.error('[Worker] Queue error:', err.message);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

const app = express();

app.get('/health', (_req: Request, res: Response) => {
  res.status(200).send('OK');
});

app.get('/ready', async (_req: Request, res: Response) => {
  try {
    await helperRedis.ping();
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).send('READY');
  } catch {
    res.status(500).send('NOT READY');
  }
});

app.get('/metrics', async (_req: Request, res: Response) => {
  try {
    const backlog = await helperRedis.llen(REDIS_QUEUE_NAME);
    queueBacklogGauge.set(backlog);
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  } catch (err: any) {
    res.status(500).send(err.message);
  }
});

app.listen(PORT, () => {
  console.log(`Service Y (Worker) running on port ${PORT}`);
  startWorkerLoop();
});
