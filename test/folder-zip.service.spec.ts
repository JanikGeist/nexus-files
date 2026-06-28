import { PassThrough, Readable } from "stream";
import type { DeepMockProxy } from "jest-mock-extended";
import { mockDeep } from "jest-mock-extended";
import { FolderZipService } from "../src/folders/folder-zip.service";
import type { PrismaService } from "../src/prisma/prisma.service";
import type { StorageAdapter } from "../src/storage/storage.interface";

// A minimal Express-Response stand-in that captures everything written to it.
function makeRes() {
  const pass = new PassThrough();
  const chunks: Buffer[] = [];
  pass.on("data", (c: Buffer) => chunks.push(c));
  const res = pass as unknown as {
    status: () => typeof res;
    setHeader: () => typeof res;
    getBuffer: () => Buffer;
    on: PassThrough["on"];
  };
  res.status = () => res;
  res.setHeader = () => res;
  res.getBuffer = () => Buffer.concat(chunks);
  return res;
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
    prisma.folder.findMany.mockImplementation((args) => {
      const parentId = (args as { where: { parentId: string } }).where.parentId;
      if (parentId === "root")
        return Promise.resolve([{ id: "sub", name: "Sub" }]) as never;
      return Promise.resolve([]) as never;
    });
    prisma.file.findMany.mockResolvedValue([
      { filename: "a.txt", objectKey: "key-a", folderId: "root" },
      { filename: "b.txt", objectKey: "key-b", folderId: "sub" },
    ] as never);

    const buf = await run({ rootFolderId: "root", folderName: "Root" });
    const asText = buf.toString("latin1");

    // Entry names live uncompressed in the zip local file headers.
    expect(asText).toContain("a.txt");
    expect(asText).toContain("Sub/b.txt");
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

    const buf = await run({ rootFolderId: "root", folderName: "Empty" });

    // End-of-central-directory signature marks a well-formed zip.
    expect(buf.includes(Buffer.from("PK\x05\x06", "latin1"))).toBe(true);
    expect(storage.download).not.toHaveBeenCalled();
  });
});
