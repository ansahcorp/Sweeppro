-- Pass-through custody migration.
--
-- The app never holds funds: wallets are read-only mirrors of linked bank
-- accounts and every money movement is a two-phase MoneyInstruction. Any
-- Wallet.balance still carrying a custodial figure is written off to zero —
-- the money was always in the user's bank accounts — with one AuditEntry per
-- affected wallet recording the adjustment for traceability.

ALTER TABLE `MoneyInstruction`
  ADD COLUMN `interestAmount` DECIMAL(18, 2) NOT NULL DEFAULT 0;

INSERT INTO `AuditEntry` (`id`, `actorId`, `action`, `entityType`, `entityId`, `detail`, `createdAt`)
SELECT CONCAT('audmig-', `id`),
       `userId`,
       'wallet.balance.zeroed',
       'wallet',
       `id`,
       CONCAT('Pass-through custody migration: custodial wallet balance ', `balance`, ' ', `currency`,
              ' reconciled to zero — funds remain in the user''s linked bank accounts.'),
       NOW(3)
FROM `Wallet`
WHERE `balance` <> 0;

UPDATE `Wallet`
SET `balance` = 0, `updatedAt` = NOW(3)
WHERE `balance` <> 0;
