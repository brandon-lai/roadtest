import { cn } from 'cn';

/** The wordmark: a green highway guide sign with its white border inset from the edge. */
export function RoadSign({ className, children = 'Road Test' }: { className?: string; children?: React.ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-md bg-sign px-3 pt-[0.32em] pb-[0.2em] leading-none font-extrabold tracking-[-0.01em] text-sign-ink shadow-[inset_0_0_0_2px_var(--sign),inset_0_0_0_3.5px_var(--sign-ink)]',
        className,
      )}
    >
      {children}
    </span>
  );
}
