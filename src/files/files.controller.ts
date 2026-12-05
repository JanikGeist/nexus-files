import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ThumbnailQueryDto } from "./dto/thumbnail-query.dto";
import {
  CurrentIdentity,
  ForwardedIdentityGuard,
  type Identity,
} from "@nexusofconstructs/authz";
import type { Response } from "express";
import { FilesService } from "./files.service";
import { UpdateFileDto } from "./dto/update-file.dto";
import { ListFilesQueryDto } from "./dto/list-files-query.dto";
import { BulkFileIdsDto } from "./dto/bulk-file-ids.dto";
import { BulkMoveFilesDto } from "./dto/bulk-move-files.dto";
import { streamToResponse } from "../common/stream-to-response";
import {
  setDownloadHeaders,
  setThumbnailHeaders,
} from "../common/download-headers";

@Controller("files")
@UseGuards(ForwardedIdentityGuard)
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Get()
  list(
    @CurrentIdentity() identity: Identity,
    @Query() query: ListFilesQueryDto,
  ) {
    return this.files.listByFolder(identity.userId, query);
  }

  // Bulk routes must come before /:id to avoid "bulk" being matched as a param
  @Delete("bulk")
  @HttpCode(HttpStatus.NO_CONTENT)
  bulkDelete(
    @CurrentIdentity() identity: Identity,
    @Body() dto: BulkFileIdsDto,
  ) {
    return this.files.bulkDelete(identity.userId, dto.ids);
  }

  @Patch("bulk/move")
  @HttpCode(HttpStatus.NO_CONTENT)
  bulkMove(
    @CurrentIdentity() identity: Identity,
    @Body() dto: BulkMoveFilesDto,
  ) {
    return this.files.bulkMove(identity.userId, dto.ids, dto.folderId ?? null);
  }

  @Get(":id")
  get(@CurrentIdentity() identity: Identity, @Param("id") id: string) {
    return this.files.get(identity.userId, id);
  }

  @Get(":id/download-url")
  downloadUrl(@CurrentIdentity() identity: Identity, @Param("id") id: string) {
    return this.files.getDownloadUrl(identity.userId, id);
  }

  @Get(":id/content")
  async streamContent(
    @CurrentIdentity() identity: Identity,
    @Param("id") id: string,
    @Headers("range") range: string | undefined,
    @Res() res: Response,
  ) {
    const result = await this.files.streamDownload(identity.userId, id, range);
    res.status(result.statusCode);
    setDownloadHeaders(res, {
      filename: result.filename,
      contentType: result.contentType,
      sizeBytes: result.sizeBytes,
      disposition: "attachment",
      contentRange: result.contentRange,
    });
    streamToResponse(result.stream, res);
  }

  @Get(":id/thumbnail")
  async streamThumbnail(
    @CurrentIdentity() identity: Identity,
    @Param("id") id: string,
    @Query() size: ThumbnailQueryDto,
    @Res() res: Response,
  ) {
    const result = await this.files.streamThumbnail(identity.userId, id, size);
    if (!result)
      throw new NotFoundException("No thumbnail available for this file type");
    setThumbnailHeaders(res, result.contentType);
    streamToResponse(result.stream, res);
  }

  @Patch(":id")
  update(
    @CurrentIdentity() identity: Identity,
    @Param("id") id: string,
    @Body() dto: UpdateFileDto,
  ) {
    return this.files.update(identity.userId, id, dto);
  }

  @Delete(":id")
  softDelete(@CurrentIdentity() identity: Identity, @Param("id") id: string) {
    return this.files.softDelete(identity.userId, id);
  }
}
