import { Controller, UseGuards } from '@nestjs/common';
import { PublicShareAccessGuard } from '../authz/public-share-access.guard';
import { FoldersService } from './folders.service';
import { FilesService } from '../files/files.service';
import { UploadService } from '../files/upload.service';
import { NotificationBatcherService } from '../notifications/notification-batcher.service';
import { SharedFoldersControllerBase } from './shared-folders-base.controller';

/**
 * Handles folder access via public share link tokens (actorUserId is always null).
 * Routes live under /shared/public/folders/* and bypass Traefik JWT validation.
 */
@Controller('shared/public/folders')
@UseGuards(PublicShareAccessGuard)
export class SharedFoldersController extends SharedFoldersControllerBase {
  constructor(
    folders: FoldersService,
    files: FilesService,
    uploads: UploadService,
    batcher: NotificationBatcherService,
  ) {
    super(folders, files, uploads, batcher, 'shared/public/folders');
  }
}
