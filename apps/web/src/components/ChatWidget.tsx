import { FormEvent, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { api } from '../api';
import { Lock, MessageSquare, Paperclip, Send, Smile, X } from "lucide-react";

interface Msg { role: 'user' | 'assistant'; content: string }

const GREETING: Msg = {
  role: 'assistant',
  content: 'Hello, I\'m ALIC — your AI liquidity concierge. Ask me about overnight yields, @moneymarket, @USBonds, or how to automate your sweeps. How can I help your cash work harder today?',
};

// Inline @tags → in-app destinations
const TAG_ROUTES: Record<string, string> = {
  '@moneymarket': '/app/portfolios',
  '@USBonds': '/app/portfolios',
  '@shorttermcredit': '/app/portfolios',
  '@treasurysweep': '/app/portfolios',
  '@sweeprules': '/app/rules',
  '@wallets': '/app/wallets',
  '@aiinsights': '/app/insights',
  '@bankconnections': '/app/banks',
};

const TAG_PATTERN = new RegExp(`(${Object.keys(TAG_ROUTES).join('|')})`, 'g');

function Linkified({ text, onNavigate }: { text: string; onNavigate: (to: string) => void }) {
  const parts = text.split(TAG_PATTERN);
  return (
    <>
      {parts.map((part, i) => {
        const route = TAG_ROUTES[part];
        if (route) {
          return (
            <button
              key={i}
              onClick={() => onNavigate(route)}
              className="mx-0.5 inline-flex items-center rounded-full bg-accent/10 px-2 py-0.5 text-[13px] font-semibold text-accent transition hover:bg-accent/20"
            >
              {part}
            </button>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}

export default function ChatWidget() {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<Msg[]>([GREETING]);
  const [engine, setEngine] = useState<'gemini' | 'local' | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, open]);

  const send = useMutation({
    mutationFn: (history: Msg[]) => api.post<{ reply: string; engine: 'gemini' | 'local' }>('/chat', { messages: history }),
    onSuccess: data => {
      setEngine(data.engine);
      setMessages(m => [...m, { role: 'assistant', content: data.reply }]);
    },
    onError: () => {
      setMessages(m => [...m, { role: 'assistant', content: 'Apologies — I lost that connection. Please try again.' }]);
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || send.isPending) return;
    const next = [...messages, { role: 'user' as const, content: text }];
    setMessages(next);
    setInput('');
    send.mutate(next);
  };

  const suggestions = ['Best yield right now?', 'How do sweep rules work?', 'Where can I see forecasts?'];

  return (
    <>
      {/* Floating launcher */}
      <button
        onClick={() => setOpen(o => !o)}
        className="fixed bottom-20 right-5 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-accent text-white shadow-lg shadow-accent/30 transition hover:scale-105 md:bottom-6"
        aria-label="Open ALIC chat"
      >
        {open ? <X className="h-5 w-5" aria-hidden="true" /> : <MessageSquare className="h-5 w-5" aria-hidden="true" />}
        {!open && <span className="absolute -right-0.5 -top-0.5 h-3.5 w-3.5 rounded-full border-2 border-bg bg-accent2" />}
      </button>

      {/* Chat panel */}
      {open && (
        <div className="fixed bottom-36 right-5 z-40 flex h-[30rem] w-[22rem] flex-col overflow-hidden rounded-[10px] border border-border bg-surface shadow-2xl md:bottom-24">
          {/* Header */}
          <div className="border-b border-border bg-raised/60 px-4 py-3">
            <div className="text-[13px] font-extrabold tracking-wide">ALIC <span className="text-muted">//</span> AI LIQUIDITY CONCIERGE</div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-accent">
              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
              Ready to serve · online
              {engine && <span className="ml-1 text-muted">· {engine === 'gemini' ? 'Gemini 3 Flash' : 'local engine'}</span>}
            </div>
          </div>

          {/* Messages */}
          <div className="flex-1 space-y-3 overflow-y-auto p-4">
            {messages.map((m, i) => (
              <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                    m.role === 'user'
                      ? 'rounded-br-md bg-accent text-white'
                      : 'rounded-bl-md bg-raised text-text'
                  }`}
                >
                  {m.role === 'assistant'
                    ? <Linkified text={m.content} onNavigate={to => { setOpen(false); navigate(to); }} />
                    : m.content}
                </div>
              </div>
            ))}
            {send.isPending && (
              <div className="flex justify-start">
                <div className="rounded-2xl rounded-bl-md bg-raised px-4 py-3">
                  <span className="flex gap-1">
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted" style={{ animationDelay: '0ms' }} />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted" style={{ animationDelay: '150ms' }} />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted" style={{ animationDelay: '300ms' }} />
                  </span>
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {/* Suggestions */}
          {messages.length <= 1 && (
            <div className="flex flex-wrap gap-1.5 px-4 pb-2">
              {suggestions.map(s => (
                <button
                  key={s}
                  onClick={() => { const next = [...messages, { role: 'user' as const, content: s }]; setMessages(next); send.mutate(next); }}
                  className="rounded-full border border-border px-2.5 py-1 text-[11px] text-muted transition hover:border-accent/50 hover:text-accent"
                >
                  {s}
                </button>
              ))}
            </div>
          )}

          {/* Input */}
          <form onSubmit={submit} className="flex gap-2 border-t border-border p-3">
            <input
              className="input flex-1 !py-2 text-sm"
              placeholder="Ask about liquidity services…"
              value={input}
              onChange={e => setInput(e.target.value)}
            />
            <button className="btn-primary !px-3 !py-2" disabled={send.isPending || !input.trim()} aria-label="Send"><Send className="h-4 w-4" aria-hidden="true" /></button>
          </form>
        </div>
      )}
    </>
  );
}
