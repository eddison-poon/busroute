import {
  FILTER_POOL,
  KIND_LABEL,
  TripIndex,
  alertCopy,
  buildRouteEnds,
  describeHeadsign,
  filterNearby,
  formatClock,
  focusArrivals,
  formatDistance,
  formatRelative,
  includesQuery,
  kindFromRoute,
  mergeArrivals,
  modeForRoute,
  nearestStops,
  nextDepartures,
  torontoParts,
  tripMatches,
  walkMinutes,
  ymd,
} from "./transit.js";
import { placeFromFix, requestLocationFix } from "./geo.js";
import { fetchBoard, resolveProxy } from "./realtime.js";

const DEMO = { lat: 43.6525, lon: -79.3791, source: "demo", label: "Queen & Yonge" };
const REFRESH_MS = 25000;

const state = {
  bundle: null,
  proxy: "",
  place: { ...DEMO },
  followGeo: true,
  geo: "idle",
  accuracy: null,
  showCount: 8,
  cells: new Map(),
  live: null,
  liveError: "",
  tripIndex: null,
  tripsLoading: null,
  renderToken: 0,
  liveToken: 0,
  geoToken: 0,
  modes: { subway: true, streetcar: true, bus: true },
  query: "",
  routeEnds: null,
};

const els = {};

function $(id) {
  return document.getElementById(id);
}

function el(tag, attrs = {}, kids = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (value != null) node.setAttribute(key, String(value));
  }
  for (const kid of [].concat(kids)) {
    if (kid == null || kid === false) continue;
    node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function pinIcon() {
  return L.divIcon({
    className: "pin-icon",
    html: "<span></span>",
    iconSize: [24, 24],
    iconAnchor: [12, 22],
  });
}

function initMap() {
  if (!globalThis.L) {
    $("map").textContent = "The map did not load. Search or enter coordinates instead.";
    return;
  }
  state.map = L.map("map", { zoomControl: true });
  L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
    {
      maxZoom: 19,
      attribution: "&copy; Esri, TomTom, OpenStreetMap",
    },
  ).addTo(state.map);
  state.pin = L.marker([DEMO.lat, DEMO.lon], { icon: pinIcon(), draggable: true, autoPan: true }).addTo(state.map);
  state.stopLayer = L.layerGroup().addTo(state.map);
  state.map.setView([DEMO.lat, DEMO.lon], 16);
  state.pin.on("dragend", () => {
    const ll = state.pin.getLatLng();
    state.followGeo = false;
    setPlace({ lat: ll.lat, lon: ll.lng, source: "pin" }, { moveMap: false });
  });
  state.map.on("click", (event) => {
    state.followGeo = false;
    state.pin.setLatLng(event.latlng);
    setPlace({ lat: event.latlng.lat, lon: event.latlng.lng, source: "pin" }, { moveMap: false });
  });
}

function setPlace(place, { moveMap = true } = {}) {
  state.place = place;
  state.showCount = 8;
  if (moveMap && state.map && state.pin) {
    const ll = [place.lat, place.lon];
    state.pin.setLatLng(ll);
    state.map.setView(ll, Math.max(state.map.getZoom() || 16, 15));
  }
  renderBanner();
  renderPlace();
  void renderBoard();
}

function requestGeo() {
  if (!window.isSecureContext) {
    state.geo = "insecure";
    renderBanner();
    return;
  }
  if (!navigator.geolocation) {
    state.geo = "unsupported";
    renderBanner();
    return;
  }
  state.geo = "requesting";
  const token = ++state.geoToken;
  renderBanner();
  requestLocationFix(navigator.geolocation)
    .then((position) => {
      if (token !== state.geoToken) return;
      state.geo = "granted";
      state.accuracy = position.coords.accuracy;
      if (state.followGeo) setPlace(placeFromFix(position));
      else renderBanner();
    })
    .catch((error) => {
      if (token !== state.geoToken) return;
      const code = error?.code;
      state.geo = code === 1 ? "denied" : code === 3 ? "timeout" : "unavailable";
      renderBanner();
    });
}

