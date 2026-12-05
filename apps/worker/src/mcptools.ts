import type { Env } from "./index";
import type { NormalizedStation } from "./types";
import { renderConditionsMarkdown, serializeConditionsV1 } from "./conditions";
import { conditionsData, lookupConditions } from "./lookup";
import { bump, recordEvent, recordLookup, upstreamCounts, type Caller, type UsageFacts } from "./metrics";
import { parsePersona } from "./score";
import { conditionsText } from "./phrases";
import { LANGS, type Lang } from "./i18n";
import { buildSuggestions, parseCoordQuery } from "./suggest";
import { geocodeList } from "./geocode";
import { findNearest } from "./near";
import { composeHighlights } from "./highlights";
import { resolveQuery } from "./resolve";
import { loadGazetteer } from "./gazetteer";
import { loadSnapshot, loadWarningsSnapshot } from "./snapshot";
import { inForce } from "./sachet";
import { loadMap } from "./indiamap";
import { namesakeNote, namesakes, placeBySlug, recordNear } from "./slugs";
import { HISTORY_SPANS, loadPlaceHistory, placeHistoryText, RECORD_STARTS, type HistorySpan } from "./placehistory";
import { BORROW_MAX_KM } from "./placedaily";
import { warningMatches } from "./warnareas";

// The MCP tool surface (Phase 2). Each tool is a thin adapter over an existing
// internal function, no new data logic. Read-only; all live/India-only.

export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: unknown;
  isError?: boolean;
}

const PERSONA_ENUM = ["everyone", "asthma", "elderly", "child", "outdoor", "heart"];
const READ_ONLY = { readOnlyHint: true, openWorldHint: true, idempotentHint: true } as const;

