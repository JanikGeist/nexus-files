import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { mockDeep } from "jest-mock-extended";
import request = require("supertest");
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/app.setup";
import { PrismaService } from "../src/prisma/prisma.service";
import { STORAGE_ADAPTER } from "../src/storage/storage.interface";
import { Readable } from "stream";
import { OIDC_CONFIG } from "@nexusofconstructs/authz";
import {
  createTestOidc,
  type TestOidc,
} from "@nexusofconstructs/authz/testing";

let IDENTITY: Record<string, string>;
let ADMIN: Record<string, string>;
let oidc: TestOidc;

// Signed by a local test issuer, verified for real by the guard (TKT-126).
beforeAll(async () => {
  oidc = await createTestOidc();
  IDENTITY = await oidc.headers({
    userId: "11111111-1111-4111-8111-111111111111",
    email: "u@example.com",
    username: "u",
    roles: ["ROLE_USER"],
  });
  // The roles come from the token, so an admin needs its own.
  ADMIN = await oidc.headers({
    userId: "11111111-1111-4111-8111-111111111111",
    roles: ["ROLE_ADMIN", "ROLE_USER"],
  });
});

// Boots the real app through configureApp(), so the error filter and the
// validation pipe are the ones production runs.
describe("HTTP pipeline (e2e)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(mockDeep<PrismaService>())
      .overrideProvider(STORAGE_ADAPTER)
      .useValue({})
      .overrideProvider(OIDC_CONFIG)
      .useValue(oidc.config)
      .compile();

    app = moduleRef.createNestApplication({ bodyParser: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("serves /health without auth", async () => {
    await request(app.getHttpServer()).get("/health").expect(200);
  });

  it("401s without identity headers, as a Problem Details body", async () => {
    const res = await request(app.getHttpServer())
      .get("/files")
      .set("X-Forwarded-Prefix", "/api/files")
      .expect(401)
      .expect("Content-Type", /^application\/problem\+json/);
    expect(res.body).toEqual({
      type: "about:blank",
      title: "Unauthorized",
      status: 401,
      detail: "Missing access token",
      instance: "/api/files/files",
    });
  });

  it("400s an unknown body field, naming it in errors", async () => {
    const res = await request(app.getHttpServer())
      .post("/folders")
      .set(IDENTITY)
      .send({ bogus: 1 })
      .expect(400)
      .expect("Content-Type", /^application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 400, title: "Bad Request" });
    expect(res.body.errors).toContainEqual({
      field: "bogus",
      message: "property bogus should not exist",
    });
  });

  it.each([
    "/uploads?filename=a.txt&filename=b.txt",
    "/uploads?filename=a.txt&folderId=1&folderId=2",
    "/uploads",
  ])("400s an upload with a repeated or missing parameter: %s", async (url) => {
    await request(app.getHttpServer())
      .post(url)
      .set(IDENTITY)
      .set("Content-Type", "text/plain")
      .send("hello")
      .expect(400)
      .expect("Content-Type", /^application\/problem\+json/);
  });

  describe("/internal/files (service tokens, TKT-125)", () => {
    const FILE = "/internal/files/22222222-2222-4222-8222-222222222222";

    it("lets an allowed service through with its own token", async () => {
      // The mocked database has no such file.
      await request(app.getHttpServer())
        .get(FILE)
        .set(
          "Authorization",
          `Bearer ${await oidc.serviceToken("nexus-meals", "nexus-files")}`,
        )
        .expect(404);
    });

    it("403s a service that isn't in ALLOWED_CALLERS", async () => {
      await request(app.getHttpServer())
        .get(FILE)
        .set(
          "Authorization",
          `Bearer ${await oidc.serviceToken("nexus-todos", "nexus-files")}`,
        )
        .expect(403);
    });

    it("401s a token for another service, a browser token or none", async () => {
      for (const token of [
        await oidc.serviceToken("nexus-meals", "nexus-sharing"),
        IDENTITY["x-auth-request-access-token"],
      ]) {
        await request(app.getHttpServer())
          .get(FILE)
          .set("Authorization", `Bearer ${token}`)
          .expect(401);
      }
      await request(app.getHttpServer()).get(FILE).expect(401);
    });
  });

  it("404s an unknown route as a Problem Details body", async () => {
    const res = await request(app.getHttpServer())
      .get("/no/such/route")
      .set(IDENTITY)
      .expect(404)
      .expect("Content-Type", /^application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 404, title: "Not Found" });
  });
});

