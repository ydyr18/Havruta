import './style.css';
import promptTemplate from '../prompt.md?raw';
import { CONFIG } from './config';
import { fetchTodayDafRef, fetchDaf, dafToPromptText, type Daf } from './sefaria';
import { LiveHavruta } from './live';
import { loadProfile, profileToPrompt, addNote, setReadingLength, addLesson, resetProfile } from './memory';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

const homeEl = $('#home');
const lessonEl = $('#lesson');
const dafEl = $('#daf');
const resumeEl = $('#resume');
const statusEl = $('#status');
const timerEl = $('#timer');
const bigBtn = $<HTMLButtonElement>('#big');
const modelEl = $('#model');
const logEl = $('#log');

modelEl.textContent = `${CONFIG.model} · ${CONFIG.voice}`;

// ---------- progress (localStorage) ----------
interface Progress {
  ref: string;
  heRef: string;
  segment: string;
  date: string;
}
const PKEY = 'havruta.progress';
function loadProgress(): Progress | null {
  try {
    return JSON.parse(localStorage.getItem(PKEY) || 'null');
  } catch {
    return null;
  }
}
function saveProgress(p: Progress) {
  try {
    localStorage.setItem(PKEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

// ---------- load today's daf ----------
let dafPromise: Promise<Daf>;
let todayRef: { ref: string; heRef: string } | null = null;

function loadDaf() {
  dafPromise = (async () => {
    todayRef = await fetchTodayDafRef();
    dafEl.textContent = `הדף היומי: ${todayRef.heRef}`;
    const p = loadProgress();
    if (p && p.ref === todayRef.ref) resumeEl.textContent = `בפעם הקודמת עצרנו בקטע ${p.segment}`;
    return fetchDaf(todayRef.ref, todayRef.heRef);
  })();
  dafPromise.catch((e) => {
    dafEl.textContent = `שגיאה בטעינת הדף: ${e.message}`;
  });
}
loadDaf();

// ---------- memory panel ----------
const memEl = $('#memory');
function renderMemory() {
  const p = loadProfile();
  const len = { short: 'קצר', medium: 'בינוני', long: 'ארוך' }[p.readingLength];
  const items = [`אורך קריאה: ${len}`, `שיעורים: ${p.lessons.length}`, ...p.notes];
  memEl.querySelector('ul')!.innerHTML = '';
  for (const t of items) {
    const li = document.createElement('li');
    li.textContent = t;
    memEl.querySelector('ul')!.appendChild(li);
  }
}
renderMemory();
$('#mem-reset').addEventListener('click', () => {
  if (confirm(`למחוק את כל מה ש${CONFIG.partnerName} זוכר עליך?`)) {
    resetProfile();
    renderMemory();
  }
});

// ---------- prompt ----------
const PACE: Record<number, string> = {
  20: 'יש לנו 20 דקות. בחר סוגיה אחת מרכזית ולמד אותה לעומק, עם "מה אתה אומר?" בקושיות (אלא אם החבר מבקש קצב מהיר). אם יש המשך מפעם קודמת, התחל משם. רש"י רק כשהוא באמת נחוץ להבנה.',
  40: 'יש לנו 40 דקות. כוון לעמוד אחד בערך, או שתי סוגיות, עם רש"י בנקודות החשובות. תוספות רק אם הוא מחדד משהו מרכזי או אם החבר מבקש. אם יש המשך מפעם קודמת, התחל משם.',
  60: 'יש לנו שעה. כוון לדף כולו, שני העמודים, כולל רש"י בנקודות המרכזיות ותוספות אחד או שניים כשהם מחדדים את הסוגיה. שמור על קצב: בערך חצי שעה לכל עמוד. אם יש המשך מפעם קודמת, התחל משם.',
};

function buildPrompt(daf: Daf, minutes: number): string {
  const p = loadProgress();
  const resume =
    p && p.ref === daf.ref
      ? `## המשך מפעם קודמת\nבפעם הקודמת עצרנו בקטע ${p.segment}. בפתיחה הזכר את זה והצע להמשיך משם.`
      : '';
  return promptTemplate
    .replace(/<!--[\s\S]*?-->/g, '')
    .replaceAll('{{NAME}}', CONFIG.partnerName)
    .replaceAll('{{MINUTES}}', String(minutes))
    .replaceAll('{{DAF}}', daf.heRef)
    .replaceAll('{{PACE}}', PACE[minutes] ?? PACE[40])
    .replaceAll('{{RESUME}}', resume)
    .replaceAll('{{PROFILE}}', profileToPrompt(loadProfile()))
    .replaceAll('{{TODAY}}', new Date().toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))
    .replaceAll('{{TEXT}}', dafToPromptText(daf, { tosafot: minutes >= 40 }))
    .trim();
}

// ---------- wake lock ----------
let wakeLock: WakeLockSentinel | null = null;
async function acquireWakeLock() {
  try {
    wakeLock = await navigator.wakeLock?.request('screen');
  } catch (e) {
    console.warn('wake lock failed', e);
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && live) void acquireWakeLock();
});

// ---------- don't lose the lesson to the back button / accidental close ----------
window.addEventListener('popstate', () => {
  if (live) history.pushState({ lesson: true }, ''); // swallow "back" during a lesson
});
window.addEventListener('beforeunload', (e) => {
  if (live) e.preventDefault();
});

// ---------- lesson ----------
let live: LiveHavruta | null = null;
let tick: number | undefined;
let endTimer: number | undefined;
let startedAt = 0;
let stopping = false;
let lastSpeaker: 'user' | 'model' | null = null;
let summarySaved = false;
let lessonInfo: { daf: string; minutes: number } | null = null;

function fmt(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

const STATUS_HE: Record<string, string> = {
  connecting: 'מתחבר…',
  live: 'בשיחה',
  reconnecting: 'מתחבר מחדש…',
  ended: 'השיעור הסתיים',
  error: 'שגיאה',
};

async function startLesson(minutes: number) {
  homeEl.hidden = true;
  lessonEl.hidden = false;
  bigBtn.textContent = 'עצור';
  bigBtn.disabled = true;
  statusEl.textContent = 'טוען את הדף…';
  logEl.textContent = '';
  stopping = false;
  lastSpeaker = null;
  void acquireWakeLock();
  history.pushState({ lesson: true }, '');

  let daf: Daf;
  try {
    daf = await dafPromise;
  } catch (e) {
    statusEl.textContent = `שגיאה בטעינת הדף: ${(e as Error).message}`;
    showHomeButton();
    return;
  }

  summarySaved = false;
  lessonInfo = { daf: daf.heRef, minutes };
  live = new LiveHavruta(buildPrompt(daf, minutes), {
    onStatus: (s, d) => {
      statusEl.textContent = STATUS_HE[s] + (d && s === 'error' ? `: ${d}` : '');
      if (s === 'error') endLesson();
    },
    onProgress: (segment) => {
      saveProgress({ ref: daf.ref, heRef: daf.heRef, segment, date: new Date().toISOString() });
    },
    onEndRequested: () => void finishAfterSpeech(),
    onMemory: (name, args) => {
      if (name === 'remember_about_learner') addNote(String(args.note ?? ''));
      else if (name === 'set_reading_length') setReadingLength(String(args.level ?? ''));
      else if (name === 'save_lesson_summary') {
        summarySaved = true;
        addLesson({ date: new Date().toISOString(), daf: daf.heRef, minutes, summary: String(args.summary ?? '') });
      }
    },
    onTranscript: (who, text) => {
      if (who !== lastSpeaker) logEl.textContent += (logEl.textContent ? '\n' : '') + (who === 'user' ? 'אתה: ' : `${CONFIG.partnerName}: `);
      lastSpeaker = who;
      logEl.textContent += text;
      if (logEl.textContent!.length > 4000) logEl.textContent = logEl.textContent!.slice(-3000);
      logEl.scrollTop = logEl.scrollHeight;
    },
  });

  const p = loadProgress();
  const resumeHint = p && p.ref === daf.ref ? ` הזכר שבפעם הקודמת עצרנו בקטע ${p.segment} והצע להמשיך משם.` : '';
  const opening =
    `השיעור מתחיל עכשיו. פתח בדיוק במשפט: "שלום, יש לנו ${minutes} דקות על ${daf.heRef}", ` +
    `ואז הצע במשפט או שניים תוכנית קצרה לפי הטקסט שקיבלת.${resumeHint} אל תשאל על מה לדבר: אנחנו לומדים את הדף הזה.`;
  try {
    await live.start(opening);
  } catch (e) {
    statusEl.textContent = `שגיאה: ${(e as Error).message}`;
    live?.stop();
    live = null;
    showHomeButton();
    return;
  }

  bigBtn.disabled = false;
  startedAt = Date.now();
  const total = minutes * 60;
  const warnAt = total - CONFIG.warnMinutesBeforeEnd * 60;
  let warned = false;
  let ended = false;
  let lastUpdateMin = 0;
  tick = window.setInterval(() => {
    const el = (Date.now() - startedAt) / 1000;
    timerEl.textContent = `${fmt(el)} / ${minutes}:00`;
    const elMin = Math.floor(el / 60);
    if (!warned && el >= warnAt) {
      warned = true;
      live?.sendNote(`עדכון זמן: נשארו ${CONFIG.warnMinutesBeforeEnd} דקות. התרע לחבר והתחל לכוון לסיכום.`);
    } else if (!ended && el >= total) {
      ended = true;
      live?.sendNote('עדכון זמן: הזמן נגמר. סכם בקצרה מה למדנו ואיפה עצרנו, תיפרד, קרא ל-save_lesson_summary ואז ל-end_session.');
    } else if (elMin > 0 && elMin % 10 === 0 && elMin !== lastUpdateMin && el < warnAt) {
      lastUpdateMin = elMin;
      live?.sendNote(`עדכון זמן: עברו ${elMin} דקות מתוך ${minutes}, נשארו ${minutes - elMin}.`);
    }
  }, 1000);
}

async function finishAfterSpeech() {
  if (!live) return;
  await live.drain();
  endLesson();
}

function endLesson() {
  if (live && !summarySaved && lessonInfo && Date.now() - startedAt > 2 * 60 * 1000) {
    const p = loadProgress();
    addLesson({
      date: new Date().toISOString(),
      daf: lessonInfo.daf,
      minutes: lessonInfo.minutes,
      summary: p && p.heRef === lessonInfo.daf ? `עצרנו בקטע ${p.segment}` : 'אין סיכום',
    });
  }
  lessonInfo = null;
  clearInterval(tick);
  clearTimeout(endTimer);
  live?.stop();
  live = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  showHomeButton();
}

function showHomeButton() {
  bigBtn.disabled = false;
  bigBtn.textContent = 'חזרה';
  bigBtn.dataset.mode = 'home';
}

bigBtn.addEventListener('click', () => {
  if (bigBtn.dataset.mode === 'home') {
    delete bigBtn.dataset.mode;
    lessonEl.hidden = true;
    homeEl.hidden = false;
    renderMemory();
    const p = loadProgress();
    if (p && todayRef && p.ref === todayRef.ref) resumeEl.textContent = `בפעם הקודמת עצרנו בקטע ${p.segment}`;
    return;
  }
  if (!live) return;
  if (!stopping) {
    // First tap: ask the havruta to wrap up; it calls end_session. Fallback after 20s.
    stopping = true;
    bigBtn.textContent = 'עצור מיד';
    live.sendNote('החבר לחץ על סיום. סכם במשפט אחד איפה עצרנו, תיפרד, קרא ל-save_lesson_summary ואז ל-end_session.');
    endTimer = window.setTimeout(endLesson, 20000);
  } else {
    endLesson();
  }
});

document.querySelectorAll<HTMLButtonElement>('[data-minutes]').forEach((b) =>
  b.addEventListener('click', () => void startLesson(Number(b.dataset.minutes))),
);
