import { Readable } from "stream";
import type { DeepMockProxy } from "jest-mock-extended";
import { mockDeep } from "jest-mock-extended";
import type { File } from "@prisma/client";
import { UploadService } from "../../src/files/upload.service";
import type { PrismaService } from "../../src/prisma/prisma.service";
import type { StorageAdapter } from "../../src/storage/storage.interface";
import type { ResourceOwnerClientService } from "../../src/sharing/resource-owner-client.service";

describe("UploadService owner of record", () => {
  let prisma: DeepMockProxy<PrismaService>;
  let storage: DeepMockProxy<StorageAdapter>;
  let resourceOwners: DeepMockProxy<ResourceOwnerClientService>;
  let service: UploadService;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    storage = mockDeep<StorageAdapter>();
    resourceOwners = mockDeep<ResourceOwnerClientService>();
    service = new UploadService(
      prisma as unknown as PrismaService,
      storage,
      resourceOwners as unknown as ResourceOwnerClientService,
    );
    prisma.file.create.mockResolvedValue({ id: "file-9" } as File);
  });

  it("registers an uploaded file with nexus-sharing under its uploader", async () => {
    const file = await service.upload(
      "user-1",
      { filename: "a.txt", contentType: "text/plain", sizeBytes: 1 },
      Readable.from(["x"]),
    );

    expect(file.id).toBe("file-9");
    expect(resourceOwners.register).toHaveBeenCalledWith(
      "file",
      "file-9",
      "user-1",
    );
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });
});
