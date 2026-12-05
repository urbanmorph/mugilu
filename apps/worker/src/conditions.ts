import type {
  AirConditions,
  AirPollutants,
  Conditions,
  ConditionsPoint,
  ConditionsSnapshot,
  DustConditions,
  HeatConditions,
  NearStation,
  NormalizedStation,
  RainConditions,
  Snapshot,
  UpstreamSource,
  UvConditions,
  Warning,
} from "./types";
import { distinctStations, findNearest, haversineKm, STATION_META } from "./near";
import { grapRead } from "./grap";
import { isPlausible } from "./plausible";
import { getOpenMeteo, wbgt } from "./openmeteo";
import { earliestIso } from "./ist";
import { compareWithNormal, heatVsNormalLine, heatVsNormalShown, NORMALS_LABEL } from "./heatnormals";
import { computeAqi, aqiBand } from "./aqi";
import { pollutantParts } from "./formats";
import { nearestPlace } from "./place";
import { fetchLocationAlerts, splitWarnings } from "./sachet";
import { fireRiskAt } from "./firms";
import type { FiresSnapshot } from "./firms";
import { ambientRisk, ambientSummary, firesInCleanAir, PERSONA_LABEL } from "./score";
import { briefs, forPersona } from "./readings";
import type { Persona } from "./score";
import { buildAttribution } from "./sources";
import type { Timings } from "./timing";

// Stations within this many km of the nearest one count as equally near; among
// them a CPCB reference monitor (full pollutant set) beats a low-cost sensor.
const NEAR_TIE_KM = 2;

/**
 * Nearby first, then CPCB: take the nearest station with a plausible reading,
 * but if a CPCB station is also within NEAR_TIE_KM of it, use that CPCB station.
 */
export function pickStation(stations: NormalizedStation[], lat: number, lon: number): NearStation | undefined {
  const withReading = stations.filter((s) => s.aqi != null);
  const pool = withReading.length ? withReading : stations;
  const ranked = findNearest(pool, lat, lon, pool.length);
  // Skip stuck or spiking sensors (plausible.ts); with no reading at all there
  // is nothing to judge, so the plain nearest stands.
  const nearest = withReading.length ? ranked.find((s) => isPlausible(s, stations)) : ranked[0];
  if (!nearest || nearest.provider === "cpcb") return nearest;
  const cpcb = ranked.find((s) => s.provider === "cpcb" && s.distance_km - nearest.distance_km <= NEAR_TIE_KM);
  return cpcb ?? nearest;
}

// Beyond this, a ground station is too far to represent the query point, so we
// prefer Open-Meteo's modelled PM (gap-fill) over a distant monitor.
export const STATION_MAX_KM = 50;

// A station more than this far above or below a place is in different air: a hill town over a
// station in the plains (Shimla over Baddi, about 1,500 m lower, read Baddi's industrial air).
// 25 of the 793 named places have their nearest station that far apart.
export const HEIGHT_APART_M = 500;

/** Whether a station and a place are in different air by height. An unknown height never counts. */
export function stationApart(stationM: number | undefined, placeM: number | undefined): boolean {
  return stationM != null && placeM != null && Math.abs(stationM - placeM) > HEIGHT_APART_M;
}

/** Whether a station speaks for a place: near enough, and not in different air by height. */
export function speaksFor(s: Pick<NearStation, "distance_km" | "elev_m">, placeM: number | undefined): boolean {
  return s.distance_km <= STATION_MAX_KM && !stationApart(s.elev_m, placeM);
}

/** The air for a place: the nearest station when it speaks for the place, else the model (with
 *  a station in different air named apart). A far or apart station still beats nothing when
 *  the model is unavailable. */
export function chooseAir(
  nearest: NearStation | undefined,
  airModel: AirPollutants | null | undefined,
  placeM: number | undefined,
): AirConditions | null {
  const s = nearest?.aqi != null ? nearest : undefined;
  if (s && speaksFor(s, placeM)) return measuredAir(s);
  if (airModel) {
    const air = modelledAir(airModel);
    if (s && s.distance_km <= STATION_MAX_KM && s.elev_m != null && placeM != null)
      air.station_apart = {
        name: s.name,
        city: s.city,
        distance_km: s.distance_km,
        height_m: Math.round(s.elev_m - placeM),
        aqi: s.aqi,
      };
    return air;
  }
  return s ? measuredAir(s) : null;
}

