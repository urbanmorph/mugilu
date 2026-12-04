import { RECORD_STARTS } from "./placehistory";
import { allSlugPlaces } from "./slugs";
import { allHubs } from "./states";
import { sourcesMarkdown } from "./sources";
import { TOOLS } from "./mcptools";
import { HAZARDS } from "./hazards";

// Discoverability + agent front-door files: plain-text/XML siblings to the HTML
// pages, so people, search engines, and LLM crawlers all find the same surface.
// All built from the live route set, no stale OAQ leftovers.

/** robots.txt, one policy with yellide (23 Nov 2026): open to people's search and to agents answering
 *  their questions (search engines, AI search, assistants fetching a page for a person), and to the API
 *  and MCP; closed to model-training crawlers and SEO backlink databases, which send no one here. The
 *  Cloudflare zone blocks the same crawlers for those that ignore this file. The kiosk view and the
 *  embed card are a place page again, for a screen or another site: not crawled. Search and answer
 *  crawlers are never named, so the wildcard group is theirs. */
export function robotsTxt(siteUrl: string): string {
  return [
    "# mugilu is for people and for agents answering their questions: search engines, AI search and assistants",
    "# that fetch a page for a person, the API (/c/{place}.json, see /openapi.json) and the MCP server (/mcp) are",
    "# welcome. Content signals (https://contentsignals.org): search yes, answers that use our pages yes, model",
    "# training no.",
    "User-agent: *",
    "Content-Signal: search=yes, ai-input=yes, ai-train=no",
    "Allow: /",
    "# The kiosk view and the embed card repeat a place page, for a screen or another site.",
    "Disallow: /*?kiosk",
    "Disallow: /*&kiosk",
    "Disallow: /embed/",
    "",
    "# AI training: no.",
    ...[
      "GPTBot",
      "ClaudeBot",
      "CCBot",
      "Google-Extended",
      "Applebot-Extended",
      "meta-externalagent",
      "Amazonbot",
      "Bytespider",
      "cohere-ai",
      "cohere-training-data-crawler",
      "Diffbot",
      "ImagesiftBot",
      "Omgilibot",
      "Timpibot",
      "Reflectionbot",
      "RiverBot",
    ].map((a) => `User-agent: ${a}`),
    "Disallow: /",
    "",
    "# SEO backlink databases: they send no one here.",
    ...[
      "AhrefsBot",
      "SemrushBot",
      "MJ12bot",
      "DataForSeoBot",
      "SERankingBacklinksBot",
      "SerpstatBot",
      "DotBot",
      "BLEXBot",
      "barkrowler",
    ].map((a) => `User-agent: ${a}`),
    "Disallow: /",
    "",
    `Sitemap: ${siteUrl}/sitemap.xml`,
    "",
  ].join("\n");
}

/** /.well-known/mcp.json: where agents find the hosted MCP server, and the tools it has.
 *  The tool names come from TOOLS, so this file can't drift from what /mcp serves. */
export function mcpJson(siteUrl: string): string {
  return JSON.stringify(
    {
      name: "mugilu",
      title: "mugilu: the open sky of India",
      description: `The sky over any place in India now: ${HAZARDS}, with the single worst hazard named. Free, no sign-in.`,
      homepage: siteUrl,
      remotes: [{ type: "streamable-http", url: `${siteUrl}/mcp` }],
      tools: TOOLS.map((t) => t.name),
      license: "Code MIT; each data source keeps its own licence",
    },
    null,
    2,
  );
}

