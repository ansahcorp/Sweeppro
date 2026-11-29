import type { Lifecycle, LifecycleKey, StateTone } from '@sweeppro/shared';
import { LIFECYCLES, stateMeta } from '@sweeppro/shared';
import { Badge } from './ui';

/**
 * One badge for every stateful record in the app.
 *
 * Before this, each page carried its own `STATUS_TONE` / `STATUS_LABEL` map, so
 * the same state could read "Returned" here and "Completed" there, and a state
 * missing from a map crashed the render (`TONE[value].tone`). Both now come from
 * the shared lifecycle table, and an unknown value degrades to a neutral badge.
 */
export function lifecycleMeta(key: LifecycleKey, value: string): { label: string; tone: StateTone; hint?: string } {
  return stateMeta(LIFECYCLES[key] as unknown as Lifecycle<string, string>, value);
}

export function StateBadge({ lifecycle, state, prefix, suffix }: {
  lifecycle: LifecycleKey;
  state: string;
  /** Optional copy before the label, e.g. "Status: ". */
  prefix?: string;
  /** Optional copy after the label, e.g. " · sandbox". */
  suffix?: string;
}) {
  const meta = lifecycleMeta(lifecycle, state);
  return <Badge tone={meta.tone}>{prefix ? `${prefix}${meta.label}` : meta.label}{suffix}</Badge>;
}
