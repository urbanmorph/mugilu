import { test } from "node:test";
import assert from "node:assert/strict";
import type { AirDay, StationDay } from "../src/airdaily";
import { AIR_DAILY_PREFIX } from "../src/airdaily";
import {
  AGREEMENT_KEY,
  type Agreement,
  collectAgreement,
  indiaAgreement,
  measureAgreement,
  stationAgreement,
} from "../src/agreement";
import { AGREE_INDIA } from "../src/pm25day";
import { gzip } from "../src/gzip";
import { readJson } from "../src/airdaily";
import { testWorker } from "./helpers/worker";

// W27 build 2 (6 Dec 2026): how often two monitors within 2 km fall on the same side of India's
// 24-hour PM2.5 limit, recomputed each month from the last 90 days of CPCB pairs (the figure the
// place pages' uncertainty line says), and each sensor's own agreement with the stations within
// 2 km of it, for its station page, with whether the fault guard leaves it out this week.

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

test("measureAgreement: CPCB pairs within 2 km, each a pair-day, on the same side of 60 or not", () => {
  const d1 = day("1", {
    "cpcb-a": st(28.6, 77.2, 70),
    "cpcb-b": st(28.61, 77.2, 80), // 1.1 km from a: same side
    "cpcb-c": st(28.6, 77.21, 50), // 1 km from a, 1.5 km from b: the other side of both
    "cpcb-far": st(28.7, 77.2, 70), // 11 km: no pair
    "airview-x": st(28.6, 77.2, 90), // not CPCB: not in the India figure
    "cpcb-few": st(28.6, 77.2, 10, { n: 15 }), // 15 readings: not a day
  });
  const m = measureAgreement([d1, null]);
  assert.deepEqual(m.india, { pairs: 3, pair_days: 3, same: 1 });
});

test("measureAgreement: each station against the median of the others within 2 km", () => {
  const d = (n: string, x: number) =>
    day(n, {
      "airview-x": st(12.97, 77.59, x),
      "cpcb-a": st(12.975, 77.59, 70),
      "airnet-b": st(12.97, 77.595, 75),
      "aurassure-alone": st(13.5, 77.59, 70), // no one within 2 km: no days
    });
  const m = measureAgreement([d("1", 90), d("2", 40), d("3", 65)]);
  assert.deepEqual(m.stations["airview-x"], { d: 3, same: 2 });
  assert.deepEqual(m.stations["cpcb-a"], { d: 3, same: 2 }, "the median of x and b: 82.5, 57.5, 70");
  assert.equal(m.stations["aurassure-alone"], undefined);
});

test("indiaAgreement: the share, or the previous figure when there are under 200 pair-days", () => {
  assert.equal(indiaAgreement({ pairs: 30, pair_days: 400, same: 300 }, null), 0.75);
  assert.equal(indiaAgreement({ pairs: 3, pair_days: 199, same: 100 }, 0.81), 0.81);
  assert.equal(indiaAgreement({ pairs: 3, pair_days: 199, same: 100 }, null), AGREE_INDIA);
});

test("stationAgreement: a station's line needs 14 days; left out is said either way", () => {
  const a = { stations: { "cpcb-a": { d: 20, same: 17 }, "cpcb-b": { d: 13, same: 13 } }, excluded: ["cpcb-b"] };
  assert.deepEqual(stationAgreement(a as unknown as Agreement, "cpcb-a"), { d: 20, same: 17, excluded: false });
  assert.deepEqual(stationAgreement(a as unknown as Agreement, "cpcb-b"), { excluded: true });
  assert.equal(stationAgreement(a as unknown as Agreement, "cpcb-z"), null);
  assert.equal(stationAgreement(null, "cpcb-a"), null);
});

// The run: 10 Jan 2027, 02:00 IST (the daily job), with 90 days of air before it.
const NOW = Date.parse("2027-01-10T20:30:00Z");
async function seedAir(env: ReturnType<typeof testWorker>["env"], days: string[], pmA = 70) {
  for (const d of days)
    await env.OAQ_R2.put(
      `${AIR_DAILY_PREFIX}${d}.json.gz`,
      await gzip(
        JSON.stringify(
          day(d, {
            "cpcb-a": st(28.6, 77.2, pmA),
            "cpcb-b": st(28.61, 77.2, 80),
            "cpcb-c": st(28.605, 77.21, 50), // about 1.1 km from a and from b
            "airview-x": st(28.6, 77.205, 1), // near zero every day: left out
          }),
        ),
      ),
    );
}
const back = (n: number) =>
  Array.from({ length: n }, (_, i) => new Date(NOW - (i + 1) * 86_400_000 + 19_800_000).toISOString().slice(0, 10));

test("collectAgreement: first run measures 90 days and this week's left-out sensors, then rests", async () => {
  const { env } = testWorker();
  await seedAir(env, back(90));
  const r = await collectAgreement(env, { now: NOW });
  assert.deepEqual([r.measured, r.checked], [true, true]);
  const a = (await readJson<Agreement>(env, AGREEMENT_KEY))!;
  assert.equal(a.month, "2027-01");
  assert.deepEqual([a.from, a.to], ["2026-10-13", "2027-01-10"]);
  assert.equal(a.india.pair_days, 270, "3 pairs (a-b, b-c, a-c) on 90 days");
  assert.equal(a.india.agree, 0.333);
  assert.deepEqual(a.excluded, ["airview-x"]);
  assert.equal(a.excluded_on, "2027-01-10");
  const again = await collectAgreement(env, { now: NOW });
  assert.deepEqual([again.measured, again.checked], [false, false], "a second run the same day does nothing");
});

test("collectAgreement: the next day checks the sensors only; a new month measures again", async () => {
  const { env } = testWorker();
  await seedAir(env, back(90));
  await collectAgreement(env, { now: NOW });
  const next = await collectAgreement(env, { now: NOW + 86_400_000 });
  assert.deepEqual([next.measured, next.checked], [false, true]);
  const a = (await readJson<Agreement>(env, AGREEMENT_KEY))!;
  assert.equal(a.excluded_on, "2027-01-11");
  assert.equal(a.month, "2027-01");
  const feb = await collectAgreement(env, { now: Date.parse("2027-02-01T20:30:00Z") });
  assert.deepEqual([feb.measured, feb.checked], [true, true]);
});

test("collectAgreement: too few pair-days keeps last month's figure", async () => {
  const { env } = testWorker();
  await seedAir(env, back(90));
  await collectAgreement(env, { now: NOW });
  for (const d of back(90).slice(0, 85)) await env.OAQ_R2.delete(`${AIR_DAILY_PREFIX}${d}.json.gz`);
  await collectAgreement(env, { now: Date.parse("2027-02-01T20:30:00Z") });
  const a = (await readJson<Agreement>(env, AGREEMENT_KEY))!;
  assert.equal(a.india.pair_days, 0);
  assert.equal(a.india.agree, 0.333, "kept");
});
