// Rules-based AML / sanctions / PEP / adverse-media screening for onboarding.
// No external API keys required — the watchlists below are configurable
// excerpt-style rosters (OFAC SDN style, UN SC style, EU style, PEP roster,
// adverse-media keyword set, FATF high-risk jurisdictions). Production
// deployments should extend WATCHLISTS with the full consolidated lists.
//
// Matching is deliberately fuzzy-but-conservative: normalized exact matches
// are 'match', token-overlap near-matches are 'possible' (still surfaced to
// compliance, never silently dropped).

import type {
  OnboardingScreening, OnboardingScreeningHit, ScreeningListId,
} from '@sweeppro/shared';

// ── Watchlists (excerpt rosters — extend freely) ────────────────────────────

interface WatchlistEntry { name: string; detail?: string }

const OFAC_SDN: WatchlistEntry[] = [
  { name: 'Osama bin Laden' }, { name: 'Ayman al-Zawahiri' },
  { name: 'Abu Bakr al-Baghdadi' }, { name: 'Qasem Soleimani' },
  { name: 'Nicolas Maduro' }, { name: 'Alexander Lukashenko' },
  { name: 'Vladimir Putin' }, { name: 'Kim Jong Un' },
  { name: 'Bashar al-Assad' }, { name: 'Ali Khamenei' },
  { name: 'Mullah Haibatullah Akhundzada' }, { name: 'Abu Mohammad al-Golani' },
  { name: 'Sberbank' }, { name: 'VTB Bank' }, { name: 'Rosneft' },
  { name: 'Gazprom Neft' }, { name: 'Lukoil' }, { name: 'Alrosa' },
  { name: 'Central Bank of Venezuela' }, { name: 'Bank Melli Iran' },
  { name: 'National Iranian Oil Company' }, { name: 'Hizballah' },
  { name: 'Hamas' }, { name: 'Palestinian Islamic Jihad' },
  { name: 'Islamic Revolutionary Guard Corps' }, { name: 'Wagner Group' },
];

const UN_SC_SANCTIONS: WatchlistEntry[] = [
  { name: 'Al Shabaab' }, { name: 'Boko Haram' }, { name: 'Hezbollah' },
  { name: 'Islamic State in Iraq and the Levant' }, { name: 'ISIL' },
  { name: 'Jemaah Islamiyah' }, { name: 'Haqqani Network' },
  { name: 'Taliban' }, { name: 'Al-Qaida' }, { name: 'Al-Qaida in the Arabian Peninsula' },
  { name: 'Boko Haram faction' }, { name: 'Ansar Allah' }, { name: 'Houthi movement' },
];

const EU_SANCTIONS: WatchlistEntry[] = [
  { name: 'Vladimir Putin' }, { name: 'Sergei Lavrov' }, { name: 'Dmitry Peskov' },
  { name: 'Ramzan Kadyrov' }, { name: 'Yevgeny Prigozhin' },
  { name: 'Nicolás Maduro' }, { name: 'Delcy Rodriguez' },
  { name: 'Alexander Lukashenko' }, { name: 'Viktor Lukashenko' },
  { name: 'Daniel Ortega' }, { name: 'Rosneft' }, { name: 'Novatek' },
  { name: 'Tatarstan Bank' }, { name: 'Sovcombank' },
];

const PEP_ROSTER: WatchlistEntry[] = [
  { name: 'Vladimir Putin', detail: 'Head of state — Russian Federation' },
  { name: 'Recep Tayyip Erdogan', detail: 'President — Türkiye' },
  { name: 'Narendra Modi', detail: 'Prime Minister — India' },
  { name: 'Xi Jinping', detail: 'President — China' },
  { name: 'Volodymyr Zelenskyy', detail: 'President — Ukraine' },
  { name: 'Joe Biden', detail: 'Former President — United States' },
  { name: 'Emmanuel Macron', detail: 'President — France' },
  { name: 'King Charles III', detail: 'Head of state — United Kingdom' },
  { name: 'Mohammed bin Salman', detail: 'Crown Prince — Saudi Arabia' },
  { name: 'Cyril Ramaphosa', detail: 'President — South Africa' },
  { name: 'Anthony Albanese', detail: 'Prime Minister — Australia' },
  { name: 'Olaf Scholz', detail: 'Chancellor — Germany' },
  { name: 'Giorgia Meloni', detail: 'Prime Minister — Italy' },
  { name: 'Sheikh Mohammed bin Rashid Al Maktoum', detail: 'Ruler — Dubai / UAE' },
];

