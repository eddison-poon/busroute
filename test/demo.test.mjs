import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { DEMO, demoCopy } from "../js/demo.js";
import { nearestStops } from "../js/transit.js";

const app = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const readme = fs.readFileSync(new URL("../README.md", import.meta.url), "utf8");
const build = fs.readFileSync(new URL("../scripts/build_data.py", import.meta.url), "utf8");

test("the default place is 308 Jarvis Street", () => {
  assert.deepEqual(DEMO, {
    lat: 43.66179,
    lon: -79.37667,
    source: "demo",
    label: "308 Jarvis Street",
  });
  const bundle = JSON.parse(fs.readFileSync(new URL("../data/stops.json", import.meta.url), "utf8"));
  const nearest = nearestStops(bundle.stops, DEMO.lat, DEMO.lon, 1);
  assert.match(nearest[0].s.n, /Carlton St at Jarvis St/);
  assert.ok(nearest[0].d < 100, `nearest stop was ${nearest[0].d} m`);

  assert.match(app, /import \{ DEMO, demoCopy \} from "\.\/demo\.js"/);
  assert.match(app, /place:\s*\{\s*\.\.\.DEMO\s*\}/);
  assert.match(app, /L\.marker\(\[DEMO\.lat, DEMO\.lon\]/);
  assert.match(app, /state\.map\.setView\(\[DEMO\.lat, DEMO\.lon\]/);
  assert.match(app, /return demoCopy\(state\.geo\)/);
  assert.match(app, /place\.source === "demo"[\s\S]*?DEMO\.label/);
  assert.match(app, /\$\("use-demo"\)\.textContent = DEMO\.label/);
  assert.match(app, /setPlace\(\{\s*\.\.\.DEMO\s*\}\)/);
  assert.match(html, /id="use-demo"[^>]*>308 Jarvis Street</);
  assert.match(readme, /308 Jarvis Street/);
  assert.match(build, /43\.66179,\s*-79\.37667/);
  assert.match(build, /308 Jarvis Street/);

  for (const source of [app, html, readme, build]) {
    assert.equal(source.includes("Queen & Yonge"), false);
    assert.equal(source.includes("Downtown demo"), false);
  }

  assert.equal(
    demoCopy("idle"),
    "Showing the 308 Jarvis Street demo so you can look around without being in Toronto.",
  );
  assert.equal(
    demoCopy("requesting"),
    "Showing the 308 Jarvis Street demo while your browser asks for location.",
  );
  assert.match(demoCopy("denied"), /308 Jarvis Street/);
  assert.match(demoCopy("timeout"), /308 Jarvis Street/);
  assert.match(demoCopy("unavailable"), /308 Jarvis Street/);
  assert.equal(demoCopy("denied").includes("Queen & Yonge"), false);
  assert.equal(demoCopy("idle").includes("Downtown demo"), false);
});
