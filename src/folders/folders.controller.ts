import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import {
  CurrentIdentity,
  ForwardedIdentityGuard,
  type Identity,
} from "@janikgeist/nexus-authz";
import { FoldersService } from "./folders.service";
import { FolderZipService } from "./folder-zip.service";
import { CreateFolderDto } from "./dto/create-folder.dto";
import { UpdateFolderDto } from "./dto/update-folder.dto";
import { ListChildrenQueryDto } from "./dto/list-children-query.dto";
import { BulkFolderIdsDto } from "./dto/bulk-folder-ids.dto";
import { BulkMoveFoldersDto } from "./dto/bulk-move-folders.dto";

@Controller("folders")
@UseGuards(ForwardedIdentityGuard)
export class FoldersController {
  constructor(
    private readonly folders: FoldersService,
    private readonly folderZip: FolderZipService,
  ) {}

  @Post()
  create(@CurrentIdentity() identity: Identity, @Body() dto: CreateFolderDto) {
    return this.folders.create(identity.userId, dto);
  }

  @Get("root")
  listRoot(
    @CurrentIdentity() identity: Identity,
    @Query() query: ListChildrenQueryDto,
  ) {
    return this.folders.listRootFolders(
      identity.userId,
      query.cursor,
      query.limit ?? 50,
    );
  }

  // Bulk routes must come before /:id to avoid "bulk" being matched as a param
  @Delete("bulk")
  @HttpCode(HttpStatus.NO_CONTENT)
  bulkDelete(
    @CurrentIdentity() identity: Identity,
    @Body() dto: BulkFolderIdsDto,
  ) {
    return this.folders.bulkDelete(identity.userId, dto.ids);
  }

  @Patch("bulk/move")
  @HttpCode(HttpStatus.NO_CONTENT)
  bulkMove(
    @CurrentIdentity() identity: Identity,
    @Body() dto: BulkMoveFoldersDto,
  ) {
    return this.folders.bulkMove(
      identity.userId,
      dto.ids,
      dto.parentId ?? null,
    );
  }

  @Get(":id")
  get(@CurrentIdentity() identity: Identity, @Param("id") id: string) {
    return this.folders.get(identity.userId, id);
  }

  @Get(":id/children")
  listChildren(
    @CurrentIdentity() identity: Identity,
    @Param("id") id: string,
    @Query() query: ListChildrenQueryDto,
  ) {
    return this.folders.listChildren(
      identity.userId,
      id,
      query.cursor,
      query.limit ?? 50,
    );
  }

  @Get(":id/download")
  async download(
    @CurrentIdentity() identity: Identity,
    @Param("id") id: string,
    @Res() res: Response,
  ) {
    const folder = await this.folders.get(identity.userId, id); // ownership check
    await this.folderZip.streamFolderAsZip(res, {
      rootFolderId: id,
      folderName: folder.name,
      ownerUserId: identity.userId,
    });
  }

  @Patch(":id")
  update(
    @CurrentIdentity() identity: Identity,
    @Param("id") id: string,
    @Body() dto: UpdateFolderDto,
  ) {
    return this.folders.update(identity.userId, id, dto);
  }

  @Delete(":id")
  softDelete(
    @CurrentIdentity() identity: Identity,
    @Param("id") id: string,
    @Query("recursive") recursive?: string,
  ) {
    return this.folders.softDelete(identity.userId, id, recursive === "true");
  }
}
