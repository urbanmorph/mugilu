import { test } from "node:test";
import assert from "node:assert/strict";
import { THRESHOLD_ROWS } from "../src/score";
import { t } from "../src/i18n";
import { testWorker } from "./helpers/worker";

// W23 (4 Dec 2026): the methodology said every band "comes from CPCB, IMD, WHO and the Australian
// BoM". Only some do: air (CPCB), fog and wind (IMD), UV (WHO). Feels-like heat, wet-bulb, WBGT,
// cold and dust are mugilu's own edges. Each row now says where its edges come from.

const basis = (prefix: string) => THRESHOLD_ROWS.find((r) => r.hazard.startsWith(prefix))!.basis;

test("each threshold row says where its edges come from, truly", () => {
  for (const r of THRESHOLD_ROWS) assert.ok(r.basis.length > 3, r.hazard);
  assert.match(basis("Air"), /CPCB/);
  assert.match(basis("Fog"), /IMD/);
  assert.match(basis("Wind"), /IMD/);
  assert.match(basis("UV"), /WHO/);
  for (const own of ["Heat (feels-like)", "Heat (wet-bulb)", "Heat (WBGT)", "Cold", "Dust"])
    assert.match(basis(own), /^mugilu's own/, own);
});

test("each basis is in Hindi and Kannada", () => {
  for (const r of THRESHOLD_ROWS)
    for (const lang of ["hi", "kn"] as const) assert.notEqual(t(r.basis, lang), r.basis, `${r.hazard} ${lang}`);
});

test("/methodology: a source column, and no blanket claim, in every language", async () => {
  const w = testWorker();
  for (const [path, head] of [
    ["/methodology", "Where it comes from"],
    ["/hi/methodology", t("Where it comes from", "hi")],
    ["/kn/methodology", t("Where it comes from", "kn")],
  ]) {
    const html = await (await w.get(path)).text();
    assert.ok(html.includes(head), `${path}: column`);
    assert.doesNotMatch(html, /Australian BoM \(heat|come from CPCB, IMD, WHO/, path);
  }
  const en = await (await w.get("/methodology")).text();
  assert.ok(en.includes("IMD&#39;s fog categories") || en.includes("IMD's fog categories"));
});

test("the MCP methodology lists each row's basis", async () => {
  const { readResource } = await import("../src/mcpcontent");
  const md = readResource("mugilu://methodology")!.contents[0].text;
  assert.match(md, /Air \(AQI\): 101–200 \/ 201–300 \/ 301\+ \(CPCB's AQI bands\)/);
  assert.match(md, /Dust \(µg\/m³\): .*\(mugilu's own\)/);
});