/** Adverse-media keyword set — scanned over declared business text
 *  (industry, source of funds, structure, jurisdictions). */
const ADVERSE_MEDIA_KEYWORDS = [
  'sanctions evasion', 'money laundering', 'terrorist financing',
  'terror financing', 'drug trafficking', 'human trafficking',
  'arms trafficking', 'wildlife trafficking', 'corruption',
  'bribery', 'fraud', 'ponzi', 'tax evasion', 'shell company',
  'offshore haven', 'piracy', 'ransomware', 'darknet', 'dark web',
  'unlicensed money service', 'hawala', 'embezzlement',
];

/** FATF-style high-risk jurisdictions (mirrors the prescreen lists in
 *  index.ts — kept here so the screening record is self-contained). */
const FATF_BLACKLIST = ['iran', 'north korea', 'myanmar'];
const FATF_GREYLIST = [
  'algeria', 'angola', 'bulgaria', 'cameroon', 'cote d ivoire',
  'democratic republic of congo', 'haiti', 'kenya', 'lebanon',
  'monaco', 'mozambique', 'namibia', 'nigeria', 'philippines',
  'south africa', 'south sudan', 'tanzania', 'venezuela', 'vietnam', 'yemen',
];

const LIST_LABELS: Record<ScreeningListId, string> = {
  ofac_sdn: 'OFAC SDN (excerpt)',
  un_sc_sanctions: 'UN Security Council (excerpt)',
  eu_sanctions: 'EU Consolidated (excerpt)',
  peps: 'PEP roster (excerpt)',
  adverse_media: 'Adverse media keywords',
  fatf_high_risk: 'FATF high-risk jurisdictions',
};

// ── Matching ────────────────────────────────────────────────────────────────

/** Normalize for comparison: lowercase, strip diacritics, collapse to
 *  alphanumeric tokens. */
