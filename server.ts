import express from 'express';
import path from 'path';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import { answer, readTurns, type Failure } from './engine.ts';

dotenv.config();

// The server only talks to Gemini. Chats, settings and the profile stay in each
// visitor's own browser, so visitors never see each other's conversations.

const app = express();
// Behind the proxy of a hosting service the visitor's address is in a header (used for the message limit)
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
const PORT = Number(process.env.PORT) || 3000;
app.use(express.json({ limit: '2mb' }));

let client: GoogleGenAI | null = null;
function getGenAI(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  client ??= new GoogleGenAI({ apiKey });
  return client;
}

/** Provider details stay in the server log. */
const EXPLAIN: Record<Failure, string> = {
  limit: 'The AI service limit has been reached. Please try again in a minute.',
  key: "The server's Gemini API key was not accepted.",
  service: 'The AI service is not responding right now. Please try again.',
};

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

  let response = '';
  for await (const piece of answer(ai, req.body, contents)) {
    if ('chunk' in piece) response += piece.chunk;
    else if ('done' in piece) return res.json({ response, ...piece });
    else return res.status(502).json({ error: EXPLAIN[piece.failed] });
  }
});

app.post('/api/chat/stream', async (req, res) => {
  const contents = readTurns(req.body);
  if (typeof contents === 'string') return res.status(400).json({ error: contents });
  const ai = getGenAI();
  if (!ai) return res.status(503).json({ error: NO_KEY });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  let closed = false;
  res.on('close', () => { closed = true; });
  for await (const piece of answer(ai, req.body, contents)) {
    if (closed) return;
    res.write(`data: ${JSON.stringify('failed' in piece ? { error: EXPLAIN[piece.failed] } : piece)}\n\n`);
  }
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