/** Air from a ground station (measured), with its provider as the source. */
function measuredAir(s: NearStation): AirConditions {
  return {
    aqi: s.aqi,
    band: s.band,
    pollutants: s.pollutants,
    station: { id: s.id, name: s.name, city: s.city, distance_km: s.distance_km },
    source: s.provider,
    // A snapshot from before the 24-hour method (4 Dec 2026) carries only the hourly AQI.
    aqi_basis: s.aqi_basis ?? "1h",
    aqi_hours: s.aqi_hours ?? 1,
    aqi_partial: s.aqi_partial ?? false,
    aqi_1h: s.aqi_1h ?? s.aqi,
  };
}

/** How an AQI was reached, for the Markdown. */
function aqiBasisWords(a: AirConditions): string {
  if (a.aqi_basis !== "24h") return "latest hour only (indicative)";
  const method = a.aqi_partial
    ? "partial 24-hour average (fewer than three pollutants)"
    : "24-hour average (CPCB method)";
  return a.aqi_1h != null && a.aqi_1h !== a.aqi ? `${method}; last hour: AQI ${a.aqi_1h}` : method;
}

/** Air modelled by Open-Meteo when no station is near; CPCB AQI computed in-app. */
function modelledAir(m: AirPollutants): AirConditions {
  const aqi = computeAqi(m);
  return {
    aqi,
    band: aqiBand(aqi),
    pollutants: m,
    station: null,
    source: "open-meteo",
    modelled: true,
    aqi_basis: "1h",
    aqi_hours: 1,
    aqi_partial: false,
    aqi_1h: aqi,
  };
}

// Shared license-passthrough fields for the conditions contract.
//
// MIT covers our code; the DATA keeps each upstream's terms. So attribution and
// the disclaimer ride WITH every response (not just the MCP init instructions,
// which consumers routinely drop). Keep these one line each, the full terms
// live at /terms.

// Relayed in EVERY response (decided), the one liability worth repeating for a
// health-relevant tool.
export const DISCLAIMER =
  "Informational only, not for medical, emergency, or safety-critical decisions. " +
  "For official hazard warnings consult NDMA / IMD.";

/**
 * Assemble the full conditions for a coordinate (A4): nearest-station air +
 * Open-Meteo heat/rain/uv/dust, with attribution and the disclaimer attached.
 * Resilient by design: a missing snapshot only nulls `air`, and Open-Meteo's
 * adapter already nulls any layer whose upstream fails.
 */
