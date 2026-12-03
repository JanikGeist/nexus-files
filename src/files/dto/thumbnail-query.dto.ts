import { IsInt, IsOptional, IsString } from "class-validator";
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

  /**
   * How an <img> on a shared file carries its access token (it can't set a
   * header): read by the share guard, only declared here so the strict query
   * validation lets it through.
   */
  @IsOptional()
  @IsString()
  shareToken?: string;
}
