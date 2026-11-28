import { cn } from 'cn';

/** The regulatory speed-limit sign (R2-1): white panel, black border inset from the edge. */
export function SpeedLimitSign({ mph, className }: { mph: number; className?: string }) {
  return (
    <span
      className={cn('inline-flex w-[4.25rem] flex-col items-center rounded-[5px] bg-sign-white px-1.5 pt-1.5 pb-1 text-center leading-none text-sign-black shadow-[inset_0_0_0_2px_var(--sign-white),inset_0_0_0_3.5px_var(--sign-black)]', className)}
      role="img"
      aria-label={`Speed limit ${mph}`}
    >
      <span className="text-[0.5625rem] font-extrabold">SPEED</span>
      <span className="text-[0.5625rem] font-extrabold">LIMIT</span>
      <span className="figures mt-0.5 text-[1.625rem] font-bold">{mph}</span>
    </span>
  );
}

/** A dash indicator arrow; it blinks with the car's own lamp, so motion carries meaning here. */
export function SignalLamp({ side, on, lit }: { side: 'left' | 'right'; on: boolean; lit: boolean }) {
  return (
    <span className={cn('inline-flex size-9 items-center justify-center rounded-md border', on ? 'border-sign/60' : 'border-interior-line', on && lit ? 'bg-lamp-green text-interior' : 'text-interior-ink-muted')} role="img" aria-label={`${side} signal ${on ? 'on' : 'off'}`}>
      <svg viewBox="0 0 16 16" className={cn('size-5', side === 'right' && 'scale-x-[-1]')} aria-hidden>
        <path d="M7 2 1 8l6 6V10h8V6H7z" fill="currentColor" />
      </svg>
    </span>
  );
}
