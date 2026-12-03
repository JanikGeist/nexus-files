import { ValidationPipe } from "@nestjs/common";
import { ThumbnailQueryDto } from "../src/files/dto/thumbnail-query.dto";

// The app's own pipe settings (src/app.setup.ts): unknown query fields are a 400.
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});
const parse = (query: object) =>
  pipe.transform(query, { type: "query", metatype: ThumbnailQueryDto });

describe("ThumbnailQueryDto", () => {
  it("reads width and height as numbers", async () => {
    await expect(parse({ width: "32", height: "48" })).resolves.toMatchObject({
      width: 32,
      height: 48,
    });
  });

  it("accepts none, and the share token an <img> sends instead of a header", async () => {
    await expect(parse({})).resolves.toBeDefined();
    await expect(
      parse({ shareToken: "abc", width: "64" }),
    ).resolves.toMatchObject({ width: 64, shareToken: "abc" });
  });

  it("refuses a size that is not a whole number and unknown fields", async () => {
    await expect(parse({ width: "abc" })).rejects.toThrow();
    await expect(parse({ width: "1.5" })).rejects.toThrow();
    await expect(parse({ other: "x" })).rejects.toThrow();
  });
});
