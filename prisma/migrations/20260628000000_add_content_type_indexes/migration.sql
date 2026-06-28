-- CreateIndex
CREATE INDEX `idx_file_folder_content_type` ON `files`(`folder_id`, `content_type`);

-- CreateIndex
CREATE INDEX `idx_file_owner_deleted_content_type` ON `files`(`owner_user_id`, `deleted_at`, `content_type`);
