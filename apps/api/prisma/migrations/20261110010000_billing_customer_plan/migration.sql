-- Which plan a user is on belongs to that user. Before this column the plan was
-- a single process-wide value (`billing.planId`), so one account changing plan
-- changed the entitlements and fee rate of every other account.
ALTER TABLE `BillingCustomer`
  ADD COLUMN `planId` VARCHAR(20) NOT NULL DEFAULT 'professional';
