import {
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateIf,
} from "class-validator";

export class UpdateFolderDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name?: string;

  /** null = move to root */
  @IsOptional()
  @ValidateIf((o: UpdateFolderDto) => o.parentId !== null)
  @IsUUID()
  parentId?: string | null;
}
