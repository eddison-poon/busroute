import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { DEMO } from "../js/demo.js";
import { TripIndex, activeServiceIds, modeForRoute, nearestStops, nextDepartures } from "../js/transit.js";

const bundle = JSON.parse(fs.readFileSync(new URL("../data/stops.json", import.meta.url), "utf8"));
const tripBuffer = fs.readFileSync(new URL("../data/trips.bin", import.meta.url));

test("published schedule covers the current board and the demo pin", () => {
  assert.equal(bundle.attribution, "Contains information licensed under the Open Government Licence - Toronto");
  assert.ok(bundle.start <= "20261208");
  assert.ok(bundle.end >= "20261208");
  const tuesday = activeServiceIds(bundle, { year: 2026, month: 12, day: 8 });
  const saturday = activeServiceIds(bundle, { year: 2026, month: 12, day: 12 });
  const sunday = activeServiceIds(bundle, { year: 2026, month: 12, day: 13 });
  assert.ok(tuesday.includes("3"));
  assert.ok(saturday.includes("2"));
  assert.ok(sunday.includes("1"));
  const subwayServices = (bundle.services || []).filter((service) => String(service.id).startsWith("s"));
  assert.ok(subwayServices.length >= 1);
  assert.ok(tuesday.some((id) => String(id).startsWith("s")));

  const near = nearestStops(bundle.stops, DEMO.lat, DEMO.lon, 8);
  assert.ok(near[0].d < 80, `nearest stop was ${near[0].d} m`);
  const now = Date.parse("2026-12-08T20:00:00Z");
  let arrivals = 0;
  let towards = false;
  for (const { s } of near) {
    for (const route of s.r) {
      const head = bundle.heads[route[2]] || "";
      if (/towards/i.test(head)) towards = true;
    }
    const cell = JSON.parse(fs.readFileSync(new URL(`../data/cells/${s.g}.json`, import.meta.url), "utf8"));
    for (const row of cell[s.i] || []) {
      arrivals += nextDepartures(row[3], bundle, now, 3).length;
    }
  }
  assert.ok(towards);
  assert.ok(arrivals >= 3, `expected afternoon arrivals, saw ${arrivals}`);

  const subwayStops = bundle.stops.filter((stop) =>
    stop.r.some((route) => modeForRoute(route[0], bundle.routes[route[0]]) === "subway"),
  );
  assert.ok(subwayStops.length > 40, `subway stops ${subwayStops.length}`);
  const nearestSubway = nearestStops(subwayStops, DEMO.lat, DEMO.lon, 1);
  assert.ok(nearestSubway[0].d < 600, `nearest subway was ${nearestSubway[0].d} m`);
  const subwayStop = nearestSubway[0].s;
  const subwayCell = JSON.parse(fs.readFileSync(new URL(`../data/cells/${subwayStop.g}.json`, import.meta.url), "utf8"));
  const subwayArrivals = (subwayCell[subwayStop.i] || []).reduce(
    (count, row) => count + nextDepartures(row[3], bundle, now, 3).length,
    0,
  );
  assert.ok(subwayArrivals >= 1, "expected a scheduled subway arrival near 308 Jarvis Street");

  const index = TripIndex(tripBuffer.buffer.slice(tripBuffer.byteOffset, tripBuffer.byteOffset + tripBuffer.byteLength));
  assert.ok(index.count > 1000);
  const view = new DataView(tripBuffer.buffer, tripBuffer.byteOffset, tripBuffer.byteLength);
  const firstTrip = view.getUint32(8, true);
  const firstHead = view.getUint16(12, true);
  assert.equal(index.head(firstTrip), firstHead);
  assert.ok(firstHead < bundle.heads.length);
});
