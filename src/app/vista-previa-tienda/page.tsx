'use client';

import { useEffect, useState } from 'react';
import Storefront, { type StorePreview } from '@/app/tienda/[vendor_id]/Storefront';
import '@/app/tienda/tienda.css';

export default function StorePreviewPage() {
  const [preview, setPreview] = useState<StorePreview | null>(null);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== window.parent) return;
      if (event.data?.type === 'tukitask-store-preview') setPreview(event.data.preview);
    };
    window.addEventListener('message', receive);
    window.parent.postMessage({ type: 'tukitask-store-preview-ready' }, window.location.origin);
    return () => window.removeEventListener('message', receive);
  }, []);

  return (
    <div className="tnd-root" onClickCapture={event => {
      if (event.target instanceof Element && event.target.closest('a')) event.preventDefault();
    }}>
      {preview ? <Storefront preview={preview} /> : <p>Cargando vista previa...</p>}
    </div>
  );
}
