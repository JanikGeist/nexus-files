import { IsInt, IsOptional } from "class-validator";
import { Type } from "class-transformer";

/**
 * `?width&height` on a thumbnail route: the box the caller will show it in, in
 * pixels. Any whole number is accepted and clamped (see `thumbnailSize`), so a
 * caller asking for 5000 gets the largest thumbnail instead of an error; only
 * something that isn't a whole number is a 400.
 */
export class ThumbnailQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  width?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  height?: number;
}
