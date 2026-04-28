import { Module } from '@nestjs/common';
import { InternalFilesController } from './internal-files.controller';
import { FilesModule } from '../files/files.module';
import { DelegationGuard } from '../authz/delegation.guard';

@Module({
  imports: [FilesModule],
  controllers: [InternalFilesController],
  providers: [DelegationGuard],
})
export class InternalFilesModule {}
