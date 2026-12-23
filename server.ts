import express from 'express';
import path from 'path';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import dotenv from 'dotenv';

dotenv.config();

// The server only talks to Gemini. Chats, settings and the profile stay in each
// visitor's own browser, so visitors never see each other's conversations.

const app = express();
const PORT = Number(process.env.PORT) || 3000;
app.use(express.json({ limit: '1mb' }));

const MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest', 'gemini-3.1-pro-preview'];
const MAX_MESSAGES = 40;
const MAX_CHARS = 100_000;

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

function buildRequest(body: any) {
  const requested = MODELS.includes(body?.model) ? body.model : MODELS[0];
  const temperature = Number(body?.creativityLevel);
  return {
    models: [...new Set([requested, ...MODELS.slice(0, 3)])],
    config: {
      systemInstruction: `You are NEO, a helpful AI assistant. ${PERSONAS[body?.style] || PERSONAS.balanced} Say so when you are not sure.`,
      temperature: temperature >= 0 && temperature <= 1 ? temperature : 0.7,
      ...(body?.thinkingLevel === 'HIGH' ? { thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH } } : {}),
    },
  };
}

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

  const { models, config } = buildRequest(req.body);
  let lastError: any;
  for (const model of models) {
    try {
      const result = await ai.models.generateContent({ model, contents, config });
      if (result.text) return res.json({ response: result.text, model, tokensEstimate: result.usageMetadata?.totalTokenCount });
    } catch (err) {
      lastError = err;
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

  const { models, config } = buildRequest(req.body);
  let lastError: any;
  for (const model of models) {
    let started = false;
    try {
      const stream = await ai.models.generateContentStream({ model, contents, config });
      for await (const chunk of stream) {
        if (closed) return;
        if (chunk.text) {
          started = true;
          send({ chunk: chunk.text });
        }
      }
      if (started) {
        send({ done: true, model });
        return res.end();
      }
    } catch (err) {
      lastError = err;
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