function geoSentence() {
  const source = state.place.source;
  if (source === "geo") {
    const accuracy = state.place.accuracy ?? state.accuracy;
    const extra = accuracy && accuracy < 5000 ? ` Accurate to about ${Math.round(accuracy)} m.` : "";
    return `Using your location.${extra}`;
  }
  if (source === "pin") return "Using the pin on the map.";
  if (source === "search") return `Using ${state.place.label}.`;
  if (source === "coords") return "Using the coordinates you entered.";
  if (state.geo === "requesting") return "Showing the Queen & Yonge demo while your browser asks for location.";
  if (state.geo === "denied") {
    return "Location is blocked in this browser. Showing the Queen & Yonge demo. Search, drop a pin, or enter coordinates.";
  }
  if (state.geo === "timeout") return "Location timed out. Showing the Queen & Yonge demo.";
  if (state.geo === "unavailable" || state.geo === "unsupported" || state.geo === "insecure") {
    return "Location is unavailable. Showing the Queen & Yonge demo. Search, drop a pin, or enter coordinates.";
  }
  return "Showing the Queen & Yonge demo so you can look around without being in Toronto.";
}

function feedSentence() {
  if (!state.bundle) return "Loading stops…";
  const today = ymd(torontoParts(Date.now()));
  if (state.bundle.end && today > state.bundle.end) {
    return `This timetable ended ${state.bundle.end}. Refresh the schedule data.`;
  }
  if (state.bundle.start && today < state.bundle.start) {
    return `This timetable starts ${state.bundle.start}.`;
  }
  if (state.live && !state.liveError) {
    const when = new Date((state.live.updated || state.live.fetchedAt) * 1000);
    const clock = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Toronto",
      hour: "numeric",
      minute: "2-digit",
    }).format(when);
    return `Live predictions · updated ${clock}. Refreshes about every 25 seconds.`;
  }
  if (state.proxy && state.liveError) return "Live predictions did not load. Showing the published timetable.";
  return "Scheduled times from the published TTC timetable.";
}

function renderBanner() {
  const banner = $("banner");
  banner.className = "banner";
  if (state.place.source === "geo") banner.classList.add("here");
  else if (state.geo === "denied" && state.place.source === "demo") banner.classList.add("denied");
  banner.replaceChildren(
    el("p", {}, geoSentence()),
    el("span", { class: "feed" }, feedSentence()),
  );
}

function renderPlace() {
  const place = state.place;
  if (place.source === "demo") $("place").textContent = "Downtown demo · Queen & Yonge";
  else if (place.source === "search") $("place").textContent = place.label;
  else if (place.source === "geo") $("place").textContent = "Your location";
  else if (place.source === "pin") $("place").textContent = "Dropped pin";
  else $("place").textContent = `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}`;
}

async function loadBundle() {
  const versionUrl = new URL("data/version.json", document.baseURI);
  const versionResponse = await fetch(versionUrl, { cache: "no-store" });
  if (!versionResponse.ok) throw new Error("version");
  const version = await versionResponse.json();
  const stopsUrl = new URL(`data/stops.json?v=${encodeURIComponent(version.v)}`, document.baseURI);
  const stopsResponse = await fetch(stopsUrl);
  if (!stopsResponse.ok) throw new Error("stops");
  const bundle = await stopsResponse.json();
  bundle.version = version.v;
  return bundle;
}

async function ensureCells(geohashes) {
  await Promise.all(
    geohashes.map(async (hash) => {
      if (state.cells.has(hash)) return;
      const url = new URL(`data/cells/${hash}.json?v=${encodeURIComponent(state.bundle.version)}`, document.baseURI);
      const response = await fetch(url);
      state.cells.set(hash, response.ok ? await response.json() : {});
    }),
  );
}

function ensureTrips() {
  if (state.tripIndex) return Promise.resolve(state.tripIndex);
  if (!state.tripsLoading) {
    const url = new URL(`data/trips.bin?v=${encodeURIComponent(state.bundle.version)}`, document.baseURI);
    state.tripsLoading = fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error("trips");
        return response.arrayBuffer();
      })
      .then((buffer) => {
        state.tripIndex = TripIndex(buffer);
        return state.tripIndex;
      })
      .catch((error) => {
        state.tripsLoading = null;
        throw error;
      });
  }
  return state.tripsLoading;
}

function patternsFor(stop) {
  const cell = state.cells.get(stop.g) || {};
  return (cell[stop.i] || []).map(([route, dir, head, times]) => ({
    route: String(route),
    dir,
    head,
    times,
  }));
}

function liveGroups(stopId) {
  const grouped = new Map();
  const list = state.live?.arrivals?.[stopId] || [];
  for (const arrival of list) {
    let head = "";
    if (state.tripIndex && arrival.trip) {
      const index = state.tripIndex.head(arrival.trip);
      if (index != null) head = String(index);
    }
    const key = `${arrival.route}|${head}`;
    const bucket = grouped.get(key) || [];
    bucket.push(arrival.time * 1000);
    grouped.set(key, bucket);
  }
  return grouped;
}

function modeOf(routeId) {
  return modeForRoute(routeId, state.bundle.routes[String(routeId)]);
}

