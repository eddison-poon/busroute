/** Pure timetable helpers. No DOM, so Node tests and the page share them. */

const TORONTO = "America/Toronto";

const torontoFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: TORONTO,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const clockFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: TORONTO,
  hour: "numeric",
  minute: "2-digit",
});

export const KIND_LABEL = {
  bus: "Bus",
  streetcar: "Streetcar",
  express: "Express",
  night: "Night",
  community: "Community",
  subway: "Subway",
};

export function addDays(parts, delta) {
  const utc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + delta));
  return {
    year: utc.getUTCFullYear(),
    month: utc.getUTCMonth() + 1,
    day: utc.getUTCDate(),
  };
}

export function torontoParts(ms) {
  const parts = torontoFormatter.formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((part) => part.type === type)?.value);
  let year = get("year");
  let month = get("month");
  let day = get("day");
  let hour = get("hour");
  const minute = get("minute");
  const second = get("second");
  if (hour === 24) {
    hour = 0;
    const next = addDays({ year, month, day }, 1);
    year = next.year;
    month = next.month;
    day = next.day;
  }
  return { year, month, day, hour, minute, second };
}

/** Convert a Toronto wall-clock time to a UTC epoch in milliseconds. */
export function torontoLocalToUtc(year, month, day, hour, minute) {
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0);
  const want = utc;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = torontoParts(utc);
    const got = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const diff = want - got;
    if (diff === 0) return utc;
    utc += diff;
  }
  return utc;
}

export function ymd(parts) {
  return `${parts.year}${String(parts.month).padStart(2, "0")}${String(parts.day).padStart(2, "0")}`;
}

/** GTFS calendar days are Monday-first. `parts` is a civil date. */
export function activeServiceIds(bundle, parts) {
  const key = ymd(parts);
  const dow = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
  const index = dow === 0 ? 6 : dow - 1;
  const exception = bundle.exceptions?.[key] || {};
  const removed = new Set((exception.remove || []).map(String));
  const ids = [];
  for (const service of bundle.services || []) {
    if (key < service.start || key > service.end) continue;
    if (service.days[index] && !removed.has(String(service.id))) ids.push(String(service.id));
  }
  for (const id of exception.add || []) {
    const value = String(id);
    if (!ids.includes(value)) ids.push(value);
  }
  return ids;
}

export function decodeDeltas(encoded) {
  if (!encoded) return [];
  const parts = String(encoded).split(",");
  const out = new Array(parts.length);
  let value = 0;
  for (let index = 0; index < parts.length; index += 1) {
    value = index === 0 ? Number(parts[0]) : value + Number(parts[index]);
    out[index] = value;
  }
  return out;
}

export function haversine(lat1, lon1, lat2, lon2) {
  const radius = 6371000;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dLon / 2) ** 2;
  return 2 * radius * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function nearestStops(stops, lat, lon, limit = 8) {
  const ranked = stops.map((stop) => ({
    s: stop,
    d: haversine(lat, lon, stop.a, stop.o),
  }));
  ranked.sort((a, b) => a.d - b.d);
  return ranked.slice(0, limit);
}

/** Nearest stops the quick filter reads. Wide enough that a route a block or two over still appears. */
export const FILTER_POOL = 80;

