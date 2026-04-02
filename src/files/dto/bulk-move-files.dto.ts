import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsOptional,
  IsUUID,
  ValidateIf,
} from 'class-validator';

export class BulkMoveFilesDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  ids!: string[];

  /** null = move to root (no folder) */
  @IsOptional()
  @ValidateIf((o: BulkMoveFilesDto) => o.folderId !== null)
  @IsUUID()
  folderId!: string | null;
}
