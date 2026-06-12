import { Controller, UseGuards } from '@nestjs/common';
import { UserShareAccessGuard } from '../authz/user-share-access.guard';
import { FoldersService } from './folders.service';
import { FilesService } from '../files/files.service';
import { UploadService } from '../files/upload.service';
import { NotificationBatcherService } from '../notifications/notification-batcher.service';
import { SharedFoldersControllerBase } from './shared-folders-base.controller';

/**
 * Handles folder access via user-to-user share tokens.
 * Routes live under /shared/user/folders/* and require Traefik JWT validation.
 * The guard enforces that X-Auth-Request-User matches the token's actorUserId.
 */
@Controller('shared/user/folders')
@UseGuards(UserShareAccessGuard)
export class UserSharedFoldersController extends SharedFoldersControllerBase {
  constructor(
    folders: FoldersService,
    files: FilesService,
    uploads: UploadService,
    batcher: NotificationBatcherService,
  ) {
    super(folders, files, uploads, batcher, 'shared/user/folders');
  }
}