export const TOOLS = [
  {
    name: "conditions_at",
    description:
      "What the sky is doing at a place in India RIGHT NOW (not a forecast): air quality (CPCB AQI + pollutants; `air.aqi_basis` says whether the AQI is CPCB's 24-hour average ('24h') or the latest hour only ('1h', indicative), `air.aqi_partial` marks a PM-only sensor, `air.aqi_1h` is the latest hour's AQI), heat (feels-like, wet-bulb, WBGT), cold, rain, wind, fog/visibility, dust, fire-smoke, UV, and any official NDMA warning over that spot, plus an Ambient read naming the single worst hazard and the readings in order of risk (ambient.order). Separately, `heat_vs_normal`: today's modelled daily high (the model's estimate for the whole local day, so partly forecast early in the day) against the 1991-2020 normal there, null where there is no normal; `notable` is true when it stands out, and `text.readings.temp` says it in words. Pass `persona` to weight it for a vulnerable person. To target a specific ward, hospital, forest, river or boundary, resolve it with a geo source (e.g. the bharatlas MCP) first, then pass the coordinate here. For the past days (each day's air, heat, cold, rain, wind, fog, UV and fires, up to 90 days), use place_history. Surface the returned `attribution` and `disclaimer`.",
    inputSchema: {
      type: "object",
      properties: {
        place: {
          type: "string",
          description: 'A place in India: a name ("Bengaluru", "Indiranagar") or a coordinate "lat,lon".',
        },
        persona: {
          type: "string",
          enum: PERSONA_ENUM,
          description: "Weight the read for who is affected (default everyone).",
        },
        lang: {
          type: "string",
          enum: [...LANGS],
          description:
            "The language of `structuredContent.text`, the sentences mugilu's page says about this place (default en). Quote them as they are. Only `text` is translated: the Markdown content block and the JSON fields stay in English.",
        },
      },
      required: ["place"],
    },
    annotations: READ_ONLY,
  },
  {
    name: "place_history",
    description: `The last 7, 30 or 90 days at a named place in India, a day at a time: the day's air (the middle of the stations within 25 km, each by its worst reading; measured), its highest and lowest feels-like temperature, rain, strongest gust, highest UV, lowest visibility and dust (modelled, Open-Meteo), and fires seen by satellite within 100 km (NASA FIRMS). Also \`pm25_limits\`: the days the day's PM2.5 (every network's stations, faulty sensors left out; within 5 km in a metro) was over WHO's 24-hour guideline (15 µg/m³) and India's limit (60 µg/m³), of the days with a reading; approximate, say so. Each hazard comes with its days at each level (low, moderate, high, severe) and its peak, in the order of risk, the same as the place's trends page. Limits: named places only (mugilu's 793 districts and cities; a coordinate borrows the nearest one within 25 km, and says how far); the record starts ${RECORD_STARTS}, so nothing before that; at most 90 days; daily summaries, not hourly readings. Surface the returned \`attribution\` and \`disclaimer\`.`,
    inputSchema: {
      type: "object",
      properties: {
        place: {
          type: "string",
          description:
            'A named place ("Delhi", "Almora") or a coordinate "lat,lon" (the nearest named place within 25 km).',
        },
        days: { type: "number", enum: [...HISTORY_SPANS], description: "How many days back (default 30)." },
      },
      required: ["place"],
    },
    annotations: READ_ONLY,
  },
  {
    name: "search_place",
    description:
      "Resolve an Indian place name to candidates (name, detail, coordinate). Use to disambiguate before conditions_at. Covers cities, districts and air-monitoring stations. For sub-city wards, hospitals, forests, rivers or boundaries, use a geo source like the bharatlas MCP instead.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "A place name or partial name in India." } },
      required: ["query"],
    },
    annotations: READ_ONLY,
  },
  {
    name: "nearest_stations",
    description:
      "The nearest real (measured) air-quality monitoring stations to a place, with distance and current AQI. Use to judge how close hard measurement is. Conditions can be modelled when no station is near.",
    inputSchema: {
      type: "object",
      properties: {
        place: { type: "string", description: 'A place name or "lat,lon" in India.' },
        n: { type: "integer", minimum: 1, maximum: 20, description: "How many stations (default 5)." },
      },
      required: ["place"],
    },
    annotations: READ_ONLY,
  },
  {
    name: "active_warnings",
    description:
      "Official NDMA/IMD hazard warnings currently active across India (the authoritative channel). Optionally filter by a region/state name (matched against the headline).",
    inputSchema: {
      type: "object",
      properties: { region: { type: "string", description: "Optional state/region name to filter by." } },
    },
    annotations: READ_ONLY,
  },
  {
    name: "national_now",
    description:
      "The national picture right now: the worst-air, hottest, and dustiest spots in India. Filter with `kind` (air | heat | dust).",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["all", "air", "heat", "dust"], description: "Which leaderboard (default all)." },
      },
    },
    annotations: READ_ONLY,
  },
];

/** A typed coordinate outside India: say so, rather than suggest a search. */
const outsideIndia = (place: string) => `${place} is outside India. mugilu covers India only.`;

function err(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}
function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}
function listText<T>(items: T[], fmt: (x: T) => string, empty: string): string {
  return items.length ? items.map(fmt).join("\n") : empty;
}

async function conditionsAt(
  args: Record<string, unknown>,
  env: Env,
  ctx: ExecutionContext,
  onUsage: (u: UsageFacts) => void,
): Promise<ToolResult> {
  const place = str(args.place);
  if (!place) return err('`place` is required (a name or "lat,lon").');
  const persona = parsePersona(str(args.persona) || null);
  const lang = (LANGS as readonly string[]).includes(str(args.lang)) ? (str(args.lang) as Lang) : "en";
  if (parseCoordQuery(place) === null) return err(outsideIndia(place));
  const data = conditionsData(env); // the lookup below needs them: read while we resolve
  const loc = await resolveQuery(place, await loadGazetteer(env));
  if (!loc) return err(`Could not find a place in India matching "${place}". Try search_place first.`);
  // A named place owns its label (parity with /c/{slug}).
  const { conditions, usage } = await lookupConditions(env, ctx, {
    lat: loc.lat,
    lon: loc.lon,
    persona,
    fmt: "mcp",
    label: loc.label,
    data,
  });
  onUsage(usage);
  // A name several places share: say which one this is, and how to ask for the others.
  const [name, state] = (loc.label ?? "").split(", ");
  const others = name ? namesakes(name, state) : [];
  const note = others.length ? namesakeNote(loc.label!, others) : "";
  return {
    content: [{ type: "text", text: (note ? `${note}\n\n` : "") + renderConditionsMarkdown(conditions, persona) }],
    structuredContent: {
      ...(others.length && { also_named: others.map((p) => `${p.name}, ${p.state}`) }),
      ...serializeConditionsV1(conditions, persona),
      text: conditionsText(conditions, lang, persona),
    },
  };
}

