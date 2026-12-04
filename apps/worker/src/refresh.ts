import type { Env } from "./index";
import { getSignature, signUrl } from "./handshake";
import { PROVIDERS, type NormalizedStation, type ProviderId, type Snapshot, type UpstreamStation } from "./types";
import { computeAqi, aqiBand } from "./aqi";
import { rollAir } from "./aqi24";
import { freshStations, LATEST_KEY, loadRawSnapshot, putJson } from "./snapshot";
import { withElevations } from "./elevation";
import { bump } from "./metrics";
import { reason } from "./logs";
import { gzip } from "./gzip";

function num(x: unknown): number | undefined {
  if (typeof x === "number" && Number.isFinite(x)) return x;
  if (typeof x === "string" && x.trim() !== "") {
    const n = Number(x);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function pickCoords(s: UpstreamStation): { lat: number | null; lon: number | null } {
  const lat = num(s.lat) ?? num(s.latitude) ?? null;
  const lon = num(s.lon) ?? num(s.longitude) ?? null;
  return { lat, lon };
}

// Pull pollutant values from whichever shape the upstream uses. The OAQ feed is
// undocumented and shapes vary across providers. We try several keys.
function pickPollutants(raw: UpstreamStation): NormalizedStation["pollutants"] {
  const src: Record<string, unknown> = {
    ...(raw.pollutants ?? {}),
    ...(raw.readings ?? {}),
    ...raw,
  };

  const pick = (...keys: string[]): number | undefined => {
    for (const k of keys) {
      const v = num(src[k]);
      if (v !== undefined) return v;
    }
    return undefined;
  };

  const p: NormalizedStation["pollutants"] = {};
  const pm25 = pick("pm25", "PM2.5", "pm2_5", "pm25_avg");
  const pm10 = pick("pm10", "PM10", "pm10_avg");
  const no2 = pick("no2", "NO2");
  const so2 = pick("so2", "SO2");
  const co = pick("co", "CO");
  const o3 = pick("o3", "O3", "ozone");
  const nh3 = pick("nh3", "NH3");
  if (pm25 !== undefined) p.pm25 = pm25;
  if (pm10 !== undefined) p.pm10 = pm10;
  if (no2 !== undefined) p.no2 = no2;
  if (so2 !== undefined) p.so2 = so2;
  if (co !== undefined) p.co = co;
  if (o3 !== undefined) p.o3 = o3;
  if (nh3 !== undefined) p.nh3 = nh3;
  return p;
}

/**
 * Strip trailing "city + agency" suffixes from station names.
 *
 * The OAQ feed often embeds the city and the reporting agency in the name,
 * producing strings like:
 *   "Ashok Vihar, Delhi - DPCC"
 *   "Sadanand Nagar, Mehsana - Nexteng Enviro"
 *   "Worli, Mumbai -MPCB"
 *
 * When we already know the city from the `city` field, strip from the first
 * occurrence of ", {city}" onwards. This handles agency names we could never
 * enumerate (Nexteng Enviro, IPCA Lab, Kerala PCB, Birla Cement, …) without
 * breaking legitimate names like "Knowledge Park - V" or "North Campus, DU"
 * where the trailing segment isn't the city.
 *
 * Falls back to the old regex for names where we don't have a city.
 */
export function cleanStationName(name: string, city?: string): string {
  let out = name.trim();

  // Step 1: if we know the city, strip ", {city} …" exactly (most precise).
  if (city) {
    const c = city.trim();
    if (c) {
      const re = new RegExp(`,\\s*${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}]).*$`, "iu");
      out = out.replace(re, "").trim();
    }
  }

  // Step 2: generic agency suffix: ", <anything up to 60 chars> - <agency>"
  // where <agency> is a short uppercase token OR a word that looks like an
  // agency name (2+ words, or contains "PCB", "Lab", "Cement", "Ltd").
  // Done after the city step so "Mundka, Delhi - DPCC" gets ", Delhi - DPCC"
  // stripped even when s.city is "New Delhi".
  out = out.replace(/,\s*[^,]{1,60}\s*-\s*[A-Z][A-Za-z.]{1,30}(?:\s+[A-Za-z.]{1,30}){0,3}\s*$/u, "").trim();

  // Step 3: no-space dash agency (e.g. "Worli, Mumbai -MPCB").
  out = out.replace(/,\s*[^,]{1,60}\s*-[A-Z]{2,8}\s*$/u, "").trim();

  // Defensive: never return empty.
  out ||= name.trim();

  // Some AirView+ sensors come named only by a device id ("2415_18") with no coordinates.
  // Their city is all we know of where they are, so it goes in front ("Bhubaneswar 2415_18").
  const c = city?.trim();
  return c && /^[\d_\-\s]+$/.test(out) ? `${c} ${out}` : out;
}

function normalize(provider: ProviderId, raw: UpstreamStation): NormalizedStation {
  const { lat, lon } = pickCoords(raw);
  const pollutants = pickPollutants(raw);
  const aqi = computeAqi(pollutants);
  const rawId = String(raw.id ?? raw.name ?? "unknown").trim();
  const id = `${provider}-${rawId}`;
  const city = String(raw.city ?? "").trim();
  return {
    id,
    raw_id: rawId,
    provider,
    name: cleanStationName(String(raw.name ?? "Unknown").trim(), city),
    city,
    state: String(raw.state ?? "").trim(),
    lat,
    lon,
    pollutants,
    aqi,
    band: aqiBand(aqi),
    ts: raw.last_seen ?? raw.timestamp ?? raw.last_updated ?? null,
  };
}

async function fetchProvider(env: Env, provider: ProviderId): Promise<UpstreamStation[]> {
  const sig = await getSignature(env);
  const url = signUrl(sig, `provider=${provider}/live/global/all_stations_latest.json`);
  const res = await fetch(url, { cf: { cacheEverything: false }, signal: AbortSignal.timeout(30_000) });
  // Log any rate-limit headers the upstream exposes so we notice if we get close.
  const used = res.headers.get("x-ratelimit-used");
  const remaining = res.headers.get("x-ratelimit-remaining");
  const limit = res.headers.get("x-ratelimit-limit");
  if (used || remaining || limit) {
    console.log(`[ratelimit] ${provider} used=${used} remaining=${remaining} limit=${limit}`);
  }
  if (!res.ok) {
    throw new Error(`provider ${provider} fetch failed: HTTP ${res.status}`);
  }
  return providerStations(await res.json());
}

/** A provider's station list from its response body. An HTTP-200 body with no
 *  stations (an error object, an empty list) is a failed fetch, so the provider
 *  is carried forward instead of going blank for the hour. */
export function providerStations(body: unknown): UpstreamStation[] {
  const list = Array.isArray(body) ? body : (body as { stations?: unknown } | null)?.stations;
  if (!Array.isArray(list) || list.length === 0) throw new Error("no stations in the provider response");
  return list as UpstreamStation[];
}

/**
 * The providers to pull this run: our known floor (PROVIDERS) plus any new id
 * OAQ lists in meta/providers.json, so a provider OAQ adds is picked up without
 * a code change. If providers.json is unreachable we still pull the floor.
 */
export async function providerIds(env: Env): Promise<ProviderId[]> {
  const ids = new Set<string>(PROVIDERS);
  try {
    const sig = await getSignature(env);
    const res = await fetch(signUrl(sig, "meta/providers.json"), { signal: AbortSignal.timeout(10_000) });
    if (res.ok) {
      const body = (await res.json()) as { providers?: { id?: unknown }[] };
      for (const p of body.providers ?? []) {
        if (typeof p.id === "string" && /^[a-z0-9_-]+$/.test(p.id)) ids.add(p.id);
      }
    } else {
      console.warn(`[refresh] providers.json: HTTP ${res.status}`);
    }
  } catch (e) {
    console.error(`[refresh] providers.json: ${reason(e)}`);
  }
  // An id we don't know yet still flows through: it gets a generic credit line
  // and display name until it is added to ProviderId.
  return [...ids] as ProviderId[];
}

/** This run's stations plus, for each provider whose fetch failed, its stations
 *  from the previous snapshot. A failed fetch then never blanks a provider for
 *  the hour; carried readings keep their own ts, so they age out (loadSnapshot). */
export function carryForward(
  fresh: NormalizedStation[],
  failed: ProviderId[],
  previous: Snapshot | null,
): NormalizedStation[] {
  if (!previous) return fresh;
  const lost = new Set(failed);
  return [...fresh, ...previous.stations.filter((s) => lost.has(s.provider))];
}

/** KV: how many stations the last healthy run fetched fresh (the health baseline). */
export const HEALTH_KEY = "refresh:fresh-baseline";
/** Below this share of the baseline, a run is unhealthy. */
const HEALTHY_SHARE = 0.5;

/**
 * The air snapshot's health check: the stations this run fetched fresh (carried-forward
 * ones excluded) against the last healthy run's count. Nothing fresh, or under half the
 * baseline, is unhealthy and logged loudly, on every run while it lasts: the baseline
 * moves only on healthy runs, so a sustained drop keeps being flagged. A drop that is
 * meant to stay (a provider retired) is accepted by deleting the KV key.
 */
export async function snapshotHealth(env: Env, freshCount: number): Promise<boolean> {
  const baseline = Number(await env.OAQ_KV.get(HEALTH_KEY)) || 0;
  const healthy = freshCount > 0 && freshCount >= baseline * HEALTHY_SHARE;
  if (healthy) await env.OAQ_KV.put(HEALTH_KEY, String(freshCount));
  else
    console.error(
      `[refresh] SNAPSHOT HEALTH: ${freshCount} stations fetched fresh this run, baseline ${baseline || "none"}`,
    );
  return healthy;
}

export async function refreshLatest(env: Env): Promise<Snapshot> {
  const fresh: NormalizedStation[] = [];
  const failed: ProviderId[] = [];
  const providers = await providerIds(env);
  for (const p of providers) {
    try {
      const raws = await fetchProvider(env, p);
      for (const raw of raws) fresh.push(normalize(p, raw));
    } catch (e) {
      failed.push(p);
      console.error(`[refresh] provider ${p}: ${reason(e)}`);
    }
  }
  // Stale stations (dead feeds, or carried readings past their age) are dropped
  // here too, so the stored snapshot, the archive and /data are clean; the
  // read-time filter in loadSnapshot covers a refresh that stalls.
  // Each station's ground height (looked up once, kept): whether it is in different air by height.
  // Then each station's AQI by CPCB's method from its last 24 hours, where it has them (aqi24.ts).
  const all = await rollAir(
    env,
    await withElevations(
      env,
      freshStations(carryForward(fresh, failed, failed.length ? await loadRawSnapshot(env) : null)),
    ),
    Date.now(),
  );
  // Health: what this run fetched fresh, against the baseline (snapshotHealth).
  const healthy = await snapshotHealth(env, freshStations(fresh).length);
  await bump(env, { "err:upstream:oaq": failed.length, "err:snapshot:empty": healthy ? 0 : 1 });
  // Nothing fresh came back and there is nothing to carry: keep the last good
  // snapshot rather than overwrite it with an empty one.
  if (!all.length) throw new Error(`[refresh] no stations from ${providers.join(", ")}; kept the previous snapshot`);

  // Sort worst first: valid AQI desc, unknowns last.
  all.sort((a, b) => {
    if (a.aqi === null && b.aqi === null) return a.name.localeCompare(b.name);
    if (a.aqi === null) return 1;
    if (b.aqi === null) return -1;
    if (b.aqi !== a.aqi) return b.aqi - a.aqi;
    const ap = a.pollutants.pm25 ?? 0;
    const bp = b.pollutants.pm25 ?? 0;
    if (bp !== ap) return bp - ap;
    return a.name.localeCompare(b.name);
  });

  const snapshot: Snapshot = {
    generated_at: new Date().toISOString(),
    station_count: all.length,
    providers,
    stations: all,
  };

  // Hourly air archive (gzipped): the lost-forever record. The private Airnet /
  // Aurassure / AirView+ readings in this blend are not kept anywhere else, so capturing each
  // hourly snapshot builds an air time-series we can never reconstruct later.
  // Key: archive/air/{YYYY-MM-DD}/{HH}.json.gz, off the snapshot's UTC hour.
  const gen = snapshot.generated_at;
  const airKey = `archive/air/${gen.slice(0, 10)}/${gen.slice(11, 13)}.json.gz`;
  const airGz = await gzip(JSON.stringify(snapshot));

  // Write the full + minified snapshot (for the live site) plus the hourly archive. The
  // live leaderboard (/index), home hero and MCP national_now compute their slices from
  // this snapshot; the old pre-computed top-50 files were written but never read (legacy).
  const writes: Promise<unknown>[] = [
    putJson(env, LATEST_KEY, JSON.stringify(snapshot, null, 2), "public, max-age=60"),
    env.OAQ_R2.put("data/latest.min.json", JSON.stringify(snapshot), {
      httpMetadata: { contentType: "application/json", cacheControl: "public, max-age=60" },
    }),
    env.OAQ_R2.put(airKey, airGz, {
      httpMetadata: { contentType: "application/json", contentEncoding: "gzip" },
    }),
  ];
  await Promise.all(writes);
  return snapshot;
}
