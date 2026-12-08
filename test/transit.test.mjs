import assert from "node:assert/strict";
import test from "node:test";
import {
  TripIndex,
  activeServiceIds,
  alertCopy,
  decodeDeltas,
  describeHeadsign,
  focusArrivals,
  formatRelative,
  haversine,
  kindFromRoute,
  mergeArrivals,
  modeForRoute,
  nextDepartures,
  torontoLocalToUtc,
  torontoParts,
} from "../js/transit.js";

const bundle = {
  services: [
    { id: "1", days: [0, 0, 0, 0, 0, 0, 1], start: "20260101", end: "20261231" },
    { id: "2", days: [0, 0, 0, 0, 0, 1, 0], start: "20260101", end: "20261231" },
    { id: "3", days: [1, 1, 1, 1, 1, 0, 0], start: "20260101", end: "20261231" },
  ],
  exceptions: {
    "20261225": { add: ["1"], remove: ["3"] },
  },
};

test("Toronto offsets follow daylight time", () => {
  assert.equal(torontoLocalToUtc(2026, 12, 8, 15, 0), Date.parse("2026-12-08T20:00:00Z"));
  assert.equal(torontoLocalToUtc(2026, 7, 8, 12, 0), Date.parse("2026-07-08T16:00:00Z"));
  const midnight = torontoParts(Date.parse("2026-12-08T05:00:00Z"));
  assert.equal(midnight.hour, 0);
  assert.equal(midnight.day, 8);
});

test("weekday, weekend, and holiday services", () => {
  assert.deepEqual(activeServiceIds(bundle, { year: 2026, month: 12, day: 8 }), ["3"]);
  assert.deepEqual(activeServiceIds(bundle, { year: 2026, month: 12, day: 12 }), ["2"]);
  assert.deepEqual(activeServiceIds(bundle, { year: 2026, month: 12, day: 13 }), ["1"]);
  assert.deepEqual(activeServiceIds(bundle, { year: 2026, month: 12, day: 25 }), ["1"]);
});

test("delta times and the next departures", () => {
  assert.deepEqual(decodeDeltas("463,12,15"), [463, 475, 490]);
  const now = Date.parse("2026-12-08T20:00:00Z");
  const times = nextDepartures([["3", "880,30,15"]], bundle, now, 3);
  assert.equal(times.length, 3);
  assert.equal(times[0], torontoLocalToUtc(2026, 12, 8, 15, 10));
  assert.equal(times[1], torontoLocalToUtc(2026, 12, 8, 15, 25));
  assert.equal(times[2], torontoLocalToUtc(2026, 12, 9, 14, 40));
});

test("overnight trips stay on the service day that owns them", () => {
  const now = torontoLocalToUtc(2026, 12, 8, 0, 50);
  const times = nextDepartures([["3", "1510,60"]], bundle, now, 3);
  assert.equal(times[0], torontoLocalToUtc(2026, 12, 8, 1, 10));
});

test("soon trips hide the same route's much later branches", () => {
  const now = 0;
  const hour = 60 * 60 * 1000;
  const rows = focusArrivals(
    [
      { route: "501", merged: [{ when: 2 * 60000 }, { when: 20 * hour }] },
      { route: "501", merged: [{ when: 15 * hour }] },
      { route: "320", merged: [{ when: 20 * hour }] },
    ],
    now,
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].route, "501");
  assert.equal(rows[0].merged.length, 1);
  assert.equal(rows[1].route, "320");
});

test("live predictions replace the timetable and can be filled out", () => {
  const now = 1_000_000;
  const merged = mergeArrivals(
    [now + 8 * 60000, now + 20 * 60000, now + 40 * 60000],
    [now + 3 * 60000],
    now,
    3,
  );
  assert.equal(merged[0].live, true);
  assert.equal(merged.length, 3);
  assert.ok(merged.slice(1).every((item) => item.live === false));
});

test("alert text does not repeat a shared opening", () => {
  assert.equal(
    alertCopy(
      "Castle Frank: Elevator 5D1L out.",
      "Castle Frank: Elevator out of service between Castle Frank Rd entrance and Line 2.",
    ),
    "Castle Frank: Elevator out of service between Castle Frank Rd entrance and Line 2.",
  );
  assert.equal(
    alertCopy("501 Queen: Detour eastbound via", "501 Queen: Detour eastbound via King St E."),
    "501 Queen: Detour eastbound via King St E.",
  );
});

test("subway, streetcar, and bus modes", () => {
  assert.equal(kindFromRoute("s2"), "subway");
  assert.equal(kindFromRoute("501"), "streetcar");
  assert.equal(modeForRoute("s1", { k: "subway", t: 1 }), "subway");
  assert.equal(modeForRoute("301", { k: "night", t: 0 }), "streetcar");
  assert.equal(modeForRoute("320", { k: "night", t: 3 }), "bus");
  assert.equal(modeForRoute("501", { k: "streetcar", t: 0 }), "streetcar");
});

test("headsign, distance, and relative labels", () => {
  assert.deepEqual(describeHeadsign("East - 501 Queen towards Neville Park"), {
    dest: "Neville Park",
    bound: "Eastbound",
  });
  const metres = haversine(43.6525, -79.3791, 43.6525, -79.3791);
  assert.ok(metres < 1);
  assert.equal(formatRelative(120_000, 0), "2 min");
  assert.equal(formatRelative(30_000, 0), "1 min");
  assert.equal(formatRelative(0, 30_000), "Due");
});

test("trip index binary search", () => {
  const body = Buffer.alloc(8 + 6 * 3);
  body.write("TRP1", 0, "ascii");
  body.writeUInt32LE(3, 4);
  const rows = [
    [10, 1],
    [20, 4],
    [30, 9],
  ];
  rows.forEach(([trip, head], index) => {
    const offset = 8 + index * 6;
    body.writeUInt32LE(trip, offset);
    body.writeUInt16LE(head, offset + 4);
  });
  const index = TripIndex(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
  assert.equal(index.head(20), 4);
  assert.equal(index.head(15), null);
  assert.equal(index.count, 3);
});
