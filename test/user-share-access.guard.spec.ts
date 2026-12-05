import {
  ForbiddenException,
  UnauthorizedException,
  type ExecutionContext,
} from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import {
  AccessTokenVerifier,
  ForwardedIdentityGuard,
} from "@nexusofconstructs/authz";
import {
  createTestOidc,
  type TestOidc,
} from "@nexusofconstructs/authz/testing";
import { ShareAccessGuard } from "../src/authz/share-access.guard";
import { UserShareAccessGuard } from "../src/authz/user-share-access.guard";

const SHARING_SECRET = "test-sharing-secret-32-bytes!!!";
const ACTOR = "a1b2c3d4-0000-4000-8000-000000000001";
const OTHER = "a1b2c3d4-0000-4000-8000-000000000002";

function shareToken(actorId: string | undefined): string {
  return jwt.sign(
    {
      sub: "file-uuid-1",
      resourceType: "file",
      permissions: { read: true, write: false, delete: false, modify: false },
      ...(actorId ? { actorId } : {}),
    },
    SHARING_SECRET,
    { algorithm: "HS256", expiresIn: "5m", issuer: "nexus-sharing" },
  );
}

function makeCtx(headers: Record<string, string>): ExecutionContext {
  const req: Record<string, unknown> = { headers, query: {} };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe("UserShareAccessGuard", () => {
  let oidc: TestOidc;
  let guard: UserShareAccessGuard;

  beforeAll(async () => {
    oidc = await createTestOidc();
  });

  beforeEach(() => {
    process.env["SHARING_JWT_SECRET"] = SHARING_SECRET;
    guard = new UserShareAccessGuard(
      new ForwardedIdentityGuard(new AccessTokenVerifier(oidc.config)),
      new ShareAccessGuard(),
    );
  });

  afterEach(() => {
    delete process.env["SHARING_JWT_SECRET"];
  });

  it("lets the share's own user in, identified by the access token", async () => {
    const ctx = makeCtx({
      ...(await oidc.headers({ userId: ACTOR })),
      "x-share-access-token": shareToken(ACTOR),
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  // TKT-126: a forged X-Auth-Request-User without a token used to be enough.
  it("refuses a forged X-Auth-Request-User without an access token", async () => {
    const ctx = makeCtx({
      "x-auth-request-user": ACTOR,
      "x-share-access-token": shareToken(ACTOR),
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it("refuses a share token issued to another user", async () => {
    const ctx = makeCtx({
      ...(await oidc.headers({ userId: OTHER })),
      "x-share-access-token": shareToken(ACTOR),
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it("refuses a public share token", async () => {
    const ctx = makeCtx({
      ...(await oidc.headers({ userId: ACTOR })),
      "x-share-access-token": shareToken(undefined),
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });
});
