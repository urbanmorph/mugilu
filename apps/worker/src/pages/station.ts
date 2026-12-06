import { type NearStation, type NormalizedStation } from "../types";
import { AQI_BAND_LABEL, aqiBand, subIndex } from "../aqi";
import { providerName } from "../sources";
import { pollutantParts } from "../formats";
import { esc } from "../html";
import { RISK_BANDS, airLevelOf } from "../score";
import { lp, t, tHtml, type Lang } from "../i18n";
import { SITE, ld, relTime } from "../ui/shell";
import { HOME_OG } from "../og-html";
import { pageShell } from "../ui/page-shell";
import {
  autoLane,
  backLink,
  band,
  BAND_SHAPE,
  bandChip,
  barRows,
  dataTable,
  lane,
  linkButton,
  linkRow,
  notice,
  pageHead,
  panel,
  plate,
  stack,
  stamp,
  wrap,
} from "../ui/components";
import { readTint, stationPath } from "./read";
import type { StationAgreement } from "../agreement";
import { INDIA_PM25 } from "../pm25day";

/** The CPCB sub-index of each pollutant (its place on the 0-500 AQI scale), where it has one. */
function subIndices(s: NormalizedStation) {
  return pollutantParts(s.pollutants).flatMap((p) => {
    const si = subIndex(p.key as Parameters<typeof subIndex>[0], p.value);
    return si == null ? [] : [{ ...p, si }];
  });
}

/** The pollutants as BarRows on one 0-500 scale, each in its band; the CPCB limit (100) dashed. */
function pollutantPanel(s: NormalizedStation, lang: Lang): string {
  const items = subIndices(s).map((p) => ({
    label: p.label,
    // Whole µg/m³ (CO keeps its decimals, as on the place page).
    value: `${p.key === "co" ? p.value : Math.round(p.value)} ${esc(p.unit)}`,
    pct: (p.si / 500) * 100,
    band: aqiBand(p.si),
  }));
  if (!items.length) return "";
  return panel(
    barRows(items, 20, lang) +
      `<p class="t-meta">${esc(t("Each bar is the pollutant on CPCB's 0-500 AQI scale, in its band's colour.", lang))}</p>`,
  );
}

/** The stations around this one, each to its own page, with its reading and distance. */
function nearbyPanel(nearby: NearStation[], lang: Lang): string {
  if (!nearby.length) return "";
  const rows = nearby.map((n) => [
    `<a href="${esc(lp(stationPath(n.provider, n.raw_id), lang))}">${esc(n.name)}</a>`,
    n.aqi != null ? bandChip(n.band, `${n.aqi} ${t(AQI_BAND_LABEL[n.band] ?? "", lang)}`) : "",
    n.distance_km != null ? `${n.distance_km.toFixed(1)} km` : "",
  ]);
  return panel(
    dataTable(
      [{ label: t("Station", lang) }, { label: "AQI" }, { label: t("Distance", lang), num: true }],
      rows,
      undefined,
      { stackOnPhone: true, labelledBy: "near" },
    ),
    { title: t("Air stations near here", lang), id: "near", icon: "station", flush: true },
  );
}

/** How the sensor compares (W27, agreement.ts): its days on the same side of India's PM2.5 limit as
 *  the stations within 2 km, and whether the fault guard leaves it out this week. */
function agreementPanel(a: StationAgreement | null | undefined, lang: Lang): string {
  if (!a) return "";
  const lines = [
    a.d != null &&
      t(
        "In the last 90 days, on {d} days with another station within 2 km, this one was on the same side of India's daily PM2.5 limit ({india} µg/m³) as they were on {same}.",
        lang,
        { d: a.d, same: a.same ?? 0, india: INDIA_PM25 },
      ),
    a.excluded &&
      t(
        "This week it is left out of the counts of days over the PM2.5 limits: on 3 or more of the last 7 days its reading was stuck, near zero, or far from the stations around it.",
        lang,
      ),
  ].filter((x): x is string => !!x);
  return panel(
    stack(
      lines.map((l) => `<p>${esc(l)}</p>`).join("") +
        `<p class="t-meta"><a href="${esc(lp("/methodology#pm25", lang))}">${esc(t("How the days are counted", lang))}</a></p>`,
    ),
    { title: t("How this sensor compares", lang), id: "agree", icon: "station" },
  );
}

/** /s/{provider}/{id}: one air station, titled the way people search ("Anand Vihar AQI
 *  today: 412 Severe"). `fresh` false: the station has not reported within the snapshot's
 *  window, so its last reading is shown as that, greyed, with no number in the title. */
