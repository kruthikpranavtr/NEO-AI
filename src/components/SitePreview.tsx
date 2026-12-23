import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, ExternalLink, Maximize2, Minimize2, RefreshCw, Smartphone, Monitor, Wrench } from 'lucide-react';
import { downloadSite, openInTab, previewPage, SANDBOX, SiteFile, startPage } from '../services/site';

interface SitePreviewProps {
  files: SiteFile[];
  isWriting?: boolean;
  onFix?: (request: string) => void;
}

const button = 'inline-flex items-center gap-1.5 min-h-10 px-3 rounded-lg border border-purple-500/30 bg-slate-900/70 text-slate-200 hover:border-purple-400 hover:text-white text-xs focus-visible:outline-2 focus-visible:outline-cyan-300';

export const SitePreview: React.FC<SitePreviewProps> = ({ files, isWriting = false, onFix }) => {
  const [page, setPage] = useState(() => startPage(files));
  const [phone, setPhone] = useState(false);
  const [full, setFull] = useState(false);
  const [run, setRun] = useState(0);
  const [problem, setProblem] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);

  const pages = files.filter((f) => /\.html?$/i.test(f.name)).map((f) => f.name);
  const shown = pages.includes(page) ? page : startPage(files);
  // The page is only loaded when it is finished: half a page would show errors
  const html = useMemo(() => (isWriting ? '' : previewPage(files, shown)), [isWriting, files, shown]);

  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || !event.data?.site) return;
      if (event.data.error) setProblem(String(event.data.error).slice(0, 300));
      if (event.data.page) {
        const wanted = String(event.data.page).replace(/^\.?\//, '').replace(/[?#].*$/, '');
        if (files.some((f) => f.name === wanted)) setPage(wanted);
        else setProblem(`The link to "${wanted}" leads to a page that does not exist.`);
      }
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, [files]);

  useEffect(() => {
    if (!full) return;
    const close = (event: KeyboardEvent) => event.key === 'Escape' && setFull(false);
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [full]);

  if (isWriting) {
    const now = files[files.length - 1];
    return (
      <p role="status" className="my-3 px-4 py-3 rounded-xl border border-purple-500/30 bg-[#041417] text-sm text-slate-200">
        Building {now.name}: {now.code.split('\n').length} lines so far
      </p>
    );
  }

  const view = (
    <div className={full ? 'fixed inset-0 z-50 flex flex-col bg-[#030f11] p-2 sm:p-4' : 'my-3 rounded-xl border border-purple-500/30 bg-[#041417] overflow-hidden'}>
      <div className="flex flex-wrap items-center gap-2 p-2">
        {pages.length > 1 ? (
          <select value={shown} onChange={(e) => { setProblem(''); setPage(e.target.value); }} aria-label="Page" className="min-h-10 max-w-44 px-2 rounded-lg border border-purple-500/30 bg-slate-900 text-slate-100 text-xs">
            {pages.map((name) => <option key={name}>{name}</option>)}
          </select>
        ) : (
          <span className="px-2 text-xs font-semibold text-slate-100">Preview</span>
        )}
        <span className="flex-1" />
        <button type="button" className={button} onClick={() => setPhone(!phone)} title={phone ? 'Show at full width' : 'Show at phone width'}>
          {phone ? <Monitor size={14} /> : <Smartphone size={14} />}<span className="hidden sm:inline">{phone ? 'Wide' : 'Phone'}</span>
        </button>
        <button type="button" className={button} onClick={() => { setProblem(''); setRun(run + 1); }} title="Start the page again"><RefreshCw size={14} /></button>
        <button type="button" className={button} onClick={() => setFull(!full)} title={full ? 'Back to the chat' : 'Full screen'}>{full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>
        <button type="button" className={button} onClick={() => openInTab(files, shown)} title="Open in a new tab"><ExternalLink size={14} /></button>
        <button type="button" className={`${button} !bg-cyan-300 !text-slate-950 font-semibold`} onClick={() => downloadSite(files)}><Download size={14} />Download</button>
      </div>
      {problem && (
        <div role="alert" className="flex flex-wrap items-center gap-2 px-3 py-2 bg-rose-950/70 text-rose-100 text-xs">
          <span className="flex-1 min-w-40 break-words">The page has an error: {problem}</span>
          {onFix && (
            <button type="button" className={button} onClick={() => { setFull(false); onFix(`Fix this error on the page ${shown}: ${problem}`); }}><Wrench size={14} />Fix it</button>
          )}
        </div>
      )}
      <iframe
        key={run}
        ref={frame}
        title={`Preview of ${shown}`}
        sandbox={SANDBOX}
        srcDoc={html}
        className={`block mx-auto border-0 bg-white ${phone ? 'w-[375px] max-w-full' : 'w-full'} ${full ? 'flex-1' : 'h-[70vh] max-h-[640px]'}`}
      />
    </div>
  );
  // Outside the message, because its glass effect would trap a full-screen box inside it
  return full ? createPortal(view, document.body) : view;
};
