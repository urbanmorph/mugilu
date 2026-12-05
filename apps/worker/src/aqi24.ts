// CPCB's AQI method from the hourly readings mugilu keeps (W25, 4 Dec 2026).
// CPCB's index averages each pollutant over its window: 24 hours for PM2.5, PM10, NO2, SO2 and NH3,
// 8 hours for CO and ozone, and wants at least 16 of the 24 hours. Sources differ on the minimum for
// the 8-hour pollutants; mugilu asks for 6 of 8, the same share. A valid index needs three
// pollutants, one of them PM2.5 or PM10; fewer is "partial" here (the owner chose to show it,
// flagged, for the PM-only sensors). A station without the hours keeps its 1-hour AQI, flagged.
// Each hourly refresh records one reading per station per hour in a rolling store (R2), so the
// averages need no reads of the archive.

import { aqiBand, computeAqi, subIndex } from "./aqi";
import type { NormalizedStation } from "./types";

/** Where the rolling store lives, in mugilu's R2: outside data/, which /data/ serves publicly. The
 *  private networks' hourly readings stay private, as in the hourly archive. */
export const AIR_HOURS_KEY = "state/air-hours.json";

const POLLUTANTS = ["pm25", "pm10", "no2", "so2", "co", "o3", "nh3"] as const;
type Pollutant = (typeof POLLUTANTS)[number];
/** CPCB's averaging window (hours) and the hours of it a mean needs. */
const WINDOW: Record<Pollutant, [hours: number, needs: number]> = {
  pm25: [24, 16],
  pm10: [24, 16],
  no2: [24, 16],
  so2: [24, 16],
  nh3: [24, 16],
  co: [8, 6],
  o3: [8, 6],
};
const HOUR = 3_600_000;

/** Each station's readings by UTC hour ("2026-12-04T13"), values in POLLUTANTS order (null: none). */
export type AirHours = { v: 1; stations: Record<string, Record<string, (number | null)[]>> };

const hourOf = (t: number) => new Date(t).toISOString().slice(0, 13);

/** The store with this run's readings added (one per station per hour, the latest kept) and
 *  every hour older than 24 hours before `now` dropped. */
export function recordHour(store: AirHours | null, stations: NormalizedStation[], now: number): AirHours {
  const oldest = hourOf(now - 23 * HOUR);
  const out: AirHours = { v: 1, stations: {} };
  for (const [id, hours] of Object.entries(store?.stations ?? {})) {
    const kept = Object.entries(hours).filter(([h]) => h >= oldest);
    if (kept.length) out.stations[id] = Object.fromEntries(kept);
  }
  for (const s of stations) {
    const t = s.ts ? Date.parse(s.ts) : NaN;
    if (!Number.isFinite(t) || hourOf(t) < oldest) continue;
    const values = POLLUTANTS.map((k) => {
      const v = s.pollutants[k];
      return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
    });
    if (values.every((v) => v == null)) continue;
    (out.stations[s.id] ??= {})[hourOf(t)] = values;
  }
  return out;
}

/** How a station's AQI was reached. */
export type RollingAqi = { aqi: number; basis: "24h"; hours: number; partial: boolean; pollutant_count: number };

/** The station's AQI by CPCB's method over the hours before `now`, or null when neither PM2.5 nor
 *  PM10 has the hours it needs. */
export function rollingAqi(store: AirHours | null, id: string, now: number): RollingAqi | null {
  const hours = Object.entries(store?.stations[id] ?? {});
  const subs: [Pollutant, number][] = [];
  for (const [i, k] of POLLUTANTS.entries()) {
    const [span, needs] = WINDOW[k];
    const from = hourOf(now - (span - 1) * HOUR); // the window's first hour: `span` hours up to now's
    const values = hours.filter(([h, v]) => h >= from && v[i] != null).map(([, v]) => v[i]!);
    if (values.length < needs) continue;
    const s = subIndex(k, values.reduce((a, b) => a + b, 0) / values.length);
    if (s != null) subs.push([k, s]);
  }
  // CPCB's index rests on PM: without PM2.5 or PM10 among the averages there is no 24-hour AQI
  // (5 Dec 2026: ozone alone, at 6 of 8 hours, read Delhi "moderate" under PM2.5 at 164).
  if (!subs.some(([k]) => k === "pm25" || k === "pm10")) return null;
  const day = hourOf(now - 23 * HOUR);
  return {
    aqi: Math.max(...subs.map(([, s]) => s)),
    basis: "24h",
    hours: hours.filter(([h]) => h >= day).length,
    partial: subs.length < 3,
    pollutant_count: subs.length,
  };
}

/** Whether a set of pollutants falls short of a valid CPCB index (fewer than three, or no PM). */
function short(p: NormalizedStation["pollutants"]): boolean {
  const ks = POLLUTANTS.filter((k) => typeof p[k] === "number");
  return ks.length < 3 || !ks.some((k) => k === "pm25" || k === "pm10");
}

/** Each station with its AQI by CPCB's method where its hours allow, else its 1-hour AQI, flagged;
 *  the 1-hour AQI is kept beside it either way (`aqi_1h`). */
export function withRollingAqi(
  stations: NormalizedStation[],
  store: AirHours | null,
  now: number,
): NormalizedStation[] {
  return stations.map((s) => {
    const hourly = computeAqi(s.pollutants);
    const r = rollingAqi(store, s.id, now);
    if (r)
      return {
        ...s,
        aqi: r.aqi,
        band: aqiBand(r.aqi),
        aqi_basis: r.basis,
        aqi_hours: r.hours,
        aqi_partial: r.partial,
        pollutant_count: r.pollutant_count,
        aqi_1h: hourly,
      };
    return {
      ...s,
      aqi: hourly,
      band: aqiBand(hourly),
      aqi_basis: "1h",
      aqi_hours: 1,
      aqi_partial: short(s.pollutants),
      pollutant_count: POLLUTANTS.filter((k) => typeof s.pollutants[k] === "number").length,
      aqi_1h: hourly,
    };
  });
}

type R2Like = {
  get(k: string): Promise<{ text(): Promise<string> } | null>;
  put(k: string, v: string): Promise<unknown>;
};

/** The hourly refresh's step: this hour added to the rolling store in R2, each station's AQI by
 *  CPCB's method where it can be. A missing, corrupt or unreachable store only costs the averages
 *  (the stations keep their 1-hour AQI); it never fails the refresh. */
export async function rollAir(
  env: { OAQ_R2: R2Like },
  stations: NormalizedStation[],
  now: number,
): Promise<NormalizedStation[]> {
  let store: AirHours | null = null;
  try {
    const obj = await env.OAQ_R2.get(AIR_HOURS_KEY);
    const parsed = obj ? (JSON.parse(await obj.text()) as AirHours) : null;
    store = parsed?.v === 1 && parsed.stations ? parsed : null;
  } catch (e) {
    console.error(`[air-hours] read failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const next = recordHour(store, stations, now);
  try {
    await env.OAQ_R2.put(AIR_HOURS_KEY, JSON.stringify(next));
  } catch (e) {
    console.error(`[air-hours] write failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  return withRollingAqi(stations, next, now);
}
