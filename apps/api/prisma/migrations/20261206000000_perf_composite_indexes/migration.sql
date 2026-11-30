-- Composite indexes for the dominant query patterns:
--   SweepTransaction: WHERE userId = ? AND sweptOutAt >= ? ORDER BY sweptOutAt
--   MoneyInstruction: WHERE userId = ? AND status = ? (reservation checks)
CREATE INDEX `SweepTransaction_userId_sweptOutAt_idx` ON `SweepTransaction`(`userId`, `sweptOutAt`);
CREATE INDEX `MoneyInstruction_userId_status_idx` ON `MoneyInstruction`(`userId`, `status`);
