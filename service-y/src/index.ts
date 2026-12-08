import 'dotenv/config';
import express, { Request, Response } from 'express';
import Redis from 'ioredis';
import sharp from 'sharp';
import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';

const PORT = Number(process.env.PORT) || 3001;
const REDIS_HOST = process.env.REDIS_HOST || 'redis-svc';
const REDIS_PORT = Number(process.env.REDIS_PORT) || 6379;
const REDIS_PASSWORD = process.env.REDIS_PASSWORD || undefined;
const REDIS_QUEUE_NAME = process.env.REDIS_QUEUE_NAME || 'image_queue';
const STORAGE_PATH = process.env.STORAGE_PATH || '/data/processed';
const RESIZE_WIDTH = Number(process.env.RESIZE_WIDTH) || 800;

fs.mkdirSync(STORAGE_PATH, { recursive: true });

// Separate Redis clients: BRPOP blocks its socket, so /ready uses a dedicated client
const workerRedis = new Redis({
  host: REDIS_HOST,
  port: REDIS_PORT,
  password: REDIS_PASSWORD,
});
const healthRedis = new Redis({
  host: REDIS_HOST,
  port: REDIS_PORT,
  password: REDIS_PASSWORD,
});
const prisma = new PrismaClient();

interface QueuePayload {
  jobId: string;
  operation: string;
  imageBase64: string;
}

async function processJob(payload: QueuePayload): Promise<void> {
  const { jobId, operation, imageBase64 } = payload;
  const startTime = Date.now();

  try {
    await prisma.job.update({
      where: { id: jobId },
      data: { status: 'processing' },
    });

    const inputBuffer = Buffer.from(imageBase64, 'base64');
    let transformer = sharp(inputBuffer);
    let extension = 'png';

    switch (operation.toLowerCase()) {
      case 'grayscale':
        transformer = transformer.grayscale();
        break;
      case 'webp':
        transformer = transformer.webp({ quality: 80 });
        extension = 'webp';
        break;
      case 'rotate':
        transformer = transformer.rotate(90);
        break;
      case 'resize':
      default:
        transformer = transformer.resize({ width: RESIZE_WIDTH, withoutEnlargement: true });
        break;
    }

    const fileName = `${jobId}.${extension}`;
    const outputFilePath = path.join(STORAGE_PATH, fileName);
    await transformer.toFile(outputFilePath);

    const durationSec = Number(((Date.now() - startTime) / 1000).toFixed(3));

    await prisma.job.update({
      where: { id: jobId },
      data: {
        status: 'completed',
        resultUrl: `/files/${fileName}`,
        durationSec,
      },
    });

    console.log(`[Worker] Completed job ${jobId} (${operation}) in ${durationSec}s`);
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
    await healthRedis.ping();
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).send('READY');
  } catch {
    res.status(500).send('NOT READY');
  }
});

app.listen(PORT, () => {
  console.log(`Service Y (Worker) health server running on port ${PORT}`);
  startWorkerLoop();
});
