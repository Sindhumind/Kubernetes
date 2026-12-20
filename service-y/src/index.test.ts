import { describe, it, expect } from 'vitest';
import sharp from 'sharp';

describe('Service Y - Sharp Image Processing Pipeline', () => {
  it('resizes a valid PNG buffer to target width', async () => {
    const input = await sharp({
      create: { width: 200, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } },
    }).png().toBuffer();

    const output = await sharp(input).resize({ width: 100 }).png().toBuffer();
    const meta = await sharp(output).metadata();
    expect(meta.width).toBe(100);
    expect(meta.format).toBe('png');
  });

  it('converts an image buffer to grayscale', async () => {
    const input = await sharp({
      create: { width: 50, height: 50, channels: 3, background: { r: 10, g: 120, b: 240 } },
    }).png().toBuffer();

    const output = await sharp(input).grayscale().png().toBuffer();
    const meta = await sharp(output).metadata();
    expect(meta.width).toBe(50);
  });

  it('throws an error when given corrupted/non-image bytes', async () => {
    const invalidBuffer = Buffer.from('not-a-valid-image-file');
    await expect(sharp(invalidBuffer).metadata()).rejects.toThrow();
  });
});
