import { CONFIG } from './config';

const BASE = 'https://www.sefaria.org';

export interface Segment {
  /** e.g. "15a:3" */
  id: string;
  /** Part of a mishnah (from "מתני׳" until "גמ׳") or of the gemara. */
  kind: 'mishnah' | 'gemara';
  gemara: string;
  steinsaltz: string;
  rashi: string[];
  tosafot: string[];
}

export interface Daf {
  /** e.g. "Arakhin 15" */
  ref: string;
  /** e.g. "ערכין ט״ו" */
  heRef: string;
  segments: Segment[];
}

interface V3Version {
  versionTitle: string;
  text: unknown;
}
interface V3Response {
  versions?: V3Version[];
  error?: string;
}

export async function fetchTodayDafRef(): Promise<{ ref: string; heRef: string }> {
  const res = await fetch(`${BASE}/api/calendars`);
  if (!res.ok) throw new Error(`Sefaria calendars: HTTP ${res.status}`);
  const data = await res.json();
  const item = (data.calendar_items as any[]).find((i) => i.title?.en === 'Daf Yomi');
  if (!item) throw new Error('Daf Yomi not found in Sefaria calendar');
  return { ref: item.ref, heRef: item.displayValue?.he ?? item.ref };
}

async function v3(ref: string, version: string): Promise<unknown | null> {
  const url = `${BASE}/api/v3/texts/${encodeURIComponent(ref)}?version=${encodeURIComponent(version)}`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const data = (await res.json()) as V3Response;
  const v = data.versions?.[0];
  return v ? v.text : null;
}

export function stripHtml(s: string): string {
  return s
    .replace(/<sup[^>]*>.*?<\/sup>/g, '')
    .replace(/<i class="footnote">.*?<\/i>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

const NIQQUD = /[\u0591-\u05C7]/g;

function commentsAt(arr: unknown[], i: number): string[] {
  const x = arr[i];
  return (Array.isArray(x) ? (x as string[]) : x ? [String(x)] : []).map((r) => stripHtml(String(r))).filter(Boolean);
}

/** Mishnah/gemara state carried across amudim (a mishnah can start on the previous amud). */
let carryKind: 'mishnah' | 'gemara' = 'gemara';

async function fetchAmud(tractate: string, amud: string, withTosafot: boolean): Promise<Segment[]> {
  const ref = `${tractate} ${amud}`;
  const [gemara, steinsaltz, rashi, tosafot] = await Promise.all([
    v3(ref, `hebrew|${CONFIG.sefaria.gemaraVersion}`),
    v3(`Steinsaltz on ${ref}`, 'hebrew'),
    v3(`Rashi on ${ref}`, 'hebrew'),
    withTosafot ? v3(`Tosafot on ${ref}`, 'hebrew') : Promise.resolve(null),
  ]);
  if (!Array.isArray(gemara) || gemara.length === 0) return [];
  const st = Array.isArray(steinsaltz) ? steinsaltz : [];
  const ra = Array.isArray(rashi) ? rashi : [];
  const to = Array.isArray(tosafot) ? tosafot : [];
  return (gemara as string[]).map((g, i) => {
    const text = stripHtml(String(g ?? ''));
    const plain = text.replace(NIQQUD, '');
    if (plain.startsWith('מתני')) carryKind = 'mishnah';
    else if (plain.startsWith('גמ׳') || plain.startsWith("גמ'")) carryKind = 'gemara';
    return {
      id: `${amud}:${i + 1}`,
      kind: carryKind,
      gemara: text,
      steinsaltz: stripHtml(String(st[i] ?? '')),
      rashi: commentsAt(ra, i),
      tosafot: commentsAt(to, i),
    };
  });
}

/** ref like "Arakhin 15" → both amudim (15a, 15b). */
export async function fetchDaf(ref: string, heRef: string, withTosafot = true): Promise<Daf> {
  const m = ref.match(/^(.*)\s(\d+)$/);
  if (!m) throw new Error(`Unexpected daf ref: ${ref}`);
  const [, tractate, num] = m;
  carryKind = 'gemara';
  // Sequential so the mishnah/gemara state carries from amud a to amud b.
  const a = await fetchAmud(tractate, `${num}a`, withTosafot);
  const b = await fetchAmud(tractate, `${num}b`, withTosafot);
  const segments = [...a, ...b];
  if (segments.length === 0) throw new Error(`No text found for ${ref}`);
  return { ref, heRef, segments };
}

/** Render the daf as compact plain text for the system prompt. */
export function dafToPromptText(daf: Daf, opts: { tosafot: boolean }): string {
  return daf.segments
    .map((s) => {
      const amud = s.id.includes('a:') ? 'עמוד א' : 'עמוד ב';
      const parts = [
        `### קטע ${s.id} (${amud}, ${s.kind === 'mishnah' ? 'משנה' : 'גמרא'})`,
        `${s.kind === 'mishnah' ? 'משנה' : 'גמרא'}: ${s.gemara}`,
        s.steinsaltz ? `ביאור שטיינזלץ: ${s.steinsaltz}` : '',
        s.rashi.length ? `רש"י: ${s.rashi.join(' | ')}` : '',
        opts.tosafot && s.tosafot.length ? `תוספות: ${s.tosafot.join(' | ')}` : '',
      ];
      return parts.filter(Boolean).join('\n');
    })
    .join('\n\n');
}
