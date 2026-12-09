import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  FILTER_POOL,
  buildRouteEnds,
  directionOrigin,
  filterNearby,
  includesQuery,
  modeForRoute,
  nearestStops,
  sameTerminus,
  signedDestination,
} from "../js/transit.js";

const bundle = JSON.parse(fs.readFileSync(new URL("../data/stops.json", import.meta.url), "utf8"));
const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const appSource = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
const ends = buildRouteEnds(bundle.stops, bundle.heads);

const QUEEN = { lat: 43.6525, lon: -79.3791 };
const JARVIS = { lat: 43.66179, lon: -79.37667 };

const routes = {
  501: { n: "501", l: "Queen", k: "streetcar", t: 0 },
  504: { n: "504", l: "King", k: "streetcar", t: 0 },
  506: { n: "506", l: "Carlton", k: "streetcar", t: 0 },
  75: { n: "75", l: "Sherbourne", k: "bus", t: 3 },
  16: { n: "16", l: "McCowan", k: "bus", t: 3 },
  161: { n: "161", l: "Rogers Rd", k: "bus", t: 3 },
  116: { n: "116", l: "Morningside", k: "bus", t: 3 },
  316: { n: "316", l: "Kingston Rd-McCowan", k: "night", t: 3 },
  6: { n: "6", l: "Bay", k: "bus", t: 3 },
  61: { n: "61", l: "Avenue Rd", k: "bus", t: 3 },
  10: { n: "10", l: "Van Horne", k: "bus", t: 3 },
};

const heads = [
  "East - 501 Queen towards Neville Park",
  "West - 501 Queen towards Long Branch",
  "West - 501 Queen towards Humber",
  "West - 501 Queen Short Turn towards Roncesvalles",
  "West - 504 King towards Dundas West Station",
  "North - 16 McCowan towards Scarborough Centre Stn",
  "East - 161 Rogers Rd towards Ossington Station",
  "East - 116 Morningside towards Finch and Morningside",
  "North - 316 Kingston Rd-McCowan towards Steeles",
  "South - 6 Bay towards Queens Quay",
  "North - 61 Avenue Rd towards Eglinton Station",
  "East - 10 Van Horne towards Victoria Park",
  "West - 506 Carlton towards High Park",
  "South - 75 Sherbourne towards Queens Quay",
];

const fixtureEnds = new Map([
  ["501", new Map([[0, "Long Branch"], [1, "Neville Park"]])],
  ["504", new Map([[0, "Dundas West Station"], [1, "Broadview Station"]])],
  ["16", new Map([[0, "Warden Station"], [1, "Scarborough Centre Stn"]])],
]);

function ranked(stop, distance = 100) {
  return { s: stop, d: distance };
}

function numbers(item) {
  return item.s.r.map((pattern) => routes[pattern[0]]?.n || bundle.routes[pattern[0]]?.n);
}

const routeBoard = {
  i: "mccowan",
  n: "Warden Ave at Cataraqui Cres",
  c: "9000",
  r: [
    ["16", 1, 5],
    ["161", 0, 6],
    ["116", 0, 7],
    ["316", 1, 8],
    ["6", 0, 9],
    ["61", 0, 10],
    ["10", 0, 11],
  ],
};

test("an empty quick filter shows every nearby stop and route", () => {
  const board = [
    ranked(routeBoard),
    ranked({ i: "jarvis", n: "Carlton St at Jarvis St", c: "753", r: [["506", 0, 12], ["75", 0, 13]] }, 40),
  ];
  assert.equal(filterNearby(board, "", routes, heads, fixtureEnds), board);
  assert.equal(filterNearby(board, "   ", routes, heads, fixtureEnds), board);
  const again = filterNearby(board, "", routes, heads, fixtureEnds);
  assert.deepEqual(again.map((item) => item.s.r.length), [7, 2]);
  assert.equal(routeBoard.r.length, 7);

  const nearest = nearestStops(bundle.stops, QUEEN.lat, QUEEN.lon, 16);
  assert.equal(filterNearby(nearest, "", bundle.routes, bundle.heads, ends), nearest);
  assert.equal(filterNearby(nearest, "  ", bundle.routes, bundle.heads, ends), nearest);
  assert.deepEqual(
    nearest.map((item) => item.s.r.length),
    nearestStops(bundle.stops, QUEEN.lat, QUEEN.lon, 16).map((item) => item.s.r.length),
  );
});

