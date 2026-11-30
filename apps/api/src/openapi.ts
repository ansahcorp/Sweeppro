// OpenAPI 3.1 specification for SweepPro API
// This file is the single source of truth for the developer portal (Scalar UI)
// and auto-generated SDKs. Update it alongside every route change.

const internalFullSpec = {
  openapi: '3.1.0',
  info: {
    title: 'SweepPro API',
    version: '1.0.0',
    description: `
## SweepPro — Overnight Bank Sweep & Liquidity Management API

Programmatically manage overnight cash sweeps, portfolio allocations, bank connections,
and real-time liquidity analytics.

### Authentication
All endpoints (except \`/api/auth/*\`) require a **Bearer token** obtained from
\`POST /api/auth/login\`, or a restricted **API key** (live- or test-prefixed)
minted via \`POST /api/apikeys\`. Pass it as:
\`\`\`
Authorization: Bearer <token-or-key>
\`\`\`

Liquidity-manager endpoints (\`Manager\` tag) accept a liquidity-manager API key;
manager keys cannot move money. Platform-admin operations are not part of this
reference — they live in the admin-only internal docs.

### Sandbox
Use the base URL \`http://localhost:4000\` in development. Set
\`X-SweepPro-Sandbox: true\` to route requests through the isolated sandbox
data set without touching production balances.

### Webhooks
Register endpoint URLs via \`POST /api/webhooks\`. All events are signed with
\`HMAC-SHA256\` in the \`X-SweepPro-Signature\` header.

### Versioned base path
New integrations should target **/v1** (e.g. \`/v1/accounts\`) — identical
surface to \`/api\`, which remains as a deprecated-but-working alias.
    `,
    contact: { name: 'SweepPro Developer Support', email: 'api@sweep.pro' },
    license: { name: 'Proprietary', url: 'https://sweep.pro/terms' },
  },
  servers: [
    { url: 'http://localhost:4000/v1', description: 'Versioned API (new integrations)' },
    { url: 'http://localhost:4000/api', description: 'Legacy alias — identical surface, deprecated for new integrations' },
  ],
  tags: [
    { name: 'Platform',      description: 'Platform metadata, feature flags, audit ledger, waitlist, health' },
    { name: 'General',       description: 'Public unauthenticated projections' },
    { name: 'Auth',          description: 'Authentication, 2FA, passkeys, and password management' },
    { name: 'Onboarding',    description: 'KYC/KYB onboarding application flow' },
    { name: 'Accounts',      description: 'Linked bank accounts and provider status' },
    { name: 'Rules',         description: 'Sweep rules, schedules, and alert rules' },
    { name: 'Transactions',  description: 'Sweep transactions and transaction history' },
    { name: 'Portfolios',    description: 'Investment portfolios and rate configuration' },
    { name: 'Manager',       description: 'Liquidity-manager endpoints (role: liquidity_manager) — callable with a manager API key; money movement stays user-initiated' },
    { name: 'Wallets',       description: 'Multi-currency wallets, ledger operations, and escrow holds' },
    { name: 'Payments',      description: 'Beneficiaries, goals, billing, and approvals workflow' },
    { name: 'FX',            description: 'Foreign-exchange rates and quotes' },
    { name: 'Repo',          description: 'Institutional repo execution (BNY / Clearstream / TMX-CCMS / DTCC-FICC) — orders, positions, ledger, risk' },
    { name: 'Reports',       description: 'Executive reports, settlements, and tax exports' },
    { name: 'Analytics',     description: 'Predictive forecasting, scenario modeling, and anomaly detection' },
    { name: 'Dashboard',     description: 'User and manager dashboard summaries' },
    { name: 'Integrations',  description: 'Bank, accounting, payment, and market-data integrations' },
    { name: 'Notifications', description: 'Push notifications and alert delivery' },
    { name: 'Webhooks',      description: 'Outbound event-notification webhooks' },
    { name: 'Reconciliation', description: 'Reconciliation exceptions and matching' },
    { name: 'Legal',         description: 'Public legal documents' },
    { name: 'OAuth',         description: 'SweepPro OAuth 2.0 provider — register apps and mint tokens' },
    { name: 'Developers',    description: 'Developer portal — API keys, scopes, changelog' },
    { name: 'Settings',      description: 'Account and platform settings' },
    { name: 'MCP',           description: 'Model Context Protocol endpoint and token management (internal)' },
    { name: 'AI',            description: 'AI administrator approvals and action log (internal)' },
    { name: 'Compliance',    description: 'KYC/AML compliance operations (internal)' },
    { name: 'Admin',         description: 'Admin-only endpoints (role: admin) — documented in the internal reference only' },
  ],
  components: {
    securitySchemes: {
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'JWT obtained from POST /api/auth/login',
      },
    },
    responses: {
      BadRequest: {
        description: 'Validation error',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
      NotFound: {
        description: 'Resource not found',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
    },
    schemas: {
      Error: {
        type: 'object',
        required: ['error'],
        properties: { error: { type: 'string', example: 'Invalid credentials' } },
      },
      ReconciliationException: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'rcx1' }, userId: { type: 'string', example: 'u1' },
          kind: { type: 'string', example: 'balance_variance' }, source: { type: 'string', example: 'bank_statement' },
          entity: { type: 'string' }, entityId: { type: 'string' },
          expected: { type: 'number', example: 2450000 }, actual: { type: 'number', example: 2447312.4 }, variance: { type: 'number', example: -2687.6 },
          currency: { type: 'string' }, detail: { type: 'string' },
          status: { type: 'string', enum: ['open', 'in_review', 'resolved', 'waived'] },
          statusHistory: { type: 'array', items: { type: 'object', properties: {
            status: { type: 'string', enum: ['open', 'in_review', 'resolved', 'waived'] },
            at: { type: 'string', format: 'date-time' }, actorId: { type: 'string' }, note: { type: 'string' },
          } } },
          createdAt: { type: 'string', format: 'date-time' }, updatedAt: { type: 'string', format: 'date-time' },
          hash: { type: 'string' }, prevHash: { type: 'string' },
        },
      },
      User: {
        type: 'object',
        properties: {
          id:           { type: 'string', example: 'u1' },
          name:         { type: 'string', example: 'Amara Okafor' },
          email:        { type: 'string', format: 'email' },
          role:         { type: 'string', enum: ['user', 'liquidity_manager', 'admin'] },
          organization: { type: 'string', example: 'Northwind Trading Co.' },
          status:       { type: 'string', enum: ['onboarding', 'active', 'suspended', 'rejected'] },
          createdAt:    { type: 'string', format: 'date-time' },
        },
      },
      AuthResponse: {
        type: 'object',
        required: ['token', 'user'],
        properties: {
          token: { type: 'string', description: 'JWT access token (7-day expiry)' },
          user:  { $ref: '#/components/schemas/User' },
        },
      },
      BankAccount: {
        type: 'object',
        properties: {
          id:          { type: 'string' },
          userId:      { type: 'string' },
          name:        { type: 'string', example: 'JPMorgan Chase — Operating' },
          bank:        { type: 'string', example: 'JPMorgan Chase' },
          accountType: { type: 'string', enum: ['checking', 'savings', 'money_market'] },
          balance:     { type: 'number', example: 2500000 },
          currency:    { type: 'string', example: 'USD' },
          lastSyncAt:  { type: 'string', format: 'date-time', nullable: true },
        },
      },
      SweepRule: {
        type: 'object',
        properties: {
          id:              { type: 'string' },
          userId:          { type: 'string' },
          name:            { type: 'string', example: 'Daily overnight sweep' },
          threshold:       { type: 'number', example: 500000, description: 'Minimum balance (USD) before sweep triggers (classic modes)' },
          triggerType:     { type: 'string', enum: ['threshold', 'time', 'hybrid', 'target'], description: "'target' = target-band balancing: keep the account between targetBalance (floor, automatic pull-back from matured sweeps) and maxBalance (ceiling, excess sweeps out)" },
          targetBalance:   { type: 'number', example: 400000, description: 'target-band mode: floor the account is automatically restored to' },
          maxBalance:      { type: 'number', example: 600000, description: 'target-band mode: ceiling above which excess sweeps out; must be greater than targetBalance' },
          portfolioId:     { type: 'string', example: 'port_mmf' },
          schedule:        { type: 'string', enum: ['daily', 'weekly', 'biweekly', 'monthly'] },
          timeOfDay:       { type: 'string', example: '18:00' },
          active:          { type: 'boolean' },
          autoCompound:    { type: 'boolean' },
          frequencyPerWeek:{ type: 'integer', minimum: 1, maximum: 7 },
          createdAt:       { type: 'string', format: 'date-time' },
        },
      },
      SweepTransaction: {
        type: 'object',
        properties: {
          id:             { type: 'string' },
          userId:         { type: 'string' },
          ruleId:         { type: 'string' },
          amount:         { type: 'number', example: 850000 },
          interestAmount: { type: 'number', example: 128.49 },
          status:         { type: 'string', enum: ['pending', 'swept_out', 'returned', 'earned', 'failed', 'cancelled'] },
          portfolioId:    { type: 'string' },
          accountId:      { type: 'string' },
          sweptOutAt:     { type: 'string', format: 'date-time' },
          returnedAt:     { type: 'string', format: 'date-time', nullable: true },
          hashChain:      { type: 'string', description: 'SHA-256 hash in the tamper-evident audit chain' },
        },
      },
      Portfolio: {
        type: 'object',
        properties: {
          id:              { type: 'string', example: 'port_mmf' },
          name:            { type: 'string', example: 'Prime Money Market Fund' },
          type:            { type: 'string', enum: ['mmf', 'tbill', 'repo', 'bond'] },
          targetApy:       { type: 'number', example: 0.0532, description: 'Target annual percentage yield' },
          minSweep:        { type: 'number', example: 10000 },
          maxSweep:        { type: 'number', example: 10000000 },
          liquidityDays:   { type: 'integer', example: 1, description: 'T+ settlement days' },
          riskScore:       { type: 'integer', minimum: 1, maximum: 10 },
          available:       { type: 'boolean' },
        },
      },
      ForecastPoint: {
        type: 'object',
        properties: {
          date:             { type: 'string', format: 'date' },
          projectedBalance: { type: 'number' },
          lower:            { type: 'number', description: '95% CI lower bound' },
          upper:            { type: 'number', description: '95% CI upper bound' },
          inflow:           { type: 'number' },
          outflow:          { type: 'number' },
        },
      },
      ScenarioResult: {
        type: 'object',
        properties: {
          expectedAnnualInterest: { type: 'number', example: 48200 },
          effectiveApy:           { type: 'number', example: 5.21, description: 'Blended APY in percent' },
          liquidityDays:          { type: 'number', example: 1.5 },
          riskScore:              { type: 'number', example: 3.2 },
        },
      },
      Webhook: {
        type: 'object',
        properties: {
          id:        { type: 'string' },
          userId:    { type: 'string' },
          url:       { type: 'string', format: 'uri', example: 'https://your-app.com/sweep-events' },
          events:    { type: 'array', items: { type: 'string' }, example: ['sweep.executed', 'trade.filled', 'settlement.completed', 'balance.updated'], description: 'Canonical taxonomy: sweep.executed, trade.filled, settlement.completed, balance.updated (legacy aliases remain deliverable for existing consumers).' },
          active:    { type: 'boolean' },
          secret:    { type: 'string', description: 'HMAC-SHA256 signing secret (shown only at creation)' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      MarketRate: {
        type: 'object',
        properties: {
          category:   { type: 'string' },
          marketApy:  { type: 'number' },
          ourApy:     { type: 'number' },
          delta:      { type: 'number' },
        },
      },
      MarketRates: {
        type: 'object',
        properties: {
          fedFundsRate: { type: 'number', description: 'EFFR (NY Fed) — overnight unsecured benchmark' },
          sofr:         { type: 'number', description: 'SOFR (NY Fed) — overnight repo benchmark' },
          repoTerm30:   { type: 'number', description: 'OFR 30-day general-collateral term repo VWAP' },
          corra:        { type: 'number', description: 'CORRA (Bank of Canada) — Canadian overnight repo rate' },
          fetchedAt:    { type: 'string', format: 'date-time' },
          stale:        { type: 'boolean', description: 'True when one or more sources failed and the snapshot is partially or fully served from the last good fetch' },
        },
      },
      RepoMarketSnapshot: {
        type: 'object',
        properties: {
          fetchedAt: { type: 'string', format: 'date-time' },
          stale:     { type: 'boolean' },
          rates:     { type: 'array', items: { $ref: '#/components/schemas/RepoRateSeries' } },
          operations:{ type: 'array', items: { $ref: '#/components/schemas/RepoOperation' } },
          marketContext: {
            type: 'object',
            properties: {
              usOvernightBpsRange:  { type: 'array', items: { type: 'number' }, nullable: true, description: '[min, max] across US overnight repo prints, in bps of a percent' },
              triPartyDvpSpreadBps: { type: 'number', nullable: true, description: 'DVP ON minus tri-party ON' },
              corraSofrSpreadBps:   { type: 'number', nullable: true, description: 'CORRA minus SOFR — cross-border funding basis' },
            },
          },
          sources: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, status: { type: 'string', enum: ['ok', 'failed'] }, detail: { type: 'string' } } } },
        },
      },
      RepoRateSeries: {
        type: 'object',
        properties: {
          key:        { type: 'string' },
          label:      { type: 'string' },
          rate:       { type: 'number', description: 'Percent' },
          asOf:       { type: 'string', format: 'date' },
          volume:     { type: 'number', nullable: true },
          volumeUnit: { type: 'string', enum: ['USD', 'CAD'], nullable: true },
          history:    { type: 'array', items: { type: 'object', properties: { date: { type: 'string', format: 'date' }, value: { type: 'number' } } } },
          source:     { type: 'string', enum: ['NY Fed', 'OFR STFM', 'Bank of Canada', 'DTCC GCF', 'TMX Analytics'] },
          sourceUrl:  { type: 'string' },
          note:       { type: 'string', nullable: true },
        },
      },
      RepoOperation: {
        type: 'object',
        properties: {
          operationId:       { type: 'string' },
          operationDate:     { type: 'string', format: 'date' },
          operationType:     { type: 'string', enum: ['Reverse Repo', 'Repo'] },
          method:            { type: 'string' },
          term:              { type: 'string' },
          awardRatePct:      { type: 'number', nullable: true },
          offeringRatePct:   { type: 'number', nullable: true },
          totalAmtAccepted:  { type: 'number' },
          totalAmtSubmitted: { type: 'number' },
          participatingCpty: { type: 'number', nullable: true },
          securityType:      { type: 'string', nullable: true },
        },
      },
      RepoProviderConnection: {
        type: 'object',
        properties: {
          id: { type: 'string' }, provider: { type: 'string', enum: ['bny', 'clearstream', 'dtcc', 'cds_ccms', 'simulated'] },
          name: { type: 'string' }, description: { type: 'string' },
          mode: { type: 'string', enum: ['live', 'simulated'] },
          status: { type: 'string', enum: ['connected', 'degraded', 'disconnected'] },
          capabilities: { type: 'array', items: { type: 'string' } },
          transport: { type: 'string' }, credentialEnv: { type: 'array', items: { type: 'string' } },
          rateAnchorKey: { type: 'string', nullable: true }, anchorRatePct: { type: 'number', nullable: true },
        },
      },
      RepoPortfolio: {
        type: 'object',
        properties: {
          id: { type: 'string' }, userId: { type: 'string' },
          providerId: { type: 'string' }, providerConnectionId: { type: 'string' },
          externalRef: { type: 'string' }, name: { type: 'string' }, currency: { type: 'string' },
          rateBasis: { type: 'string' }, termDays: { type: 'integer' },
          minAmount: { type: 'number' }, maxAmount: { type: 'number' },
          collateralBaskets: { type: 'array', items: { type: 'string' } },
          status: { type: 'string', enum: ['open', 'closed'] },
          mode: { type: 'string', enum: ['live', 'simulated'] },
          quoteRatePct: { type: 'number' }, providerName: { type: 'string' },
        },
      },
      RepoOrder: {
        type: 'object',
        properties: {
          id: { type: 'string' }, userId: { type: 'string' },
          portfolioId: { type: 'string' }, repoPortfolioId: { type: 'string' },
          providerId: { type: 'string' }, providerOrderId: { type: 'string', nullable: true },
          side: { type: 'string', enum: ['sweep_in', 'sweep_out', 'term_open', 'term_close'] },
          amount: { type: 'number' }, currency: { type: 'string' }, termDays: { type: 'integer' },
          expectedRatePct: { type: 'number' },
          status: { type: 'string', enum: ['drafted', 'submitted', 'matched', 'settled', 'rejected', 'cancelled', 'failed'] },
          rejectionReason: { type: 'string', nullable: true },
          idempotencyKey: { type: 'string', nullable: true },
          submittedAt: { type: 'string', format: 'date-time', nullable: true },
          settledAt: { type: 'string', format: 'date-time', nullable: true },
          createdAt: { type: 'string', format: 'date-time' }, updatedAt: { type: 'string', format: 'date-time' },
          hash: { type: 'string' },
        },
      },
      RepoPosition: {
        type: 'object',
        properties: {
          providerId: { type: 'string' }, providerConnectionId: { type: 'string' }, currency: { type: 'string' },
          cashAvailable: { type: 'number' }, repoOutstanding: { type: 'number' },
          accruedInterest: { type: 'number' }, collateralPosted: { type: 'number' },
          openTrades: { type: 'integer' }, nextMaturityAt: { type: 'string', format: 'date-time', nullable: true },
          nextMaturityAmount: { type: 'number', nullable: true },
          mode: { type: 'string', enum: ['live', 'simulated'] }, asOf: { type: 'string', format: 'date-time' },
        },
      },
      RepoLedgerEntry: {
        type: 'object',
        properties: {
          id: { type: 'string' }, userId: { type: 'string' },
          orderId: { type: 'string', nullable: true }, tradeId: { type: 'string', nullable: true },
          providerId: { type: 'string' },
          type: { type: 'string', enum: ['order_submitted', 'order_cancelled', 'principal_out', 'principal_in', 'interest_credited', 'margin_call', 'collateral_substituted', 'reconciliation'] },
          amount: { type: 'number' }, currency: { type: 'string' },
          detail: { type: 'string', nullable: true }, at: { type: 'string', format: 'date-time' },
          hash: { type: 'string' }, prevHash: { type: 'string' },
        },
      },
      RepoRiskDashboard: {
        type: 'object',
        properties: {
          totalOutstanding: { type: 'number' }, totalAccruedInterest: { type: 'number' },
          byProvider: { type: 'array', items: { type: 'object' } },
          upcomingMaturities: { type: 'array', items: { type: 'object' } },
          marginCalls: { type: 'array', items: { type: 'object' } },
          effectiveRatePct: { type: 'number' }, marketRatePct: { type: 'number' },
          deltaBps: { type: 'number' }, generatedAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
  security: [{ BearerAuth: [] }],
  paths: {
    // ── Platform metadata ──────────────────────────────────────────────────
    '/api/meta/lifecycles': {
      get: {
        tags: ['Platform'], operationId: 'getLifecycles', security: [],
        summary: 'State-machine registry: every lifecycle, its states and legal transitions',
        description: 'Machine-readable lifecycle tables for every stateful record (sweeps, repo orders, escrow holds, approvals, reconciliation exceptions, onboarding, identity sessions, delivery queues, …). Each state carries its user-facing label, badge tone, terminal/legacy flags and the actor responsible for the next step; each transition names its event, allowed source states and target state. This is the same table the API enforces and the UI renders, so an agent can plan a multi-step operation without reverse-engineering error responses.',
        responses: {
          200: {
            description: 'Lifecycle registry',
            content: { 'application/json': { schema: { type: 'object', properties: { lifecycles: { type: 'array', items: { type: 'object' } } } } } },
          },
        },
      },
    },

    // ── Waitlist (maintenance mode) ──────────────────────────────────────────
    '/api/waitlist': {
      post: {
        tags: ['Platform'], operationId: 'joinWaitlist', security: [],
        summary: 'Join the launch waitlist (used while PUBLIC_MAINTENANCE is on)',
        description: 'Public endpoint that records an email for the launch waitlist. Deduplicated by email — a repeat submission returns 200 with alreadyRegistered instead of an error. Rate-limited to 5 requests per 10 minutes per IP. When maintenance mode is off the endpoint still accepts signups.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['email'],
            properties: {
              email:   { type: 'string', format: 'email', example: 'treasurer@fund.example' },
              name:    { type: 'string', example: 'Ada Treasurer' },
              company: { type: 'string', example: 'Acme Capital' },
            },
          }}},
        },
        responses: {
          201: { description: 'Added to the waitlist', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } },
          200: { description: 'Already on the waitlist', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' }, alreadyRegistered: { type: 'boolean' } } } } } },
          400: { description: 'Invalid email', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          429: { description: 'Rate limit exceeded', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        },
      },
    },

    // ── Platform surface ──────────────────────────────────────────────────────
    '/api/features': {
      get: {
        tags: ['Platform'], operationId: 'getFeatures',
        summary: 'Feature-flag registry for the caller\'s plan',
        description: 'Returns every registry key with its enabled state for the caller\'s plan tier. Disabled features return 403 `PLAN_FEATURE_DISABLED` when invoked.',
        responses: { 200: { description: 'Feature map' } },
      },
    },
    '/api/audit': {
      get: {
        tags: ['Platform'], operationId: 'listAuditLog',
        summary: 'The caller\'s hash-chained audit ledger entries',
        responses: { 200: { description: 'Audit entries' } },
      },
    },
    '/api/audit/export': {
      get: {
        tags: ['Platform'], operationId: 'exportAuditLog',
        summary: 'Plain-text export of the caller\'s audit ledger',
        responses: { 200: { description: 'text/plain audit export' } },
      },
    },
    '/health': {
      get: {
        tags: ['Platform'], operationId: 'healthCheck', security: [],
        summary: 'API health check',
        responses: {
          200: { description: 'Healthy', content: { 'application/json': { schema: { type: 'object', properties: { status: { type: 'string', example: 'ok' }, uptime: { type: 'number' }, timestamp: { type: 'string', format: 'date-time' } } }}}},
        },
      },
    },

    // ── Public branding (unauthenticated projection) ─────────────────────
    '/api/public/branding': {
      get: {
        tags: ['General'], operationId: 'getPublicBranding',
        summary: 'Public branding projection for the auth pages (name, tagline, hero headline, colors, uploaded logo/favicon)',
        description: 'Decorative fields only — never SMTP/SMS/security/API settings. Lets the login hero and favicon follow Admin → Global Settings → Branding.',
        responses: {
          200: { description: 'Public branding', content: { 'application/json': { schema: { type: 'object', properties: {
            platformName: { type: 'string' }, tagline: { type: 'string' }, logoUrl: { type: 'string' }, faviconUrl: { type: 'string' },
            primaryColor: { type: 'string' }, accentColor: { type: 'string' }, loginHeroHeadline: { type: 'string' },
          } } } } },
        },
      },
    },

    // ── Public pricing (unauthenticated projection) ──────────────────────
    '/api/public/pricing': {
      get: {
        tags: ['General'], operationId: 'getPublicPricing', security: [],
        summary: 'Public plan pricing — names and resolved interest-share bands per plan',
        description: 'Feeds the landing-page pricing cards. Returns each plan id/name plus the effective sweep share bands (plan bands → platform fallback → published defaults), the same table the fee engine locks at sweep placement.',
        responses: {
          200: { description: 'Public pricing', content: { 'application/json': { schema: { type: 'object', properties: {
            plans: { type: 'array', items: { type: 'object', properties: {
              id: { type: 'string', example: 'professional' },
              name: { type: 'string', example: 'Professional' },
              shareTiers: { type: 'array', items: { type: 'object', properties: {
                minAmount: { type: 'number', example: 100000 },
                sharePct: { type: 'number', example: 50 },
              } } },
            } } },
          } } } } },
        },
      },
    },
    // ── Auth ─────────────────────────────────────────────────────────────────
    '/api/auth/login': {
      post: {
        tags: ['Auth'], operationId: 'login', security: [],
        summary: 'Sign in with email and password',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['email', 'password'],
            properties: {
              email:    { type: 'string', format: 'email', example: 'user@sweep.pro' },
              password: { type: 'string', format: 'password', example: 'Sweep#2024!' },
            },
          }}},
        },
        responses: {
          200: { description: 'Authenticated — token returned', content: { 'application/json': { schema: {
            oneOf: [
              { $ref: '#/components/schemas/AuthResponse' },
              { type: 'object', properties: { requires2fa: { type: 'boolean', const: true }, challengeId: { type: 'string' } }, description: '2FA required' },
            ],
          }}}},
          401: { description: 'Invalid credentials', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }}}},
          423: { description: 'Account locked due to too many failed attempts', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }}}},
          429: { description: 'Rate limit exceeded', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }}}},
        },
      },
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'], operationId: 'register', security: [],
        summary: 'Create a new account',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['name', 'email', 'password'],
            properties: {
              name:         { type: 'string', example: 'Jane Smith' },
              email:        { type: 'string', format: 'email' },
              password:     { type: 'string', format: 'password', minLength: 8 },
              organization: { type: 'string', example: 'Acme Corp' },
            },
          }}},
        },
        responses: {
          201: { description: 'Account created', content: { 'application/json': { schema: { $ref: '#/components/schemas/AuthResponse' }}}},
          400: { description: 'Validation error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }}}},
        },
      },
    },
    '/api/auth/forgot': {
      post: {
        tags: ['Auth'], operationId: 'forgotPassword', security: [],
        summary: 'Request a password reset email',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['email'],
            properties: { email: { type: 'string', format: 'email' } },
          }}},
        },
        responses: {
          200: { description: 'Reset link sent (always returns ok to prevent enumeration)', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } }}}},
        },
      },
    },
    '/api/auth/reset': {
      post: {
        tags: ['Auth'], operationId: 'resetPassword', security: [],
        summary: 'Reset password using a token from the reset email',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['token', 'password'],
            properties: {
              token:    { type: 'string' },
              password: { type: 'string', format: 'password', minLength: 8 },
            },
          }}},
        },
        responses: {
          200: { description: 'Password updated', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } }}}},
          400: { description: 'Token expired or invalid', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }}}},
        },
      },
    },
    '/api/auth/2fa/setup': {
      get: {
        tags: ['Auth'], operationId: 'setup2fa',
        summary: 'Get TOTP setup URI for authenticator app',
        description: 'Returns an `otpauth://` URI to scan with Google Authenticator, Authy, or 1Password. Confirm enrollment with POST /api/auth/2fa/enroll.',
        responses: {
          200: { description: 'TOTP setup URI', content: { 'application/json': { schema: {
            type: 'object',
            properties: {
              uri:             { type: 'string', example: 'otpauth://totp/SweepPro:user@sweep.pro?secret=JBSWY3DPEHPK3PXP&issuer=SweepPro' },
              enrolledAlready: { type: 'boolean' },
            },
          }}}},
        },
      },
    },
    '/api/auth/2fa/enroll': {
      post: {
        tags: ['Auth'], operationId: 'enroll2fa',
        summary: 'Confirm TOTP enrollment with a valid code',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', required: ['code'], properties: { code: { type: 'string', example: '123456', pattern: '^[0-9]{6}$' } } }}},
        },
        responses: {
          200: { description: '2FA enrolled', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' }, enrolled: { type: 'boolean' } } }}}},
          401: { description: 'Code does not match', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }}}},
        },
      },
    },
    '/api/auth/2fa/verify': {
      post: {
        tags: ['Auth'], operationId: 'verify2fa', security: [],
        summary: 'Submit TOTP code to complete a 2FA login challenge',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['challengeId', 'code'],
            properties: {
              challengeId: { type: 'string' },
              code:        { type: 'string', example: '482910', description: '6-digit TOTP code, or a one-time backup code in XXXX-XXXX format when the authenticator is unavailable' },
            },
          }}},
        },
        responses: {
          200: { description: 'Authenticated', content: { 'application/json': { schema: { $ref: '#/components/schemas/AuthResponse' }}}},
          401: { description: 'Invalid code or expired challenge', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }}}},
        },
      },
    },
    '/api/auth/2fa/backup-codes': {
      post: {
        tags: ['Auth'], operationId: 'generateBackupCodes',
        summary: 'Generate a fresh set of one-time 2FA backup codes',
        description: 'Requires an active TOTP enrollment. Returns 10 codes in XXXX-XXXX format ONCE — only sha256 hashes are stored. Using a code during /api/auth/2fa/verify consumes it. Regenerating invalidates the previous set.',
        responses: {
          200: { description: 'Fresh backup codes', content: { 'application/json': { schema: { type: 'object', properties: { codes: { type: 'array', items: { type: 'string' }, example: ['K7M2-PXQ4'] } } } } } },
          400: { description: 'TOTP 2FA not enrolled', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } }}},
        },
      },
    },
    '/api/auth/passkey/login/options': {
      post: {
        tags: ['Auth'], operationId: 'passkeyLoginOptions', security: [],
        summary: 'Begin a passkey (WebAuthn) sign-in ceremony',
        description: 'Public. Returns WebAuthn authentication options scoped to the account\'s registered credentials, or `{ options: null }` when the email has no passkeys (uniform response — no account enumeration). Challenges expire after 5 minutes and are single-use.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', required: ['email'], properties: { email: { type: 'string', format: 'email' } } } } },
        },
        responses: {
          200: { description: 'Authentication options (or null)', content: { 'application/json': { schema: { type: 'object' } } } },
          429: { description: 'Rate limited', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        },
      },
    },
    '/api/auth/passkey/login/verify': {
      post: {
        tags: ['Auth'], operationId: 'passkeyLoginVerify', security: [],
        summary: 'Complete a passkey sign-in and receive a session',
        description: 'Public. Verifies the authenticator assertion against the stored credential (signature + user-verification required, counter checked for cloned authenticators). A successful passkey login satisfies MFA on its own — no TOTP step. Returns the same session payload as /api/auth/login.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', required: ['response'], properties: { response: { type: 'object', description: 'AuthenticationResponseJSON from @simplewebauthn/browser startAuthentication' } } } } },
        },
        responses: {
          200: { description: 'Authenticated', content: { 'application/json': { schema: { $ref: '#/components/schemas/AuthResponse' } } } },
          400: { description: 'Verification failed or ceremony expired', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        },
      },
    },
    '/api/auth/passkey/register/options': {
      post: {
        tags: ['Auth'], operationId: 'passkeyRegisterOptions',
        summary: 'Begin passkey enrollment (authenticated session required)',
        description: 'Returns WebAuthn registration options for the signed-in user, excluding already-registered credentials. `userVerification` is required so the passkey can act as a second factor.',
        responses: {
          200: { description: 'Registration options', content: { 'application/json': { schema: { type: 'object', properties: { options: { type: 'object' } } } } } },
          401: { description: 'Unauthenticated', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        },
      },
    },
    '/api/auth/passkey/register/verify': {
      post: {
        tags: ['Auth'], operationId: 'passkeyRegisterVerify',
        summary: 'Finish passkey enrollment (authenticated session required)',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', required: ['response'], properties: {
            response: { type: 'object', description: 'RegistrationResponseJSON from @simplewebauthn/browser startRegistration' },
            deviceName: { type: 'string', maxLength: 120, description: 'Friendly label shown in Account Settings' },
          } } } },
        },
        responses: {
          200: { description: 'Passkey registered', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' }, credentialBackedUp: { type: 'boolean' }, deviceName: { type: 'string' } } } } } },
          400: { description: 'Verification failed or ceremony expired', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        },
      },
    },
    '/api/auth/passkeys': {
      get: {
        tags: ['Auth'], operationId: 'listPasskeys',
        summary: 'List the signed-in user\'s registered passkeys',
        responses: {
          200: { description: 'Passkey credentials', content: { 'application/json': { schema: { type: 'array', items: { type: 'object', properties: {
            id: { type: 'string' }, deviceName: { type: 'string', nullable: true },
            transports: { type: 'string', nullable: true },
            createdAt: { type: 'string', format: 'date-time' }, lastUsedAt: { type: 'string', format: 'date-time', nullable: true },
          } } } } } },
        },
      },
    },
    '/api/auth/passkeys/{id}': {
      delete: {
        tags: ['Auth'], operationId: 'deletePasskey',
        summary: 'Remove one of the signed-in user\'s passkeys',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          204: { description: 'Passkey removed' },
          404: { description: 'Passkey not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        },
      },
    },
    '/api/auth/magic-login': {
      post: {
        tags: ['Auth'], operationId: 'magicLogin', security: [],
        summary: 'Exchange a magic-link token for a session',
        description: 'Passwordless sign-in: the emailed link lands on the SPA which posts the token here. Returns the same session payload as /api/auth/login.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['token'],
            properties: { token: { type: 'string' } },
          }}},
        },
        responses: {
          200: { description: 'Authenticated', content: { 'application/json': { schema: { $ref: '#/components/schemas/AuthResponse' }}}},
          401: { description: 'Invalid or expired token', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }}}},
        },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'], operationId: 'getMe',
        summary: 'Get the currently authenticated user',
        responses: {
          200: { description: 'Current user', content: { 'application/json': { schema: { $ref: '#/components/schemas/User' }}}},
          401: { description: 'Unauthenticated', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }}}},
        },
      },
    },

    // ── Compliance onboarding ────────────────────────────────────────────────
    '/api/onboarding/draft': {
      post: {
        tags: ['Onboarding'], operationId: 'saveOnboardingDraft',
        summary: 'Save a partial onboarding application draft (resume support)',
        description: 'Stores partial entity/personal/corporate answers and the current wizard step so the onboarding flow can resume. Completeness is enforced by POST /api/onboarding/submit, not here. Returns 409 once the application is approved or rejected.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: {
          entityType: { type: 'string', enum: ['individual', 'corporate', 'trust'] },
          country: { type: 'string' },
          personal: { type: 'object' },
          corporate: { type: 'object' },
          draftStep: { type: 'number' },
        } } } } },
        responses: {
          200: { description: 'Updated onboarding application' },
          401: { description: 'Unauthenticated' },
          403: { description: 'User role required' },
          404: { description: 'User not found' },
          409: { description: 'Onboarding already approved or rejected' },
        },
      },
    },

    // ── Bank Accounts ────────────────────────────────────────────────────────
    '/api/accounts': {
      get: {
        tags: ['Accounts'], operationId: 'listAccounts',
        summary: 'List linked bank accounts',
        responses: {
          200: { description: 'List of bank accounts', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/BankAccount' } }}}},
        },
      },
      post: {
        tags: ['Accounts'], operationId: 'linkAccount',
        summary: 'Manually link a bank account',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['name', 'bank', 'accountType', 'balance'],
            properties: {
              name:        { type: 'string', example: 'Wells Fargo — Payroll' },
              bank:        { type: 'string', example: 'Wells Fargo' },
              accountType: { type: 'string', enum: ['checking', 'savings', 'money_market'] },
              balance:     { type: 'number', example: 1250000 },
              currency:    { type: 'string', default: 'USD' },
            },
          }}},
        },
        responses: {
          201: { description: 'Account linked', content: { 'application/json': { schema: { $ref: '#/components/schemas/BankAccount' }}}},
        },
      },
    },
    '/api/accounts/{id}': {
      patch: {
        tags: ['Accounts'], operationId: 'updateAccount',
        summary: 'Update account purpose and transfer limits',
        description: 'Only purpose and the three transfer limits are writable. Derived facts (health, verified, balance, lastSyncAt) are rejected with 400 rather than ignored.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          content: { 'application/json': { schema: { type: 'object', properties: {
            purpose: { type: 'array', items: { type: 'string' } },
            dailyTransferLimit: { type: 'number' },
            monthlyTransferLimit: { type: 'number' },
            singleTransferLimit: { type: 'number' },
          }}}},
        },
        responses: {
          200: { description: 'Updated account', content: { 'application/json': { schema: { $ref: '#/components/schemas/BankAccount' }}}},
          400: { description: 'Field is derived from connection outcomes and not client-writable (e.g. health, code FIELD_NOT_WRITABLE)' },
        },
      },
      delete: {
        tags: ['Accounts'], operationId: 'removeAccount',
        summary: 'Unlink a bank account',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 204: { description: 'Account removed' } },
      },
    },
    '/api/accounts/{id}/sync': {
      post: {
        tags: ['Accounts'], operationId: 'syncAccount',
        summary: 'Trigger a balance refresh for a linked account',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Sync initiated', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' }, lastSyncAt: { type: 'string', format: 'date-time' } } }}}},
        },
      },
    },
    '/api/bank-providers/status': {
      get: {
        tags: ['Accounts'], operationId: 'bankProviderStatus',
        summary: 'Which bank aggregation providers have credentials configured',
        description: 'Returns configured/not flags for Plaid, Salt Edge, Mono and BNY Mellon plus the browser-safe Mono Connect public key. Drives the live connect flows in Bank Links; simulated mode applies to unconfigured providers. BNY Mellon links custody accounts directly (no widget) via the Global Payments & Trade API.',
        responses: {
          200: { description: 'Provider configuration flags', content: { 'application/json': { schema: {
            type: 'object',
            properties: {
              plaid: { type: 'boolean' },
              salt_edge: { type: 'boolean' },
              mono: { type: 'boolean' },
              bny: { type: 'boolean', description: 'BNY Mellon OAuth2 client configured — custody accounts return live balances' },
              monoPublicKey: { type: ['string', 'null'], description: 'Mono Connect widget public key (pk_…) — browser-safe by design' },
            },
          }}}},
        },
      },
    },

    // ── Sweep Rules ──────────────────────────────────────────────────────────
    '/api/rules': {
      get: {
        tags: ['Rules'], operationId: 'listRules',
        summary: 'List sweep rules for the authenticated user',
        responses: {
          200: { description: 'Sweep rules', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/SweepRule' } }}}},
        },
      },
      post: {
        tags: ['Rules'], operationId: 'createRule',
        summary: 'Create a new sweep rule',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['name', 'portfolioId', 'accountId'],
            description: "classic modes require threshold; triggerType 'target' requires targetBalance and maxBalance with maxBalance > targetBalance",
            properties: {
              name:             { type: 'string', example: 'Nightly sweep' },
              threshold:        { type: 'number', example: 500000 },
              triggerType:      { type: 'string', enum: ['threshold', 'time', 'hybrid', 'target'], default: 'threshold' },
              targetBalance:    { type: 'number', example: 400000, description: "required when triggerType is 'target'", },
              maxBalance:       { type: 'number', example: 600000, description: "required when triggerType is 'target'" },
              portfolioId:      { type: 'string', example: 'port_mmf' },
              accountId:        { type: 'string' },
              schedule:         { type: 'string', enum: ['daily', 'weekly', 'biweekly', 'monthly'], default: 'daily' },
              timeOfDay:        { type: 'string', example: '18:00' },
              active:           { type: 'boolean', default: true },
              autoCompound:     { type: 'boolean', default: false },
              frequencyPerWeek: { type: 'integer', minimum: 1, maximum: 7, default: 5 },
            },
          }}},
        },
        responses: {
          201: { description: 'Rule created', content: { 'application/json': { schema: { $ref: '#/components/schemas/SweepRule' }}}},
        },
      },
    },
    '/api/rules/{id}': {
      patch: {
        tags: ['Rules'], operationId: 'updateRule',
        summary: 'Update a sweep rule',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/SweepRule' }}}},
        responses: { 200: { description: 'Updated rule', content: { 'application/json': { schema: { $ref: '#/components/schemas/SweepRule' }}}}},
      },
      delete: {
        tags: ['Rules'], operationId: 'deleteRule',
        summary: 'Delete a sweep rule',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 204: { description: 'Rule deleted' } },
      },
    },
    '/api/alert-rules': {
      get: {
        tags: ['Rules'], operationId: 'listAlertRules',
        summary: 'List the caller\'s alert rules',
        responses: { 200: { description: 'Alert rules' } },
      },
      post: {
        tags: ['Rules'], operationId: 'createAlertRule',
        summary: 'Create an alert rule (plan feature: alerts_engine)',
        description: 'Triggers: balance threshold, sweep failure, rate move, large transaction.',
        'x-feature': 'alerts_engine',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { 201: { description: 'Created' }, 400: { description: 'Validation error' } },
      },
    },
    '/api/alert-rules/{id}': {
      patch: {
        tags: ['Rules'], operationId: 'updateAlertRule',
        summary: 'Update an alert rule — owned rows only',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Updated' }, 404: { description: 'Not found' } },
      },
      delete: {
        tags: ['Rules'], operationId: 'deleteAlertRule',
        summary: 'Delete an alert rule — owned rows only',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 204: { description: 'Removed' }, 404: { description: 'Not found' } },
      },
    },

    // ── Reports & exports ─────────────────────────────────────────────────────
    '/api/rules/preview': {
      post: {
        tags: ['Rules'], operationId: 'previewRule',
        summary: 'Projected annual interest for a candidate sweep threshold',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { 200: { description: 'Projection' } },
      },
    },

    // ── Transactions ─────────────────────────────────────────────────────────
    '/api/transactions': {
      get: {
        tags: ['Transactions'], operationId: 'listTransactions',
        summary: 'List sweep transactions',
        parameters: [
          { name: 'limit',  in: 'query', schema: { type: 'integer', default: 50, maximum: 500 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', default: 0 } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['pending', 'swept_out', 'returned', 'earned', 'failed', 'cancelled'] } },
        ],
        responses: {
          200: { description: 'Transactions', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/SweepTransaction' } }}}},
        },
      },
    },
    '/api/sweeps': {
      get: {
        tags: ['Transactions'], operationId: 'listSweeps',
        summary: 'List sweep transactions (cursor-paginated, newest first)',
        description: 'Returns the caller\'s sweeps — admins see all. Filterable by status; paginate with `cursor` + `limit`.',
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
          { name: 'cursor', in: 'query', schema: { type: 'string' } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['pending', 'swept_out', 'returned', 'earned', 'failed', 'cancelled'] } },
        ],
        responses: {
          200: { description: 'Sweep page', content: { 'application/json': { schema: { type: 'object', properties: {
            data: { type: 'array', items: { $ref: '#/components/schemas/SweepTransaction' } },
            nextCursor: { type: 'string' }, total: { type: 'number' },
          } } } } },
        },
      },
    },
    '/api/sweeps/manual': {
      post: {
        tags: ['Transactions'], operationId: 'initiateSweep',
        summary: 'Manually initiate an overnight sweep',
        description: 'Moves `amount` from a linked bank account into a portfolio immediately (outside the nightly schedule). Requires a verified account or restricted-tier limits; idempotent via `Idempotency-Key`.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['accountId', 'amount', 'portfolioId'],
            properties: {
              accountId:   { type: 'string' },
              amount:      { type: 'number', minimum: 1, example: 500000 },
              portfolioId: { type: 'string', example: 'port_mmf' },
              ruleId:      { type: 'string' },
            },
          }}},
        },
        responses: {
          201: { description: 'Sweep initiated', content: { 'application/json': { schema: { $ref: '#/components/schemas/SweepTransaction' }}}},
          403: { description: 'Verification required or transfer limit exceeded' },
        },
      },
    },
    '/api/sweeps/{id}/retry': {
      post: {
        tags: ['Transactions'], operationId: 'retrySweep',
        summary: 'Retry a failed sweep — owned rows only',
        description: 'Only a sweep in `failed` may be retried (lifecycle event `retry`). Any other state returns 409: a settled sweep must not re-enter `swept_out` once the principal is back.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Retried sweep' }, 404: { description: 'Not found' }, 409: { description: 'Sweep is not in `failed` — retry is not a legal transition' } },
      },
    },
    '/api/sweeps/{id}/cancel': {
      post: {
        tags: ['Transactions'], operationId: 'cancelSweep',
        summary: 'Cancel a pending sweep — owned rows only',
        description: 'Records `cancelled` (not `failed`). Only `pending` sweeps can be cancelled; an in-flight sweep returns at maturity, so cancelling it returns 409.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Cancelled' }, 404: { description: 'Not found' }, 409: { description: 'Sweep is not `pending` — cancel is not a legal transition' } },
      },
    },

    // ── Portfolios ───────────────────────────────────────────────────────────
    '/api/portfolios': {
      get: {
        tags: ['Portfolios'], operationId: 'listPortfolios',
        summary: 'List available investment portfolios',
        responses: {
          200: { description: 'Available portfolios', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Portfolio' } }}}},
        },
      },
      post: {
        tags: ['Manager', 'Portfolios'], operationId: 'createPortfolio',
        summary: 'Create a portfolio (liquidity_manager or admin only)',
        responses: {
          201: { description: 'Created' },
          403: { description: 'Insufficient role' },
        },
      },
    },
    '/api/portfolios/{id}': {
      patch: {
        tags: ['Manager', 'Portfolios'], operationId: 'updatePortfolio',
        summary: 'Update a portfolio (liquidity_manager or admin only)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Updated' },
          403: { description: 'Insufficient role' },
          404: { description: 'Not found' },
        },
      },
    },

    // ── Wallet statement import / tax export ─────────────────────────────────
    '/api/escrow/holds': {
      get: {
        tags: ['Wallets'], operationId: 'listEscrowHolds',
        summary: 'List escrow holds with condition states',
        description: 'Per-hold ledger behind wallet.escrowBalance. States: held, partially_released, released, disputed, expired.',
        responses: { 200: { description: 'Holds' } },
      },
      post: {
        tags: ['Wallets'], operationId: 'createEscrowHold',
        summary: 'Create an escrow hold (optionally with milestones)',
        description: 'Locks wallet funds under conditions. Milestone amounts must sum to the hold amount. Optional expiresInDays triggers automatic expiry and refund.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['walletId', 'amount'], properties: {
          walletId: { type: 'string' }, amount: { type: 'number' }, counterparty: { type: 'string' },
          conditions: { type: 'object' }, expiresAt: { type: 'string', format: 'date-time', nullable: true },
          milestones: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, amount: { type: 'number' } } } },
        } } } } },
        responses: { 201: { description: 'Hold created' }, 400: { description: 'Invalid amount or milestones', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } },
      },
    },
    '/api/escrow/holds/{id}/release': {
      post: {
        tags: ['Wallets'], operationId: 'releaseEscrowHold',
        summary: 'Release from a hold (full, partial, or by milestone index)',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: {
          milestoneIndex: { type: 'integer', description: 'Release this milestone instead of an explicit amount' },
          amount: { type: 'number', description: 'Explicit amount to release (ignored when milestoneIndex is set)' },
          note: { type: 'string' },
        } } } } },
        responses: { 200: { description: 'Release result (released, remaining, state)' }, 400: { description: 'Hold not in a releasable state' } },
      },
    },
    '/api/escrow/holds/{id}/dispute': {
      post: {
        tags: ['Wallets'], operationId: 'disputeEscrowHold',
        summary: 'Dispute a hold — funds stay locked pending resolution',
        responses: { 200: { description: 'Dispute recorded' }, 400: { description: 'Hold not active' } },
      },
    },
    '/api/escrow/holds/{id}': {
      delete: {
        tags: ['Wallets'], operationId: 'refundEscrowHold',
        summary: 'Refund an active hold back to the wallet (full refund)',
        responses: { 200: { description: 'Refunded' }, 400: { description: 'Hold already released/expired' } },
      },
    },
    '/api/wallets/{id}/operations': {
      post: {
        tags: ['Wallets'], operationId: 'walletOperation',
        summary: 'Wallet operation (send / convert / escrow / deposit / withdraw) — scoped to the caller wallet',
        description: 'Body: { type, amount, counterparty?, memo?, bankAccountId? }. `deposit` moves funds from a linked bank account into the wallet and `withdraw` moves them back — both require `bankAccountId` and a same-currency account (cross-currency goes wallet → convert). Bank-side balance changes persist via the account mirror. There is deliberately no `receive` op: inbound funds arrive only through deposits, partner settlements, or recorded ledger events — never a client-initiated credit.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 201: { description: 'Transaction' }, 202: { description: 'Queued for dual authorization' }, 404: { description: 'Wallet not found (foreign or unknown ids are indistinguishable)' } },
      },
    },
    '/api/wallets/import': {
      post: {
        tags: ['Wallets'], operationId: 'importWalletStatement',
        summary: 'Import a bank statement (OFX or CSV) into the wallet ledger',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['content'], properties: {
          content: { type: 'string', description: 'Raw OFX or CSV text' },
          format: { type: 'string', enum: ['ofx', 'csv'] },
        } } } } },
        responses: { 201: { description: 'Import summary', content: { 'application/json': { schema: { type: 'object', properties: { imported: { type: 'number' }, totalParsed: { type: 'number' }, sample: { type: 'array' } } } } } } },
      },
    },

    // ── Wallets & money ledger ────────────────────────────────────────────────
    '/api/wallets': {
      get: {
        tags: ['Wallets'], operationId: 'listWallets',
        summary: 'List the caller\'s wallets (self-scoped for every role)',
        description: 'Returns only the authenticated user\'s wallets. A default USD wallet is provisioned on first access. There is no cross-user wallet view — liquidity managers and admins see only their own wallets. Every money movement in the app (sweeps, repo trades, MyStocks, BNY wires, wallet ops) is recorded in the wallet transaction ledger.',
        responses: {
          200: { description: 'Wallets', content: { 'application/json': { schema: { type: 'array', items: { type: 'object', properties: {
            id: { type: 'string' }, currency: { type: 'string' }, balance: { type: 'number' },
            escrowBalance: { type: 'number' }, status: { type: 'string' },
          } } } } } },
        },
      },
      post: {
        tags: ['Wallets'], operationId: 'createWallet',
        summary: 'Open a wallet in another currency',
        description: 'Creates (or returns the existing) wallet for an ISO 4217 currency — users can hold one wallet per currency and fund local-currency repo markets from them. `currency` must be a valid ISO 4217 code (see the shared CURRENCIES list). Idempotent per (user, currency).',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['currency'], properties: {
          currency: { type: 'string', minLength: 3, maxLength: 3, description: 'ISO 4217 code, e.g. EUR, NGN, JPY' },
          label: { type: 'string', maxLength: 60, description: 'Optional display label' },
        } } } } },
        responses: {
          201: { description: 'Wallet', content: { 'application/json': { schema: { type: 'object' } } } },
          400: { description: 'Unsupported currency or invalid body' },
        },
      },
    },
    '/api/wallet-transactions': {
      get: {
        tags: ['Wallets'], operationId: 'listWalletTransactions',
        summary: 'The caller\'s unified money ledger (newest first)',
        description: 'Every money movement recorded against the caller\'s wallets: wallet ops (send/receive/convert/escrow/deposit/withdraw) plus ledger events for sweeps (sweep_out, sweep_in, income_in), repo trades (repo_out, repo_in) and venue transfers. Ledger events record history — they never mutate wallet balances directly.',
        responses: {
          200: { description: 'Transactions', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } } },
        },
      },
    },
    '/api/money-instructions': {
      get: {
        tags: ['Wallets'], operationId: 'listMoneyInstructions',
        summary: 'The caller\'s money instructions — the pass-through rail trace (newest first)',
        description: 'Every funds movement the app has instructed under the pass-through custody model: sweeps, repo orders, payments and escrow holds. `instructed` rows reserve the amount against the source bank account (reducing available balance); `settled` rows were confirmed by the bank feed and already moved the mirrored balance; `reversed`/`failed`/`expired` rows released their reservation. Optional `?status=` filter.',
        parameters: [{ name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['instructed', 'settled', 'reversed', 'failed', 'expired'] } }],
        responses: {
          200: { description: 'Instructions', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } } },
        },
      },
    },
    '/api/beneficiaries/{id}': {
      patch: {
        tags: ['Payments'], operationId: 'updateBeneficiary',
        summary: 'Update an address-book beneficiary — owned rows only',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Updated' }, 404: { description: 'Not found' } },
      },
      delete: {
        tags: ['Payments'], operationId: 'deleteBeneficiary',
        summary: 'Remove a beneficiary — owned rows only',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 204: { description: 'Removed' }, 404: { description: 'Not found' } },
      },
    },
    '/api/goals': {
      get: {
        tags: ['Payments'], operationId: 'listGoals',
        summary: 'List savings goals with server-derived funding progress',
        description: 'Progress (funded/progressPct/monthsLeft/onTrack) is always computed from live wallet/account balances — never stored.',
        responses: { 200: { description: 'Goals with progress' } },
      },
      post: {
        tags: ['Payments'], operationId: 'createGoal',
        summary: 'Create a savings goal (plan-gated: goals)',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name', 'currency', 'targetAmount'], properties: {
          name: { type: 'string' }, currency: { type: 'string' }, targetAmount: { type: 'number' },
          targetDate: { type: 'string', format: 'date' }, accountId: { type: 'string' },
          monthlyPlanned: { type: 'number' }, note: { type: 'string' },
        } } } } },
        responses: { 201: { description: 'Created (with progress)' }, 400: { description: 'Validation or plan-limit error' } },
      },
    },
    '/api/goals/{id}': {
      patch: {
        tags: ['Payments'], operationId: 'updateGoal',
        summary: 'Update / archive a goal — owned rows only',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Updated (with progress)' }, 404: { description: 'Not found' } },
      },
      delete: {
        tags: ['Payments'], operationId: 'deleteGoal',
        summary: 'Delete a goal — owned rows only',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 204: { description: 'Removed' }, 404: { description: 'Not found' } },
      },
    },

    // ── Approvals (maker/checker) ─────────────────────────────────────────────
    '/api/approvals': {
      get: {
        tags: ['Payments'], operationId: 'listApprovals',
        summary: 'List dual-authorization requests visible to the caller',
        responses: { 200: { description: 'Approval requests' } },
      },
      post: {
        tags: ['Payments'], operationId: 'createApproval',
        summary: 'Submit an action for dual authorization (plan feature: dual_auth_approvals)',
        'x-feature': 'dual_auth_approvals',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { 201: { description: 'Queued for approval' }, 400: { description: 'Validation error' } },
      },
    },
    '/api/approvals/settings': {
      get: {
        tags: ['Payments'], operationId: 'getApprovalSettings',
        summary: 'Read the org\'s dual-authorization policy (threshold, delegates)',
        responses: { 200: { description: 'Approval policy' } },
      },
      patch: {
        tags: ['Payments'], operationId: 'updateApprovalSettings',
        summary: 'Update the dual-authorization policy',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { 200: { description: 'Updated' } },
      },
    },
    '/api/approvals/{id}/decision': {
      post: {
        tags: ['Payments'], operationId: 'decideApproval',
        summary: 'Approve or reject a pending request (separation of duties enforced)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['decision'], properties: { decision: { type: 'string', enum: ['approved', 'rejected'] }, note: { type: 'string' } } } } } },
        responses: { 200: { description: 'Decided' }, 403: { description: 'Requester cannot self-approve / not an approver' }, 409: { description: 'Already decided or expired' } },
      },
    },
    '/api/approvals/{id}/execute': {
      post: {
        tags: ['Payments'], operationId: 'executeApproval',
        summary: 'Execute an approved request exactly once',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Executed' }, 409: { description: 'Not approved or already executed' } },
      },
    },

    // ── Beneficiaries ─────────────────────────────────────────────────────────
    '/api/beneficiaries': {
      get: {
        tags: ['Payments'], operationId: 'listBeneficiaries',
        summary: 'List the caller\'s address-book beneficiaries (plan feature: beneficiary_directory)',
        'x-feature': 'beneficiary_directory',
        responses: { 200: { description: 'Beneficiaries' } },
      },
      post: {
        tags: ['Payments'], operationId: 'createBeneficiary',
        summary: 'Add a beneficiary — owned rows only',
        'x-feature': 'beneficiary_directory',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { 201: { description: 'Created' }, 400: { description: 'Validation error' } },
      },
    },
    '/api/billing': {
      get: {
        tags: ['Payments'], operationId: 'getBilling',
        summary: 'Current plan, interest-share statement and billing status',
        responses: { 200: { description: 'Billing state' } },
      },
    },
    '/api/billing/plan': {
      post: {
        tags: ['Payments'], operationId: 'changePlan',
        summary: 'Change the subscription plan',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['planId'], properties: { planId: { type: 'string' } } } } } },
        responses: { 200: { description: 'Plan changed' }, 400: { description: 'Unknown plan' } },
      },
    },
    '/api/fx/status': {
      get: {
        tags: ['FX'], operationId: 'fxStatus',
        summary: 'FX provider integration status',
        description: 'Which provider prices FX rates right now (executive provider when credentials are configured, reference-mid fallback otherwise), rate freshness and currency coverage.',
        responses: {
          200: { description: 'Status', content: { 'application/json': { schema: { type: 'object', properties: {
            source: { type: 'string', enum: ['live', 'baseline'] }, fetchedAt: { type: 'string', format: 'date-time' },
            currencies: { type: 'number' }, provider: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, mode: { type: 'string', enum: ['live', 'reference'] }, configured: { type: 'boolean' }, envVars: { type: 'array', items: { type: 'string' } } } },
          } } } } },
        },
      },
    },


    '/api/repo/providers': {
      get: {
        tags: ['Repo'], operationId: 'listRepoProviders',
        summary: 'Repo provider connections & health',
        description: 'Every institutional repo venue (BNY REST, Clearstream CmaX, TMX CDS CCMS, DTCC FICC) with live-vs-simulated mode, transport, required credential env vars, capabilities, and the live market-rate anchor used for pricing. API keys need the `read:repo` scope.',
        responses: {
          200: { description: 'Provider registry + current market anchor', content: { 'application/json': { schema: { type: 'object', properties: { providers: { type: 'array', items: { $ref: '#/components/schemas/RepoProviderConnection' } }, market: { type: 'object', nullable: true } } } } } },
        },
      },
    },
    '/api/repo/portfolios': {
      get: {
        tags: ['Repo'], operationId: 'listRepoPortfolios',
        summary: 'Repo portfolio listing across providers',
        description: 'Tri-party / GCF repo portfolios available to the caller across every configured provider, each with a live execution-rate quote (SOFR-anchored for USD venues, CORRA for CCMS). Scope: `read:repo`.',
        responses: {
          200: { description: 'Repo portfolios with quotes', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/RepoPortfolio' } } } } },
        },
      },
    },
    '/api/repo/orders': {
      post: {
        tags: ['Repo'], operationId: 'placeRepoOrder',
        summary: 'Place a repo order (sweep in / sweep out / term)',
        description: 'Places an order against a repo portfolio. Validates venue limits, captures the execution-rate anchor at submit time, walks the order through the broker state machine (submitted → settled, or failed with a reason), books the trade and hash-chained ledger entries, and fires `repo.order.settled` webhooks. Send an `Idempotency-Key` header to make replays safe. Scope: `execute:repo.orders`.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['repoPortfolioId', 'side', 'amount'], properties: {
          repoPortfolioId: { type: 'string', example: 'rp-bny-exec-1-u1' },
          side: { type: 'string', enum: ['sweep_in', 'sweep_out', 'term_open', 'term_close'], example: 'sweep_in' },
          amount: { type: 'number', example: 100000 },
          idempotencyKey: { type: 'string', example: 'ord-20260903-0001' },
        } } } } },
        responses: {
          201: { description: 'Order settled', content: { 'application/json': { schema: { $ref: '#/components/schemas/RepoOrder' } } } },
          202: { description: 'Order submitted — awaiting venue confirmation' },
          400: { $ref: '#/components/responses/BadRequest' },
        },
      },
      get: {
        tags: ['Repo'], operationId: 'listRepoOrders',
        summary: 'Repo order history',
        responses: { 200: { description: 'Orders (newest first)', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/RepoOrder' } } } } } },
      },
    },
    '/api/repo/orders/{id}/cancel': {
      post: {
        tags: ['Repo'], operationId: 'cancelRepoOrder',
        summary: 'Cancel an un-settled repo order',
        responses: { 200: { description: 'Cancelled order' }, 400: { $ref: '#/components/responses/BadRequest' } },
      },
    },
    '/api/repo/orders/{id}/retry': {
      post: {
        tags: ['Repo'], operationId: 'retryRepoOrder',
        summary: 'Retry a failed or cancelled repo order (within 24 h)',
        responses: { 200: { description: 'Retried order' }, 400: { $ref: '#/components/responses/BadRequest' } },
      },
    },
    '/api/repo/positions': {
      get: {
        tags: ['Repo'], operationId: 'getRepoPositions',
        summary: 'Live repo positions per provider',
        description: 'Cash available, repo principal outstanding, accrued interest, collateral posted and next maturity for each venue. Scope: `read:repo`.',
        responses: { 200: { description: 'Positions', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/RepoPosition' } } } } } },
      },
    },
    '/api/repo/ledger': {
      get: {
        tags: ['Repo'], operationId: 'getRepoLedger',
        summary: 'Repo trade ledger (hash-chained)',
        description: 'Chronological, tamper-evident ledger of repo activity — order submissions, principal movements, interest credits. Supports `providerId`, `from`, `to`, `limit` query filters. Scope: `read:repo.ledger`.',
        responses: { 200: { description: 'Ledger entries (newest first)', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/RepoLedgerEntry' } } } } } },
      },
    },
    '/api/repo/risk': {
      get: {
        tags: ['Repo'], operationId: 'getRepoRisk',
        summary: 'Own repo risk dashboard',
        responses: { 200: { description: 'Risk dashboard', content: { 'application/json': { schema: { $ref: '#/components/schemas/RepoRiskDashboard' } } } } },
      },
    },
    '/api/repo/trades': {
      get: {
        tags: ['Repo'], operationId: 'listRepoTrades',
        summary: 'Own repo trades (open + matured)',
        description: 'Every repo trade belonging to the caller, newest first. Trades carry autoRollover (policy), rolloverCount and rolledIntoTradeId (chain of rolls). Scope: `read:repo`.',
        responses: { 200: { description: 'Trades', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } } } },
      },
    },
    '/api/repo/trades/{id}/rollover': {
      patch: {
        tags: ['Repo'], operationId: 'setAutoRollover',
        summary: 'Flip the auto-rollover policy on an open trade',
        description: 'When the trade matures, the daily settlement job re-places the principal plus interest into a fresh trade at the live reference rate (enabled) or returns the funds (disabled). Applies at next maturity; the follow-on roll inherits the policy — disable it on the latest open trade to stop the chain. Scope: `execute:repo.orders`.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['autoRollover'], properties: { autoRollover: { type: 'boolean' } } } } } },
        responses: {
          200: { description: 'Updated trade', content: { 'application/json': { schema: { type: 'object' } } } },
          400: { $ref: '#/components/responses/BadRequest' },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
    },
    '/api/repo/rollovers/upcoming': {
      get: {
        tags: ['Repo'], operationId: 'listUpcomingRollovers',
        summary: 'Upcoming auto-rollover events',
        description: 'Open trades of the caller with autoRollover enabled, soonest maturity first, capped at 20. Each row carries the projected rolled amount (principal + accrued interest — the same formula the settlement job applies), days-until-maturity and the roll-chain depth. Powers the dashboard\'s upcoming-rolls card. Scope: `read:repo`.',
        responses: {
          200: { description: 'Upcoming rolls', content: { 'application/json': { schema: { type: 'object', properties: {
            asOf: { type: 'string', format: 'date-time' },
            upcoming: { type: 'array', items: { type: 'object', properties: {
              tradeId: { type: 'string' }, providerId: { type: 'string' }, currency: { type: 'string' },
              amount: { type: 'number' }, ratePct: { type: 'number' }, interestAmount: { type: 'number' },
              rolledAmount: { type: 'number' }, maturityDate: { type: 'string', format: 'date' },
              daysUntil: { type: 'number' }, rolloverCount: { type: 'number' }, openDate: { type: 'string', format: 'date' },
            } } },
            totals: { type: 'object', properties: {
              count: { type: 'number' }, nextMaturityDate: { type: 'string', format: 'date' }, nextMaturityAmount: { type: 'number' },
            } },
          } } } } },
        },
      },
    },
    '/api/repo/settlement-calendar': {
      get: {
        tags: ['Repo'], operationId: 'repoSettlementCalendar',
        summary: 'Upcoming repo maturities and 30-day settlement history',
        responses: { 200: { description: 'Settlement calendar' } },
      },
    },
    '/api/reports/tax-export.csv': {
      get: {
        tags: ['Reports'], operationId: 'exportTaxCsv',
        summary: 'Download interest income as a CSV tax export for a year',
        parameters: [{ name: 'year', in: 'query', schema: { type: 'integer', example: 2026 } }],
        responses: { 200: { description: 'CSV file (attachment)' } },
      },
    },

    // ── Reports ──────────────────────────────────────────────────────────────
    '/api/reports/cashflow-13w': {
      get: {
        tags: ['Reports'], operationId: 'cashflow13Week',
        summary: '13-week vectorized cash-flow report',
        description: 'ISO-week buckets (13 weeks ending the current week), per-account beginning/inflow/outflow/ending balance per week, computed from real sweep history. USD-only totals; non-USD accounts are listed separately rather than summed. `?format=csv` streams the account×week matrix with a TOTAL row.',
        parameters: [{ name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'csv'] }, example: 'json' }],
        responses: {
          200: { description: 'Report payload (JSON default)', content: {
            'application/json': { schema: { type: 'object', properties: {
              generatedAt: { type: 'string', format: 'date-time' }, currency: { type: 'string', example: 'USD' }, weeks: { type: 'number', example: 13 },
              accounts: { type: 'array', items: { type: 'object', properties: {
                accountId: { type: 'string' }, name: { type: 'string' }, currency: { type: 'string' }, beginning: { type: 'number' },
                weeks: { type: 'array', items: { type: 'object', properties: { week: { type: 'number' }, weekStart: { type: 'string', format: 'date' }, inflow: { type: 'number' }, outflow: { type: 'number' }, ending: { type: 'number' } } } },
              } } },
              totals: { type: 'object', properties: { beginning: { type: 'number' }, ending: { type: 'number' }, inflow: { type: 'number' }, outflow: { type: 'number' } } },
            } } },
            'text/csv': { description: 'CSV when format=csv' },
          } },
          400: { $ref: '#/components/responses/BadRequest' },
        },
      },
    },
    '/api/settlements/daily': {
      get: {
        tags: ['Reports'], operationId: 'dailySettlements',
        summary: 'Daily settlement — aggregate summary + line items',
        description: 'Stripe-style settlement view for one UTC day: every money event cleared from sweeps (deployment debit, principal settlement credit charged once at the plan fee, interest), wallet ledger operations, and repo trades (maturities, auto-rollover redeployments, fresh deployments). Each line item carries gross, fees, currency, the FX mid used and the FX translation effect; the summary aggregates gross/fees/fx/net in the USD base so `net = gross − fees + fx` holds exactly. The summary always covers the FULL day; line items paginate by cursor (page with `limit`, continue with `cursor = nextCursor` from the previous response) so days with more items than one page keep working.',
        parameters: [
          { name: 'date', in: 'query', schema: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', example: '2026-10-13' }, description: 'UTC settlement date (default: today)' },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 2000, default: 500 }, description: 'Line-item page size. The summary is never affected by pagination.' },
          { name: 'cursor', in: 'query', schema: { type: 'string' }, description: 'Opaque pagination cursor — the nextCursor value from the previous page; omit for the first page.' },
        ],
        responses: {
          200: { description: 'Daily settlement report', content: {
            'application/json': { schema: { type: 'object', properties: {
              date: { type: 'string', format: 'date' }, generatedAt: { type: 'string', format: 'date-time' }, baseCurrency: { type: 'string', example: 'USD' },
              summary: { type: 'object', properties: {
                gross: { type: 'number' }, fees: { type: 'number' }, fx: { type: 'number' }, net: { type: 'number' },
                credits: { type: 'number' }, debits: { type: 'number' },
                itemCounts: { type: 'object', properties: { sweep: { type: 'number' }, wallet: { type: 'number' }, repo: { type: 'number' }, total: { type: 'number' } } },
              } },
              items: { type: 'array', items: { type: 'object', properties: {
                id: { type: 'string' }, source: { type: 'string', enum: ['sweep', 'wallet', 'repo'] }, type: { type: 'string' }, description: { type: 'string' },
                direction: { type: 'string', enum: ['credit', 'debit'] }, gross: { type: 'number' }, fees: { type: 'number' }, net: { type: 'number' },
                currency: { type: 'string' }, fxRate: { type: 'number' }, netUsd: { type: 'number' }, fxImpact: { type: 'number' }, at: { type: 'string', format: 'date-time' },
              } } },
              itemCap: { type: 'number', example: 500 },
              itemTotal: { type: 'number', description: 'Total line items in the day — may exceed items.length while more pages remain' },
              nextCursor: { type: 'string', nullable: true, description: 'Cursor for the next item page; absent/empty when this page is the last' },
              fx: { type: 'object', properties: { source: { type: 'string', enum: ['live', 'baseline'] }, fetchedAt: { type: 'string', format: 'date-time' }, provider: { type: 'string' } } },
            } } },
          } },
          400: { $ref: '#/components/responses/BadRequest' },
        },
      },
    },
    '/api/settlements/range': {
      get: {
        tags: ['Reports'], operationId: 'settlementsRange',
        summary: 'Settlements range — per-day rollups (week/month chart feed)',
        description: 'One aggregate summary per UTC day across an inclusive date range, plus the range totals. Each day\'s rollup uses the same gross/fees/fx/net math as the daily endpoint (and matches that day\'s summary exactly); empty days are included and zeroed so chart series stay aligned. Days beyond the 120-day cap are rejected — page week/month views instead. With `project=1`, pending sweeps and open repo trades whose expected settlement falls after `to` are appended as `projected: true` days (forward-looking maturity forecasts, kept out of `totals` and reported in `projectedTotals`). Scope: settlements read.',
        parameters: [
          { name: 'from', in: 'query', required: true, schema: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', example: '2026-10-01' }, description: 'First UTC day (inclusive)' },
          { name: 'to', in: 'query', required: true, schema: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', example: '2026-10-31' }, description: 'Last UTC day (inclusive); must be ≥ from; span ≤ 120 days' },
          { name: 'project', in: 'query', schema: { type: 'string', enum: ['0', '1'] }, description: '`1` appends forward-looking projected settlement days after `to` (default: history only)' },
        ],
        responses: {
          200: { description: 'Range rollup', content: {
            'application/json': { schema: { type: 'object', properties: {
              from: { type: 'string', format: 'date' }, to: { type: 'string', format: 'date' }, generatedAt: { type: 'string', format: 'date-time' }, baseCurrency: { type: 'string', example: 'USD' },
              maxDays: { type: 'number', example: 120 },
              days: { type: 'array', description: 'Ascending, one entry per inclusive day; with project=1 projected forecast days append afterwards', items: { type: 'object', properties: {
                date: { type: 'string', format: 'date' },
                projected: { type: 'boolean', description: 'True for forward-looking maturity forecasts (never for cleared history)' },
                summary: { type: 'object', properties: {
                  gross: { type: 'number' }, fees: { type: 'number' }, fx: { type: 'number' }, net: { type: 'number' }, credits: { type: 'number' }, debits: { type: 'number' },
                  itemCounts: { type: 'object', properties: { sweep: { type: 'number' }, wallet: { type: 'number' }, repo: { type: 'number' }, total: { type: 'number' } } },
                  bySource: { type: 'object', properties: { sweep: { type: 'number' }, wallet: { type: 'number' }, repo: { type: 'number' } } },
                } },
              } } },
              totals: { type: 'object', description: 'Σ of all day summaries — net = gross − fees + fx holds', properties: {
                gross: { type: 'number' }, fees: { type: 'number' }, fx: { type: 'number' }, net: { type: 'number' }, credits: { type: 'number' }, debits: { type: 'number' },
                itemCounts: { type: 'object', properties: { sweep: { type: 'number' }, wallet: { type: 'number' }, repo: { type: 'number' }, total: { type: 'number' } } },
                bySource: { type: 'object', properties: { sweep: { type: 'number' }, wallet: { type: 'number' }, repo: { type: 'number' } } },
              } },
              projectedTotals: { type: 'object', nullable: true, description: 'Σ of the projected days (present only with project=1 and pending positions exist)', properties: {
                gross: { type: 'number' }, fees: { type: 'number' }, fx: { type: 'number' }, net: { type: 'number' }, credits: { type: 'number' }, debits: { type: 'number' },
                itemCounts: { type: 'object', properties: { sweep: { type: 'number' }, wallet: { type: 'number' }, repo: { type: 'number' }, total: { type: 'number' } } },
                bySource: { type: 'object', properties: { sweep: { type: 'number' }, wallet: { type: 'number' }, repo: { type: 'number' } } },
              } },
              fx: { type: 'object', properties: { source: { type: 'string', enum: ['live', 'baseline'] }, fetchedAt: { type: 'string', format: 'date-time' }, provider: { type: 'string' } } },
            } } },
          } },
          400: { $ref: '#/components/responses/BadRequest' },
        },
      },
    },
    '/api/settlements/daily.csv': {
      get: {
        tags: ['Reports'], operationId: 'dailySettlementsCsv',
        summary: 'Daily settlement line items — CSV download',
        description: 'Whole-day settlement line items as an RFC 4180 CSV attachment (sweeppro-settlements-<date>.csv). Same gross/fees/net/FX arithmetic as /api/settlements/daily — every row satisfies net = gross − fees and netUsd = net × fxRate — but the file is a dataset: no pagination, rows run oldest → newest chronologically. Carries the date, timestamp, source, type, description, direction, currency, gross, fees, net, fxRate and netUsd of each item.',
        parameters: [
          { name: 'date', in: 'query', schema: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', example: '2026-10-13' }, description: 'UTC settlement date (default: today)' },
        ],
        responses: {
          200: { description: 'CSV file attachment', content: {
            'text/csv': { schema: { type: 'string' } },
          } },
          400: { $ref: '#/components/responses/BadRequest' },
        },
      },
    },
    '/api/reports/templates': {
      get: {
        tags: ['Reports'], operationId: 'listReportTemplates',
        summary: 'List available report templates',
        responses: { 200: { description: 'Templates', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } }}}},
      },
    },
    '/api/reports/delivery/history': {
      get: {
        tags: ['Reports'], operationId: 'getReportDeliveryHistory',
        summary: 'Report delivery history (scheduled branded-PDF deliveries)',
        description: 'Newest-first ledger of scheduled report deliveries for the caller: timestamp, recipients, PDF size and sent/failed status.',
        responses: { 200: { description: 'Delivery records', content: { 'application/json': { schema: { type: 'array', items: { type: 'object', properties: {
          at: { type: 'string', format: 'date-time' },
          frequency: { type: 'string', enum: ['daily', 'weekly', 'monthly'] },
          template: { type: 'string' },
          recipients: { type: 'array', items: { type: 'string' } },
          pdfSizeBytes: { type: 'number' },
          status: { type: 'string', enum: ['sent', 'failed'] },
          error: { type: 'string' },
        } } }}}}},
      },
    },
    '/api/reports/generate': {
      post: {
        tags: ['Reports'], operationId: 'generateReport',
        summary: 'Generate a report',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['templateId'],
            properties: {
              templateId: { type: 'string', enum: ['daily', 'monthly', 'tax', 'compliance'] },
              from:       { type: 'string', format: 'date' },
              to:         { type: 'string', format: 'date' },
            },
          }}},
        },
        responses: { 201: { description: 'Report generated', content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, content: { type: 'string' } } } }}}},
      },
    },
    '/api/reports/{id}/pdf': {
      get: {
        tags: ['Reports'], operationId: 'downloadReportPdf',
        summary: 'Download a generated report as a PDF file',
        description: 'Serves the persisted PDF bytes (stored in KV at generation time) as an attachment. Returns 404 when the report is unknown or was generated before PDF persistence existed.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'PDF file', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } },
          401: { description: 'Unauthenticated' },
          404: { description: 'Report or PDF not found' },
        },
      },
    },
    '/api/export/{dataset}.csv': {
      get: {
        tags: ['Reports'], operationId: 'exportDataset',
        summary: 'CSV export of a caller-scoped dataset (plan feature: csv_exports)',
        description: 'Datasets: wallet-transactions, sweeps, audit, repo-ledger, beneficiaries. `beneficiaries` also has a dedicated `/api/export/beneficiaries.csv` route.',
        'x-feature': 'csv_exports',
        parameters: [{ name: 'dataset', in: 'path', required: true, schema: { type: 'string', enum: ['wallet-transactions', 'sweeps', 'audit', 'repo-ledger', 'beneficiaries'] } }],
        responses: { 200: { description: 'text/csv export' }, 403: { description: 'Plan feature disabled' }, 404: { description: 'Unknown dataset' } },
      },
    },
    '/api/reports/history': {
      get: {
        tags: ['Reports'], operationId: 'listReportHistory',
        summary: 'Generated report history for the caller',
        responses: { 200: { description: 'Report history' } },
      },
    },
    '/api/reports/delivery': {
      get: {
        tags: ['Reports'], operationId: 'getReportDelivery',
        summary: 'Report delivery schedule/preferences',
        responses: { 200: { description: 'Delivery settings' } },
      },
      patch: {
        tags: ['Reports'], operationId: 'updateReportDelivery',
        summary: 'Update report delivery schedule/preferences',
        responses: { 200: { description: 'Updated' } },
      },
    },

    // ── Analytics ────────────────────────────────────────────────────────────
    '/api/ai/forecast': {
      get: {
        tags: ['Analytics'], operationId: 'getForecast',
        summary: 'Predictive balance forecast (Damped Holt EWMA)',
        description: 'Returns a daily balance forecast with 95% confidence intervals, weekday seasonality profile, model diagnostics, and walk-forward accuracy telemetry (WMAPE, MAPE, 95%-band hit rate). Standard horizons: 7 (operational), 30 (tactical), 90 (13-week strategic). Requires the predictive_forecasting plan feature.',
        parameters: [{ name: 'days', in: 'query', schema: { type: 'integer', minimum: 7, maximum: 90, default: 30 } }],
        'x-feature': 'predictive_forecasting',
        responses: {
          200: {
            description: 'Forecast output',
            content: { 'application/json': { schema: {
              type: 'object',
              properties: {
                points:          { type: 'array', items: { $ref: '#/components/schemas/ForecastPoint' } },
                weekdayProfile:  { type: 'array', items: { type: 'object', properties: { day: { type: 'string' }, avg: { type: 'number' }, index: { type: 'number' } } } },
                method:          { type: 'string' },
                mae:             { type: 'number', description: 'Mean absolute error of one-step-ahead forecasts' },
                residualStd:     { type: 'number' },
                trendPerDay:     { type: 'number' },
                horizonDays:     { type: 'number', description: 'Echoed horizon length in days' },
                accuracy:        { type: 'object', nullable: true, description: 'Walk-forward backtest over the latest quarter of observed history (null below 20 observations)', properties: {
                  wmapePct:      { type: 'number', description: 'Volume-weighted mean absolute percent error, %' },
                  maePct:        { type: 'number', description: 'Mean absolute percent error, %' },
                  bandHitRatePct: { type: 'number', description: 'Share of days actual fell inside the 95% band, %' },
                  samples:       { type: 'number' },
                } },
              },
            }}},
          },
          403: { description: 'predictive_forecasting disabled on the caller plan', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        },
      },
    },
    '/api/ai/recommendation': {
      get: {
        tags: ['Analytics'], operationId: 'getRecommendation',
        summary: 'Threshold optimization recommendation',
        description: 'Grid-searches sweep thresholds ($50K–$2M in $25K steps) over actual transaction history and returns the threshold that maximises annual interest income.',
        responses: {
          200: { description: 'Optimization result', content: { 'application/json': { schema: {
            type: 'object',
            properties: {
              headline:                       { type: 'string' },
              detail:                         { type: 'string' },
              currentThreshold:               { type: 'number' },
              optimalThreshold:               { type: 'number' },
              currentInterest:                { type: 'number' },
              optimalInterest:                { type: 'number' },
              projectedAdditionalAnnualYield: { type: 'number' },
              sweepCountDelta:                { type: 'integer' },
              confidence:                     { type: 'number', minimum: 0, maximum: 1 },
            },
          }}}},
        },
      },
    },
    '/api/ai/scenario': {
      post: {
        tags: ['Analytics'], operationId: 'runScenario',
        summary: 'What-if scenario modeling',
        description: 'Simulates annual interest income for a given threshold, sweep frequency, and portfolio allocation mix using actual account balances.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['threshold', 'frequencyPerWeek', 'allocation'],
            properties: {
              threshold:        { type: 'number', minimum: 50000, example: 500000 },
              frequencyPerWeek: { type: 'integer', minimum: 1, maximum: 7, example: 5 },
              allocation: {
                type: 'array',
                description: 'Portfolio allocation — must sum to 100',
                items: {
                  type: 'object', required: ['portfolioId', 'percent'],
                  properties: {
                    portfolioId: { type: 'string', example: 'port_mmf' },
                    percent:     { type: 'number', minimum: 0, maximum: 100, example: 60 },
                  },
                },
              },
            },
          }}},
        },
        responses: {
          200: { description: 'Scenario result', content: { 'application/json': { schema: { $ref: '#/components/schemas/ScenarioResult' }}}},
          400: { description: 'Allocation must total 100 or unknown portfolio', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }}}},
        },
      },
    },
    '/api/ai/anomalies': {
      get: {
        tags: ['Analytics'], operationId: 'getAnomalies',
        summary: 'Detected sweep anomalies (rolling 60-transaction Z-score)',
        responses: {
          200: { description: 'Anomalies', content: { 'application/json': { schema: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id:              { type: 'string' },
                severity:        { type: 'string', enum: ['red', 'yellow', 'blue'] },
                title:           { type: 'string' },
                explanation:     { type: 'string' },
                suggestedAction: { type: 'string' },
                at:              { type: 'string', format: 'date-time' },
              },
            },
          }}}},
        },
      },
    },
    '/api/ai/suggestions/{id}/apply': {
      post: {
        tags: ['Analytics'], operationId: 'applyAiSuggestion',
        summary: 'Apply an AI suggestion — per-user apply state only',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Applied' } },
      },
    },
    '/api/ai/suggestions/{id}/dismiss': {
      post: {
        tags: ['Analytics'], operationId: 'dismissAiSuggestion',
        summary: 'Dismiss an AI suggestion — per-user state only',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Dismissed' } },
      },
    },

    // ── Cash position & alerts ────────────────────────────────────────────────
    '/api/cash-position': {
      get: {
        tags: ['Analytics'], operationId: 'getCashPosition',
        summary: 'Consolidated cash position across banks, wallets, portfolios and repo',
        description: 'Totals for available, invested and escrow balances plus a 7-day forecast overlay. Plan feature: `cash_position`.',
        'x-feature': 'cash_position',
        responses: { 200: { description: 'Cash position snapshot' }, 403: { description: 'Plan feature disabled' } },
      },
    },
    '/api/ai/suggestions': {
      get: {
        tags: ['Analytics'], operationId: 'listAiSuggestions',
        summary: 'List AI-generated optimization suggestions',
        responses: { 200: { description: 'Suggestions' } },
      },
    },

    // ── Dashboard ────────────────────────────────────────────────────────────
    '/api/dashboard': {
      get: {
        tags: ['Dashboard'], operationId: 'getUserDashboard',
        summary: 'User dashboard summary',
        responses: {
          200: { description: 'Dashboard data', content: { 'application/json': { schema: {
            type: 'object',
            properties: {
              totalSwept:        { type: 'number' },
              interestEarned:    { type: 'number' },
              activeRules:       { type: 'integer' },
              recentSweeps:      { type: 'array', items: { $ref: '#/components/schemas/SweepTransaction' } },
              blendedApy:        { type: 'number' },
            },
          }}}},
        },
      },
    },
    '/api/monitor': {
      get: {
        tags: ['Dashboard'], operationId: 'getMonitor',
        summary: 'Portfolio health monitor feed for the caller',
        responses: { 200: { description: 'Monitor data' } },
      },
    },
    '/api/bank-statements': {
      get: {
        tags: ['Integrations'], operationId: 'listBankStatements',
        summary: 'List imported ISO 20022 statements',
        responses: { 200: { description: 'Statements' } },
      },
      post: {
        tags: ['Integrations'], operationId: 'importBankStatement',
        summary: 'Import a camt.053 or camt.052 (intraday) XML statement',
        description: 'Parses ISO 20022 XML server-side, normalizes entries with per-entry SHA-256 hashes (duplicate-import guard), reconciles the closing balance against the aggregator (returns variance/variancePct), and optionally rebases the account balance (applyBalance=true).',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['accountId', 'xml'], properties: {
          accountId: { type: 'string' }, xml: { type: 'string', description: 'Raw camt.053/052 XML (ISO 20022, namespace-agnostic)' },
          applyBalance: { type: 'boolean', description: 'Set the account balance to the statement closing balance when variance is nonzero' },
        } } } } },
        responses: {
          201: { description: 'Import summary with reconciliation' },
          400: { description: 'XML structure error or empty statement' },
          409: { description: 'Duplicate statement (same period already imported)' },
        },
      },
    },
    '/api/sync-health': {
      get: {
        tags: ['Integrations'], operationId: 'getSyncHealth',
        summary: 'Per-account bank sync SLA dashboard',
        description: 'Last-sync age vs the 24h aggregator SLA, breach flags, and camt statement coverage over the last 7 days.',
        responses: { 200: { description: 'Sync health' } },
      },
    },

    // ── Integrations ─────────────────────────────────────────────────────────
    '/api/integrations': {
      get: {
        tags: ['Integrations'], operationId: 'listIntegrations',
        summary: 'List integration status for all providers',
        responses: {
          200: { description: 'Integration statuses', content: { 'application/json': { schema: {
            type: 'array',
            items: {
              type: 'object', properties: {
                provider: { type: 'string', example: 'plaid' },
                category: { type: 'string', enum: ['bank', 'accounting', 'market_data', 'repo_execution', 'collaboration', 'kyc'] },
                mode:     { type: 'string', enum: ['live', 'simulated'] },
              },
            },
          }}}},
        },
      },
    },
    '/api/integrations/mine': {
      get: {
        tags: ['Integrations'], operationId: 'listMyConnections',
        summary: 'List my connected third-party integrations',
        description: 'Every provider this user has connected through a completed OAuth flow, with connection date and synced account count.',
        responses: { 200: { description: 'Connections', content: { 'application/json': { schema: { type: 'array', items: { type: 'object', properties: {
          provider: { type: 'string' }, name: { type: 'string' }, connectedAt: { type: 'string' }, accountCount: { type: 'number' }, mode: { type: 'string', enum: ['live', 'simulated'] },
        } } } } } } },
      },
    },
    '/api/market/repo': {
      get: {
        tags: ['Integrations'], operationId: 'getRepoMarketSnapshot',
        summary: 'Real-time repo market data (NY Fed / OFR / Bank of Canada)',
        description: 'Aggregates official public sources: NY Fed SOFR/BGCR/TGCR/EFFR/OBFR reference rates with volumes and history, overnight reverse-repo operation results (award rates, accepted amounts), OFR Short-Term Funding Monitor segmented US repo rates (tri-party vs DVP, overnight vs 30-day term), and Bank of Canada CORRA with trading volume and the standing term-repo facility balance. 15-minute cache; when all sources fail, serves the last good snapshot flagged `stale`. Observations older than 10 days are rejected as stale.',
        responses: {
          200: { description: 'Repo market snapshot', content: { 'application/json': { schema: { $ref: '#/components/schemas/RepoMarketSnapshot' }}}},
          503: { description: 'No snapshot available (cold start with all sources down)' },
        },
      },
    },

    // ── Investments (MyStocks Africa partner feed) ─────────────────────────────
    '/api/investments/market': {
      get: {
        tags: ['Integrations'], operationId: 'getInvestmentsMarket',
        summary: 'Equity display quotes for the Investment screens (MyStocks live/sandbox/simulated)',
        description: 'Live: partner catalog + batch display quotes (15-minute delayed). Simulated: deterministic offline dataset, clearly badged. Provider errors (e.g. 401) ride the payload `error` field.',
        responses: {
          200: { description: 'Market snapshot with mode badge (live | sandbox | simulated), quotes, optional provider error' },
          401: { description: 'Unauthenticated' },
        },
      },
    },
    '/api/investments/portfolio': {
      get: {
        tags: ['Integrations'], operationId: 'getInvestmentsPortfolio',
        summary: 'Investment portfolio performance/history (MyStocks live/sandbox/simulated)',
        description: 'Live: partner performance + history payloads verbatim. Simulated: deterministic positions, day-change and 90-day series. Provider errors ride the payload.',
        responses: {
          200: { description: 'Portfolio snapshot with mode badge, positions/series or live payloads, optional provider error' },
          401: { description: 'Unauthenticated' },
        },
      },
    },

    '/api/mystocks/connect': {
      post: {
        tags: ['Integrations'], operationId: 'connectMyStocksWallet',
        summary: 'Find-or-create the caller\'s MyStocks sub-account wallet and link it as a bank account',
        description: 'Idempotent on the partner-side uid (sweeppro:<userId> via POST /auto-register). Requires the admin-configured partner key. A repeat connect REFRESHES the existing row instead of duplicating it.',
        responses: {
          200: { description: 'Connect result: accountId, subAccountId, walletBalance, created, mode (live | sandbox)' },
          401: { description: 'Unauthenticated' },
          502: { description: 'MyStocks partner API error (key missing or rejected)' },
        },
      },
    },
    '/api/mystocks/sync/{accountId}': {
      post: {
        tags: ['Integrations'], operationId: 'syncMyStocksWalletBalance',
        summary: 'Refresh a linked MyStocks wallet from the authoritative partner balance',
        description: 'Real wallet-balance pull for a user-owned MyStocks bank-account row (the Refresh sync button).',
        responses: {
          200: { description: 'Refreshed account: balance, deltaApplied: 0' },
          401: { description: 'Unauthenticated' },
          403: { description: 'User identity not verified' },
          404: { description: 'Unknown account for the caller' },
          502: { description: 'MyStocks partner API error' },
        },
      },
    },
    '/api/integrations/accounting/accounts': {
      get: {
        tags: ['Integrations'], operationId: 'getAccountingBooks',
        summary: 'Connected accounting books (live OAuth provider balances or simulated book)',
        description: 'Live when a linked QuickBooks/Xero (etc.) provider exposes GL accounts; `stale` marks a cached snapshot, `error` surfaces provider failures verbatim.',
        responses: {
          200: { description: 'Books snapshot: mode, accounts, optional stale/error' },
          401: { description: 'Unauthenticated' },
        },
      },
    },

    // ── MyStocks wallet (partner sub-account wallet + USD Basket sweep target) ──
    '/api/mystocks/wallet': {
      get: {
        tags: ['Integrations'], operationId: 'getMyStocksWallet',
        summary: 'MyStocks sub-account wallet overview (balance, buying power, USD Basket snapshot)',
        description: 'One wallet per user (created by Bank Links → MyStocks). Balance is the authoritative partner walletBalance; buyingPower/withdrawable come from GET /users/{id}/buying-power. `fund` carries the resolved MyStocks USD Basket (pinned or catalog-discovered) with its 60-second pre-trade quote, or null with a `fundError` when undiscovered.',
        responses: {
          200: { description: 'Wallet summary with mode (sandbox | live), fund snapshot and fundError when applicable' },
          401: { description: 'Unauthenticated' },
          404: { description: 'No linked MyStocks wallet for the user (call POST /api/mystocks/connect first)' },
          502: { description: 'MyStocks partner API error (key rejected, gateway down)' },
        },
      },
    },
    '/api/mystocks/deposit': {
      post: {
        tags: ['Integrations'], operationId: 'depositMyStocksWallet',
        summary: 'Fund the MyStocks wallet from the partner master wallet (managed FX)',
        description: 'Real partner call POST /users/{userId}/deposit with an Idempotency-Key; the local balance row is resynced from the authoritative walletBalance afterwards. Body: { amount } (positive, USD; cap 100,000,000), optional business idempotencyKey.',
        responses: {
          200: { description: 'Deposit result: accountId, refreshed balance, provider payload' },
          400: { description: 'Invalid amount' },
          401: { description: 'Unauthenticated' },
          403: { description: 'User identity not verified (money movement requires verification)' },
          404: { description: 'No linked MyStocks wallet' },
          502: { description: 'MyStocks partner API error' },
        },
      },
    },
    '/api/mystocks/withdraw': {
      post: {
        tags: ['Integrations'], operationId: 'withdrawMyStocksWallet',
        summary: 'Move MyStocks wallet funds back to the partner master wallet',
        description: 'Real partner call POST /users/{userId}/withdraw (Idempotency-Key REQUIRED by the provider — minted when absent). Withdrawals exceeding withdrawableUsd fail with 400 UNSETTLED_FUNDS when settlement holds are enabled; the provider error surfaces verbatim. Body: { amount }.',
        responses: {
          200: { description: 'Withdrawal result: accountId, refreshed balance, provider payload' },
          400: { description: 'Invalid amount or provider rejection (e.g. UNSETTLED_FUNDS)' },
          401: { description: 'Unauthenticated' },
          403: { description: 'User identity not verified' },
          404: { description: 'No linked MyStocks wallet' },
          502: { description: 'MyStocks partner API error' },
        },
      },
    },
    '/api/mystocks/fund/subscribe': {
      post: {
        tags: ['Integrations'], operationId: 'investMyStocksUsdBasket',
        summary: 'Invest MyStocks wallet cash into the MyStocks USD Basket',
        description: 'The near-overnight sweep target. Quote → trade (GET /quote/{symbol} + POST /trade with cashValue) when the FUND is OMS-tradable; falls back to the documented fund subscription POST /users/{userId}/subscribe otherwise. The basket symbol resolves from the admin-pinned credential or catalog discovery (GET /assets, FUND + /usd.*basket/i). Body: { amount }.',
        responses: {
          200: { description: 'Investment result: accountId, path (quote-trade | subscribe), symbol, amount, provider order payload, refreshed balance' },
          400: { description: 'Invalid amount or provider rejection' },
          401: { description: 'Unauthenticated' },
          403: { description: 'User identity not verified' },
          404: { description: 'No linked wallet — or basket undiscovered (error explains how to pin the symbol)' },
          502: { description: 'MyStocks partner API error' },
        },
      },
    },

    // ── BNY Mellon custody rails (cash & custody; simulated until OAuth2 configured) ─
    '/api/bny/health': { get: { tags: ['Integrations'], operationId: 'getBnyHealth', summary: 'BNY Mellon integration mode (live / simulated).', responses: { 200: { description: 'Provider, mode (live|simulated), docs URL.' } } } },
    '/api/bny/accounts': { get: { tags: ['Integrations'], operationId: 'listBnyAccounts', summary: 'List custody accounts (BNY Mellon).', responses: { 200: { description: 'Custody accounts.' }, 502: { description: 'BNY API error or unconfigured.' } } } },
    '/api/bny/account-validation': { post: { tags: ['Integrations'], operationId: 'validateBnyAccount', summary: 'Validate a counterparty account number (pre-transfer check). Request body: { accountNumber }.', responses: { 200: { description: 'Validation result.' }, 400: { description: 'Invalid payload.' }, 502: { description: 'BNY API error.' } } } },
    '/api/bny/transfers': { post: { tags: ['Integrations'], operationId: 'initiateBnyTransfer', summary: 'Initiate a funds transfer (wire) through BNY custody. Request body: { amount, debitAccountId, creditAccountNumber, memo?, idempotencyKey? }.', responses: { 201: { description: 'Wire created.' }, 400: { description: 'Invalid payload or rejected by provider.' }, 502: { description: 'BNY API error.' } } } },
    '/api/bny/transfers/{id}': { get: { tags: ['Integrations'], operationId: 'getBnyTransfer', summary: 'Wire status by id.', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Wire.' }, 404: { description: 'Unknown wire.' }, 502: { description: 'BNY API error.' } } } },
    '/api/bny/transfers/{id}/cancel': { post: { tags: ['Integrations'], operationId: 'cancelBnyTransfer', summary: 'Cancel a pending wire.', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Cancelled wire.' }, 409: { description: 'Wire no longer cancellable.' }, 502: { description: 'BNY API error.' } } } },
    '/api/bny/fx/quote': { post: { tags: ['Integrations'], operationId: 'quoteBnyFx', summary: 'FX quote USD -> counter currency. Request body: { counter, amount }.', responses: { 200: { description: 'FX quote.' }, 400: { description: 'Invalid payload.' }, 502: { description: 'BNY API error.' } } } },
    '/api/market/repo/backtest': {
      get: {
        tags: ['Integrations'], operationId: 'backtestSweepVsRepo',
        summary: 'Backtest sweep yield vs real repo rates (90-day lookback)',
        description: 'Compares the user\'s actual sweep transactions against historical SOFR and CORRA overnight repo rates. Returns per-day actual yield, market yield (SOFR/CORRA), and the cumulative delta, plus summary statistics.',
        responses: {
          200: {
            description: 'Backtest results',
            content: { 'application/json': { schema: {
              type: 'object',
              properties: {
                days: { type: 'array', items: { type: 'object', properties: {
                  date: { type: 'string' }, sweptBalance: { type: 'number' }, interestEarned: { type: 'number' },
                  actualYieldPct: { type: 'number' }, sofrRate: { type: ['number', 'null'] }, corraRate: { type: ['number', 'null'] },
                  deltaVsSofr: { type: ['number', 'null'] }, deltaVsCorra: { type: ['number', 'null'] },
                } }},
                summary: { type: 'object', properties: {
                  totalSwept: { type: 'number' }, totalEarned: { type: 'number' },
                  annualizedActualYieldPct: { type: 'number' }, avgSofrPct: { type: ['number', 'null'] },
                  cumulativeDeltaVsSofr: { type: 'number' }, daysAnalyzed: { type: 'number' },
                  periodStart: { type: 'string' }, periodEnd: { type: 'string' },
                }},
                message: { type: 'string' },
              },
            }}},
          },
        },
      },
    },
    '/api/integrations/mine/connect': {
      post: {
        tags: ['Integrations'], operationId: 'connectMyIntegration',
        summary: 'Connect an accounting/market-data integration for the caller',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { 200: { description: 'Connected' }, 400: { description: 'Validation error' } },
      },
    },
    '/api/integrations/mine/disconnect': {
      post: {
        tags: ['Integrations'], operationId: 'disconnectMyIntegration',
        summary: 'Disconnect an integration for the caller',
        responses: { 200: { description: 'Disconnected' } },
      },
    },
    '/api/push/subscriptions': {
      get: {
        tags: ['Notifications'], operationId: 'listPushSubscriptions',
        summary: 'List this user’s browser push subscriptions (endpoint + device only)',
        responses: { 200: { description: 'Subscriptions' } },
      },
      post: {
        tags: ['Notifications'], operationId: 'registerPushSubscription',
        summary: 'Register a browser push subscription (idempotent per endpoint)',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['endpoint'], properties: {
          endpoint: { type: 'string', maxLength: 500 },
          keys: { type: 'object', properties: { p256dh: { type: 'string' }, auth: { type: 'string' } } },
          userAgent: { type: 'string' },
        } } } } },
        responses: { 201: { description: 'Registered' }, 503: { description: 'Push not configured on the platform' } },
      },
    },
    '/api/push/subscriptions/{id}': {
      delete: {
        tags: ['Notifications'], operationId: 'deletePushSubscription',
        summary: 'Remove a push subscription — owned rows only',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 204: { description: 'Removed' }, 404: { description: 'Not found' } },
      },
    },
    '/api/push/status': {
      get: {
        tags: ['Notifications'], operationId: 'getPushStatus',
        summary: 'Whether web push is configured (VAPID public key present) for this platform',
        responses: { 200: { description: 'Push configuration status' } },
      },
    },
    '/api/alerts': {
      get: {
        tags: ['Notifications'], operationId: 'listAlerts',
        summary: 'List triggered alerts for the caller',
        responses: { 200: { description: 'Alerts' } },
      },
    },

    // ── Webhooks ─────────────────────────────────────────────────────────────────
    '/api/webhooks': {
      get: {
        tags: ['Webhooks'], operationId: 'listWebhooks',
        summary: 'List registered webhook endpoints',
        responses: {
          200: { description: 'Webhooks', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Webhook' } }}}},
        },
      },
      post: {
        tags: ['Webhooks'], operationId: 'createWebhook',
        summary: 'Register a webhook endpoint',
        description: 'The `secret` field in the response is shown only once. Store it securely — it is used to verify `X-SweepPro-Signature` on every delivery. Canonical event taxonomy: `sweep.executed` (a sweep executed — success or detected failure), `trade.filled` (a repo trade filled), `settlement.completed` (the daily settlement batch finished), `balance.updated` (an authoritative balance moved — wallet operations, rebased accounts). Legacy aliases (`sweep.completed`, `repo.order.settled`, `wallet.activity`, …) remain accepted and deliverable so existing consumers keep working; new integrations should subscribe to the canonical names.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['url', 'events'],
            properties: {
              url:    { type: 'string', format: 'uri', example: 'https://your-app.com/webhooks/sweep' },
              events: { type: 'array', items: { type: 'string' }, example: ['sweep.executed', 'trade.filled', 'settlement.completed', 'balance.updated'] },
            },
          }}},
        },
        responses: {
          201: { description: 'Webhook registered (secret shown once)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Webhook' }}}},
        },
      },
    },
    '/api/webhooks/{id}': {
      delete: {
        tags: ['Webhooks'], operationId: 'deleteWebhook',
        summary: 'Remove a webhook endpoint',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 204: { description: 'Deleted' } },
      },
      patch: {
        tags: ['Webhooks'], operationId: 'updateWebhook',
        summary: 'Pause / resume or change the subscribed events',
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { active: { type: 'boolean' }, events: { type: 'array', items: { type: 'string' } } } } } } },
        responses: { 200: { description: 'Updated webhook' } },
      },
    },
    '/api/webhooks/{id}/deliveries': {
      get: {
        tags: ['Webhooks'], operationId: 'listWebhookDeliveries',
        summary: 'Delivery history for a webhook endpoint (last 50 attempts)',
        description: 'Each row records the event, HTTP status, retry count, latency, and final result — used to debug failed deliveries.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Deliveries (newest first)' } },
      },
    },
    '/api/webhooks/{id}/ping': {
      post: {
        tags: ['Webhooks'], operationId: 'pingWebhook',
        summary: 'Send a test ping event to verify the endpoint',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Ping delivery result' } },
      },
    },
    '/api/webhooks/{id}/redeliver/{deliveryId}': {
      post: {
        tags: ['Webhooks'], operationId: 'redeliverWebhook',
        summary: 'Replay a previous delivery with its exact payload',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'deliveryId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { 200: { description: 'Redelivery result' } },
      },
    },

    // ── Partner webhooks ─────────────────────────────────────────────────────
    '/api/partner/mystocks/webhook': {
      post: {
        tags: ['Webhooks'], operationId: 'myStocksWebhook', security: [],
        summary: 'MyStocks Africa partner webhook receiver',
        description: 'Inbound event channel for the MyStocks partner integration (orders, KYC updates, market/incident events). Deliveries are authenticated by the `x-mystocks-signature` header — HMAC-SHA256 over the RAW request body keyed by the configured webhook secret. Verified deliveries are deduplicated on the delivery id (24 h window, matching the provider retry schedule) and recorded in the audit ledger. Must be acknowledged with 2xx within 8 seconds.',
        parameters: [{ name: 'x-mystocks-signature', in: 'header', required: true, schema: { type: 'string' }, description: 'Hex HMAC-SHA256 of the raw body' }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: {
          200: { description: 'Event accepted (or duplicate suppressed)', content: { 'application/json': { schema: { type: 'object', properties: { received: { type: 'boolean' }, action: { type: 'string', nullable: true } } } } } },
          400: { description: 'Invalid JSON', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          403: { description: 'Invalid signature', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        },
      },
    },
    '/api/reconciliation/exceptions': {
      get: {
        tags: ['Reconciliation'], operationId: 'listReconciliationExceptions',
        summary: 'Reconciliation exception queue',
        description: 'Every reconciliation exception belonging to the caller, newest first. Exceptions are mismatches a reconciliation pass could not clear (statement closing-balance variance, escrow release gaps, …). Each record carries the resolvable lifecycle (`open` → `in_review` → `resolved`/`waived`, reopens allowed) with a full statusHistory and a tamper-evident hash chain.',
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['open', 'in_review', 'resolved', 'waived'] }, description: 'Narrow the queue to one lifecycle status' },
          { name: 'outstanding', in: 'query', schema: { type: 'boolean' }, description: 'true = only open + in_review (queue badge view)' },
        ],
        responses: { 200: { description: 'Exceptions (newest first)', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/ReconciliationException' } } } } } },
      },
    },
    '/api/reconciliation/exceptions/{id}/status': {
      post: {
        tags: ['Reconciliation'], operationId: 'transitionReconciliationException',
        summary: 'Move an exception through its resolvable lifecycle',
        description: 'Legal transitions: open→in_review|resolved|waived, in_review→open|resolved|waived, resolved→open (reopen), waived→open (reopen). Illegal jumps return 400 — status tracking is enforced, not just recorded. Every change appends to statusHistory, extends the hash chain, fires the `reconciliation.exception` webhook event and writes an audit entry.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['open', 'in_review', 'resolved', 'waived'] }, note: { type: 'string', description: 'Operator note recorded in statusHistory' } } } } } },
        responses: {
          200: { description: 'Updated exception', content: { 'application/json': { schema: { $ref: '#/components/schemas/ReconciliationException' } } } },
          400: { $ref: '#/components/responses/BadRequest' },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
    },

    // ── Legal documents (public visibility, admin-edited) ─────────────────────
    '/api/legal-docs': {
      get: {
        tags: ['Legal'], operationId: 'listLegalDocs',
        summary: 'List administrable legal documents',
        description: 'Doc ids the /legal/* pages serve, each flagged when an admin-authored override exists.',
        responses: {
          200: { description: ' legal-doc overview', content: { 'application/json': { schema: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, hasCustom: { type: 'boolean' } } } } } } },
        },
      },
    },
    '/api/legal-docs/{id}': {
      get: {
        tags: ['Legal'], operationId: 'getLegalDoc',
        summary: 'Get one legal document (title/updated overrides and the admin-authored markdown body)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', example: 'terms' } }],
        responses: {
          200: { description: 'Legal document state', content: { 'application/json': { schema: { type: 'object', properties: {
            id: { type: 'string' }, title: { type: 'string', nullable: true }, updated: { type: 'string', nullable: true },
            body: { type: 'string' }, hasCustom: { type: 'boolean' },
          } } } } },
          404: { description: 'Unknown legal document id' },
        },
      },
    },

    // ── OAuth 2.0 provider (third-party apps authenticate users via SweepPro) ─
    '/api/oauth/clients': {
      get: {
        tags: ['OAuth'], operationId: 'listOAuthClients',
        summary: 'List my registered OAuth applications',
        responses: { 200: { description: 'OAuth clients' } },
      },
      post: {
        tags: ['OAuth'], operationId: 'registerOAuthClient',
        summary: 'Register an OAuth 2.0 application',
        description: 'Returns the client secret exactly once. Use authorization-code flow with PKCE against /oauth/authorize + /oauth/token.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name', 'redirectUris'], properties: {
          name: { type: 'string', example: 'My treasury dashboard' },
          redirectUris: { type: 'array', items: { type: 'string', format: 'uri' } },
          scopes: { type: 'array', items: { type: 'string' }, example: ['read:accounts', 'read:sweeps'] },
          website: { type: 'string' }, description: { type: 'string' },
        } } } } },
        responses: { 201: { description: 'Client created (clientSecret shown once)' } },
      },
    },
    '/oauth/authorize': {
      get: {
        tags: ['OAuth'], operationId: 'oauthAuthorize', security: [],
        summary: 'OAuth authorization endpoint (consent screen)',
        description: 'Redirect a user\'s browser here with response_type=code, client_id, redirect_uri, scope and state. On approval SweepPro redirects back with ?code=. PKCE: also pass code_challenge=S256(code_verifier).',
        parameters: [
          { name: 'client_id', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'redirect_uri', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'response_type', in: 'query', required: true, schema: { type: 'string', example: 'code' } },
          { name: 'scope', in: 'query', schema: { type: 'string' } },
          { name: 'state', in: 'query', schema: { type: 'string' } },
          { name: 'code_challenge', in: 'query', schema: { type: 'string' } },
          { name: 'code_challenge_method', in: 'query', schema: { type: 'string', enum: ['S256', 'plain'] } },
        ],
        responses: { 200: { description: 'Consent page (HTML)' } },
      },
    },
    '/oauth/token': {
      post: {
        tags: ['OAuth'], operationId: 'oauthToken', security: [],
        summary: 'OAuth token endpoint — authorization_code / refresh_token grants',
        description: 'Exchange an authorization code (+ optional code_verifier) or rotate a refresh token for a new access/refresh pair. Returns an opaque Bearer access token valid for 60 minutes.',
        requestBody: { required: true, content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', required: ['grant_type', 'client_id'], properties: {
          grant_type: { type: 'string', enum: ['authorization_code', 'refresh_token'] },
          client_id: { type: 'string' }, client_secret: { type: 'string' },
          code: { type: 'string' }, redirect_uri: { type: 'string' },
          code_verifier: { type: 'string' }, refresh_token: { type: 'string' },
        } } } } },
        responses: { 200: { description: 'Token response', content: { 'application/json': { schema: { type: 'object', properties: {
          access_token: { type: 'string' }, token_type: { type: 'string', example: 'Bearer' },
          expires_in: { type: 'number' }, refresh_token: { type: 'string' }, scope: { type: 'string' },
        } } } } } },
      },
    },
    '/oauth/userinfo': {
      get: {
        tags: ['OAuth'], operationId: 'oauthUserinfo', security: [],
        summary: 'Current user profile for a valid access token',
        description: 'Call with `Authorization: Bearer <access_token>` to resolve who is authenticated.',
        responses: { 200: { description: 'User profile', content: { 'application/json': { schema: { type: 'object', properties: {
          sub: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' }, organization: { type: 'string' }, scope: { type: 'string' },
        } } } } } },
      },
    },
    '/api/scopes': {
      get: {
        tags: ['Developers'], operationId: 'listApiScopes',
        summary: 'Canonical scope registry for restricted API keys and OAuth clients',
        description: 'The 10 valid scopes every API key / OAuth client may request. Creating a key or client with any scope outside this list returns 400.',
        responses: {
          200: { description: 'Scopes', content: { 'application/json': { schema: { type: 'object', properties: { scopes: { type: 'array', items: { type: 'object', properties: {
            scope: { type: 'string', example: 'read:repo' }, label: { type: 'string' }, writes: { type: 'boolean' },
          } } } } } } } },
        },
      },
    },
    '/api/apikeys': {
      get: {
        tags: ['Developers'], operationId: 'listApiKeys',
        summary: 'List my API keys (masked)',
        description: 'Returns the caller\'s keys with `maskedKey`, `mode` (`live`|`test`), granted `permissions` scopes and expiry. Raw keys are never retrievable after creation.',
        responses: {
          200: { description: 'API keys', content: { 'application/json': { schema: { type: 'array', items: { type: 'object', properties: {
            id: { type: 'string' }, name: { type: 'string' }, maskedKey: { type: 'string' },
            mode: { type: 'string', enum: ['live', 'test'] },
            permissions: { type: 'array', items: { type: 'string' } },
            createdAt: { type: 'string', format: 'date-time' }, lastUsedAt: { type: 'string', format: 'date-time' }, expiresAt: { type: 'string', format: 'date-time' },
          } } } } } },
        },
      },
      post: {
        tags: ['Developers'], operationId: 'createApiKey',
        summary: 'Create an API key',
        description: 'Mints a restricted key. `mode: "test"` issues a test-prefixed key — sandbox rate limit (100 req/min) and fail-closed mutation allowlist: reads are unrestricted, but only non-money config routes are writable; money movement, the approvals workflow, credential provisioning (API keys, OAuth clients) and statement balance-rebase are all refused with 403 `TEST_KEY_MONEY_BLOCKED`; `mode: "live"` (also the default when omitted) issues a live-prefixed key at 1000 req/min. The `rawKey` is returned exactly once. Keys created by a liquidity_manager authenticate with the manager role and cannot move money.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name'], properties: {
          name: { type: 'string', example: 'Treasury reporting' },
          mode: { type: 'string', enum: ['live', 'test'], example: 'test' },
          scopes: { type: 'array', items: { type: 'string' }, example: ['read:accounts', 'read:sweeps'], description: 'Subset of GET /api/scopes; defaults to [read:accounts]' },
          expiresInDays: { type: 'integer', minimum: 1, maximum: 3650 },
        } } } } },
        responses: {
          201: { description: 'Key created (rawKey shown once)', content: { 'application/json': { schema: { type: 'object', properties: {
            id: { type: 'string' }, name: { type: 'string' }, maskedKey: { type: 'string' },
            mode: { type: 'string', enum: ['live', 'test'] },
            permissions: { type: 'array', items: { type: 'string' } },
            rawKey: { type: 'string', example: 'sk_test_3f9a…' },
          } } } } },
          400: { description: 'Unknown scope or key quota reached' },
        },
      },
    },
    '/api/apikeys/{id}': {
      delete: {
        tags: ['Developers'], operationId: 'deleteApiKey',
        summary: 'Revoke an API key',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 204: { description: 'Revoked' }, 404: { description: 'Not found' } },
      },
    },
    '/api/changelog': {
      get: {
        tags: ['Developers'], operationId: 'getChangelog',
        summary: 'API changelog (this document, as JSON)',
        responses: { 200: { description: 'Versioned change entries' } },
      },
    },
    '/api/developer/usage': {
      get: {
        tags: ['Developers'], operationId: 'getDeveloperUsage',
        summary: 'API-key usage analytics for the caller',
        responses: { 200: { description: 'Usage stats' } },
      },
    },
    '/api/approvals/policy': {
      get: {
        tags: ['Settings'], operationId: 'getApprovalPolicy',
        summary: 'Approval policy — delegated approver emails',
        responses: { 200: { description: 'Delegates' } },
      },
    },
    '/api/approvals/policy/delegates': {
      put: {
        tags: ['Settings'], operationId: 'setApprovalDelegates',
        summary: 'Replace the delegated approver email list (max 10)',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['emails'], properties: {
          emails: { type: 'array', items: { type: 'string', format: 'email' } },
        } } } } },
        responses: { 200: { description: 'Updated delegates' }, 400: { description: 'Invalid body' } },
      },
    },
    '/api/approvals/bulk-decision': {
      post: {
        tags: ['Settings'], operationId: 'bulkApprovalDecision',
        summary: 'Bulk approve/reject up to 100 pending approvals',
        description: 'Separation of duties is enforced per item — the requester cannot decide their own request, and only the org owner or delegated approver may act.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['ids', 'decision'], properties: {
          ids: { type: 'array', items: { type: 'string' }, maxItems: 100 },
          decision: { type: 'string', enum: ['approve', 'reject'] },
          note: { type: 'string' },
        } } } } },
        responses: { 200: { description: 'Per-item results with processed/ok counts' }, 400: { description: 'Invalid body' } },
      },
    },
    '/api/users/directory': {
      get: {
        tags: ['Settings'], operationId: 'searchUserDirectory',
        summary: 'Search the platform user directory (for people pickers)',
        description: 'Minimal-PII directory of other platform users (id, name, email, role, organization). Powers the Messages people picker and team selectors; excludes the caller and never exposes financial data.',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' }, description: 'Case-insensitive substring match on name, email, or organization' },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, maximum: 100 } },
        ],
        responses: { 200: { description: 'Directory page', content: { 'application/json': { schema: { type: 'object', properties: {
          data: { type: 'array', items: { type: 'object', properties: {
            id: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' }, role: { type: 'string' }, organization: { type: 'string' }, status: { type: 'string' },
          } } }, hasMore: { type: 'boolean' },
        } } } } } },
      },
    },

    // ── Settings ─────────────────────────────────────────────────────────────
    '/api/settings/account': {
      get: {
        tags: ['Settings'], operationId: 'getAccountSettings',
        summary: 'Get account settings',
        responses: { 200: { description: 'Account settings', content: { 'application/json': { schema: { type: 'object' }}}}},
      },
      patch: {
        tags: ['Settings'], operationId: 'updateAccountSettings',
        summary: 'Update account settings',
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' }, organization: { type: 'string' }, phone: { type: 'string' }, timezone: { type: 'string' }, language: { type: 'string' }, notifications: { type: 'object' } } }}}},
        responses: { 200: { description: 'Updated settings', content: { 'application/json': { schema: { type: 'object' }}}}},
      },
    },

  },
};

