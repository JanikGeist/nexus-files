import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  S3Client,
  HeadObjectCommand,
  DeleteObjectCommand,
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketPolicyCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import type {
  StorageAdapter,
  SignedUploadResult,
  SignedDownloadResult,
  ObjectInfo,
} from '../storage.interface';

@Injectable()
export class MinioAdapter implements StorageAdapter, OnModuleInit {
  private readonly logger = new Logger(MinioAdapter.name);
  /** Used for all internal S3 API calls (headObject, deleteObject, bucket ops). */
  private readonly client: S3Client;
  /**
   * Used only for generating presigned URLs. Configured with the public endpoint
   * so the signed host matches the URL the browser uses. Operations client uses
   * the internal endpoint to avoid going through Traefik.
   */
  private readonly presignClient: S3Client;
  private readonly bucket: string;

  constructor() {
    const endpoint = process.env['MINIO_ENDPOINT'] ?? 'minio';
    const port = parseInt(process.env['MINIO_PORT'] ?? '9000', 10);
    const useSsl = process.env['MINIO_USE_SSL'] === 'true';
    const accessKey = process.env['MINIO_ACCESS_KEY'] ?? '';
    const secretKey = process.env['MINIO_SECRET_KEY'] ?? '';
    const publicUrl = (process.env['MINIO_PUBLIC_URL'] ?? `http://${endpoint}:${port}`).replace(
      /\/$/,
      '',
    );

    this.bucket = process.env['MINIO_BUCKET'] ?? 'nexus-files';

    const sharedConfig = {
      region: 'us-east-1',
      credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED' as const,
      responseChecksumValidation: 'WHEN_REQUIRED' as const,
    };

    this.client = new S3Client({
      ...sharedConfig,
      endpoint: `${useSsl ? 'https' : 'http'}://${endpoint}:${port}`,
    });

    // Presign client uses the public URL so the Host in the signature matches
    // what the browser sends when it PUTs/GETs via the presigned URL.
    this.presignClient = new S3Client({
      ...sharedConfig,
      endpoint: publicUrl,
    });
  }

  async onModuleInit() {
    await this.ensureBucketExists();
  }

  async createSignedUpload(params: {
    objectKey: string;
    contentType: string;
    maxSizeBytes: number;
    ttlSeconds: number;
  }): Promise<SignedUploadResult> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: params.objectKey,
      ContentType: params.contentType,
    });

    const uploadUrl = await getSignedUrl(this.presignClient, command, {
      expiresIn: params.ttlSeconds,
    });
    const expiresAt = new Date(Date.now() + params.ttlSeconds * 1000);

    return {
      uploadUrl,
      requiredHeaders: { 'Content-Type': params.contentType },
      objectKey: params.objectKey,
      expiresAt,
    };
  }

  async createSignedDownload(params: {
    objectKey: string;
    filename: string;
    ttlSeconds: number;
  }): Promise<SignedDownloadResult> {
    const encodedFilename = encodeURIComponent(params.filename);
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: params.objectKey,
      ResponseContentDisposition: `attachment; filename="${encodedFilename}"`,
    });

    const downloadUrl = await getSignedUrl(this.presignClient, command, {
      expiresIn: params.ttlSeconds,
    });
    const expiresAt = new Date(Date.now() + params.ttlSeconds * 1000);

    return { downloadUrl, expiresAt };
  }

  async headObject(params: { objectKey: string }): Promise<ObjectInfo | null> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: params.objectKey }),
      );
      return {
        sizeBytes: result.ContentLength ?? 0,
        etag: result.ETag ?? '',
        contentType: result.ContentType ?? '',
      };
    } catch (err: unknown) {
      if (isS3NotFound(err)) return null;
      throw err;
    }
  }

  async deleteObject(params: { objectKey: string }): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: params.objectKey }));
  }

  private async ensureBucketExists(): Promise<void> {
    let created = false;
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch (err: unknown) {
      if (isS3NotFound(err)) {
        await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
        this.logger.log(`Created bucket: ${this.bucket}`);
        created = true;
      } else {
        this.logger.warn(`Could not verify bucket "${this.bucket}": ${String(err)}`);
        return;
      }
    }

    // Apply a private bucket policy on creation. MinIO defaults to private buckets,
    // but an explicit empty policy locks that in — no public Allow statement can
    // accidentally be inherited. Presigned URLs are authenticated via HMAC and are
    // unaffected by this policy.
    if (created) {
      try {
        const privatePolicy = JSON.stringify({
          Version: '2012-10-17',
          Statement: [],
        });
        await this.client.send(
          new PutBucketPolicyCommand({ Bucket: this.bucket, Policy: privatePolicy }),
        );
        this.logger.log(`Applied private bucket policy to: ${this.bucket}`);
      } catch (err: unknown) {
        this.logger.warn(`Could not set bucket policy for "${this.bucket}": ${String(err)}`);
      }
    }
  }

}

function isS3NotFound(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    ('$metadata' in err
      ? (err as { $metadata: { httpStatusCode?: number } }).$metadata.httpStatusCode === 404
      : ('name' in err && (err as { name: string }).name === 'NotFound') ||
        ('name' in err && (err as { name: string }).name === 'NoSuchBucket'))
  );
}