test("a place name matches a stop, a signed destination, and an origin", () => {
  const jarvis = {
    i: "8334",
    c: "753",
    n: "Carlton St at Jarvis St",
    r: [
      ["506", 0, 12],
      ["75", 0, 13],
    ],
  };
  const richmond = {
    i: "richmond",
    c: "10892",
    n: "Richmond St West At Yonge St",
    r: [
      ["501", 1, 0],
      ["501", 0, 1],
      ["501", 0, 2],
      ["501", 0, 3],
      ["504", 0, 4],
    ],
  };
  const unrelated = {
    i: "other",
    n: "Bay St at King St",
    c: "1000",
    r: [["504", 0, 4]],
  };
  const board = [jarvis, richmond, unrelated].map((stop, index) => ranked(stop, index * 30));
  const byJarvis = filterNearby(board, "jarvis", routes, heads, fixtureEnds);
  assert.deepEqual(byJarvis.map((item) => item.s.i), ["8334"]);
  assert.deepEqual(byJarvis[0].s.r.map((pattern) => pattern[0]), ["506", "75"]);
  assert.equal(jarvis.r.length, 2);
  assert.equal(filterNearby(board, "JARVIS", routes, heads, fixtureEnds).length, 1);

  const byBranch = filterNearby(board, "long branch", routes, heads, fixtureEnds);
  assert.deepEqual(byBranch.map((item) => item.s.i), ["richmond"]);
  const kept = byBranch[0].s.r.map((pattern) => heads[pattern[2]]);
  assert.deepEqual(kept, [
    "East - 501 Queen towards Neville Park",
    "West - 501 Queen towards Long Branch",
  ]);
  assert.equal(directionOrigin(fixtureEnds, "501", signedDestination(heads[0])), "Long Branch");
  assert.equal(signedDestination(heads[0]).toLowerCase().includes("long branch"), false);
  assert.equal(directionOrigin(fixtureEnds, "501", "Humber"), "");
  assert.equal(directionOrigin(fixtureEnds, "501", "Roncesvalles"), "");

  const byNeville = filterNearby(board, "neville", routes, heads, fixtureEnds);
  assert.deepEqual(
    byNeville[0].s.r.map((pattern) => heads[pattern[2]]),
    [
      "East - 501 Queen towards Neville Park",
      "West - 501 Queen towards Long Branch",
    ],
  );
  assert.equal(filterNearby(board, "HUMBER", routes, heads, fixtureEnds)[0].s.r.length, 1);
  assert.match(heads[filterNearby(board, "humber", routes, heads, fixtureEnds)[0].s.r[0][2]], /Humber/);
  assert.equal(richmond.r.length, 5);
});

test("16 matches route numbers that contain 16, including a longer number", () => {
  const board = [ranked(routeBoard)];
  const filtered = filterNearby(board, "16", routes, heads, fixtureEnds);
  assert.equal(filtered.length, 1);
  assert.deepEqual(numbers(filtered[0]), ["16", "161", "116", "316"]);
  assert.equal(numbers(filtered[0]).includes("6"), false);
  assert.equal(numbers(filtered[0]).includes("61"), false);
  assert.equal(numbers(filtered[0]).includes("10"), false);
  assert.deepEqual(numbers(filterNearby(board, "mccowan", routes, heads, fixtureEnds)[0]), ["16", "316"]);
  assert.deepEqual(numbers(filterNearby(board, "Rogers", routes, heads, fixtureEnds)[0]), ["161"]);
  assert.equal(routeBoard.r.length, 7);

  const trap = ranked({
    i: "3B487B85E3F07416",
    n: "The Landmark",
    c: "16016",
    r: [["6", 0, 9]],
  });
  assert.equal(filterNearby([trap], "16", routes, heads, fixtureEnds).length, 0);
});

test("same terminus allows Stn, and King is not Kingston", () => {
  assert.equal(sameTerminus("Scarborough Centre Stn", "Scarborough Centre Station"), true);
  assert.equal(sameTerminus("Kingston Rd via Leslie & Eastern", "Kingston Rd"), true);
  assert.equal(sameTerminus("King", "Kingston Rd"), false);
  assert.equal(sameTerminus("Neville Park", "Long Branch"), false);
});

