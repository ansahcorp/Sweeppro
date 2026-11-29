/**
 * Who may edit a portfolio product.
 *
 * A portfolio is created by a liquidity manager with `managerId = req.userId`,
 * so it belongs to that manager: another manager must not be able to rewrite
 * its APY, capacity or status. Admins keep platform-wide override.
 *
 * Callers answer 404 (not 403) on refusal so a manager cannot probe for the ids
 * of products they do not own.
 */
export function canEditPortfolio(
  caller: { role?: string; userId?: string },
  portfolio: { managerId?: string | null } | null | undefined,
): boolean {
  if (!portfolio) return false;
  if (caller.role === 'admin') return true;
  return !!caller.userId && portfolio.managerId === caller.userId;
}
