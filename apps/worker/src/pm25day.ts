import type { AirDay, StationDay } from "./airdaily";
import { haversineKm } from "./near";
import { median, r1 } from "./num";

// Days over the limit (W27, 5 Dec 2026): a place's day of PM2.5 against the 24-hour limits, WHO's
// guideline (15 µg/m³) and India's standard (60 µg/m³), from the daily air record.
//
// Every network counts the same. A benchmark of 51 days (supporting-docs/analysis) found two CPCB
// monitors within 2 km on the same side of 60 on 79% of days, a low-cost sensor and CPCB on 74 to
// 78%, so no network is the reference. Single sensors do fail (stuck, near zero, or several times
// the stations around them, a CPCB monitor among them), so each sensor is checked against its
// own neighbours: one that failed on 3 of its last 7 days is left out.
//
// A place's day is the median of the stations that count: 16 or more readings that day (CPCB's
// 16 of 24 hours), and not left out. Within 5 km where 20 or more stations lie within 25 km (a
// metro, where one figure for 25 km would hide most of the city), else within 25 km; a metro
// point with nothing within 5 km falls back to 25 km.

/** WHO's 2021 air quality guideline, 24-hour PM2.5 (µg/m³). */
export const WHO_PM25 = 15;
/** India's National Ambient Air Quality Standard (CPCB, 2009), 24-hour PM2.5 (µg/m³). */
export const INDIA_PM25 = 60;
/** How often two monitors within 2 km fall on the same side of India's limit (CPCB pairs, 15 Oct to
 *  4 Dec 2026). Said with the count, so it reads as approximate. */
export const AGREE_INDIA = 0.79;

/** CPCB's 16 of 24 hours: a station's day counts with this many readings. */
export const MIN_READINGS = 16;
const WIDE_KM = 25;
const METRO_KM = 5;
const METRO_STATIONS = 20;
/** The neighbours a sensor is compared with, and how far from their median is a fault. */
const NEIGHBOUR_KM = 10;
const FAR = 3;
const NEAR_ZERO = 2;
/** Faulty on this many of the last 7 days: left out. */
const BAD_DAYS = 3;

export type Pos = { id: string; lat: number; lon: number; pm: number };

/** The stations with a PM2.5 day and a position (with `minReadings`, only those with that many). */
export function positioned(air: AirDay, minReadings = 0): Pos[] {
  const out: Pos[] = [];
  for (const [id, s] of Object.entries(air.stations))
    if (s.lat != null && s.lon != null && typeof s.pm25_mean === "number" && s.n >= minReadings)
      out.push({ id, lat: s.lat, lon: s.lon, pm: s.pm25_mean });
  return out;
}

/** Cells of 0.15° (at least 13.5 km across over India), so a station's neighbours within 10 km are
 *  in its own cell or the 8 around it. */
const CELL = 0.15;
const cellOf = (lat: number, lon: number): [number, number] => [Math.floor(lat / CELL), Math.floor(lon / CELL)];

/** Each station's others within `km` (at most 13 km, the grid's reach). */
export function neighbours(all: Pos[], km: number): Map<string, Pos[]> {
  const grid = new Map<string, Pos[]>();
  for (const p of all) {
    const k = cellOf(p.lat, p.lon).join();
    grid.set(k, [...(grid.get(k) ?? []), p]);
  }
  const out = new Map<string, Pos[]>();
  for (const p of all) {
    const [ci, cj] = cellOf(p.lat, p.lon);
    const near: Pos[] = [];
    for (let i = ci - 1; i <= ci + 1; i++)
      for (let j = cj - 1; j <= cj + 1; j++)
        for (const q of grid.get(`${i},${j}`) ?? [])
          if (q.id !== p.id && haversineKm(p.lat, p.lon, q.lat, q.lon) <= km) near.push(q);
    out.set(p.id, near);
  }
  return out;
}

/** The stations whose day was a fault: under 2 µg/m³, the same value all day, or more than 3 times
 *  or under a third of the median of the other stations within 10 km (when there are 2 or more). */