/** llms.txt: the LLM-friendly manifest of what mugilu is and how to read it. */
export function llmsTxt(siteUrl: string): string {
  return `# mugilu - India's open sky

> Give a coordinate anywhere in India and get what the sky is doing to you right
> now: ${HAZARDS} over that
> spot, plus an Ambient read naming the single worst hazard for you. Open and free;
> code is MIT, each data source keeps its own licence.
> Informational only, not for medical, emergency, or safety-critical decisions.

## Entry points
- [MCP server](${siteUrl}/mcp): for AI agents (JSON-RPC 2.0 over Streamable HTTP, MCP 2025-06-18; tools: conditions_at, search_place, nearest_stations, active_warnings, national_now, place_history; plus resources and prompts)
- [OpenAPI spec](${siteUrl}/openapi.json): the REST read API
- [Conditions page](${siteUrl}/c/12.97,77.59): ${siteUrl}/c/{lat},{lon}, or a named place like ${siteUrl}/c/bengaluru
- [Conditions JSON](${siteUrl}/c/12.97,77.59.json): ${siteUrl}/c/{lat},{lon}.json
- [Conditions Markdown](${siteUrl}/c/12.97,77.59.md): ${siteUrl}/c/{lat},{lon}.md
- [Conditions image](${siteUrl}/c/12.97,77.59.png): ${siteUrl}/c/{lat},{lon}.png, a timestamped PNG of the read
- [Embeddable card](${siteUrl}/embed/12.97,77.59): ${siteUrl}/embed/{lat},{lon}
- [Display for a wall screen](${siteUrl}/display): or add ?kiosk to any /c URL; it refreshes itself
- [Persona weighting](${siteUrl}/c/delhi?as=asthma): add ?as=asthma|elderly|child|outdoor|heart to any /c URL
- [Hindi](${siteUrl}/hi) and [Kannada](${siteUrl}/kn): the same pages under /hi/ and /kn/
- [Nearest air stations](${siteUrl}/near?lat=12.97&lon=77.59): ${siteUrl}/near?lat={lat}&lon={lon}
- [Place search](${siteUrl}/suggest?q=bengaluru): ${siteUrl}/suggest?q={name}
- [Air leaderboard](${siteUrl}/index.json): also ${siteUrl}/index.md
- [Active warnings](${siteUrl}/warnings): national, also .json and .md
- [Every place](${siteUrl}/places): every district and city by state, each marked when it lies inside an area under an official warning
- Per-station: ${siteUrl}/s/{provider}/{id}.json and .md
- Station JSON (/near, /index.json, /s/...json) carries "units" (CO mg/m3, other pollutants ug/m3, CPCB AQI); each station's "aqi_basis" is "24h" (CPCB's 24-hour averages) or "1h" (the latest hour only, indicative), with "aqi_partial" for a PM-only sensor and "aqi_1h" for the latest hour; it lists only stations that reported within "fresh_within_hours" (3); each station has its reading time "ts"
- Attribution: add ?ref=your-site.com to any API or /embed URL to have the call counted under your site's domain (only a domain is kept; any other value is counted without its words, and no one's name is kept)
- [About](${siteUrl}/about)
- [Methodology](${siteUrl}/methodology): the Ambient thresholds, glass-box
- [Terms and attribution](${siteUrl}/terms)

## No key; name your app
No key or sign-up for the API or the MCP server. Please send a \`User-Agent\` that names your app (for example \`my-app/1.0\`). We read it only to tell apps, AI tools and crawlers apart, so our counts of how each mode is used stay honest. We don't store it, and we don't track who you are.
We count MCP calls by the app name your client sends, and keep nothing else.

## What a conditions response carries
The JSON is a versioned, self-describing contract: a "schema" and "version", and a
"units" map (notably CO is mg/m3 while other pollutants are ug/m3). Layers: air
(AQI + band + pollutants; measured, or modelled where no
station is within 50 km or the nearest is over 500 m above or below the point, then named
in air.station_apart), heat (temperature, humidity, feels-like, wet-bulb, WBGT),
heat_vs_normal (today's high against the 1991-2020 normal here; shown on pages only
when 3 C or more apart), rain, uv, dust, wind, visibility, fire/crop-burn smoke
(NASA FIRMS), and any official NDMA/SACHET warnings whose area covers the point
("warnings"; others active within 40 km are in "nearby_warnings"). Each layer carries
its "source", a "kind" (measured / modelled / observed) and its own "as_of". An
"ambient" object names the single worst hazard weighted by persona, with a plain
"summary", the persona's own step ("persona_action") and other raised trigger
("persona_also"), and "order": the readings in the order every mugilu surface shows
them (the headline hazard first, then by risk), with "persona_layers" marking the
persona's own. Every response also carries "refresh_after_seconds" (how long the reading
stays current). Attribution and a disclaimer travel inside every response.

## Freshness and polling
mugilu recomputes on a ~15-minute cycle. Air quality and official warnings only
change hourly; weather (heat, wet-bulb, wind, UV, dust) moves at most every 15
minutes. A single conditions response already carries every layer, each with its own
"as_of", so you never need to poll per-metric. Refresh at most once every 15 minutes
(the "refresh_after_seconds" value, also sent as the Cache-Control max-age on JSON,
Markdown and /embed): polling faster returns identical data. If you display many
places, that rate is per place. Readings are current, never a forecast.

## Sources
${sourcesMarkdown()}
Code: MIT.
`;
}

