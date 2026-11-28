import { Link } from 'react-router';
import { Page } from '@/components/section';
import { buttonVariants } from '@/components/ui/button';

export default function NotFound() {
  return (
    <Page className="pb-12">
      <p className="figures text-ink-muted">404</p>
      <h1 className="mt-3 text-[clamp(2.25rem,5vw,3.5rem)] leading-[1.05] tracking-[-0.03em]">Wrong turn.</h1>
      <p className="measure mt-5 text-[1.1875rem] text-ink-muted">There’s no page at this address. The examiner would mark it as a missed direction, but you can still head back.</p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link to="/" className={buttonVariants()}>
          Back to the leaderboard
        </Link>
        <Link to="/runs" className={buttonVariants({ variant: 'outline' })}>
          Browse replays
        </Link>
      </div>
    </Page>
  );
}
