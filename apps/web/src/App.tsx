import { Suspense, lazy, ReactNode } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth';
import { MAINTENANCE_MODE } from './config';
import Maintenance from './pages/Maintenance';

// ── Eager imports (critical path: landing + auth) ──────────────────────────
import Login from './pages/Login';
import Register from './pages/Register';
import Forgot from './pages/Forgot';
import Reset from './pages/Reset';
import Landing from './pages/Landing';
import Layout from './components/Layout';

// ── Lazy imports (code-split per portal) ───────────────────────────────────
const Features = lazy(() => import('./pages/Features'));
const Blog = lazy(() => import('./pages/Blog'));
const Help = lazy(() => import('./pages/Help'));
const Legal = lazy(() => import('./pages/Legal'));
const Developers = lazy(() => import('./pages/Developers'));

// User portal
const Dashboard = lazy(() => import('./pages/user/Dashboard'));
const SweepRules = lazy(() => import('./pages/user/SweepRules'));
const Wallets = lazy(() => import('./pages/user/Wallets'));
const UserPortfolios = lazy(() => import('./pages/user/Portfolios'));
const RepoTrading = lazy(() => import('./pages/user/RepoTrading'));
const BankLinks = lazy(() => import('./pages/user/BankLinks'));
const Investments = lazy(() => import('./pages/user/Investments'));
const Insights = lazy(() => import('./pages/user/Insights'));
const Monitor = lazy(() => import('./pages/user/Monitor'));
const Settlements = lazy(() => import('./pages/user/Settlements'));
const FundFlowPage = lazy(() => import('./pages/user/FundFlow'));
const PortfolioAnalysis = lazy(() => import('./pages/user/PortfolioAnalysis'));
const Integrations = lazy(() => import('./pages/user/Integrations'));
const AuditTrail = lazy(() => import('./pages/user/AuditTrail'));
const Reconciliation = lazy(() => import('./pages/user/Reconciliation'));
const Billing = lazy(() => import('./pages/user/Billing'));
const Reports = lazy(() => import('./pages/user/Reports'));
const AccountSettingsPage = lazy(() => import('./pages/user/AccountSettings'));
const Messages = lazy(() => import('./pages/user/Messages'));
const Team = lazy(() => import('./pages/user/Team'));
const DevPortal = lazy(() => import('./pages/user/DevPortal'));
const Onboarding = lazy(() => import('./pages/user/Onboarding'));
const Approvals = lazy(() => import('./pages/user/Approvals'));
const Beneficiaries = lazy(() => import('./pages/user/Beneficiaries'));
const AlertRules = lazy(() => import('./pages/user/AlertRules'));
const CashPosition = lazy(() => import('./pages/user/CashPosition'));
const SweepActivity = lazy(() => import('./pages/user/SweepActivity'));
const Verification = lazy(() => import('./pages/user/Verification'));
const VerificationCallback = lazy(() => import('./pages/user/VerificationCallback'));
const MagicLogin = lazy(() => import('./pages/MagicLogin'));
const OAuthCallbackPage = lazy(() => import('./pages/OAuthCallback'));
const VerifyEmail = lazy(() => import('./pages/VerifyEmail'));

// Manager portal
const ManagerPortfolios = lazy(() => import('./pages/manager/Portfolios'));
const Allocations = lazy(() => import('./pages/manager/Allocations'));
const ManagerDashboard = lazy(() => import('./pages/manager/Dashboard'));
const Rates = lazy(() => import('./pages/manager/Rates'));
const Pools = lazy(() => import('./pages/manager/Pools'));
const Vesting = lazy(() => import('./pages/manager/Vesting'));
const Risk = lazy(() => import('./pages/manager/Risk'));
const Clients = lazy(() => import('./pages/manager/Clients'));
const ManagerDeveloper = lazy(() => import('./pages/manager/Developer'));

// Admin portal
const AdminUsers = lazy(() => import('./pages/admin/Users'));
const Audit = lazy(() => import('./pages/admin/Audit'));
const AdminIntegrations = lazy(() => import('./pages/admin/Integrations'));
const AiAdmin = lazy(() => import('./pages/admin/AiAdmin'));
const AdminDashboard = lazy(() => import('./pages/admin/Dashboard'));
const KycQueue = lazy(() => import('./pages/admin/KycQueue'));
const Config = lazy(() => import('./pages/admin/Config'));
const GlobalSettingsPage = lazy(() => import('./pages/admin/GlobalSettings'));
const Roles = lazy(() => import('./pages/admin/Roles'));
const Compliance = lazy(() => import('./pages/admin/Compliance'));
const Health = lazy(() => import('./pages/admin/Health'));

/** Minimal loading skeleton shown while a chunk downloads. */
function PageSpinner() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="flex flex-col items-center gap-3">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-accent border-t-transparent" />
        <span className="text-xs text-muted">Loading…</span>
      </div>
    </div>
  );
}

function RequireRole({ roles, children }: { roles: string[]; children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-accent border-t-transparent" />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  if (!roles.includes(user.role)) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function RequireVerified({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (user?.role === 'user' && user.status === 'onboarding') {
    return <Navigate to="/app/onboarding" replace />;
  }
  return <>{children}</>;
}

