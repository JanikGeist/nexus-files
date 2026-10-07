import {
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from "class-validator";

export class UpdateFileDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  @Matches(/^[^\x00-\x1f\x7f]+$/, {
    message: "Filename must not contain control characters",
  })
  filename?: string;

  @IsOptional()
  @IsUUID()
  folderId?: string | null;
}
