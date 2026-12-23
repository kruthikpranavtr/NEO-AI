import type { ChatMessage } from '../types';
import type { Failure, Piece } from '../../engine';

// The public GitHub Pages site is built with VITE_BROWSER_MODE=true because it has no server
export const BROWSER_MODE = import.meta.env.VITE_BROWSER_MODE === 'true';
const KEY = 'neo_gemini_key';
export const ownKey = {
  get(): string { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } },
  set(key: string) { try { if (key) localStorage.setItem(KEY, key); else localStorage.removeItem(KEY); } catch { /* storage is blocked */ } },
};

const EXPLAIN: Record<Failure, string> = {
  limit: 'The limit of your Gemini key has been reached. Please try again in a minute.',
  key: 'Google did not accept your Gemini API key. Check it in Settings.',
  service: 'The AI service is not responding right now. Please try again.',
};

/** Asks Gemini from this browser with the visitor's own key. */
async function* askHere(payload: ChatRequestPayload): AsyncGenerator<Piece> {
  const apiKey = ownKey.get();
  if (!apiKey) throw new Error('Add your Gemini API key in Settings first. You can get one for free at aistudio.google.com/apikey.');
  const [{ GoogleGenAI }, { answer, readTurns }] = await Promise.all([import('@google/genai'), import('../../engine')]);
  const contents = readTurns(payload);
  if (typeof contents === 'string') throw new Error(contents);
  yield* answer(new GoogleGenAI({ apiKey }), { ...payload, timeZone }, contents);
}

export type LiveInfo = Pick<ChatMessage, 'model' | 'live' | 'sources' | 'searchHtml'>;

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export interface ChatRequestPayload {
  message: string;
  history?: { role: string; content: string }[];
  model?: string;
  style?: string;
  creativityLevel?: number;
  thinkingLevel?: 'LOW' | 'HIGH';
}

export interface ChatResponsePayload extends LiveInfo {
  response: string;
  model: string;
  tokensEstimate?: number;
}

export const api = {
  // Send message and receive response
  async sendMessage(payload: ChatRequestPayload): Promise<ChatResponsePayload> {
    if (BROWSER_MODE) {
      let response = '';
      for await (const piece of askHere(payload)) {
        if ('chunk' in piece) response += piece.chunk;
        else if ('failed' in piece) throw new Error(EXPLAIN[piece.failed]);
        else return { response, ...piece };
      }
      throw new Error(EXPLAIN.service);
    }
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, timeZone }),
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({ error: 'Network response was not ok' }));
      throw new Error(errorData.error || `Request failed with status ${res.status}`);
    }

    return res.json();
  },

  // Stream message via SSE
  streamMessage(
    payload: ChatRequestPayload,
    onChunk: (chunk: string) => void,
    onDone: (data: LiveInfo) => void,
    onError: (err: string) => void
  ) {
    if (BROWSER_MODE) {
      (async () => {
        for await (const piece of askHere(payload)) {
          if ('chunk' in piece) onChunk(piece.chunk);
          else if ('failed' in piece) onError(EXPLAIN[piece.failed]);
          else onDone({ model: piece.model, live: piece.live, sources: piece.sources, searchHtml: piece.searchHtml });
        }
      })().catch((err) => onError(err.message || EXPLAIN.service));
      return;
    }
    fetch('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, timeZone }),
    })
      .then(async (response) => {
        if (!response.ok) {
          const errJson = await response.json().catch(() => ({ error: 'Streaming failed' }));
          onError(errJson.error || 'Server error');
          return;
        }

        const reader = response.body?.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        if (!reader) {
          onError('Stream body unavailable');
          return;
        }

        let finished = false;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            const data = JSON.parse(line.slice(6));
            if (data.chunk) onChunk(data.chunk);
            if (data.done || data.error) {
              finished = true;
              if (data.done) onDone({ model: data.model, live: data.live, sources: data.sources, searchHtml: data.searchHtml });
              else onError(data.error);
            }
          }
        }
        if (!finished) onError('The connection closed before the answer was complete.');
      })
      .catch((err) => {
        onError(err.message || 'Network connection failed');
      });
  }
};
