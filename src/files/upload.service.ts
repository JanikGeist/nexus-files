import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from "@nestjs/common";
import { randomUUID } from "crypto";
import type { Readable } from "stream";
import type { File } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import {
  STORAGE_ADAPTER,
  type StorageAdapter,
} from "../storage/storage.interface";
import { resolveContentType } from "../common/download-headers";
import { ResourceOwnerClientService } from "../sharing/resource-owner-client.service";

export const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100 MB
const STORAGE_BACKEND = "minio";

/**
 * MIME type prefixes that are blocked for security reasons.
 * No AV scanner in v1 — block known executable/script classes by content type,
 * and browser-renderable types that could enable stored XSS.
 */
export const BLOCKED_MIME_PREFIXES = [
  // Executables and native code
  "application/x-msdownload",
  "application/x-executable",
  "application/x-elf",
  "application/x-mach-binary",
  "application/x-dosexec",
  "application/vnd.microsoft.portable-executable",
  // Shell and scripting languages
  "application/x-sh",
  "application/x-shellscript",
  "application/x-perl",
  "application/x-python",
  "application/x-ruby",
  "application/x-bat",
  "application/x-com",
  "text/x-script",
  "text/x-sh",
  "text/x-shellscript",
  // Server-side scripts
  "application/x-php",
  "application/x-httpd-php",
  "text/x-php",
  // Browser-renderable types — XSS risk if served directly
  "text/html",
  "image/svg+xml",
  "application/javascript",
  "application/x-javascript",
  "text/javascript",
];

export interface UploadParams {
  filename: string;
  contentType: string;
  sizeBytes: number;
  folderId?: string;
}

@Injectable()
export class UploadService {
  private readonly logger = new Logger(UploadService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
    private readonly resourceOwners: ResourceOwnerClientService,
  ) {}

  async upload(
    ownerUserId: string,
    params: UploadParams,
    stream: Readable,
  ): Promise<File> {
    // Mobile camera uploads often arrive with an empty/generic Content-Type;
    // recover a real MIME from the filename so the object is stored (and later
    // served + filtered) as the image/video it actually is.
    const contentType = resolveContentType(params.filename, params.contentType);
    this.validateMimeType(contentType);

    if (params.sizeBytes > MAX_FILE_SIZE) {
      throw new PayloadTooLargeException(
        `File size ${params.sizeBytes} exceeds the maximum allowed size of ${MAX_FILE_SIZE} bytes.`,
      );
    }

    if (params.folderId) {
      await this.assertFolderOwnership(ownerUserId, params.folderId);
    }

    const objectKey = `${ownerUserId}/${randomUUID()}`;

    // If the client disconnects before the full body is received, abort the
    // PutObject so its storage socket is released instead of held until a TCP
    // timeout — otherwise stalled/canceled uploads exhaust the SDK pool.
    const abortController = new AbortController();
    const onClose = () => {
      if (!stream.readableEnded) abortController.abort();
    };
    stream.once("close", onClose);

    try {
      await this.storage.upload({
        objectKey,
        stream,
        contentType,
        sizeBytes: params.sizeBytes,
        signal: abortController.signal,
      });
    } finally {
      stream.removeListener("close", onClose);
    }

    // If the DB write fails after a successful storage upload, clean up the orphaned object.
    try {
      const file = await this.prisma.file.create({
        data: {
          ownerUserId,
          folderId: params.folderId ?? null,
          filename: params.filename.trim(),
          sizeBytes: BigInt(params.sizeBytes),
          contentType,
          storageBackend: STORAGE_BACKEND,
          objectKey,
        },
      });

      // nexus-sharing will not let anyone share a resource whose owner it was
      // never told about, so this is what makes the upload shareable. Awaited
      // but never fatal: the client swallows its own failures, and the backfill
      // script is the remedy if one slips through.
      await this.resourceOwners.register("file", file.id, ownerUserId);

      return file;
    } catch (err) {
      await this.storage
        .deleteObject({ objectKey })
        .catch((cleanupErr: unknown) => {
          this.logger.error(
            `Failed to clean up orphaned object ${objectKey} after DB error: ${String(cleanupErr)}`,
          );
        });
      throw err;
    }
  }

  private async assertFolderOwnership(
    ownerUserId: string,
    folderId: string,
  ): Promise<void> {
    const folder = await this.prisma.folder.findFirst({
      where: { id: folderId, ownerUserId, deletedAt: null },
    });
    if (!folder) throw new NotFoundException("Folder not found");
  }

  private validateMimeType(contentType: string): void {
    const lower = contentType.toLowerCase();
    for (const blocked of BLOCKED_MIME_PREFIXES) {
      if (lower === blocked || lower.startsWith(blocked + ";")) {
        throw new BadRequestException(
          `Content type "${contentType}" is not allowed.`,
        );
      }
    }
  }
}

export function assertFolderAccess(folder: unknown, ownerUserId: string): void {
  if (!folder) throw new NotFoundException("Folder not found");
  const f = folder as { ownerUserId: string };
  if (f.ownerUserId !== ownerUserId)
    throw new ForbiddenException("Access denied");
}
