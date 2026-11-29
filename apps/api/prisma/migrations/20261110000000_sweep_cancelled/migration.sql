-- `cancelled` is a user-initiated stop before deployment, distinct from a
-- system `failed` sweep. Cancels used to be recorded as `failed`, which
-- inflated failure counts, risk flags and account-health deductions.
ALTER TABLE `SweepTransaction`
  MODIFY `status` ENUM('pending','swept_out','returned','earned','failed','cancelled') NOT NULL DEFAULT 'pending';
