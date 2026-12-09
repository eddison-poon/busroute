/** Default place shown until the user chooses a location. */
export const DEMO = {
  lat: 43.66179,
  lon: -79.37667,
  source: "demo",
  label: "308 Jarvis Street",
};

export function demoCopy(geo) {
  const name = `${DEMO.label} demo`;
  if (geo === "requesting") return `Showing the ${name} while your browser asks for location.`;
  if (geo === "denied") {
    return `Location is blocked in this browser. Showing the ${name}. Search, drop a pin, or enter coordinates.`;
  }
  if (geo === "timeout") return `Location timed out. Showing the ${name}.`;
  if (geo === "unavailable" || geo === "unsupported" || geo === "insecure") {
    return `Location is unavailable. Showing the ${name}. Search, drop a pin, or enter coordinates.`;
  }
  return `Showing the ${name} so you can look around without being in Toronto.`;
}
