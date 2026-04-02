import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsOptional,
  IsUUID,
  ValidateIf,
} from 'class-validator';

export class BulkMoveFoldersDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  ids!: string[];

  /** null = move to root */
  @IsOptional()
  @ValidateIf((o: BulkMoveFoldersDto) => o.parentId !== null)
  @IsUUID()
  parentId!: string | null;
}
