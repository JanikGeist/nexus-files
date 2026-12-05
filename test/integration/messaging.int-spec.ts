import request = require("supertest");
import { createEnvelope, EVENTS_EXCHANGE } from "@nexusofconstructs/messaging";
import {
  FILE_DELETED,
  FOLDER_DELETED,
  RetentionService,
} from "../../src/retention/retention.service";
import { USER_DELETED } from "../../src/users/user-cleanup.consumer";
import {
  ALICE,
  BOB,
  eventually,
  startApp,
  type IntegrationApp,
} from "./harness";

describe("messaging (real RabbitMQ)", () => {
  let it_: IntegrationApp;
  const http = () => request(it_.app.getHttpServer());

  /** A folder with one uploaded file in it. */
  async function fill(
    userId: string,
  ): Promise<{ folder: string; file: string }> {
    const folder = await http()
      .post("/folders")
      .set(it_.as(userId))
      .send({ name: "docs" })
      .expect(201);
    const body = "some bytes";
    const file = await http()
      .post(`/uploads?filename=a.txt&folderId=${folder.body.id}`)
      .set(it_.as(userId))
      .set("Content-Type", "text/plain")
      .set("Content-Length", String(body.length))
      .send(body)
      .expect(201);
    return { folder: folder.body.id, file: file.body.id };
  }

  const live = (ownerUserId: string) =>
    Promise.all([
      it_.prisma.file.count({ where: { ownerUserId, deletedAt: null } }),
      it_.prisma.folder.count({ where: { ownerUserId, deletedAt: null } }),
    ]);

  beforeAll(async () => {
    it_ = await startApp();
  });

  afterAll(async () => {
    await it_.close();
  }, 30_000);

  it("trashes a deleted user's files, then hard-deletes them and announces each", async () => {
    const alice = await fill(ALICE);
    await fill(BOB);
    const bobBefore = await live(BOB);
    const aliceKey = (
      await it_.prisma.file.findUniqueOrThrow({ where: { id: alice.file } })
    ).objectKey;
    const fileDeleted = await it_.broker.probe(EVENTS_EXCHANGE, FILE_DELETED);
    const folderDeleted = await it_.broker.probe(
      EVENTS_EXCHANGE,
      FOLDER_DELETED,
    );

    await it_.broker.publishAs(
      "user",
      EVENTS_EXCHANGE,
      USER_DELETED,
      createEnvelope(USER_DELETED, { userId: ALICE }, "nexus-user"),
    );
    await eventually(async () => {
      expect(await live(ALICE)).toEqual([0, 0]);
    });
    expect(await live(BOB)).toEqual(bobBefore);

    // The jobs are due at once; the hourly pass removes the bytes and rows.
    await it_.app.get(RetentionService).runHardDeletes();
    expect(it_.objects.has(aliceKey)).toBe(false);

    await expect(fileDeleted.next(10_000)).resolves.toMatchObject({
      userId: "files",
      body: {
        type: FILE_DELETED,
        source: "nexus-files",
        data: { fileId: alice.file, ownerUserId: ALICE },
      },
    });
    await expect(folderDeleted.next(10_000)).resolves.toMatchObject({
      userId: "files",
      body: { data: { folderId: alice.folder, ownerUserId: ALICE } },
    });
    expect(await live(BOB)).toEqual(bobBefore);
  });

  it("parks a malformed user.user.deleted in its dead-letter queue", async () => {
    await it_.broker.publishAs(
      "user",
      EVENTS_EXCHANGE,
      USER_DELETED,
      createEnvelope(USER_DELETED, {}, "nexus-user"),
    );
    await eventually(async () => {
      expect(await it_.broker.messageCount("files.user-cleanup.dlq")).toBe(1);
    });
  });
});
