import { type INestApplication, ValidationPipe } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import {
  applyRuntimeDefaults,
  ProblemDetailsFilter,
  problemValidationExceptionFactory,
} from "@nexusofconstructs/http";
import { setupOpenApi } from "@nexusofconstructs/http/swagger";
import * as bodyParser from "body-parser";
import type { Request, Response, NextFunction } from "express";

// Prisma maps size_bytes to BigInt; JSON.stringify doesn't handle BigInt natively.
// Serializing as a string preserves precision for very large files (> 2^53 bytes).
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function (
  this: bigint,
): string {
  return this.toString();
};

/**
 * Everything main.ts sets up on the app besides listening, so the e2e tests
 * run against the same pipeline as production. The app must be created with
 * `{ bodyParser: false }`: the JSON parser is registered here instead.
 */
export function configureApp(app: INestApplication): void {
  applyRuntimeDefaults(app);
  // Re-enable JSON body parsing for all routes except POST /uploads, so the
  // raw upload endpoint can stream the request body directly to MinIO without
  // buffering it in memory. The path seen here is after Traefik's
  // strip-api-service middleware removes the /api/files prefix.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method === "POST" && req.path === "/uploads") return next();
    bodyParser.json({ limit: "1mb" })(req, res, next);
  });

  app.useGlobalFilters(new ProblemDetailsFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      exceptionFactory: problemValidationExceptionFactory,
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle("nexus-files API")
    .setDescription(
      "File storage service — folder/file management with signed upload/download",
    )
    .setVersion("1.0")
    .addServer("/api/files")
    .build();
  setupOpenApi(app, SwaggerModule.createDocument(app, swaggerConfig));
}
