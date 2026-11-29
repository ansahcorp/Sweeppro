// A portfolio product belongs to the manager who created it. Before this rule
// any liquidity_manager could PATCH another manager's product (target APY,
// capacity, status) because the handler looked the row up by bare id.
// Hermetic: pure predicate, no database.
import { describe, it, expect } from 'vitest';
import { canEditPortfolio } from '../portfolioAccess.js';

describe('portfolio ownership', () => {
  it('lets a manager edit their own product', () => {
    expect(canEditPortfolio({ role: 'liquidity_manager', userId: 'm1' }, { managerId: 'm1' })).toBe(true);
  });

  it('refuses a different manager', () => {
    expect(canEditPortfolio({ role: 'liquidity_manager', userId: 'm2' }, { managerId: 'm1' })).toBe(false);
  });

  it('lets an admin edit any product', () => {
    expect(canEditPortfolio({ role: 'admin', userId: 'u1' }, { managerId: 'm1' })).toBe(true);
  });

  it('refuses a portfolio that does not exist', () => {
    expect(canEditPortfolio({ role: 'admin', userId: 'u1' }, null)).toBe(false);
    expect(canEditPortfolio({ role: 'liquidity_manager', userId: 'm1' }, undefined)).toBe(false);
  });

  it('refuses a product with no owning manager', () => {
    expect(canEditPortfolio({ role: 'liquidity_manager', userId: 'm1' }, { managerId: null })).toBe(false);
    expect(canEditPortfolio({ role: 'liquidity_manager', userId: 'm1' }, {})).toBe(false);
  });
});
