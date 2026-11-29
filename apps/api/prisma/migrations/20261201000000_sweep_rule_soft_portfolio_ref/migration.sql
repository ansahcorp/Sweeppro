-- SweepRule.portfolioId becomes a soft reference: allocations may target repo
-- venues whose ids live outside the Portfolio table, so the FK is dropped.
-- The column, index usage and all existing rows are unchanged.
ALTER TABLE `SweepRule` DROP FOREIGN KEY `SweepRule_portfolioId_fkey`;
