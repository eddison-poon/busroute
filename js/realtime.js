import { PROXY_ORIGIN } from "./config.js";

export async function resolveProxy() {
  const configured = (PROXY_ORIGIN || "").replace(/\/$/, "");
  if (configured) return configured;
  try {
    const url = new URL("v1/health", document.baseURI);
    const response = await fetch(url, { cache: "no-store" });
    if (response.ok && new URL(response.url).pathname === "/v1/health") {
      return new URL(response.url).origin;
    }
  } catch {
    /* The published timetable still answers without a proxy. */
  }
  return "";
}

export async function fetchBoard(origin, stopIds, signal) {
  const url = new URL("/v1/board", origin);
  url.searchParams.set("stops", stopIds.join(","));
  const response = await fetch(url, { cache: "no-store", signal });
  if (!response.ok) throw new Error(`predictions ${response.status}`);
  return response.json();
}
