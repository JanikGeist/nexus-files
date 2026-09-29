import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { PrismaModule } from './prisma/prisma.module';
import { AuthzModule } from '@janikgeist/nexus-authz';
import { StorageModule } from './storage/storage.module';
import { FoldersModule } from './folders/folders.module';
import { FilesModule } from './files/files.module';
import { RetentionModule } from './retention/retention.module';
import { NotificationsModule } from './notifications/notifications.module';
import { InternalFilesModule } from './internal/internal-files.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    PrismaModule,
    AuthzModule.forRoot({ serviceName: 'nexus-files' }),
    StorageModule,
    FoldersModule,
    FilesModule,
    RetentionModule,
    NotificationsModule,
    InternalFilesModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
