import { ReactNode } from 'react';

// ── Minimal safe markdown renderer ───────────────────────────────────────────
// Renders a constrained subset of markdown to React nodes — NEVER raw HTML —
// so admin-authored legal text can't inject script/HTML. Supports:
//   ## / ### headings, paragraphs, - bullets, 1. numbered lists, > quotes,
//   --- rules, **bold**, *italic*, `code`, and [text](https://…) links
//   (https only). Unknown lines fall through as plain text.

/** Inline spans: bold, italic, code and https links — output is escaped text
 *  in real nodes, never an HTML parser input. */
function inlineSpans(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  // token pattern: code > link > bold > italic
  const re = /(`[^`]+`)|(\[([^\]]+)\]\((https:\/\/[^\s)]+)\))|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    i += 1;
    const k = `${keyPrefix}-${i}`;
    if (m[1]) out.push(<code key={k} className="rounded bg-raised px-1 py-0.5 text-[0.9em]">{m[1].slice(1, -1)}</code>);
    else if (m[2]) out.push(<a key={k} href={m[4]} target="_blank" rel="noopener noreferrer" className="text-accent underline">{m[3]}</a>);
    else if (m[5]) out.push(<strong key={k} className="font-semibold text-text">{m[5].slice(2, -2)}</strong>);
    else if (m[6]) out.push(<em key={k}>{m[6].slice(1, -1)}</em>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Block-level parse → nodes. */
export function markdownToNodes(src: string): ReactNode {
  const lines = (src ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let quote: string[] = [];
  let key = 0;

  const flushPara = () => {
    if (para.length) {
      key += 1;
      blocks.push(<p key={`p${key}`} className="leading-relaxed text-muted">{inlineSpans(para.join(' '), `p${key}`)}</p>);
      para = [];
    }
  };
  const flushList = () => {
    if (list) {
      key += 1;
      const items = list.items.map((it, j) => <li key={j}>{inlineSpans(it, `l${key}-${j}`)}</li>);
      blocks.push(list.ordered
        ? <ol key={`ol${key}`} className="ml-6 list-decimal space-y-2 text-muted">{items}</ol>
        : <ul key={`ul${key}`} className="ml-6 list-disc space-y-2 text-muted">{items}</ul>);
      list = null;
    }
  };
  const flushQuote = () => {
    if (quote.length) {
      key += 1;
      blocks.push(<blockquote key={`q${key}`} className="border-l-2 border-accent/40 pl-4 italic text-muted">{inlineSpans(quote.join(' '), `q${key}`)}</blockquote>);
      quote = [];
    }
  };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^\s*$/.test(line)) { flushAll(); continue; }
    const h2 = /^##\s+(.*)$/.exec(line);
    const h3 = /^###\s+(.*)$/.exec(line);
    const bullet = /^[-•]\s+(.*)$/.exec(line);
    const ordered = /^\d+(?:[.)])\s+(.*)$/.exec(line);
    const q = /^>\s?(.*)$/.exec(line);
    const rule = /^---+$/.test(line);
    if (h2) { flushAll(); key += 1; blocks.push(<h3 key={`h2${key}`} className="text-lg font-bold">{inlineSpans(h2[1], `h2${key}`)}</h3>); continue; }
    if (h3) { flushAll(); key += 1; blocks.push(<h4 key={`h3${key}`} className="font-semibold">{inlineSpans(h3[1], `h3${key}`)}</h4>); continue; }
    if (rule) { flushAll(); key += 1; blocks.push(<hr key={`hr${key}`} className="border-border" />); continue; }
    if (bullet) { flushPara(); flushQuote(); if (list && !list.ordered) list.items.push(bullet[1]); else { flushList(); list = { ordered: false, items: [bullet[1]] }; } continue; }
    if (ordered) { flushPara(); flushQuote(); if (list && list.ordered) list.items.push(ordered[1]); else { flushList(); list = { ordered: true, items: [ordered[1]] }; } continue; }
    if (q) { flushPara(); flushList(); quote.push(q[1]); continue; }
    flushList(); flushQuote(); para.push(line.trim());
  }
  flushAll();
  return <div className="space-y-4">{blocks}</div>;
}