function modeEnabled(routeId) {
  return state.modes[modeOf(routeId)] !== false;
}

function stopsForModes() {
  return state.bundle.stops.filter((stop) => stop.r.some((route) => modeEnabled(route[0])));
}

function rankedStops(limit = 16) {
  const query = String(state.query || "").trim();
  const pool = query ? Math.max(limit, FILTER_POOL) : limit;
  const nearest = nearestStops(stopsForModes(), state.place.lat, state.place.lon, pool);
  return filterNearby(
    nearest,
    state.query,
    state.bundle.routes,
    state.bundle.heads,
    state.routeEnds,
    state.modes,
  );
}

function visibleStops() {
  return rankedStops(16).slice(0, state.showCount);
}

function rowsFor(stop, now) {
  const patterns = patternsFor(stop).filter((pattern) => modeEnabled(pattern.route));
  const grouped = state.live ? liveGroups(stop.i) : new Map();
  const used = new Set();
  const rows = [];
  for (const pattern of patterns) {
    const key = `${pattern.route}|${pattern.head}`;
    const liveTimes = grouped.get(key) || [];
    if (liveTimes.length) used.add(key);
    const scheduled = nextDepartures(pattern.times, state.bundle, now, 3);
    const merged = mergeArrivals(scheduled, liveTimes, now, 3);
    if (merged.length) rows.push({ ...pattern, merged });
  }
  for (const [key, times] of grouped) {
    if (used.has(key)) continue;
    const [route, head] = key.split("|");
    if (!modeEnabled(route)) continue;
    const merged = mergeArrivals([], times, now, 3);
    if (!merged.length) continue;
    rows.push({
      route,
      dir: 0,
      head: head === "" ? -1 : Number(head),
      merged,
    });
  }
  rows.sort((a, b) => {
    const an = Number(routeMeta(a.route).badge);
    const bn = Number(routeMeta(b.route).badge);
    return an - bn || a.dir - b.dir || a.head - b.head;
  });
  const visible = rows.filter((row) => rowVisible(stop, row));
  return focusArrivals(visible, now);
}

function rowVisible(stop, row) {
  const query = String(state.query || "").trim();
  if (!query || includesQuery(query, stop.n)) return true;
  const headsign = row.head >= 0 ? state.bundle.heads[row.head] || "" : "";
  return tripMatches(query, row.route, headsign, state.bundle.routes, state.routeEnds);
}

function fillArrival(node, now) {
  const when = Number(node.dataset.when);
  const minutes = Math.round((when - now) / 60000);
  const big = node.querySelector(".big");
  const unit = node.querySelector(".unit");
  const clock = node.querySelector(".clock");
  node.classList.toggle("later", minutes >= 180);
  if (minutes <= 0) {
    big.textContent = "Due";
    unit.textContent = "";
    clock.textContent = formatClock(when, now);
  } else if (minutes < 180) {
    big.textContent = String(minutes);
    unit.textContent = "min";
    clock.textContent = formatClock(when, now);
  } else {
    big.textContent = formatClock(when, now);
    unit.textContent = "";
    clock.textContent = formatRelative(when, now);
  }
}

function paintTimes() {
  const now = Date.now();
  document.querySelectorAll(".arrival").forEach((node) => fillArrival(node, now));
}

function relevantAlerts(stops) {
  const routes = new Set();
  const ids = new Set(stops.map(({ s }) => s.i));
  for (const { s } of stops) {
    for (const route of s.r) {
      if (modeEnabled(route[0])) routes.add(String(route[0]));
    }
  }
  return (state.live?.alerts || [])
    .filter((alert) => {
      const routeHit = (alert.routes || []).some((route) => routes.has(String(route)));
      const stopHit = (alert.stops || []).some((id) => ids.has(String(id)));
      return routeHit || stopHit;
    })
    .slice(0, 4);
}

function renderAlerts(stops) {
  const root = $("alerts");
  root.replaceChildren();
  for (const alert of relevantAlerts(stops)) {
    const text = alertCopy(alert.header, alert.description);
    const body = alert.url
      ? el("a", { href: alert.url, target: "_blank", rel: "noopener noreferrer" }, text)
      : text;
    root.append(
      el("article", { class: "alert" }, [
        el("span", { class: "alert-effect" }, alert.effect || "Alert"),
        el("p", {}, body),
      ]),
    );
  }
}

function routeMeta(routeId) {
  const known = state.bundle.routes[String(routeId)];
  const kind = known?.k || kindFromRoute(routeId);
  const badge = known?.n || String(routeId).replace(/^s/, "");
  return { kind, label: KIND_LABEL[kind] || "Bus", longName: known?.l || "", badge };
}

