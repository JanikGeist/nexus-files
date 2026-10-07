import { Prisma } from "@prisma/client";

/**
 * Coarse file-type categories used by the list filter. `all` (or anything
 * unrecognised) applies no constraint. Categories match against the stored
 * MIME `contentType`.
 */
export const FILE_TYPES = [
  "all",
  "image",
  "video",
  "audio",
  "document",
  "other",
] as const;

export type FileType = (typeof FILE_TYPES)[number];

// Conditions for the known (non-"other") categories. MySQL's default collation
// is case-insensitive, so LIKE matching needs no normalisation.
const KNOWN: Record<
  Exclude<FileType, "all" | "other">,
  Prisma.FileWhereInput
> = {
  image: { contentType: { startsWith: "image/" } },
  video: { contentType: { startsWith: "video/" } },
  audio: { contentType: { startsWith: "audio/" } },
  document: {
    OR: [
      { contentType: { startsWith: "text/" } },
      { contentType: "application/pdf" },
      { contentType: { contains: "word" } },
      { contentType: { contains: "excel" } },
      { contentType: { contains: "spreadsheet" } },
      { contentType: { contains: "opendocument" } },
      { contentType: { contains: "rtf" } },
    ],
  },
};

/**
 * Returns the partial `where` to merge into a file query for the given type,
 * or `undefined` when no filtering should apply (`all`, missing, or unknown).
 * The result uses top-level `OR`/`NOT` keys, which Prisma AND-s with the other
 * scalar fields of the surrounding `where`.
 */
export function buildFileTypeWhere(
  fileType?: string,
): Prisma.FileWhereInput | undefined {
  if (!fileType || fileType === "all") return undefined;
  if (fileType === "other") {
    return { NOT: { OR: Object.values(KNOWN) } };
  }
  return KNOWN[fileType as keyof typeof KNOWN];
}
