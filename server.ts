import express from 'express';
import path from 'path';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import dotenv from 'dotenv';
import { BUILD_RULES, CODE_RULES, CONTINUE, isBuildRequest } from './builder.ts';

dotenv.config();

// The server only talks to Gemini. Chats, settings and the profile stay in each
// visitor's own browser, so visitors never see each other's conversations.

const app = express();
// Behind the proxy of a hosting service the visitor's address is in a header (used for the message limit)
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
const PORT = Number(process.env.PORT) || 3000;
app.use(express.json({ limit: '2mb' }));

const MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest', 'gemini-3.1-pro-preview'];
const MAX_MESSAGES = 40;
const MAX_CHARS = 300_000;
const MAX_OUTPUT = 65_536; // the most that the Flash models write in one answer
const MAX_PARTS = 4; // a long website can need more than one answer

let client: GoogleGenAI | null = null;
function getGenAI(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  client ??= new GoogleGenAI({ apiKey });
  return client;
}

const PERSONAS: Record<string, string> = {
  concise: 'Give short, direct, well structured answers.',
  comprehensive: 'Give thorough explanations with clear sections and step-by-step breakdowns.',
  'code-expert': 'Act as a senior software architect. Give clean, typed code with short comments and reasons.',
  balanced: 'Balance clarity and depth. Use Markdown, bullet points and code blocks where they help.',
};

interface Turn {
  role: 'user' | 'model';
  parts: { text: string }[];
}

/** Earlier messages plus the new one, in the order Gemini expects. */
function readTurns(body: any): Turn[] | string {
  const message = typeof body?.message === 'string' ? body.message.trim() : '';
  if (!message) return 'Message content is required';
  if (message.length > MAX_CHARS) return 'The message is too long';

  const turns: Turn[] = [];
  let chars = message.length;
  const earlier = Array.isArray(body.history) ? body.history.slice(-MAX_MESSAGES) : [];
  for (const m of earlier.reverse()) {
    if (typeof m?.content !== 'string' || !m.content.trim()) continue;
    chars += m.content.length;
    if (chars > MAX_CHARS) break;
    turns.unshift({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] });
  }
  while (turns[0]?.role === 'model') turns.shift();
  turns.push({ role: 'user', parts: [{ text: message }] });
  return turns;
}

/** Answers about today need today's date and a live search, because the model's own knowledge is older. */
function liveRules(canSearch: boolean, timeZone: unknown): string {
  let now: string;
  try {
    now = new Date().toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'short', timeZone: String(timeZone || 'UTC') });
  } catch {
    now = new Date().toUTCString();
  }
  return canSearch
    ? `Now it is ${now}. Your training data is older than this. For anything that can change (leaders and office holders, elections, news, prices, sports, weather, versions, laws), use Google Search before answering, never memory. Prefer official and recent pages. If sources disagree, say so.`
    : `Now it is ${now}. Google Search is not available for this answer. If the question is about something that can change, say that you could not check it live and it may be out of date.`;
}

function readGrounding(meta: any) {
  const seen = new Set<string>();
  return {
    sources: (meta?.groundingChunks || [])
      .map((c: any) => ({ url: c.web?.uri || '', title: c.web?.title || '' }))
      .filter((s: any) => /^https?:\/\//i.test(s.url) && !seen.has(s.url) && seen.add(s.url))
      .slice(0, 6),
    searchHtml: meta?.searchEntryPoint?.renderedContent || '',
  };
}

function buildRequest(body: any, contents: Turn[]) {
  const lastAnswer = [...contents].reverse().find((t) => t.role === 'model')?.parts[0].text;
  const building = isBuildRequest(contents[contents.length - 1].parts[0].text, lastAnswer);
  const requested = MODELS.includes(body?.model) ? body.model : MODELS[0];
  const temperature = Number(body?.creativityLevel);
  const models = [...new Set([requested, ...MODELS.slice(0, 3)])];
  // Every model with Google Search first; without it only when search fails everywhere.
  // Building a page needs no search.
  const attempts = (building ? [false] : [true, false]).flatMap((live) => models.map((model) => ({ model, live })));
  return {
    attempts,
    building,
    configFor: (live: boolean) => ({
      ...(live ? { tools: [{ googleSearch: {} }] } : {}),
      systemInstruction: `You are NEO, a helpful AI assistant. ${PERSONAS[body?.style] || PERSONAS.balanced} Say so when you are not sure. Answer in the language of the user, also when that is Tamil or Tamil in English letters.\n\n${CODE_RULES}\n\n${building ? BUILD_RULES : liveRules(live, body?.timeZone)}`,
      maxOutputTokens: MAX_OUTPUT,
      temperature: temperature >= 0 && temperature <= 1 ? temperature : 0.7,
      ...(body?.thinkingLevel === 'HIGH' ? { thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH } } : {}),
    }),
  };
}