function walkHref(stop) {
  const origin = `${state.place.lat},${state.place.lon}`;
  const destination = `${stop.a},${stop.o}`;
  return `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${destination}&travelmode=walking`;
}

function renderStops(shown, more) {
  const root = $("stops");
  const now = Date.now();
  root.replaceChildren();
  if (!shown.length) {
    const query = String(state.query || "").trim();
    const message = query
      ? "No stops or routes match the quick filter."
      : "No stops for the selected modes.";
    root.append(el("p", { class: "empty" }, message));
    return;
  }
  if (shown[0].d > 1200) {
    root.append(el("p", { class: "note" }, `The nearest stop is ${formatDistance(shown[0].d)} away.`));
  }
  for (const { s: stop, d } of shown) {
    const rows = rowsFor(stop, now);
    const card = el("article", { class: "stop", id: `stop-${stop.i}` });
    const title = el("h2", {}, stop.n);
    card.append(title);
    const meta = el("p", { class: "meta" });
    meta.append(`Stop ${stop.c} · ${formatDistance(d)} · `);
    meta.append(el("a", {
      class: "walk",
      href: walkHref(stop),
      target: "_blank",
      rel: "noopener noreferrer",
    }, `${walkMinutes(d)} min walk`));
    if (stop.w === 1) meta.append(el("span", { class: "access" }, "Accessible"));
    card.append(meta);
    if (!rows.length) {
      card.append(el("p", { class: "empty" }, "No upcoming trips."));
    }
    for (const row of rows) {
      const metaRoute = routeMeta(row.route);
      const headsign = row.head >= 0 ? state.bundle.heads[row.head] || "" : "";
      const described = describeHeadsign(headsign);
      const destination = described.dest || metaRoute.longName || `Route ${row.route}`;
      const subtitle = [described.bound, metaRoute.longName].filter(Boolean).join(" · ");
      const liveCount = row.merged.filter((item) => item.live).length;
      const source = liveCount === 0 ? "Scheduled" : liveCount === row.merged.length ? "Live" : "Live";
      const sourceClass = liveCount ? "src live" : "src";
      const times = el("div", { class: "times" });
      for (const arrival of row.merged) {
        const node = el("div", {
          class: arrival.live ? "arrival live" : "arrival",
          dataset: { when: String(arrival.when) },
        }, [
          el("div", { class: "big" }),
          el("div", { class: "unit" }),
          el("div", { class: "clock" }),
        ]);
        fillArrival(node, now);
        times.append(node);
      }
      card.append(
        el("div", { class: "route" }, [
          el("div", { class: `badge ${metaRoute.kind}` }, [
            metaRoute.badge,
            el("span", { class: "sr-only" }, ` ${metaRoute.label}`),
          ]),
          el("div", {}, [
            el("div", { class: "dest" }, [
              destination,
              el("span", { class: sourceClass }, source),
            ]),
            subtitle ? el("div", { class: "sub" }, subtitle) : null,
          ]),
          times,
        ]),
      );
    }
    root.append(card);
  }
  if (more) {
    const button = el("button", { class: "btn more", type: "button" }, "Show more stops");
    button.addEventListener("click", () => {
      state.showCount = 16;
      void renderBoard();
    });
    root.append(button);
  }
}

