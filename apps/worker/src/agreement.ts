import type { Env } from "./index";
import { AIR_DAILY_PREFIX, type AirDay, readJson } from "./airdaily";
import { daysTo, istIsoDay } from "./ist";
import { reason } from "./logs";
import { median } from "./num";
import { AGREE_INDIA, excludedStations, INDIA_PM25, MIN_READINGS, neighbours, positioned } from "./pm25day";

// How far to trust a day's PM2.5 against India's limit (W27 build 2, 6 Dec 2026), from mugilu's
// own daily air record, nothing imported.
//
// India: of the days two CPCB monitors within 2 km both had a day (16 or more readings), the share
// on the same side of 60 µg/m³. The place pages' uncertainty line says it ("about 1 day in 5").
// Measured once a month over the last 90 days, so it follows the seasons; under 200 pair-days it
// keeps the last figure, so a thin month cannot swing it.
//
// Each station: of its days with another station within 2 km (any network), the share on the same
// side of 60 as the median of those stations; its station page says it from 14 days. And whether
// the fault guard (pm25day.ts) leaves it out this week, checked every day.

export const AGREEMENT_KEY = "stats/agreement.json";
const PAIR_KM = 2;
const WINDOW = 90;
const WEEK = 7;
const MIN_PAIR_DAYS = 200;
/** A station's line needs this many days with a neighbour. */
export const MIN_STATION_DAYS = 14;
const DAY = 86_400_000;

type Count = { d: number; same: number };
export interface Agreement {
  /** The India month (YYYY-MM) it was measured in, and the days it read. */
  month: string;
  from: string;
  to: string;
  india: { pairs: number; pair_days: number; same: number; agree: number };
  /** Stations with 14 or more days with a neighbour. */
  stations: Record<string, Count>;
  /** Left out by the fault guard over the 7 days to `excluded_on`. */
  excluded: string[];
  excluded_on: string;
}

const over = (v: number) => v > INDIA_PM25;
const isCpcb = (id: string) => id.startsWith("cpcb-");

/** A running count over days of air: CPCB pairs within 2 km, and each station against its neighbours. */
class Tally {
  pairs = new Set<string>();
  pair_days = 0;
  same = 0;
  stations: Record<string, Count> = {};
  add(air: AirDay): void {
    const all = positioned(air, MIN_READINGS);
    const near = neighbours(all, PAIR_KM);
    for (const p of all) {
      const others = near.get(p.id)!;
      if (!others.length) continue;
      const c = (this.stations[p.id] ??= { d: 0, same: 0 });
      c.d++;
      if (over(p.pm) === over(median(others.map((q) => q.pm)))) c.same++;
      if (!isCpcb(p.id)) continue;
      for (const q of others)
        if (isCpcb(q.id) && q.id > p.id) {
          this.pairs.add(`${p.id} ${q.id}`);
          this.pair_days++;
          if (over(p.pm) === over(q.pm)) this.same++;
        }
    }
  }
  get india() {
    return { pairs: this.pairs.size, pair_days: this.pair_days, same: this.same };
  }
}

/** The counts over some days of air (a missing day counts as neither). */
export function measureAgreement(days: (AirDay | null)[]): { india: Tally["india"]; stations: Record<string, Count> } {
  const t = new Tally();
  for (const air of days) if (air) t.add(air);
  return { india: t.india, stations: t.stations };
}

/** The India figure: the share on the same side, or the last one when there are too few pair-days. */
export function indiaAgreement(c: { pair_days: number; same: number }, last: number | null): number {
  return c.pair_days >= MIN_PAIR_DAYS ? Math.round((c.same / c.pair_days) * 1000) / 1000 : (last ?? AGREE_INDIA);
}

/** A station's line for its page: its agreement (from 14 days) and whether it is left out; null: nothing to say. */
export interface StationAgreement {
  d?: number;
  same?: number;
  excluded: boolean;
}
export function stationAgreement(a: Agreement | null, id: string): StationAgreement | null {
  if (!a) return null;
  const c = a.stations[id];
  const excluded = a.excluded.includes(id);
  if (c && c.d >= MIN_STATION_DAYS) return { ...c, excluded };
  return excluded ? { excluded } : null;
}

export const loadAgreement = (env: Env) => readJson<Agreement>(env, AGREEMENT_KEY);

export interface AgreementRun {
  measured: boolean;
  checked: boolean;
}

/** Measure the month's agreement if not yet done this month, and check this week's sensors if not
 *  yet done for yesterday; write the file when either changed. Never throws. */
export async function collectAgreement(env: Env, o: { now?: number } = {}): Promise<AgreementRun> {
  const { now = Date.now() } = o;
  const t0 = Date.now();
  const run: AgreementRun = { measured: false, checked: false };
  try {
    const month = istIsoDay(now).slice(0, 7);
    const to = istIsoDay(now - DAY);
    const last = await loadAgreement(env);
    const measure = last?.month !== month;
    const check = last?.excluded_on !== to;
    if (!measure && !check) return run;
    const days = daysTo(to, measure ? WINDOW : WEEK);
    // One day at a time, so a run holds a day's air, not 90.
    const tally = measure ? new Tally() : null;
    const week: (AirDay | null)[] = [];
    for (const [i, d] of days.entries()) {
      const air = await readJson<AirDay>(env, `${AIR_DAILY_PREFIX}${d}.json.gz`).catch(() => null);
      if (i >= days.length - WEEK) week.push(air);
      if (air) tally?.add(air);
    }
    const m = tally && {
      india: tally.india,
      stations: Object.fromEntries(Object.entries(tally.stations).filter(([, c]) => c.d >= MIN_STATION_DAYS)),
    };
    const out: Agreement = {
      month: m ? month : last!.month,
      from: m ? days[0] : last!.from,
      to: m ? to : last!.to,
      india: m ? { ...m.india, agree: indiaAgreement(m.india, last?.india.agree ?? null) } : last!.india,
      stations: m ? m.stations : last!.stations,
      excluded: [...excludedStations(week)].sort(),
      excluded_on: to,
    };
    await env.OAQ_R2.put(AGREEMENT_KEY, JSON.stringify(out), { httpMetadata: { contentType: "application/json" } });
    run.measured = !!m;
    run.checked = check || !!m;
    console.log(
      `[agreement] ${m ? `${out.from} to ${out.to}: ${out.india.pair_days} CPCB pair-days, ${Math.round(out.india.agree * 100)}% agree, ${Object.keys(out.stations).length} stations; ` : ""}${out.excluded.length} sensors left out (${Date.now() - t0} ms)`,
    );
  } catch (e) {
    console.error(`[agreement] failed: ${reason(e)}`);
  }
  return run;
}
