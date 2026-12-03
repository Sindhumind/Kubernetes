import 'dotenv/config';
import express, { Request, Response } from 'express';
import Redis from 'ioredis';
import multer from 'multer';
import { PrismaClient } from '@prisma/client';
import fs from 'fs';

const PORT = Number(process.env.PORT) || 3000;
const JSON_LIMIT = process.env.JSON_LIMIT || '10mb';
const REDIS_HOST = process.env.REDIS_HOST || 'redis-svc';
const REDIS_PORT = Number(process.env.REDIS_PORT) || 6379;
const REDIS_PASSWORD = process.env.REDIS_PASSWORD || undefined;
const REDIS_QUEUE_NAME = process.env.REDIS_QUEUE_NAME || 'image_queue';
const STORAGE_PATH = process.env.STORAGE_PATH || '/data/processed';
const DEFAULT_OPERATION = process.env.DEFAULT_OPERATION || 'resize';

const app = express();
app.use(express.json({ limit: JSON_LIMIT }));

fs.mkdirSync(STORAGE_PATH, { recursive: true });
app.use('/files', express.static(STORAGE_PATH));

const redis = new Redis({
  host: REDIS_HOST,
  port: REDIS_PORT,
  password: REDIS_PASSWORD,
});
const prisma = new PrismaClient();
const upload = multer({ storage: multer.memoryStorage() });

app.get('/health', (_req: Request, res: Response) => {
  res.status(200).send('OK');
});

app.get('/ready', async (_req: Request, res: Response) => {
  try {
    await redis.ping();
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).send('READY');
  } catch {
    res.status(500).send('NOT READY');
  }
});

app.post('/upload', upload.single('image'), async (req: Request, res: Response) => {
  try {
    const operation: string = req.body.operation || DEFAULT_OPERATION;
    let imageBase64 = '';

    if (req.file) {
      imageBase64 = req.file.buffer.toString('base64');
    } else if (req.body.image) {
      imageBase64 = String(req.body.image).replace(/^data:image\/\w+;base64,/, '');
    } else {
      res.status(400).json({ error: 'No image provided' });
      return;
    }

    const job = await prisma.job.create({
      data: { operation, status: 'pending' },
    });

    const payload = JSON.stringify({
      jobId: job.id,
      operation,
      imageBase64,
    });
    await redis.lpush(REDIS_QUEUE_NAME, payload);

    res.status(202).json({ jobId: job.id, status: job.status });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/status/:id', async (req: Request, res: Response) => {
  try {
    const job = await prisma.job.findUnique({
      where: { id: String(req.params.id) },
    });

    if (!job) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }

    res.json({
      jobId: job.id,
      operation: job.operation,
      status: job.status,
      resultUrl: job.resultUrl,
      durationSec: job.durationSec,
      error: job.error,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Service X (Gateway) running on port ${PORT}`);
});
