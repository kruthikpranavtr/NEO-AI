import type { ChatMessage } from '../types';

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
