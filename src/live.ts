// Gemini Live session with transparent reconnects (GoAway / ~10 min connection limit)
// via session resumption, and context window compression for 60-minute lessons.
import {
  GoogleGenAI,
  Modality,
  Type,
  type LiveConnectConfig,
  type LiveServerMessage,
  type Session,
} from '@google/genai';
import { CONFIG } from './config';
import { Mic, Player, bytesToBase64 } from './audio';

export interface LiveEvents {
  onStatus(status: 'connecting' | 'live' | 'reconnecting' | 'ended' | 'error', detail?: string): void;
  onProgress(segmentId: string): void;
  onEndRequested(): void;
  /** Memory tools: remember_about_learner, set_reading_length, save_lesson_summary. */
  onMemory(name: string, args: Record<string, unknown>): void;
  onTranscript?(who: 'user' | 'model', text: string): void;
}

async function fetchToken(model: string): Promise<string> {
  let passcode: string | null = null;
  try {
    passcode = localStorage.getItem('havruta.passcode');
  } catch {
    /* ignore */
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch('/api/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, passcode }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.token) return data.token as string;
    if (res.status === 401 && attempt === 0) {
      passcode = prompt('קוד גישה:');
      try {
        if (passcode) localStorage.setItem('havruta.passcode', passcode);
      } catch {
        /* ignore */
      }
      continue;
    }
    throw new Error(data.error || `token HTTP ${res.status}`);
  }
  throw new Error('bad passcode');
}

const TOOLS: LiveConnectConfig['tools'] = [
  {
    functionDeclarations: [
      {
        name: 'mark_progress',
        description: 'Record which segment of the daf we are now studying (silent bookkeeping).',
        parameters: {
          type: Type.OBJECT,
          properties: { segment: { type: Type.STRING, description: 'Segment id, e.g. "15a:3"' } },
          required: ['segment'],
        },
      },
      {
        name: 'remember_about_learner',
        description:
          'Silently save one short fact about the learner for future lessons: preferences, level, style, ' +
          'what he liked or disliked, personal details he shared. One fact per call, in Hebrew.',
        parameters: {
          type: Type.OBJECT,
          properties: { note: { type: Type.STRING, description: 'A short fact in Hebrew' } },
          required: ['note'],
        },
      },
      {
        name: 'set_reading_length',
        description:
          'Silently save how long a passage the learner wants read at a time. Call when he asks for longer/shorter, ' +
          'or when you see he handles longer passages well.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            level: { type: Type.STRING, enum: ['short', 'medium', 'long'], description: 'short | medium | long' },
          },
          required: ['level'],
        },
      },
      {
        name: 'save_lesson_summary',
        description: 'Before ending, silently save a 1-2 sentence Hebrew summary of what was learned today and where we stopped.',
        parameters: {
          type: Type.OBJECT,
          properties: { summary: { type: Type.STRING } },
          required: ['summary'],
        },
      },
      {
        name: 'end_session',
        description: 'End the lesson after the summary and goodbye have been spoken.',
        parameters: { type: Type.OBJECT, properties: {} },
      },
    ],
  },
];

export class LiveHavruta {
  private session?: Session;
  private handle?: string;
  private mic: Mic;
  private player = new Player();
  private stopped = false;
  private reconnecting = false;
  private goAwayTimer?: number;
  private pendingReconnect = false;
  private retries = 0;

  constructor(
    private systemInstruction: string,
    private ev: LiveEvents,
  ) {
    this.mic = new Mic((pcm) => {
      this.session?.sendRealtimeInput({
        audio: { data: bytesToBase64(pcm), mimeType: 'audio/pcm;rate=16000' },
      });
    });
  }

  async start(openingNote: string) {
    await this.player.resume();
    this.ev.onStatus('connecting');
    await this.connect();
    await this.mic.start();
    // Ask the model to open the lesson with the fixed opening line.
    this.sendNote(openingNote);
  }

  /** Inject an app-side note (time updates etc.). */
  sendNote(text: string) {
    this.session?.sendRealtimeInput({ text: `[${text}]` });
  }

  get speaking() {
    return this.player.isPlaying;
  }

