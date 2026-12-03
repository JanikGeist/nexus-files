import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import {
  S3Client,
  HeadObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import type { Readable } from "stream";
import {
  ObjectNotFoundError,
  type StorageAdapter,
  type UploadParams,
  type DownloadParams,
  type DownloadResult,
  type ObjectInfo,
} from "../storage.interface";

/** S3 `DeleteObjects` takes at most this many keys per call. */
const DELETE_OBJECTS_MAX_KEYS = 1000;

@Injectable()
export class MinioAdapter implements StorageAdapter, OnModuleInit {
  private readonly logger = new Logger(MinioAdapter.name);
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor() {
    const endpoint = process.env["MINIO_ENDPOINT"] ?? "minio";
    const port = parseInt(process.env["MINIO_PORT"] ?? "9000", 10);
    const useSsl = process.env["MINIO_USE_SSL"] === "true";
    const accessKey = process.env["MINIO_ACCESS_KEY"] ?? "";
    const secretKey = process.env["MINIO_SECRET_KEY"] ?? "";

    this.bucket = process.env["MINIO_BUCKET"] ?? "nexus-files";

    // Gallery views fetch many objects in parallel; the SDK's default pool of
    // 50 sockets is easily saturated. Raise the cap and keep connections alive
    // for reuse. Only connectionTimeout is set — socket/request idle timeouts
    // are left disabled so slow large downloads (client backpressure) are not
    // torn down mid-transfer.
    const maxSockets = parseInt(process.env["MINIO_MAX_SOCKETS"] ?? "256", 10);

    this.client = new S3Client({
      region: "us-east-1",
      credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED" as const,
      responseChecksumValidation: "WHEN_REQUIRED" as const,
      endpoint: `${useSsl ? "https" : "http"}://${endpoint}:${port}`,
      requestHandler: {
        connectionTimeout: 5000,
        httpAgent: { keepAlive: true, maxSockets },
        httpsAgent: { keepAlive: true, maxSockets },
      },
    });
  }

  async onModuleInit() {
    await this.ensureBucketExists();
  }

  async upload(params: UploadParams): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: params.objectKey,
        Body: params.stream,
        ContentType: params.contentType,
        // ContentLength is required — omitting it causes the SDK to buffer
        // the entire stream to determine size before sending.
        ContentLength: params.sizeBytes,
      }),
      params.signal ? { abortSignal: params.signal } : {},
    );
  }

  async download(params: DownloadParams): Promise<DownloadResult> {
    let resp;
    try {
      resp = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: params.objectKey,
          ...(params.range ? { Range: params.range } : {}),
        }),
      );
    } catch (err: unknown) {
      if (isNoSuchKey(err)) {
        throw new ObjectNotFoundError(params.objectKey);
      }
      throw err;
    }

    return {
      stream: resp.Body as unknown as Readable,
      contentType: resp.ContentType ?? "application/octet-stream",
      sizeBytes: BigInt(resp.ContentLength ?? 0),
      statusCode: params.range ? 206 : 200,
      ...(resp.ContentRange ? { contentRange: resp.ContentRange } : {}),
    };
  }

  async headObject(params: { objectKey: string }): Promise<ObjectInfo | null> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: params.objectKey }),
      );
      return {
        sizeBytes: result.ContentLength ?? 0,
        etag: result.ETag ?? "",
        contentType: result.ContentType ?? "",
      };
    } catch (err: unknown) {
      if (isS3NotFound(err)) return null;
      throw err;
    }
  }

  async deleteObject(params: { objectKey: string }): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: params.objectKey }),
    );
  }

  async deleteObjects(objectKeys: string[]): Promise<string[]> {
    const failed: string[] = [];
    for (let i = 0; i < objectKeys.length; i += DELETE_OBJECTS_MAX_KEYS) {
      const chunk = objectKeys.slice(i, i + DELETE_OBJECTS_MAX_KEYS);
      const result = await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          // Quiet: the response lists only the keys that failed.
          Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
        }),
      );
      for (const error of result.Errors ?? []) {
        // S3 counts a missing key as deleted; tolerate backends that don't.
        if (error.Key && error.Code !== "NoSuchKey") failed.push(error.Key);
      }
    }
    return failed;
  }

  private async ensureBucketExists(): Promise<void> {
    let created = false;
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch (err: unknown) {
      if (isS3NotFound(err)) {
        await this.client.send(
          new CreateBucketCommand({ Bucket: this.bucket }),
        );
        this.logger.log(`Created bucket: ${this.bucket}`);
        created = true;
      } else {
        this.logger.warn(
          `Could not verify bucket "${this.bucket}": ${String(err)}`,
        );
        return;
      }
    }

    if (created) {
      try {
        const privatePolicy = JSON.stringify({
          Version: "2012-10-17",
          Statement: [],
        });
        await this.client.send(
          new PutBucketPolicyCommand({
            Bucket: this.bucket,
            Policy: privatePolicy,
          }),
        );
        this.logger.log(`Applied private bucket policy to: ${this.bucket}`);
      } catch (err: unknown) {
        this.logger.warn(
          `Could not set bucket policy for "${this.bucket}": ${String(err)}`,
        );
      }
    }
  }
}

function isS3NotFound(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    ("$metadata" in err
      ? (err as { $metadata: { httpStatusCode?: number } }).$metadata
          .httpStatusCode === 404
      : ("name" in err && (err as { name: string }).name === "NotFound") ||
        ("name" in err && (err as { name: string }).name === "NoSuchBucket"))
  );
}

function isNoSuchKey(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name: string }).name === "NoSuchKey"
  );
}
