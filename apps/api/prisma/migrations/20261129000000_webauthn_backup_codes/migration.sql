-- Passkeys (WebAuthn credentials) + TOTP backup codes.
-- NOTE: written by hand — the migration chain cannot rebuild from scratch
-- (BillingCustomer and other models were introduced via `db push`, so
-- `migrate dev` shadow-DB validation fails on older migrations). Apply with
-- `prisma db push` or run this SQL directly.

ALTER TABLE `User` ADD COLUMN `backupCodes` TEXT NULL;

CREATE TABLE `WebAuthnCredential` (
  `id`           VARCHAR(191) NOT NULL,
  `userId`       VARCHAR(191) NOT NULL,
  `credentialId` VARCHAR(512) NOT NULL,
  `publicKey`    TEXT NOT NULL,
  `counter`      BIGINT NOT NULL DEFAULT 0,
  `transports`   VARCHAR(120) NULL,
  `deviceName`   VARCHAR(120) NULL,
  `createdAt`    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `lastUsedAt`   DATETIME(3) NULL,
  UNIQUE INDEX `WebAuthnCredential_credentialId_key`(`credentialId`),
  INDEX `WebAuthnCredential_userId_idx`(`userId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `WebAuthnCredential` ADD CONSTRAINT `WebAuthnCredential_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
