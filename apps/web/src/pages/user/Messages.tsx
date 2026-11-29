import { FormEvent, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChatAttachment, ChatMessage, ChatThreadInfo } from '@sweeppro/shared';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Check, Lock, Paperclip, Send, Smile, X } from 'lucide-react';
import { Badge, Modal, PageHeader, Spinner, TablePager, usePagedRows } from '../../components/ui';

const EMOJIS = ['👍', '🎉', '💰', '📈', '✅', '⚠️', '🙏', '🔥', '😄', '😎', '🤝', '💡', '🚀', '⏰', '🏦', '💳', '✦', '❤️'];

function downloadAttachment(a: ChatAttachment) {
  if (!a.dataUrl) return;
  const link = document.createElement('a');
  link.href = a.dataUrl;
  link.download = a.name;
  link.click();
}

export default function Messages() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const { data: threads, isLoading } = useQuery({
    queryKey: ['chat-threads'], queryFn: () => api.get<ChatThreadInfo[]>('/chat/threads'),
    refetchInterval: 4000,
  });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [showEmojis, setShowEmojis] = useState(false);
  const [newChat, setNewChat] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [error, setError] = useState('');

  // People-picker directory: searchable platform users instead of raw email entry.
  const [pickerQuery, setPickerQuery] = useState('');
  const { data: directory, isLoading: directoryLoading } = useQuery({
    queryKey: ['user-directory', pickerQuery],
    queryFn: () => api.get<{ data: { id: string; name: string; email: string; organization: string; role: string }[]; hasMore: boolean }>(
      `/users/directory?q=${encodeURIComponent(pickerQuery)}&limit=50`,
    ),
    enabled: newChat,
  });
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const { data: messages } = useQuery({
    queryKey: ['chat-messages', activeId],
    queryFn: () => api.get<ChatMessage[]>(`/chat/threads/${activeId}/messages`),
    enabled: !!activeId,
    refetchInterval: 3000,
  });

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages]);

  const send = useMutation({
    mutationFn: () => api.post(`/chat/threads/${activeId}/messages`, { content: text, attachments }),
    onSuccess: () => {
      setText(''); setAttachments([]); setShowEmojis(false);
      qc.invalidateQueries({ queryKey: ['chat-messages', activeId] });
      qc.invalidateQueries({ queryKey: ['chat-threads'] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const react = useMutation({
    mutationFn: ({ id, emoji }: { id: string; emoji: string }) => api.post(`/chat/messages/${id}/react`, { emoji }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['chat-messages', activeId] }),
  });

  const startChat = useMutation({
    mutationFn: () => api.post<{ id: string }>('/chat/threads', { memberEmail: newEmail }),
    onSuccess: r => {
      setActiveId(r.id); setNewChat(false); setNewEmail(''); setError('');
      qc.invalidateQueries({ queryKey: ['chat-threads'] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if ((!text.trim() && attachments.length === 0) || send.isPending) return;
    send.mutate();
  };

  const pickFiles = (files: FileList | null) => {
    if (!files) return;
    const next: ChatAttachment[] = [];
    for (const f of Array.from(files).slice(0, 3)) {
      if (f.size > 200_000) { setError(`${f.name} exceeds 200KB per-file limit`); continue; }
      const reader = new FileReader();
      reader.onload = () => {
        next.push({ name: f.name, type: f.type || 'application/octet-stream', size: f.size, dataUrl: String(reader.result) });
        setAttachments(a => [...a, next[next.length - 1]]);
      };
      reader.readAsDataURL(f);
    }
  };

  // Reset to page 1 only when the conversation COUNT changes — depending on
  // the array identity would snap the user back to page 1 on every 4s poll.
  const threadRows = usePagedRows(threads ?? [], [threads?.length]);

  if (isLoading) return <Spinner />;

  const activeThread = threads?.find(t => t.id === activeId);

  return (
    <div>
      <PageHeader
        title="Messages"
        subtitle="End-to-end encrypted team chat — messages are stored AES-256-GCM encrypted."
        action={<button className="btn-primary" onClick={() => { setNewEmail(''); setPickerQuery(''); setError(''); setNewChat(true); }}>+ New conversation</button>}
      />

      <div className="grid gap-4 lg:grid-cols-[20rem_1fr]">
        {/* Thread list — same height as the message pane on desktop, scrolls internally */}
        <div className="card flex flex-col overflow-hidden lg:h-[32rem]">
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <span className="text-sm font-bold">Conversations</span>
            <Badge tone="green"><Lock className="mr-1 inline h-3 w-3" aria-hidden="true" /> encrypted</Badge>
          </div>
          <div className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
            {threadRows.pageRows.map(t => (
              <button key={t.id} onClick={() => setActiveId(t.id)}
                className={`w-full px-4 py-3 text-left transition ${t.id === activeId ? 'bg-accent/5' : 'hover:bg-raised'}`}>
                <div className="flex items-center gap-2">
                  <div className="flex h-8 w-8 items-center justify-center rounded-full bg-raised text-xs font-bold">
                    {t.participants[0]?.name.split(' ').map(n => n[0]).join('') ?? '?'}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{t.participants.map(p => p.name).join(', ') || 'You'}</div>
                    <div className="truncate text-xs text-muted">
                      {t.lastMessage ? `${t.lastMessage.senderName}: ${t.lastMessage.content.slice(0, 40)}` : 'No messages yet'}
                    </div>
                  </div>
                </div>
              </button>
            ))}
            {threads?.length === 0 && (
              <div className="px-4 py-8 text-center text-sm text-muted">No conversations yet — start one with a teammate.</div>
            )}
          </div>
          <TablePager page={threadRows.page} pageCount={threadRows.pageCount} total={threadRows.total} setPage={threadRows.setPage} label="conversations" />
        </div>

        {/* Message pane */}
        <div className="card flex h-[32rem] flex-col overflow-hidden">
          {activeThread ? (
            <>
              <div className="flex items-center justify-between border-b border-border px-5 py-3">
                <div>
                  <div className="font-bold">{activeThread.participants.map(p => p.name).join(', ')}</div>
                  <div className="text-xs text-muted">{activeThread.participants.map(p => p.organization).filter(Boolean).join(', ')}</div>
                </div>
                <Badge tone="green"><Lock className="mr-1 inline h-3 w-3" aria-hidden="true" /> AES-256-GCM</Badge>
              </div>
              <div className="flex-1 space-y-3 overflow-y-auto p-4">
                {messages?.map(m => {
                  const isMine = m.senderId === user?.id;
                  return (
                    <div key={m.id} className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                      <div className={`max-w-[75%] rounded-2xl px-3.5 py-2.5 text-sm ${isMine ? 'rounded-br-md bg-accent text-white' : 'rounded-bl-md bg-raised'}`}>
                        {!isMine && <div className="mb-0.5 text-xs font-bold opacity-70">{m.senderName}</div>}
                        {m.content && <div className="leading-relaxed">{m.content}</div>}
                        {m.attachments.map(a => (
                          <button key={a.name} onClick={() => downloadAttachment(a)}
                            className="mt-1.5 flex w-full items-center gap-2 rounded-xl bg-black/10 px-2.5 py-1.5 text-xs hover:bg-black/20">
                            <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                            <span className="flex-1 truncate text-left font-semibold">{a.name}</span>
                            <span className="opacity-70">{Math.round(a.size / 1024)}KB</span>
                          </button>
                        ))}
                        {m.reactions.length > 0 && (
                          <div className="mt-1.5 flex gap-1">
                            {Object.entries(m.reactions.reduce((acc, r) => ({ ...acc, [r.emoji]: (acc[r.emoji] ?? 0) + 1 }), {} as Record<string, number>)).map(([e, c]) => (
                              <span key={e} className="rounded-full bg-black/10 px-1.5 py-0.5 text-xs">{e} {c}</span>
                            ))}
                          </div>
                        )}
                        <div className={`mt-1 text-[10px] ${isMine ? 'text-white/60' : 'text-muted'}`}>
                          {new Date(m.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · <Lock className="inline h-3 w-3" aria-hidden="true" />
                        </div>
                      </div>
                      <button
                        className="ml-1 self-end text-xs opacity-40 hover:opacity-100"
                        title="React"
                        onClick={() => react.mutate({ id: m.id, emoji: '👍' })}>
                        🙂+
                      </button>
                    </div>
                  );
                })}
                <div ref={bottomRef} />
              </div>

              {/* Composer */}
              <form onSubmit={submit} className="relative border-t border-border p-3">
                {showEmojis && (
                  <div className="absolute bottom-full left-3 mb-2 grid w-64 grid-cols-6 gap-1 rounded-[10px] border border-border bg-surface p-2 shadow-lg">
                    {EMOJIS.map(e => (
                      <button key={e} type="button" className="rounded-lg p-1.5 text-lg hover:bg-raised"
                        onClick={() => { setText(t => t + e); setShowEmojis(false); }}>
                        {e}
                      </button>
                    ))}
                  </div>
                )}
                {attachments.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-2">
                    {attachments.map((a, i) => (
                      <span key={i} className="flex items-center gap-1.5 rounded-full bg-raised px-2.5 py-1 text-xs">
                        <Paperclip className="inline h-3 w-3" aria-hidden="true" /> {a.name} ({Math.round(a.size / 1024)}KB)
                        <button type="button" className="text-muted hover:text-bad" aria-label={`Remove ${a.name}`} onClick={() => setAttachments(list => list.filter((_, j) => j !== i))}><X className="h-3 w-3" strokeWidth={2} aria-hidden="true" /></button>
                      </span>
                    ))}
                  </div>
                )}
                {error && <div className="mb-2 rounded-xl bg-badbg px-3 py-1.5 text-xs text-bad">{error}</div>}
                <div className="flex items-center gap-2">
                  <button type="button" className="rounded-[10px] border border-border px-2.5 py-2 text-sm hover:border-accent/50" onClick={() => setShowEmojis(s => !s)} title="Emoji"><Smile className="h-4 w-4" aria-hidden="true" /></button>
                  <button type="button" className="rounded-[10px] border border-border px-2.5 py-2 text-sm hover:border-accent/50" onClick={() => fileRef.current?.click()} title="Attach file"><Paperclip className="h-4 w-4" aria-hidden="true" /></button>
                  <input ref={fileRef} type="file" multiple className="hidden" onChange={e => pickFiles(e.target.files)} />
                  <input className="input flex-1" placeholder="Write an encrypted message…" value={text} onChange={e => setText(e.target.value)} />
                  <button className="btn-primary !px-4 !py-2.5" disabled={send.isPending || (!text.trim() && !attachments.length)}><Send className="h-4 w-4" aria-hidden="true" /></button>
                </div>
              </form>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center text-center">
              <Lock className="h-8 w-8 text-muted" aria-hidden="true" />
              <div className="mt-2 font-semibold">Select a conversation</div>
              <div className="text-sm text-muted">Or start a new encrypted chat with a teammate.</div>
            </div>
          )}
        </div>
      </div>

      {/* New conversation modal — people picker */}
      <Modal open={newChat} onClose={() => setNewChat(false)} title="Start encrypted conversation">
        <form onSubmit={e => { e.preventDefault(); startChat.mutate(); }} className="space-y-4">
          <div>
            <label className="label">Choose a teammate</label>
            <input
              className="input mb-2"
              value={pickerQuery}
              onChange={e => setPickerQuery(e.target.value)}
              placeholder="Search by name, email, or organization…"
              aria-label="Search platform users"
            />
            <div className="max-h-56 divide-y divide-border overflow-y-auto rounded-[10px] border border-border">
              {directoryLoading && <div className="px-3 py-4 text-center text-xs text-muted">Searching…</div>}
              {directory?.data.length === 0 && !directoryLoading && (
                <div className="px-3 py-4 text-center text-xs text-muted">No matching platform users</div>
              )}
              {directory?.data.map(u => (
                <button
                  type="button"
                  key={u.id}
                  onClick={() => setNewEmail(u.email)}
                  className={`flex w-full items-center gap-3 px-3 py-2.5 text-left transition ${newEmail === u.email ? 'bg-accent/10' : 'hover:bg-raised'}`}>
                  <div className="flex h-8 w-8 items-center justify-center rounded-full bg-raised text-xs font-bold">
                    {u.name.split(' ').map(n => n[0]).join('').slice(0, 2)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{u.name}</div>
                    <div className="truncate text-xs text-muted">{u.organization || u.email}</div>
                  </div>
                  <Badge tone={u.role === 'admin' ? 'gold' : u.role === 'liquidity_manager' ? 'blue' : 'gray'}>{u.role.replace('_', ' ')}</Badge>
                  {newEmail === u.email && <Check className="h-4 w-4 text-accent" strokeWidth={2.5} aria-hidden="true" />}
                </button>
              ))}
            </div>
            {newEmail && (
              <div className="mt-2 text-xs text-muted">Selected: <span className="font-semibold text-ink">{newEmail}</span></div>
            )}
            <div className="mt-1 text-xs text-muted">Only existing platform users can be reached.</div>
          </div>
          {error && <div className="rounded-xl bg-badbg px-3 py-2 text-sm text-bad">{error}</div>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setNewChat(false)}>Cancel</button>
            <button className="btn-primary" disabled={startChat.isPending || !newEmail}>Start chat</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
