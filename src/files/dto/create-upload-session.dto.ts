import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100 MB

/**
 * MIME type prefixes and patterns that are blocked for security reasons.
 * No AV scanner in v1 — block known executable/script classes by content type,
 * and browser-renderable types that could enable stored XSS if a raw object URL
 * is ever opened directly (defense-in-depth alongside Content-Disposition: attachment).
 */
export const BLOCKED_MIME_PREFIXES = [
  // Executables and native code
  'application/x-msdownload',
  'application/x-executable',
  'application/x-elf',
  'application/x-mach-binary',
  'application/x-dosexec',
  'application/vnd.microsoft.portable-executable',
  // Shell and scripting languages
  'application/x-sh',
  'application/x-shellscript',
  'application/x-perl',
  'application/x-python',
  'application/x-ruby',
  'application/x-bat',
  'application/x-com',
  'text/x-script',
  'text/x-sh',
  'text/x-shellscript',
  // Server-side scripts
  'application/x-php',
  'application/x-httpd-php',
  'text/x-php',
  // Browser-renderable types — XSS risk if served directly from storage
  'text/html',
  'image/svg+xml',
  'application/javascript',
  'application/x-javascript',
  'text/javascript',
];

export class CreateUploadSessionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  @Matches(/^[^\x00-\x1f\x7f]+$/, { message: 'Filename must not contain control characters' })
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