export async function buildConditions(
  snapshotIn: Snapshot | null | Promise<Snapshot | null>,
  lat: number,
  lon: number,
  firesIn: FiresSnapshot | null | Promise<FiresSnapshot | null> = null,
  gridIn?: () => Promise<ConditionsSnapshot | null>,
  /** Notes when each load finishes (timing.ts), on a page built for the edge cache. */
  timings?: Timings,
): Promise<Conditions> {
  // The snapshots (R2) and the upstreams (Open-Meteo, SACHET) are independent: all
  // four are in flight together, so a cold R2 read never delays the weather call.
  const [snapshot, fires, om, alerts] = await Promise.all([
    snapshotIn,
    firesIn,
    timings ? timings.track("open-meteo", getOpenMeteo(lat, lon)) : getOpenMeteo(lat, lon),
    timings ? timings.track("sachet", fetchLocationAlerts(lat, lon)) : fetchLocationAlerts(lat, lon),
  ]);
  const found = alerts ?? [];
  const grid = await fromGrid(om, lat, lon, gridIn);
  // Nearest station that actually has a reading, from ANY provider via OAQ,
  // preferring CPCB when one is about as near (pickStation). The very closest
  // is often null, so don't stop there; fall back to overall nearest only if
  // nothing has a reading.
  const nearest = snapshot ? pickStation(snapshot.stations, lat, lon) : undefined;
  // Only warnings whose own area covers this spot are its warnings; the rest are nearby.
  const { here: warnings, nearby } = splitWarnings(found);

  // Prefer a nearby measured station; beyond STATION_MAX_KM fall back to the
  // Open-Meteo model so air is filled for any coordinate, not just monitored
  // cities. A far station still beats nothing if the model is unavailable.
  // A station in different air by height (a hill town over the plains) gives way to the model.
  const air: Conditions["air"] = chooseAir(nearest, om.airModel, om.elevation_m);

  // Fire / crop-burn smoke pressure from the FIRMS snapshot (active detections
  // within 100 km). Null when we haven't collected fires yet; count 0 means we
  // checked and found none nearby.
  let smoke: Conditions["smoke"] = null;
  if (fires) {
    const r = fireRiskAt(fires.fires, lat, lon, 100);
    smoke = { count: r.count, frp_sum: r.frp_sum, nearest_km: r.nearest_km, radius_km: 100, source: "firms" };
  }

  // Today's high vs the normal here. No normal for this cell yet is expected, not a
  // failure, so it never marks the reading degraded; a failed forecast call already does.
  const heatVsNormal = compareWithNormal(lat, lon, om.todayMax);
  const as_of = new Date().toISOString();
  // The oldest stand-in in use: this point's last good answer, or the grid.
  const weatherAt = earliestIso(om.staleAt, grid.at);
  const failed: UpstreamSource[] = [];
  if (om.failed) failed.push("openmeteo");
  if (alerts === null) failed.push("sachet");
  if (!snapshot) failed.push("r2");
  return {
    location: { lat, lon },
    place: nearestPlace(lat, lon) ?? undefined,
    as_of,
    // Measured air is as old as the station's own reading; modelled air is live (~now).
    // A stand-in (this point's last good model answer) is as old as that answer.
    air_as_of: air?.station && nearest?.ts ? new Date(nearest.ts).toISOString() : (air && om.airModelAt) || as_of,
    air,
    ...(weatherAt ? { weather_as_of: weatherAt } : {}),
    heat: grid.heat ?? om.heat,
    heat_vs_normal: heatVsNormal,
    rain: grid.rain ?? om.rain,
    uv: grid.uv ?? om.uv,
    dust: grid.dust ?? om.dust,
    wind: om.wind,
    visibility: om.visibility,
    smoke,
    warnings: warnings.length ? warnings : undefined,
    nearby_warnings: nearby.length ? nearby : undefined,
    ...nearbyStations(snapshot, lat, lon),
    ...grapFor(snapshot, lat, lon),
    attribution: buildAttribution([
      air?.source,
      (grid.heat ?? om.heat)?.source,
      heatVsNormal?.source,
      (grid.rain ?? om.rain)?.source,
      (grid.uv ?? om.uv)?.source,
      (grid.dust ?? om.dust)?.source,
      smoke && smoke.count > 0 ? "firms" : undefined,
      found.length ? "sachet" : undefined,
    ]),
    disclaimer: DISCLAIMER,
    // Incomplete for a passing reason: callers must not cache it as whole.
    ...(failed.length ? { degraded: failed } : {}),
  };
}

// A district's centroid within this reach stands in for the spot when the live weather
// call fails (districts are ~50-80 km apart; farther, the grid would describe elsewhere).
const GRID_FALLBACK_KM = 75;

type OpenMeteo = Awaited<ReturnType<typeof getOpenMeteo>>;

/** The layers the live Open-Meteo calls failed to give, from the nearest district on
 *  the 4-hourly grid (read only then), each dated with the grid's time. The grid holds
 *  no wind, visibility or today's high, so those stay empty. */
async function fromGrid(om: OpenMeteo, lat: number, lon: number, gridIn?: () => Promise<ConditionsSnapshot | null>) {
  const none: { at?: string; heat?: HeatConditions; rain?: RainConditions; uv?: UvConditions; dust?: DustConditions } =
    {};
  if (!gridIn || (om.heat && om.rain && om.uv && om.dust)) return none;
  const grid = await gridIn().catch(() => null);
  let near: ConditionsPoint | undefined;
  let best = GRID_FALLBACK_KM;
  for (const p of grid?.points ?? []) {
    const km = haversineKm(lat, lon, p.lat, p.lon);
    if (km <= best) [near, best] = [p, km];
  }
  if (!grid || !near) return none;
  const w = near.wx;
  const as_of = grid.generated_at;
  const source = "open-meteo";
  const dated = { as_of, stand_in: "grid" as const };
  const out = { ...none };
  if (!om.heat && w.temp_c != null)
    out.heat = {
      temp_c: w.temp_c,
      humidity_pct: w.humidity_pct,
      apparent_c: w.apparent_c,
      wet_bulb_c: w.wet_bulb_c,
      wbgt_c: wbgt(w.temp_c, w.humidity_pct),
      source,
      ...dated,
    };
  if (!om.rain && w.rain_mm != null) out.rain = { precipitation_mm: w.rain_mm, source, ...dated };
  if (!om.uv && w.uv != null) out.uv = { index: w.uv, source, ...dated };
  if (!om.dust && w.dust_ug_m3 != null) out.dust = { dust_ug_m3: w.dust_ug_m3, source, ...dated };
  if (out.heat || out.rain || out.uv || out.dust) out.at = as_of;
  return out;
}

