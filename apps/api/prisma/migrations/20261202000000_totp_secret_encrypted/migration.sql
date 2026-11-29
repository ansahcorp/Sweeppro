-- TOTP secrets move from plaintext (User.totpSecret BINARY(20)) to ring-encrypted
-- storage (User.totpSecretEnc). The legacy column is kept as a read-only
-- fallback; existing rows are lazily re-encrypted and nulled at startup.
-- NOTE: written by hand — apply with `prisma db push` or run this SQL directly.

ALTER TABLE `User` ADD COLUMN `totpSecretEnc` VARCHAR(191) NULL;
