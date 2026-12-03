import type { Readable } from "stream";

export interface UploadParams {
  objectKey: string;
  stream: Readable;
  contentType: string;
  sizeBytes: number;
  /**
   * Aborts the upload (and tears down its storage-backend socket) when the
   * client disconnects mid-transfer, so a canceled/stalled upload does not
   * leak a connection from the SDK pool.
   */
  signal?: AbortSignal;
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
  /** Rejects with `ObjectNotFoundError` when the object does not exist. */
  download(params: DownloadParams): Promise<DownloadResult>;
  headObject(params: { objectKey: string }): Promise<ObjectInfo | null>;
  deleteObject(params: { objectKey: string }): Promise<void>;
  /**
   * Deletes many objects at once (any number; sent in calls of up to 1,000
   * keys). A key that doesn't exist counts as deleted. Resolves with the keys
   * that could not be deleted; rejects only when the backend is unreachable.
   */
  deleteObjects(objectKeys: string[]): Promise<string[]>;
}

/** Thrown by `StorageAdapter.download()` when the object does not exist. */
export class ObjectNotFoundError extends Error {
  constructor(readonly objectKey: string) {
    super(`Object not found: ${objectKey}`);
    this.name = "ObjectNotFoundError";
  }
}

export const STORAGE_ADAPTER = Symbol("STORAGE_ADAPTER");
