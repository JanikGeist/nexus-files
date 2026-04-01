import type { Readable } from 'stream';

export interface UploadParams {
  objectKey: string;
  stream: Readable;
  contentType: string;
  sizeBytes: number;
}

export interface DownloadParams {
  objectKey: string;
  range?: string;
}

export interface DownloadResult {
  stream: Readable;
  contentType: string;
  sizeBytes: bigint;
  statusCode: number;
  contentRange?: string;
}

export interface ObjectInfo {
  sizeBytes: number;
  etag: string;
  contentType: string;
}

export interface StorageAdapter {
  upload(params: UploadParams): Promise<void>;
  download(params: DownloadParams): Promise<DownloadResult>;
  headObject(params: { objectKey: string }): Promise<ObjectInfo | null>;
  deleteObject(params: { objectKey: string }): Promise<void>;
}

export const STORAGE_ADAPTER = Symbol('STORAGE_ADAPTER');
