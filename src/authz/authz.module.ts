import { Module } from '@nestjs/common';
import { ForwardedIdentityGuard } from './forwarded-identity.guard';
import { AdminGuard } from './admin.guard';

@Module({
  providers: [ForwardedIdentityGuard, AdminGuard],
  exports: [ForwardedIdentityGuard, AdminGuard],
})
export class AuthzModule {}
