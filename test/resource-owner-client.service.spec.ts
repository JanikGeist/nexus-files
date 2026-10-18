import * as jwt from "jsonwebtoken";
import {
  DelegationTokenService,
  resolveAuthzOptions,
} from "@janikgeist/nexus-authz";
import { ResourceOwnerClientService } from "../src/sharing/resource-owner-client.service";

describe("ResourceOwnerClientService", () => {
  let service: ResourceOwnerClientService;
  let fetchMock: jest.Mock;

  const OLD_ENV = process.env;

  beforeEach(() => {
    process.env = {
      ...OLD_ENV,
      NEXUS_SHARING_INTERNAL_URL: "http://nexus-sharing:3000",
      INTERNAL_JWT_SECRET: "test-secret-at-least-32-bytes-long!!",
      INTERNAL_JWT_ISSUER: "http://auth.localhost",
    };
    fetchMock = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 204, text: async () => "" });
    global.fetch = fetchMock as unknown as typeof fetch;
    service = new ResourceOwnerClientService(
      new DelegationTokenService(
        resolveAuthzOptions({ serviceName: "nexus-files" }),
      ),
    );
  });

  afterEach(() => {
    process.env = OLD_ENV;
    jest.restoreAllMocks();
  });

  it("PUTs the owner as the sub of a token for nexus-sharing", async () => {
    await service.register("file", "file-1", "owner-1");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://nexus-sharing:3000/internal/resources/owner");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({
      resourceType: "file",
      resourceId: "file-1",
    });

    const auth =
      (init.headers as Record<string, string>)["authorization"] ?? "";
    const payload = jwt.verify(
      auth.replace("Bearer ", ""),
      "test-secret-at-least-32-bytes-long!!",
      {
        algorithms: ["HS256"],
        issuer: "http://auth.localhost",
        audience: "nexus-sharing",
      },
    ) as jwt.JwtPayload;
    expect(payload.caller).toBe("nexus-files");
    expect(payload.sub).toBe("owner-1");
  });

  it("DELETEs the owner when a resource is hard-deleted", async () => {
    await service.unregister("folder", "folder-1");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("DELETE");
    expect(JSON.parse(init.body as string)).toEqual({
      resourceType: "folder",
      resourceId: "folder-1",
    });
  });

  it("swallows a non-2xx rather than failing the caller", async () => {
    // An upload must not 500 because nexus-sharing hiccuped; the file just
    // stays unshareable until the backfill re-runs.
    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => "unavailable",
    });

    await expect(
      service.register("file", "file-1", "owner-1"),
    ).resolves.toBeUndefined();
  });

  it("swallows a transport error", async () => {
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));

    await expect(
      service.register("file", "file-1", "owner-1"),
    ).resolves.toBeUndefined();
  });

  it("does nothing when the sharing URL is unset", async () => {
    delete process.env["NEXUS_SHARING_INTERNAL_URL"];

    await service.register("file", "file-1", "owner-1");

    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe("registerOrThrow (backfill)", () => {
    it("throws on a refusal instead of swallowing it", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 403,
        text: async () => "forbidden",
      });

      await expect(
        service.registerOrThrow("file", "file-1", "owner-1"),
      ).rejects.toThrow("HTTP 403 forbidden");
    });

    it("throws when the sharing URL is unset", async () => {
      delete process.env["NEXUS_SHARING_INTERNAL_URL"];

      await expect(
        service.registerOrThrow("folder", "folder-1", "owner-1"),
      ).rejects.toThrow("NEXUS_SHARING_INTERNAL_URL is not set");
    });
  });
});
