import { Module } from '@nestjs/common';
import { ForwardedIdentityGuard } from './forwarded-identity.guard';
import { AdminGuard } from './admin.guard';
import { ShareAccessGuard } from './share-access.guard';
import { PublicShareAccessGuard } from './public-share-access.guard';
import { UserShareAccessGuard } from './user-share-access.guard';
import { DelegationGuard } from './delegation.guard';

@Module({
  providers: [
    ForwardedIdentityGuard,
    AdminGuard,
    ShareAccessGuard,
    PublicShareAccessGuard,
    UserShareAccessGuard,
    DelegationGuard,
  ],
  exports: [
    ForwardedIdentityGuard,
    AdminGuard,
    ShareAccessGuard,
    PublicShareAccessGuard,
    UserShareAccessGuard,
    DelegationGuard,
  ],
})
export class AuthzModule {}
