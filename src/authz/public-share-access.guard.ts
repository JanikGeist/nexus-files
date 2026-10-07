import {
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import type { Request } from "express";
import { ShareAccessGuard } from "./share-access.guard";

@Injectable()
export class PublicShareAccessGuard extends ShareAccessGuard {
  canActivate(ctx: ExecutionContext): boolean {
    super.canActivate(ctx);
    const req = ctx.switchToHttp().getRequest<Request>();
    if (req.shareAccess?.actorUserId !== null) {
      throw new ForbiddenException(
        "User share tokens must use the authenticated sharing route",
      );
    }
    return true;
  }
}
