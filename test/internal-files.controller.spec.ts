import { InternalFilesController } from '../src/internal/internal-files.controller';
import type { FilesService } from '../src/files/files.service';
import type { File } from '@prisma/client';

function makeFile(overrides: Partial<File> = {}): File {
  return {
    id: 'file-uuid-1',
    ownerUserId: 'owner-1',
    folderId: null,
    filename: 'beach.jpg',
    sizeBytes: BigInt(2048),
    contentType: 'image/jpeg',
    checksumSha256: null,
    storageBackend: 'minio',
    objectKey: 'owner-1/some-uuid',
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    hardDeletedAt: null,
    ...overrides,
  };
}

describe('InternalFilesController', () => {
  it('reports the owner and media type a calling service needs to vet a file id', async () => {
    const files = {
      internalGet: jest.fn().mockResolvedValue(makeFile()),
    } as unknown as FilesService;

    const result = await new InternalFilesController(files).getFile('file-uuid-1');

    expect(result).toEqual({
      id: 'file-uuid-1',
      ownerUserId: 'owner-1',
      filename: 'beach.jpg',
      contentType: 'image/jpeg',
      // A string, not a number: size_bytes is a BigInt and does not survive
      // JSON as one.
      sizeBytes: '2048',
      downloadUrl: '/api/files/files/file-uuid-1/content',
    });
  });
});
