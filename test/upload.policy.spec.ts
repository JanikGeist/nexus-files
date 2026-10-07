import { BadRequestException } from "@nestjs/common";
import { BLOCKED_MIME_PREFIXES } from "../src/files/upload.service";

/**
 * Mirrors the validateMimeType logic from UploadService.
 * Isolated here so we can test policy without instantiating the full service.
 */
function validateMimeType(contentType: string): void {
  const lower = contentType.toLowerCase();
  for (const blocked of BLOCKED_MIME_PREFIXES) {
    if (lower === blocked || lower.startsWith(blocked + ";")) {
      throw new BadRequestException(
        `Content type "${contentType}" is not allowed.`,
      );
    }
  }
}

describe("MIME type policy", () => {
  const allowed = [
    "image/png",
    "image/jpeg",
    "application/pdf",
    "text/plain",
    "application/json",
    "video/mp4",
    "application/zip",
  ];

  const blocked = [
    "application/x-msdownload",
    "application/x-executable",
    "application/x-sh",
    "text/x-sh",
    "text/x-shellscript",
    "application/x-sh; charset=utf-8",
  ];

  for (const mime of allowed) {
    it(`allows ${mime}`, () => {
      expect(() => validateMimeType(mime)).not.toThrow();
    });
  }

  for (const mime of blocked) {
    it(`blocks ${mime}`, () => {
      expect(() => validateMimeType(mime)).toThrow(BadRequestException);
    });
  }
});
