-- Folder listings filter on owner, folder and deleted_at and sort by
-- filename (cursor on id): served in index order instead of reading and
-- sorting every live row of the folder. idx_file_folder and
-- idx_file_owner_deleted are left prefixes of other indexes; folder_id keeps
-- an index leading with it for its foreign key, so the new one is added in
-- the same statement before the old one goes. Each table is changed in one
-- ALTER: secondary index changes run in place without blocking reads or writes.
ALTER TABLE `files`
    ADD INDEX `idx_file_owner_folder_deleted_filename`(`owner_user_id`, `folder_id`, `deleted_at`, `filename`, `id`),
    ADD INDEX `idx_file_folder_deleted_filename`(`folder_id`, `deleted_at`, `filename`, `id`),
    DROP INDEX `idx_file_owner_deleted`,
    DROP INDEX `idx_file_folder`;

-- Root and child folder listings sort by name.
ALTER TABLE `folders`
    ADD INDEX `idx_folder_owner_parent_deleted_name`(`owner_user_id`, `parent_id`, `deleted_at`, `name`);