/* ── Derived specs ──────────────────────────────────────────────────────────────
 *
 * The literal above is the *internal* full set. Two views are exported:
 *
 *  openApiSpec     — PUBLIC developer spec served at /api/openapi.json. It is
 *                    curated for third-party integrations: user endpoints plus
 *                    the liquidity-manager surface a manager API key can call.
 *                    Anything matching PUBLIC_DENY_PREFIXES / PUBLIC_DENY_PATHS
 *                    — platform admin, KYC onboarding PII, account-security
 *                    internals, inbound partner webhooks — is withheld.
 *
 *  adminOpenApiSpec — INTERNAL reference served at /api/admin/openapi.json and
 *                    /admin-docs behind the admin role. Everything above plus
 *                    every denied operation an operator needs.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRecord = Record<string, any>;

/* Default posture is deny: a path added to the literal later stays internal
 * until it is explicitly cleared by NOT matching these lists. */
const PUBLIC_DENY_PREFIXES = [
  '/api/admin',             // platform administration
  '/api/partner',           // inbound partner webhooks
  '/api/onboarding',        // KYC/KYB application flow (applicant PII)
  '/api/settings/account',  // password / 2FA / session-security internals
  '/api/auth/2fa',          // interactive-session MFA enrollment + backup codes
  '/api/auth/passkey',      // WebAuthn sign-in ceremony (browser authenticators only)
  '/api/auth/passkeys',     // passkey credential management
];
const PUBLIC_DENY_PATHS = new Set([
  '/api/users/directory',          // cross-user PII enumeration
  '/api/wallets/import',           // bulk wallet-ledger import
  '/api/webhooks/didit',           // inbound identity-verification webhook
  '/api/billing/stripe/webhook',   // inbound billing webhook
  '/api/verification/didit/callback', // inbound KYC provider callback
]);
const INTERNAL_TAGS = ['Admin', 'MCP', 'AI', 'Compliance'];

