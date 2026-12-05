import { test } from "node:test";
import assert from "node:assert/strict";
import type { AirDay, StationDay } from "../src/airdaily";
import { excludedStations, faultyOn, INDIA_PM25, placePm25, pm25Days, WHO_PM25 } from "../src/pm25day";

// W27 (5 Dec 2026): the days a place's air was over the 24-hour PM2.5 limits (WHO 15, India 60),
// from every network's stations, each day the median of the stations that count: 16 or more
// readings, and not a faulty sensor (stuck, near zero, or far from the stations around it on 3
// of its last 7 days). 5 km where a place has 20 or more stations within 25 km, else 25 km.

const st = (lat: number, lon: number, pm: number, o: Partial<StationDay> = {}): StationDay => ({
  name: "s",
  city: "c",
  state: "s",
  lat,
  lon,
  n: 20,
  aqi_max: 100,
  aqi_mean: 80,
  pm25_mean: pm,
  pm25_max: pm * 1.5,
  ...o,
});
const day = (date: string, stations: Record<string, StationDay>): AirDay => ({ date, hours: 24, stations, cities: {} });
const PLACE = { lat: 12.97, lon: 77.59 };

test("the limits are WHO's 15 and India's 60 (24-hour PM2.5)", () => {
  assert.equal(WHO_PM25, 15);
  assert.equal(INDIA_PM25, 60);
});

test("faultyOn: near zero, stuck all day, or far from the stations within 10 km", () => {
  const d = day("2026-11-10", {
    a: st(12.97, 77.59, 40),
    b: st(12.98, 77.6, 44),
    c: st(12.96, 77.58, 38),
    zero: st(12.97, 77.6, 1.2),
    stuck: st(12.97, 77.58, 41, { pm25_max: 41 }),
    high: st(12.98, 77.58, 160), // 4 times the others
    low: st(12.96, 77.6, 10), // a quarter of the others
    alone: st(15.0, 75.0, 400), // nobody within 10 km to compare with: not judged on distance
    cpcb: st(12.975, 77.595, 300), // a CPCB monitor is judged the same way
  });
  const f = faultyOn(d);
  assert.deepEqual([...f].sort(), ["cpcb", "high", "low", "stuck", "zero"]);
});

test("faultyOn: a station needs two others within 10 km to be judged on distance", () => {
  const f = faultyOn(day("d", { a: st(12.97, 77.59, 40), b: st(12.98, 77.6, 200) }));
  assert.equal(f.size, 0);
});

test("excludedStations: faulty on 3 or more of the last 7 days", () => {
  const ok = (d: string) => day(d, { a: st(12.97, 77.59, 40), b: st(12.98, 77.6, 44), x: st(12.97, 77.6, 42) });
  const bad = (d: string) => day(d, { a: st(12.97, 77.59, 40), b: st(12.98, 77.6, 44), x: st(12.97, 77.6, 1) });
  const week = [ok("1"), bad("2"), ok("3"), bad("4"), null, ok("6"), ok("7")];
  assert.equal(excludedStations(week).has("x"), false, "2 bad days: still counted");
  week[5] = bad("6");
  assert.equal(excludedStations(week).has("x"), true, "3 bad days: left out");
});

test("placePm25: the median of the stations with 16+ readings within 25 km", () => {
  const d = day("d", {
    a: st(12.98, 77.6, 30),
    b: st(13.05, 77.6, 50),
    c: st(13.1, 77.65, 70),
    few: st(12.97, 77.59, 500, { n: 15 }), // 15 readings: not a day
    far: st(13.5, 77.6, 900), // about 59 km
    nopm: { ...st(12.97, 77.59, 0), pm25_mean: undefined },
  });
  const r = placePm25(PLACE, d, new Set());
  assert.deepEqual(r && { ...r, pm25_nearest_km: Math.round(r.pm25_nearest_km) }, {
    pm25: 50,
    pm25_stations: 3,
    pm25_km: 25,
    pm25_nearest_km: 2,
  });
});

test("placePm25: a left-out sensor does not count; none left is no figure", () => {
  const d = day("d", { a: st(12.98, 77.6, 30), b: st(13.05, 77.6, 90) });
  assert.equal(placePm25(PLACE, d, new Set(["b"]))?.pm25, 30);
  assert.equal(placePm25(PLACE, d, new Set(["a", "b"])), null);
});

test("placePm25: 5 km where 20 or more stations lie within 25 km, else 25 km", () => {
  const stations: Record<string, StationDay> = {};
  for (let i = 0; i < 18; i++) stations[`far${i}`] = st(13.1, 77.59 + i * 0.001, 100); // ~14 km
  stations.n1 = st(12.98, 77.6, 20);
  stations.n2 = st(12.96, 77.58, 30);
  assert.equal(placePm25(PLACE, day("d", stations), new Set())?.pm25_km, 5);
  assert.equal(placePm25(PLACE, day("d", stations), new Set())?.pm25, 25, "only the two within 5 km");
  delete stations.far0;
  assert.equal(placePm25(PLACE, day("d", stations), new Set())?.pm25_km, 25, "19 stations: 25 km");
});

test("placePm25: a metro point with nothing within 5 km falls back to 25 km", () => {
  const stations: Record<string, StationDay> = {};
  for (let i = 0; i < 20; i++) stations[`s${i}`] = st(13.1, 77.59 + i * 0.001, 100);
  const r = placePm25(PLACE, day("d", stations), new Set());
  assert.equal(r?.pm25_km, 25);
  assert.equal(r?.pm25_stations, 20);
});

test("pm25Days: days over each limit, of the days with a figure", () => {
  const r = pm25Days({
    pm25: [10, 20, null, 70, 61, 15, null],
    pm25_stations: [1, 3, null, 3, 2, 3, null],
    pm25_km: [25, 25, null, 25, 25, 25, null],
    pm25_nearest_km: [8, 4, null, 4, 4, 4, null],
  });
  assert.deepEqual(r, { d: 5, over_who: 3, over_india: 2, stations: 3, km: 25, nearest_km: 4 });
  assert.equal(pm25Days({ pm25: [null], pm25_stations: [null], pm25_km: [null], pm25_nearest_km: [null] }), null);
});
