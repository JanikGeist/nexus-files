import {
  Body,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Query,
  Patch,
  Req,
  Res,
} from "@nestjs/common";
import { ThumbnailQueryDto } from "./dto/thumbnail-query.dto";
import type { Request, Response } from "express";
import type { File } from "@prisma/client";
import { FilesService } from "./files.service";
import { UpdateFileDto } from "./dto/update-file.dto";
import { NotificationBatcherService } from "../notifications/notification-batcher.service";
import { streamToResponse } from "../common/stream-to-response";
import {
  setDownloadHeaders,
  setThumbnailHeaders,
} from "../common/download-headers";

export class SharedFilesControllerBase {
  protected readonly routeBase: string;

  constructor(
    protected readonly files: FilesService,
    protected readonly batcher: NotificationBatcherService,
    routeBase: string,
  ) {
    this.routeBase = routeBase;
  }

  @Get(":id")
  get(@Req() req: Request, @Param("id") id: string) {
    return this.sharedFile(req, id);
  }

  @Get(":id/download-url")
  async getDownloadUrl(@Req() req: Request, @Param("id") id: string) {
    await this.sharedFile(req, id);
    return { downloadUrl: `/api/files/${this.routeBase}/${id}/content` };
  }

  @Get(":id/content")
  async streamContent(
    @Req() req: Request,
    @Param("id") id: string,
    @Headers("range") range: string | undefined,
    @Res() res: Response,
  ) {
    await this.sharedFile(req, id);
    const result = await this.files.adminStreamDownload(id, range);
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

  /**
   * The same small WebP the Files app shows, for a shared file: the share page
   * and the grantee's list use it instead of streaming the original. Same
   * access as `content` (the token must name this file and its owner); 404 when
   * the file type has no thumbnail. The token may travel as `?shareToken`, like
   * for the video player, because an <img> can't send a header.
   */
  @Get(":id/thumbnail")
  async streamThumbnail(
    @Req() req: Request,
    @Param("id") id: string,
    @Query() size: ThumbnailQueryDto,
    @Res() res: Response,
  ) {
    await this.sharedFile(req, id);
    const result = await this.files.adminStreamThumbnail(id, size);
    if (!result)
      throw new NotFoundException("No thumbnail available for this file type");
    setThumbnailHeaders(res, result.contentType);
    streamToResponse(result.stream, res);
  }

  @Patch(":id")
  async update(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() dto: UpdateFileDto,
  ) {
    await this.sharedFile(req, id);
    this.assertPermission(req, "modify", "Renaming requires modify permission");
    // A single shared file has no shared tree to move within, and adminUpdate
    // is unscoped: any folderId here would re-parent the owner's file into
    // whichever folder the caller names, someone else's included.
    if (dto.folderId !== undefined) {
      throw new ForbiddenException("A shared file can't be moved");
    }
    const result = await this.files.adminUpdate(id, dto);
    this.maybeNotify(req, "modify", result.filename);
    return result;
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  async softDelete(@Req() req: Request, @Param("id") id: string) {
    const file = await this.sharedFile(req, id);
    this.assertPermission(req, "delete", "Deleting requires delete permission");
    await this.files.adminSoftDelete(id);
    this.maybeNotify(req, "delete", file.filename);
  }

  /**
   * The file this token was issued for, or a 404.
   *
   * The token names the file and its owner of record (nexus-sharing puts the
   * registry's owner in, not whatever a share row claims). The file has to
   * still belong to that owner: the admin reads below are unscoped, so this is
   * the only thing tying the token to whose file it is. Every mismatch looks
   * like a file that does not exist, so ids can't be probed with a token.
   */
  private async sharedFile(req: Request, requestedId: string): Promise<File> {
    const access = req.shareAccess;
    if (
      !access ||
      access.resourceType !== "file" ||
      access.resourceId !== requestedId ||
      !access.ownerUserId
    ) {
      throw new NotFoundException("File not found");
    }
    const file = await this.files.adminGet(requestedId);
    if (file.ownerUserId !== access.ownerUserId) {
      throw new NotFoundException("File not found");
    }
    return file;
  }

  private assertPermission(
    req: Request,
    permission: keyof NonNullable<Request["shareAccess"]>["permissions"],
    message: string,
  ): void {
    const access = req.shareAccess;
    if (!access || !access.permissions[permission]) {
      throw new ForbiddenException(message);
    }
  }

  private maybeNotify(
    req: Request,
    event: "delete" | "modify",
    filename: string,
  ): void {
    const a = req.shareAccess;
    if (!a || !a.ownerUserId || !a.shareId || a.actorUserId === a.ownerUserId)
      return;
    const flag = event === "delete" ? a.notifyOnDelete : a.notifyOnModify;
    if (!flag) return;
    this.batcher.schedule(
      event,
      filename,
      a.actorUsername ?? "Someone",
      null,
      a.ownerUserId,
      a.shareId,
      a.notifyChannels,
      a.notifyRateLimits,
    );
  }
}