describe("GET /folders/:id/download (e2e)", () => {
  let app: INestApplication;
  const prisma = mockDeep<PrismaService>();
  const FOLDER = "22222222-2222-4222-8222-222222222222";

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(STORAGE_ADAPTER)
      .useValue({
        download: () =>
          Promise.resolve({ stream: Readable.from(Buffer.from("hello")) }),
      })
      .overrideProvider(OIDC_CONFIG)
      .useValue(oidc.config)
      .compile();

    app = moduleRef.createNestApplication({ bodyParser: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("streams the owner's folder as a zip", async () => {
    prisma.folder.findFirst.mockResolvedValue({ name: "Holiday" } as never);
    prisma.folder.findMany.mockResolvedValue([] as never);
    prisma.file.findMany.mockResolvedValue([
      { filename: "photo.jpg", objectKey: "k1", folderId: FOLDER },
    ] as never);

    const res = await request(app.getHttpServer())
      .get(`/folders/${FOLDER}/download`)
      .set(IDENTITY)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on("data", (c: Buffer) => chunks.push(c));
        r.on("end", () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200)
      .expect("Content-Type", "application/zip")
      .expect("Content-Disposition", /filename="Holiday\.zip"/)
      .expect("X-Content-Type-Options", "nosniff")
      .expect("Content-Security-Policy", "default-src 'none'; sandbox");

    expect((res.body as Buffer).toString("latin1")).toContain("photo.jpg");
    expect(prisma.folder.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: FOLDER,
          ownerUserId: IDENTITY["x-auth-request-user"],
          deletedAt: null,
        },
      }),
    );
  });

  it("404s someone else's folder as a Problem Details body", async () => {
    prisma.folder.findFirst.mockResolvedValue(null);

    const res = await request(app.getHttpServer())
      .get(`/folders/${FOLDER}/download`)
      .set(IDENTITY)
      .expect(404)
      .expect("Content-Type", /^application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 404, detail: "Folder not found" });
  });

  it("400s an id that isn't a uuid", async () => {
    await request(app.getHttpServer())
      .get("/folders/not-a-uuid/download")
      .set(IDENTITY)
      .expect(400);
  });

  it("401s both routes without identity headers", async () => {
    await request(app.getHttpServer())
      .get(`/folders/${FOLDER}/download`)
      .expect(401);
    await request(app.getHttpServer())
      .get(`/admin/folders/${FOLDER}/download`)
      .expect(401);
  });

  it("lets an admin zip any user's folder", async () => {
    prisma.folder.findFirst.mockResolvedValue({
      name: "Theirs",
      ownerUserId: "33333333-3333-4333-8333-333333333333",
    } as never);
    prisma.folder.findMany.mockResolvedValue([] as never);
    prisma.file.findMany.mockResolvedValue([] as never);

    await request(app.getHttpServer())
      .get(`/admin/folders/${FOLDER}/download`)
      .set(ADMIN)
      .expect(200)
      .expect("Content-Type", "application/zip");
  });

  it("404s an admin request for a folder that doesn't exist", async () => {
    prisma.folder.findFirst.mockResolvedValue(null);

    await request(app.getHttpServer())
      .get(`/admin/folders/${FOLDER}/download`)
      .set(ADMIN)
      .expect(404)
      .expect("Content-Type", /^application\/problem\+json/);
  });

  it("400s an admin request with an id that isn't a uuid", async () => {
    await request(app.getHttpServer())
      .get("/admin/folders/not-a-uuid/download")
      .set(ADMIN)
      .expect(400);
  });

  it("refuses the admin route to a non-admin", async () => {
    await request(app.getHttpServer())
      .get(`/admin/folders/${FOLDER}/download`)
      .set(IDENTITY)
      .expect(403);
  });
});
