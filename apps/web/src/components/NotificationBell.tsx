import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { AppNotification } from '@sweeppro/shared';
import { api } from '../api';
import { Bell, ArrowLeftRight, ArrowRight, TriangleAlert, MessageSquare, Users, CreditCard, Lock, ShieldCheck, List, type LucideIcon } from 'lucide-react';

const KIND_ICON: Record<string, LucideIcon> = {
  sweep: ArrowLeftRight, alert: TriangleAlert, chat: MessageSquare, team: Users,
  billing: CreditCard, security: Lock, compliance: ShieldCheck, repo: List,
};

export default function NotificationBell() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const { data: notifications } = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api.get<AppNotification[]>('/notifications'),
    refetchInterval: 15000,
  });

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const markRead = useMutation({
    mutationFn: (id: string) => api.post(`/notifications/${id}/read`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const markAll = useMutation({
    mutationFn: () => api.post('/notifications/read-all', {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });

  const unread = notifications?.filter(n => !n.read).length ?? 0;

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen(o => !o)}
        className="relative flex h-9 w-9 items-center justify-center rounded-[10px] border border-border bg-surface text-sm transition hover:border-accent/50"
        title="Notifications">
        <Bell className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
        {unread > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-80 overflow-hidden rounded-[10px] border border-border bg-surface shadow-2xl">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <span className="text-sm font-bold">Notifications</span>
            {unread > 0 && (
              <button className="text-xs font-semibold text-accent hover:underline" onClick={() => markAll.mutate()}>
                Mark all read
              </button>
            )}
          </div>
          <div className="max-h-80 divide-y divide-border overflow-y-auto">
            {notifications?.map(n => (
              <button key={n.id}
                onClick={() => {
                  if (!n.read) markRead.mutate(n.id);
                  // Deep link: every notification carries its SPA origin route.
                  if (n.link) { setOpen(false); navigate(n.link); }
                }}
                className={`flex w-full gap-3 px-4 py-3 text-left transition hover:bg-raised ${n.read ? 'opacity-60' : ''} ${n.link ? 'cursor-pointer' : 'cursor-default'}`}
                title={n.link ? `Open ${n.link}` : undefined}>
                {(() => { const KindIcon = KIND_ICON[n.kind] ?? Bell; return <KindIcon className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden="true" />; })()}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold">{n.title}</span>
                    {!n.read && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />}
                  </div>
                  <div className="truncate text-xs text-muted">{n.detail}</div>
                  <div className="mt-0.5 text-[10px] text-muted">{new Date(n.at).toLocaleString()}</div>
                </div>
                {n.link && <ArrowRight aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />}
              </button>
            ))}
            {notifications?.length === 0 && (
              <div className="px-4 py-8 text-center text-sm text-muted">No notifications.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