export function normalizeForScreening(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function tokens(value: string): Set<string> {
  return new Set(normalizeForScreening(value).split(' ').filter(Boolean));
}

/** Fuzzy score 0..1 between a screened name and a watchlist entry.
 *  Exact normalized equality = 1. Otherwise token overlap, requiring at
 *  least 2 query tokens for fuzzy matching (single-token names only match
 *  exactly — avoids "Maduro" hitting every "Maduro Garcia"). */
export function nameMatchScore(query: string, entry: string): number {
  const q = normalizeForScreening(query);
  const e = normalizeForScreening(entry);
  if (!q || !e) return 0;
  if (q === e) return 1;
  const qt = [...tokens(query)];
  const et = tokens(entry);
  if (qt.length < 2) return 0;
  const inter = qt.filter(t => et.has(t)).length;
  if (inter === 0) return 0;
  const overlap = inter / Math.min(qt.length, et.size);
  const containment = inter / Math.max(qt.length, et.size);
  const jaccard = inter / (qt.length + et.size - inter);
  // Containment catches "Vladimir Putin" vs "Putin, Vladimir" reorderings and
  // middle-name variants; jaccard keeps it honest for partial matches.
  return Math.max(overlap * 0.9, containment * 0.85, jaccard);
}

const MATCH_THRESHOLD = 0.85;
const POSSIBLE_THRESHOLD = 0.6;

interface NameList { list: ScreeningListId; entries: WatchlistEntry[] }

const NAME_LISTS: NameList[] = [
  { list: 'ofac_sdn', entries: OFAC_SDN },
  { list: 'un_sc_sanctions', entries: UN_SC_SANCTIONS },
  { list: 'eu_sanctions', entries: EU_SANCTIONS },
  { list: 'peps', entries: PEP_ROSTER },
];

export interface ScreenSubject { name: string; role: string }
export interface ScreenContext {
  country?: string;
  /** Free text: industry, source of funds, structure, jurisdictions… */
  extraText?: string;
}

function screenName(subject: ScreenSubject): OnboardingScreeningHit[] {
  const hits: OnboardingScreeningHit[] = [];
  for (const { list, entries } of NAME_LISTS) {
    let best: { entry: WatchlistEntry; score: number } | null = null;
    for (const entry of entries) {
      const score = nameMatchScore(subject.name, entry.name);
      if (score >= POSSIBLE_THRESHOLD && (!best || score > best.score)) best = { entry, score };
    }
    if (best) {
      const decision = best.score >= MATCH_THRESHOLD ? 'match' : 'possible';
      hits.push({
        list, listLabel: LIST_LABELS[list],
        subject: subject.name, subjectRole: subject.role,
        matchedEntry: best.entry.name, score: Math.round(best.score * 100) / 100,
        decision,
        detail: decision === 'match'
          ? `Exact/near-exact match on ${LIST_LABELS[list]} — compliance review required`
          : `Partial name match on ${LIST_LABELS[list]} (${Math.round(best.score * 100)}%) — false-positive check required`,
      });
    }
  }
  return hits;
}

function screenCountry(country: string | undefined): OnboardingScreeningHit[] {
  if (!country) return [];
  const c = normalizeForScreening(country);
  const hits: OnboardingScreeningHit[] = [];
  const check = (list: 'fatf_high_risk', entries: string[], label: string) => {
    for (const j of entries) {
      if (c === j || c.includes(j) || j.includes(c)) {
        hits.push({
          list, listLabel: LIST_LABELS[list],
          subject: country, subjectRole: 'jurisdiction',
          matchedEntry: j, score: 1, decision: 'match',
          detail: `${label}: ${j} — enhanced scrutiny / possible prohibition applies`,
        });
        return;
      }
    }
  };
  check('fatf_high_risk', FATF_BLACKLIST, 'FATF blacklist');
  if (!hits.length) check('fatf_high_risk', FATF_GREYLIST, 'FATF grey list');
  return hits;
}

function screenText(extraText: string | undefined): OnboardingScreeningHit[] {
  if (!extraText) return [];
  const haystack = ` ${normalizeForScreening(extraText)} `;
  const hits: OnboardingScreeningHit[] = [];
  const seen = new Set<string>();
  for (const kw of ADVERSE_MEDIA_KEYWORDS) {
    const needle = ` ${kw} `;
    if (haystack.includes(needle) && !seen.has(kw)) {
      seen.add(kw);
      hits.push({
        list: 'adverse_media', listLabel: LIST_LABELS.adverse_media,
        subject: extraText.slice(0, 120), subjectRole: 'declared text',
        matchedEntry: kw, score: 1, decision: 'match',
        detail: `Declared profile references adverse-media indicator "${kw}"`,
      });
    }
  }
  return hits;
}

/** Run the full rules-based screen. Deterministic — safe to re-run any time. */
export function screenOnboardingSubjects(
  subjects: ScreenSubject[],
  ctx: ScreenContext = {},
): OnboardingScreening {
  const hits: OnboardingScreeningHit[] = [];
  for (const s of subjects) {
    const name = (s.name ?? '').trim();
    if (name.length >= 3) hits.push(...screenName({ name, role: s.role }));
  }
  hits.push(...screenCountry(ctx.country));
  hits.push(...screenText(ctx.extraText));
  const listsChecked = [...new Set<ScreeningListId>([
    ...NAME_LISTS.map(l => l.list), 'fatf_high_risk', 'adverse_media',
  ])];
  return {
    engine: 'rules',
    screenedAt: new Date().toISOString(),
    subjects: subjects.filter(s => (s.name ?? '').trim().length >= 3).map(s => ({ name: s.name.trim(), role: s.role })),
    listsChecked,
    hits,
    clear: hits.length === 0,
  };
}

/** Convenience: hits that MUST drive EDD (sanctions/PEP/adverse 'match'). */
export function screeningRequiresEdd(screening: OnboardingScreening | undefined): boolean {
  if (!screening) return false;
  return screening.hits.some(h =>
    h.decision === 'match' && (h.list === 'ofac_sdn' || h.list === 'un_sc_sanctions' || h.list === 'eu_sanctions' || h.list === 'peps'));
}

/** True when any sanctions-list (not PEP/adverse/FATF) hit exists. */
export function hasSanctionsHit(screening: OnboardingScreening | undefined): boolean {
  if (!screening) return false;
  return screening.hits.some(h =>
    h.decision === 'match' && (h.list === 'ofac_sdn' || h.list === 'un_sc_sanctions' || h.list === 'eu_sanctions'));
}
