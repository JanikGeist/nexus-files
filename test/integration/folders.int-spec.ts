import { randomUUID } from "node:crypto";
import request = require("supertest");
import { FoldersService } from "../../src/folders/folders.service";
import { ALICE, BOB, startApp, type IntegrationApp } from "./harness";

describe("folder trees (real MySQL)", () => {
  let it_: IntegrationApp;
  const http = () => request(it_.app.getHttpServer());
  const folders = () => it_.app.get(FoldersService);

  /** A chain of `depth` folders, root first, each with one file. */
  async function chain(
    ownerUserId: string,
    depth: number,
    parentId: string | null = null,
  ): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < depth; i += 1) {
      const id = randomUUID();
      await it_.prisma.folder.create({
        data: {
          id,
          ownerUserId,
          parentId: ids[i - 1] ?? parentId,
          name: `level ${i}`,
        },
      });
      await it_.prisma.file.create({
        data: {
          ownerUserId,
          folderId: id,
          filename: `f${i}.txt`,
          sizeBytes: 1n,
          contentType: "text/plain",
          storageBackend: "minio",
          objectKey: `${ownerUserId}/${id}/f${i}`,
        },
      });
      ids.push(id);
    }
    return ids;
  }

  beforeAll(async () => {
    it_ = await startApp();
  });

  afterAll(async () => {
    await it_.close();
  }, 30_000);

  describe("ancestor checks", () => {
    it("finds an ancestor up to 20 levels up, and no further", async () => {
      const ids = await chain(ALICE, 22);
      await expect(folders().isDescendantOf(ids[10]!, ids[0]!)).resolves.toBe(
        true,
      );
      await expect(folders().isDescendantOf(ids[20]!, ids[0]!)).resolves.toBe(
        true,
      );
      await expect(folders().isDescendantOf(ids[21]!, ids[0]!)).resolves.toBe(
        false,
      );
      await expect(folders().isDescendantOf(ids[0]!, ids[5]!)).resolves.toBe(
        false,
      );
    });

    it("stops at a deleted folder in the chain", async () => {
      const ids = await chain(ALICE, 4);
      await it_.prisma.folder.update({
        where: { id: ids[1]! },
        data: { deletedAt: new Date() },
      });
      await expect(folders().isDescendantOf(ids[3]!, ids[0]!)).resolves.toBe(
        false,
      );
      await expect(folders().isDescendantOf(ids[3]!, ids[2]!)).resolves.toBe(
        true,
      );
    });

    it("refuses to move a folder below its own descendant", async () => {
      const ids = await chain(ALICE, 10);
      await http()
        .patch(`/folders/${ids[0]}`)
        .set(it_.as(ALICE))
        .send({ parentId: ids[9] })
        .expect(400);
      await http()
        .patch(`/folders/${ids[9]}`)
        .set(it_.as(ALICE))
        .send({ parentId: null })
        .expect(200);
    });
  });

  describe("recursive delete", () => {
    const live = (ids: string[]) =>
      Promise.all([
        it_.prisma.folder.count({
          where: { id: { in: ids }, deletedAt: null },
        }),
        it_.prisma.file.count({
          where: { folderId: { in: ids }, deletedAt: null },
        }),
      ]);

    it("trashes a 10-level tree with its files and schedules each once", async () => {
      const ids = await chain(ALICE, 10);
      const branch = await chain(ALICE, 3, ids[4]!);
      const bob = await chain(BOB, 2);

      await http()
        .delete(`/folders/${ids[0]}?recursive=true`)
        .set(it_.as(ALICE))
        .expect(200);

      const tree = [...ids, ...branch];
      expect(await live(tree)).toEqual([0, 0]);
      expect(await live(bob)).toEqual([2, 2]);
      const jobs = await it_.prisma.deletionJob.findMany({
        where: {
          resourceId: {
            in: [
              ...tree,
              ...(
                await it_.prisma.file.findMany({
                  where: { folderId: { in: tree } },
                  select: { id: true },
                })
              ).map((f) => f.id),
            ],
          },
        },
      });
      expect(jobs.filter((j) => j.resourceType === "folder")).toHaveLength(13);
      expect(jobs.filter((j) => j.resourceType === "file")).toHaveLength(13);
      expect(
        jobs.find((j) => j.resourceType === "file")?.objectKey,
      ).toBeTruthy();
    });

    it("deletes overlapping roots once", async () => {
      const ids = await chain(ALICE, 5);
      const before = await it_.prisma.deletionJob.count();

      await http()
        .delete("/folders/bulk")
        .set(it_.as(ALICE))
        .send({ ids: [ids[0], ids[2]] })
        .expect(204);

      expect(await live(ids)).toEqual([0, 0]);
      expect((await it_.prisma.deletionJob.count()) - before).toBe(10);
    });

    it("schedules a tree once when it is deleted twice at the same time", async () => {
      const ids = await chain(ALICE, 6);

      const results = await Promise.all(
        [0, 1].map(() =>
          http().delete(`/folders/${ids[0]}?recursive=true`).set(it_.as(ALICE)),
        ),
      );

      // One of them may find the folder already trashed (404); neither errs.
      for (const res of results) expect([200, 404]).toContain(res.status);
      expect(await live(ids)).toEqual([0, 0]);
      const jobs = await it_.prisma.deletionJob.findMany({
        where: { resourceType: "folder", resourceId: { in: ids } },
      });
      expect(jobs).toHaveLength(ids.length);
    });

    it("leaves an already trashed subfolder's schedule alone", async () => {
      const ids = await chain(ALICE, 3);
      await http()
        .delete(`/folders/${ids[2]}?recursive=true`)
        .set(it_.as(ALICE))
        .expect(200);
      const before = await it_.prisma.deletionJob.count();

      await http()
        .delete(`/folders/${ids[0]}?recursive=true`)
        .set(it_.as(ALICE))
        .expect(200);

      expect((await it_.prisma.deletionJob.count()) - before).toBe(4);
    });
  });
});
