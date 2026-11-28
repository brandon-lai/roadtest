import { cn } from 'cn';

/** A page section: its own heading, a short lede, then the thing itself. */
export function Section({ id, title, lede, children, className }: { id?: string; title: string; lede?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section id={id} aria-labelledby={id ? `${id}-title` : undefined} className={cn('mt-24 scroll-mt-6', className)}>
      <h2 id={id ? `${id}-title` : undefined} className="text-[clamp(1.6rem,3vw,2.07rem)] leading-[1.1] tracking-[-0.02em]">
        {title}
      </h2>
      {lede ? <div className="measure mt-3 text-ink-muted">{lede}</div> : null}
      <div className="mt-8">{children}</div>
    </section>
  );
}

export function Page({ children, className }: { children: React.ReactNode; className?: string }) {
  return <main className={cn('mx-auto max-w-[75rem] px-6 pt-12 lg:px-10 lg:pt-16', className)}>{children}</main>;
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <p role="status" className="py-24 text-center text-ink-muted">
      {label}…
    </p>
  );
}
