-- CreateTable
CREATE TABLE `MoneyInstruction` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `type` VARCHAR(20) NOT NULL,
    `direction` VARCHAR(4) NOT NULL,
    `amount` DECIMAL(18, 2) NOT NULL,
    `currency` CHAR(3) NOT NULL,
    `feeAmount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    `feeCurrency` CHAR(3) NOT NULL DEFAULT 'USD',
    `accountId` VARCHAR(191) NULL,
    `refType` VARCHAR(20) NULL,
    `refId` VARCHAR(191) NULL,
    `refLabel` VARCHAR(160) NULL,
    `status` VARCHAR(12) NOT NULL DEFAULT 'instructed',
    `idempotencyKey` VARCHAR(80) NULL,
    `instructedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `feedConfirmedAt` DATETIME(3) NULL,
    `resolvedAt` DATETIME(3) NULL,
    `note` VARCHAR(256) NULL,
    `hash` CHAR(64) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `MoneyInstruction_idempotencyKey_key`(`idempotencyKey`),
    INDEX `MoneyInstruction_userId_idx`(`userId`),
    INDEX `MoneyInstruction_status_idx`(`status`),
    INDEX `MoneyInstruction_accountId_idx`(`accountId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `MoneyInstruction` ADD CONSTRAINT `MoneyInstruction_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
