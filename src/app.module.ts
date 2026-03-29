import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { PrismaModule } from './prisma/prisma.module';
import { AuthzModule } from './authz/authz.module';
import { StorageModule } from './storage/storage.module';
import { FoldersModule } from './folders/folders.module';
import { FilesModule } from './files/files.module';
import { RetentionModule } from './retention/retention.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    PrismaModule,
    AuthzModule,
    StorageModule,
    FoldersModule,
    FilesModule,
    RetentionModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
