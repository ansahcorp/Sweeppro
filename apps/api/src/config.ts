// Platform constants — single source of truth for every engine and model.
// No magic numbers in engines/models: import from here. Values that already
// have a GlobalSettings counterpart (password policy, rate limits, webhook
// timeouts, max API keys) are read from the live settings at call sites and
// fall back to these defaults.

export const CONFIG = {
  // ── Forecast engine (forecast.ts / ai.ts) ────────────────────────────────
  forecast: {
    holt: { alpha: 0.35, beta: 0.12, phi: 0.97 },   // Damped Holt EWMA (Gardner & McKenzie 1985)
    olsInitWindow: 10,                              // OLS seed over first N observations
    confidenceZ: 1.96,                              // 95% Gaussian confidence band
    minSeriesLength: 5,                             // below this, no forecast
    minRecommendationSeries: 30,                    // high-confidence threshold grid
    recommendationConfidenceHigh: 0.87,
    recommendationConfidenceLow: 0.65,
    optimizeGrid: { min: 50_000, max: 2_000_000, step: 25_000 },
    maxPerSweep: 1_000_000,                         // cap per simulated sweep
    // Anomaly detection
    minAnomalySeriesLength: 8,
    anomalyWindow: 60,                              // rolling transaction window
    anomalyZThreshold: 2,                           // yellow
    anomalyRedZThreshold: 3,                        // red
    maxAnomalies: 6,
  },

  // ── Portfolio analytics (store.ts portfolioAnalytics) ─────────────────────
  analytics: {
    riskFreeRate: 0.053,                            // annual risk-free for Sharpe/Sortino
    riskFreeDaily: 0.053 / 252,
    treasuryFloorApy: 0.043,                        // treasury delta reference
    benchmarkSpread: 0.004,                         // 40 bps mandate benchmark spread
    rateCycleAmplitude: 0.005,                      // ±50 bps NAV rate cycle
    rateCyclePeriodDays: 250,
    tradingDaysPerYear: 252,
    navBase: 100_000,                               // NAV history baseline
    benchmarkSensitivity: 0.9,                      // benchmark NAV tracks 90% of price impact
  },

  // ── Compliance risk scoring (index.ts riskAssessment / onboarding) ────────
  risk: {
    baseScore: 10,
    highRiskCountryScore: 25,
    nonIndividualScore: 10,
    trustScore: 15,
    pepScore: 30,
    newCompanyScore: 15,                            // founded < 1 year ago
    highVolumeScore: 20,
    offshoreStructureScore: 15,
    adverseMediaScore: 30,
    tier2Threshold: 35,
    tier3Threshold: 70,
    maxScore: 100,
    highVolumeMonthly: 10_000_000,                  // USD expected monthly volume
    beneficialOwnerThresholdPct: 25,                // 25%+ owners must be declared
    reverifyTier3Days: 90,
    reverifyTier2Days: 180,
    reverifyTier1Days: 365,
  },

  // ── Scheduled jobs (jobs.ts) ──────────────────────────────────────────────
  jobs: {
    daysPerYear: 365,
    weekendDow: [0, 6],                             // Sun, Sat
    staleSyncHours: 24,                             // account balance staleness
    staleRepoOrderHours: 6,                         // venue confirmation window
    reportDailyLookbackDays: 1,
    reportWeeklyLookbackDays: 7,
    reportMonthlyLookbackDays: 30,
    reportRetryMaxAttempts: 3,                      // total send attempts per report before retries stop (1 scheduled + 2 backoff retries)
    reconcileMinVariance: 1.0,                      // absolute drift floor (currency units)
    reconcileVariancePct: 0.0005,                   // + 0.05% of expected balance (relative gate)
  },

  // ── Repo broker (repoBroker.ts) ───────────────────────────────────────────
  repo: {
    termPremiumBpsPerWeek: 4,                       // GC term-curve premium per week
    fetchTimeoutMs: 8_000,
    maxOrderAgeHours: 24,                           // retry window for failed/cancelled orders
    fallbackSofr: 3.6,
    fallbackCorra: 2.3,
    anchorCacheMs: 60_000,                          // rate-anchor refresh window
    paperDepthSharePct: 0.9,                        // paper desk rejects clips above 90% of displayed max
  },

  // ── Repo market data (repoMarket.ts) ──────────────────────────────────────
  market: {
    cacheTtlMinutes: 15,
    fetchTimeoutMs: 8_000,
    historyPoints: 30,                              // sparkline depth
    maxStaleDays: 10,                               // observations older than this are rejected
  },

  // ── API / auth layer (index.ts) ───────────────────────────────────────────
  api: {
    jwtExpiryDays: 7,
    rateLimitGlobalPerMin: 120,
    loginMaxPer5min: 8,
    registerMaxPer10min: 5,
    forgotMaxPer10min: 5,
    keyRateLimitLivePerMin: 1_000,
    keyRateLimitTestPerMin: 100,
    idempotencyTtlHours: 24,
    totpWindowSeconds: 30,
    totpSkewSteps: 1,
    otpChallengeTtlMinutes: 5,
    resetTokenTtlMinutes: 30,
    passwordDefaultMinLength: 8,
    accountLockMaxAttempts: 5,
    accountLockMinutes: 30,
    maxApiKeysPerUserDefault: 5,
    maxWebhooksPerUser: 20,
    webhookTimeoutSec: 10,
    attachmentMaxTotalBytes: 500_000,
    webhookEventMaxLength: 64,
  },

  // ── Platform defaults used when real data is unavailable ──────────────────
  platform: {
    blendedApyFallback: 0.052,                      // dashboard blended APY display
    defaultBalanceFallback: 620_000,                // dashboard balance series floor
    benchmarkMoneyMarketApy: 0.039,                 // "money-market average 3.90%"
    fridayVolumeMultiplier: 1.5,                    // weekend catch-up suggestion trigger
    yieldUpgradeBps: 70,                            // shift-allocation suggestion trigger
    sofrLagBps: 50,                                 // market-rate anchor suggestion trigger
    corraSofrSpreadBps: -100,                       // cross-border suggestion trigger
    minimumSuggestionAmount: 500,                   // ignore sub-$500 annual impact
    fxSpreadPct: 2,                                 // wallet conversion spread
    saltEdgeConsentDays: 90,                        // consent scope window
    manualSweepMinAmount: 5_000,                    // UI minimum
    reportPlanFeeFallbackPct: 0.10,
  },

  // ── SweepPro OAuth2 provider (oauth.ts) ───────────────────────────────────
  oauth: {
    authCodeTtlMinutes: 10,
    accessTokenTtlMinutes: 60,
    refreshTokenTtlDays: 30,
    maxClientsPerUser: 20,
    clientSecretBytes: 32,
    refreshRotationGraceSeconds: 30,
  },

  // ── Provider runtime configuration (providerConfig.ts) ────────────────────
  providers: {
    minSecretLength: 8,
    testTimeoutMs: 8_000,
  },
} as const;
