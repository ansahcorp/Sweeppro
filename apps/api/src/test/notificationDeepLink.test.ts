// Notification deep links: reconciliation exception notifications must land on
// the exceptions queue (/app/reconciliation), even when their detail text
// mentions entities (bank_account, wallet, statement) that other overrides map
// elsewhere.

import { describe, it, expect } from 'vitest';
import { notificationDeepLink } from '../index.js';

describe('notification deep links — reconciliation', () => {
  it('maps reconciliation exception (created) to the exceptions queue', () => {
    const link = notificationDeepLink(
      'compliance',
      'Reconciliation exception (balance variance) — off by 2,687.6 USD',
      'bank_statement · bank_account:ba1 · expected 2,450,000 vs actual 2,447,312.4',
    );
    expect(link).toBe('/app/reconciliation');
  });

  it('maps reconciliation status-change notifications to the queue too', () => {
    const link = notificationDeepLink(
      'compliance',
      'Reconciliation exception open → resolved',
      'wallet escrow · rcx2 · Auto-resolved — release fee posting arrived late',
    );
    expect(link).toBe('/app/reconciliation');
  });

  it('wins over entity-keyword overrides (bank account, wallet, statement hijacks)', () => {
    // The detail text matches /statement/ and /wallet/ overrides — the
    // reconciliation exception rule must take precedence (ordered first).
    const link = notificationDeepLink(
      'compliance',
      'Reconciliation exception (balance drift) — off by 92.5 USD',
      'scheduled_reconciliation · bank_account:ba1 · statement import variance',
    );
    expect(link).toBe('/app/reconciliation');
  });

  it('leaves unrelated compliance notifications on their base route', () => {
    expect(notificationDeepLink('compliance', 'KYC document approved', 'Level 2 verification complete'))
      .toBe('/app/verification');
  });
});
