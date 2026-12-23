# NEO AI Assistant

A voice and chat AI assistant with an animated "AI Core" sphere, powered by the Google Gemini API.

## Features
- Chat with streaming replies and Markdown rendering
- Current facts are looked up with Google Search, with source links; an answer that could not be checked says so
- Voice input
- Remembers the earlier messages of a conversation
- Conversation history, profile and settings, saved only in your own browser

## Tech stack
React 19, TypeScript, Vite, Tailwind CSS, Express, Google Gemini (`@google/genai`)

## Run locally
```bash
npm install
cp .env.example .env   # set GEMINI_API_KEY
npm run dev
```
Open http://localhost:3000

Without `GEMINI_API_KEY` the pages open, but NEO says that no key is set instead of answering.

## Run in production
```bash
npm run build
NODE_ENV=production npm start   # uses PORT, default 3000
```
