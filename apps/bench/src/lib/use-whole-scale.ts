import { useLayoutEffect, useState } from 'react';

/**
 * The scale that fits a w x h pixel frame in the element's width (and a share of
 * the viewport height) in whole pixels, so pixel art stays even. Below 1x it
 * falls back to a fractional fit rather than overflowing.
 */
export function useWholeScale(ref: React.RefObject<HTMLElement | null>, w: number, h: number, maxShare = 0.62): number {
  const [k, setK] = useState(2);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const maxH = Math.max(h * 0.5, window.innerHeight * maxShare);
      const fitW = el.clientWidth / w;
      const fitH = maxH / h;
      const best = Math.min(fitW, fitH);
      setK(best >= 1 ? Math.floor(best) : best);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, w, h, maxShare]);
  return k;
}
