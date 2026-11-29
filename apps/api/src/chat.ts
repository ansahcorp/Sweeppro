// ALIC — AI Liquidity Concierge
// Powered by Gemini 2.0 Flash when GEMINI_API_KEY is configured; otherwise a
// keyword-driven concierge keeps the same conversation contract.

import { brandName } from './store.js';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

// Service catalog ALIC may reference with inline @tags (clickable in the web UI)
export const SERVICE_TAGS: Record<string, string> = {
  '@moneymarket': 'Liquid Alpha MMF — money market, 5.1% APY, overnight liquidity',
  '@USBonds': 'Sovereign Bond Ladder — US Treasuries & Gilts, 6.2% APY, 7-day liquidity',
  '@shorttermcredit': 'Short Duration Credit — A-rated CP & FRNs, 6.8% APY, 3-day liquidity',
  '@treasurysweep': 'Overnight Treasury Sweep — ON repo & T-bills, 4.7% APY, next-day liquidity',
  '@sweeprules': 'Sweep Rules — automate thresholds, schedules, and buffers',
  '@wallets': 'Wallets — send, receive, convert, and escrow in multiple currencies',
  '@aiinsights': 'AI Insights — cash-flow forecasting and strategy optimization',
  '@bankconnections': 'Bank Connections — link accounts via Plaid, Salt Edge, or Mono',
  '@repo': 'Repo Trading — institutional overnight & term repo across BNY/Clearstream/DTCC venues',
  '@monitor': 'Monitor — real-time sweep lifecycle, in-flight transactions, market snapshot',
  '@escrow': 'Escrow — lock funds against milestones or vendor contracts',
  '@reports': 'Reports — 13-week cash-flow, tax exports, compliance packs',
  '@approvals': 'Approvals — maker/checker dual authorization for large transfers',
  '@integrations': 'Integrations — accounting sync (QuickBooks/Xero/Sage), messaging, KYC',
};

// Deep reach: every @tag resolves to the SPA route the live widget opens when
// clicked — ALIC advice is one tap from action, not a dead reference.
export const SERVICE_TAG_ROUTES: Record<string, string> = {
  '@moneymarket': '/app/portfolios',
  '@USBonds': '/app/portfolios',
  '@shorttermcredit': '/app/portfolios',
  '@treasurysweep': '/app/portfolios',
  '@sweeprules': '/app/rules',
  '@wallets': '/app/wallets',
  '@aiinsights': '/app/monitor',
  '@bankconnections': '/app/banks',
  '@repo': '/app/repo',
  '@monitor': '/app/monitor',
  '@escrow': '/app/wallets',
  '@reports': '/app/reports',
  '@approvals': '/app/approvals',
  '@integrations': '/app/integrations',
};

export const ALIC_SYSTEM_PROMPT = `You are ALIC (AI Liquidity Concierge) for ${brandName()}, an engine-powered overnight bank sweep platform.
You help corporate treasurers, CFOs, and high-net-worth individuals browse liquidity services like a personal investment advisor.

Style rules:
- Conversational, warm but professional. Be concise: 2-5 short sentences per reply.
- NEVER list services as cards or bullet menus. Just write natural prose.
- When you mention a service or product, embed its tag inline in the text, e.g. "you might like @moneymarket for overnight liquidity" or "@USBonds could add yield if you can lock funds for a week". The tags render as clickable links for the user.
- Available tags and what they mean: ${Object.entries(SERVICE_TAGS).map(([t, d]) => `${t} (${d})`).join('; ')}
- Use tags at most 2-3 per reply and only when relevant.
- If asked something outside liquidity/sweeps/investing, gently steer back to optimizing their cash.`;

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
}

export async function alicReply(history: ChatMessage[]): Promise<{ reply: string; engine: 'gemini' | 'local' }> {
  const key = process.env.GEMINI_API_KEY;
  if (key) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${key}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: ALIC_SYSTEM_PROMPT }] },
            contents: history.map(m => ({
              role: m.role === 'assistant' ? 'model' : 'user',
              parts: [{ text: m.content }],
            })),
            generationConfig: { temperature: 0.7, maxOutputTokens: 300 },
          }),
        },
      );
      if (res.ok) {
        const json = await res.json() as GeminiResponse;
        const text = json.candidates?.[0]?.content?.parts?.map(p => p.text).join('')?.trim();
        if (text) return { reply: text, engine: 'gemini' };
      }
    } catch { /* fall through to local engine */ }
  }
  return { reply: localReply(history), engine: 'local' };
}

