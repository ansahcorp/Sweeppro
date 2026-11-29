// Grouped sidebar navigation. Each portal is a list of sections; a section
// renders as one sidebar item and hosts its pages as URL-addressable tabs on
// the landing page (the first tab in the section). Every route stays unique
// and directly linkable — the tabs are plain NavLinks to real routes.

export interface TabDef { to: string; label: string; icon: string }
export interface NavSection {
  title: string;
  icon: string;
  tabs: TabDef[];
}
export interface PortalNav { title: string; sections: NavSection[] }

export const PORTAL_NAV: Record<string, PortalNav> = {
  '/app': {
    title: 'User Portal',
    sections: [
      {
        title: 'Overview',
        icon: 'dashboard',
        tabs: [
          { to: '/app', label: 'Dashboard', icon: 'dashboard' },
          { to: '/app/monitor', label: 'Real-Time Monitor', icon: 'monitor' },
        ],
      },
      {
        title: 'Sweeps',
        icon: 'sweeps',
        tabs: [
          { to: '/app/rules', label: 'Sweep Rules', icon: 'rules' },
          { to: '/app/sweeps', label: 'Sweep Status', icon: 'monitor' },
          { to: '/app/alerts', label: 'Alert Rules', icon: 'monitor' },
        ],
      },
      {
        title: 'Cash & Wallets',
        icon: 'wallets',
        tabs: [
          { to: '/app/wallets', label: 'Wallets', icon: 'wallets' },
          { to: '/app/beneficiaries', label: 'Beneficiaries', icon: 'users' },
          { to: '/app/banks', label: 'Bank Balances', icon: 'banks' },
          { to: '/app/cash-position', label: 'Cash Position', icon: 'analysis' },
          { to: '/app/approvals', label: 'Approvals', icon: 'audit' },
        ],
      },
      {
        title: 'Investments',
        icon: 'portfolios',
        tabs: [
          { to: '/app/investments', label: 'Investments', icon: 'portfolios' },
          { to: '/app/portfolios', label: 'Portfolios', icon: 'portfolios' },
          { to: '/app/repo', label: 'Repo Trading', icon: 'pools' },
        ],
      },
      {
        title: 'Reports & Compliance',
        icon: 'reports',
        tabs: [
          { to: '/app/reports', label: 'Executive Reports', icon: 'reports' },
          { to: '/app/settlements', label: 'Settlements', icon: 'reports' },
          { to: '/app/audit', label: 'Audit Trail', icon: 'audit' },
          { to: '/app/reconciliation', label: 'Reconciliation', icon: 'audit' },
        ],
      },
      {
        title: 'Workspace',
        icon: 'integrations',
        tabs: [
          { to: '/app/integrations', label: 'Integrations', icon: 'integrations' },
          { to: '/app/messages', label: 'Messages', icon: 'messages' },
          { to: '/app/team', label: 'Team', icon: 'users' },
          { to: '/app/billing', label: 'Billing', icon: 'billing' },
          { to: '/app/settings', label: 'Account Settings', icon: 'config' },
        ],
      },
      {
        title: 'Developer',
        icon: 'integrations',
        tabs: [
          { to: '/app/developer', label: 'API Keys & Webhooks', icon: 'integrations' },
        ],
      },
    ],
  },
  '/manager': {
    title: 'Liquidity Manager Portal',
    sections: [
      {
        title: 'Overview',
        icon: 'dashboard',
        tabs: [
          { to: '/manager', label: 'Dashboard', icon: 'dashboard' },
          { to: '/manager/portfolios', label: 'Portfolio Management', icon: 'portfolios' },
          { to: '/manager/allocations', label: 'Allocations & Performance', icon: 'analysis' },
        ],
      },
      {
        title: 'Liquidity',
        icon: 'pools',
        tabs: [
          { to: '/manager/rates', label: 'Interest Rate Config', icon: 'rates' },
          { to: '/manager/pools', label: 'Liquidity Pools', icon: 'pools' },
          { to: '/manager/vesting', label: 'Vesting Configuration', icon: 'vesting' },
        ],
      },
      {
        title: 'Risk & Clients',
        icon: 'risk',
        tabs: [
          { to: '/manager/risk', label: 'Risk Management', icon: 'risk' },
          { to: '/manager/clients', label: 'Client Management', icon: 'users' },
          { to: '/manager/wallets', label: 'Wallets', icon: 'wallets' },
        ],
      },
      {
        title: 'Workspace',
        icon: 'integrations',
        tabs: [
          { to: '/manager/messages', label: 'Messages', icon: 'messages' },
          { to: '/manager/developer', label: 'API Keys & Webhooks', icon: 'integrations' },
        ],
      },
    ],
  },
  '/admin': {
    title: 'Admin Portal',
    sections: [
      {
        title: 'Overview',
        icon: 'dashboard',
        tabs: [
          { to: '/admin', label: 'Dashboard', icon: 'dashboard' },
          { to: '/admin/health', label: 'System Health', icon: 'monitor' },
        ],
      },
      {
        title: 'Governance',
        icon: 'users',
        tabs: [
          { to: '/admin/users', label: 'User Management', icon: 'users' },
          { to: '/admin/roles', label: 'Roles & Permissions', icon: 'roles' },
          { to: '/admin/settings', label: 'Global Settings', icon: 'global' },
        ],
      },
      {
        title: 'Compliance',
        icon: 'audit',
        tabs: [
          { to: '/admin/onboarding', label: 'Onboarding KYC Queue', icon: 'audit' },
          { to: '/admin/compliance', label: 'Compliance', icon: 'audit' },
          { to: '/admin/audit', label: 'Audit Trail', icon: 'audit' },
        ],
      },
      {
        title: 'Operations',
        icon: 'config',
        tabs: [
          { to: '/admin/config', label: 'System Configuration', icon: 'config' },
          { to: '/admin/integrations', label: 'Integrations', icon: 'banks' },
          { to: '/admin/ai', label: 'AI Administrator', icon: 'monitor' },
        ],
      },
      {
        title: 'Workspace',
        icon: 'integrations',
        tabs: [
          { to: '/admin/wallets', label: 'Wallets', icon: 'wallets' },
          { to: '/admin/messages', label: 'Messages', icon: 'messages' },
          { to: '/admin/developer', label: 'API Keys & Webhooks', icon: 'integrations' },
        ],
      },
    ],
  },
};

/** True when a tab route owns a path — exact match for the portal root
 *  (`/app`, `/manager`, `/admin`), prefix match for deeper tab routes. */
function routeMatches(to: string, pathname: string): boolean {
  return pathname === to || (to.split('/').length > 2 && pathname.startsWith(to + '/'));
}

/** True when the current path belongs to a section (any of its tab routes). */
export function sectionMatches(section: NavSection, pathname: string): boolean {
  return section.tabs.some(t => routeMatches(t.to, pathname));
}

/** Find the section that owns the given path, if any. */
export function activeSection(sections: NavSection[], pathname: string): NavSection | undefined {
  return sections.find(s => sectionMatches(s, pathname));
}

/** Find the active tab (page) inside a section for the given path. */
export function activeTab(section: NavSection, pathname: string): TabDef | undefined {
  return section.tabs.find(t => routeMatches(t.to, pathname));
}