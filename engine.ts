// Asks Gemini and delivers the answer in pieces. The server uses it with its own key; the public page
// without a server uses it in the browser with the key of the visitor.
import { ThinkingLevel, type GoogleGenAI } from '@google/genai';
import { BUILD_RULES, CODE_RULES, CONTINUE, isBuildRequest } from './builder.ts';

const MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest', 'gemini-3.1-pro-preview'];
const MAX_MESSAGES = 40;
const MAX_CHARS = 300_000;
const MAX_OUTPUT = 65_536; // the most that the Flash models write in one answer
const MAX_PARTS = 4; // a long website can need more than one answer

const PERSONAS: Record<string, string> = {
  concise: 'Give short, direct, well structured answers.',
  comprehensive: 'Give thorough explanations with clear sections and step-by-step breakdowns.',
  'code-expert': 'Act as a senior software architect. Give clean, typed code with short comments and reasons.',
  balanced: 'Balance clarity and depth. Use Markdown, bullet points and code blocks where they help.',
};

export interface Turn {
  role: 'user' | 'model';
  parts: { text: string }[];
}

/** Earlier messages plus the new one, in the order Gemini expects. */
export function readTurns(body: any): Turn[] | string {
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

/** What to tell the visitor when the answer failed. */
export type Failure = 'limit' | 'key' | 'service';
function failure(err: any): Failure {
  const status = Number(err?.status);
  if (status === 429) return 'limit';
  if (status === 401 || status === 403 || /api key/i.test(String(err?.message))) return 'key';
  return 'service';
}

export type Piece = { chunk: string } | { done: true; model: string; live?: boolean; sources: { url: string; title: string }[]; searchHtml: string } | { failed: Failure };

/** The pieces of one answer, and at the end either `done` or `failed`. */
export async function* answer(ai: GoogleGenAI, body: any, contents: Turn[]): AsyncGenerator<Piece> {
  const { attempts, building, configFor } = buildRequest(body, contents);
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
            yield { chunk: piece };
          }
        }
        if (held) { text += held; yield { chunk: held }; }
        more = more && text.length > before;
      }
      if (started) {
        yield { done: true, model, live: building ? undefined : live, ...readGrounding(grounding) };
        return;
      }
    } catch (err) {
      lastError = err;
      console.error(`[chat] ${model}:`, (err as any)?.message || err);
      // The key itself is the problem, or part of an answer is already on screen: do not start a second one
      if (failure(err) === 'key' || started) break;
    }
  }
  yield { failed: failure(lastError) };
}