export default function App() {
  // Full-site maintenance: every route renders the waitlist screen. The API
  // mirrors this with PUBLIC_MAINTENANCE so auth/data endpoints stay closed.
  if (MAINTENANCE_MODE) return <Maintenance />;
  return (
    <AuthProvider>
      <Suspense fallback={<PageSpinner />}>
        <Routes>
          {/* ── Public ─────────────────────────────────────────────────────── */}
          <Route path="/" element={<Landing />} />
          <Route path="/features" element={<Features />} />
          <Route path="/blog" element={<Blog />} />
          <Route path="/help" element={<Help />} />
          <Route path="/developers" element={<Developers />} />
          <Route path="/legal/:doc" element={<Legal />} />
          <Route path="/legal" element={<Navigate to="/legal/terms" replace />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/forgot" element={<Forgot />} />
          <Route path="/reset/:token" element={<Reset />} />
          <Route path="/magic-login" element={<MagicLogin />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          {/* OAuth redirect landing for provider consent flows (public page:
               it relays ?code=&state= to the API, which enforces auth + CSRF state). */}
          <Route path="/oauth/:provider/callback" element={<OAuthCallbackPage />} />

          {/* ── User portal ───────────────────────────────────────────────── */}
          <Route path="/app" element={<RequireRole roles={['user']}><Layout /></RequireRole>}>
            <Route path="onboarding" element={<Onboarding />} />
            <Route index element={<RequireVerified><Dashboard /></RequireVerified>} />
            <Route path="rules" element={<RequireVerified><SweepRules /></RequireVerified>} />
            <Route path="sweeps" element={<RequireVerified><SweepActivity /></RequireVerified>} />
            <Route path="wallets" element={<RequireVerified><Wallets /></RequireVerified>} />
            <Route path="portfolios" element={<RequireVerified><UserPortfolios /></RequireVerified>} />
            <Route path="repo" element={<RequireVerified><RepoTrading /></RequireVerified>} />
            <Route path="investments" element={<RequireVerified><Investments /></RequireVerified>} />
            <Route path="analysis" element={<RequireVerified><PortfolioAnalysis /></RequireVerified>} />
            <Route path="monitor" element={<RequireVerified><Monitor /></RequireVerified>} />
            <Route path="fund-flow" element={<RequireVerified><FundFlowPage /></RequireVerified>} />
            <Route path="settlements" element={<RequireVerified><Settlements /></RequireVerified>} />
            <Route path="banks" element={<RequireVerified><BankLinks /></RequireVerified>} />
            <Route path="insights" element={<RequireVerified><Insights /></RequireVerified>} />
            <Route path="integrations" element={<RequireVerified><Integrations /></RequireVerified>} />
            <Route path="audit" element={<RequireVerified><AuditTrail /></RequireVerified>} />
            <Route path="reconciliation" element={<RequireVerified><Reconciliation /></RequireVerified>} />
            <Route path="billing" element={<RequireVerified><Billing /></RequireVerified>} />
            <Route path="reports" element={<RequireVerified><Reports /></RequireVerified>} />
            <Route path="settings" element={<AccountSettingsPage />} />
            <Route path="messages" element={<RequireVerified><Messages /></RequireVerified>} />
            <Route path="team" element={<RequireVerified><Team /></RequireVerified>} />
            <Route path="developer" element={<RequireVerified><DevPortal /></RequireVerified>} />
            <Route path="approvals" element={<RequireVerified><Approvals /></RequireVerified>} />
            <Route path="beneficiaries" element={<RequireVerified><Beneficiaries /></RequireVerified>} />
            <Route path="alerts" element={<RequireVerified><AlertRules /></RequireVerified>} />
            <Route path="cash-position" element={<RequireVerified><CashPosition /></RequireVerified>} />
            <Route path="verification" element={<Verification />} />
            <Route path="verification/callback" element={<VerificationCallback />} />
          </Route>

          {/* ── Manager portal ────────────────────────────────────────────── */}
          <Route path="/manager" element={<RequireRole roles={['liquidity_manager']}><Layout /></RequireRole>}>
            <Route index element={<ManagerDashboard />} />
            <Route path="portfolios" element={<ManagerPortfolios />} />
            <Route path="allocations" element={<Allocations />} />
            <Route path="rates" element={<Rates />} />
            <Route path="pools" element={<Pools />} />
            <Route path="vesting" element={<Vesting />} />
            <Route path="risk" element={<Risk />} />
            <Route path="clients" element={<Clients />} />
            <Route path="developer" element={<ManagerDeveloper />} />
          </Route>

          {/* ── Admin portal ──────────────────────────────────────────────── */}
          <Route path="/admin" element={<RequireRole roles={['admin']}><Layout /></RequireRole>}>
            <Route index element={<AdminDashboard />} />
            <Route path="onboarding" element={<KycQueue />} />
            <Route path="config" element={<Config />} />
            <Route path="settings" element={<GlobalSettingsPage />} />
            <Route path="users" element={<AdminUsers />} />
            <Route path="roles" element={<Roles />} />
            <Route path="compliance" element={<Compliance />} />
            <Route path="health" element={<Health />} />
            <Route path="audit" element={<Audit />} />
            <Route path="integrations" element={<AdminIntegrations />} />
            <Route path="ai" element={<AiAdmin />} />
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </AuthProvider>
  );
}
