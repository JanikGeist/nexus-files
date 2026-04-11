import { Module } from '@nestjs/common';
import { ForwardedIdentityGuard } from './forwarded-identity.guard';
import { AdminGuard } from './admin.guard';
import { ShareAccessGuard } from './share-access.guard';

@Module({
  providers: [ForwardedIdentityGuard, AdminGuard, ShareAccessGuard],
  exports: [ForwardedIdentityGuard, AdminGuard, ShareAccessGuard],
})
export class AuthzModule {}
