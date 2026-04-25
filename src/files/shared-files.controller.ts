import { Controller, UseGuards } from '@nestjs/common';
import { PublicShareAccessGuard } from '../authz/public-share-access.guard';
import { FilesService } from './files.service';
import { NotificationBatcherService } from '../notifications/notification-batcher.service';
import { SharedFilesControllerBase } from './shared-files-base.controller';

/**
 * Handles file access via public share link tokens (actorUserId is always null).
 * Routes live under /shared/public/files/* and bypass Traefik JWT validation.
 * The guard rejects tokens that have a non-null actorUserId (user shares must use
 * UserSharedFilesController instead, which enforces session identity).
 */
@Controller('shared/public/files')
@UseGuards(PublicShareAccessGuard)
export class SharedFilesController extends SharedFilesControllerBase {
  constructor(files: FilesService, batcher: NotificationBatcherService) {
    super(files, batcher, 'shared/public/files');
  }
}