function partitionPaths(paths: AnyRecord): { publicPaths: AnyRecord; internalOnlyPaths: AnyRecord } {
  const publicPaths: AnyRecord = {};
  const internalOnlyPaths: AnyRecord = {};
  for (const [path, ops] of Object.entries(paths)) {
    const denied = PUBLIC_DENY_PATHS.has(path) || PUBLIC_DENY_PREFIXES.some(p => path.startsWith(p));
    (denied ? internalOnlyPaths : publicPaths)[path] = ops;
  }
  return { publicPaths, internalOnlyPaths };
}

const { publicPaths, internalOnlyPaths } = partitionPaths(internalFullSpec.paths as AnyRecord);
const publicTagDefs = (internalFullSpec.tags as AnyRecord[]).filter(t => !INTERNAL_TAGS.includes(t.name));

/* Liquidity-manager surface — PUBLIC. Callable with a liquidity_manager API
 * key (manager keys are money-movement-blocked server-side). Admin-only
 * operations that happen to live under /api/manager/* stay in adminOps. */
const managerOps: AnyRecord = {
  '/api/manager/dashboard': { get: { tags: ['Manager'], operationId: 'getManagerDashboard', summary: 'Liquidity-manager dashboard', responses: { 200: { description: 'Dashboard' } } } },
  '/api/manager/rates': { get: { tags: ['Manager', 'Portfolios'], operationId: 'getManagerRates', summary: 'Portfolio rate configuration and tier tables', responses: { 200: { description: 'Rate configs' } } } },
  '/api/manager/rates/{portfolioId}': { patch: { tags: ['Manager', 'Portfolios'], operationId: 'updateManagerRate', summary: 'Update rate configuration for a portfolio', parameters: [{ name: 'portfolioId', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Updated' }, 404: { description: 'Portfolio not found' } } } },
  '/api/manager/pools': { get: { tags: ['Manager'], operationId: 'getManagerPools', summary: 'Liquidity pool utilization and stress posture', responses: { 200: { description: 'Pools' } } } },
  '/api/manager/pools/{id}/capacity': { patch: { tags: ['Manager'], operationId: 'updatePoolCapacity', summary: 'Adjust a pool\'s capacity ceiling', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Updated' }, 404: { description: 'Pool not found' } } } },
  '/api/manager/pools/rebalance': { post: { tags: ['Manager'], operationId: 'rebalancePools', summary: 'Rebalance liquidity across pools', responses: { 200: { description: 'Rebalance result' } } } },
  '/api/manager/alloc-rules': { get: { tags: ['Manager'], operationId: 'listAllocRules', summary: 'Sweep allocation rules across portfolios', responses: { 200: { description: 'Allocation rules' } } } },
  '/api/manager/alloc-rules/{id}': { patch: { tags: ['Manager'], operationId: 'updateAllocRule', summary: 'Update an allocation rule', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Updated' }, 404: { description: 'Not found' } } } },
  '/api/manager/stress': { get: { tags: ['Manager'], operationId: 'getManagerStress', summary: 'Portfolio stress-test scenarios', responses: { 200: { description: 'Stress results' } } } },
  '/api/manager/maturity': { get: { tags: ['Manager'], operationId: 'getManagerMaturity', summary: 'Upcoming portfolio maturities and cash-flow calendar', responses: { 200: { description: 'Maturity schedule' } } } },
  '/api/manager/clients': { get: { tags: ['Manager'], operationId: 'getManagerClients', summary: 'Client allocations and preferences (KYC/AML status is read-only for managers)', responses: { 200: { description: 'Clients' } } } },
  '/api/manager/clients/{id}': { patch: { tags: ['Manager'], operationId: 'updateManagerClient', summary: 'Update a client record — onboarding approval requires verified KYC + clear AML', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Updated' }, 404: { description: 'Not found' }, 409: { description: 'Onboarding gate: KYC/AML checks incomplete' } } } },
  '/api/manager/clients/{id}/comm': { post: { tags: ['Manager'], operationId: 'logClientComm', summary: 'Append a communication-log entry for a client', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Logged' }, 404: { description: 'Client not found' } } } },
  '/api/manager/risk': { get: { tags: ['Manager'], operationId: 'getManagerRisk', summary: 'Concentration, VaR, and stress limits across portfolios', responses: { 200: { description: 'Risk limits' } } } },
  '/api/manager/risk/{portfolioId}': { patch: { tags: ['Manager'], operationId: 'updateManagerRisk', summary: 'Update risk limits for a portfolio', parameters: [{ name: 'portfolioId', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Updated' }, 404: { description: 'Portfolio not found' } } } },
  '/api/manager/vesting': { get: { tags: ['Manager'], operationId: 'getManagerVesting', summary: 'Vesting and lock-up rules per portfolio', responses: { 200: { description: 'Vesting configs' } } } },
  '/api/manager/vesting/{portfolioId}': { patch: { tags: ['Manager'], operationId: 'updateManagerVesting', summary: 'Update vesting configuration for a portfolio', parameters: [{ name: 'portfolioId', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Updated' }, 404: { description: 'Portfolio not found' } } } },
  '/api/manager/vesting/custom': {
    get: { tags: ['Manager'], operationId: 'listCustomVesting', summary: 'Custom vesting terms defined for clients', responses: { 200: { description: 'Custom terms' } } },
    post: { tags: ['Manager'], operationId: 'createCustomVesting', summary: 'Define custom vesting terms for a client', responses: { 201: { description: 'Created' }, 400: { description: 'Validation error' } } },
  },
  '/api/manager/vesting/custom/{id}': { delete: { tags: ['Manager'], operationId: 'deleteCustomVesting', summary: 'Remove a custom vesting term', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 204: { description: 'Removed' }, 404: { description: 'Not found' } } } },
  '/api/manager/market-rates': { get: { tags: ['Manager', 'Integrations'], operationId: 'getMarketRates', summary: 'Portfolio benchmarks vs real repo-market rates', responses: { 200: { description: 'Benchmark deltas' }, 503: { description: 'Sources unavailable' } } } },
  '/api/manager/repo/risk': { get: { tags: ['Manager', 'Repo'], operationId: 'getManagerRepoRisk', summary: 'Aggregated repo risk across clients', responses: { 200: { description: 'Per-client repo risk + totals' } } } },
};

const adminOps: AnyRecord = {
  '/api/admin/legal-docs/{id}': {
    patch: {
      tags: ['Legal', 'Admin'], operationId: 'updateLegalDoc',
      summary: 'Admin-edit a legal document (CMS for the /legal/* pages)',
      description: 'Patch the title, updated stamp and/or markdown body. An EMPTY body reverts that page to the built-in default legal text. Audited (`legal_doc.updated`).',
      security: [{ BearerAuth: [] }],
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', example: 'terms' } }],
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { title: { type: 'string' }, updated: { type: 'string' }, body: { type: 'string', description: 'markdown, up to 200,000 chars' } } } } } },
      responses: { 200: { description: 'Updated document state' }, 400: { description: 'Nothing to update' }, 404: { description: 'Unknown doc id' } },
    },
  },
  '/api/admin/dashboard': { get: { tags: ['Admin'], operationId: 'getAdminDashboard', summary: 'Platform-wide operational dashboard (health, users, volume, integrations)', security: [{ BearerAuth: [] }], responses: { 200: { description: 'Admin dashboard' } } } },
  '/api/admin/users': {
    get: { tags: ['Admin'], operationId: 'listAdminUsers', summary: 'List all platform users with their plan entitlement', responses: { 200: { description: 'Users, each with planId, planName and planExplicit (false = on the platform default plan)' } } },
    patch: { tags: ['Admin'], operationId: 'updateAdminUser', summary: 'Update a user (role / status / plan / profile); a plan change notifies the owner in-app and by email', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Updated user' } } },
  },
  '/api/admin/plans': { get: { tags: ['Admin'], operationId: 'listAdminPlans', summary: 'Plan catalog available for admin plan assignment', responses: { 200: { description: 'Plans (id, name, feePct)' } } } },
  '/api/admin/audit/accounts': { get: { tags: ['Admin'], operationId: 'listAuditLogByAccount', summary: 'Audit ledger grouped by account, with plan/role/status history', responses: { 200: { description: 'Account groups' } } } },
  '/api/admin/audit': { get: { tags: ['Admin'], operationId: 'listAuditLog', summary: 'Hash-chained audit ledger (all users)', responses: { 200: { description: 'Audit entries' } } } },
  '/api/admin/audit/events': { get: { tags: ['Admin'], operationId: 'listAuditEvents', summary: 'Paginated audit event feed with derived category/status (admin Audit Trail table)', parameters: [{ name: 'category', in: 'query', schema: { type: 'string' } }, { name: 'status', in: 'query', schema: { type: 'string' } }, { name: 'cursor', in: 'query', schema: { type: 'string' } }, { name: 'limit', in: 'query', schema: { type: 'integer' } }], responses: { 200: { description: 'Audit events page' } } } },
  '/api/admin/audit/export': { get: { tags: ['Admin'], operationId: 'exportAuditLog', summary: 'Plain-text export of the full audit ledger', responses: { 200: { description: 'text/plain audit export' } } } },
  '/api/admin/onboarding': { get: { tags: ['Compliance', 'Admin'], operationId: 'listOnboardingCases', summary: 'KYC/KYB queue with application + user details', responses: { 200: { description: 'Onboarding cases' } } } },
    '/api/admin/onboarding/{id}/bank-confirm': {
      post: {
        tags: ['Compliance', 'Admin'], operationId: 'confirmOnboardingBank',
        summary: 'Manually confirm bank account control for an onboarding case',
        description: 'Compliance confirms ownership/control of the applicant\'s bank account when provider verification is unavailable. Marks the linked bank account verified, records a passed bank-deposit check, and auto-approves tier-1 applications still in bank_verification.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { note: { type: 'string', maxLength: 500 } } } } } },
        responses: {
          200: { description: 'Updated onboarding application' },
          403: { description: 'Admin only' },
          404: { description: 'Application not found' },
          409: { description: 'Wrong status or bank already verified' },
        },
      },
    },
    '/api/admin/onboarding/{id}/rescreen': {
      post: {
        tags: ['Compliance', 'Admin'], operationId: 'rescreenOnboarding',
        summary: 'Re-run rules-based AML screening on a stored onboarding application',
        description: 'Re-evaluates sanctions/PEP/adverse-media watchlist matching against the stored application data — used after requesting information or when watchlists are updated.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Updated screening results' },
          403: { description: 'Admin only' },
          404: { description: 'Application not found' },
          409: { description: 'Onboarding already approved or rejected' },
        },
      },
    },
    '/api/admin/report-deliveries': {
      get: {
        tags: ['Reports', 'Admin'], operationId: 'getAdminReportDeliveries',
        summary: 'Per-user report-delivery overview (platform-wide)',
        description: 'Single-admin reference for the report delivery cron: each user\'s schedule state and last 10 delivery attempts (timestamp, recipients, PDF size, status).',
        responses: { 200: { description: 'Per-user delivery overviews', content: { 'application/json': { schema: { type: 'array', items: { type: 'object', properties: {
          userId: { type: 'string' },
          userName: { type: 'string' },
          userEmail: { type: 'string' },
          deliveryEnabled: { type: 'boolean' },
          frequency: { type: 'string', enum: ['daily', 'weekly', 'monthly'], nullable: true },
          history: { type: 'array', items: { type: 'object' } },
        } } }}}}},
      },
    },
    '/api/admin/report-deliveries/{userId}/redeliver': {
      post: {
        tags: ['Reports', 'Admin'], operationId: 'redeliverReport',
        summary: 'Manually re-deliver a FAILED scheduled report from the history ledger',
        description: 'Regenerates the failed report fresh against the failed attempt\'s original frequency window and recipients (the failed PDF was never stored), recovers the template intent from the recorded name when possible, sends immediately with the retry-with-backoff machinery bypassed, and appends one delivery-history record (`(manual redelivery)` template suffix). Audited.',
        parameters: [{ name: 'userId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['at'], properties: { at: { type: 'string', format: 'date-time', description: 'The failed history record\'s timestamp (its identity within the ledger)' } } } } } },
        responses: {
          200: { description: 'Redelivery result', content: { 'application/json': { schema: { type: 'object', properties: {
            ok: { type: 'boolean' }, error: { type: 'string', nullable: true },
            template: { type: 'string' }, pdfLen: { type: 'number' }, recipients: { type: 'array', items: { type: 'string' } },
          } } } } },
          400: { description: 'Missing at / recipients' },
          403: { description: 'Admin only' },
          404: { description: 'Unknown user or no record at that timestamp' },
          409: { description: 'The record is not a FAILED delivery' },
        },
      },
    },
  // NOTE: platform system-settings endpoints (GET/PATCH /api/admin/settings,
  // GET/PATCH /api/admin/global-settings, GET/PATCH /api/admin/config,
  // PATCH …/config/flags/:id, POST …/test/email|sms, PUT/DELETE
  // …/integrations/{provider}/config, POST …/integrations/{provider}/test)
  // are intentionally undocumented — managed through the admin UI, not the API.
  '/api/admin/health': { get: { tags: ['Platform', 'Admin'], operationId: 'getPlatformHealth', summary: 'Service health, error rate, and uptime series', responses: { 200: { description: 'Health data' } } } },
  '/api/admin/smtp-health': {
    get: {
      tags: ['Integrations', 'Admin'], operationId: 'getSmtpHealth',
      summary: 'SMTP transport health (provider, endpoint, credentials, last verify)',
      description: 'Effective outbound-email transport state for the admin Health panel: named provider preset, endpoint (host/port/TLS), whether SMTP credentials are PRESENT (boolean only — values never leave the process), transport readiness and the last verify handshake result.',
      responses: { 200: { description: 'SMTP health snapshot', content: { 'application/json': { schema: { type: 'object', properties: {
        provider: { type: 'string', example: 'maildog' },
        host: { type: 'string', example: 'mail.maildog.io' },
        port: { type: 'number', example: 2525 },
        secure: { type: 'boolean' },
        configured: { type: 'boolean' },
        credsPresent: { type: 'boolean' },
        transportReady: { type: 'boolean' },
        lastVerifyAt: { type: 'string', format: 'date-time', nullable: true },
        lastVerifyOk: { type: 'boolean', nullable: true },
        lastVerifyError: { type: 'string', nullable: true },
      } } } } } }, // closes: properties, schema, app/json, content, 200, responses
    },
  },
  '/api/admin/waitlist': { get: { tags: ['Platform', 'Admin'], operationId: 'listWaitlist', summary: 'Export the launch waitlist (maintenance-mode signups)', responses: { 200: { description: 'Waitlist entries' } } } },
  '/api/admin/compliance': { get: { tags: ['Compliance', 'Admin'], operationId: 'getComplianceData', summary: 'Policies, violations, and screening results', responses: { 200: { description: 'Compliance data' } } } },
  '/api/admin/roles': {
    get: { tags: ['Admin'], operationId: 'listRoles', summary: 'Role definitions and permissions', responses: { 200: { description: 'Roles' } } },
    post: { tags: ['Admin'], operationId: 'createRole', summary: 'Create a custom role', responses: { 201: { description: 'Created role' } } },
  },
  '/api/admin/repo/trades': { get: { tags: ['Repo', 'Admin'], operationId: 'listAllRepoTrades', summary: 'Every repo trade across the platform', responses: { 200: { description: 'Trades' } } } },
  // Provider runtime configuration — read-only views stay documented; the
  // credential write/test probes under …/{provider}/config|test are managed
  // through the admin UI and intentionally undocumented (see ALLOWED_UNDOCUMENTED).
  '/api/admin/integrations/providers': { get: { tags: ['Integrations', 'Admin'], operationId: 'listProviderConfig', summary: 'Provider catalog with configuration + live status', responses: { 200: { description: 'Providers' } } } },
  // Platform webhooks
  '/api/admin/webhooks': {
    get: { tags: ['Webhooks', 'Admin'], operationId: 'listPlatformWebhooks', summary: 'Platform-scoped webhook endpoints', responses: { 200: { description: 'Webhooks' } } },
    post: { tags: ['Webhooks', 'Admin'], operationId: 'createPlatformWebhook', summary: 'Register a platform webhook for internal events', responses: { 201: { description: 'Created' } } },
  },
  '/api/admin/webhooks/{id}': {
    patch: { tags: ['Webhooks', 'Admin'], operationId: 'updatePlatformWebhook', summary: 'Pause / resume or re-scope a platform webhook', responses: { 200: { description: 'Updated' } } },
    delete: { tags: ['Webhooks', 'Admin'], operationId: 'deletePlatformWebhook', summary: 'Remove a platform webhook', responses: { 204: { description: 'Deleted' } } },
  },
  '/api/admin/webhooks/{id}/deliveries': { get: { tags: ['Webhooks', 'Admin'], operationId: 'listPlatformWebhookDeliveries', summary: 'Platform webhook delivery history', responses: { 200: { description: 'Deliveries' } } } },
  '/api/admin/webhooks/{id}/ping': { post: { tags: ['Webhooks', 'Admin'], operationId: 'pingPlatformWebhook', summary: 'Ping a platform webhook endpoint', responses: { 200: { description: 'Ping result' } } } },
  '/api/admin/provider-key-state': { get: { tags: ['Integrations', 'Admin'], operationId: 'getProviderKeyState', summary: 'Credential-encryption key-ring state across every provider/field (unreadable + pending-migration counts)', responses: { 200: { description: 'Key-ring state report' }, 403: { description: 'Not an admin' } } } },
  // Manager-domain writes that are admin-only (managers read status, admins attest outcomes)
  '/api/manager/clients/{id}/kyc/initiate': { post: { tags: ['Compliance', 'Admin'], operationId: 'initiateClientKyc', summary: 'Start a KYC check for a client (admin)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { provider: { type: 'string' } } } } } }, responses: { 200: { description: 'Client with kycStatus=in_progress' }, 404: { description: 'Client not found' } } } },
  '/api/manager/clients/{id}/kyc/complete': { post: { tags: ['Compliance', 'Admin'], operationId: 'completeClientKyc', summary: 'Record a KYC outcome (verified/failed) with provider reference (admin)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['result', 'provider'], properties: { result: { type: 'string', enum: ['verified', 'failed'] }, provider: { type: 'string' }, reference: { type: 'string' }, notes: { type: 'string' } } } } } }, responses: { 200: { description: 'Client with updated KYC status' }, 400: { description: 'Invalid payload' }, 404: { description: 'Client not found' } } } },
  '/api/manager/clients/{id}/aml/screen': { post: { tags: ['Compliance', 'Admin'], operationId: 'screenClientAml', summary: 'Record an AML screening outcome (clear/flagged) (admin)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['result'], properties: { result: { type: 'string', enum: ['clear', 'flagged'] }, notes: { type: 'string' } } } } } }, responses: { 200: { description: 'Client with updated AML status' }, 400: { description: 'Invalid payload' }, 404: { description: 'Client not found' } } } },
  // ── MCP surface + AI administrator ──
  '/mcp': {
    post: { tags: ['MCP'], operationId: 'mcpRequest', summary: 'MCP Streamable HTTP endpoint (stateless JSON-RPC: tools/list, tools/call)', description: 'Authenticate with an admin JWT or a scoped `mcp_` token. Money-risk tools require the `money:write` scope; AI-admin calls always produce approval requests instead of executing.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: { 200: { description: 'JSON-RPC response' }, 401: { description: 'Missing/invalid credential' } } },
    get: { tags: ['MCP'], operationId: 'mcpStream', summary: 'MCP GET (405 in stateless mode)', responses: { 405: { description: 'Stateless endpoint — POST only' } } },
    delete: { tags: ['MCP'], operationId: 'mcpDelete', summary: 'MCP session delete (405 in stateless mode)', responses: { 405: { description: 'Stateless endpoint' } } },
  },
  '/api/admin/mcp-token': { post: { tags: ['MCP', 'Admin'], operationId: 'mintMcpToken', summary: 'Mint an mcp_ system token (raw token returned once)', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { label: { type: 'string' }, scopes: { type: 'array', items: { type: 'string', enum: ['read', 'write', 'money:write', 'admin'] } } } } } } }, responses: { 201: { description: 'Token minted' } } } },
  '/api/admin/mcp-tokens': { get: { tags: ['MCP', 'Admin'], operationId: 'listMcpTokens', summary: 'List MCP tokens (hashes never exposed)', responses: { 200: { description: 'Tokens' } } } },
  '/api/admin/mcp-tokens/{id}': { delete: { tags: ['MCP', 'Admin'], operationId: 'revokeMcpToken', summary: 'Revoke an MCP token', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 204: { description: 'Revoked' }, 404: { description: 'Not found' } } } },
  '/api/admin/ai-approvals': { get: { tags: ['AI', 'Admin'], operationId: 'listAiApprovals', summary: 'AI-admin approval queue (money-movement requests)', parameters: [{ name: 'status', in: 'query', schema: { type: 'string' } }], responses: { 200: { description: 'Approvals' } } } },
  '/api/admin/ai-approvals/{id}/approve': { post: { tags: ['AI', 'Admin'], operationId: 'approveAiRequest', summary: 'Approve and execute an AI-admin request exactly once', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Executed' }, 409: { description: 'Already decided' } } } },
  '/api/admin/ai-approvals/{id}/deny': { post: { tags: ['AI', 'Admin'], operationId: 'denyAiRequest', summary: 'Deny an AI-admin request', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Denied' }, 409: { description: 'Already decided' } } } },
  '/api/admin/ai-actions': { get: { tags: ['AI', 'Admin'], operationId: 'listAiActions', summary: 'AI-administrator action log', parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' } }], responses: { 200: { description: 'Actions' } } } },
  '/api/admin/ai-admin/status': { get: { tags: ['AI', 'Admin'], operationId: 'getAiAdminStatus', summary: 'AI administrator service status (enabled, brain, interval)', responses: { 200: { description: 'Status' } } } },
};

/** Public developer spec — user + liquidity-manager integration surface. */
export const openApiSpec: AnyRecord = {
  ...internalFullSpec,
  paths: { ...publicPaths, ...managerOps },
  tags: publicTagDefs,
};

/** Internal spec — served only behind the admin role. */
export const adminOpenApiSpec: AnyRecord = {
  ...internalFullSpec,
  info: {
    ...internalFullSpec.info,
    title: 'SweepPro Internal API Reference',
    description: `## SweepPro — Internal API Reference\n\nEvery public developer endpoint plus the admin-only operations withheld\nfrom the public reference at \`/docs\`.\nAccess restricted to role: admin.`,
  },
  paths: { ...publicPaths, ...managerOps, ...internalOnlyPaths, ...adminOps },
  tags: internalFullSpec.tags,
};
