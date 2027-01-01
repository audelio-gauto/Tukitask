'use client';

import { useEffect, useRef, useState } from 'react';
import type { StorePreview } from '@/app/tienda/[vendor_id]/Storefront';

export default function StorePreviewFrame({ preview, mode }: { preview: StorePreview; mode: 'mobile' | 'desktop' }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const currentPreview = useRef(preview);
  const [availableWidth, setAvailableWidth] = useState(0);
  const [timedOut, setTimedOut] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const width = mode === 'mobile' ? 375 : 1200;
  const scale = availableWidth ? Math.min(1, availableWidth / width) : 1;

  useEffect(() => {
    if (!container.current) return;
    const observer = new ResizeObserver(entries => setAvailableWidth(entries[0].contentRect.width));
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    currentPreview.current = preview;
    frame.current?.contentWindow?.postMessage({ type: 'tukitask-store-preview', preview }, window.location.origin);
  }, [preview, attempt]);

  useEffect(() => {
    const timer = window.setTimeout(() => setTimedOut(true), 20000);
    const ready = (event: MessageEvent) => {
      if (event.origin === window.location.origin && event.source === frame.current?.contentWindow && event.data?.type === 'tukitask-store-preview-ready') {
        window.clearTimeout(timer);
        setTimedOut(false);
        frame.current?.contentWindow?.postMessage({ type: 'tukitask-store-preview', preview: currentPreview.current }, window.location.origin);
      }
    };
    window.addEventListener('message', ready);
    return () => { window.clearTimeout(timer); window.removeEventListener('message', ready); };
  }, [attempt]);

  return (
    <div ref={container} style={{ width: '100%', overflow: 'hidden' }}>
      <div style={{ width: width * scale, height: 750 * scale, margin: '0 auto' }}>
        <iframe key={attempt} ref={frame} title={`Vista previa de tienda en ${mode === 'mobile' ? 'celular' : 'computadora'}`}
          src="/vista-previa-tienda" sandbox="allow-scripts allow-same-origin"
          style={{ width, height: 750, border: 0, transform: `scale(${scale})`, transformOrigin: 'top left', background: 'var(--vnd-bg)' }} />
      </div>
      {timedOut && <p role="alert">No se pudo cargar la vista previa. <button type="button" className="vnd-btn vnd-btn-secondary vnd-btn-sm" onClick={() => { setTimedOut(false); setAttempt(value => value + 1); }}>Reintentar</button></p>}
    </div>
  );
}
