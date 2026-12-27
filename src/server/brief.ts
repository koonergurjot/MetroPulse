/**
 * The "Before you sign" brief: public records turned into questions.
 *
 * Every item names the record behind it. Nothing here claims a unit is safe,
 * and a source that did not answer produces no item, not a reassuring one.
 */
import type { AreaRents, BriefItem, CivicRecord, NearbyPlace, PropertyFacts, PulseResponse, TransitSnapshot } from './types.ts';

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

export interface BriefInputs {
  /** Result of looking this exact address up on the city's rental list. */
  building: { checked: boolean; record: CivicRecord | null };
  property: PropertyFacts | null;
  rents: AreaRents | null;
  permits: CivicRecord[] | null;
  roadEvents: CivicRecord[];
  floodplain: PulseResponse['floodplain'];
  transit: TransitSnapshot | null;
  nearby: NearbyPlace[];
}

/** Buildings older than this get a question about what has been renewed. */
const OLDER_BUILDING_BEFORE = 1990;

export function buildBrief(input: BriefInputs): BriefItem[] {
  const items: BriefItem[] = [];

  if (input.building.checked) {
    const match = input.building.record;
    if (match) {
      items.push({
        id: 'building-issues',
        tone: 'ask',
        title: 'Ask which bylaw issues at this building are still open',
        evidence: `The city lists ${match.title} with ${match.detail}.`,
        url: match.url,
      });
    } else {
      items.push({
        id: 'building-clear',
        tone: 'good',
        title: 'This address is not on the city’s list of rental buildings with open issues',
        evidence: 'The list covers licensed rental buildings with 5 or more units. It does not cover condos, suites or unreported problems.',
      });
    }
  }

  const { property } = input;
  if (property && property.yearBuiltFirst < OLDER_BUILDING_BEFORE) {
    const several = property.yearBuiltFirst !== property.yearBuiltLast;
    items.push({
      id: 'older-building',
      tone: 'ask',
      title: 'Ask when the plumbing, wiring, heating and windows were last updated',
      evidence:
        `City property records show ${several ? `buildings here from ${property.yearBuiltFirst} to ${property.yearBuiltLast}` : `it was built in ${property.yearBuiltFirst}`}` +
        `${property.improvedYear ? `, with a major improvement in ${property.improvedYear}` : ''}.`,
    });
  }

  const priced = (input.rents?.units ?? []).filter((u) => u.rent && !u.rent.useWithCaution);
  if (input.rents && priced.length > 0) {
    items.push({
      id: 'area-rent',
      tone: 'check',
      title: 'Compare the asking rent with the area average',
      evidence: `${input.rents.zone}, ${input.rents.surveyDate}: ${priced.map((u) => `${u.type} $${u.rent!.value.toLocaleString('en-CA')}`).join(', ')}. Averages include long-term tenants, so new listings usually ask more.`,
    });
  }

  const close = (input.permits ?? []).filter((p) => p.distanceM <= 200);
  if (close.length > 0) {
    const [first] = close;
    items.push({
      id: 'construction',
      tone: 'ask',
      title: 'Ask how long nearby construction will last, and which side the unit faces',
      evidence: `${plural(close.length, 'major permit')} within 200 m in the last year. Closest: ${first.title.toLowerCase()}, ${first.detail ?? 'address not given'}, ${first.distanceM} m away${first.date ? `, issued ${first.date}` : ''}.`,
    });
  }

  if (input.floodplain) {
    items.push({
      id: 'floodplain',
      tone: 'check',
      title: 'Check that your tenant insurance covers flooding, and where storage and parking are',
      evidence: `This point is inside a mapped ${input.floodplain.name}.`,
      url: input.floodplain.url ?? undefined,
    });
  }

  const roadwork = input.roadEvents.filter((r) => r.distanceM <= 400);
  if (roadwork.length > 0) {
    items.push({
      id: 'roadwork',
      tone: 'check',
      title: 'Visit on a weekday morning to hear the street work',
      evidence: `${roadwork[0].title}, ${roadwork[0].distanceM} m away. ${roadwork[0].detail ?? ''}`.trim(),
      url: roadwork[0].url,
    });
  }

  const stops = input.transit?.stops ?? [];
  if (input.transit && stops.length === 0) {
    items.push({ id: 'transit-none', tone: 'check', title: 'Plan for a car or a longer walk', evidence: 'No TransLink stop is within the search area.' });
  } else if (stops.some((s) => s.weekdayTrips !== undefined)) {
    const busiest = stops.reduce((a, b) => ((b.weekdayTrips ?? 0) > (a.weekdayTrips ?? 0) ? b : a));
    const trips = busiest.weekdayTrips ?? 0;
    const evidence = `${busiest.name}, ${busiest.distanceM} m away, has ${trips} scheduled weekday departures.`;
    if (trips < 40) items.push({ id: 'transit-thin', tone: 'check', title: 'Check the last bus home before you commit', evidence });
    else if (trips >= 120) items.push({ id: 'transit-frequent', tone: 'good', title: 'Frequent transit is close by', evidence });
  }

  const park = input.nearby.find((p) => p.kind === 'park');
  if (park && park.distanceM <= 500) {
    items.push({ id: 'park', tone: 'good', title: 'There is a park within a short walk', evidence: `${park.name}, ${park.distanceM} m away.` });
  }

  const order = { ask: 0, check: 1, good: 2 } as const;
  return items.sort((a, b) => order[a.tone] - order[b.tone]);
}
