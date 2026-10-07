import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsUUID } from "class-validator";

export class BulkFolderIdsDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @IsUUID("4", { each: true })
  ids!: string[];
}
