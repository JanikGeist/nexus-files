import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { mockDeep } from "jest-mock-extended";
import request = require("supertest");
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/app.setup";
import { PrismaService } from "../src/prisma/prisma.service";
import { STORAGE_ADAPTER } from "../src/storage/storage.interface";
import { Readable } from "stream";

const IDENTITY = {
  "x-auth-request-user": "11111111-1111-4111-8111-111111111111",
  "x-auth-request-email": "u@example.com",
  "x-auth-request-preferred-username": "u",
  "x-auth-request-groups": "[]",
};

const ADMIN = {
  ...IDENTITY,
  "x-auth-request-groups": "role:ROLE_ADMIN,role:ROLE_USER",
};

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
      detail: "Missing identity headers",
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
      .expect("Content-Disposition", /filename="Holiday\.zip"/);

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
