import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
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

const ALLOWED_OPERATIONS = new Set(['resize', 'grayscale', 'watermark']);
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: JSON_LIMIT }));

fs.mkdirSync(STORAGE_PATH, { recursive: true });
app.use('/files', express.static(STORAGE_PATH, { maxAge: '1d', immutable: true }));

const redis = new Redis({
  host: REDIS_HOST,
  port: REDIS_PORT,
  password: REDIS_PASSWORD,
});
const prisma = new PrismaClient();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      cb(new Error('Unsupported file type. Only JPEG, PNG, and WebP images are allowed.'));
      return;
    }
    cb(null, true);
  },
});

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
    const operation: string = String(req.body.operation || DEFAULT_OPERATION).toLowerCase();
    if (!ALLOWED_OPERATIONS.has(operation)) {
      res.status(400).json({ error: `Invalid operation. Allowed: resize, grayscale, watermark` });
      return;
    }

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
    res.status(500).json({ error: 'Failed to enqueue image processing job' });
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
  } catch {
    res.status(500).json({ error: 'Failed to retrieve job status' });
  }
});

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof multer.MulterError || err?.message?.includes('Unsupported file type')) {
    res.status(400).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: 'Internal server error' });
});

const server = app.listen(PORT, () => {
  console.log(`Service X (Gateway) running on port ${PORT}`);
});

const shutdown = async () => {
  server.close();
  await redis.quit().catch(() => {});
  await prisma.$disconnect().catch(() => {});
  process.exit(0);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
