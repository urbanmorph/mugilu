import { test } from "node:test";
import assert from "node:assert/strict";
import type { NormalizedStation } from "../src/types";

// W25 (4 Dec 2026): mugilu's AQI was the live 1-hour reading run through CPCB's breakpoints, which
// CPCB says is not comparable with its index. Now each station's AQI is CPCB's method where its
// hours allow: the mean of the last 24 hours (8 for CO and ozone), with at least 16 of 24 (6 of 8),
// from the hourly readings kept in a rolling store. A sensor with PM only gets a "partial" AQI; a
// station without the hours falls back to its 1-hour AQI, flagged. The owner chose all three.

const NOW = Date.UTC(2026, 11, 4, 13, 5);
const hourAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

function station(id: string, p: NormalizedStation["pollutants"], ts = hourAgo(0)): NormalizedStation {
  return {
    id,
    raw_id: id,
    provider: "cpcb",
    name: id,
    city: "",
    state: "",
    lat: 28.6,
    lon: 77.2,
    pollutants: p,
    aqi: null,
    band: "unknown",
    ts,
  };
}

/** A store with `hours` hourly readings for one station, the newest an hour before NOW. */
async function filled(id: string, hours: number, p: (h: number) => NormalizedStation["pollutants"]) {
  const { recordHour } = await import("../src/aqi24");
  let store = null;
  for (let h = hours; h >= 1; h--) store = recordHour(store, [station(id, p(h), hourAgo(h))], NOW - h * 3_600_000);
  return store;
}

test("recordHour: one reading per station per hour, the latest kept; older than 24 hours dropped", async () => {
  const { recordHour } = await import("../src/aqi24");
  let s = recordHour(null, [station("a", { pm25: 10 }, hourAgo(30))], NOW - 30 * 3_600_000);
  s = recordHour(s, [station("a", { pm25: 20 }, hourAgo(0.5))], NOW);
  s = recordHour(s, [station("a", { pm25: 30 }, hourAgo(0.2))], NOW);
  const hours = Object.keys(s.stations.a);
  assert.equal(hours.length, 1, "30 hours ago is gone; two readings in one hour keep the later");
  assert.equal(s.stations.a[hours[0]][0], 30);
  // A station that stops reporting is dropped once its last hour leaves the window.
  const later = recordHour(s, [], NOW + 25 * 3_600_000);
  assert.equal(later.stations.a, undefined);
});

test("rollingAqi: 16+ hours of three pollutants with PM is CPCB's 24-hour AQI", async () => {
  const { rollingAqi } = await import("../src/aqi24");
  const store = await filled("a", 20, (h) => ({ pm25: h <= 10 ? 100 : 40, pm10: 80, no2: 30 }));
  const r = rollingAqi(store, "a", NOW);
  // PM2.5 mean (10 x 100 + 10 x 40) / 20 = 70, sub-index 101 + (70 - 61) x 99 / 29 = 132.
  assert.deepEqual(r, { aqi: 132, basis: "24h", hours: 20, partial: false, pollutant_count: 3 });
});

test("rollingAqi: fewer than 16 hours is no 24-hour AQI", async () => {
  const { rollingAqi } = await import("../src/aqi24");
  const store = await filled("a", 15, () => ({ pm25: 70, pm10: 80, no2: 30 }));
  assert.equal(rollingAqi(store, "a", NOW), null);
});

test("rollingAqi: a PM-only sensor gets a partial AQI", async () => {
  const { rollingAqi } = await import("../src/aqi24");
  const store = await filled("s", 18, () => ({ pm25: 70 }));
  assert.deepEqual(rollingAqi(store, "s", NOW), {
    aqi: 132,
    basis: "24h",
    hours: 18,
    partial: true,
    pollutant_count: 1,
  });
});

test("rollingAqi: ozone and CO take the last 8 hours and need 6 of them", async () => {
  const { rollingAqi } = await import("../src/aqi24");
  // O3 only in the last 6 hours, high; PM2.5 and PM10 low for all 20.
  const store = await filled("a", 20, (h) => ({ pm25: 20, pm10: 40, ...(h <= 6 ? { o3: 180 } : {}) }));
  const r = rollingAqi(store, "a", NOW)!;
  assert.equal(r.pollutant_count, 3);
  assert.ok(r.aqi > 200, `ozone's 8-hour mean leads: ${r.aqi}`);
  const five = await filled("b", 20, (h) => ({ pm25: 20, pm10: 40, ...(h <= 5 ? { o3: 180 } : {}) }));
  assert.equal(rollingAqi(five, "b", NOW)!.pollutant_count, 2, "5 of 8 hours: ozone left out");
});

test("withRollingAqi: the 24-hour AQI and its band where the hours allow, else the 1-hour AQI flagged", async () => {
  const { withRollingAqi } = await import("../src/aqi24");
  const store = await filled("a", 20, () => ({ pm25: 70, pm10: 80, no2: 30 }));
  const [a, b] = withRollingAqi(
    [station("a", { pm25: 200, pm10: 80, no2: 30 }), station("b", { pm25: 200 })],
    store,
    NOW,
  );
  assert.equal(a.aqi, 132);
  assert.equal(a.band, "moderate");
  assert.equal(a.aqi_basis, "24h");
  assert.equal(a.aqi_1h, 362, "the 1-hour AQI is kept beside it");
  assert.equal(b.aqi, 362);
  assert.equal(b.band, "vpoor");
  assert.equal(b.aqi_basis, "1h");
  assert.equal(b.aqi_partial, true);
});

