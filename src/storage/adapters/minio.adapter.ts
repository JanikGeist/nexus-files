import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  S3Client,
  HeadObjectCommand,
  DeleteObjectCommand,
  CreateBucketCommand,
  HeadBucketCommand,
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
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly publicUrl: string;

  constructor() {
    const endpoint = process.env['MINIO_ENDPOINT'] ?? 'minio';
    const port = parseInt(process.env['MINIO_PORT'] ?? '9000', 10);
    const useSsl = process.env['MINIO_USE_SSL'] === 'true';
    const accessKey = process.env['MINIO_ACCESS_KEY'] ?? '';
    const secretKey = process.env['MINIO_SECRET_KEY'] ?? '';

    this.bucket = process.env['MINIO_BUCKET'] ?? 'nexus-files';
    this.publicUrl = (process.env['MINIO_PUBLIC_URL'] ?? `http://${endpoint}:${port}`).replace(
      /\/$/,
      '',
    );

    this.client = new S3Client({
      endpoint: `${useSsl ? 'https' : 'http'}://${endpoint}:${port}`,
      region: 'us-east-1',
      credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
      forcePathStyle: true,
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

    const internalUrl = await getSignedUrl(this.client, command, {
      expiresIn: params.ttlSeconds,
    });

    const uploadUrl = this.rewriteToPublicUrl(internalUrl);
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

    const internalUrl = await getSignedUrl(this.client, command, {
      expiresIn: params.ttlSeconds,
    });

    const downloadUrl = this.rewriteToPublicUrl(internalUrl);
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
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch (err: unknown) {
      if (isS3NotFound(err)) {
        await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
        this.logger.log(`Created bucket: ${this.bucket}`);
      } else {
        this.logger.warn(`Could not verify bucket "${this.bucket}": ${String(err)}`);
      }
    }
  }

  /**
   * Rewrites the internal MinIO URL to the public Traefik-routed URL.
   * The AWS SDK generates presigned URLs using the internal endpoint; clients
   * need to reach MinIO via the public domain.
   */
  private rewriteToPublicUrl(internalUrl: string): string {
    const url = new URL(internalUrl);
    const publicBase = new URL(this.publicUrl);
    url.protocol = publicBase.protocol;
    url.hostname = publicBase.hostname;
    url.port = publicBase.port;
    // Strip bucket path prefix (path-style: /<bucket>/...) if public URL is virtual-hosted
    // For path-style (MinIO default) the path is already /<bucket>/key
    return url.toString();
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
