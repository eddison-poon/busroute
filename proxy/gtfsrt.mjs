/**
 * Minimal GTFS-Realtime decoder for the TripUpdates and Alerts subsets
 * this dashboard reads. Unknown fields are skipped.
 */

const textDecoder = new TextDecoder();

function readVarint(buf, pos) {
  let result = 0n;
  let shift = 0n;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [result, pos];
    shift += 7n;
    if (shift > 70n) throw new Error("varint too long");
  }
  throw new Error("truncated varint");
}

function walk(buf, fn) {
  let pos = 0;
  const end = buf.length;
  while (pos < end) {
    const [tag, afterTag] = readVarint(buf, pos);
    const field = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    pos = afterTag;
    if (wire === 0) {
      const [value, next] = readVarint(buf, pos);
      fn(field, wire, value);
      pos = next;
    } else if (wire === 2) {
      const [length, next] = readVarint(buf, pos);
      const size = Number(length);
      const slice = buf.subarray(next, next + size);
      fn(field, wire, slice);
      pos = next + size;
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else {
      throw new Error(`unsupported wire type ${wire}`);
    }
  }
}

function text(bytes) {
  return textDecoder.decode(bytes);
}

function firstTranslation(buf) {
  let value = "";
  walk(buf, (field, wire, payload) => {
    if (value || field !== 1 || wire !== 2) return;
    walk(payload, (innerField, innerWire, inner) => {
      if (!value && innerField === 1 && innerWire === 2) value = text(inner);
    });
  });
  return value;
}

function eventTime(buf) {
  let time = null;
  walk(buf, (field, wire, value) => {
    if (field === 2 && wire === 0) time = Number(value);
  });
  return time;
}

function parseStopTime(buf) {
  const stop = { stopId: "", relationship: 0, arrival: null, departure: null };
  walk(buf, (field, wire, value) => {
    if (field === 4 && wire === 2) stop.stopId = text(value);
    else if (field === 5 && wire === 0) stop.relationship = Number(value);
    else if (field === 2 && wire === 2) stop.arrival = eventTime(value);
    else if (field === 3 && wire === 2) stop.departure = eventTime(value);
  });
  stop.time = stop.departure ?? stop.arrival;
  return stop;
}

function parseTripUpdate(buf) {
  const trip = {
    tripId: "",
    routeId: "",
    directionId: null,
    scheduleRelationship: 0,
    stops: [],
  };
  walk(buf, (field, wire, value) => {
    if (field === 1 && wire === 2) {
      walk(value, (innerField, innerWire, inner) => {
        if (innerField === 1 && innerWire === 2) trip.tripId = text(inner);
        else if (innerField === 5 && innerWire === 2) trip.routeId = text(inner);
        else if (innerField === 6 && innerWire === 0) trip.directionId = Number(inner);
        else if (innerField === 4 && innerWire === 0) trip.scheduleRelationship = Number(inner);
      });
    } else if (field === 2 && wire === 2) {
      trip.stops.push(parseStopTime(value));
    }
  });
  return trip;
}

function parseAlert(buf) {
  const alert = {
    effect: 8,
    header: "",
    description: "",
    url: "",
    routes: [],
    stops: [],
    periods: [],
  };
  const addPeriod = (payload) => {
    const period = { start: null, end: null };
    walk(payload, (field, wire, value) => {
      if (wire !== 0) return;
      if (field === 1) period.start = Number(value);
      if (field === 2) period.end = Number(value);
    });
    alert.periods.push(period);
  };
  walk(buf, (field, wire, value) => {
    if (wire === 2 && (field === 1 || field === 3)) addPeriod(value);
    else if (field === 5 && wire === 2) {
      let route = "";
      let stop = "";
      walk(value, (innerField, innerWire, inner) => {
        if (innerField === 2 && innerWire === 2) route = text(inner);
        else if (innerField === 5 && innerWire === 2) stop = text(inner);
      });
      if (route) alert.routes.push(route);
      if (stop) alert.stops.push(stop);
    } else if (field === 7 && wire === 0) alert.effect = Number(value);
    else if (field === 8 && wire === 2) alert.url = firstTranslation(value);
    else if (field === 10 && wire === 2) alert.header = firstTranslation(value);
    else if (field === 11 && wire === 2) alert.description = firstTranslation(value);
  });
  return alert;
}

export function parseFeed(buffer) {
  const buf = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const trips = [];
  const alerts = [];
  let timestamp = 0;
  walk(buf, (field, wire, value) => {
    if (field === 1 && wire === 2) {
      walk(value, (innerField, innerWire, inner) => {
        if (innerField === 3 && innerWire === 0) timestamp = Number(inner);
      });
    } else if (field === 2 && wire === 2) {
      let deleted = false;
      let trip = null;
      let alert = null;
      walk(value, (innerField, innerWire, inner) => {
        if (innerField === 2 && innerWire === 0) deleted = inner !== 0n;
        else if (innerField === 3 && innerWire === 2) trip = parseTripUpdate(inner);
        else if (innerField === 5 && innerWire === 2) alert = parseAlert(inner);
      });
      if (deleted) return;
      if (trip) trips.push(trip);
      if (alert) alerts.push(alert);
    }
  });
  return { timestamp, trips, alerts };
}