  private config(): LiveConnectConfig {
    return {
      responseModalities: [Modality.AUDIO],
      systemInstruction: this.systemInstruction,
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: CONFIG.voice } } },
      tools: TOOLS,
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      contextWindowCompression: {
        triggerTokens: String(CONFIG.compressionTriggerTokens),
        slidingWindow: { targetTokens: String(CONFIG.compressionTargetTokens) },
      },
      sessionResumption: this.handle ? { handle: this.handle } : {},
    };
  }

  private async connect() {
    const token = await fetchToken(CONFIG.model);
    const ai = new GoogleGenAI({ apiKey: token, httpOptions: { apiVersion: 'v1beta' } });
    let opened!: () => void;
    const openedP = new Promise<void>((r) => (opened = r));
    const session = await ai.live.connect({
      model: CONFIG.model,
      config: this.config(),
      callbacks: {
        onopen: () => opened(),
        onmessage: (m) => this.onMessage(m),
        onerror: (e) => console.warn('live error', e),
        onclose: (e) => this.onClose(session, e),
      },
    });
    await openedP;
    this.session = session;
    this.retries = 0;
    this.ev.onStatus('live');
  }

  private onMessage(m: LiveServerMessage) {
    const sc = m.serverContent;
    if (sc) {
      if (sc.interrupted) this.player.flush();
      for (const p of sc.modelTurn?.parts ?? []) {
        if (p.inlineData?.data) this.player.play(p.inlineData.data);
      }
      if (sc.inputTranscription?.text) this.ev.onTranscript?.('user', sc.inputTranscription.text);
      if (sc.outputTranscription?.text) this.ev.onTranscript?.('model', sc.outputTranscription.text);
      if (sc.turnComplete && this.pendingReconnect) void this.reconnect();
    }
    if (m.toolCall?.functionCalls) {
      const responses = m.toolCall.functionCalls.map((fc) => {
        if (fc.name === 'mark_progress') {
          const seg = String((fc.args as any)?.segment ?? '');
          if (seg) this.ev.onProgress(seg);
        } else if (fc.name === 'end_session') {
          this.ev.onEndRequested();
        } else {
          this.ev.onMemory(fc.name ?? '', (fc.args ?? {}) as Record<string, unknown>);
        }
        return { id: fc.id, name: fc.name, response: { result: 'ok' } };
      });
      this.session?.sendToolResponse({ functionResponses: responses });
    }
    const upd = m.sessionResumptionUpdate;
    if (upd?.resumable && upd.newHandle) this.handle = upd.newHandle;
    if (m.goAway) {
      // Connection will close soon. Reconnect at the next turn boundary, or before time runs out.
      const left = parseFloat(String(m.goAway.timeLeft ?? '10')) || 10;
      this.pendingReconnect = true;
      clearTimeout(this.goAwayTimer);
      this.goAwayTimer = window.setTimeout(() => void this.reconnect(), Math.max(0, left - 3) * 1000);
    }
  }

  private onClose(s: Session, e: CloseEvent) {
    if (this.stopped || s !== this.session || this.reconnecting) return;
    console.warn('live closed', e.code, e.reason);
    void this.reconnect(e.reason);
  }

  private async reconnect(reason?: string) {
    if (this.stopped || this.reconnecting) return;
    this.reconnecting = true;
    this.pendingReconnect = false;
    clearTimeout(this.goAwayTimer);
    this.ev.onStatus('reconnecting', reason);
    this.mic.paused = true;
    const old = this.session;
    this.session = undefined;
    try {
      old?.close();
    } catch {
      /* ignore */
    }
    while (!this.stopped) {
      try {
        await this.connect();
        break;
      } catch (err) {
        this.retries++;
        if (this.retries > 5 || !this.handle) {
          this.ev.onStatus('error', (err as Error).message);
          this.reconnecting = false;
          return;
        }
        await new Promise((r) => setTimeout(r, 1000 * this.retries));
      }
    }
    this.mic.paused = false;
    this.reconnecting = false;
  }

  /** Wait (up to maxMs) for the model to finish speaking. */
  async drain(maxMs = 15000) {
    const t0 = Date.now();
    while (this.player.isPlaying && Date.now() - t0 < maxMs) await new Promise((r) => setTimeout(r, 200));
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.goAwayTimer);
    this.mic.stop();
    try {
      this.session?.close();
    } catch {
      /* ignore */
    }
    this.player.close();
    this.ev.onStatus('ended');
  }
}
