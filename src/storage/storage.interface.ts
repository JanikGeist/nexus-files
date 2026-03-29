export interface SignedUploadResult {
  uploadUrl: string;
  requiredHeaders: Record<string, string>;
  objectKey: string;
  expiresAt: Date;
}

export interface SignedDownloadResult {
  downloadUrl: string;
  expiresAt: Date;
}

export interface ObjectInfo {
  sizeBytes: number;
  etag: string;
  contentType: string;
}

export interface StorageAdapter {
  createSignedUpload(params: {
    objectKey: string;
    contentType: string;
    maxSizeBytes: number;
    ttlSeconds: number;
  }): Promise<SignedUploadResult>;

  createSignedDownload(params: {
    objectKey: string;
    filename: string;
    ttlSeconds: number;
  }): Promise<SignedDownloadResult>;

  headObject(params: { objectKey: string }): Promise<ObjectInfo | null>;

  deleteObject(params: { objectKey: string }): Promise<void>;
}

export const STORAGE_ADAPTER = Symbol('STORAGE_ADAPTER');
