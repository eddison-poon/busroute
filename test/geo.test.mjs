import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { nearestStops } from "../js/transit.js";
import {
  HIGH_ACCURACY_OPTIONS,
  LOW_ACCURACY_OPTIONS,
  placeFromFix,
  requestLocationFix,
} from "../js/geo.js";

const JARVIS = { latitude: 43.66179, longitude: -79.37667, accuracy: 40 };

function mockGeo(handler) {
  return {
    getCurrentPosition(success, error, options) {
      handler(success, error, options);
    },
  };
}

test("page load does not request geolocation", () => {
  const source = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const bootStart = source.indexOf("async function boot");
  const bootEnd = source.indexOf("\nboot();");
  assert.ok(bootStart > 0 && bootEnd > bootStart);
  const boot = source.slice(bootStart, bootEnd);
  assert.equal(boot.includes("requestGeo"), false);
  assert.equal(boot.includes("geolocation"), false);
  assert.equal(boot.includes("getCurrentPosition"), false);
  assert.match(source, /\$\("use-location"\)\.addEventListener\(\s*"click"[\s\S]*?requestGeo\(\)/);
});

test("a granted fix at 308 Jarvis becomes the place and nearest stop", () => {
  const calls = [];
  const position = awaitFix(mockGeo((success, _error, options) => {
    calls.push(options);
    success({ coords: JARVIS });
  }));
  return position.then((fix) => {
    assert.equal(calls.length, 1);
    assert.equal(calls[0].enableHighAccuracy, true);
    assert.equal(calls[0].timeout, 12000);
    const place = placeFromFix(fix);
    assert.deepEqual(
      { lat: place.lat, lon: place.lon, source: place.source },
      { lat: 43.66179, lon: -79.37667, source: "geo" },
    );
    const bundle = JSON.parse(fs.readFileSync(new URL("../data/stops.json", import.meta.url), "utf8"));
    const nearest = nearestStops(bundle.stops, place.lat, place.lon, 1);
    assert.match(nearest[0].s.n, /Carlton St at Jarvis St/);
    assert.ok(nearest[0].d < 100);
  });
});

test("high-accuracy timeout retries once with low accuracy", async () => {
  const calls = [];
  const fix = await requestLocationFix(mockGeo((success, error, options) => {
    calls.push({ ...options });
    if (calls.length === 1) error({ code: 3, message: "timeout" });
    else success({ coords: { ...JARVIS, accuracy: 1500 } });
  }));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], HIGH_ACCURACY_OPTIONS);
  assert.deepEqual(calls[1], LOW_ACCURACY_OPTIONS);
  assert.equal(fix.coords.latitude, 43.66179);
  assert.equal(fix.coords.accuracy, 1500);
});

test("position unavailable retries once and then gives up", async () => {
  const calls = [];
  await assert.rejects(
    () => requestLocationFix(mockGeo((_success, error, options) => {
      calls.push(options.enableHighAccuracy);
      error({ code: calls.length === 1 ? 2 : 2, message: "unavailable" });
    })),
    (error) => error.code === 2,
  );
  assert.deepEqual(calls, [true, false]);
});

test("permission denial does not retry", async () => {
  let calls = 0;
  await assert.rejects(
    () => requestLocationFix(mockGeo((_success, error) => {
      calls += 1;
      error({ code: 1, message: "denied" });
    })),
    (error) => error.code === 1,
  );
  assert.equal(calls, 1);
});

function awaitFix(geolocation) {
  return requestLocationFix(geolocation);
}
