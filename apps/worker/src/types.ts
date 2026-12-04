import type { HeatVsNormal } from "./heatnormals";

export type ProviderId = "cpcb" | "airnet" | "aurassure" | "airview";

// Providers we always pull. OAQ serves some (airview) before listing them in
// meta/providers.json, so this is the floor; refresh also adds any new id that
// providers.json lists (see providerIds in refresh.ts).
export const PROVIDERS: ProviderId[] = ["cpcb", "airnet", "aurassure", "airview"];

export interface Signature {
  baseUrl: string; // "https://oaq.notf.in/v1/"
  signature: string; // "URLPrefix=…&Expires=…&KeyName=…&Signature=…"
  expires: number; // unix seconds
}

// Shape of OAQ's upstream all_stations_latest.json (best-effort; fields are
// defensively optional because the API is undocumented).
export interface UpstreamStation {
  id?: string | number;
  name?: string;
  city?: string;
  state?: string;
  country?: string;
  lat?: number;
  lon?: number;
  latitude?: number;
  longitude?: number;
  pollutants?: Record<string, number | null | undefined>;
  readings?: Record<string, number | null | undefined>;
  timestamp?: string;
  last_updated?: string;
  last_seen?: string;
  [k: string]: unknown;
}

export interface NormalizedStation {
  id: string; // "{provider}-{raw_id}", globally unique
  raw_id: string; // upstream id, as-is (may contain hyphens)
  provider: ProviderId;
  name: string;
  city: string;
  state: string;
  lat: number | null;
  lon: number | null;
  pollutants: {
    pm25?: number;
    pm10?: number;
    no2?: number;
    so2?: number;
    co?: number;
    o3?: number;
    nh3?: number;
  };
  /** CPCB's 24-hour AQI where the station's hours allow, else the 1-hour AQI (aqi24.ts). */
  aqi: number | null;
  band: "good" | "satisfactory" | "moderate" | "poor" | "vpoor" | "severe" | "unknown";
  /** How `aqi` was reached: "24h" (CPCB's averages) or "1h" (the latest reading, indicative). */
  aqi_basis?: "24h" | "1h";
  /** Hours of readings behind `aqi` (1 for a 1-hour AQI). */
  aqi_hours?: number;
  /** Fewer than three pollutants, or none of PM2.5 and PM10: short of a valid CPCB index. */
  aqi_partial?: boolean;
  /** The pollutants `aqi` is the worst of. */
  pollutant_count?: number;
  /** The AQI of the latest 1-hour reading alone. */
  aqi_1h?: number | null;
  ts: string | null;
  /** Ground height (m), from Open-Meteo's elevation model (elevation.ts); absent until looked up. */
  elev_m?: number;
}

/** The pollutant set carried by a station or a modelled air reading. */
export type AirPollutants = NormalizedStation["pollutants"];

export interface Snapshot {
  generated_at: string;
  station_count: number;
  providers: ProviderId[];
  stations: NormalizedStation[];
}

// ── Conditions: the coordinate → conditions contract ────────────────────────
// The keystone of mugilu. Each data source is an adapter that fills part of
// this; layers we can't fill are null. Provenance (`source`), `attribution`,
// and the `disclaimer` travel WITH the data (see conditions.ts) so a consumer
// that drops the MCP/init instructions still receives the licence terms.

/** A station plus its great-circle distance from the query point. */
export interface NearStation extends NormalizedStation {
  distance_km: number;
}

/** Air quality at a point, taken from the nearest ground station. */
export interface AirConditions {
  aqi: number | null;
  band: NormalizedStation["band"];
  pollutants: NormalizedStation["pollutants"];
  /** The station this reading came from; null when modelled (no station near). */
  station: { id: string; name: string; city: string; distance_km: number } | null;
  /** Provider behind the reading (via the OAQ broker), or "open-meteo" when modelled. */
  source: ProviderId | "open-meteo";
  /** True when air is modelled (Open-Meteo) rather than a ground station. */
  modelled?: boolean;
  /** The nearest station when it is in different air (over 500 m above or below the place, so
   *  the model was used instead): named apart, with its reading. height_m is the station's
   *  height minus the place's. */
  station_apart?: { name: string; city: string; distance_km: number; height_m: number; aqi: number | null };
  /** How `aqi` was reached (aqi24.ts): CPCB's 24-hour averages, or the latest hour only (the
   *  model's value is always hourly). */
  aqi_basis?: "24h" | "1h";
  /** Hours of readings behind `aqi`. */
  aqi_hours?: number;
  /** Short of a valid CPCB index (fewer than three pollutants, or no PM). */
  aqi_partial?: boolean;
  /** The AQI of the latest hour alone. */
  aqi_1h?: number | null;
}

/** A modelled layer the live call failed to give, filled by a stand-in: this exact point's
 *  last good answer ("kept", up to 3 hours old) or the nearest district on the 4-hourly
 *  grid ("grid"). Both fields are absent on a live layer. */
export interface StandIn {
  /** The stand-in's time. */
  as_of?: string;
  stand_in?: "kept" | "grid";
}

/** Heat / humid-heat, modelled. Filled by the Open-Meteo adapter (A3). */
export interface HeatConditions extends StandIn {
  temp_c?: number;
  humidity_pct?: number;
  apparent_c?: number; // "feels like"
  wet_bulb_c?: number; // survivability metric
  wbgt_c?: number; // WBGT heat-stress index (°C), simplified shade estimate
  source: string;
}