// Stations listed on a place page: the six nearest with a reading, within this reach.
const NEARBY_STATIONS_KM = 20;

/** Delhi's GRAP range, for a spot in Delhi-NCR (absent elsewhere). */
function grapFor(snapshot: Snapshot | null, lat: number, lon: number) {
  const g = snapshot ? grapRead(snapshot.stations, lat, lon) : null;
  return g ? { grap: g } : {};
}

/** The air stations near a spot, for the page's links (absent when there are none). */
function nearbyStations(snapshot: Snapshot | null, lat: number, lon: number) {
  // One row per site (co-located sensors of one name are one station to a reader).
  const near = snapshot
    ? distinctStations(
        findNearest(
          snapshot.stations.filter((s) => s.aqi != null),
          lat,
          lon,
          18,
        ).filter((s) => s.distance_km <= NEARBY_STATIONS_KM),
      ).slice(0, 6)
    : [];
  return near.length ? { nearby_stations: near } : {};
}

/** LLM-friendly Markdown rendering of a conditions response. */
export function renderConditionsMarkdown(c: Conditions, persona: Persona = "everyone"): string {
  const risk = ambientRisk(c, persona);
  const say = ambientSummary(risk);
  const out: string[] = [
    `# Conditions at ${c.location.lat}, ${c.location.lon}`,
    "",
    `**Ambient for ${PERSONA_LABEL[persona]}: ${risk.band}.** ${[say.meaning, say.action].filter(Boolean).join(" ")}`,
    ...(say.also ? ["", say.also] : []),
    "",
    // The order every mugilu surface shows them in: the headline hazard, then by risk.
    `In order of risk: ${briefs(c, risk)
      .map((b) => `${b.label.toLowerCase()} ${b.key === "smoke" ? `${b.value} fires` : b.value}`)
      .join(", ")}.`,
    "",
    `*As of ${c.as_of}.*`,
    "",
  ];

  if (c.warnings?.length) {
    out.push("## ⚠ Official warnings");
    for (const w of c.warnings) {
      out.push(`- **${w.event}** (${w.severity}${w.until ? `, until ${w.until}` : ""}): ${w.area} · ${w.issuer}`);
    }
    out.push("");
  }
  if (c.nearby_warnings?.length) {
    out.push("## Nearby official warnings", "*Active within 40 km; their areas do not cover this spot.*");
    for (const w of c.nearby_warnings) {
      out.push(`- ${w.event} (${w.severity}${w.until ? `, until ${w.until}` : ""}): ${w.area} · ${w.issuer}`);
    }
    out.push("");
  }

  if (c.air) {
    out.push("## Air", `- AQI **${c.air.aqi ?? "n/a"}** (${c.air.band}), ${aqiBasisWords(c.air)}`);
    const p = c.air.pollutants;
    const pp = pollutantParts(p);
    const ug = pp.filter((x) => x.unit === "µg/m³").map((x) => `${x.label} ${x.value}`);
    if (ug.length) out.push(`- ${ug.join(" · ")} µg/m³`);
    const coPart = pp.find((x) => x.key === "co");
    if (coPart) out.push(`- CO ${coPart.value} mg/m³`);
    if (c.air.station) {
      out.push(
        `- Nearest station: ${c.air.station.name}, ${c.air.station.city} (${c.air.station.distance_km} km) · via ${c.air.source.toUpperCase()}`,
      );
    } else if (c.air.station_apart) {
      const a = c.air.station_apart;
      out.push(
        `- Modelled · via Open-Meteo. The nearest station, ${a.name}, ${a.city} (${a.distance_km} km, ${Math.abs(a.height_m).toLocaleString("en-IN")} m ${a.height_m < 0 ? "lower" : "higher"}), is in different air and is not used: it reads AQI ${a.aqi ?? "n/a"}.`,
      );
    } else {
      out.push("- Modelled (no station nearby) · via Open-Meteo");
    }
    out.push("");
  }
  if (c.heat) {
    out.push("## Heat");
    if (c.heat.temp_c != null) out.push(`- Temperature: ${c.heat.temp_c} °C`);
    if (c.heat.apparent_c != null) out.push(`- Feels like: ${c.heat.apparent_c} °C`);
    if (c.heat.humidity_pct != null) out.push(`- Humidity: ${c.heat.humidity_pct}%`);
    if (c.heat.wet_bulb_c != null) out.push(`- Wet-bulb: ${c.heat.wet_bulb_c} °C`);
    if (c.heat.wbgt_c != null) out.push(`- Heat stress (WBGT): ${c.heat.wbgt_c} °C`);
    if (heatVsNormalShown(c.heat_vs_normal))
      out.push(`- ${heatVsNormalLine(c.heat_vs_normal, "en")} *${NORMALS_LABEL}*`);
    out.push("");
  }
  if (c.rain && (c.rain.precipitation_mm != null || c.rain.probability_pct != null)) {
    out.push("## Rain");
    if (c.rain.precipitation_mm != null) out.push(`- Precipitation: ${c.rain.precipitation_mm} mm`);
    if (c.rain.probability_pct != null) out.push(`- Chance of rain: ${c.rain.probability_pct}%`);
    out.push("");
  }
  if (c.uv && c.uv.index != null) {
    out.push("## UV", `- UV index: ${c.uv.index}`, "");
  }
  if (c.dust) {
    out.push("## Dust");
    if (c.dust.dust_ug_m3 != null) out.push(`- Dust: ${c.dust.dust_ug_m3} µg/m³`);
    if (c.dust.aod != null) out.push(`- Aerosol optical depth: ${c.dust.aod}`);
    out.push("");
  }
  if (c.wind && (c.wind.speed_kmh != null || c.wind.gust_kmh != null)) {
    out.push("## Wind");
    if (c.wind.speed_kmh != null) out.push(`- Speed: ${c.wind.speed_kmh} km/h`);
    if (c.wind.gust_kmh != null) out.push(`- Gusts: ${c.wind.gust_kmh} km/h`);
    if (c.wind.direction_deg != null) out.push(`- Direction: ${c.wind.direction_deg}° (from)`);
    out.push("");
  }
  if (c.visibility?.meters != null) {
    out.push("## Visibility", `- Visibility: ${c.visibility.meters} m`, "");
  }
  if (c.smoke?.count) {
    out.push("## Smoke", `- Active fires within ${c.smoke.radius_km} km: **${c.smoke.count}** (last 24h)`);
    if (c.smoke.frp_sum) out.push(`- Total fire power nearby: ${c.smoke.frp_sum} MW`);
    if (c.smoke.nearest_km != null) out.push(`- Nearest fire: ${c.smoke.nearest_km} km`);
    if (firesInCleanAir(c))
      out.push(`- Not scored as a hazard: the air here is ${c.air!.band}, so the smoke is not in it now`);
    out.push("");
  }

  out.push("---", c.attribution, "", `> ${c.disclaimer}`);
  return out.join("\n");
}

