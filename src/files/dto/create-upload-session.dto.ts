import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100 MB

/**
 * MIME type prefixes and patterns that are blocked for security reasons.
 * No AV scanner in v1 — block known executable/script classes by content type.
 */
export const BLOCKED_MIME_PREFIXES = [
  'application/x-msdownload',
  'application/x-executable',
  'application/x-elf',
  'application/x-mach-binary',
  'application/x-dosexec',
  'application/x-sh',
  'application/x-shellscript',
  'application/x-perl',
  'application/x-python',
  'application/x-ruby',
  'application/x-bat',
  'application/x-com',
  'application/vnd.microsoft.portable-executable',
  'text/x-script',
  'text/x-sh',
  'text/x-shellscript',
];

export class CreateUploadSessionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  filename!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_FILE_SIZE)
  sizeBytes!: number;

  @IsString()
  @MinLength(3)
  @MaxLength(127)
  contentType!: string;

  @IsOptional()
  @IsUUID()
  folderId?: string;
}
