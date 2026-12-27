import { CheckCircle2, ExternalLink, HelpCircle, Search } from 'lucide-react';
import { useState } from 'react';
import type { BriefItem, NearbyPlace } from '../server/types';

const TONE = {
  ask: { label: 'Ask the landlord', icon: HelpCircle, cls: 'text-amber-300' },
  check: { label: 'Check yourself', icon: Search, cls: 'text-cyan-300' },
  good: { label: 'In its favour', icon: CheckCircle2, cls: 'text-emerald-300' },
} as const;

/** Facts from the Residential Tenancy Branch pages linked beside them, not from address data. */
const TENANCY_FACTS = [
  {
    text: 'A security deposit can be no more than half of the first month’s rent.',
    url: 'https://www2.gov.bc.ca/gov/content/housing-tenancy/residential-tenancies/starting-a-tenancy/deposits-fees',
  },
  {
    text: 'Walk through the unit with the landlord and record its condition before you move in.',
    url: 'https://www2.gov.bc.ca/gov/content/housing-tenancy/residential-tenancies/starting-a-tenancy/move-in-condition-inspection',
  },
  {
    text: 'You can ask for the locks to be changed at no charge if that was not done after the last tenant.',
    url: 'https://www2.gov.bc.ca/gov/content/housing-tenancy/residential-tenancies/starting-a-tenancy/locks-and-keys',
  },
];

const briefText = (title: string, items: BriefItem[], shareUrl: string | null): string =>
  [
    `Before you sign: ${title}`,
    ...items.map((i) => `- ${TONE[i.tone].label}: ${i.title}. ${i.evidence}`),
    ...(shareUrl ? ['', shareUrl] : []),
  ].join('\n');

export default function BriefSection({ title, items, shareUrl }: { title: string; items: BriefItem[]; shareUrl: string | null }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(briefText(title, items, shareUrl));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="space-y-3" aria-label="Before you sign">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[15px] font-semibold text-white">Before you sign</h3>
        {items.length > 0 && (
          <button type="button" onClick={copy} className="rounded-lg border border-white/12 px-2.5 py-1.5 text-[12px] text-slate-200 hover:bg-white/5">
            {copied ? 'Copied' : 'Copy checklist'}
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="text-[13px] text-slate-400">The records available here did not raise a specific question. That is not a clean bill of health: see Sources for what was not checked.</p>
      ) : (
        <ul className="divide-y divide-white/[0.06]">
          {items.map((item) => {
            const tone = TONE[item.tone];
            const Icon = tone.icon;
            return (
              <li key={item.id} className="flex gap-3 py-3 first:pt-0">
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${tone.cls}`} aria-hidden />
                <div className="min-w-0">
                  <p className={`text-[11px] font-medium ${tone.cls}`}>{tone.label}</p>
                  <p className="text-[14px] font-medium leading-snug text-slate-100">{item.title}</p>
                  <p className="mt-1 text-[12px] leading-snug text-slate-400">{item.evidence}</p>
                  {item.url && (
                    <a href={item.url} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-[12px] text-cyan-300 hover:underline">
                      See the city record <ExternalLink className="h-3 w-3" aria-hidden />
                    </a>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <details className="rounded-xl border border-white/[0.06] p-3">
        <summary className="cursor-pointer text-[13px] font-medium text-slate-100">Good to know for any BC tenancy</summary>
        <ul className="mt-2 space-y-2 text-[12px] leading-snug text-slate-400">
          {TENANCY_FACTS.map((f) => (
            <li key={f.url}>
              {f.text}{' '}
              <a href={f.url} target="_blank" rel="noreferrer" className="text-cyan-300 hover:underline">Province of BC</a>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

const KIND: Record<NearbyPlace['kind'], string> = {
  school: 'Schools',
  childcare: 'Child care',
  park: 'Parks',
  library: 'Libraries',
  community: 'Community centres',
};

export function NearbySection({ places, inVancouver }: { places: NearbyPlace[]; inVancouver: boolean }) {
  const kinds = (Object.keys(KIND) as Array<NearbyPlace['kind']>).filter((k) => places.some((p) => p.kind === k));
  if (kinds.length === 0) return null;
  return (
    <section className="space-y-2" aria-label="Daily life nearby">
      <h3 className="text-[15px] font-semibold text-white">Daily life nearby</h3>
      <dl className="space-y-3 text-[12px]">
        {kinds.map((kind) => (
          <div key={kind}>
            <dt className="text-slate-400">{KIND[kind]}</dt>
            {places.filter((p) => p.kind === kind).map((p) => (
              <dd key={`${p.name}-${p.lat}-${p.lng}`} className="flex justify-between gap-3 py-0.5 text-slate-200">
                <span className="truncate" title={p.detail ?? undefined}>{p.name}</span>
                <span className="tnum shrink-0 text-slate-500">{p.distanceM} m</span>
              </dd>
            ))}
          </div>
        ))}
      </dl>
      <p className="text-[11px] leading-snug text-slate-500">
        Straight-line distances. Not part of the score. {inVancouver ? '' : 'Parks, libraries and community centres are only listed for Vancouver so far.'}
      </p>
    </section>
  );
}