export interface RainConditions extends StandIn {
  precipitation_mm?: number;
  probability_pct?: number;
  source: string;
}

export interface UvConditions extends StandIn {
  index?: number;
  source: string;
}

export interface DustConditions extends StandIn {
  aod?: number; // aerosol optical depth (unitless)
  dust_ug_m3?: number;
  source: string;
}

/** Wind, modelled. Gusts drive dust-storm onset, fire spread, cyclone exposure. */
export interface WindConditions extends StandIn {
  speed_kmh?: number;
  gust_kmh?: number;
  direction_deg?: number; // meteorological: the direction wind blows FROM
  source: string;
}

/** Horizontal visibility (metres). Low values = fog/haze, a driving + health hazard. */
export interface VisibilityConditions extends StandIn {
  meters?: number;
  source: string;
}

/** Fire / crop-burn smoke pressure at a point, from NASA FIRMS detections. */
export interface SmokeConditions {
  count: number; // active fire detections within the radius, last 24h
  frp_sum: number; // total fire radiative power nearby (MW)
  nearest_km: number | null;
  radius_km: number;
  source: string; // "firms"
}

/** An official NDMA/SACHET warning active at a point (IMD/SDMA-issued). */
export interface Warning {
  event: string; // disaster_type, e.g. "Thunderstorm with Lightning"
  severity: string; // WATCH / Severe / Extreme …
  color: string; // severity_color: yellow / orange / red
  certainty: string; // severity_level
  area: string; // area_description
  issuer: string; // alert_source
  until: string; // short effective-end time
  identifier: string; // → FetchXMLFile for full CAP
  headline: string; // warning_message (may be localized)
  /** Whether the alert's own area covers the point looked up; undefined when SACHET gave no usable area. */
  covers?: boolean;
}

/** The assembled response for /c/{lat},{lon} (A4). Unfilled layers are null. */
export interface Conditions {
  location: { lat: number; lon: number };
  /** Nearest admin label (ward in metros, district elsewhere), if resolvable. */
  place?: string;
  as_of: string; // ISO timestamp of assembly
  /** ISO time the air reading is from: the hourly snapshot when measured, or
   *  ~now when modelled live. Anchors the "updated X ago" freshness on /c. */
  air_as_of?: string;
  /** When the live weather call failed: the time of the oldest stand-in used, this
   *  point's last good answer or the 4-hourly grid (each such layer carries its own as_of). */
  weather_as_of?: string;
  air: AirConditions | null;
  heat: HeatConditions | null;
  /** Today's modelled high against the 1991-2020 normal here; null where there is
   *  no forecast high or no normal yet (heatnormals.ts). */
  heat_vs_normal?: HeatVsNormal | null;
  rain: RainConditions | null;
  uv: UvConditions | null;
  dust: DustConditions | null;
  wind: WindConditions | null;
  visibility: VisibilityConditions | null;
  /** Fire / crop-burn smoke (NASA FIRMS); null when not collected yet. */
  smoke: SmokeConditions | null;
  /** Official NDMA/SACHET warnings active at this point. */
  warnings?: Warning[];
  /** Active warnings within the lookup radius whose own area does not cover this spot. */
  nearby_warnings?: Warning[];
  /** Air stations with a reading within 20 km, nearest first (page navigation; not in the JSON contract). */
  nearby_stations?: NearStation[];
  /** Delhi-NCR only: the GRAP stage range Delhi's AQI is in now (grap.ts; not in the JSON contract). */
  grap?: { aqi: number; stations: number; stage: 0 | 1 | 2 | 3 | 4 };
  /** Ready-to-paste credit line for whatever sources contributed. */
  attribution: string;
  /** Always present, always relayed. */
  disclaimer: string;
  /** Internal, never serialised: the upstreams that failed or timed out ("r2": the air
   *  snapshot is missing), so this reading may be incomplete and must not be cached as
   *  whole. Absent when nothing failed. */
  degraded?: UpstreamSource[];
}

/** The upstreams mugilu depends on, for the err:upstream:<source> counters (a fixed set). */
export type UpstreamSource = "oaq" | "openmeteo" | "sachet" | "firms" | "jtwc" | "r2";

// ── National conditions grid (the de-bias) ──────────────────────────────────
// Heat/rain/UV/dust come from a model that covers everywhere, so they're sampled
// over a tiered admin grid (districts nationally + city wards), not the air
// monitors. See data/centroids.json + scripts/build-centroids.mjs.

/** Modelled weather conditions at a point (Open-Meteo). */
export interface Wx {
  temp_c?: number;
  apparent_c?: number; // "feels like"
  wet_bulb_c?: number;
  humidity_pct?: number;
  rain_mm?: number;
  /** Rain forecast for the next 24 hours (mm), for the home map's Rain layer. */
  rain_24h_mm?: number;
  uv?: number;
  dust_ug_m3?: number;
}

/** A sampling point from the admin grid (district or city ward). */
export interface Centroid {
  id: string;
  name: string;
  level: string; // "district" | "ward"
  source_layer: string;
  lat: number;
  lon: number;
  state?: string; // title-cased state/UT, so a place name is recognisable
}

/** A grid point with its current conditions. */
export interface ConditionsPoint extends Centroid {
  wx: Wx;
}

export interface ConditionsSnapshot {
  generated_at: string;
  point_count: number;
  points: ConditionsPoint[];
}
