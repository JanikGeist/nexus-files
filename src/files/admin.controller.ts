import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import { AdminGuard } from "@janikgeist/nexus-authz";
import type { Response } from "express";
import { FoldersService } from "../folders/folders.service";
import { FolderZipService } from "../folders/folder-zip.service";
import { FilesService } from "./files.service";
import { CreateFolderDto } from "../folders/dto/create-folder.dto";
import { UpdateFolderDto } from "../folders/dto/update-folder.dto";
import { ListChildrenQueryDto } from "../folders/dto/list-children-query.dto";
import { UpdateFileDto } from "./dto/update-file.dto";
import { ListFilesQueryDto } from "./dto/list-files-query.dto";
import { streamToResponse } from "../common/stream-to-response";
import { setDownloadHeaders } from "../common/download-headers";

@Controller("admin")
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    private readonly folders: FoldersService,
    private readonly files: FilesService,
    private readonly folderZip: FolderZipService,
  ) {}

  // --- Folder admin routes ---

  @Get("users/:user_id/folders/root")
  listRootFolders(
    @Param("user_id") userId: string,
    @Query() query: ListChildrenQueryDto,
  ) {
    return this.folders.adminListRootFolders(
      userId,
      query.cursor,
      query.limit ?? 50,
    );
  }

  @Get("users/:user_id/folders/:id/children")
  listFolderChildren(
    @Param("id") id: string,
    @Query() query: ListChildrenQueryDto,
  ) {
    return this.folders.adminListChildren(id, query.cursor, query.limit ?? 50);
  }

  @Post("users/:user_id/folders")
  createFolder(@Param("user_id") userId: string, @Body() dto: CreateFolderDto) {
    return this.folders.adminCreate(userId, dto);
  }

  @Patch("folders/:id")
  updateFolder(@Param("id") id: string, @Body() dto: UpdateFolderDto) {
    return this.folders.adminUpdate(id, dto);
  }

  @Delete("folders/:id")
  deleteFolder(
    @Param("id") id: string,
    @Query("recursive") recursive?: string,
  ) {
    return this.folders.adminSoftDelete(id, recursive === "true");
  }

  @Get("folders/:id/download")
  async downloadFolder(@Param("id") id: string, @Res() res: Response) {
    const folder = await this.folders.adminGet(id);
    await this.folderZip.streamFolderAsZip(res, {
      rootFolderId: id,
      folderName: folder.name,
      ownerUserId: folder.ownerUserId,
    });
  }

  // --- File admin routes ---

  @Get("users/:user_id/files")
  listUserFiles(
    @Param("user_id") userId: string,
    @Query() query: ListFilesQueryDto,
  ) {
    return this.files.adminListByUser(userId, query);
  }

  @Get("files/:id")
  getFile(@Param("id") id: string) {
    return this.files.adminGet(id);
  }

  @Get("files/:id/download-url")
  getFileDownloadUrl(@Param("id") id: string) {
    return this.files.adminGetDownloadUrl(id);
  }

  @Get("files/:id/content")
  async streamContent(
    @Param("id") id: string,
    @Headers("range") range: string | undefined,
    @Res() res: Response,
  ) {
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

  @Get("files/:id/thumbnail")
  async streamThumbnail(@Param("id") id: string, @Res() res: Response) {
    const result = await this.files.adminStreamThumbnail(id);
    if (!result)
      throw new NotFoundException("No thumbnail available for this file type");
    res.setHeader("Content-Type", result.contentType);
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    streamToResponse(result.stream, res);
  }

  @Patch("files/:id")
  updateFile(@Param("id") id: string, @Body() dto: UpdateFileDto) {
    return this.files.adminUpdate(id, dto);
  }

  @Delete("files/:id")
  deleteFile(@Param("id") id: string) {
    return this.files.adminSoftDelete(id);
  }
}
