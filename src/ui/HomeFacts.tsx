import type { AreaRents, PropertyFacts } from '../server/types';

export function PropertySection({ property }: { property: PropertyFacts | null }) {
  if (!property) return null;
  const built =
    property.yearBuiltFirst === property.yearBuiltLast
      ? String(property.yearBuiltFirst)
      : `${property.yearBuiltFirst} to ${property.yearBuiltLast}`;
  const rows: Array<[string, string]> = [['Year built', built]];
  if (property.improvedYear) rows.push(['Last major improvement', String(property.improvedYear)]);
  if (property.zoning) rows.push(['Zoning', [property.zoning, property.zoningClass].filter(Boolean).join(' · ')]);
  return (
    <section className="space-y-2" aria-label="The building">
      <h3 className="text-[15px] font-semibold text-white">The building</h3>
      <dl className="text-[13px]">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3 py-0.5">
            <dt className="text-slate-400">{label}</dt>
            <dd className="tnum text-right text-slate-200">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-[11px] leading-snug text-slate-500">City of Vancouver property tax report, {property.reportYear}.</p>
    </section>
  );
}

export function RentsSection({ rents, attribution }: { rents: AreaRents | null; attribution?: string }) {
  if (!rents) return null;
  const caution = rents.units.some((u) => u.rent?.useWithCaution || u.vacancy?.useWithCaution);
  const mark = (cell: { useWithCaution: boolean }) => (cell.useWithCaution ? '*' : '');
  return (
    <section className="space-y-2" aria-label="Average rents in this area">
      <h3 className="text-[15px] font-semibold text-white">Average rents in this area</h3>
      <table className="w-full text-[13px]">
        <caption className="pb-1 text-left text-[12px] text-slate-400">
          {rents.zone}, {rents.surveyDate}
        </caption>
        <thead>
          <tr className="text-left text-[11px] text-slate-500">
            <th scope="col" className="py-1 font-medium">Unit</th>
            <th scope="col" className="py-1 text-right font-medium">Average rent</th>
            <th scope="col" className="py-1 text-right font-medium">Vacant</th>
          </tr>
        </thead>
        <tbody>
          {rents.units.map((u) => (
            <tr key={u.type} className="border-t border-white/[0.06]">
              <th scope="row" className="py-1.5 text-left font-normal text-slate-200">{u.type}</th>
              <td className="tnum py-1.5 text-right text-slate-200">
                {u.rent ? `$${u.rent.value.toLocaleString('en-CA')}${mark(u.rent)}` : <span className="text-slate-500">Not published</span>}
              </td>
              <td className="tnum py-1.5 text-right text-slate-200">
                {u.vacancy ? `${u.vacancy.value.toFixed(1)}%${mark(u.vacancy)}` : <span className="text-slate-500">Not published</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-[11px] leading-snug text-slate-500">
        Purpose-built rental apartments only, not condos or suites. Averages include long-term tenants, so new listings usually ask more. Not part of the score.
        {caution && ' * Less reliable estimate, use with caution.'}
      </p>
      {attribution && <p className="text-[11px] leading-snug text-slate-500">{attribution}</p>}
    </section>
  );
}
