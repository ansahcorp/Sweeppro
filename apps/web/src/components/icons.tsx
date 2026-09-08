// Central SVG icon map — replaces all low-quality glyph/emoji UI icons.
import {
  Activity, ArrowLeftRight, BarChart3, Bell, Blocks, Clock, CreditCard, Droplets,
  FileBarChart, Gem, KeyRound, Landmark, LayoutDashboard, Link2, Lock, MessageSquare,
  Percent, Settings, ShieldAlert, SlidersHorizontal, Sparkles, Timer, Users, Wallet,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export const NAV_ICONS: Record<string, LucideIcon> = {
  dashboard: LayoutDashboard,
  rules: ArrowLeftRight,
  wallets: Wallet,
  pools: Droplets,
  portfolios: Gem,
  analysis: BarChart3,
  allocations: BarChart3,
  monitor: Activity,
  banks: Landmark,
  insights: Sparkles,
  reports: FileBarChart,
  integrations: Blocks,
  audit: Link2,
  billing: CreditCard,
  config: Settings,
  global: SlidersHorizontal,
  users: Users,
  team: Users,
  clients: Users,
  roles: KeyRound,
  risk: ShieldAlert,
  vesting: Timer,
  rates: Percent,
  messages: MessageSquare,
  notifications: Bell,
  lock: Lock,
  clock: Clock,
};

export function NavIcon({ name, className = 'h-4.5 w-4.5' }: { name: string; className?: string }) {
  const Icon = NAV_ICONS[name] ?? NAV_ICONS.dashboard;
  return <Icon className={className} strokeWidth={2} aria-hidden="true" />;
}
