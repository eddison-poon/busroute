/**
 * Origin of the deployed GTFS-Realtime proxy, with no trailing slash.
 * Example: "https://busroute-ttc.<account>.workers.dev"
 *
 * Leave this empty to use a same-origin proxy when one is serving the page
 * (the local dev server). On GitHub Pages the timetable still works; live
 * predictions start once this origin is set.
 */
export const PROXY_ORIGIN = "";
