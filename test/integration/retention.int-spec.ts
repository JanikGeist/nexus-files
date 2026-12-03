import request from "supertest";
import { RetentionService } from "../../src/retention/retention.service";
import { ALICE, startApp, type IntegrationApp } from "./harness";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("retention (real MySQL)", () => {
  let it_: IntegrationApp;
  const http = () => request(it_.app.getHttpServer());
  const retention = () => it_.app.get(RetentionService);

  async function upload(): Promise<{ id: string; objectKey: string }> {
    const body = "some bytes";
    const res = await http()
      .post("/uploads?filename=a.txt")
      .set(it_.as(ALICE))
      .set("Content-Type", "text/plain")
      .set("Content-Length", String(body.length))
      .send(body)
      .expect(201);
    const file = await it_.prisma.file.findUniqueOrThrow({
      where: { id: res.body.id as string },
    });
    return { id: file.id, objectKey: file.objectKey };
  }

  beforeAll(async () => {
    it_ = await startApp();
  });

  afterAll(async () => {
    await it_.close();
  }, 30_000);

  it("removes a hard-deleted file's bytes and its cached thumbnail", async () => {
    const file = await upload();
    const thumbKey = `thumb/${file.objectKey}`;
    it_.objects.set(thumbKey, {
      body: Buffer.from("webp"),
      contentType: "image/webp",
    });

    await http().delete(`/files/${file.id}`).set(it_.as(ALICE)).expect(200);
    await it_.prisma.deletionJob.updateMany({
      where: { resourceId: file.id },
      data: { hardDeleteAfter: new Date(Date.now() - 1000) },
    });

    await retention().runHardDeletes();

    expect(it_.objects.has(file.objectKey)).toBe(false);
    expect(it_.objects.has(thumbKey)).toBe(false);
    const row = await it_.prisma.file.findUniqueOrThrow({
      where: { id: file.id },
    });
    expect(row.hardDeletedAt).not.toBeNull();
    expect(
      await it_.prisma.deletionJob.findFirstOrThrow({
        where: { resourceId: file.id },
      }),
    ).toMatchObject({ status: "done" });
  });

  it("purges done jobs and hard-deleted file rows only after 30 days", async () => {
    const old = await upload();
    const recent = await upload();
    for (const file of [old, recent]) {
      await http().delete(`/files/${file.id}`).set(it_.as(ALICE)).expect(200);
    }
    await it_.prisma.deletionJob.updateMany({
      where: { resourceId: { in: [old.id, recent.id] } },
      data: { hardDeleteAfter: new Date(Date.now() - 1000) },
    });
    await retention().runHardDeletes();

    // Back-date the old one past the period, the recent one just inside it.
    const past = new Date(Date.now() - 31 * DAY_MS);
    const inside = new Date(Date.now() - 29 * DAY_MS);
    await it_.prisma.deletionJob.updateMany({
      where: { resourceId: old.id },
      data: { hardDeleteAfter: past },
    });
    await it_.prisma.file.update({
      where: { id: old.id },
      data: { hardDeletedAt: past },
    });
    await it_.prisma.deletionJob.updateMany({
      where: { resourceId: recent.id },
      data: { hardDeleteAfter: inside },
    });
    await it_.prisma.file.update({
      where: { id: recent.id },
      data: { hardDeletedAt: inside },
    });
    // A failed job stays however old it is.
    const failed = await it_.prisma.deletionJob.create({
      data: {
        resourceType: "file",
        resourceId: "00000000-0000-4000-8000-000000000000",
        hardDeleteAfter: past,
        status: "failed",
      },
    });

    await retention().purgeDeletionRecords();

    expect(
      await it_.prisma.file.findUnique({ where: { id: old.id } }),
    ).toBeNull();
    expect(
      await it_.prisma.deletionJob.count({ where: { resourceId: old.id } }),
    ).toBe(0);
    expect(
      await it_.prisma.file.findUnique({ where: { id: recent.id } }),
    ).not.toBeNull();
    expect(
      await it_.prisma.deletionJob.count({ where: { resourceId: recent.id } }),
    ).toBe(1);
    expect(
      await it_.prisma.deletionJob.findUnique({ where: { id: failed.id } }),
    ).not.toBeNull();
  });
});
