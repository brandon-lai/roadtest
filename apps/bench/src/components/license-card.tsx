import { CARD_H, CARD_W, type CardData, drawCard } from '@roadtest/bench-city/card';
import { cn } from 'cn';
import { useLayoutEffect, useRef } from 'react';

const drop = 'drop-shadow-[0_16px_22px_oklch(0.25_0.035_255/0.16)] drop-shadow-[0_3px_6px_oklch(0.25_0.035_255/0.1)]';

/** A published card PNG (drawn by the runner at 3x), shown at a whole-number scale of the 240 x 152 original. */
export function LicenseCardImage({ src, alt, scale = 2, className, priority }: { src: string; alt: string; scale?: 2 | 3; className?: string; priority?: boolean }) {
  return (
    <img
      src={src}
      alt={alt}
      width={CARD_W * scale}
      height={CARD_H * scale}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      className={cn('pixelated h-auto max-w-full', drop, className)}
    />
  );
}

/** A card drawn in this browser, for a visitor's own test. */
export function LicenseCardCanvas({ data, scale = 2, className, label }: { data: CardData; scale?: number; className?: string; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext('2d')!;
    const bmp = drawCard(data);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(bmp.data), CARD_W, CARD_H), 0, 0);
  }, [data]);
  return (
    <canvas
      ref={ref}
      width={CARD_W}
      height={CARD_H}
      role="img"
      aria-label={label}
      style={{ width: CARD_W * scale }}
      className={cn('pixelated h-auto max-w-full', drop, className)}
    />
  );
}
