-- Plan assignments used to be recorded as `user.plan.changed` with no payload,
-- so support could see that a plan moved but not what it moved from or to.
-- The column is explanatory: the audit hash covers actor/action/target/time.
ALTER TABLE `AuditEntry`
  ADD COLUMN `detail` VARCHAR(255) NULL;
