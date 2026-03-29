-- CreateTable
CREATE TABLE `folders` (
    `id` VARCHAR(36) NOT NULL,
    `owner_user_id` VARCHAR(36) NOT NULL,
    `parent_id` VARCHAR(36) NULL,
    `name` VARCHAR(255) NOT NULL,
    `path_cache` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,

    INDEX `idx_folder_owner_deleted`(`owner_user_id`, `deleted_at`),
    INDEX `idx_folder_parent`(`parent_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `files` (
    `id` VARCHAR(36) NOT NULL,
    `owner_user_id` VARCHAR(36) NOT NULL,
    `folder_id` VARCHAR(36) NULL,
    `filename` VARCHAR(255) NOT NULL,
    `size_bytes` BIGINT NOT NULL,
    `content_type` VARCHAR(127) NOT NULL,
    `checksum_sha256` VARCHAR(64) NULL,
    `storage_backend` VARCHAR(50) NOT NULL,
    `object_key` VARCHAR(512) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `hard_deleted_at` DATETIME(3) NULL,

    INDEX `idx_file_owner_deleted`(`owner_user_id`, `deleted_at`),
    INDEX `idx_file_folder`(`folder_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `upload_sessions` (
    `id` VARCHAR(36) NOT NULL,
    `owner_user_id` VARCHAR(36) NOT NULL,
    `folder_id` VARCHAR(36) NULL,
    `filename` VARCHAR(255) NOT NULL,
    `declared_size` BIGINT NOT NULL,
    `declared_type` VARCHAR(127) NOT NULL,
    `storage_backend` VARCHAR(50) NOT NULL,
    `object_key` VARCHAR(512) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `expires_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `idx_upload_owner`(`owner_user_id`),
    INDEX `idx_upload_status_expires`(`status`, `expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `deletion_jobs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `resource_type` VARCHAR(10) NOT NULL,
    `resource_id` VARCHAR(36) NOT NULL,
    `object_key` VARCHAR(512) NULL,
    `storage_backend` VARCHAR(50) NULL,
    `hard_delete_after` DATETIME(3) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `last_error` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `idx_deletion_status_time`(`status`, `hard_delete_after`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `folders` ADD CONSTRAINT `folders_parent_id_fkey` FOREIGN KEY (`parent_id`) REFERENCES `folders`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `files` ADD CONSTRAINT `files_folder_id_fkey` FOREIGN KEY (`folder_id`) REFERENCES `folders`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
