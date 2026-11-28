import { use, useEffect } from 'react';
import { Link } from 'react-router';
import { Page, Section } from '@/components/section';
import { load } from '@/lib/data';
import { REPO } from '@/lib/format';

interface RuleInfo {
  id: string;
  kind: 'critical' | 'maneuver';
  title: string;
  cardText: string;
  definition: string;
}
interface RulesFile {
  rules: RuleInfo[];
  maxManeuverErrors: number;
  cone: { bandM: number; speedLimitMph: number; speedCeilingMph: number };
}

function RuleList({ rules }: { rules: RuleInfo[] }) {
  return (
    <dl className="divide-y divide-rule border-y border-rule">
      {rules.map((r) => (
        <div key={r.id} id={r.id} className="grid scroll-mt-6 gap-x-10 gap-y-2 py-5 md:grid-cols-[16rem_minmax(0,1fr)]">
          <dt className="font-extrabold">{r.title}</dt>
          <dd>
            <p className="measure">{r.definition}</p>
            {r.kind === 'critical' ? <p className="mt-2 text-sm text-ink-muted">A failed card reads “Failed: {r.cardText}”.</p> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default function Rules() {
  const f = use(load<RulesFile>('/data/rules.json'));
  useEffect(() => {
    document.title = 'The examiner’s rules: Road Test';
  }, []);
  const critical = f.rules.filter((r) => r.kind === 'critical');
  const maneuver = f.rules.filter((r) => r.kind === 'maneuver');
  return (
    <Page>
      <h1 className="text-[clamp(2.25rem,5vw,3.5rem)] leading-[1.05] tracking-[-0.03em]">The examiner’s rules</h1>
      <p className="measure mt-5 text-[1.1875rem] text-ink-muted">
        The examiner is code, and this page is generated from the file it runs: <a href={`${REPO}/blob/main/packages/bench-city/src/examiner/license.ts`}><code>examiner/license.ts</code></a>. A test passes with no critical errors and at most {f.maxManeuverErrors} maneuver errors, the rule on California’s Driving Performance Evaluation score sheet. The pre-drive checklist is skipped.
      </p>
      <Section id="critical" title="Critical errors end the test" lede="The examiner stops the test the moment one happens.">
        <RuleList rules={critical} />
      </Section>
      <Section id="maneuver" title="Maneuver errors are counted" lede={`Each one is marked with the time and place. ${f.maxManeuverErrors + 1} or more fail the test.`}>
        <RuleList rules={maneuver} />
      </Section>
      <Section id="cone" title="The cone course" lede="Practice course 1, a replica of DrivingBench’s parking-lot course, isolates steering at low speed.">
        <div className="measure space-y-4">
          <p>
            A 127 m path of cones runs up an aisle, across the lot and down another aisle into a 7 by 5 m finish zone. The speed cap is {f.cone.speedCeilingMph} mph. Progress is the furthest point along the path the car reaches with its centre within {f.cone.bandM} m of the centreline, the band DrivingBench used. Leaving the band ends the attempt.
          </p>
          <p>Hitting a cone is counted. Hitting the island, a parked car or the wall ends the attempt. The course is finished when the car stops inside the finish zone.</p>
          <p className="text-ink-muted">Practice courses 2 to 5 (parallel parking, a city block, a pedestrian crossing and a highway merge) aren’t built yet.</p>
        </div>
      </Section>
      <Section id="reference" title="How people do">
        <p className="measure">
          In a California DMV study of this test, experienced drivers failed 5% of the time and novice drivers 48%, with an average of 10.6 and 15.8 errors. The study is from the 1990s, so treat it as a rough reference only.
        </p>
      </Section>
      <Section id="flag" title="Disagree with a mark?">
        <p className="measure">
          The benchmark rests on the examiner marking fairly. Every replay has a score sheet with each mark’s time, and every mark can be flagged. <a href={`${REPO}/issues/new?title=${encodeURIComponent('Mark on <run name>')}`}>Open an issue</a> with the run name and the time, or <Link to="/runs">find the replay</Link> first.
        </p>
      </Section>
    </Page>
  );
}
