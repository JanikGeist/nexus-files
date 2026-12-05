/**
 * Registers ownership of every file and folder that predates the resource owner
 * registry in nexus-sharing.
 *
 * Until a resource is registered, nexus-sharing falls back to the owner stamped
 * on its existing shares — and refuses outright if it has none. So an old file
 * nobody has shared yet is unshareable until this has run.
 *
 * Idempotent and re-runnable: registration is an upsert, so re-running it after
 * a partial failure is the documented remedy.
 *
 * Exits non-zero and lists what failed if any registration did not go through.
 *
 *   npm run backfill:resource-owners   (in the built image: node dist/scripts/backfill-resource-owners.js)
 */
import {
  ServiceTokenClient,
  resolveAuthzOptions,
} from "@nexusofconstructs/authz";
import { PrismaClient } from "@prisma/client";
import { ResourceOwnerClientService } from "../src/sharing/resource-owner-client.service";

const BATCH = 500;

async function main(): Promise<void> {
  if (!process.env["NEXUS_SHARING_INTERNAL_URL"]) {
    throw new Error(
      "NEXUS_SHARING_INTERNAL_URL is not set — nothing would be registered",
    );
  }

  const prisma = new PrismaClient();
  const client = new ResourceOwnerClientService(
    new ServiceTokenClient(
      resolveAuthzOptions({ serviceName: "nexus-files", callsServices: true }),
    ),
  );

  const failed: string[] = [];
  const tryRegister = async (
    type: "file" | "folder",
    id: string,
    ownerUserId: string,
  ): Promise<boolean> => {
    try {
      await client.registerOrThrow(type, id, ownerUserId);
      return true;
    } catch (err: unknown) {
      failed.push(`${type} ${id}: ${(err as Error).message}`);
      return false;
    }
  };

  try {
    // Soft-deleted rows are kept: they are restorable, and a restored file
    // whose ownership was forgotten would come back unshareable.
    let files = 0;
    let fileCursor: string | undefined;
    for (;;) {
      const page = await prisma.file.findMany({
        where: { hardDeletedAt: null },
        select: { id: true, ownerUserId: true },
        orderBy: { id: "asc" },
        take: BATCH,
        ...(fileCursor ? { cursor: { id: fileCursor }, skip: 1 } : {}),
      });
      if (page.length === 0) break;

      for (const file of page) {
        if (await tryRegister("file", file.id, file.ownerUserId)) files += 1;
      }
      fileCursor = page[page.length - 1]?.id;
      console.log(`  files: ${files}`);
    }

    let folders = 0;
    let folderCursor: string | undefined;
    for (;;) {
      const page = await prisma.folder.findMany({
        select: { id: true, ownerUserId: true },
        orderBy: { id: "asc" },
        take: BATCH,
        ...(folderCursor ? { cursor: { id: folderCursor }, skip: 1 } : {}),
      });
      if (page.length === 0) break;

      for (const folder of page) {
        if (await tryRegister("folder", folder.id, folder.ownerUserId))
          folders += 1;
      }
      folderCursor = page[page.length - 1]?.id;
      console.log(`  folders: ${folders}`);
    }

    console.log(`Registered ${files} file(s) and ${folders} folder(s).`);
    if (failed.length > 0) {
      console.log(`\n${failed.length} failed — re-run to retry:\n`);
      for (const line of failed) console.log(`  ${line}`);
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
