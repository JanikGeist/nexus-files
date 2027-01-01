import {
  BadRequestException,
  Controller,
  Headers,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  CurrentIdentity,
  ForwardedIdentityGuard,
  type Identity,
} from "@nexusofconstructs/authz";
import { ApiQuery } from "@nestjs/swagger";
import type { Request } from "express";
import { UploadService } from "./upload.service";

@Controller("uploads")
@UseGuards(ForwardedIdentityGuard)
export class UploadsController {
  constructor(private readonly uploads: UploadService) {}

  @Post()
  @ApiQuery({ name: "filename", type: String })
  upload(
    @CurrentIdentity() identity: Identity,
    @Query("filename") filename: string | undefined,
    @Query("folderId") folderId: string | undefined,
    @Headers("content-type") contentType: string,
    @Headers("content-length") contentLengthHeader: string,
    @Req() req: Request,
  ) {
    // A repeated parameter arrives as an array. Typed as plain `string`, the
    // validation pipe would join it ("a.txt,b.txt") before this check.
    if (typeof filename !== "string" || filename.trim().length === 0) {
      throw new BadRequestException('Query param "filename" is required.');
    }
    if (folderId !== undefined && typeof folderId !== "string") {
      throw new BadRequestException(
        'Query param "folderId" may be given only once.',
      );
    }

    const sizeBytes = parseInt(contentLengthHeader, 10);
    if (!contentLengthHeader || isNaN(sizeBytes) || sizeBytes <= 0) {
      throw new BadRequestException(
        'Header "Content-Length" must be a positive integer.',
      );
    }

    if (!contentType) {
      throw new BadRequestException('Header "Content-Type" is required.');
    }

    // Strip any charset/boundary suffix for MIME validation (e.g. "text/plain; charset=utf-8")
    const mimeType = (contentType.split(";")[0] ?? contentType).trim();

    return this.uploads.upload(
      identity.userId,
      { filename, contentType: mimeType, sizeBytes, folderId },
      req,
    );
  }
}