test("rollAir: the hourly refresh keeps the store in R2 and a broken store never fails it", async () => {
  const { rollAir, AIR_HOURS_KEY } = await import("../src/aqi24");
  const store = new Map<string, string>();
  const env = {
    OAQ_R2: {
      get: async (k: string) => (store.has(k) ? { text: async () => store.get(k)! } : null),
      put: async (k: string, v: string) => void store.set(k, v),
    },
  } as any;
  let out: NormalizedStation[] = [];
  for (let h = 17; h >= 0; h--)
    out = await rollAir(env, [station("a", { pm25: 70, pm10: 80, no2: 30 }, hourAgo(h))], NOW - h * 3_600_000);
  assert.equal(out[0].aqi_basis, "24h");
  assert.equal(out[0].aqi_hours, 18);
  assert.ok(JSON.parse(store.get(AIR_HOURS_KEY)!).stations.a);
  // A corrupt store starts again from this hour: 1-hour AQI, no throw.
  store.set(AIR_HOURS_KEY, "{not json");
  const fresh = await rollAir(env, [station("a", { pm25: 70, pm10: 80, no2: 30 })], NOW);
  assert.equal(fresh[0].aqi_basis, "1h");
  // R2 down: the stations still come back, with their 1-hour AQI.
  const down = {
    OAQ_R2: {
      get: async () => {
        throw new Error("r2");
      },
      put: async () => {
        throw new Error("r2");
      },
    },
  } as any;
  assert.equal((await rollAir(down, [station("a", { pm25: 70 })], NOW))[0].aqi_basis, "1h");
});

// The method reaches every surface: the API, the Markdown and the page's sentence (en, hi, kn).
const near = (over: Partial<NormalizedStation>) =>
  ({
    ...station("cpcb-1", { pm25: 200, pm10: 80, no2: 30 }),
    name: "Anand Vihar",
    city: "Delhi",
    distance_km: 3,
    aqi: 132,
    band: "moderate",
    ...over,
  }) as any;
const placeOf = (air: any) =>
  ({
    location: { lat: 28.6, lon: 77.2 },
    as_of: hourAgo(0),
    air_as_of: hourAgo(0),
    air,
    attribution: "",
    disclaimer: "",
  }) as any;

test("a place's air carries how its AQI was reached, in the API and the Markdown", async () => {
  const { chooseAir, serializeConditionsV1, renderConditionsMarkdown } = await import("../src/conditions");
  const air = chooseAir(
    near({ aqi_basis: "24h", aqi_hours: 20, aqi_partial: false, pollutant_count: 3, aqi_1h: 362 }),
    null,
    undefined,
  )!;
  const v1 = serializeConditionsV1(placeOf(air), "everyone") as any;
  assert.deepEqual(
    [v1.air.aqi, v1.air.aqi_basis, v1.air.aqi_hours, v1.air.aqi_partial, v1.air.aqi_1h],
    [132, "24h", 20, false, 362],
  );
  assert.match(
    renderConditionsMarkdown(placeOf(air)),
    /AQI \*\*132\*\* \(moderate\), 24-hour average \(CPCB method\); last hour: AQI 362/,
  );
  const model = chooseAir(undefined, { pm25: 70, pm10: 80, no2: 30, so2: 5, co: 0.5, o3: 40 }, undefined)!;
  assert.equal(model.aqi_basis, "1h", "the model is an hourly value");
  assert.match(
    renderConditionsMarkdown(placeOf(model)),
    /AQI \*\*132\*\* \(moderate\), latest hour only \(indicative\)/,
  );
});

test("the air sentence says how its AQI was reached, in en, hi and kn", async () => {
  const { chooseAir } = await import("../src/conditions");
  const { facts } = await import("../src/facts");
  const { factText } = await import("../src/phrases");
  const say = (over: Partial<NormalizedStation>, lang: "en" | "hi" | "kn") =>
    factText(
      facts(placeOf(chooseAir(near(over), null, undefined))).find((f) => f.key === "air")!,
      lang,
    );
  const full = { aqi_basis: "24h", aqi_hours: 20, aqi_partial: false, aqi_1h: 362 } as const;
  assert.match(
    say(full, "en"),
    /^The air quality is moderate, AQI 132, averaged over 24 hours\. .* In the last hour, PM2\.5 was 200 µg\/m³\.$/,
  );
  assert.match(say(full, "hi"), /AQI 132, 24 घंटे का औसत।.*पिछले एक घंटे में PM2\.5 200 µg\/m³ था।$/);
  assert.match(say(full, "kn"), /AQI 132, 24 ಗಂಟೆಗಳ ಸರಾಸರಿ\..*ಕೊನೆಯ ಒಂದು ಗಂಟೆಯಲ್ಲಿ PM2\.5 200 µg\/m³ ಇತ್ತು\.$/);
  assert.match(
    say({ ...full, aqi_partial: true }, "en"),
    /^The air quality is moderate, AQI 132, a partial 24-hour average\./,
  );
  assert.match(
    say({ aqi_basis: "1h", aqi: 362, band: "vpoor", aqi_1h: 362 }, "en"),
    /^The air quality is very poor, AQI 362, from the last hour only\./,
  );
  assert.doesNotMatch(
    say({ aqi_basis: "1h", aqi: 362, band: "vpoor", aqi_1h: 362 }, "en"),
    /In the last hour/,
    "said once",
  );
});