export function formatDistance(meters) {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function walkMinutes(meters) {
  return Math.max(1, Math.round(meters / 80));
}

export function kindFromRoute(routeId) {
  const id = String(routeId);
  if (id.startsWith("s")) return "subway";
  const number = Number(id);
  if (number >= 300 && number <= 399) return "night";
  if (number >= 900 && number <= 999) return "express";
  if (number >= 500 && number <= 599) return "streetcar";
  if (number >= 400 && number <= 499) return "community";
  return "bus";
}

/** Subway, streetcar, or bus. Night streetcars stay with streetcar; other night routes stay with bus. */
export function modeForRoute(routeId, route) {
  if (route?.k === "subway" || route?.t === 1 || String(routeId).startsWith("s")) return "subway";
  if (route?.k === "streetcar" || route?.t === 0) return "streetcar";
  return "bus";
}

/** One alert sentence. Feeds often repeat the header at the start of the description. */
export function alertCopy(header, description) {
  const h = (header || "").trim();
  const d = (description || "").trim();
  if (!d) return h;
  if (!h) return d;
  const hl = h.toLowerCase();
  const dl = d.toLowerCase();
  if (dl.startsWith(hl) || hl.startsWith(dl)) return d.length >= h.length ? d : h;
  let prefix = 0;
  const limit = Math.min(hl.length, dl.length);
  while (prefix < limit && hl[prefix] === dl[prefix]) prefix += 1;
  if (prefix >= 12) return d.length >= h.length ? d : h;
  return `${h} ${d}`;
}

export function describeHeadsign(headsign) {
  const text = headsign || "";
  const towards = text.match(/towards\s+(.+)$/i);
  const dest = (towards ? towards[1] : text).trim();
  const compass = text.match(/^(North|South|East|West)\b/i);
  const boundMap = {
    north: "Northbound",
    south: "Southbound",
    east: "Eastbound",
    west: "Westbound",
  };
  const bound = compass ? boundMap[compass[1].toLowerCase()] : "";
  return { dest, bound };
}

/** Case-insensitive substring. An empty query matches every field. */
export function includesQuery(query, ...parts) {
  const needle = String(query ?? "").trim().toLowerCase();
  if (!needle) return true;
  return parts.some((part) => String(part ?? "").toLowerCase().includes(needle));
}

/** The place named after "towards" on a TTC headsign. Blank when the sign names no place. */
export function signedDestination(headsign) {
  const match = String(headsign || "").match(/towards\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

function terminusWords(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/\s+via\s+.*$/i, "")
    .replace(/\bstn\b/g, "station")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/** True when two signed places are the same terminus, allowing "Stn" and a shorter leading form. */
export function sameTerminus(signed, terminus) {
  const left = terminusWords(signed);
  const right = terminusWords(terminus);
  if (!left.length || !right.length) return false;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function routePatterns(stop) {
  return stop?.r || [];
}

/**
 * Usual destination of each direction, counted across the whole schedule.
 * Short-turns are not termini. A tie goes to the name that sorts first.
 * Map values are route id → Map(direction → destination).
 */
export function buildRouteEnds(stops, heads) {
  const counts = new Map();
  for (const stop of stops || []) {
    for (const pattern of routePatterns(stop)) {
      const text = heads?.[pattern[2]] || "";
      if (/short turn/i.test(text)) continue;
      const dest = signedDestination(text);
      if (!dest) continue;
      const routeId = String(pattern[0]);
      const dir = pattern[1];
      let byDir = counts.get(routeId);
      if (!byDir) {
        byDir = new Map();
        counts.set(routeId, byDir);
      }
      let byDest = byDir.get(dir);
      if (!byDest) {
        byDest = new Map();
        byDir.set(dir, byDest);
      }
      byDest.set(dest, (byDest.get(dest) || 0) + 1);
    }
  }
  const ends = new Map();
  for (const [routeId, byDir] of counts) {
    const primary = new Map();
    for (const [dir, byDest] of byDir) {
      let best = "";
      let bestCount = -1;
      for (const [dest, count] of byDest) {
        if (count > bestCount || (count === bestCount && dest < best)) {
          best = dest;
          bestCount = count;
        }
      }
      if (best) primary.set(dir, best);
    }
    ends.set(routeId, primary);
  }
  return ends;
}

/**
 * The other end of this trip.
 * The signed destination has to be one of the route's termini. A short-working
 * such as "towards Humber" or "towards Roncesvalles" does not inherit the other end.
 */
export function directionOrigin(routeEnds, routeId, signedDest) {
  const primary = routeEnds?.get?.(String(routeId));
  if (!primary || !signedDest) return "";
  const termini = [...new Set(primary.values())];
  const hit = termini.find((dest) => sameTerminus(signedDest, dest));
  if (!hit) return "";
  return termini.filter((dest) => dest !== hit && !sameTerminus(signedDest, dest)).join(" ");
}

/** Route number, route name, signed destination, and that trip's origin. */
export function tripMatches(query, routeId, headsign, routes, routeEnds) {
  const route = routes?.[String(routeId)] || {};
  const number = route.n || String(routeId).replace(/^s/, "");
  const dest = signedDestination(headsign);
  const origin = directionOrigin(routeEnds, routeId, dest);
  return includesQuery(query, number, route.l, dest, origin);
}

function routeEnabled(routeId, routes, modes) {
  if (!modes) return true;
  return modes[modeForRoute(routeId, routes?.[String(routeId)])] !== false;
}

/**
 * Shortlist nearby stops.
 * Matches the route number and name, the stop name, and the signed destination,
 * plus that trip's other terminus. A stop whose name matches keeps its routes.
 * Otherwise only matching routes stay, and a stop with none is dropped.
 * An empty or blank query returns the list unchanged.
 * `ranked` items are `{ s, d }` from nearestStops, or plain stop objects.
 * When `modes` is set, a disabled mode is already off and cannot match.
 */
export function filterNearby(ranked, query, routes = {}, heads = [], routeEnds = new Map(), modes = null) {
  const needle = String(query ?? "").trim();
  if (!needle) return ranked || [];
  const out = [];
  for (const item of ranked || []) {
    const stop = item?.s || item;
    if (!stop) continue;
    const patterns = routePatterns(stop).filter((pattern) => routeEnabled(pattern[0], routes, modes));
    if (!patterns.length) continue;
    const nameHit = includesQuery(needle, stop.n);
    const kept = nameHit
      ? patterns
      : patterns.filter((pattern) => tripMatches(needle, pattern[0], heads[pattern[2]] || "", routes, routeEnds));
    if (!kept.length) continue;
    if (kept.length === routePatterns(stop).length) {
      out.push(item);
      continue;
    }
    const nextStop = { ...stop, r: kept };
    out.push(item?.s ? { ...item, s: nextStop } : nextStop);
  }
  return out;
}

/**
 * Next departure epochs for one route pattern.
 * `serviceTimes` is [[serviceId, deltaEncodedMinutes], ...].
 * Minutes may pass 24:00; those belong to the service day they are stored on.
 */
export function nextDepartures(serviceTimes, bundle, nowMs, limit = 3) {
  const byService = new Map(
    (serviceTimes || []).map(([id, encoded]) => [String(id), decodeDeltas(encoded)]),
  );
  const today = torontoParts(nowMs);
  const hits = [];
  for (const delta of [-1, 0, 1]) {
    const day = delta === 0 ? today : addDays(today, delta);
    const active = activeServiceIds(bundle, day);
    if (!active.length) continue;
    const midnight = torontoLocalToUtc(day.year, day.month, day.day, 0, 0);
    const threshold = Math.floor((nowMs - 30000 - midnight) / 60000);
    for (const serviceId of active) {
      const minutes = byService.get(serviceId);
      if (!minutes) continue;
      let start = 0;
      if (threshold > 0) {
        let lo = 0;
        let hi = minutes.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (minutes[mid] < threshold) lo = mid + 1;
          else hi = mid;
        }
        start = lo;
      }
      let taken = 0;
      for (let index = start; index < minutes.length; index += 1) {
        const when = midnight + minutes[index] * 60000;
        if (when < nowMs - 30000) continue;
        hits.push(when);
        taken += 1;
        if (taken >= limit) break;
      }
    }
  }
  hits.sort((a, b) => a - b);
  const unique = [];
  for (const when of hits) {
    if (unique.length && when - unique[unique.length - 1] < 30000) continue;
    unique.push(when);
    if (unique.length === limit) break;
  }
  return unique;
}

/**
 * Hide far-future trips when the same route has something sooner.
 * A route with nothing in the horizon still shows its next trip.
 */
export function focusArrivals(rows, nowMs, horizonMs = 3 * 60 * 60 * 1000) {
  const soonRoutes = new Set();
  for (const row of rows) {
    if (row.merged.some((item) => item.when - nowMs <= horizonMs)) soonRoutes.add(String(row.route));
  }
  const focused = [];
  for (const row of rows) {
    const soon = row.merged.filter((item) => item.when - nowMs <= horizonMs).slice(0, 3);
    if (soon.length) {
      focused.push({ ...row, merged: soon });
      continue;
    }
    if (soonRoutes.has(String(row.route))) continue;
    if (row.merged.length) focused.push({ ...row, merged: row.merged.slice(0, 1) });
  }
  return focused;
}

/** Prefer live predictions, then fill with the timetable. */
export function mergeArrivals(scheduled, live, nowMs, limit = 3) {
  const liveTimes = [...live].filter((when) => when >= nowMs - 45000).sort((a, b) => a - b);
  const timetable = [...scheduled].filter((when) => when >= nowMs - 45000).sort((a, b) => a - b);
  if (!liveTimes.length) {
    return timetable.slice(0, limit).map((when) => ({ when, live: false }));
  }
  const out = [];
  for (const when of liveTimes) {
    if (out.length && when - out[out.length - 1].when < 30000) continue;
    out.push({ when, live: true });
    if (out.length === limit) return out;
  }
  for (const when of timetable) {
    if (out.some((item) => Math.abs(item.when - when) < 90000)) continue;
    out.push({ when, live: false });
    if (out.length === limit) break;
  }
  out.sort((a, b) => a.when - b.when);
  return out;
}

export function formatRelative(whenMs, nowMs) {
  const minutes = Math.round((whenMs - nowMs) / 60000);
  if (minutes <= 0) return "Due";
  if (minutes === 1) return "1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (rest === 0) return hours === 1 ? "1 hr" : `${hours} hr`;
  return `${hours} hr ${rest} min`;
}

export function formatClock(whenMs, nowMs) {
  const when = torontoParts(whenMs);
  const now = torontoParts(nowMs);
  const clock = clockFormatter.format(whenMs);
  const whenKey = ymd(when);
  const nowKey = ymd(now);
  if (whenKey === nowKey) return clock;
  if (whenKey === ymd(addDays(now, 1))) return `Tomorrow ${clock}`;
  return `${when.month}/${when.day} ${clock}`;
}

export function TripIndex(buffer) {
  const view = new DataView(buffer);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== "TRP1") throw new Error("unexpected trip index");
  const count = view.getUint32(4, true);
  const base = 8;
  const stride = 6;
  return {
    count,
    head(tripId) {
      const id = Number(tripId);
      if (!Number.isFinite(id)) return null;
      let lo = 0;
      let hi = count - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const offset = base + mid * stride;
        const value = view.getUint32(offset, true);
        if (value === id) return view.getUint16(offset + 4, true);
        if (value < id) lo = mid + 1;
        else hi = mid - 1;
      }
      return null;
    },
  };
}