async function searchPlace(args: Record<string, unknown>, env: Env): Promise<ToolResult> {
  const q = str(args.query);
  if (!q) return err("`query` is required.");
  const [snap, gaz] = await Promise.all([loadSnapshot(env), loadGazetteer(env)]);
  const hits = await buildSuggestions(snap?.stations ?? [], q, geocodeList, 8, gaz);
  const places = hits.map((s) => ({ name: s.label, detail: s.sublabel ?? null, lat: s.lat, lon: s.lon, kind: s.kind }));
  const text = listText(
    places,
    (p) => `- ${p.name}${p.detail ? ` (${p.detail})` : ""} - ${p.lat},${p.lon}`,
    `No places found for "${q}".`,
  );
  return { content: [{ type: "text", text }], structuredContent: { places } };
}

async function nearestStations(args: Record<string, unknown>, env: Env): Promise<ToolResult> {
  const place = str(args.place);
  if (!place) return err('`place` is required (a name or "lat,lon").');
  if (parseCoordQuery(place) === null) return err(outsideIndia(place));
  const snapshot = loadSnapshot(env); // read it while we resolve the place
  snapshot.catch(() => {}); // awaited below; this only covers an early return
  const loc = await resolveQuery(place, await loadGazetteer(env));
  if (!loc) return err(`Could not resolve "${place}".`);
  const nRaw = Number(args.n ?? 5);
  const n = Number.isFinite(nRaw) ? Math.min(Math.max(1, Math.trunc(nRaw)), 20) : 5;
  const snap = await snapshot;
  if (!snap) return err("No air snapshot available yet.");
  const stations = findNearest(snap.stations, loc.lat, loc.lon, n);
  const text = listText(
    stations,
    (s: NormalizedStation & { distance_km?: number }) => {
      const d = typeof s.distance_km === "number" ? ` - ${s.distance_km.toFixed(1)} km` : "";
      return `- ${s.name}${s.city ? `, ${s.city}` : ""}${d}, AQI ${s.aqi ?? "n/a"}`;
    },
    "No stations found nearby.",
  );
  return { content: [{ type: "text", text }], structuredContent: { query: loc, count: stations.length, stations } };
}

async function activeWarnings(args: Record<string, unknown>, env: Env): Promise<ToolResult> {
  const region = str(args.region).toLowerCase();
  // The feed lists ended alerts too: only those in force are "active".
  const [feed, { map }] = await Promise.all([loadWarningsSnapshot(env), loadMap(env)]);
  const snap = inForce(feed, map);
  let alerts = snap?.alerts ?? [];
  // Match the warning's places too: many headlines are in the state's own language.
  const where = new Map((map?.warnings ?? []).map((w) => [w.id, w.where ?? []]));
  if (region) alerts = alerts.filter((a) => warningMatches(a, where.get(a.identifier) ?? [], region));
  const text = listText(
    alerts,
    (a) => `- [${a.category}] ${a.headline} - ${a.issuer}`,
    region ? `No active warnings matching "${region}".` : "No active warnings nationally.",
  );
  return {
    content: [{ type: "text", text }],
    structuredContent: { generated_at: snap?.generated_at ?? null, count: alerts.length, alerts },
  };
}