const cutOff = (candidate: any) => candidate?.finishReason === 'MAX_TOKENS';
const withoutFence = (text: string) => text.replace(/^\s*```[^\n`]*\n/, '');
const continued = (contents: Turn[], text: string): Turn[] => [...contents, { role: 'model', parts: [{ text }] }, { role: 'user', parts: [{ text: CONTINUE }] }];

/** A message people can act on. Provider details stay in the server log. */
function explain(err: any): string {
  const status = Number(err?.status);
  if (status === 429) return 'The AI service limit has been reached. Please try again in a minute.';
  if (status === 401 || status === 403 || /api key/i.test(String(err?.message))) return "The server's Gemini API key was not accepted.";
  return 'The AI service is not responding right now. Please try again.';
}

const NO_KEY = 'No Gemini API key is set on the server, so NEO cannot answer yet. Add GEMINI_API_KEY to the .env file and restart.';

// Limits how fast one visitor can use the server's API key
const hits = new Map<string, number[]>();
app.use(['/api/chat', '/api/chat/stream'], (req, res, next) => {
  const now = Date.now();
  const recent = (hits.get(req.ip || '') || []).filter((t) => now - t < 60_000);
  if (recent.length >= 20) return res.status(429).json({ error: 'Too many messages. Please wait a minute.' });
  recent.push(now);
  if (hits.size > 5000) hits.clear();
  hits.set(req.ip || '', recent);
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({ status: 'online', geminiKeyConfigured: Boolean(process.env.GEMINI_API_KEY), timestamp: new Date().toISOString() });
});

app.post('/api/chat', async (req, res) => {
  const contents = readTurns(req.body);
  if (typeof contents === 'string') return res.status(400).json({ error: contents });
  const ai = getGenAI();
  if (!ai) return res.status(503).json({ error: NO_KEY });

  const { attempts, building, configFor } = buildRequest(req.body, contents);
  let lastError: any;
  for (const { model, live } of attempts) {
    try {
      let result = await ai.models.generateContent({ model, contents, config: configFor(live) });
      let text = result.text || '';
      for (let part = 1; text && part < MAX_PARTS && cutOff(result.candidates?.[0]); part++) {
        result = await ai.models.generateContent({ model, contents: continued(contents, text), config: configFor(live) });
        text += withoutFence(result.text || '');
      }
      if (text) return res.json({ response: text, model, live: building ? undefined : live, ...readGrounding(result.candidates?.[0]?.groundingMetadata), tokensEstimate: result.usageMetadata?.totalTokenCount });
    } catch (err) {
      lastError = err;
      if ([401, 403].includes(Number((err as any)?.status))) break; // the key itself is the problem
      console.error(`[chat] ${model}:`, (err as any)?.message || err);
    }
  }
  res.status(502).json({ error: explain(lastError) });
});

app.post('/api/chat/stream', async (req, res) => {
  const contents = readTurns(req.body);
  if (typeof contents === 'string') return res.status(400).json({ error: contents });
  const ai = getGenAI();
  if (!ai) return res.status(503).json({ error: NO_KEY });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  const send = (data: object) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  let closed = false;
  res.on('close', () => { closed = true; });

  const { attempts, building, configFor } = buildRequest(req.body, contents);
  let lastError: any;
  for (const { model, live } of attempts) {
    let started = false;
    try {
      let grounding: any;
      let text = '';
      for (let part = 0, more = true; more && part < MAX_PARTS; part++) {
        more = false;
        const before = text.length;
        let held = '';
        const stream = await ai.models.generateContentStream({ model, contents: part ? continued(contents, text) : contents, config: configFor(live) });
        for await (const chunk of stream) {
          if (closed) return;
          grounding = chunk.candidates?.[0]?.groundingMetadata || grounding;
          more = more || cutOff(chunk.candidates?.[0]);
          let piece = held + (chunk.text || '');
          held = '';
          // The rest of a cut-off answer sometimes starts with a new code fence, which would split the file
          if (part && text.length === before && !/\n|.{60}/.test(piece)) { held = piece; continue; }
          if (part && text.length === before) piece = withoutFence(piece);
          if (piece) {
            started = true;
            text += piece;
            send({ chunk: piece });
          }
        }
        if (held) { text += held; send({ chunk: held }); }
        more = more && text.length > before;
      }
      if (started) {
        send({ done: true, model, live: building ? undefined : live, ...readGrounding(grounding) });
        return res.end();
      }
    } catch (err) {
      lastError = err;
      if ([401, 403].includes(Number((err as any)?.status))) break; // the key itself is the problem
      console.error(`[chat/stream] ${model}:`, (err as any)?.message || err);
      // Part of an answer is already on screen: do not start a second one after it
      if (started) break;
    }
  }
  send({ error: explain(lastError) });
  res.end();
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => res.sendFile(path.join(distPath, 'index.html')));
  }
  app.listen(PORT, '0.0.0.0', () => console.log(`NEO is running on http://localhost:${PORT}`));
}

startServer();
