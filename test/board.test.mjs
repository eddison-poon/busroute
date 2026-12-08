import assert from "node:assert/strict";
import test from "node:test";
import { clearCache, handleRequest } from "../proxy/board.mjs";
import { parseFeed } from "../proxy/gtfsrt.mjs";

function varint(number) {
  let value = BigInt(number);
  const out = [];
  while (value > 127n) {
    out.push(Number((value & 127n) | 128n));
    value >>= 7n;
  }
  out.push(Number(value));
  return Buffer.from(out);
}

function key(field, wire) {
  return varint((BigInt(field) << 3n) | BigInt(wire));
}

function bytesField(field, data) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
  return Buffer.concat([key(field, 2), varint(payload.length), payload]);
}

function varField(field, number) {
  return Buffer.concat([key(field, 0), varint(number)]);
}

function strField(field, value) {
  return bytesField(field, Buffer.from(value));
}

function translation(value) {
  return bytesField(1, strField(1, value));
}

function sampleFeeds() {
  const now = Math.floor(Date.now() / 1000);
  const header = bytesField(1, Buffer.concat([strField(1, "2.0"), varField(3, now)]));
  const descriptor = Buffer.concat([
    strField(1, "555"),
    varField(4, 0),
    strField(5, "501"),
  ]);
  const keep = Buffer.concat([
    varField(1, 2),
    bytesField(2, varField(2, now + 180)),
    strField(4, "1019"),
    varField(5, 0),
  ]);
  const skipped = Buffer.concat([
    varField(1, 3),
    bytesField(2, varField(2, now + 240)),
    strField(4, "1019"),
    varField(5, 1),
  ]);
  const trip = bytesField(3, Buffer.concat([bytesField(1, descriptor), bytesField(2, keep), bytesField(2, skipped)]));
  const entity = bytesField(2, Buffer.concat([strField(1, "1"), trip]));
  const trips = Buffer.concat([header, entity]);

  const alertBody = Buffer.concat([
    bytesField(5, Buffer.concat([strField(2, "501"), strField(5, "1019")])),
    varField(7, 4),
    bytesField(10, translation("501 Queen is on detour")),
    bytesField(11, translation("Via Richmond Street.")),
    bytesField(8, translation("https://www.ttc.ca/service-alerts")),
  ]);
  const pop = Buffer.concat([
    bytesField(5, strField(2, "501")),
    varField(7, 8),
    bytesField(10, translation("Have proof of payment ready for inspection")),
  ]);
  const alerts = Buffer.concat([
    header,
    bytesField(2, Buffer.concat([strField(1, "a"), bytesField(5, alertBody)])),
    bytesField(2, Buffer.concat([strField(1, "b"), bytesField(5, pop)])),
  ]);
  return { trips, alerts, now };
}

test("decoder reads a trip update and an alert", () => {
  const { trips, alerts } = sampleFeeds();
  const parsed = parseFeed(trips);
  assert.equal(parsed.trips.length, 1);
  assert.equal(parsed.trips[0].routeId, "501");
  assert.equal(parsed.trips[0].stops.length, 2);
  assert.equal(parsed.trips[0].stops[0].stopId, "1019");
  assert.equal(parsed.trips[0].stops[1].relationship, 1);
  const alertFeed = parseFeed(alerts);
  assert.equal(alertFeed.alerts[0].header, "501 Queen is on detour");
  assert.equal(alertFeed.alerts[0].effect, 4);
  assert.deepEqual(alertFeed.alerts[0].routes, ["501"]);
});

test("board endpoint filters stops and adds CORS", async () => {
  clearCache();
  const { trips, alerts } = sampleFeeds();
  const fetchImpl = async (url) => {
    const body = String(url).includes("/alerts") ? alerts : trips;
    return new Response(body, { status: 200 });
  };
  const response = await handleRequest(new Request("https://proxy.test/v1/board?stops=1019,999"), {
    fetchImpl,
  });
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.arrivals["1019"].length, 1);
  assert.equal(body.arrivals["1019"][0].route, "501");
  assert.equal(body.arrivals["1019"][0].trip, "555");
  assert.deepEqual(body.arrivals["999"], []);
  assert.equal(body.alerts.length, 1);
  assert.equal(body.alerts[0].effect, "Detour");
  assert.match(body.alerts[0].url, /^https:\/\/www\.ttc\.ca/);
});

test("board rejects a missing stop list", async () => {
  const response = await handleRequest(new Request("https://proxy.test/v1/board"));
  assert.equal(response.status, 400);
});
