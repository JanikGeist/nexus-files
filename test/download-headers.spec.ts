import type { Response } from "express";
import {
  resolveContentType,
  buildContentDisposition,
  setDownloadHeaders,
  setThumbnailHeaders,
} from "../src/common/download-headers";

function fakeResponse() {
  const headers: Record<string, string> = {};
  const res = {
    setHeader: (name: string, value: string) => {
      headers[name.toLowerCase()] = value;
    },
  } as unknown as Response;
  return { res, headers };
}

describe("resolveContentType", () => {
  it("keeps a meaningful stored type", () => {
    expect(resolveContentType("photo.jpg", "image/png")).toBe("image/png");
    expect(resolveContentType("clip.mp4", "video/mp4")).toBe("video/mp4");
  });

  it("recovers image/video MIME from the extension when the stored type is generic", () => {
    // Mobile camera uploads frequently arrive with an empty or octet-stream type.
    expect(
      resolveContentType("IMG_1234.HEIC", "application/octet-stream"),
    ).toBe("image/heic");
    expect(resolveContentType("holiday.JPG", "")).toBe("image/jpeg");
    expect(resolveContentType("clip.mov", null)).toBe("video/quicktime");
    expect(resolveContentType("clip.mp4", "binary/octet-stream")).toBe(
      "video/mp4",
    );
  });

  it("falls back to octet-stream for unknown extensions and no extension", () => {
    expect(resolveContentType("archive.xyz", "")).toBe(
      "application/octet-stream",
    );
    expect(resolveContentType("noext", "")).toBe("application/octet-stream");
  });
});

describe("buildContentDisposition", () => {
  it("emits an ASCII fallback plus a UTF-8 filename* for non-ASCII names", () => {
    expect(buildContentDisposition("Übung.jpg", "attachment")).toBe(
      "attachment; filename=\"_bung.jpg\"; filename*=UTF-8''%C3%9Cbung.jpg",
    );
  });

  it("does not leave percent-encoding in the literal filename for plain names", () => {
    expect(buildContentDisposition("holiday photo.jpg", "attachment")).toBe(
      "attachment; filename=\"holiday photo.jpg\"; filename*=UTF-8''holiday%20photo.jpg",
    );
  });

  it("supports inline disposition", () => {
    expect(buildContentDisposition("a.png", "inline")).toBe(
      "inline; filename=\"a.png\"; filename*=UTF-8''a.png",
    );
  });

  it("neutralises quotes and backslashes in the ASCII fallback", () => {
    expect(buildContentDisposition('a"b\\c.png', "attachment")).toBe(
      "attachment; filename=\"a_b_c.png\"; filename*=UTF-8''a%22b%5Cc.png",
    );
  });
});

describe("untrusted content headers", () => {
  it("serves downloads with nosniff and a sandboxing CSP", () => {
    const { res, headers } = fakeResponse();
    setDownloadHeaders(res, {
      filename: "page.html",
      contentType: "text/html",
      disposition: "attachment",
    });
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["content-security-policy"]).toBe(
      "default-src 'none'; sandbox",
    );
    expect(headers["content-disposition"]).toMatch(/^attachment;/);
  });

  it("serves thumbnails with nosniff and a sandboxing CSP", () => {
    const { res, headers } = fakeResponse();
    setThumbnailHeaders(res, "image/webp");
    expect(headers["content-type"]).toBe("image/webp");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["content-security-policy"]).toBe(
      "default-src 'none'; sandbox",
    );
  });
});
