import { Link } from 'react-router';
import { REPO } from '@/lib/format';

export function SiteFooter() {
  return (
    <footer className="mt-24 border-t border-rule">
      <div className="mx-auto grid max-w-[75rem] gap-6 px-6 py-10 text-sm text-ink-muted sm:grid-cols-[1fr_auto] lg:px-10">
        <div className="space-y-2">
          <p className="font-extrabold text-ink">Simulated. Not a real license.</p>
          <p className="measure">
            A pass in this simulator says nothing about driving on real roads. Road Test is not affiliated with the California DMV or with any model provider.
          </p>
        </div>
        <ul className="flex flex-wrap items-start gap-x-5 gap-y-2">
          <li>
            <Link to="/rules" className="text-ink-muted hover:text-ink">
              Scoring rules
            </Link>
          </li>
          <li>
            <Link to="/method" className="text-ink-muted hover:text-ink">
              Method and prompt
            </Link>
          </li>
          <li>
            <a href={REPO} className="text-ink-muted hover:text-ink">
              Source and run logs on GitHub
            </a>
          </li>
        </ul>
      </div>
    </footer>
  );
}
