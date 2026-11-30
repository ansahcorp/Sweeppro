/**
 * The fields a client may change on a bank account.
 *
 * `health` is deliberately absent: it is derived from real connection outcomes
 * (failed sweeps, stale feeds, an explicit reconnect) on the read path, so a
 * client that writes it would be describing its own connection. `verified`,
 * `balance` and `lastSyncAt` are likewise facts about the feed, not settings.
 */
export const BANK_ACCOUNT_EDITABLE_FIELDS = [
  'name',
  'purpose',
  'dailyTransferLimit',
  'monthlyTransferLimit',
  'singleTransferLimit',
] as const;

export type BankAccountUpdate =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; field: string; error: string };

/**
 * Build the PATCH payload for `PATCH /api/accounts/:id`, or reject the request.
 *
 * A derived field is refused rather than silently dropped: a caller that sends
 * `health` must learn it changed nothing, instead of reading its own request
 * back as if it had taken effect.
 */
export function bankAccountUpdate(body: unknown): BankAccountUpdate {
  const input = (body ?? {}) as Record<string, unknown>;
  if (input.health !== undefined) {
    return {
      ok: false,
      field: 'health',
      error: 'health is derived from connection outcomes and cannot be set',
    };
  }
  const data: Record<string, unknown> = {};
  for (const field of BANK_ACCOUNT_EDITABLE_FIELDS) {
    if (input[field] !== undefined) data[field] = input[field];
  }
  return { ok: true, data };
}
