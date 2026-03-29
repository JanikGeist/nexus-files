import { IsOptional, IsString, Length } from 'class-validator';

export class CompleteUploadDto {
  @IsOptional()
  @IsString()
  @Length(64, 64)
  checksumSha256?: string;
}