// Units are not otherwise discoverable from the bare numbers: notably CO is
// mg/m³ while the other pollutants are µg/m³. This map ships in every response.
const UNITS = {
  pollutants: STATION_META.units.pollutants,
  aqi: STATION_META.units.aqi,
  yll_years: STATION_META.units.yll_years,
  temp_c: "C",
  apparent_c: "C",
  wet_bulb_c: "C",
  wbgt_c: "C",
  today_max_c: "C",
  normal_max_c: "C",
  anomaly_c: "C",
  wind: "km/h",
  visibility: "m",
  distance_km: "km",
  frp_sum: "MW",
  score: "0-100",
  level: "0-3",
};

/** Seconds a conditions response stays fresh: mugilu recomputes on a ~15-min cycle
 *  (air and warnings only move hourly; weather at most every 15 min), so a faster
 *  poll returns identical data. Surfaced in JSON and as the `max-age` on the build-on
 *  responses so a client or embed can self-throttle instead of guessing per-metric. */
export const REFRESH_AFTER_SECONDS = 900;

/** A warning as the API shows it: the internal area flag dropped, its source named. */
const apiWarning = ({ covers: _covers, ...w }: Warning) => ({ ...w, source: "sachet" as const });

/** Serialize the internal model into the stable, self-describing /c `.json` v1
 *  contract: a `schema` + `version` handle, a `units` map, machine-readable
 *  provenance (`kind`) and freshness (`as_of`) on every layer, consistent
 *  naming (`yll_years`, ambient `risk_band`, lowercase driver ids) and one null
 *  convention (`place: null`, `warnings: []`), so a stranger can build on it
 *  without reading source. The HTML/MD/PNG renderers keep the internal model. */
