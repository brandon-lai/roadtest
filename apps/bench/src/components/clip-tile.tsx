import { Play } from 'lucide-react';
import { useState } from 'react';

/** Clips are 270 x 480 pixel art scaled up 4x; the poster is that grid, shown 1:1. */
const W = 270;
const H = 480;

/** A clip that loads only when asked: its poster at the clip's own pixel grid, then the video. */
export function ClipTile({ runId, label }: { runId: string; label: string }) {
  const [playing, setPlaying] = useState(false);
  const poster = `/clips/${runId}.png`;
  if (playing) return <video className="aspect-[9/16] w-full rounded-md border border-rule bg-interior" style={{ maxWidth: W }} src={`/clips/${runId}.mp4`} poster={poster} autoPlay controls muted playsInline aria-label={label} />;
  return (
    <button type="button" onClick={() => setPlaying(true)} className="group relative block w-full cursor-pointer overflow-hidden rounded-md border border-rule bg-interior" style={{ maxWidth: W + 2 }} aria-label={`Play clip: ${label}`}>
      <img src={poster} alt="" width={W} height={H} loading="lazy" decoding="async" className="pixelated block h-auto w-full" />
      <span className="absolute inset-x-0 bottom-0 flex items-center gap-2 bg-interior-shade px-3 py-2.5 text-sm font-extrabold text-interior-ink">
        <span className="inline-flex size-8 items-center justify-center rounded-full bg-sign text-sign-ink transition-[background-color] duration-[var(--dur-hover)] group-hover:bg-sign-hover">
          <Play className="size-4 translate-x-px fill-current" aria-hidden />
        </span>
        Play the clip
      </span>
    </button>
  );
}
