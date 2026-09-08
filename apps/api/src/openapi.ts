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
\`POST /api/auth/login\`. Pass it as:
\`\`\`
Authorization: Bearer <token>
\`\`\`

### Sandbox
Use the base URL \`http://localhost:4000\` in development. Set
\`X-SweepPro-Sandbox: true\` to route requests through the isolated sandbox
data set without touching production balances.

### Webhooks
Register endpoint URLs via \`POST /api/webhooks\`. All events are signed with
\`HMAC-SHA256\` in the \`X-SweepPro-Signature\` header.
    `,
    contact: { name: 'SweepPro Developer Support', email: 'api@sweep.pro' },
    license: { name: 'Proprietary', url: 'https://sweep.pro/terms' },
  },
  servers: [
    { url: 'http://localhost:4000', description: 'Local / Sandbox' },
  ],
  tags: [
    { name: 'Auth',          description: 'Authentication, 2FA, and password management' },
    { name: 'Accounts',      description: 'Linked bank accounts' },
    { name: 'Rules',         description: 'Sweep rules and schedules' },
    { name: 'Transactions',  description: 'Sweep transaction history' },
    { name: 'Portfolios',    description: 'Investment portfolios' },
    { name: 'Analytics',     description: 'Predictive forecasting, scenario modeling, and anomaly detection' },
    { name: 'Dashboard',     description: 'User and manager dashboard summaries' },
    { name: 'Wallets',       description: 'Multi-currency wallet management' },
    { name: 'Webhooks',      description: 'Event notification webhooks' },
    { name: 'Integrations',  description: 'Bank, accounting, and market-data integrations' },
    { name: 'Reports',       description: 'Executive report generation and delivery' },
    { name: 'Repo',          description: 'Institutional repo execution (BNY / Clearstream / TMX-CCMS / DTCC-FICC) — orders, positions, ledger, risk' },
    { name: 'Settings',      description: 'Account and platform settings' },
    { name: 'OAuth',         description: 'SweepPro OAuth 2.0 provider — register apps and mint tokens' },
    { name: 'Admin',         description: 'Admin-only endpoints (role: admin) — documented in the internal reference only' },
    { name: 'Manager',       description: 'Liquidity manager endpoints (role: liquidity_manager) — documented in the internal reference only' },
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
    schemas: {
      Error: {
        type: 'object',
        required: ['error'],
        properties: { error: { type: 'string', example: 'Invalid credentials' } },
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
          threshold:       { type: 'number', example: 500000, description: 'Minimum balance (USD) before sweep triggers' },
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
          status:         { type: 'string', enum: ['pending', 'swept_out', 'returned', 'failed'] },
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
          events:    { type: 'array', items: { type: 'string' }, example: ['sweep.completed', 'interest.credited'] },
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
              code:        { type: 'string', example: '482910', pattern: '^[0-9]{6}$' },
            },
          }}},
        },
        responses: {
          200: { description: 'Authenticated', content: { 'application/json': { schema: { $ref: '#/components/schemas/AuthResponse' }}}},
          401: { description: 'Invalid code or expired challenge', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }}}},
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
        summary: 'Update account name or metadata',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' }, balance: { type: 'number' } } }}},
        },
        responses: {
          200: { description: 'Updated account', content: { 'application/json': { schema: { $ref: '#/components/schemas/BankAccount' }}}},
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
            type: 'object', required: ['name', 'threshold', 'portfolioId', 'accountId'],
            properties: {
              name:             { type: 'string', example: 'Nightly sweep' },
              threshold:        { type: 'number', example: 500000 },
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

    // ── Transactions ─────────────────────────────────────────────────────────
    '/api/transactions': {
      get: {
        tags: ['Transactions'], operationId: 'listTransactions',
        summary: 'List sweep transactions',
        parameters: [
          { name: 'limit',  in: 'query', schema: { type: 'integer', default: 50, maximum: 500 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', default: 0 } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['pending', 'swept_out', 'returned', 'failed'] } },
        ],
        responses: {
          200: { description: 'Transactions', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/SweepTransaction' } }}}},
        },
      },
    },
    '/api/sweeps': {
      post: {
        tags: ['Transactions'], operationId: 'initiateSweep',
        summary: 'Manually initiate an overnight sweep',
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
        },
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
    },

    // ── Analytics ────────────────────────────────────────────────────────────
    '/api/ai/forecast': {
      get: {
        tags: ['Analytics'], operationId: 'getForecast',
        summary: 'Predictive balance forecast (Damped Holt EWMA)',
        description: 'Returns a daily balance forecast with 95% confidence intervals, weekday seasonality profile, and model diagnostics. Powered by the Gardner & McKenzie (1985) damped Holt linear-trend model with α=0.35, β=0.12, φ=0.97.',
        parameters: [{ name: 'days', in: 'query', schema: { type: 'integer', minimum: 7, maximum: 90, default: 30 } }],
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
              },
            }}},
          },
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

    // ── Webhooks ─────────────────────────────────────────────────────────────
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
        description: 'The `secret` field in the response is shown only once. Store it securely — it is used to verify `X-SweepPro-Signature` on every delivery.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['url', 'events'],
            properties: {
              url:    { type: 'string', format: 'uri', example: 'https://your-app.com/webhooks/sweep' },
              events: { type: 'array', items: { type: 'string' }, example: ['sweep.completed', 'interest.credited', 'kyc.approved'] },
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

    // ── Wallet statement import / tax export ─────────────────────────────────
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
    '/api/reports/tax-export.csv': {
      get: {
        tags: ['Reports'], operationId: 'exportTaxCsv',
        summary: 'Download interest income as a CSV tax export for a year',
        parameters: [{ name: 'year', in: 'query', schema: { type: 'integer', example: 2026 } }],
        responses: { 200: { description: 'CSV file (attachment)' } },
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

    // ── Reports ──────────────────────────────────────────────────────────────
    '/api/reports/templates': {
      get: {
        tags: ['Reports'], operationId: 'listReportTemplates',
        summary: 'List available report templates',
        responses: { 200: { description: 'Templates', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } }}}},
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

    // ── Health ───────────────────────────────────────────────────────────────
    '/health': {
      get: {
        tags: [], operationId: 'healthCheck', security: [],
        summary: 'API health check',
        responses: {
          200: { description: 'Healthy', content: { 'application/json': { schema: { type: 'object', properties: { status: { type: 'string', example: 'ok' }, uptime: { type: 'number' }, timestamp: { type: 'string', format: 'date-time' } } }}}},
        },
      },
    },
  },
};

/* ── Derived specs ──────────────────────────────────────────────────────────────
 *
 * The literal above is the *internal* full set. Two views are exported:
 *
 *  openApiSpec     — PUBLIC developer spec served at /api/openapi.json. It is
 *                    strictly curated: no admin or manager paths, no role tags,
 *                    and only endpoints a third-party integration may use.
 *
 *  adminOpenApiSpec — INTERNAL reference served at /api/admin/openapi.json and
 *                    /admin-docs behind the admin role. Public paths plus every
 *                    admin/manager operation an operator needs.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRecord = Record<string, any>;

const PUBLIC_PATH_PREFIXES = ['/api/admin', '/api/manager'];
const INTERNAL_TAGS = ['Admin', 'Manager'];

const adminOps: AnyRecord = {
  '/api/admin/dashboard': { get: { tags: ['Admin'], operationId: 'getAdminDashboard', summary: 'Platform-wide operational dashboard (health, users, volume, integrations)', security: [{ BearerAuth: [] }], responses: { 200: { description: 'Admin dashboard' } } } },
  '/api/admin/users': {
    get: { tags: ['Admin'], operationId: 'listAdminUsers', summary: 'List all platform users', responses: { 200: { description: 'Users' } } },
    patch: { tags: ['Admin'], operationId: 'updateAdminUser', summary: 'Update a user (role / status / limits)', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Updated user' } } },
  },
  '/api/admin/audit': { get: { tags: ['Admin'], operationId: 'listAuditLog', summary: 'Hash-chained audit ledger (all users)', responses: { 200: { description: 'Audit entries' } } } },
  '/api/admin/onboarding': { get: { tags: ['Admin'], operationId: 'listOnboardingCases', summary: 'KYC/KYB queue with application + user details', responses: { 200: { description: 'Onboarding cases' } } } },
  '/api/admin/global-settings': {
    get: { tags: ['Admin'], operationId: 'getGlobalSettings', summary: 'Read platform-wide settings', responses: { 200: { description: 'Global settings' } } },
    patch: { tags: ['Admin'], operationId: 'updateGlobalSettings', summary: 'Update platform-wide settings (branding, security, limits)', responses: { 200: { description: 'Updated settings' } } },
  },
  '/api/admin/config': {
    get: { tags: ['Admin'], operationId: 'getSystemConfig', summary: 'System configuration + feature flags', responses: { 200: { description: 'System config' } } },
    patch: { tags: ['Admin'], operationId: 'updateSystemConfig', summary: 'Update system-wide limits and processing rules', responses: { 200: { description: 'Updated config' } } },
  },
  '/api/admin/health': { get: { tags: ['Admin'], operationId: 'getPlatformHealth', summary: 'Service health, error rate, and uptime series', responses: { 200: { description: 'Health data' } } } },
  '/api/admin/compliance': { get: { tags: ['Admin'], operationId: 'getComplianceData', summary: 'Policies, violations, and screening results', responses: { 200: { description: 'Compliance data' } } } },
  '/api/admin/roles': {
    get: { tags: ['Admin'], operationId: 'listRoles', summary: 'Role definitions and permissions', responses: { 200: { description: 'Roles' } } },
    post: { tags: ['Admin'], operationId: 'createRole', summary: 'Create a custom role', responses: { 201: { description: 'Created role' } } },
  },
  '/api/admin/repo/trades': { get: { tags: ['Admin', 'Repo'], operationId: 'listAllRepoTrades', summary: 'Every repo trade across the platform', responses: { 200: { description: 'Trades' } } } },
  // Provider runtime configuration
  '/api/admin/integrations/providers': { get: { tags: ['Admin', 'Integrations'], operationId: 'listProviderConfig', summary: 'Provider catalog with configuration + live status', responses: { 200: { description: 'Providers' } } } },
  '/api/admin/integrations/{provider}/config': {
    put: { tags: ['Admin', 'Integrations'], operationId: 'saveProviderConfig', summary: 'Save encrypted provider credentials', parameters: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { values: { type: 'object' } } } } } }, responses: { 200: { description: 'Saved' } } },
    delete: { tags: ['Admin', 'Integrations'], operationId: 'clearProviderConfig', summary: 'Clear stored provider credentials', parameters: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Cleared' } } },
  },
  '/api/admin/integrations/{provider}/test': { post: { tags: ['Admin', 'Integrations'], operationId: 'testProviderConnection', summary: 'Run a live connectivity test against the provider', parameters: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Test result' } } } },
  // Platform webhooks
  '/api/admin/webhooks': {
    get: { tags: ['Admin', 'Webhooks'], operationId: 'listPlatformWebhooks', summary: 'Platform-scoped webhook endpoints', responses: { 200: { description: 'Webhooks' } } },
    post: { tags: ['Admin', 'Webhooks'], operationId: 'createPlatformWebhook', summary: 'Register a platform webhook for internal events', responses: { 201: { description: 'Created' } } },
  },
  '/api/admin/webhooks/{id}': {
    patch: { tags: ['Admin', 'Webhooks'], operationId: 'updatePlatformWebhook', summary: 'Pause / resume or re-scope a platform webhook', responses: { 200: { description: 'Updated' } } },
    delete: { tags: ['Admin', 'Webhooks'], operationId: 'deletePlatformWebhook', summary: 'Remove a platform webhook', responses: { 204: { description: 'Deleted' } } },
  },
  '/api/admin/webhooks/{id}/deliveries': { get: { tags: ['Admin', 'Webhooks'], operationId: 'listPlatformWebhookDeliveries', summary: 'Platform webhook delivery history', responses: { 200: { description: 'Deliveries' } } } },
  '/api/admin/webhooks/{id}/ping': { post: { tags: ['Admin', 'Webhooks'], operationId: 'pingPlatformWebhook', summary: 'Ping a platform webhook endpoint', responses: { 200: { description: 'Ping result' } } } },
  // Manager domain
  '/api/manager/dashboard': { get: { tags: ['Manager'], operationId: 'getManagerDashboard', summary: 'Liquidity-manager dashboard', responses: { 200: { description: 'Dashboard' } } } },
  '/api/manager/rates': { get: { tags: ['Manager', 'Portfolios'], operationId: 'getManagerRates', summary: 'Portfolio rate configuration and tier tables', responses: { 200: { description: 'Rate configs' } } } },
  '/api/manager/pools': { get: { tags: ['Manager'], operationId: 'getManagerPools', summary: 'Liquidity pool utilization and stress posture', responses: { 200: { description: 'Pools' } } } },
  '/api/manager/clients': { get: { tags: ['Manager'], operationId: 'getManagerClients', summary: 'Client allocations and preferences', responses: { 200: { description: 'Clients' } } } },
  '/api/manager/risk': { get: { tags: ['Manager'], operationId: 'getManagerRisk', summary: 'Concentration, VaR, and stress limits across portfolios', responses: { 200: { description: 'Risk limits' } } } },
  '/api/manager/vesting': { get: { tags: ['Manager'], operationId: 'getManagerVesting', summary: 'Vesting and lock-up rules per portfolio', responses: { 200: { description: 'Vesting configs' } } } },
  '/api/manager/market-rates': { get: { tags: ['Manager', 'Integrations'], operationId: 'getMarketRates', summary: 'Portfolio benchmarks vs real repo-market rates', responses: { 200: { description: 'Benchmark deltas' }, 503: { description: 'Sources unavailable' } } } },
  '/api/manager/repo/risk': { get: { tags: ['Manager', 'Repo'], operationId: 'getManagerRepoRisk', summary: 'Aggregated repo risk across clients', responses: { 200: { description: 'Per-client repo risk + totals' } } } },
};

function stripInternal(spec: AnyRecord): AnyRecord {
  const paths: AnyRecord = {};
  for (const [path, ops] of Object.entries(spec.paths as AnyRecord)) {
    if (PUBLIC_PATH_PREFIXES.some(p => path.startsWith(p))) continue;
    paths[path] = ops;
  }
  const tags = (spec.tags as AnyRecord[]).filter(t => !INTERNAL_TAGS.includes(t.name));
  return { ...spec, paths, tags };
}

/** Public developer spec — no admin or manager surface. */
export const openApiSpec = stripInternal(internalFullSpec);

/** Internal spec — served only behind the admin role. */
export const adminOpenApiSpec: AnyRecord = {
  ...stripInternal(internalFullSpec),
  info: {
    ...internalFullSpec.info,
    title: 'SweepPro Internal API Reference',
    description: `## SweepPro — Internal API Reference\n\nEvery public developer endpoint plus the admin and liquidity-manager operations.\nAccess restricted to role: admin — third-party integrations must use the public\nreference at \`/docs\`.`,
  },
  paths: { ...openApiSpec.paths, ...adminOps },
};
