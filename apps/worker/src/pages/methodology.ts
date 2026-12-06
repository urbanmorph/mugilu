import { esc, trusted } from "../html";
import { RISK_BANDS, THRESHOLD_ROWS } from "../score";
import { lp, put, t, type Lang } from "../i18n";
import { cards, dataTable, LEVEL_SHAPE, LEVEL_WORD, levelChip, pull, shape } from "../ui/components";
import { SQUARES_NOTE } from "../ui/map";
import { SEVERITY_BAND } from "../warnareas";
import { marked, P, splitAs, splitInto, textPage } from "./text";

// The live paragraphs, as keys. English renders its markup version; hi/kn their reviewed
// translation, split at sentence ends to fill the boxes (pages/text.ts).
const LEAD =
  "mugilu names the single worst thing the sky is doing to you right now, weighted for who you are. It's a glass box: every threshold below is public, and each row says where its edges come from. Informational only, never medical or safety advice.";
const ONE_KEY = `Each hazard is scored 0 to 3 (low, moderate, high, severe). We surface the worst one, named in plain words ("Severe air", "High heat"), with one sentence on what to do. The other readings follow in order of risk. Averaging would hide the thing that matters, so we never average.`;
const ONE_EN = `Each hazard is scored 0–3 (low · moderate · high · severe). We surface the <b>worst</b> one, named in plain words ("Severe air", "High heat"), with one sentence on what to do. The other readings follow in order of risk. Averaging would hide the thing that matters, so we never average.`;
const WHO_KEY = `Pick a vulnerability (asthma, older adults, children, outdoor workers, heart) and the hazards that group feels more keenly are bumped up one level (so an asthmatic sees moderate air as "high"). The read then says how that group should take it ("The air is moderate. For asthma & lungs, treat it as high."), and the readings that matter to that group are tagged "for you". When your trigger isn't the headline but is still elevated, a second line surfaces it ("also watch: air is high"). The persona is a toggle you choose: never inferred, never stored.`;
const WHO_EN = esc(WHO_KEY).replace("toggle you choose", "toggle <b>you</b> choose");
const NOTE_KEY =
  "Heat takes the worst of feels-like, wet-bulb and WBGT, and the persona toggle bumps a sensitive hazard up one level. The air is the nearest station within 50 km, unless it stands over 500 m above or below the place (then Open-Meteo's model, with the station named); fires seen by satellite are shown for context and never scored, because the air reading carries any smoke that reaches you. The full logic is the open {score}, and every layer's source and licence is on {terms}.";
const NORMAL_KEY =
  "On days when it stands out, the heat layer compares today's modelled high with the normal high for that place and time of year, from 1991-2020 ERA5 reanalysis (Copernicus) via Open-Meteo. It shows only when the two are 3 °C or more apart, and never in the high Himalaya (Ladakh, Lahaul and Spiti, Kinnaur), where the reanalysis runs several degrees too cold. It is not a heatwave declaration, which only IMD makes.";

/** How the AQI is worked out (aqi24.ts, W25). */
const AQI_KEY =
  "CPCB's AQI averages each pollutant over 24 hours (8 for carbon monoxide and ozone). mugilu keeps every station's hourly readings and does the same once a station has 16 of the last 24 hours (6 of 8 for those two). The AQI is the worst pollutant's sub-index. CPCB asks for three pollutants, one of them PM2.5 or PM10; a sensor that measures only PM shows a partial AQI, marked so. Until a station has the hours, and for Open-Meteo's model, the AQI is from the latest hour only and says so. Beside a 24-hour AQI, the latest hour's PM2.5 is shown too.";

const PM25_KEY =
  "On a place's trends, mugilu counts the days its air was over the 24-hour PM2.5 limits: WHO's guideline of 15 µg/m³ (2021) and India's standard of 60 µg/m³ (CPCB, 2009). A station's day counts when it has 16 or more hours of readings, and a place's day is the middle of its stations: within 5 km where 20 or more stations lie within 25 km, otherwise within 25 km. Every network counts the same, CPCB's monitors and the low-cost sensors alike. A sensor that, on 3 of its last 7 days, read under 2 µg/m³, the same all day, or over three times or under a third of the stations within 10 km is left out until it reads true again. Over the first 51 days, two CPCB monitors within 2 km of each other fell on the same side of India's limit on 79% of days, a low-cost sensor and a CPCB monitor on 74 to 78%, and mugilu measures the CPCB figure again each month over the last 90 days. So each count is approximate, each station's page says how often it agreed with the stations within 2 km, and the air record starts on 15 October 2026.";

const MAP_KEY =
  "The map of India on the home page uses the same four levels. When official warnings are in force, it opens on them: each warned area takes its level from the severity IMD or NDMA gives in the alert. Where warnings overlap, the higher level is on top. Otherwise it opens on what is worst.";

/** The map's rules: the warning levels as a table built from the mapping the map itself uses. */
function mapBody(lang: Lang): string {
  // The alert's own word (CAP's English code), after its meaning on the hi and kn pages.
  const word = (sev: string) => {
    const code = sev[0].toUpperCase() + sev.slice(1);
    return lang === "en" ? code : `${t(code, lang)} (${code})`;
  };
  const rows = [
    ...Object.entries(SEVERITY_BAND).map(([sev, band]) => [esc(word(sev)), levelChip(band, lang)]),
    [esc(t("Any other", lang)), levelChip("moderate", lang)],
  ];
  const cols = [{ label: t("Severity in the alert", lang) }, { label: t("Level on the map", lang) }];
  return (
    P(esc(t(MAP_KEY, lang))) +
    dataTable(cols, rows, cols.map((c) => c.label).join(", ")) +
    P(esc(t(SQUARES_NOTE, lang)))
  );
}