export function serializeConditionsV1(c: Conditions, persona: Persona) {
  const risk = ambientRisk(c, persona);
  const say = ambientSummary(risk);
  // A layer a stand-in filled keeps the stand-in's time; the rest are live.
  const modelled = <T extends object>(o: T | null) =>
    o ? { kind: "modelled" as const, ...o, as_of: (o as { as_of?: string }).as_of ?? c.as_of } : null;
  return {
    schema: "mugilu/conditions",
    version: 1,
    location: c.location,
    place: c.place ?? null,
    as_of: c.as_of,
    // How long this reading stays current; polling faster returns identical data.
    refresh_after_seconds: REFRESH_AFTER_SECONDS,
    units: UNITS,
    air: c.air
      ? {
          kind: c.air.station ? ("measured" as const) : ("modelled" as const),
          aqi: c.air.aqi,
          aqi_scale: "cpcb",
          // Additive in v1 (4 Dec 2026): how the AQI was reached. "24h" is CPCB's method (24-hour
          // averages, 8 for CO and O3); "1h" the latest hour only, indicative. aqi_1h is the latest
          // hour's AQI either way; aqi_partial means fewer than three pollutants or no PM.
          aqi_basis: c.air.aqi_basis ?? "1h",
          aqi_hours: c.air.aqi_hours ?? 1,
          aqi_partial: c.air.aqi_partial ?? false,
          aqi_1h: c.air.aqi_1h ?? c.air.aqi,
          band: c.air.band,
          pollutants: c.air.pollutants,
          // Withdrawn 24 Nov 2026: AQLI is for annual averages, not an hourly reading. Kept in v1 as null.
          yll_years: null,
          station: c.air.station,
          // Additive in v1: the nearest station when it is in different air by height (over
          // 500 m above or below), so the model was used; present only then.
          ...(c.air.station_apart && { station_apart: c.air.station_apart }),
          source: c.air.source,
          as_of: c.air_as_of ?? c.as_of,
        }
      : null,
    heat: modelled(c.heat),
    // Additive in v1: today's high vs the 1991-2020 normal here, null where unknown.
    heat_vs_normal: modelled(c.heat_vs_normal ?? null),
    rain: modelled(c.rain),
    uv: modelled(c.uv),
    dust: modelled(c.dust),
    wind: modelled(c.wind),
    visibility: modelled(c.visibility),
    // role: "hazard" when the smoke is scored, "context" when the air here is clean (score.ts).
    smoke: c.smoke
      ? {
          kind: "observed" as const,
          ...c.smoke,
          window_h: 24,
          // Fires are context, never scored (score.ts firesInCleanAir). Kept for v1 clients.
          role: "context" as const,
          as_of: c.as_of,
        }
      : null,
    warnings: (c.warnings ?? []).map(apiWarning),
    nearby_warnings: (c.nearby_warnings ?? []).map(apiWarning),
    ambient: {
      risk_band: risk.band,
      level: risk.level,
      score: risk.score,
      driver: risk.driver.toLowerCase(),
      persona: risk.persona,
      summary: say.meaning,
      persona_action: say.action,
      persona_also: say.also,
      // Additive in v1: the readings in the order every surface shows them (the
      // headline hazard, then by risk), and which of them are the persona's own.
      order: briefs(c, risk).map((b) => b.key),
      persona_layers: briefs(c, risk)
        .map((b) => b.key)
        .filter((k) => forPersona(k, risk)),
      hazards: risk.hazards.map((h) => ({ hazard: h.hazard.toLowerCase(), level: h.level, risk_band: h.band })),
    },
    attribution: c.attribution,
    disclaimer: c.disclaimer,
  };
}
