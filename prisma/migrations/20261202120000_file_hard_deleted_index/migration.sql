-- Lets the daily purge find hard-deleted file rows without scanning the table.
CREATE INDEX `idx_file_hard_deleted` ON `files`(`hard_deleted_at`);