test("Queen termini ignore short-turns, and the downtown board follows them", () => {
  assert.deepEqual([...ends.get("501").values()].sort(), ["Long Branch", "Neville Park"]);
  assert.equal(directionOrigin(ends, "501", "Humber"), "");
  assert.equal(directionOrigin(ends, "501", "Roncesvalles"), "");
  assert.equal(directionOrigin(ends, "501", "Neville Park"), "Long Branch");
  assert.equal(directionOrigin(ends, "501", "Long Branch"), "Neville Park");

  const nearest = nearestStops(bundle.stops, QUEEN.lat, QUEEN.lon, FILTER_POOL);
  const byQueen = filterNearby(nearest, "QuEeN", bundle.routes, bundle.heads, ends);
  const named = byQueen.find((item) => item.s.n === "Yonge St at Queen St East - Queen Station");
  assert.ok(named);
  const original = bundle.stops.find((stop) => stop.i === named.s.i);
  assert.equal(named.s.r.length, original.r.length);
  assert.equal(named.s.r.some((pattern) => bundle.routes[pattern[0]].n === "97"), true);
  assert.equal(
    named.s.r.every((pattern) => {
      const route = bundle.routes[pattern[0]];
      const dest = signedDestination(bundle.heads[pattern[2]]);
      return includesQuery("queen", route.n, route.l, dest);
    }),
    false,
  );

  const jarvisNear = nearestStops(bundle.stops, JARVIS.lat, JARVIS.lon, FILTER_POOL);
  const byJarvis = filterNearby(jarvisNear, "jarvis", bundle.routes, bundle.heads, ends);
  const carlton = byJarvis.find((item) => item.s.n === "Carlton St at Jarvis St");
  assert.ok(carlton);
  const carltonOriginal = bundle.stops.find((stop) => stop.i === carlton.s.i);
  assert.equal(carlton.s.r.length, carltonOriginal.r.length);
  assert.ok(carlton.s.r.length >= 1);
  assert.equal(jarvisNear[0].s.r.length, bundle.stops.find((stop) => stop.i === jarvisNear[0].s.i).r.length);

  const byBranch = filterNearby(nearest, "long branch", bundle.routes, bundle.heads, ends);
  assert.ok(byBranch.length > 0);
  assert.ok(byBranch.length < nearest.length);
  let sawOrigin = false;
  let sawDestination = false;
  for (const item of byBranch) {
    const nameHit = includesQuery("long branch", item.s.n);
    for (const pattern of item.s.r) {
      const route = bundle.routes[pattern[0]];
      const dest = signedDestination(bundle.heads[pattern[2]] || "");
      const origin = directionOrigin(ends, pattern[0], dest);
      if (nameHit) continue;
      assert.equal(includesQuery("long branch", route.n, route.l, dest, origin), true);
      assert.equal(/roncesvalles/i.test(dest), false);
      assert.equal(/humber/i.test(dest), false);
      if (/neville/i.test(dest) && /long branch/i.test(origin)) sawOrigin = true;
      if (/long branch/i.test(dest)) sawDestination = true;
    }
  }
  assert.equal(sawOrigin, true);
  assert.equal(sawDestination, true);
  assert.equal(nearest[0].s.r.length, bundle.stops.find((stop) => stop.i === nearest[0].s.i).r.length);
});

test("16 shortlists nearby routes whose numbers contain 16", () => {
  const anchor = bundle.stops.find((stop) => stop.n === "Danforth Rd at Carslake Cres South");
  assert.ok(anchor);
  const nearest = nearestStops(bundle.stops, anchor.a, anchor.o, FILTER_POOL);
  const filtered = filterNearby(nearest, "16", bundle.routes, bundle.heads, ends);
  const found = new Set();
  for (const item of filtered) {
    if (includesQuery("16", item.s.n)) continue;
    for (const pattern of item.s.r) {
      const number = bundle.routes[pattern[0]].n;
      assert.match(String(number).toLowerCase(), /16/);
      found.add(String(number));
    }
  }
  assert.equal(found.has("16"), true);
  assert.equal([...found].some((number) => number !== "16" && number.includes("16")), true);
  assert.equal(found.has("17"), false);
  assert.equal(found.has("6"), false);
  assert.equal(found.has("69"), false);
});

