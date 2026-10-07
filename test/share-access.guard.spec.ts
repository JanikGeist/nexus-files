import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import type { ExecutionContext } from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import { ShareAccessGuard } from "../src/authz/share-access.guard";

const SHARING_SECRET = "test-sharing-secret-32-bytes!!!";

function makeCtx(
  headers: Record<string, string>,
  query: Record<string, string> = {},
): ExecutionContext {
  const req: Record<string, unknown> = { headers, query };
  return {
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

function mintToken(
  payload: Record<string, unknown>,
  secret = SHARING_SECRET,
  issuer = "nexus-sharing",
): string {
  return jwt.sign(payload, secret, {
    algorithm: "HS256",
    expiresIn: "5m",
    issuer,
  });
}

describe("ShareAccessGuard", () => {
  let guard: ShareAccessGuard;

  beforeEach(() => {
    process.env["SHARING_JWT_SECRET"] = SHARING_SECRET;
    guard = new ShareAccessGuard();
  });

  afterEach(() => {
    delete process.env["SHARING_JWT_SECRET"];
  });

  it("accepts a valid file token and attaches shareAccess to request", () => {
    const token = mintToken({
      resourceType: "file",
      permissions: { read: true, write: false, delete: false, modify: false },
      sub: "file-uuid-1",
    });
    const ctx = makeCtx({ "x-share-access-token": token });
    const req = ctx.switchToHttp().getRequest() as Record<string, unknown>;

    expect(guard.canActivate(ctx)).toBe(true);
    expect(req["shareAccess"]).toEqual(
      expect.objectContaining({
        resourceId: "file-uuid-1",
        resourceType: "file",
        permissions: { read: true, write: false, delete: false, modify: false },
      }),
    );
  });

  it("accepts a valid folder token", () => {
    const token = mintToken({
      resourceType: "folder",
      permissions: { read: true, write: true, delete: false, modify: false },
      sub: "folder-uuid-1",
    });
    const ctx = makeCtx({ "x-share-access-token": token });
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it("throws UnauthorizedException when header is missing", () => {
    const ctx = makeCtx({});
    expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
  });

  it("accepts a valid token from the shareToken query param (for <video src>)", () => {
    const token = mintToken({
      resourceType: "file",
      permissions: { read: true, write: false, delete: false, modify: false },
      sub: "file-uuid-1",
    });
    const ctx = makeCtx({}, { shareToken: token });
    const req = ctx.switchToHttp().getRequest() as Record<string, unknown>;

    expect(guard.canActivate(ctx)).toBe(true);
    expect(req["shareAccess"]).toEqual(
      expect.objectContaining({
        resourceId: "file-uuid-1",
        resourceType: "file",
      }),
    );
  });

  it("throws UnauthorizedException when token is signed with wrong secret", () => {
    const token = mintToken(
      { resourceType: "file", permissions: { read: true }, sub: "file-1" },
      "wrong-secret-000000000000000000000",
    );
    const ctx = makeCtx({ "x-share-access-token": token });
    expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
  });

  it("throws UnauthorizedException when issuer is not nexus-sharing", () => {
    const token = mintToken(
      { resourceType: "file", permissions: { read: true }, sub: "file-1" },
      SHARING_SECRET,
      "nexus-auth",
    );
    const ctx = makeCtx({ "x-share-access-token": token });
    expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
  });

  it("throws UnauthorizedException when token is expired", () => {
    const iat = Math.floor(Date.now() / 1000) - 400;
    const exp = iat + 300;
    const token = jwt.sign(
      {
        resourceType: "file",
        permissions: { read: true },
        sub: "file-1",
        iat,
        exp,
      },
      SHARING_SECRET,
      { algorithm: "HS256", issuer: "nexus-sharing" },
    );
    const ctx = makeCtx({ "x-share-access-token": token });
    expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
  });

  it("throws ForbiddenException when permissions.read is false", () => {
    const token = mintToken({
      resourceType: "file",
      permissions: { read: false, write: false, delete: false, modify: false },
      sub: "file-1",
    });
    const ctx = makeCtx({ "x-share-access-token": token });
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it("throws UnauthorizedException when token payload is missing required fields", () => {
    const token = mintToken({ someOtherField: true });
    const ctx = makeCtx({ "x-share-access-token": token });
    expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
  });

  it("uses SHARING_JWT_SECRET not INTERNAL_JWT_SECRET for verification", () => {
    process.env["INTERNAL_JWT_SECRET"] = "internal-different-secret";

    // Token signed with SHARING_SECRET should succeed
    const goodToken = mintToken({
      resourceType: "file",
      permissions: { read: true, write: false, delete: false, modify: false },
      sub: "file-1",
    });
    expect(
      guard.canActivate(makeCtx({ "x-share-access-token": goodToken })),
    ).toBe(true);

    // Token signed with INTERNAL_SECRET should fail
    const badToken = jwt.sign(
      { resourceType: "file", permissions: { read: true }, sub: "file-1" },
      "internal-different-secret",
      { algorithm: "HS256", issuer: "nexus-sharing", expiresIn: "5m" },
    );
    expect(() =>
      guard.canActivate(makeCtx({ "x-share-access-token": badToken })),
    ).toThrow(UnauthorizedException);

    delete process.env["INTERNAL_JWT_SECRET"];
  });
});