/** OpenAPI 3.1 spec for the read API. Doubles as ChatGPT Custom-GPT Actions and
 *  developer docs. Covers the conditions (JSON, Markdown, image), search, nearest,
 *  station, leaderboard and warnings endpoints; the conditions body is the
 *  self-describing mugilu/conditions v1. A test keeps it level with llms.txt. */
export function openApiSpec(siteUrl: string): object {
  const persona = {
    name: "as",
    in: "query",
    required: false,
    description: "Weight the Ambient read for a vulnerability.",
    schema: { type: "string", enum: ["asthma", "elderly", "child", "outdoor", "heart"] },
  };
  const ref = {
    name: "ref",
    in: "query",
    required: false,
    description: "Identify your app/site (aggregate attribution).",
    schema: { type: "string" },
  };
  const ok = (description: string, schema: object = { type: "object" }) => ({
    "200": { description, content: { "application/json": { schema } } },
  });
  const md = (description: string) => ({
    "200": { description, content: { "text/markdown": { schema: { type: "string" } } } },
  });
  const coord = {
    name: "coord",
    in: "path",
    required: true,
    description: 'lat,lon (e.g. "12.97,77.59").',
    schema: { type: "string" },
    example: "12.97,77.59",
  };
  const station = [
    { name: "provider", in: "path", required: true, schema: { type: "string" }, example: "cpcb" },
    { name: "id", in: "path", required: true, schema: { type: "string" }, example: "301" },
  ];
  const str = { type: "string" };
  // data/warnings.json (sachet.ts WarningsSnapshot, FeedAlert), the ended alerts left out (inForce).
  const warnings = {
    type: "object",
    required: ["generated_at", "count", "alerts"],
    properties: {
      generated_at: { type: "string", format: "date-time" },
      count: { type: "integer" },
      alerts: {
        type: "array",
        items: {
          type: "object",
          properties: {
            identifier: { ...str, description: "SACHET's CAP identifier." },
            headline: { ...str, description: "IMD's or NDMA's own words, in the language they issued it." },
            category: { ...str, description: 'CAP category, e.g. "Met".' },
            issuer: { ...str, description: "The issuing office." },
            link: { ...str, description: "The full CAP record on SACHET." },
            sent: { ...str, description: "When it was issued (RFC 822, as the feed gives it)." },
            expires: {
              type: "string",
              format: "date-time",
              description: "When it ends, from its CAP record; absent until that record has been read.",
            },
          },
        },
      },
    },
  };
  return {
    openapi: "3.1.0",
    info: {
      title: "mugilu: India's open sky",
      version: "1.0.0",
      description: `Give any point in India and get what the sky is doing right now: ${HAZARDS} (NDMA/IMD), with heat carrying wet-bulb and today's high against the 1991-2020 normal, plus a persona-weighted Ambient read with the readings in order of risk (ambient.order). Informational only, not for medical, emergency, or safety-critical use. Freshness: readings recompute on a ~15-minute cycle (air and warnings change hourly, weather at most every 15 min). Each response carries refresh_after_seconds and a matching Cache-Control max-age; poll at most once every 15 minutes per place, faster returns identical data. No key. Please send a \`User-Agent\` that names your app (for example \`my-app/1.0\`). We read it only to tell apps, AI tools and crawlers apart, so our counts of how each mode is used stay honest. We don't store it, and we don't track who you are.`,
      license: { name: "Sources keep their own licence; see /terms", url: `${siteUrl}/terms` },
      contact: { url: siteUrl },
    },
    servers: [{ url: siteUrl }],
    paths: {
      "/c/{coord}.json": {
        get: {
          operationId: "conditionsAt",
          summary: "Sky conditions at a coordinate, right now (mugilu/conditions v1).",
          parameters: [coord, persona, ref],
          responses: ok(
            "A versioned conditions object: air, heat, heat_vs_normal (today's high vs the 1991-2020 normal here), rain, uv, dust, wind, visibility, smoke, warnings (official warnings whose area covers the point), nearby_warnings (active within 40 km, not over it), an ambient read (summary, persona_action, persona_also, order, persona_layers), and text: the sentences mugilu's page says (answer, and one per reading), in the request's language (/hi/c/… or /kn/c/… for Hindi or Kannada).",
          ),
        },
      },
      "/c/{coord}.md": {
        get: {
          operationId: "conditionsAtMarkdown",
          summary: "The same conditions as Markdown, for LLMs and plain-text readers.",
          parameters: [coord, persona, ref],
          responses: md("The conditions read in Markdown, with its attribution and disclaimer."),
        },
      },
      "/c/{coord}.png": {
        get: {
          operationId: "conditionsAtImage",
          summary: "A timestamped snapshot image of the conditions read.",
          parameters: [coord, persona],
          responses: {
            "200": {
              description: "A PNG card.",
              content: { "image/png": { schema: { type: "string", format: "binary" } } },
            },
          },
        },
      },
      "/c/{slug}/trends.json": {
        get: {
          operationId: "placeHistory",
          summary: `A named place's last 7, 30 or 90 days, a day at a time (mugilu.place_history v1). The record starts ${RECORD_STARTS}.`,
          parameters: [
            {
              name: "slug",
              in: "path",
              required: true,
              description: "A named place's slug, as in /c/{slug} (see /places).",
              schema: { type: "string" },
            },
            { name: "days", in: "query", required: false, schema: { type: "integer", enum: [7, 30, 90], default: 30 } },
          ],
          responses: ok(
            "Each day's air (measured: the middle of the stations within 25 km, each by its worst reading), feels-like high and low, rain, gust, UV, visibility and dust (modelled), and fires within 100 km; each hazard's days at each level and its peak, in the order of risk; attribution and disclaimer.",
          ),
        },
      },
      "/near": {
        get: {
          operationId: "nearestStations",
          summary: "Nearest measured air-quality stations to a point.",
          parameters: [
            { name: "lat", in: "query", required: true, schema: { type: "number" } },
            { name: "lon", in: "query", required: true, schema: { type: "number" } },
            {
              name: "n",
              in: "query",
              required: false,
              description: "How many (1-50, default 5).",
              schema: { type: "integer" },
            },
          ],
          responses: ok(
            "The nearest stations with distance and current CPCB AQI. `units` gives the units (CO in mg/m3, other pollutants ug/m3); only stations that reported within `fresh_within_hours` are listed, each with its reading time `ts`.",
          ),
        },
      },
      "/suggest": {
        get: {
          operationId: "searchPlace",
          summary: "Resolve an Indian place name to candidates (name, coordinate).",
          parameters: [{ name: "q", in: "query", required: true, schema: { type: "string" } }],
          responses: ok("Candidate places."),
        },
      },
      "/index.json": {
        get: {
          operationId: "airLeaderboard",
          summary: "National air leaderboard (all reporting stations).",
          responses: ok(
            "The current air snapshot: every station that reported within `fresh_within_hours`, with `units` as for /near.",
          ),
        },
      },
      "/index.md": {
        get: {
          operationId: "airLeaderboardMarkdown",
          summary: "The national air leaderboard as Markdown.",
          responses: md("The leaderboard in Markdown."),
        },
      },
      "/warnings.json": {
        get: {
          operationId: "activeWarnings",
          summary: "Active official NDMA/IMD warnings across India.",
          responses: ok(
            "The alerts in force now: SACHET's feed, without the alerts that have ended. count is the alerts listed.",
            warnings,
          ),
        },
      },
      "/warnings.md": {
        get: {
          operationId: "activeWarningsMarkdown",
          summary: "Active official warnings as Markdown.",
          responses: md("The warnings in Markdown."),
        },
      },
      "/s/{provider}/{id}.json": {
        get: {
          operationId: "station",
          summary: "One air-quality station's latest reading.",
          parameters: station,
          responses: ok(
            "`station` (id, name, city, state, lat, lon, pollutants, CPCB aqi and band, ts), with `units` and `fresh_within_hours` as for /near.",
          ),
        },
      },
      "/s/{provider}/{id}.md": {
        get: {
          operationId: "stationMarkdown",
          summary: "One station's latest reading as Markdown.",
          parameters: station,
          responses: md("The station's reading in Markdown."),
        },
      },
    },
  };
}