test("a mode that is already off stays hidden", () => {
  const board = [
    ranked({
      i: "queen-bay",
      n: "Bay St at Queen St West",
      r: [
        ["501", 1, 0],
        ["16", 1, 5],
      ],
    }),
    ranked({ i: "bus-only", n: "Warden Ave at McCowan", r: [["16", 1, 5]] }),
  ];
  const streetcarOnly = { subway: false, streetcar: true, bus: false };
  const filtered = filterNearby(board, "16", routes, heads, fixtureEnds, streetcarOnly);
  assert.equal(filtered.length, 0);
  const queen = filterNearby(board, "queen", routes, heads, fixtureEnds, streetcarOnly);
  assert.deepEqual(queen.map((item) => item.s.i), ["queen-bay"]);
  assert.deepEqual(queen[0].s.r.map((pattern) => pattern[0]), ["501"]);
  assert.equal(modeForRoute("16", routes["16"]), "bus");
  assert.equal(modeForRoute("501", routes["501"]), "streetcar");
});

test("the text filter runs after the mode bubbles", () => {
  const start = appSource.indexOf("function rankedStops");
  const end = appSource.indexOf("function visibleStops");
  const body = appSource.slice(start, end);
  assert.match(body, /stopsForModes\(\)/);
  assert.match(body, /filterNearby\(/);
  assert.ok(body.indexOf("stopsForModes") < body.indexOf("filterNearby"));
  assert.match(body, /FILTER_POOL/);
  assert.match(body, /query \? Math\.max\(limit, FILTER_POOL\) : limit/);

  const rowsStart = appSource.indexOf("function rowsFor");
  const rowsEnd = appSource.indexOf("function rowVisible");
  const rows = appSource.slice(rowsStart, rowsEnd);
  const filterAt = rows.indexOf("rowVisible");
  const focusAt = rows.indexOf("focusArrivals");
  assert.ok(filterAt !== -1 && focusAt !== -1 && filterAt < focusAt);

  const nearest = nearestStops(bundle.stops, QUEEN.lat, QUEEN.lon, FILTER_POOL);
  const streetcarOnly = { subway: false, streetcar: true, bus: false };
  const filtered = filterNearby(nearest, "501", bundle.routes, bundle.heads, ends, streetcarOnly);
  assert.ok(filtered.length > 0);
  for (const item of filtered) {
    assert.ok(item.s.r.every((pattern) => modeForRoute(pattern[0], bundle.routes[pattern[0]]) === "streetcar"));
  }
  assert.equal(filtered.some((item) => item.s.r.some((pattern) => pattern[0] === "97")), false);
});

test("the quick filter sits directly under the mode bubbles", () => {
  const modes = html.indexOf('class="modes"');
  const filter = html.indexOf('id="quick-filter"');
  const alerts = html.indexOf('id="alerts"');
  assert.ok(modes !== -1 && filter > modes && alerts > filter);
  assert.match(html, /data-mode="subway"/);
  assert.match(html, /data-mode="streetcar"/);
  assert.match(html, /data-mode="bus"/);
  assert.ok(html.indexOf('data-mode="subway"') < filter);
  assert.match(html, /Quick filter/);
  const block = html.slice(html.indexOf('class="quick-filter"'), alerts);
  assert.match(block, /Route, stop, origin, or destination/);
  assert.equal(block.includes("<button"), false);
  assert.equal(block.includes('type="submit"'), false);
  assert.match(appSource, /\$\("quick-filter"\)\.addEventListener\(\s*"input"/);
  assert.match(appSource, /\$\("quick-filter"\)\.addEventListener\(\s*"search"/);
});

test("page load does not request geolocation", () => {
  const bootStart = appSource.indexOf("async function boot");
  const bootEnd = appSource.indexOf("\nboot();");
  assert.ok(bootStart > 0 && bootEnd > bootStart);
  const boot = appSource.slice(bootStart, bootEnd);
  assert.equal(boot.includes("requestGeo"), false);
  assert.equal(boot.includes("geolocation"), false);
  assert.equal(boot.includes("getCurrentPosition"), false);
  assert.match(appSource, /\$\("use-location"\)\.addEventListener\(\s*"click"[\s\S]*?requestGeo\(\)/);
});
