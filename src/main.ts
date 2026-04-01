import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import * as bodyParser from 'body-parser';
import type { Request, Response, NextFunction } from 'express';
import { AppModule } from './app.module';

// Prisma maps size_bytes to BigInt; JSON.stringify doesn't handle BigInt natively.
// Serializing as a string preserves precision for very large files (> 2^53 bytes).
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function (
  this: bigint,
): string {
  return this.toString();
};

async function bootstrap() {
  // Disable the default body parser so the raw upload endpoint can stream
  // the request body directly to MinIO without buffering it in memory.
  const app = await NestFactory.create(AppModule, { bodyParser: false });

  // Re-enable JSON body parsing for all routes except POST /uploads.
  // The path seen here is after Traefik's strip-api-service middleware removes
  // the /api/files prefix, so the raw upload route appears as /uploads.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'POST' && req.path === '/uploads') return next();
    bodyParser.json({ limit: '1mb' })(req, res, next);
  });

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  await app.listen(process.env['PORT'] ?? 3000);
}

bootstrap();
