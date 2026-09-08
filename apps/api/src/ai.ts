// Local AI engine — wraps the real statistical engines in forecast.ts behind the
// ForecastEngine interface.  No synthetic data; every output is computed from the
// caller's actual transaction history and portfolio configuration.

import type { AiRecommendation, ForecastPoint, Portfolio, SweepRule, SweepTransaction } from '@sweeppro/shared';
import { dailySeries, forecast as holtForecast, optimizeThreshold } from './forecast.js';
import { CONFIG } from './config.js';

export interface ForecastEngine {
  forecast(txs: SweepTransaction[], days: number): ForecastPoint[];
  recommend(txs: SweepTransaction[], rule: SweepRule, portfolios: Portfolio[], userId: string): AiRecommendation;
}

export const localEngine: ForecastEngine = {
  forecast(txs, days) {
    const series = dailySeries(txs, 'amount');
    if (series.length < CONFIG.forecast.minSeriesLength) return [];
    const out = holtForecast(series, days);
    return out.points.map(p => ({
      date:             p.date,
      inflow:           p.inflow,
      outflow:          p.outflow,
      projectedBalance: p.projectedBalance,
    }));
  },

  recommend(txs, rule, portfolios, userId) {
    const series    = dailySeries(txs, 'amount');
    const portfolio = portfolios.find(p => p.id === rule.portfolioId);
    const apy       = portfolio?.targetApy ?? CONFIG.platform.blendedApyFallback;
    const result    = optimizeThreshold(series, apy, rule.threshold);
    const best      = [...portfolios].sort((a, b) => b.targetApy - a.targetApy)[0];
    const pct       = result.currentThreshold > 0
      ? Math.abs(result.optimalThreshold - result.currentThreshold) / result.currentThreshold * 100
      : 0;

    return {
      id:     `ai-${userId}`,
      userId,
      headline: result.optimalThreshold !== result.currentThreshold
        ? `${result.optimalThreshold > result.currentThreshold ? 'Raise' : 'Lower'} sweep threshold to $${(result.optimalThreshold / 1000).toFixed(0)}K`
        : 'Your current threshold is already near-optimal',
      detail:
        `Grid-search over ${series.length} days of actual sweep history: ` +
        `a $${(result.optimalThreshold / 1000).toFixed(0)}K threshold ` +
        `(${pct.toFixed(0)}% ${result.optimalThreshold >= result.currentThreshold ? 'higher' : 'lower'} ` +
        `than today) would have earned $${result.optimalInterest.toLocaleString()} in interest ` +
        `vs $${result.currentInterest.toLocaleString()} at the current setting — ` +
        `a $${Math.max(0, result.optimalInterest - result.currentInterest).toLocaleString()} improvement.`,
      suggestedThreshold:              result.optimalThreshold,
      suggestedPortfolioId:            best?.id ?? rule.portfolioId,
      projectedAdditionalAnnualYield:  result.projectedAdditionalAnnualYield,
      confidence: series.length >= CONFIG.forecast.minRecommendationSeries
        ? CONFIG.forecast.recommendationConfidenceHigh
        : CONFIG.forecast.recommendationConfidenceLow,
      createdAt:  new Date().toISOString(),
    };
  },
};
