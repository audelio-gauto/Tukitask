'use client';

import { useEffect, useRef, useState } from 'react';
import { cropRectangle } from './imageCrop';

export default function ImageCropper({ file, kind, busy, onCancel, onApply }: {
  file: File;
  kind: 'logo' | 'cover';
  busy: boolean;
  onCancel: () => void;
  onApply: (blob: Blob, kind: 'logo' | 'cover') => Promise<void>;
}) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [error, setError] = useState('');
  const [processing, setProcessing] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [x, setX] = useState(50);
  const [y, setY] = useState(50);
  const canvas = useRef<HTMLCanvasElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const width = kind === 'logo' ? 512 : 1600;
  const height = kind === 'logo' ? 512 : 600;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight || img.naturalWidth * img.naturalHeight > 40000000) {
        setError('La imagen es demasiado grande o no es válida. Usá una de hasta 40 megapíxeles.');
        return;
      }
      setImage(img);
    };
    img.onerror = () => setError('No se pudo abrir la imagen. Probá con otro archivo.');
    img.src = url;
    return () => { img.onload = null; img.onerror = null; URL.revokeObjectURL(url); };
  }, [file]);

  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context || !image) return;
    const rect = cropRectangle(image.naturalWidth, image.naturalHeight, width / height, zoom, x, y);
    context.clearRect(0, 0, width, height);
    context.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, width, height);
  }, [image, width, height, zoom, x, y]);

  async function apply() {
    if (!image || processing || busy) return;
    setProcessing(true);
    let applied = false;
    try {
      const output = document.createElement('canvas');
      output.width = width;
      output.height = height;
      const context = output.getContext('2d');
      if (!context) throw new Error('No se pudo procesar la imagen.');
      const rect = cropRectangle(image.naturalWidth, image.naturalHeight, width / height, zoom, x, y);
      context.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, width, height);
      const blob = await new Promise<Blob>((resolve, reject) => output.toBlob(
        result => result ? resolve(result) : reject(new Error('No se pudo procesar la imagen.')),
        kind === 'logo' ? 'image/png' : 'image/jpeg', 0.82,
      ));
      if (kind === 'cover' && blob.size > 1024 * 1024) throw new Error('La portada procesada supera 1 MB. Probá una imagen más simple.');
      await onApply(blob, kind);
      applied = true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo procesar la imagen.');
    } finally {
      setProcessing(false);
    }
    if (applied) onCancel();
  }

  const working = busy || processing;
  return (
    <dialog ref={dialog} aria-labelledby="crop-title" className="vnd-store-crop-dialog" onCancel={event => {
      event.preventDefault();
      if (!working) onCancel();
    }}>
        <h2 id="crop-title">Ajustar {kind === 'logo' ? 'logo' : 'portada'}</h2>
        <p>Mové y acercá la imagen para elegir el recorte. El cambio no se publica hasta guardar la tienda.</p>
        <canvas ref={canvas} width={width} height={height} aria-label="Vista del recorte" style={{ width: '100%', aspectRatio: `${width} / ${height}`, background: '#e2e8f0', borderRadius: 8 }} />
        {error && <p role="alert">{error}</p>}
        {([
          ['Acercamiento', zoom, setZoom, 1, 3, 0.05],
          ['Posición horizontal', x, setX, 0, 100, 1],
          ['Posición vertical', y, setY, 0, 100, 1],
        ] as const).map(([label, value, setValue, min, max, step]) => (
          <label key={label} style={{ display: 'grid', gap: 4 }}>{label}
            <input type="range" min={min} max={max} step={step} value={value} onChange={event => setValue(Number(event.target.value))} disabled={working || !image} />
          </label>
        ))}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="vnd-btn vnd-btn-secondary" onClick={onCancel} disabled={working}>Cancelar</button>
          <button type="button" className="vnd-btn vnd-btn-primary" onClick={apply} disabled={working || !image}>{working ? 'Procesando...' : 'Usar recorte'}</button>
        </div>
    </dialog>
  );
}
