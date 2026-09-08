// Today's Fund Flow — real-time sweep monitor replicating the sweeppro-analytics
// reference layout: KPI row → Sankey flow diagram + live feed → violations.
// All data comes from GET /api/fund-flow/today.

import { useQuery } from '@tanstack/react-query';
import type { TodayFundFlow } from '@sweeppro/shared';
import { api } from '../../api';
import { PageHeader, Spinner } from '../../components/ui';
import { FundFlowKpis, LiveTransactionFeed, SankeyFlowDiagram, ViolationsStrip } from '../../components/fundflow';
import Reveal from '../../components/Reveal';

export default function FundFlowPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ['fund-flow-today'],
    queryFn: () => api.get<TodayFundFlow>('/fund-flow/today'),
    refetchInterval: 15_000,
    staleTime: 10_000,
  });

  if (isLoading) return <Spinner />;
  if (error || !data) {
    return (
      <div>
        <PageHeader title="Today's Fund Flow" subtitle="Live sweep execution across your connected banks." />
        <div className="card p-8 text-center text-sm text-muted">
          Fund flow is unavailable right now. Please retry in a moment.
        </div>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Today's Fund Flow"
        subtitle="Live sweep execution across your connected banks — refreshing every 15 seconds."
        action={
          <span className="badge bg-emerald-500/10 text-emerald-500">
            <span className="mr-1.5 inline-block h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
            Live
          </span>
        }
      />

      <Reveal variant="scale-in">
        <FundFlowKpis kpis={data.kpis} />
      </Reveal>

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Reveal variant="scale-in" delay={100} className="xl:col-span-2">
          <SankeyFlowDiagram
            flows={data.flows}
            targetAccounts={data.targetAccounts}
            totalFlows={data.totalFlows}
            totalVolume={data.totalVolume}
          />
        </Reveal>
        <Reveal variant="scale-in" delay={150}>
          <LiveTransactionFeed items={data.recent} />
        </Reveal>
      </div>

      <Reveal variant="scale-in" delay={200} className="mt-6">
        <ViolationsStrip violations={data.violations} />
      </Reveal>
    </div>
  );
}
