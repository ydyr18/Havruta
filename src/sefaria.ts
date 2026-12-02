import { CONFIG } from './config';

const BASE = 'https://www.sefaria.org';

export interface Segment {
  /** e.g. "15a:3" */
  id: string;
  gemara: string;
  steinsaltz: string;
  rashi: string[];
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

async function fetchAmud(tractate: string, amud: string): Promise<Segment[]> {
  const ref = `${tractate} ${amud}`;
  const [gemara, steinsaltz, rashi] = await Promise.all([
    v3(ref, `hebrew|${CONFIG.sefaria.gemaraVersion}`),
    v3(`Steinsaltz on ${ref}`, 'hebrew'),
    v3(`Rashi on ${ref}`, 'hebrew'),
  ]);
  if (!Array.isArray(gemara) || gemara.length === 0) return [];
  const st = Array.isArray(steinsaltz) ? steinsaltz : [];
  const ra = Array.isArray(rashi) ? rashi : [];
  return (gemara as string[]).map((g, i) => ({
    id: `${amud}:${i + 1}`,
    gemara: stripHtml(String(g ?? '')),
    steinsaltz: stripHtml(String(st[i] ?? '')),
    rashi: (Array.isArray(ra[i]) ? (ra[i] as string[]) : ra[i] ? [String(ra[i])] : [])
      .map((r) => stripHtml(String(r)))
      .filter(Boolean),
  }));
}

/** ref like "Arakhin 15" → both amudim (15a, 15b). */
export async function fetchDaf(ref: string, heRef: string): Promise<Daf> {
  const m = ref.match(/^(.*)\s(\d+)$/);
  if (!m) throw new Error(`Unexpected daf ref: ${ref}`);
  const [, tractate, num] = m;
  const [a, b] = await Promise.all([fetchAmud(tractate, `${num}a`), fetchAmud(tractate, `${num}b`)]);
  const segments = [...a, ...b];
  if (segments.length === 0) throw new Error(`No text found for ${ref}`);
  return { ref, heRef, segments };
}

/** Render the daf as compact plain text for the system prompt. */
export function dafToPromptText(daf: Daf): string {
  return daf.segments
    .map((s) => {
      const amud = s.id.includes('a:') ? 'עמוד א' : 'עמוד ב';
      const parts = [
        `### קטע ${s.id} (${amud})`,
        `גמרא: ${s.gemara}`,
        s.steinsaltz ? `ביאור שטיינזלץ: ${s.steinsaltz}` : '',
        s.rashi.length ? `רש"י: ${s.rashi.join(' | ')}` : '',
      ];
      return parts.filter(Boolean).join('\n');
    })
    .join('\n\n');
}
