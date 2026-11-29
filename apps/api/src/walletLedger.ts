// Unified money-event ledger.
//
// db.walletTransactions is the single ledger of EVERY money movement in the
// app — wallet ops (send/receive/convert/escrow/deposit/withdraw) plus
// mirror events for flows that settle on other rails: sweep deployments and
// returns (sweep_out/sweep_in/income_in), repo trades (repo_out/repo_in/
// income_in) and partner transfers recorded as send/receive.
//
// Mirror events are HISTORY, not balance mutations: the funds move between a
// bank account and an external venue (portfolio, repo desk, MyStocks, BNY),
// never through the wallet, so wallet.balance is untouched. The daily
// settlement report reads the native sweep/repo sources for those flows and
// skips mirror types to avoid double-counting.

import crypto from 'node:crypto';
import { db, sha } from './store.js';
import { mirrorWalletBalance, mirrorWalletLedgerInsert } from './dataLayer.js';
import type { Wallet, WalletTransaction, WalletTxType } from '@sweeppro/shared';

/** Find the user's wallet in a currency, lazily creating it on first use —
 *  the same convention convert uses for destination wallets. */
export function walletForCurrency(userId: string, currency: string): Wallet {
  const ccy = currency.toUpperCase();
  let w = db.wallets.find(x => x.userId === userId && x.currency === ccy);
  if (!w) {
    w = {
      id: `w${Date.now()}${crypto.randomBytes(3).toString('hex')}`,
      userId, currency: ccy, label: `${ccy} Wallet`, balance: 0, escrowBalance: 0,
    };
    db.wallets.push(w);
    mirrorWalletBalance(w); // persists the wallet row so ledger events can FK to it
  }
  return w;
}

/** Record a money movement in the unified ledger. Never mutates balances —
 *  callers use this for events that already moved funds elsewhere. */
export function recordMoneyEvent(opts: {
  userId: string;
  type: WalletTxType;
  amount: number;
  currency: string;
  counterparty?: string;
  memo?: string;
}): WalletTransaction {
  const w = walletForCurrency(opts.userId, opts.currency);
  const tx: WalletTransaction = {
    id: `wt${Date.now()}${crypto.randomBytes(3).toString('hex')}`,
    walletId: w.id,
    userId: opts.userId,
    type: opts.type,
    amount: opts.amount,
    currency: w.currency,
    counterparty: opts.counterparty ?? '—',
    memo: opts.memo,
    hash: sha(`${opts.type}:${opts.amount}:${opts.userId}:${Date.now()}`),
    createdAt: new Date().toISOString(),
  };
  mirrorWalletLedgerInsert(w, tx);
  return tx;
}