async function placeHistoryTool(args: Record<string, unknown>, env: Env): Promise<ToolResult> {
  const place = str(args.place);
  if (!place) return err('`place` is required (a name or "lat,lon").');
  if (parseCoordQuery(place) === null) return err(outsideIndia(place));
  const span = (HISTORY_SPANS as readonly number[]).includes(Number(args.days))
    ? (Number(args.days) as HistorySpan)
    : 30;
  const loc = await resolveQuery(place, await loadGazetteer(env));
  if (!loc) return err(`Could not find a place in India matching "${place}". Try search_place first.`);
  // A named place's own record, else the nearest named place's within 25 km (as its page shows).
  const near = loc.slug ? undefined : recordNear(loc.lat, loc.lon);
  const p = loc.slug ? placeBySlug(loc.slug) : near && near.km <= BORROW_MAX_KM ? near.place : undefined;
  if (!p)
    return err(
      `No daily record near "${place}": records are kept for mugilu's named places, and the nearest, ${near?.place.name ?? "none"}, is ${near ? Math.round(near.km) : "?"} km away (over ${BORROW_MAX_KM} km).`,
    );
  const h = await loadPlaceHistory(env, p, span);
  if (!h) return err(`The record for ${p.name} is not ready yet; try again later.`);
  const borrowed = near && !loc.slug ? { borrowed_km: +near.km.toFixed(1) } : {};
  const lead = near && !loc.slug ? `The nearest named place, ${p.name}, ${near.km.toFixed(1)} km away.\n` : "";
  return {
    content: [{ type: "text", text: lead + placeHistoryText(h) }],
    structuredContent: { ...h, ...borrowed },
  };
}

async function nationalNow(args: Record<string, unknown>, env: Env): Promise<ToolResult> {
  const kind = str(args.kind) || "all";
  const want = (k: string) => kind === "all" || kind === k;
  const { highlights: h } = await composeHighlights(env);
  const place = (p: { name: string; station?: string; state?: string }) =>
    [p.station, p.name, p.state].filter(Boolean).join(", ");
  const out: Record<string, unknown> = {};
  const lines: string[] = [];
  if (want("air") && h.worstAir) {
    out.worstAir = h.worstAir;
    lines.push(`Worst air: ${place(h.worstAir)} - AQI ${h.worstAir.aqi} (${h.worstAir.band})`);
  }
  if (want("heat") && h.hottest) {
    out.hottest = h.hottest;
    lines.push(`Hottest: ${place(h.hottest)} - feels ${Math.round(h.hottest.apparent_c)}°`);
  }
  if (want("dust") && h.dustiest) {
    out.dustiest = h.dustiest;
    lines.push(`Dustiest: ${place(h.dustiest)} - ${Math.round(h.dustiest.dust_ug_m3)} µg/m³`);
  }
  return { content: [{ type: "text", text: lines.join("\n") || "No national snapshot yet." }], structuredContent: out };
}

type Run = (
  args: Record<string, unknown>,
  env: Env,
  ctx: ExecutionContext,
  onUsage: (u: UsageFacts) => void,
) => Promise<ToolResult>;

/** Each tool's handler. Its keys are the only names a usage counter can carry. */
const RUN: Record<string, Run> = {
  conditions_at: conditionsAt,
  search_place: searchPlace,
  nearest_stations: nearestStations,
  active_warnings: activeWarnings,
  national_now: nationalNow,
  place_history: placeHistoryTool,
};

/** Dispatch a tools/call and record it: a counter per tool and one for errors (D1),
 *  plus one anonymous event naming the tool (with the reading's facts for
 *  conditions_at). Returns undefined for an unknown tool name, which records nothing. */
export async function callTool(
  name: string,
  args: Record<string, unknown>,
  env: Env,
  ctx: ExecutionContext,
  caller: Caller,
): Promise<ToolResult | undefined> {
  if (!Object.hasOwn(RUN, name)) return undefined;
  let usage: UsageFacts | undefined;
  let failed = true; // until the tool returns a result that is not an error
  try {
    const result = await RUN[name](args, env, ctx, (u) => (usage = u));
    failed = !!result.isError;
    return result;
  } finally {
    const counts = { [`mcp:tool:${name}`]: 1, "mcp:err": failed ? 1 : 0 };
    // A reading also counts by client class and its failed upstreams, in the same write.
    ctx.waitUntil(
      usage
        ? recordLookup(env, usage, "mcp", caller, { ...counts, ...upstreamCounts(usage.failed) })
        : bump(env, counts),
    );
    recordEvent(env, usage ?? null, { format: "mcp", caller, tool: name });
  }
}
