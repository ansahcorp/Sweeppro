-- Revenue-share pricing: interest share % locked at sweep placement.
ALTER TABLE "SweepTransaction" ADD COLUMN "sharePct" DECIMAL(6,4) NULL;
