import { PassThrough, Readable } from "stream";
import type { DeepMockProxy } from "jest-mock-extended";
import { mockDeep } from "jest-mock-extended";
import { NotFoundException } from "@nestjs/common";
import {
  FolderZipService,
  zipSegment,
} from "../src/folders/folder-zip.service";
import type { PrismaService } from "../src/prisma/prisma.service";
import type { StorageAdapter } from "../src/storage/storage.interface";

// A minimal Express-Response stand-in that captures everything written to it.
function makeRes() {
  const pass = new PassThrough();
  const chunks: Buffer[] = [];
  pass.on("data", (c: Buffer) => chunks.push(c));
  const res = pass as PassThrough & {
    status: () => typeof res;
    setHeader: () => typeof res;
    getBuffer: () => Buffer;
  };
  res.status = () => res;
  res.setHeader = () => res;
  res.getBuffer = () => Buffer.concat(chunks);
  return res;
}

/**
 * Entry names from the zip's central directory, in order. Exact names rather
 * than substrings of the raw bytes, so a wrong prefix can't pass unnoticed.
 */
function entryNames(zip: Buffer): string[] {
  const names: string[] = [];
  let at = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  while (at !== -1 && zip.readUInt32LE(at) === 0x02014b50) {
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    names.push(zip.toString("utf8", at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}

/** prisma.folder.findMany answering by parentId. */
function tree(children: Record<string, { id: string; name: string }[]>) {
  return (args: unknown) => {
    const parentId = (args as { where: { parentId: string } }).where.parentId;
    return Promise.resolve(children[parentId] ?? []) as never;
  };
}

describe("FolderZipService", () => {
  let service: FolderZipService;
  let prisma: DeepMockProxy<PrismaService>;
  let storage: { download: jest.Mock };

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    storage = {
      download: jest
        .fn()
        .mockImplementation(() =>
          Promise.resolve({ stream: Readable.from(Buffer.from("content")) }),
        ),
    };
    service = new FolderZipService(
      prisma as unknown as PrismaService,
      storage as unknown as StorageAdapter,
    );
  });

  async function run(opts: {
    rootFolderId: string;
    folderName: string;
    ownerUserId?: string;
  }) {
    const res = makeRes();
    const finished = new Promise<void>((resolve) =>
      res.on("finish", () => resolve()),
    );
    await service.streamFolderAsZip(res as never, opts);
    await finished;
    return res.getBuffer();
  }

  it("zips nested folder contents with correct relative paths", async () => {
    prisma.folder.findMany.mockImplementation(
      tree({ root: [{ id: "sub", name: "Sub" }] }),
    );
    prisma.file.findMany.mockResolvedValue([
      { filename: "a.txt", objectKey: "key-a", folderId: "root" },
      { filename: "b.txt", objectKey: "key-b", folderId: "sub" },
    ] as never);

    const zip = await run({ rootFolderId: "root", folderName: "Root" });

    expect(entryNames(zip)).toEqual(["Sub/", "a.txt", "Sub/b.txt"]);
    expect(storage.download).toHaveBeenCalledTimes(2);
    expect(storage.download).toHaveBeenCalledWith({ objectKey: "key-a" });
    expect(storage.download).toHaveBeenCalledWith({ objectKey: "key-b" });
  });

  it("restricts traversal and file selection to the owner when ownerUserId is given", async () => {
    prisma.folder.findMany.mockResolvedValue([] as never);
    prisma.file.findMany.mockResolvedValue([] as never);

    await run({
      rootFolderId: "root",
      folderName: "Root",
      ownerUserId: "user-1",
    });

    expect(prisma.folder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ ownerUserId: "user-1" }),
      }),
    );
    expect(prisma.file.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ ownerUserId: "user-1" }),
      }),
    );
  });

  it("produces a valid (empty) zip for an empty folder without downloading anything", async () => {
    prisma.folder.findMany.mockResolvedValue([] as never);
    prisma.file.findMany.mockResolvedValue([] as never);

    const zip = await run({ rootFolderId: "root", folderName: "Empty" });

    // End-of-central-directory signature marks a well-formed zip.
    expect(zip.includes(Buffer.from("PK\x05\x06", "latin1"))).toBe(true);
    expect(entryNames(zip)).toEqual([]);
    expect(storage.download).not.toHaveBeenCalled();
  });

  it("keeps an empty subfolder as a directory entry", async () => {
    prisma.folder.findMany.mockImplementation(
      tree({ root: [{ id: "sub", name: "Empty" }] }),
    );
    prisma.file.findMany.mockResolvedValue([] as never);

    const zip = await run({ rootFolderId: "root", folderName: "Root" });

    expect(entryNames(zip)).toEqual(["Empty/"]);
  });

  it("never lets a name climb out of the extraction directory", async () => {
    prisma.folder.findMany.mockImplementation(
      tree({ root: [{ id: "sub", name: ".." }] }),
    );
    prisma.file.findMany.mockResolvedValue([
      { filename: "../../etc/x", objectKey: "k1", folderId: "root" },
      { filename: "evil.txt", objectKey: "k2", folderId: "sub" },
    ] as never);

    const zip = await run({ rootFolderId: "root", folderName: "Root" });

    expect(entryNames(zip)).toEqual(["_/", ".._.._etc_x", "_/evil.txt"]);
  });

  it("numbers files that share a name in one folder", async () => {
    prisma.folder.findMany.mockResolvedValue([] as never);
    prisma.file.findMany.mockResolvedValue([
      { filename: "a.txt", objectKey: "k1", folderId: "root" },
      { filename: "A.txt", objectKey: "k2", folderId: "root" },
    ] as never);

    const zip = await run({ rootFolderId: "root", folderName: "Root" });

    expect(entryNames(zip)).toEqual(["a.txt", "A (2).txt"]);
  });

  it("has at most one storage download open at a time", async () => {
    prisma.folder.findMany.mockResolvedValue([] as never);
    prisma.file.findMany.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({
        filename: `f${i}.txt`,
        objectKey: `k${i}`,
        folderId: "root",
      })) as never,
    );
    let open = 0;
    let maxOpen = 0;
    storage.download.mockImplementation(() => {
      open += 1;
      maxOpen = Math.max(maxOpen, open);
      const stream = Readable.from(Buffer.from("content"));
      stream.on("end", () => (open -= 1));
      return Promise.resolve({ stream });
    });

    const zip = await run({ rootFolderId: "root", folderName: "Root" });

    expect(entryNames(zip)).toHaveLength(5);
    expect(maxOpen).toBe(1);
  });

  describe("when something fails mid-zip", () => {
    beforeEach(() => {
      prisma.folder.findMany.mockResolvedValue([] as never);
      prisma.file.findMany.mockResolvedValue([
        { filename: "a.txt", objectKey: "k1", folderId: "root" },
        { filename: "b.txt", objectKey: "k2", folderId: "root" },
        { filename: "c.txt", objectKey: "k3", folderId: "root" },
      ] as never);
    });

    it("cuts the response when a storage download is refused, without crashing", async () => {
      storage.download
        .mockImplementationOnce(() =>
          Promise.resolve({ stream: Readable.from(Buffer.from("ok")) }),
        )
        .mockImplementationOnce(() => Promise.reject(new Error("NoSuchKey")));
      const res = makeRes();

      await expect(
        service.streamFolderAsZip(res as never, {
          rootFolderId: "root",
          folderName: "Root",
        }),
      ).resolves.toBeUndefined();

      expect(res.destroyed).toBe(true);
      expect(storage.download).toHaveBeenCalledTimes(2);
    });

    it("cuts the response when a storage stream errors halfway", async () => {
      storage.download.mockImplementationOnce(() => {
        const stream = new PassThrough();
        stream.write("partial");
        setImmediate(() => stream.destroy(new Error("socket hang up")));
        return Promise.resolve({ stream });
      });
      const res = makeRes();

      await service.streamFolderAsZip(res as never, {
        rootFolderId: "root",
        folderName: "Root",
      });

      expect(res.destroyed).toBe(true);
      expect(storage.download).toHaveBeenCalledTimes(1);
    });

    it("releases the open storage stream and stops when the client goes away", async () => {
      const stalled = new PassThrough(); // never ends
      storage.download.mockImplementationOnce(() => {
        setImmediate(() => res.destroy()); // the client closes the tab
        return Promise.resolve({ stream: stalled });
      });
      const res = makeRes();

      await service.streamFolderAsZip(res as never, {
        rootFolderId: "root",
        folderName: "Root",
      });

      expect(stalled.destroyed).toBe(true);
      expect(storage.download).toHaveBeenCalledTimes(1);
    });
  });

  describe("zipSegment", () => {
    it.each([
      ["a/b", "a_b"],
      ["a\\b", "a_b"],
      ["..", "_"],
      [".", "_"],
      ["   ", "_"],
      ["notes.md", "notes.md"],
    ])("%s → %s", (input, expected) => {
      expect(zipSegment(input)).toBe(expected);
    });
  });

  describe("streamOwnedFolder", () => {
    it("404s a folder that isn't the caller's, without touching the response", async () => {
      prisma.folder.findFirst.mockResolvedValue(null);
      const res = makeRes();

      await expect(
        service.streamOwnedFolder(res as never, "user-1", "folder-1"),
      ).rejects.toThrow(NotFoundException);

      expect(prisma.folder.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "folder-1", ownerUserId: "user-1", deletedAt: null },
        }),
      );
      expect(prisma.file.findMany).not.toHaveBeenCalled();
    });
  });

  describe("streamAnyFolder (admin)", () => {
    it("zips only the folder owner's content, whoever asks", async () => {
      prisma.folder.findFirst.mockResolvedValue({
        name: "Theirs",
        ownerUserId: "owner-9",
      } as never);
      prisma.folder.findMany.mockResolvedValue([] as never);
      prisma.file.findMany.mockResolvedValue([] as never);
      const res = makeRes();
      const finished = new Promise<void>((resolve) =>
        res.on("finish", () => resolve()),
      );

      await service.streamAnyFolder(res as never, "folder-1");
      await finished;

      expect(prisma.folder.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "folder-1", deletedAt: null },
        }),
      );
      expect(prisma.folder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ ownerUserId: "owner-9" }),
        }),
      );
      expect(prisma.file.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ ownerUserId: "owner-9" }),
        }),
      );
    });

    it("404s a folder that doesn't exist or is in the trash", async () => {
      prisma.folder.findFirst.mockResolvedValue(null);

      await expect(
        service.streamAnyFolder(makeRes() as never, "folder-1"),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.file.findMany).not.toHaveBeenCalled();
    });
  });
});
