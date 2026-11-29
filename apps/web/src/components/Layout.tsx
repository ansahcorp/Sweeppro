import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth';
import ChatWidget from './ChatWidget';
import { getTheme, applyTheme } from '../theme';
import { NavIcon } from './icons';
import { ChevronDown, CreditCard, KeyRound, LogOut, Menu, MessageSquare, Moon, Settings, ShieldCheck, Sun, Users, Wallet, X } from 'lucide-react';
import NotificationBell from './NotificationBell';
import { Modal } from './ui';
import ErrorBoundary from './ErrorBoundary';
import { AccordionItem } from './Accordion';
import { PORTAL_NAV, activeSection, activeTab, sectionMatches, NavSection } from '../navigation';
import { useBranding } from '../branding';

function useTheme() {
  const [dark, setDark] = useState(getTheme);
  useEffect(() => { applyTheme(dark); }, [dark]);
  return { dark, toggle: () => setDark(d => !d) };
}

/** URL-addressable tab strip shown above page content — mock .tabs row. */
function GroupTabs({ section }: { section: NavSection }) {
  const location = useLocation();
  return (
    <div className="mb-[18px] flex w-max max-w-full gap-1 overflow-x-auto rounded-lg border border-border bg-surface p-[3px] shadow-card" role="tablist" aria-label={section.title}>
      {section.tabs.map(tab => {
        const isActive = location.pathname === tab.to;
        return (
          <Link
            key={tab.to}
            to={tab.to}
            role="tab"
            aria-selected={isActive}
            className={`shrink-0 whitespace-nowrap rounded-md px-3 py-[6px] text-[11.5px] font-semibold transition ${
              isActive ? 'bg-soft text-brand' : 'text-muted hover:text-text'
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}

/* Quick links surfaced in the top-nav account dropdown, per portal prefix. */
const ACCOUNT_LINKS: Record<string, { to: string; label: string; icon: typeof Settings }[]> = {
  '/app': [
    { to: '/app/settings', label: 'Account Settings', icon: Settings },
    { to: '/app/billing', label: 'Billing', icon: CreditCard },
    { to: '/app/team', label: 'Team', icon: Users },
    { to: '/app/messages', label: 'Messages', icon: MessageSquare },
    { to: '/app/verification', label: 'Verification', icon: ShieldCheck },
  ],
  '/manager': [
    { to: '/manager/messages', label: 'Messages', icon: MessageSquare },
    { to: '/manager/wallets', label: 'Wallets', icon: Wallet },
    { to: '/manager/developer', label: 'API Keys & Webhooks', icon: KeyRound },
  ],
  '/admin': [
    { to: '/admin/messages', label: 'Messages', icon: MessageSquare },
    { to: '/admin/wallets', label: 'Wallets', icon: Wallet },
    { to: '/admin/developer', label: 'API Keys & Webhooks', icon: KeyRound },
  ],
};

export default function Layout() {
  const { user, logout } = useAuth();
  const { dark, toggle } = useTheme();
  const location = useLocation();
  const [profileOpen, setProfileOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);
  // Which sidebar sections the user expanded inside the mobile drawer. The
  // current section is open by default (see the `?? sectionMatches` fallback).
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const brand = useBranding();
  const brandInitial = (brand.platformName || 'S').trim().charAt(0).toUpperCase();
  const prefix = '/' + (location.pathname.split('/')[1] || 'app');
  const portal = PORTAL_NAV[prefix] ?? PORTAL_NAV['/app'];
  const section = activeSection(portal.sections, location.pathname);
  const tab = section ? activeTab(section, location.pathname) : undefined;

  // Close the mobile drawer on navigation and Esc; lock body scroll while open.
  useEffect(() => { setNavOpen(false); setAccountOpen(false); }, [location.pathname]);
  // Account dropdown: outside-click + Esc dismissal.
  useEffect(() => {
    if (!accountOpen) return;
    const onDown = (e: MouseEvent) => {
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) setAccountOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setAccountOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [accountOpen]);
  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavOpen(false); };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [navOpen]);

  // Document title follows the active section + tab so every portal page (and
  // browser history entry) is identifiable from the tab strip.
  useEffect(() => {
    document.title = tab
      ? `${tab.label} · ${section!.title} — ${brand.platformName}`
      : `${portal.title} — ${brand.platformName}`;
  }, [portal, section, tab, brand.platformName]);

  return (
    <div className="flex min-h-screen bg-bg">
      {/* Sidebar */}
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-[232px] flex-col border-r border-border bg-surface md:flex">
        <div className="flex items-center gap-2.5 px-6 py-6">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent font-bold text-white">{brandInitial}</div>
          <div>
            <div className="text-sm font-bold tracking-tight">{brand.platformName}</div>
            <div className="text-[11px] text-muted">{portal.title}</div>
          </div>
        </div>
        <nav className="flex-1 space-y-4 overflow-y-auto px-3 pb-4">
          {portal.sections.map(item => {
            const isActive = sectionMatches(item, location.pathname);
            return (
              <NavLink
                key={item.title}
                to={item.tabs[0].to}
                end={item.tabs[0].to === prefix}
                className={`mb-px flex items-center gap-[9px] rounded-[7px] px-2.5 py-[7px] text-[12.5px] transition ${
                  isActive ? 'bg-soft font-semibold text-brand' : 'text-muted hover:bg-raised hover:text-text'
                }`}
              >
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                <span className={`rounded px-1.5 py-px text-[10px] font-bold ${isActive ? 'text-brand' : 'bg-raised text-faint'}`}>
                  {item.tabs.length}
                </span>
              </NavLink>
            );
          })}
        </nav>
        <div className="border-t border-border p-4">
          <button className="mb-3 flex w-full items-center gap-3 text-left" onClick={() => setProfileOpen(true)}>
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-raised text-sm font-bold">
              {user?.name.split(' ').map(n => n[0]).join('')}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{user?.name}</div>
              <div className="truncate text-xs text-muted">{user?.organization}</div>
            </div>
            <span className="text-muted">⋯</span>
          </button>
          <button onClick={logout} className="w-full rounded-[10px] border border-border px-3 py-2 text-xs font-semibold text-muted transition hover:border-bad/50 hover:text-bad">
            Sign out
          </button>
        </div>
      </aside>

      {/* Mobile nav drawer — sidebar sections as accordions on small screens */}
      {navOpen && (
        <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <div className="absolute inset-0 bg-black/50" onClick={() => setNavOpen(false)} aria-hidden="true" />
          <div className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col border-r border-border bg-surface shadow-2xl">
            <div className="flex items-center justify-between px-6 py-5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent font-bold text-white">{brandInitial}</div>
                <div>
                  <div className="text-sm font-bold leading-tight">{brand.platformName}</div>
                  <div className="text-[11px] text-muted">{portal.title}</div>
                </div>
              </div>
              <button onClick={() => setNavOpen(false)} className="flex h-8 w-8 items-center justify-center rounded-lg text-muted transition hover:bg-raised hover:text-text" aria-label="Close navigation">
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 overflow-y-auto px-3 pb-6" aria-label="Portal sections">
              {portal.sections.map(item => {
                const isOpen = openSections[item.title] ?? sectionMatches(item, location.pathname);
                return (
                  <div key={item.title} className="rounded-[10px] border border-border">
                    <AccordionItem
                      open={isOpen}
                      onToggle={() => setOpenSections(o => ({ ...o, [item.title]: !isOpen }))}
                      label={
                        <span className="flex min-w-0 flex-1 items-center gap-3">
                          <span className={`flex w-5 shrink-0 justify-center ${sectionMatches(item, location.pathname) ? 'text-accent' : 'text-muted'}`}>
                            <NavIcon name={item.icon} className="h-[18px] w-[18px]" />
                          </span>
                          <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.title}</span>
                          <span className="rounded-md bg-raised px-1.5 py-0.5 text-[10px] font-semibold text-muted">{item.tabs.length}</span>
                        </span>
                      }
                      triggerClassName="px-3 py-2.5"
                      contentClassName="px-3 pb-2.5">
                      <ul className="space-y-0.5 border-l border-border pl-2">
                        {item.tabs.map(tab => (
                          <li key={tab.to}>
                            <NavLink
                              to={tab.to}
                              end={tab.to === prefix}
                              className={({ isActive }) =>
                                `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition ${isActive ? 'bg-accent/10 font-semibold text-accent' : 'text-muted hover:bg-raised hover:text-text'}`
                              }
                            >
                              <span className="flex w-4 justify-center"><NavIcon name={tab.icon} className="h-4 w-4" /></span>
                              <span className="truncate">{tab.label}</span>
                            </NavLink>
                          </li>
                        ))}
                      </ul>
                    </AccordionItem>
                  </div>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main */}
      <div className="flex min-h-screen flex-1 flex-col md:pl-[232px]">
        <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-bg/80 px-4 py-3.5 backdrop-blur md:px-6">
          <div className="flex items-center gap-2 md:hidden">
            <button onClick={() => setNavOpen(true)} className="flex h-8 w-8 items-center justify-center rounded-lg text-muted transition hover:bg-raised hover:text-text" aria-label="Open navigation">
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent font-bold text-white">{brandInitial}</div>
            <span className="text-sm font-bold">{brand.platformName}</span>
          </div>
          <nav aria-label="Breadcrumb" className="hidden min-w-0 flex-1 items-center gap-1.5 text-sm text-muted md:flex">
            <span className="truncate">{portal.title}</span>
            {section ? (
              <>
                <span className="shrink-0 opacity-50" aria-hidden="true">·</span>
                <span className="truncate">{section.title}</span>
              </>
            ) : null}
            {tab ? (
              <>
                <span className="shrink-0 opacity-50" aria-hidden="true">·</span>
                <span className="truncate font-semibold text-text">{tab.label}</span>
              </>
            ) : null}
          </nav>
          <div className="flex items-center gap-3">
            <span className="hidden items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1 text-[11px] font-semibold text-muted sm:inline-flex">
              <span className="neon-dot h-1.5 w-1.5" /> All systems operational
            </span>
            <NotificationBell />
            <button
              onClick={toggle}
              className="flex h-9 w-9 items-center justify-center rounded-[10px] border border-border bg-surface text-sm transition hover:border-accent/50"
              title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {dark ? <Sun className="h-4 w-4" strokeWidth={2} aria-hidden="true" /> : <Moon className="h-4 w-4" strokeWidth={2} aria-hidden="true" />}
            </button>
            {/* Account menu */}
            <div className="relative" ref={accountRef}>
              <button
                onClick={() => setAccountOpen(o => !o)}
                className="flex items-center gap-2 rounded-full py-1 pl-1 pr-2 transition hover:bg-raised"
                aria-haspopup="menu"
                aria-expanded={accountOpen}
                aria-label="Account menu"
              >
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-accent text-xs font-bold text-white">
                  {user?.name.split(' ').map(n => n[0]).join('').slice(0, 2)}
                </span>
                <ChevronDown className={`hidden h-3.5 w-3.5 text-muted transition sm:block ${accountOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
              {accountOpen && (
                <div className="absolute right-0 top-full z-30 mt-2 w-64 overflow-hidden rounded-[12px] border border-border bg-surface shadow-xl" role="menu">
                  <div className="border-b border-border px-4 py-3">
                    <div className="truncate text-sm font-bold">{user?.name}</div>
                    <div className="truncate text-xs text-muted">{user?.organization}</div>
                    <div className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-faint">{user?.role.replace('_', ' ')} · {portal.title}</div>
                  </div>
                  <nav className="p-1.5" aria-label="Account shortcuts">
                    {(ACCOUNT_LINKS[prefix] ?? ACCOUNT_LINKS['/app']).map(l => (
                      <Link
                        key={l.to}
                        to={l.to}
                        role="menuitem"
                        onClick={() => setAccountOpen(false)}
                        className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium text-muted transition hover:bg-raised hover:text-text"
                      >
                        <l.icon className="h-4 w-4" aria-hidden="true" />
                        {l.label}
                      </Link>
                    ))}
                  </nav>
                  <div className="border-t border-border p-1.5">
                    <button
                      onClick={() => { setAccountOpen(false); logout(); }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium text-muted transition hover:bg-badbg hover:text-bad"
                      role="menuitem"
                    >
                      <LogOut className="h-4 w-4" aria-hidden="true" />
                      Sign out
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>
        <main className="flex-1 px-[26px] pb-[60px] pt-5">
          <div className="mx-auto max-w-6xl">
            {user?.role === 'user' && user?.status === 'rejected' && (
              <div className="mb-4 rounded-[10px] border border-warn/40 bg-warnbg px-4 py-3 text-sm">
                Your identity verification was not approved — this account is limited to non-approved ceilings ($5,000 per transaction, $10,000/day, $50,000/month).{' '}
                <Link to="/app/verification" className="font-semibold text-accent hover:underline">Review verification</Link>
              </div>
            )}
            {section ? <GroupTabs section={section} /> : null}
            <ErrorBoundary>
              <Outlet />
            </ErrorBoundary>
          </div>
        </main>
      </div>

      <ChatWidget />

      {/* Profile modal */}
      <Modal open={profileOpen} onClose={() => setProfileOpen(false)} title="Your profile">
        <div className="space-y-4 text-sm">
          <div className="flex items-center gap-4">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent/10 text-xl font-bold text-accent">
              {user?.name.split(' ').map(n => n[0]).join('')}
            </div>
            <div>
              <div className="text-lg font-bold">{user?.name}</div>
              <div className="text-xs capitalize text-muted">{user?.role.replace('_', ' ')} · {user?.organization}</div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {[
              ['Email', user?.email ?? ''],
              ['Portal', portal.title],
              ['Member since', new Date(user?.createdAt ?? Date.now()).toLocaleDateString()],
              ['Status', user?.status ?? ''],
            ].map(([k, v]) => (
              <div key={k} className="rounded-[10px] bg-raised px-3 py-2">
                <div className="text-xs text-muted">{k}</div>
                <div className="font-semibold">{v}</div>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between rounded-[10px] border border-border p-4">
            <div>
              <div className="font-semibold">Theme</div>
              <div className="text-xs text-muted">{dark ? 'Dark' : 'Light'} mode active</div>
            </div>
            <button
              onClick={toggle}
              className={`relative h-7 w-12 rounded-full transition ${dark ? 'bg-accent' : 'border border-border bg-raised'}`}>
              <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${dark ? 'left-6' : 'left-1'}`} />
            </button>
          </div>
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" onClick={() => setProfileOpen(false)}>Close</button>
            <button className="btn-primary !bg-bad" onClick={logout}>Sign out</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