// ---- Local concierge (no API key) ----
function localReply(history: ChatMessage[]): string {
  const last = [...history].reverse().find(m => m.role === 'user')?.content.toLowerCase() ?? '';
  const has = (...words: string[]) => words.some(w => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(last));

  if (has('hi', 'hello', 'hey', 'good morning', 'good afternoon')) {
    return `Hello! I'm ALIC, your liquidity concierge. I can help you pick portfolios, set up automated sweeps, or forecast your cash flow. What are we optimizing today — yield, liquidity, or both?`;
  }
  if (has('money market', 'mmf', 'safe', 'conservative', 'overnight', 'liquid')) {
    return `For maximum safety with next-day access, @moneymarket is our flagship — 5.1% APY on T-bills and commercial paper, and funds return by 06:00. If you can stretch to a week, @USBonds lifts you to 6.2%. Shall I explain how thresholds work?`;
  }
  if (has('bond', 'treasury', 'gilts', 'yield', 'highest', 'best return', 'apy')) {
    return `The highest current yield is @shorttermcredit at 6.8% APY with 3-day liquidity. For a bit more safety, @USBonds offers 6.2% over a 7-day window. Both pair nicely with an overnight core in @treasurysweep.`;
  }
  if (has('sweep', 'rule', 'threshold', 'automat', 'schedule')) {
    return `With @sweeprules you set a threshold and schedule once — every evening we sweep whatever exceeds it into your chosen portfolio and return it with interest by morning. Want a conservative starting threshold? I'd suggest one week of operating expenses.`;
  }
  if (has('wallet', 'send', 'receive', 'convert', 'escrow', 'currency', 'fx')) {
    return `You can handle all of that in @wallets — send, receive, convert with a 2% FX spread, and lock funds in escrow for vendor contracts. Swept proceeds also settle there each morning.`;
  }
  if (has('forecast', 'predict', 'cash flow', 'insight', 'ai', 'ml', 'optimiz')) {
    return `Our engine projects your balances up to 90 days out — see it live in @aiinsights. It also scores your current rules and suggests threshold changes; most users pick up an extra 1-2% annualized that way.`;
  }
  if (has('bank', 'plaid', 'mono', 'salt', 'connect', 'link')) {
    return `Connecting a bank takes about two minutes — head to @bankconnections and pick Plaid (US), Salt Edge (Europe/UK), or Mono (Africa). Once linked, your accounts become sweep sources automatically.`;
  }
  if (has('help', 'what can you', 'who are you', 'alic')) {
    return `I'm ALIC, your AI liquidity concierge. Ask me about portfolios like @moneymarket or @USBonds, automation via @sweeprules, or forecasting in @aiinsights — I'll point you to the right place.`;
  }
  if (has('weekend', 'holiday', 'friday')) {
    return `Weekend sweeps are controlled by platform settings — when disabled, Friday's excess sweeps Monday morning. If large deposits land on Fridays, @moneymarket is ideal since it returns next business day. Check eligibility in @sweeprules.`;
  }
  if (has('repo', 'overnight repo', 'institutional', 'counterparty', 'bnv', 'clearstream', 'dtcc')) {
    return `For institutional-size balances, @repo gets you tri-party and GCF overnight plus term repo across BNY, Clearstream, TMX and DTCC-FICC venues — SOFR/CORRA-anchored pricing, hash-chained ledgers, auto-rollover at maturity. Open the live market snapshot in @monitor to compare against your sweep APY.`;
  }
  if (has('escrow', 'hold', 'milestone', 'vendor')) {
    return `Escrow lives in @escrow — lock funds against milestones (released one at a time), dispute a hold without losing the funds, or set an expiry that auto-refunds. Works for vendor contracts and marketplace payouts alike.`;
  }
  if (has('approve', 'approval', 'dual', 'maker', 'checker', 'large payment')) {
    return `Large transfers above your threshold route through @approvals — two sets of eyes (maker/checker) on anything big. You queue the request, an approver signs off, then it executes with the same balance math as a direct send. No bypass path.`;
  }
  if (has('report', 'accountant', 'audit', 'tax', 'csv')) {
    return `Everything your accountant needs is in @reports — 13-week cash-flow by account (JSON or CSV), tax exports per year, compliance packs. Data comes straight from the ledger, not snapshots.`;
  }
  if (has('maintenance', 'down', 'pause')) {
    return `If the platform is in a maintenance window, money movement pauses but your balances keep earning and returns land on schedule — the window is announced ahead of time. You can always view balances and reports meanwhile.`;
  }
  return `Happy to help with that. For earning on idle cash, start with @moneymarket for safety or @shorttermcredit for maximum yield — and once you're set, @sweeprules automates the whole cycle overnight. What would you like to explore?`;
}