export function renderStationPage(
  s: NormalizedStation,
  nearby: NearStation[],
  fresh: boolean,
  lang: Lang = "en",
  agreement?: StationAgreement | null,
): string {
  const bandWord = t(AQI_BAND_LABEL[s.band] ?? "", lang);
  const live = fresh && s.aqi != null;
  const path = stationPath(s.provider, s.raw_id);
  const canonical = `${SITE}${path}`;
  const provider = providerName(s.provider);
  const where = [s.city, s.state].filter(Boolean).join(", ");
  const tail = `${where ? `${where} · ` : ""}${t("air quality station", lang)} · mugilu`;
  // Every slot a station sentence can have; each sentence takes the ones it names.
  const slots = {
    place: s.name,
    station: s.name,
    city: s.city || s.name,
    aqi: String(s.aqi),
    band: bandWord,
    provider,
    // How the AQI was reached (aqi24.ts); a snapshot from before 4 Dec 2026 is the latest hour.
    basis: t(
      s.aqi_basis !== "24h"
        ? "from the last hour only"
        : s.aqi_partial
          ? "a partial 24-hour average"
          : "a 24-hour average",
      lang,
    ),
  };
  const title = live ? `${t("{place} AQI today: {aqi} {band}", lang, slots)} · ${tail}` : `${s.name} · ${tail}`;
  const desc = live
    ? t("{station} ({city}) AQI {aqi} ({band}), {basis}, measured by {provider}.", lang, slots)
    : `${s.name}${where ? ` (${where})` : ""}: ${t("air quality station", lang)}, ${provider}.`;
  const when = s.ts ? relTime(s.ts) : "n/a";

  // The plate: the AQI on its band's fill; stale, greyed with no level shape.
  const lead = subIndices(s).sort((a, b) => b.si - a.si)[0];
  const aqiText = `${s.aqi ?? "n/a"} AQI · ${bandWord}`;
  const reading =
    s.aqi != null
      ? plate({
          fill: live ? `b-${s.band}` : "nolevel",
          shape: live ? BAND_SHAPE[s.band] : undefined,
          word: `<p class="big"><span class="t-plate">${s.aqi}</span><span class="t-value">AQI · ${esc(bandWord)}</span></p>`,
          say: live
            ? esc(
                [lead && t("Prominent pollutant: {pollutant}", lang, { pollutant: lead.label }), slots.basis]
                  .filter(Boolean)
                  .join(" · "),
              )
            : undefined,
          label: aqiText,
          inline: true,
        })
      : "";
  const head = stack(
    pageHead(s.name, {
      kicker: { icon: "station", text: t("Station", lang) },
      extra: `<p class="t-meta">${esc(where || "India")} · ${esc(provider)}</p>`,
    }) +
      (live
        ? stamp(t("Measured by {provider}.", lang, slots), when, { plain: true })
        : notice(
            "stale",
            // Reported within the window but with no pollutant the AQI uses (some sensors send
            // an empty set), or not reported lately: say which.
            fresh
              ? tHtml(
                  "The last report from this station, {time}, has no pollutant reading that goes into the AQI.",
                  lang,
                  { time: when },
                )
              : tHtml("No recent reading from this station. Last reading: {time}", lang, { time: when }),
            "clock",
          )),
  );
  const full =
    s.lat != null && s.lon != null
      ? linkButton(
          lp(`/c/${s.lat},${s.lon}`, lang),
          `${t("The full sky here: heat, rain, warnings and what to do", lang)} →`,
          true,
        )
      : "";
  const refs = stack(
    `<p class="t-meta">${esc(t("Sources", lang))}: ${esc(provider)} via OAQ, via mugilu.</p>` +
      linkRow([
        [`${path}.json`, t("JSON", lang)],
        [`${path}.md`, t("Markdown", lang)],
      ]) +
      backLink(lp("/", lang), `← ${t("Look up another place", lang)}`),
  );
  // How the sensor compares goes under its pollutants, beside the stations near here, so a long
  // pollutant panel leaves no hole and the comparison reads at half width.
  const left = [live ? pollutantPanel(s, lang) : "", agreementPanel(agreement, lang)].filter(Boolean);
  const body = wrap(
    band(reading ? lane("l57", [head, reading]) : head) +
      band(autoLane([left.length > 1 ? stack(left.join("")) : (left[0] ?? ""), nearbyPanel(nearby, lang)])) +
      // One column: a button beside a block of notes would leave a hole (balance rule).
      band(stack(full + refs)),
  );
  const jsonLd = ld({
    "@context": "https://schema.org",
    "@type": "Place",
    name: `${s.name} air quality station`,
    url: canonical,
    geo: { "@type": "GeoCoordinates", latitude: s.lat, longitude: s.lon },
    address: { "@type": "PostalAddress", addressLocality: s.city || undefined, addressCountry: "IN" },
  });
  // Station pages are thin and Google never crawled them: they stay for people, out of the index.
  // The air hue at the station's band level; calm sky when it has no recent reading.
  return pageShell(title, body, {
    live: true,
    path,
    desc,
    canonical,
    jsonLd,
    ogImage: HOME_OG,
    lang,
    noindex: true,
    tint: readTint({ band: RISK_BANDS[live ? (airLevelOf(s.band) ?? 0) : 0], driver: "Air" }),
  });
}
