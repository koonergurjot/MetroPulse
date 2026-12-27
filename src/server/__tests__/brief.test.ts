import { describe, expect, it } from 'vitest';
import { addressKey } from '../address.ts';
import { buildBrief, type BriefInputs } from '../brief.ts';
import type { CivicRecord } from '../types.ts';

const record = (over: Partial<CivicRecord> = {}): CivicRecord => ({
  id: 'r', kind: 'permit', title: 'New Building', detail: '1 Main St', date: '2026-10-01', distanceM: 90, lat: 49.28, lng: -123.1, ...over,
});
const inputs = (over: Partial<BriefInputs> = {}): BriefInputs => ({
  building: { checked: false, record: null }, property: null, rents: null, permits: null, roadEvents: [], floodplain: null, transit: null, nearby: [], ...over,
});
const ids = (over: Partial<BriefInputs>) => buildBrief(inputs(over)).map((i) => i.id);

describe('addressKey', () => {
  it('matches geocoder and city spellings of one address', () => {
    expect(addressKey('1826 Adanac St, Vancouver, BC')).toBe(addressKey('1826 ADANAC STREET'));
    expect(addressKey('UNIT 5 -- 1826 Adanac St, Vancouver, BC')).toBe('1826 ADANAC');
    expect(addressKey('100 Hastings St W, Vancouver, BC')).toBe(addressKey('100 W HASTINGS STREET'));
  });
  it('keeps different directions and numbers apart', () => {
    expect(addressKey('100 E HASTINGS ST')).not.toBe(addressKey('100 W HASTINGS ST'));
    expect(addressKey('100 MAIN ST')).not.toBe(addressKey('1000 MAIN ST'));
  });
  it('returns null without a civic number', () => {
    expect(addressKey('Main St, Vancouver')).toBeNull();
  });
});

describe('buildBrief', () => {
  it('says nothing when no source answered', () => {
    expect(ids({})).toEqual([]);
  });
  it('separates a listed building, an unlisted one and one that was not checked', () => {
    expect(ids({ building: { checked: true, record: record({ title: '1826 ADANAC STREET' }) } })).toEqual(['building-issues']);
    expect(ids({ building: { checked: true, record: null } })).toEqual(['building-clear']);
    expect(ids({ building: { checked: false, record: null } })).toEqual([]);
  });
  it('only raises construction within 200 m', () => {
    expect(ids({ permits: [record({ distanceM: 201 })] })).toEqual([]);
    expect(ids({ permits: [record({ distanceM: 200 })] })).toEqual(['construction']);
  });
  it('asks about upgrades only in older buildings', () => {
    const facts = { improvedYear: null, zoning: 'RM-4', zoningClass: null, reportYear: 2026 };
    expect(ids({ property: { ...facts, yearBuiltFirst: 1959, yearBuiltLast: 1959 } })).toEqual(['older-building']);
    expect(ids({ property: { ...facts, yearBuiltFirst: 1990, yearBuiltLast: 1990 } })).toEqual([]);
  });
  it('quotes only area rents that are reliable', () => {
    const unit = (type: string, value: number | null, useWithCaution = false) => ({ type, rent: value === null ? null : { value, useWithCaution }, vacancy: null });
    const rents = (units: ReturnType<typeof unit>[]) => ({ zone: 'Zone', surveyDate: 'October 2026', units });
    const [item] = buildBrief(inputs({ rents: rents([unit('Studio', 1500, true), unit('1 bedroom', 1736), unit('2 bedroom', null)]) }));
    expect(item.evidence).toContain('1 bedroom $1,736');
    expect(item.evidence).not.toMatch(/Studio|2 bedroom/);
    expect(ids({ rents: rents([unit('Studio', 1500, true)]) })).toEqual([]);
  });
  it('puts questions before reassurance', () => {
    const tones = buildBrief(inputs({
      building: { checked: true, record: null },
      permits: [record()],
      floodplain: { name: 'Designated Floodplain', description: null, url: null },
    })).map((i) => i.tone);
    expect(tones).toEqual(['ask', 'check', 'good']);
  });
  it('flags a stop with little scheduled service', () => {
    const stop = { stopId: '1', code: null, name: 'Quiet Rd', lat: 49.2, lng: -123, distanceM: 200, weekdayTrips: 12, routes: ['C1'] };
    const transit = { stops: [stop], departures: [], medianDelaySec: null, lateShare: null, alerts: [], feedTimestamp: null };
    expect(ids({ transit })).toEqual(['transit-thin']);
    expect(ids({ transit: { ...transit, stops: [{ ...stop, weekdayTrips: 150 }] } })).toEqual(['transit-frequent']);
  });
});
