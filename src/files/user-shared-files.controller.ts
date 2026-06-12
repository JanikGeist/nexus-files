import { Controller, UseGuards } from '@nestjs/common';
import { UserShareAccessGuard } from '../authz/user-share-access.guard';
import { FilesService } from './files.service';
import { NotificationBatcherService } from '../notifications/notification-batcher.service';
import { SharedFilesControllerBase } from './shared-files-base.controller';

/**
 * Handles file access via user-to-user share tokens.
 * Routes live under /shared/user/files/* and require Traefik JWT validation,
 * so X-Auth-Request-User is always trustworthy. The guard additionally enforces that
 * X-Auth-Request-User matches the token's actorUserId, preventing token forwarding.
 */
@Controller('shared/user/files')
@UseGuards(UserShareAccessGuard)
export class UserSharedFilesController extends SharedFilesControllerBase {
  constructor(files: FilesService, batcher: NotificationBatcherService) {
    super(files, batcher, 'shared/user/files');
  }
}