export function faultyOn(air: AirDay): Set<string> {
  const all = positioned(air);
  const near = neighbours(all, NEIGHBOUR_KM);
  const out = new Set<string>();
  for (const p of all) {
    const s: StationDay = air.stations[p.id];
    const others = near.get(p.id)!.map((q) => q.pm);
    if (p.pm < NEAR_ZERO || (s.n > 1 && s.pm25_max === s.pm25_mean)) out.add(p.id);
    else if (others.length >= 2) {
      const m = median(others);
      if (p.pm > m * FAR || p.pm < m / FAR) out.add(p.id);
    }
  }
  return out;
}

/** The stations left out of a day's count: faulty on 3 or more of the last 7 days (the day itself
 *  and the 6 before it; a missing day counts as neither). */
export function excludedStations(week: (AirDay | null)[]): Set<string> {
  const bad = new Map<string, number>();
  for (const d of week) if (d) for (const id of faultyOn(d)) bad.set(id, (bad.get(id) ?? 0) + 1);
  return new Set([...bad].filter(([, n]) => n >= BAD_DAYS).map(([id]) => id));
}

export interface PlacePm25 {
  /** The day's PM2.5 (µg/m³): the median of the stations that count. */
  pm25: number;
  pm25_stations: number;
  /** The radius used: 5 (a metro) or 25 km. */
  pm25_km: number;
  /** The nearest station that counted (km). */
  pm25_nearest_km: number;
}

/** A place's PM2.5 day, or null when no station counts. */
export function placePm25(p: { lat: number; lon: number }, air: AirDay, excluded: Set<string>): PlacePm25 | null {
  const within: { km: number; pm: number; ok: boolean }[] = [];
  for (const [id, s] of Object.entries(air.stations)) {
    if (s.lat == null || s.lon == null || Math.abs(s.lat - p.lat) > WIDE_KM / 111) continue;
    const km = haversineKm(p.lat, p.lon, s.lat, s.lon);
    if (km > WIDE_KM) continue;
    const ok = typeof s.pm25_mean === "number" && s.n >= MIN_READINGS && !excluded.has(id);
    within.push({ km, pm: s.pm25_mean ?? NaN, ok });
  }
  const counted = within.filter((w) => w.ok);
  const near = counted.filter((w) => w.km <= METRO_KM);
  const metro = within.length >= METRO_STATIONS && near.length > 0;
  const use = metro ? near : counted;
  if (!use.length) return null;
  return {
    pm25: r1(median(use.map((w) => w.pm))),
    pm25_stations: use.length,
    pm25_km: metro ? METRO_KM : WIDE_KM,
    pm25_nearest_km: r1(Math.min(...use.map((w) => w.km))),
  };
}

type Col = (number | null)[];
export interface Pm25Days {
  /** Days with a figure. */
  d: number;
  over_who: number;
  over_india: number;
  /** The most stations on any day, the latest radius and the nearest station on any day. */
  stations: number;
  km: number;
  nearest_km: number;
}

/** The days over each limit, of the days with a figure; null when there are none. */
export function pm25Days(tr: {
  pm25?: Col;
  pm25_stations?: Col;
  pm25_km?: Col;
  pm25_nearest_km?: Col;
}): Pm25Days | null {
  const pm = tr.pm25 ?? [];
  const idx = pm.flatMap((v, i) => (v == null ? [] : [i]));
  if (!idx.length) return null;
  const vals = idx.map((i) => pm[i]!);
  const of = (c: Col = []) => idx.map((i) => c[i]).filter((v): v is number => v != null);
  return {
    d: vals.length,
    over_who: vals.filter((v) => v > WHO_PM25).length,
    over_india: vals.filter((v) => v > INDIA_PM25).length,
    stations: Math.max(...of(tr.pm25_stations)),
    km: of(tr.pm25_km).at(-1)!,
    nearest_km: Math.min(...of(tr.pm25_nearest_km)),
  };
}