function renderMarkers(shown) {
  if (!state.stopLayer) return;
  state.stopLayer.clearLayers();
  for (const { s: stop } of shown) {
    const marker = L.circleMarker([stop.a, stop.o], {
      radius: 6,
      color: "#111827",
      weight: 2,
      fillColor: "#ffffff",
      fillOpacity: 1,
    });
    marker.bindTooltip(stop.n, { direction: "top" });
    marker.on("click", (event) => {
      L.DomEvent.stopPropagation(event);
      document.getElementById(`stop-${stop.i}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    marker.addTo(state.stopLayer);
  }
}

async function renderBoard() {
  if (!state.bundle) return;
  const token = ++state.renderToken;
  const ranked = rankedStops(16);
  const shown = ranked.slice(0, state.showCount);
  await ensureCells([...new Set(shown.map(({ s }) => s.g))]);
  if (token !== state.renderToken) return;
  state.hasMore = ranked.length > shown.length;
  renderAlerts(shown);
  renderStops(shown, state.hasMore);
  renderMarkers(shown);
  void refreshLive(shown);
}

async function refreshLive(shown) {
  if (!state.proxy || !state.bundle) return;
  if (document.hidden) return;
  const stops = shown || visibleStops();
  const ids = stops.map(({ s }) => s.i).filter((id) => /^\d+$/.test(id));
  if (!ids.length) return;
  const token = ++state.liveToken;
  try {
    const board = await fetchBoard(state.proxy, ids);
    if (token !== state.liveToken) return;
    await ensureTrips();
    if (token !== state.liveToken) return;
    state.live = board;
    state.liveError = "";
    renderBanner();
    renderAlerts(stops);
    renderStops(stops, state.hasMore);
    renderMarkers(stops);
  } catch (error) {
    if (token !== state.liveToken) return;
    state.liveError = String(error.message || error);
    renderBanner();
  }
}

async function searchAddress(query) {
  const list = $("search-results");
  list.hidden = false;
  list.replaceChildren(el("li", {}, "Searching…"));
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "6");
  url.searchParams.set("countrycodes", "ca");
  url.searchParams.set("viewbox", "-79.70,43.88,-79.05,43.55");
  url.searchParams.set("bounded", "1");
  const response = await fetch(url);
  if (!response.ok) throw new Error("search");
  const results = await response.json();
  list.replaceChildren();
  if (!results.length) {
    list.append(el("li", {}, "No Toronto matches."));
    return;
  }
  for (const result of results) {
    const button = el("button", { type: "button" }, result.display_name);
    button.addEventListener("click", () => {
      state.followGeo = false;
      list.hidden = true;
      const parts = result.display_name.split(",").map((part) => part.trim());
      const named = (result.name || "").trim();
      const shortName = named && !/^\d+$/.test(named)
        ? named
        : (/^\d+$/.test(parts[0]) && parts[1] ? `${parts[0]} ${parts[1]}` : (named || parts[0]));
      setPlace({
        lat: Number(result.lat),
        lon: Number(result.lon),
        source: "search",
        label: shortName,
      });
    });
    list.append(el("li", {}, button));
  }
}

function wire() {
  $("use-location").addEventListener("click", () => {
    state.followGeo = true;
    requestGeo();
  });
  $("use-demo").addEventListener("click", () => {
    state.followGeo = false;
    state.geo = state.geo === "requesting" ? "requesting" : "demo";
    setPlace({ ...DEMO });
  });
  $("refresh").addEventListener("click", () => {
    paintTimes();
    const shown = state.bundle ? visibleStops() : null;
    void refreshLive(shown || undefined);
    if (!state.proxy) renderBanner();
  });
  $("search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const query = $("search").value.trim();
    if (query.length < 3) return;
    searchAddress(query).catch(() => {
      const list = $("search-results");
      list.hidden = false;
      list.replaceChildren(el("li", {}, "Address search failed. Enter coordinates instead."));
    });
  });
  document.querySelectorAll(".chip").forEach((button) => {
    button.addEventListener("click", () => {
      const mode = button.getAttribute("data-mode");
      if (!mode || !(mode in state.modes)) return;
      const turningOff = state.modes[mode];
      const enabled = Object.values(state.modes).filter(Boolean).length;
      if (turningOff && enabled === 1) return;
      state.modes[mode] = !state.modes[mode];
      button.setAttribute("aria-pressed", state.modes[mode] ? "true" : "false");
      state.showCount = 8;
      void renderBoard();
    });
  });
  const applyQuickFilter = () => {
    state.query = $("quick-filter").value;
    if (!state.bundle) return;
    void renderBoard();
  };
  $("quick-filter").addEventListener("input", applyQuickFilter);
  $("quick-filter").addEventListener("search", applyQuickFilter);
  $("coord-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const lat = Number($("lat").value);
    const lon = Number($("lng").value);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      $("place").textContent = "Enter a latitude and longitude.";
      return;
    }
    state.followGeo = false;
    setPlace({ lat, lon, source: "coords" });
  });
}

async function boot() {
  els.ready = true;
  initMap();
  wire();
  renderBanner();
  renderPlace();
  try {
    state.bundle = await loadBundle();
    state.routeEnds = buildRouteEnds(state.bundle.stops, state.bundle.heads);
    state.proxy = await resolveProxy();
    renderBanner();
    await renderBoard();
    setInterval(() => {
      if (!document.hidden) paintTimes();
    }, 15000);
    setInterval(() => {
      if (!document.hidden) {
        void refreshLive(visibleStops());
      }
    }, REFRESH_MS);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden || !state.bundle) return;
      paintTimes();
      void refreshLive(visibleStops());
    });
  } catch {
    $("stops").replaceChildren(
      el("p", { class: "empty" }, "Could not load stop data. Check the connection and refresh."),
    );
  }
}

boot();
