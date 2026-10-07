import { buildFileTypeWhere } from "../src/files/file-type-filter";

describe("buildFileTypeWhere", () => {
  it("returns undefined for all / missing / unknown (no filtering)", () => {
    expect(buildFileTypeWhere("all")).toBeUndefined();
    expect(buildFileTypeWhere(undefined)).toBeUndefined();
    expect(buildFileTypeWhere("")).toBeUndefined();
    expect(buildFileTypeWhere("nonsense")).toBeUndefined();
  });

  it("maps prefix categories to a startsWith condition", () => {
    expect(buildFileTypeWhere("image")).toEqual({
      contentType: { startsWith: "image/" },
    });
    expect(buildFileTypeWhere("video")).toEqual({
      contentType: { startsWith: "video/" },
    });
    expect(buildFileTypeWhere("audio")).toEqual({
      contentType: { startsWith: "audio/" },
    });
  });

  it("maps document to an OR over text/pdf/office types", () => {
    const where = buildFileTypeWhere("document");
    expect(where?.OR).toEqual(
      expect.arrayContaining([
        { contentType: { startsWith: "text/" } },
        { contentType: "application/pdf" },
        { contentType: { contains: "word" } },
        { contentType: { contains: "excel" } },
        { contentType: { contains: "spreadsheet" } },
      ]),
    );
  });

  it("maps other to NOT of all known categories", () => {
    const where = buildFileTypeWhere("other");
    expect(where).toHaveProperty("NOT");
    const notOr = (where as { NOT: { OR: unknown[] } }).NOT.OR;
    expect(notOr).toEqual(
      expect.arrayContaining([
        { contentType: { startsWith: "image/" } },
        { contentType: { startsWith: "video/" } },
        { contentType: { startsWith: "audio/" } },
      ]),
    );
  });
});
