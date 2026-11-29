// Central SVG icon map — replaces all low-quality glyph/emoji UI icons.
import {
  Activity, ArrowDown, ArrowLeftRight, ArrowUp, ArrowUpDown, ArrowUpRight,
  BarChart3, Bell, Blocks, Check, ChevronDown, Circle, CircleDot, Clock,
  CreditCard, Droplets, Equal, FileBarChart, Gem, Hourglass, Inbox, KeyRound,
  Landmark, LayoutDashboard, Link2, List, Lock, Mail, Menu, MessageSquare,
  Percent, PieChart, RefreshCw, Scale, Search, Settings, Shapes, Shield, ShieldAlert,
  ShieldCheck, Sigma, SlidersHorizontal, Sparkles, Square, Table, Target,
  Timer, Triangle, TriangleAlert, Users, Wallet, Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

const NAV_ICONS: Record<string, LucideIcon> = {
  dashboard: LayoutDashboard,
  sweeps: RefreshCw,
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

export function NavIcon({ name, className = 'h-4 w-4' }: { name: string; className?: string }) {
  const Icon = NAV_ICONS[name] ?? NAV_ICONS.dashboard;
  return <Icon className={className} strokeWidth={2} aria-hidden="true" />;
}

/* ------------------------------------------------------------------------
 * Legacy glyph map — dozens of screens pass unicode glyphs/emoji through
 * `icon=` props (StatCard, EmptyState, mega menus). GlyphIcon renders the
 * mature Lucide equivalent so every icon in the app comes from one pack.
 * --------------------------------------------------------------------- */
const GLYPH_ICONS: Record<string, LucideIcon> = {
  '✓': Check,
  '⚠': TriangleAlert,
  '◈': Gem,
  '❖': Shapes,
  '☰': Menu,
  '⇄': ArrowLeftRight,
  '↔': ArrowLeftRight,
  '↗': ArrowUpRight,
  '↕': ArrowUpDown,
  '⛓': Link2,
  '✦': Sparkles,
  '▤': List,
  '🔍': Search,
  '◫': Table,
  '◎': Target,
  '▽': ChevronDown,
  '▣': Square,
  '⏱': Timer,
  '≡': Equal,
  '≑': Scale,
  'Σ': Sigma,
  '盾': Shield,
  '✉': Mail,
  '⚡': Zap,
  '⚖': Scale,
  '◔': PieChart,
  '○': Circle,
  '●': Circle,
  '•': Circle,
  '△': Triangle,
  '⌛': Hourglass,
  '↓': ArrowDown,
  '↑': ArrowUp,
  '%': Percent,
  '◍': Inbox,
  '◉': CircleDot,
  '⌸': Landmark,
  '⚙': Settings,
  '💬': MessageSquare,
  '👥': Users,
  '💳': CreditCard,
  '🔒': Lock,
  '🛡': ShieldCheck,
  '🔔': Bell,
};

/** Render a legacy glyph/emoji string as its Lucide equivalent. Unknown
 *  glyphs fall back to a neutral dot rather than printing raw unicode. */
export function GlyphIcon({ glyph, className = 'h-4 w-4' }: { glyph: string; className?: string }) {
  const Icon = GLYPH_ICONS[glyph] ?? Circle;
  return <Icon className={className} strokeWidth={2} aria-hidden="true" />;
}
