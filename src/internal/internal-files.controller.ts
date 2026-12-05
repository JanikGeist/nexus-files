import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ThumbnailQueryDto } from "../files/dto/thumbnail-query.dto";
import { ServiceTokenGuard } from "@nexusofconstructs/authz";
import type { Response } from "express";
import { FilesService } from "../files/files.service";
import { streamToResponse } from "../common/stream-to-response";
import {
  setDownloadHeaders,
  setThumbnailHeaders,
} from "../common/download-headers";

@Controller("internal/files")
@UseGuards(ServiceTokenGuard)
export class InternalFilesController {
  constructor(private readonly files: FilesService) {}

  /**
   * Metadata a calling service needs before it accepts a file id from a user.
   *
   * ownerUserId answers "is this really theirs"; contentType lets the caller
   * apply its own narrower rule than this service's (nexus-vacations only
   * accepts images on a comment) without having to fetch the bytes to find
   * out what they are.
   */
  @Get(":id")
  async getFile(@Param("id") id: string): Promise<{
    id: string;
    ownerUserId: string;
    filename: string;
    contentType: string;
    sizeBytes: string;
    downloadUrl: string;
  }> {
    const file = await this.files.internalGet(id);
    return {
      id: file.id,
      ownerUserId: file.ownerUserId,
      filename: file.filename,
      contentType: file.contentType,
      // Prisma maps size_bytes to BigInt; stringify it here rather than
      // leaning on the global BigInt.toJSON patch, so the type says what the
      // caller actually receives.
      sizeBytes: file.sizeBytes.toString(),
      downloadUrl: `/api/files/files/${file.id}/content`,
    };
  }

  /**
   * The same small WebP the Files app shows (≤ 400 px, generated once and
   * cached), so a calling service can list images without streaming the
   * originals. 404 when the file type has no thumbnail.
   */
  @Get(":id/thumbnail")
  async streamThumbnail(
    @Param("id") id: string,
    @Query() size: ThumbnailQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.files.internalThumbnail(id, size);
    if (!result)
      throw new NotFoundException("No thumbnail available for this file type");
    setThumbnailHeaders(res, result.contentType);
    streamToResponse(result.stream, res);
  }

  @Get(":id/stream")
  async streamFile(
    @Param("id") id: string,
    @Res() res: Response,
  ): Promise<void> {
    const { stream, contentType, sizeBytes, filename } =
      await this.files.internalStream(id);
    setDownloadHeaders(res, {
      filename,
      contentType,
      sizeBytes,
      disposition: "inline",
    });
    streamToResponse(stream, res);
  }
}
