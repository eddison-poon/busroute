/**
 * CORS proxy for the official TTC surface GTFS-Realtime feeds.
 * bustime.ttc.ca does not send Access-Control-Allow-Origin, so a page on
 * GitHub Pages cannot read it. This worker fetches the protobuf, keeps the
 * next few hours of arrivals for the stops the page asked about, and returns
 * JSON. It is not an open proxy: the upstream URLs are fixed.
 */

import { parseFeed } from "./gtfsrt.mjs";

const TRIPS_URL = "https://bustime.ttc.ca/gtfsrt/trips";
const ALERTS_URL = "https://bustime.ttc.ca/gtfsrt/alerts";
const UA = "busroute-toronto/1.0 (+https://github.com/eddison-poon/busroute)";
const CACHE_MS = 15000;

const EFFECTS = {
  1: "No service",
  2: "Reduced service",
  3: "Delays",
  4: "Detour",
  5: "Extra service",
  6: "Modified service",
  7: "Alert",
  8: "Alert",
  9: "Stop moved",
  11: "Accessibility",
};

let memo = null;
let pending = null;

export function clearCache() {
  memo = null;
  pending = null;
}

async function loadFresh(fetchImpl) {
  const headers = { "User-Agent": UA, Accept: "application/x-protobuf" };
  const timeout = () => AbortSignal.timeout(12000);
  const [tripsRes, alertsRes] = await Promise.all([
    fetchImpl(TRIPS_URL, { headers, signal: timeout() }),
    fetchImpl(ALERTS_URL, { headers, signal: timeout() }).catch(() => null),
  ]);
  if (!tripsRes?.ok) {
    throw new Error(`trip updates HTTP ${tripsRes ? tripsRes.status : "failed"}`);
  }
  const tripsBuf = new Uint8Array(await tripsRes.arrayBuffer());
  const parsedTrips = parseFeed(tripsBuf);
  let alerts = [];
  if (alertsRes?.ok) {
    const alertsBuf = new Uint8Array(await alertsRes.arrayBuffer());
    alerts = parseFeed(alertsBuf).alerts;
  }
  memo = {
    at: Date.now(),
    feedTimestamp: parsedTrips.timestamp,
    trips: parsedTrips.trips,
    alerts,
  };
  return memo;
}

function load(fetchImpl) {
  if (memo && Date.now() - memo.at < CACHE_MS) return Promise.resolve(memo);
  if (!pending) {
    pending = loadFresh(fetchImpl).finally(() => {
      pending = null;
    });
  }
  return pending;
}

function corsHeaders() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, OPTIONS",
    "access-control-max-age": "86400",
    "cache-control": "public, max-age=15",
  };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(),
      "content-type": "application/json; charset=utf-8",
    },
  });
}

function alertIsCurrent(alert, nowSec) {
  const header = (alert.header || "").trim();
  if (!header) return false;
  if (/proof of payment/i.test(header)) return false;
  if (alert.effect === 10) return false;
  if (!alert.periods.length) return true;
  return alert.periods.some((period) => {
    if (period.start != null && nowSec < period.start) return false;
    if (period.end != null && nowSec >= period.end) return false;
    return true;
  });
}

export async function handleRequest(request, deps = {}) {
  const fetchImpl = deps.fetchImpl || fetch;
  const url = new URL(request.url);
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  if (url.pathname === "/v1/health") return json({ ok: true, service: "busroute-ttc-proxy" });
  if (url.pathname !== "/v1/board") return json({ error: "Not found" }, 404);

  const stops = [
    ...new Set(
      (url.searchParams.get("stops") || "")
        .split(",")
        .map((item) => item.trim())
        .filter((item) => /^\d{1,8}$/.test(item)),
    ),
  ].slice(0, 24);
  if (!stops.length) return json({ error: "Query stops with internal stop ids" }, 400);

  try {
    const data = await load(fetchImpl);
    const nowSec = Math.floor(Date.now() / 1000);
    const horizon = nowSec + 3 * 60 * 60;
    const wanted = new Set(stops);
    const arrivals = Object.fromEntries(stops.map((id) => [id, []]));
    for (const trip of data.trips) {
      if (trip.scheduleRelationship === 3 || trip.scheduleRelationship === 7) continue;
      if (!trip.routeId) continue;
      for (const stop of trip.stops) {
        if (!wanted.has(stop.stopId)) continue;
        if (stop.relationship === 1 || stop.relationship === 2) continue;
        if (stop.time == null || stop.time < nowSec - 45 || stop.time > horizon) continue;
        arrivals[stop.stopId].push({
          route: trip.routeId,
          trip: trip.tripId,
          time: stop.time,
        });
      }
    }
    for (const id of stops) {
      const seen = new Set();
      arrivals[id] = arrivals[id]
        .sort((a, b) => a.time - b.time)
        .filter((item) => {
          const key = `${item.trip}@${item.time}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .slice(0, 40);
    }

    const alerts = [];
    const seenHeaders = new Set();
    for (const alert of data.alerts) {
      if (!alertIsCurrent(alert, nowSec)) continue;
      const header = alert.header.trim();
      if (seenHeaders.has(header)) continue;
      seenHeaders.add(header);
      alerts.push({
        effect: EFFECTS[alert.effect] || "Alert",
        header,
        description: (alert.description || "").trim(),
        url: /^https?:\/\//i.test(alert.url) ? alert.url : "",
        routes: [...new Set(alert.routes)],
        stops: [...new Set(alert.stops)],
      });
    }

    return json({
      updated: data.feedTimestamp || nowSec,
      fetchedAt: nowSec,
      arrivals,
      alerts,
    });
  } catch (error) {
    return json({ error: "Upstream GTFS-Realtime feed is unavailable", detail: String(error?.message || error) }, 502);
  }
}
