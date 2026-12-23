import React, { useState } from 'react';
import { ownKey } from '../services/api';

/** Where visitors of the page without a server enter their own Gemini key. */
export const KeyBox: React.FC<{ onSaved?: () => void }> = ({ onSaved }) => {
  const [key, setKey] = useState('');
  const [saved, setSaved] = useState(() => Boolean(ownKey.get()));

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (!key.trim()) return;
    ownKey.set(key.trim());
    setKey('');
    setSaved(true);
    onSaved?.();
  };

  return (
    <form onSubmit={save} className="w-full max-w-3xl p-4 rounded-2xl border border-cyan-300/40 bg-[#041417] text-left text-sm text-slate-200 space-y-3">
      <label htmlFor="neo-own-key" className="block font-semibold text-white">Your Gemini API key {saved && <span className="font-normal text-cyan-300">(saved in this browser)</span>}</label>
      <p>
        This page has no server, so NEO answers with your own key. <a className="text-cyan-300 underline" href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">Get a key from Google AI Studio</a>.
        It stays in this browser and is sent only to Google. Remove it on a shared device.
      </p>
      <div className="flex flex-wrap gap-2">
        <input id="neo-own-key" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={saved ? 'Paste a new key to replace it' : 'Paste your key'} className="flex-1 min-w-48 min-h-11 px-3 rounded-lg border border-purple-500/40 bg-slate-900 text-white" />
        <button type="submit" className="min-h-11 px-4 rounded-lg bg-cyan-300 text-slate-950 font-semibold">Save key</button>
        {saved && <button type="button" onClick={() => { ownKey.set(''); setSaved(false); }} className="min-h-11 px-4 rounded-lg border border-purple-500/40">Remove key</button>}
      </div>
    </form>
  );
};
