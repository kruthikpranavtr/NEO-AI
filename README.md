# NEO AI Assistant

A voice and chat AI assistant with an animated "AI Core" sphere, powered by the Google Gemini API.

**Try it:** https://kruthikpranavtr.github.io/NEO-AI/ (needs your own free Gemini key, which stays in your browser)

## Features
- Chat with streaming replies and Markdown rendering
- Current facts are looked up with Google Search, with source links; an answer that could not be checked says so
- Builds websites: ask "build a website for..." and it writes the complete files, shows them in a live preview (phone width, full screen, new tab) and gives a download. Ask for changes in the chat. If the page has an error, "Fix it" sends it back to NEO
- Writes complete programs in other languages, with a download button for each file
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

## Put it online

[Deploy to Render](https://render.com/deploy?repo=https://github.com/kruthikpranavtr/NEO-AI) reads `render.yaml` and starts the site with its server. Render asks for `GEMINI_API_KEY`.
The free plan sleeps after 15 minutes without visitors, so the first page can take about a minute.