test("the method is explained: /methodology in three languages, the MCP, llms.txt and station JSON", async () => {
  const { renderMethodology } = await import("../src/pages/methodology");
  const { readResource } = await import("../src/mcpcontent");
  const { STATION_META } = await import("../src/near");
  const { TOOLS } = await import("../src/mcptools");
  assert.match(renderMethodology("en"), /averages each pollutant over 24 hours \(8 for carbon monoxide and ozone\)/);
  assert.match(renderMethodology("hi"), /24 घंटे/);
  assert.match(renderMethodology("kn"), /24 ಗಂಟೆ/);
  assert.match(readResource("mugilu://methodology")!.contents[0].text, /aqi_basis/);
  assert.match((STATION_META.units as any).aqi_basis, /24h/);
  assert.match(TOOLS.find((t) => t.name === "conditions_at")!.description, /aqi_basis/);
  const w = (await import("./helpers/worker")).testWorker();
  assert.match(await (await w.get("/llms.txt")).text(), /aqi_basis/);
});

test("the station page says how its AQI was reached, not 'right now'", async () => {
  const { renderStationPage } = await import("../src/pages/station");
  const s = { ...near({ aqi_basis: "24h", aqi_hours: 20, aqi_partial: false, aqi_1h: 362 }), ts: hourAgo(0.5) };
  const en = renderStationPage(s, [], true, "en");
  assert.match(en, /AQI 132 \(Moderate\), a 24-hour average, measured by/);
  assert.doesNotMatch(en, /right now, measured/);
  assert.match(renderStationPage(s, [], true, "hi"), /24 घंटे का औसत/);
  assert.match(renderStationPage(s, [], true, "kn"), /24 ಗಂಟೆಗಳ ಸರಾಸರಿ/);
  const pm = renderStationPage({ ...s, aqi_partial: true }, [], true, "en");
  assert.match(pm, /a partial 24-hour average/);
  const hour = renderStationPage({ ...s, aqi_basis: "1h" }, [], true, "en");
  assert.match(hour, /from the last hour only/);
});

test("the rolling store is never served: it holds the private networks' hours", async () => {
  const { AIR_HOURS_KEY } = await import("../src/aqi24");
  assert.ok(!AIR_HOURS_KEY.startsWith("data/"), AIR_HOURS_KEY);
  const w = (await import("./helpers/worker")).testWorker();
  await (w.env.OAQ_R2 as any).put(AIR_HOURS_KEY, "{}");
  assert.equal((await w.get(`/${AIR_HOURS_KEY}`)).status, 404);
});

// 5 Dec 2026, live: 14 hours after the store began, ozone and CO (6 of 8 hours) qualified while PM
// (16 of 24) had not, and Delhi read "moderate, AQI 113" from ozone alone with the last hour's PM2.5
// at 164. A 24-hour AQI needs PM2.5 or PM10 among its averages; without them the 1-hour AQI stands.
test("rollingAqi: no 24-hour AQI without PM among the averages", async () => {
  const { rollingAqi, withRollingAqi } = await import("../src/aqi24");
  const store = await filled("a", 14, () => ({ pm25: 164, pm10: 250, no2: 40, co: 1.2, o3: 30 }));
  assert.equal(rollingAqi(store, "a", NOW), null, "ozone and CO have 8 hours, PM has 14 of 16");
  const [a] = withRollingAqi([station("a", { pm25: 164, pm10: 250, no2: 40, co: 1.2, o3: 30 })], store, NOW);
  assert.equal(a.aqi_basis, "1h");
  assert.equal(a.band, "vpoor");
});

test("a partial 24-hour AQI says partial, whatever pollutants it has", async () => {
  const { chooseAir } = await import("../src/conditions");
  const { facts } = await import("../src/facts");
  const { factText } = await import("../src/phrases");
  const say = (lang: "en" | "hi" | "kn") =>
    factText(
      facts(
        placeOf(chooseAir(near({ aqi_basis: "24h", aqi_hours: 18, aqi_partial: true, aqi_1h: 140 }), null, undefined)),
      ).find((f) => f.key === "air")!,
      lang,
    );
  assert.match(say("en"), /^The air quality is moderate, AQI 132, a partial 24-hour average\./);
  assert.match(say("hi"), /AQI 132, आंशिक 24 घंटे का औसत।/);
  assert.match(say("kn"), /AQI 132, ಭಾಗಶಃ 24 ಗಂಟೆಗಳ ಸರಾಸರಿ\./);
});
