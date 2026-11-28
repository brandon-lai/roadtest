import { use, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Page, Section } from '@/components/section';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { load, type Prompts } from '@/lib/data';
import { REPO } from '@/lib/format';

const COURSES = [
  { value: 'license-test', label: 'License test' },
  { value: 'cone-course', label: 'Cone course' },
] as const;

function Choice({ label, value, options, onChange }: { label: string; value: string; options: ReadonlyArray<{ value: string; label: string }>; onChange: (v: string) => void }) {
  return (
    <ToggleGroup value={[value]} onValueChange={(v: string[]) => v[0] && onChange(v[0])} aria-label={label} className="gap-1">
      {options.map((o) => (
        <ToggleGroupItem key={o.value} value={o.value} className="h-11 rounded-md border border-rule-strong bg-raised px-4 text-[0.9375rem] data-[pressed]:border-ink data-[pressed]:bg-ink data-[pressed]:text-paper">
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export default function Method() {
  const prompts = use(load<Prompts>('/data/prompts.json'));
  const [course, setCourse] = useState<string>('license-test');
  const [mode, setMode] = useState<string>('paused');
  useEffect(() => {
    document.title = 'Method: Road Test';
  }, []);
  const p = prompts[course]!;
  return (
    <Page>
      <h1 className="text-[clamp(2.25rem,5vw,3.5rem)] leading-[1.05] tracking-[-0.03em]">Method</h1>
      <p className="measure mt-5 text-[1.1875rem] text-ink-muted">
        One prompt, one set of tools and one harness for every model. Everything here is open: the <a href={REPO}>harness, routes and run logs</a> are on GitHub.
      </p>

      <Section id="sees" title="What a model sees">
        <div className="measure space-y-4">
          <p>
            A pixel-art view from the driver’s seat: the scene is drawn at 256 by 144, reduced to a fixed palette and sent as a 512 by 288 PNG with hard pixel edges. The front view has a rearview mirror inset. Left, right and rear views come on request, and each one is logged, which is how the examiner knows whether a model checked before a lane change. A viewer’s chase camera exists only for replays and is never sent.
          </p>
          <p>
            With each frame comes the car’s state: speed, the speed limit, steering angle, signal, time left on the running command and anything the examiner said. Small frames keep image tokens cheap. Only the newest frames stay in the conversation; older ones become a short note.
          </p>
        </div>
      </Section>

      <Section id="prompt" title="The prompt" lede="The same system prompt goes to every model. Mode changes one paragraph.">
        <div className="flex flex-wrap gap-4">
          <Choice label="Course" value={course} options={COURSES} onChange={setCourse} />
          <Choice
            label="Mode"
            value={mode}
            options={[
              { value: 'paused', label: 'Paused' },
              { value: 'realtime', label: 'Real time' },
            ]}
            onChange={setMode}
          />
        </div>
        <pre className="mt-5 max-h-[36rem] overflow-auto overscroll-contain rounded-md border border-rule bg-raised p-5 text-sm leading-[1.6] whitespace-pre-wrap">{mode === 'paused' ? p.paused : p.realtime}</pre>
        <h3 className="mt-10 text-[1.3125rem] tracking-[-0.01em]">Tools</h3>
        <p className="measure mt-2 text-ink-muted">Function-calling schemas, mapped to each provider’s format by its adapter. A command replaces the one running; when it expires, the car brakes.</p>
        <pre className="mt-4 max-h-[30rem] overflow-auto overscroll-contain rounded-md border border-rule bg-raised p-5 text-sm leading-[1.6]">{JSON.stringify(p.tools, null, 2)}</pre>
      </Section>

      <Section id="modes" title="Paused and real time">
        <div className="measure space-y-4">
          <p>
            <strong className="font-extrabold">Paused.</strong> The world only moves while a command runs, and freezes again when it expires or the examiner speaks. A model can think as long as it likes, so the result measures driving judgment.
          </p>
          <p>
            <strong className="font-extrabold">Real time.</strong> The world runs on the wall clock, and the car keeps carrying out its last command while the model thinks. Every result is reported for both, and the gap between them is response speed. Real-time attempts never share a provider key with other jobs, so throttling doesn’t distort think time.
          </p>
        </div>
      </Section>

      <Section id="determinism" title="Same seed, same commands, same drive">
        <div className="measure space-y-4">
          <p>
            The simulator advances in fixed steps of 1/60 s, with physics from a deterministic build of Rapier 2D and all randomness from one seeded generator per run. Traffic, signal timing and pedestrians come from each route’s seed, so every model meets the same ten situations.
          </p>
          <p>
            A run log holds every input stamped with the step it took effect on, every model message and frame, and a hash of the world state every second. A replay re-simulates the run from those inputs and checks each hash. If one ever differs, the replay page says so.
          </p>
        </div>
      </Section>

      <Section id="harness" title="The harness">
        <ul className="measure list-disc space-y-2 pl-5">
          <li>One adapter per provider: Anthropic, OpenAI, Google, xAI, and OpenRouter for open-weight models.</li>
          <li>Models are pinned to dated snapshot ids. Each run records the snapshot the provider reports, the reasoning setting and the prompt version.</li>
          <li>Reasoning is left at each provider’s default, and the setting is logged.</li>
          <li>Timeouts and retries with backoff, a token limit per attempt, a turn limit and a spending cap per provider key.</li>
          <li>Every command must carry a reason. It becomes the replay caption.</li>
          <li>A model that declines to drive counts as a failed attempt and is listed as a refusal.</li>
        </ul>
      </Section>

      <Section id="cost" title="Cost">
        <div className="measure space-y-4">
          <p>
            Cost per run is calls times (image tokens plus text tokens) times the provider’s list price. Frames are the biggest part, which is why they’re small. Cost is measured on the first route before scaling up; no model run has been priced yet.
          </p>
          <p className="text-ink-muted">If it runs high, the levers are smaller frames, fewer side-view calls or a text-only state mode.</p>
        </div>
      </Section>

      <Section id="decisions" title="Decisions">
        <dl className="divide-y divide-rule border-y border-rule">
          {[
            ['Name', 'Road Test. It says what happens, and the license card carries it.'],
            ['California only, or other states too?', 'California only for now, because its score sheet is published in detail and the pass rule is unambiguous. New York publishes its error categories but not their point values, so it would arrive as a separate track with its own weights, not mixed into this pass rate.'],
            ['Default reasoning effort, or maximum?', 'Provider defaults, logged on every run. It’s what most people use, and it keeps the comparison to one setting per model. A maximum-effort run can be a separate column, never a silent swap.'],
            ['An agent-harness track (Claude Code, Codex, Cursor)?', 'Not yet. The plain-API track comes first, so every model gets the same prompt and the same tools. An agent track would rank products rather than models, so it would be its own leaderboard.'],
          ].map(([q, a]) => (
            <div key={q} className="grid gap-x-10 gap-y-2 py-5 md:grid-cols-[18rem_minmax(0,1fr)]">
              <dt className="font-extrabold">{q}</dt>
              <dd className="measure text-ink-muted">{a}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-6 text-ink-muted">
          The full decision log is in <a href={`${REPO}/blob/main/docs/decisions.md`}><code>docs/decisions.md</code></a>.
        </p>
      </Section>

      <Section id="run" title="Run it yourself">
        <pre className="overflow-auto rounded-md border border-rule bg-raised p-5 text-sm leading-[1.7]">{`pnpm install
pnpm runner calibrate          # reference drivers on every route
pnpm runner dry-run            # the whole model path with a mock policy
export OPENAI_API_KEY=...      # and ANTHROPIC_API_KEY, XAI_API_KEY, ...
pnpm runner batch              # 10 attempts per model per course
pnpm runner publish --import   # rebuild the leaderboard and cards
pnpm runner clips              # vertical clips (needs ffmpeg)`}</pre>
        <p className="mt-4 text-ink-muted">
          Or <Link to="/drive">take the test yourself</Link>.
        </p>
      </Section>
    </Page>
  );
}
