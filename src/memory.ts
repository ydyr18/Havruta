// Long-term memory about the learner, kept on the device (localStorage).
// The agent writes to it through tool calls; it is injected into the next lesson's prompt.

export type ReadingLength = 'short' | 'medium' | 'long';

export interface LessonLog {
  date: string;
  daf: string;
  minutes: number;
  summary: string;
}

export interface LearnerProfile {
  readingLength: ReadingLength;
  /** Free-form things the agent learned about the learner. */
  notes: string[];
  lessons: LessonLog[];
}

const KEY = 'havruta.profile';
const MAX_NOTES = 40;
const MAX_LESSONS = 10;

export function loadProfile(): LearnerProfile {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (p) return { readingLength: 'short', notes: [], lessons: [], ...p };
  } catch {
    /* ignore */
  }
  return { readingLength: 'short', notes: [], lessons: [] };
}

function save(p: LearnerProfile) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

export function setReadingLength(level: string) {
  if (level !== 'short' && level !== 'medium' && level !== 'long') return;
  const p = loadProfile();
  p.readingLength = level;
  save(p);
}

export function addNote(note: string) {
  const n = note.trim();
  if (!n) return;
  const p = loadProfile();
  p.notes = p.notes.filter((x) => x !== n);
  p.notes.push(n);
  if (p.notes.length > MAX_NOTES) p.notes = p.notes.slice(-MAX_NOTES);
  save(p);
}

export function addLesson(log: LessonLog) {
  const p = loadProfile();
  p.lessons.push(log);
  if (p.lessons.length > MAX_LESSONS) p.lessons = p.lessons.slice(-MAX_LESSONS);
  save(p);
}

export function resetProfile() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

const LENGTH_HE: Record<ReadingLength, string> = {
  short: 'קצר: משפט או שניים של גמרא, ואז הסבר ועצירה.',
  medium: 'בינוני: קטע שלם של כמה שורות, עד סוף טענה או קושיה ותירוץ, ואז הסבר תמציתי.',
  long: 'ארוך: קטעים גדולים ברצף, למשל משנה שלמה או חלק גדול מהסוגיה, עם תרגום והסבר תמציתי תוך כדי, ועצירה רק בנקודות מעבר טבעיות.',
};

/** Prompt section describing what we know about the learner. */
export function profileToPrompt(p: LearnerProfile): string {
  const lines: string[] = [];
  lines.push(`אורך קריאה מועדף כרגע: ${LENGTH_HE[p.readingLength]}`);
  if (p.lessons.length === 0) {
    lines.push('זה השיעור הראשון שלכם. התחל זהיר וקצר, ותלמד את החבר תוך כדי.');
  } else {
    lines.push(`למדתם ביחד כבר ${p.lessons.length} פעמים. אתם מכירים: דבר אליו כמו לחבר ותיק, לא כמו בפגישה ראשונה.`);
  }
  if (p.notes.length) {
    lines.push('דברים שלמדת על החבר בשיעורים קודמים:');
    for (const n of p.notes) lines.push(`- ${n}`);
  }
  const recent = p.lessons.slice(-3);
  if (recent.length) {
    lines.push('שיעורים אחרונים:');
    for (const l of recent) lines.push(`- ${l.date.slice(0, 10)}, ${l.daf}, ${l.minutes} דקות: ${l.summary}`);
    const last = recent[recent.length - 1];
    const days = Math.floor((Date.now() - new Date(last.date).getTime()) / 86_400_000);
    if (days >= 2) lines.push(`השיעור האחרון היה לפני ${days} ימים. אפשר להזכיר את זה בעדינות, בלי נזיפה.`);
  }
  return lines.join('\n');
}
