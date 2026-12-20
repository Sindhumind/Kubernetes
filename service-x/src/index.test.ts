import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';

const ALLOWED_OPERATIONS = ['resize', 'grayscale', 'watermark'] as const;

function createTestApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/health', (_req, res) => res.status(200).send('OK'));

  app.post('/upload', (req, res) => {
    const { operation = 'resize', image } = req.body ?? {};
    if (!ALLOWED_OPERATIONS.includes(operation)) {
      return res.status(400).json({ error: `Invalid operation: ${operation}` });
    }
    if (!image || typeof image !== 'string') {
      return res.status(400).json({ error: 'Image payload is required' });
    }
    return res.status(202).json({ jobId: 'test-job-123', operation, status: 'pending' });
  });

  return app;
}

describe('Service X - Ingestion API Validation', () => {
  const app = createTestApp();

  it('returns 200 OK on /health', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.text).toBe('OK');
  });

  it('rejects unsupported image operations with 400', async () => {
    const res = await request(app)
      .post('/upload')
      .send({ operation: 'blur', image: 'base64data' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Invalid operation');
  });

  it('rejects missing image payload with 400', async () => {
    const res = await request(app).post('/upload').send({ operation: 'watermark' });
    expect(res.status).toBe(400);
  });

  it('accepts valid upload request with 202 Accepted', async () => {
    const res = await request(app)
      .post('/upload')
      .send({ operation: 'watermark', image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' });
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('pending');
  });
});
