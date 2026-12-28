'use client';

import Image from 'next/image';
import { useRef, useState, type TouchEvent } from 'react';

type Props = {
  images: string[];
  productName: string;
  negotiable: boolean;
};

export default function ProductGallery({ images, productName, negotiable }: Props) {
  const [index, setIndex] = useState(0);
  const [failedImages, setFailedImages] = useState<Set<string>>(() => new Set());
  const [dialogOpen, setDialogOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const suppressClickUntil = useRef(0);
  const currentImage = images[index] ?? images[0];
  const imageAvailable = Boolean(currentImage) && !failedImages.has(currentImage);

  function move(direction: number) {
    if (images.length > 1) {
      setIndex(current => (current + direction + images.length) % images.length);
    }
  }

  function handleTouchStart(event: TouchEvent<HTMLElement>) {
    touchStart.current = event.touches.length === 1
      ? { x: event.touches[0].clientX, y: event.touches[0].clientY }
      : null;
  }

  function handleTouchEnd(event: TouchEvent<HTMLElement>) {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || event.changedTouches.length !== 1 || event.touches.length !== 0) return;
    const dx = event.changedTouches[0].clientX - start.x;
    const dy = event.changedTouches[0].clientY - start.y;
    if (images.length > 1 && Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.25) {
      suppressClickUntil.current = Date.now() + 500;
      move(dx < 0 ? 1 : -1);
    }
  }

  function markFailed(url: string) {
    setFailedImages(previous => new Set(previous).add(url));
  }

  const touchHandlers = {
    onTouchStart: handleTouchStart,
    onTouchEnd: handleTouchEnd,
    onTouchCancel: () => { touchStart.current = null; },
  };

  function picture(url: string, alt: string, priority = false) {
    return (
      <Image src={url} alt={alt} fill sizes="(max-width: 860px) 100vw, 55vw"
        style={{ objectFit: 'contain' }} unoptimized priority={priority}
        onError={() => markFailed(url)} />
    );
  }

  return (
    <div className="tnd-pdp2-gallery-col">
      <div className="tnd-pdp2-gallery" aria-label="Imágenes del producto">
        <div className="tnd-pdp2-gallery-main">
          {imageAvailable ? (
            <button type="button" className="tnd-pdp2-image-button" aria-label="Ampliar imagen del producto"
              {...touchHandlers}
              onClick={event => {
                if (event.detail !== 0 && Date.now() < suppressClickUntil.current) return;
                setDialogOpen(true);
                dialogRef.current?.showModal();
              }}>
              {picture(currentImage, productName, true)}
            </button>
          ) : (
            <div className="tnd-pdp2-image-placeholder tnd-pdp2-placeholder-swipe" role="img"
              {...touchHandlers}
              aria-label={currentImage ? 'Imagen no disponible' : 'Producto sin imagen'}>
              <span aria-hidden="true">📦</span>
              <span>{currentImage ? 'Imagen no disponible' : 'Producto sin imagen'}</span>
            </div>
          )}
          {negotiable && <span className="tnd-pdp2-bot-badge">🤖 Negociable con IA</span>}
          {images.length > 1 && (
            <>
              <button type="button" className="tnd-pdp2-arrow tnd-pdp2-arrow-l"
                onClick={() => move(-1)} aria-label="Imagen anterior">‹</button>
              <button type="button" className="tnd-pdp2-arrow tnd-pdp2-arrow-r"
                onClick={() => move(1)} aria-label="Imagen siguiente">›</button>
              <span className="tnd-pdp2-image-count" aria-live="polite">{index + 1} / {images.length}</span>
              <div className="tnd-pdp2-dots" aria-label="Seleccionar imagen">
                {images.map((url, i) => (
                  <button type="button" key={`${url}-${i}`} onClick={() => setIndex(i)}
                    className={`tnd-pdp2-dot${index === i ? ' active' : ''}`}
                    aria-label={`Ver imagen ${i + 1}`} aria-current={index === i ? 'true' : undefined} />
                ))}
              </div>
            </>
          )}
        </div>
        {images.length > 1 && (
          <div className="tnd-pdp2-thumbs" aria-label="Miniaturas del producto">
            {images.map((url, i) => (
              <button type="button" key={`${url}-${i}`}
                className={`tnd-pdp2-thumb${index === i ? ' active' : ''}`}
                onClick={() => setIndex(i)} aria-label={`Ver imagen ${i + 1}`}
                aria-current={index === i ? 'true' : undefined}>
                <span className="tnd-pdp2-thumb-image">
                  {failedImages.has(url) ? <span aria-hidden="true">📦</span> : picture(url, '')}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
      <dialog ref={dialogRef} className="tnd-pdp2-lightbox" aria-label={`Imágenes ampliadas de ${productName}`}
        onClose={() => setDialogOpen(false)}
        onKeyDown={event => {
          if (event.key === 'ArrowLeft') { event.preventDefault(); move(-1); }
          if (event.key === 'ArrowRight') { event.preventDefault(); move(1); }
        }}>
        <button type="button" className="tnd-pdp2-lightbox-close" aria-label="Cerrar imagen ampliada"
          onClick={() => dialogRef.current?.close()} autoFocus>×</button>
        <div className="tnd-pdp2-lightbox-image" {...touchHandlers}>
          {dialogOpen && (imageAvailable
            ? picture(currentImage, `${productName}, imagen ${index + 1}`)
            : <div className="tnd-pdp2-image-placeholder"><span aria-hidden="true">📦</span><span>Imagen no disponible</span></div>)}
        </div>
        {images.length > 1 && (
          <>
            <button type="button" className="tnd-pdp2-arrow tnd-pdp2-arrow-l"
              onClick={() => move(-1)} aria-label="Imagen anterior">‹</button>
            <button type="button" className="tnd-pdp2-arrow tnd-pdp2-arrow-r"
              onClick={() => move(1)} aria-label="Imagen siguiente">›</button>
            <div className="tnd-pdp2-dots tnd-pdp2-lightbox-dots" aria-label="Seleccionar imagen ampliada">
              {images.map((url, i) => (
                <button type="button" key={`${url}-${i}`} onClick={() => setIndex(i)}
                  className={`tnd-pdp2-dot${index === i ? ' active' : ''}`}
                  aria-label={`Ver imagen ampliada ${i + 1}`} aria-current={index === i ? 'true' : undefined} />
              ))}
            </div>
            <span className="tnd-pdp2-lightbox-count" aria-live="polite">{index + 1} / {images.length}</span>
          </>
        )}
      </dialog>
    </div>
  );
}