/** sitemap.xml: the stable, canonical pages (per-coordinate pages are infinite).
 *  lastmod tells crawlers when to recrawl. The home and warnings pages change their
 *  indexable text daily, so they carry today's date. A place page carries the day its
 *  headline last changed and a trend page the day its record grew (`dates`, from
 *  lastmod.ts); stamping all ~800 with today's date every day would teach crawlers to
 *  distrust our lastmod. Everything else carries the fixed date: bump STATIC when a
 *  page's text (not its live numbers) changes. */
/** Every indexable page: the static pages, the /places directory and a named /c/{slug}
 *  page per district (the sitemap's list). */
export function sitemapPaths(): string[] {
  return [
    "/",
    "/about",
    "/methodology",
    "/terms",
    "/places",
    "/warnings",
    ...allHubs().map((st) => `/state/${st.slug}`),
    ...allHubs().map((st) => `/state/${st.slug}/warnings`),
    ...allSlugPlaces().map((p) => `/c/${p.slug}`),
    // Each place's 30-day record (the 7- and 90-day views are its query variants).
    ...allSlugPlaces().map((p) => `/c/${p.slug}/trends`),
  ];
}

/** A page's URL in a language: English is unprefixed (canonical); hi/kn get a /prefix. */
export const localizedUrl = (siteUrl: string, p: string, l: string) =>
  `${siteUrl}${l === "en" ? "" : "/" + l}${p === "/" ? "" : p}`;

export function sitemapXml(siteUrl: string, dates: Record<string, string> = {}): string {
  const today = new Date().toISOString().slice(0, 10);
  // Bumped 22 Nov 2026: place pages say their readings in sentences, with warnings and questions.
  const STATIC = "2026-11-22";
  const live = new Set(["/", "/warnings"]);
  // A place or trend page's own date (lastmod.ts), never before the fixed date: a text change
  // bumps every page at once.
  const lastmod = (p: string) => (live.has(p) ? today : dates[p] && dates[p] > STATIC ? dates[p] : STATIC);
  const paths = sitemapPaths();
  const loc = (p: string, l: string) => localizedUrl(siteUrl, p, l);
  // hreflang alternates so search engines pair the three language versions (+ x-default).
  const alts = (p: string) =>
    ["en", "hi", "kn"].map((l) => `<xhtml:link rel="alternate" hreflang="${l}" href="${loc(p, l)}"/>`).join("") +
    `<xhtml:link rel="alternate" hreflang="x-default" href="${loc(p, "en")}"/>`;
  const urls = paths
    .map((p) => `  <url><loc>${loc(p, "en")}</loc><lastmod>${lastmod(p)}</lastmod>${alts(p)}</url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls}
</urlset>
`;
}