/** The level strip: 0-3 as their fills, shapes and words (the sentence above names them). */
const levelStrip = (lang: Lang) =>
  `<div class="levels" aria-hidden="true">${RISK_BANDS.map(
    (k, i) =>
      `<div class="fill ${k}"><span class="n">${i}</span>${shape(LEVEL_SHAPE[k])}${esc(t(LEVEL_WORD[k], lang))}</div>`,
  ).join("")}</div>`;

/** Glass-box methodology: how the Ambient read is computed, with the public thresholds. */
export function renderMethodology(lang: Lang = "en"): string {
  const lead = splitAs(LEAD, LEAD, lang, 3);

  const oneBody = splitInto(
    ONE_EN,
    ONE_KEY,
    lang,
    4,
    (s) => P(s[0]) + levelStrip(lang) + cards([P(s[1]), P(s[2])], { cols: 2 }) + pull(s[3]),
    (whole) => P(whole) + levelStrip(lang),
  );

  const whoBody = splitInto(
    WHO_EN,
    WHO_KEY,
    lang,
    4,
    (s) => cards([P(s[0]), P(s[1]), P(s[2])], { cols: 3 }) + pull(s[3]),
  );

  // The note carries two links; word order differs across languages, so the slots are filled
  // after lookup.
  const scoreLink = `<a href="https://github.com/urbanmorph/mugilu/blob/main/apps/worker/src/score.ts">score.ts</a>`;
  const termsLink = `<a href="${lp("/terms", lang)}">${marked("terms & attribution", lang, "terms &amp; attribution")}</a>`;
  const withLinks = (s: string) => put(s, { score: scoreLink, terms: termsLink });
  const noteBody = splitInto(
    NOTE_KEY,
    NOTE_KEY,
    lang,
    3,
    (s) => cards([P(s[0]), P(s[1])], { cols: 2, quiet: true }) + cards([P(withLinks(s[2]))], { quiet: true }),
    (whole) => P(withLinks(whole)),
  );

  const aqiBody = splitInto(
    AQI_KEY,
    AQI_KEY,
    lang,
    6,
    (s) => P(`${s[0]} ${s[1]}`) + cards([P(`${s[2]} ${s[3]}`), P(`${s[4]} ${s[5]}`)], { cols: 2 }),
  );
  const pm25Body = splitInto(
    PM25_KEY,
    PM25_KEY,
    lang,
    6,
    (s) => P(`${s[0]} ${s[1]}`) + cards([P(`${s[2]} ${s[3]}`), P(`${s[4]} ${s[5]}`)], { cols: 2 }),
  );
  const normalBody = splitInto(
    NORMAL_KEY,
    NORMAL_KEY,
    lang,
    3,
    (s) => P(s[0]) + cards([P(s[1]), P(s[2])], { cols: 2 }),
  );

  // The table's name differs from its section's ("The thresholds"): two landmarks never share one.
  const hazard = t("Hazard", lang);
  // Each level column is headed by its shape and word on its level's fill, as on every chip.
  const levels = RISK_BANDS.slice(1);
  const words = levels.map((k) => t(LEVEL_WORD[k], lang));
  const heads = levels.map((k, i) => ({ label: trusted(shape(LEVEL_SHAPE[k]) + esc(words[i])), cls: `fill ${k}` }));
  const table = dataTable(
    [{ label: hazard }, ...heads, { label: t("Where it comes from", lang) }],
    THRESHOLD_ROWS.map((r) => [esc(t(r.hazard, lang)), ...r.cells.map(esc), esc(t(r.basis, lang))]),
    `${hazard}: ${words.join(", ")}`,
  );

  return textPage({
    path: "/methodology",
    lang,
    title: t("How mugilu works: the Ambient read explained", lang),
    desc: t(
      "How mugilu's Ambient read is computed: the public, auditable thresholds for air, heat, cold, wind, fog, UV and dust, and how the persona weighting works.",
      lang,
    ),
    kicker: t("How it works", lang),
    h1: t("How the Ambient read works", lang),
    lead: lead ? lead[0] : t(LEAD, lang),
    lead2: lead ? `${lead[1]} ${lead[2]}` : undefined,
    sections: [
      { id: "one", title: t("One read, never an average", lang), icon: "target", body: oneBody },
      { id: "who", title: t("For who you are", lang), icon: "person", body: whoBody },
      { id: "thresholds", title: t("The thresholds", lang), icon: "ruler", body: table + noteBody },
      { id: "aqi", title: t("How the AQI is worked out", lang), icon: "air", body: aqiBody },
      { id: "pm25", title: t("Days over the PM2.5 limits", lang), icon: "air", body: pm25Body },
      { id: "normal", title: t("Today against normal", lang), icon: "heat", body: normalBody },
      { id: "map", title: t("The map", lang), icon: "warn", body: mapBody(lang) },
    ],
  });
}
