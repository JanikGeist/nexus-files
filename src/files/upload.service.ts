import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { File, UploadSession } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { STORAGE_ADAPTER, type StorageAdapter } from '../storage/storage.interface';
import { BLOCKED_MIME_PREFIXES } from './dto/create-upload-session.dto';
import type { CreateUploadSessionDto } from './dto/create-upload-session.dto';
import type { CompleteUploadDto } from './dto/complete-upload.dto';

const UPLOAD_TTL_SECONDS = 10 * 60; // 10 minutes
const STORAGE_BACKEND = 'minio';

export interface UploadSessionResponse {
  uploadId: string;
  storageBackend: string;
  objectKey: string;
  signedUploadUrl: string;
  requiredHeaders: Record<string, string>;
  expiresAt: Date;
}

@Injectable()
export class UploadService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
  ) {}

  async createSession(
    ownerUserId: string,
    dto: CreateUploadSessionDto,
  ): Promise<UploadSessionResponse> {
    this.validateMimeType(dto.contentType);

    if (dto.folderId) {
      await this.assertFolderOwnership(ownerUserId, dto.folderId);
    }

    const objectKey = `${ownerUserId}/${randomUUID()}`;
    const expiresAt = new Date(Date.now() + UPLOAD_TTL_SECONDS * 1000);

    const signed = await this.storage.createSignedUpload({
      objectKey,
      contentType: dto.contentType,
      maxSizeBytes: dto.sizeBytes,
      ttlSeconds: UPLOAD_TTL_SECONDS,
    });

    const session = await this.prisma.uploadSession.create({
      data: {
        ownerUserId,
        folderId: dto.folderId ?? null,
        filename: dto.filename.trim(),
        declaredSize: dto.sizeBytes,
        declaredType: dto.contentType,
        storageBackend: STORAGE_BACKEND,
        objectKey,
        status: 'pending',
        expiresAt,
      },
    });

    return {
      uploadId: session.id,
      storageBackend: STORAGE_BACKEND,
      objectKey,
      signedUploadUrl: signed.uploadUrl,
      requiredHeaders: signed.requiredHeaders,
      expiresAt,
    };
  }

  async complete(ownerUserId: string, uploadId: string, dto: CompleteUploadDto): Promise<File> {
    const session = await this.getOwnedSession(ownerUserId, uploadId);

    if (session.status !== 'pending') {
      throw new ConflictException(`Upload session is already "${session.status}".`);
    }

    if (new Date() > session.expiresAt) {
      await this.prisma.uploadSession.update({
        where: { id: uploadId },
        data: { status: 'expired' },
      });
      throw new GoneException('Upload session has expired.');
    }

    const objectInfo = await this.storage.headObject({ objectKey: session.objectKey });
    if (!objectInfo) {
      throw new BadRequestException('Object not found in storage. Complete the upload first.');
    }

    // Enforce declared size: the presigned PUT URL has no server-side size cap,
    // so the client could upload more bytes than declared. Reject here and queue
    // an immediate cleanup so the oversized object is not registered or retained.
    if (objectInfo.sizeBytes > Number(session.declaredSize)) {
      await this.prisma.$transaction([
        this.prisma.uploadSession.update({
          where: { id: uploadId },
          data: { status: 'rejected' },
        }),
        this.prisma.deletionJob.create({
          data: {
            resourceType: 'file',
            resourceId: uploadId,
            objectKey: session.objectKey,
            storageBackend: session.storageBackend,
            hardDeleteAfter: new Date(), // immediate
          },
        }),
      ]);
      throw new BadRequestException(
        `Uploaded file (${objectInfo.sizeBytes} bytes) exceeds the declared size (${Number(session.declaredSize)} bytes).`,
      );
    }

    const [file] = await this.prisma.$transaction([
      this.prisma.file.create({
        data: {
          ownerUserId,
          folderId: session.folderId ?? null,
          filename: session.filename,
          sizeBytes: BigInt(objectInfo.sizeBytes),
          contentType: session.declaredType,
          checksumSha256: dto.checksumSha256 ?? null,
          storageBackend: session.storageBackend,
          objectKey: session.objectKey,
        },
      }),
      this.prisma.uploadSession.update({
        where: { id: uploadId },
        data: { status: 'completed' },
      }),
    ]);

    return file;
  }

  private async getOwnedSession(ownerUserId: string, id: string): Promise<UploadSession> {
    const session = await this.prisma.uploadSession.findFirst({ where: { id } });
    if (!session) throw new NotFoundException('Upload session not found');
    if (session.ownerUserId !== ownerUserId) throw new ForbiddenException('Access denied');
    return session;
  }

  private async assertFolderOwnership(ownerUserId: string, folderId: string): Promise<void> {
    const folder = await this.prisma.folder.findFirst({
      where: { id: folderId, ownerUserId, deletedAt: null },
    });
    if (!folder) throw new NotFoundException('Folder not found');
  }

  private validateMimeType(contentType: string): void {
    const lower = contentType.toLowerCase();
    for (const blocked of BLOCKED_MIME_PREFIXES) {
      if (lower === blocked || lower.startsWith(blocked + ';')) {
        throw new BadRequestException(`Content type "${contentType}" is not allowed.`);
      }
    }
  }
}
