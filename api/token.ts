// Vercel serverless function: issues a short-lived Gemini Live API ephemeral token.
// The real GEMINI_API_KEY (Google AI Studio, free tier) never reaches the browser.
import { GoogleGenAI } from '@google/genai';

export const config = { runtime: 'nodejs' };

const ALLOWED_MODEL = /^gemini-[\w.-]*(live|native-audio)[\w.-]*$/;

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return json({ error: 'GEMINI_API_KEY is not configured on the server' }, 500);

  let body: { model?: string; passcode?: string } = {};
  try {
    body = await req.json();
  } catch {
    /* empty body is fine */
  }

  const passcode = process.env.APP_PASSCODE;
  if (passcode && body.passcode !== passcode) return json({ error: 'bad passcode' }, 401);

  const model = body.model ?? '';
  if (!ALLOWED_MODEL.test(model)) return json({ error: `model not allowed: ${model}` }, 400);

  const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
  const now = Date.now();
  try {
    const token = await ai.authTokens.create({
      config: {
        uses: 1, // the client fetches a fresh token for every (re)connect; resumption reuse is also allowed
        // Messages are rejected after expireTime, so it must outlive a 60-minute lesson.
        expireTime: new Date(now + 90 * 60 * 1000).toISOString(),
        newSessionExpireTime: new Date(now + 2 * 60 * 1000).toISOString(),
        liveConnectConstraints: { model },
      },
    });
    return json({ token: token.name, model });
  } catch (e) {
    return json({ error: `token creation failed: ${(e as Error).message}` }, 502);
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
