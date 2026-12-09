# Nearby

A mobile-first dashboard for **TTC subway, streetcars, and buses** around a point in Toronto. It lists the nearest stops, the routes that serve them, where each one is going, and the next arrival times. Subway, Streetcar, and Bus chips at the top of the list filter which modes you see. The walking time on each stop opens Google Maps directions.

## Open the site

**Live site:** https://eddison-poon.github.io/busroute/

GitHub Pages serves this repository from the `main` branch, folder `/` (root). The page works on a phone or a laptop. It opens on a downtown demo pin at Queen & Yonge so you can review it without being in Toronto. Location is requested only when you click **Use my location**.

If Pages is not serving that URL yet, enable it once:

1. Open the repository **Settings → Pages**.
2. **Build and deployment → Source:** Deploy from a branch.
3. **Branch:** `main`, folder **`/ (root)`**.
4. Save. The site appears at https://eddison-poon.github.io/busroute/ after the first deploy (usually a minute or two).

There is a `.nojekyll` file so Pages serves the data files as-is.

## What you can do

- Click **Use my location**, or leave the **Queen & Yonge** demo. The browser is not asked for location until that click.
- Search a Toronto address, drop a pin on the map, or type a latitude and longitude.
- Filter with the Subway, Streetcar, and Bus chips. At least one stays on.
- Read each stop’s pole number, walking distance, routes, destination, and the next few arrivals (minutes and clock time). The walk time opens Google Maps walking directions.
- Subway times are the published timetable. Bus and streetcar times switch to live predictions when the data proxy is connected.
- The list refreshes about every 25 seconds while the tab is visible. Scheduled times count down on their own. Live predictions are fetched again on that same interval.
- Service alerts for the routes on screen show when the alerts feed has them.

## How the data works

Two official sources, no API key:

| Piece | Source |
| --- | --- |
| Bus and streetcar stops, routes, headsigns, timetable | [Surface routes and schedules for BusTime](https://open.toronto.ca/dataset/surface-routes-and-schedules-for-bustime/) (Open Toronto). This is the static GTFS that matches BusTime. |
| Subway platforms and timetable | [Merged GTFS TTC routes and schedules](https://open.toronto.ca/dataset/merged-gtfs-ttc-routes-and-schedules/), route type 1 only. Subway ids in the index are prefixed with `s` so they do not collide with surface ids. |
| Predicted bus and streetcar arrivals, and alerts | [TTC GTFS-Realtime](https://bustime.ttc.ca/gtfsrt/): `/trips` and `/alerts`. Subway real-time is a different feed, so subway rows stay on the timetable. |

The static feed is turned into a small index by `scripts/build_data.py`:

- `data/stops.json` — stop locations, public stop numbers, and the routes and destinations at each stop
- `data/cells/` — timetable minutes, split by map cell so the page only downloads nearby schedules
- `data/trips.bin` — trip id to destination, so a live prediction can show the right headsign

`stop_id` in the realtime feed is the **internal** Surface GTFS id. The number printed on the bus pole is `stop_code`. The page shows the pole number and uses the internal id only to join predictions.

A daily GitHub Action (`.github/workflows/refresh-gtfs.yml`) rebuilds that index when the Open Toronto file changes. Scheduled workflows run from the default branch after this project is on `main`. You can also run the script yourself.

### Live predictions and CORS

`bustime.ttc.ca` does not send `Access-Control-Allow-Origin`, so a page on GitHub Pages cannot read the protobuf directly. The fix in this repo is a tiny proxy, not a public CORS scraper:

- `proxy/worker.mjs` — Cloudflare Worker
- `proxy/board.mjs` — fetches only `https://bustime.ttc.ca/gtfsrt/trips` and `/alerts`, caches them for 15 seconds, and returns JSON for the stop ids you ask for
- `GET /v1/board?stops=1019,1162`
- `GET /v1/health`

Deploy it on the Cloudflare Workers free tier:

```bash
npx wrangler deploy
```

Then set the worker origin in `js/config.js`:

```js
export const PROXY_ORIGIN = "https://busroute-ttc.<your-subdomain>.workers.dev";
```

Commit that one line and push. Until it is set, the page still shows **scheduled** times from the official timetable and labels them “Scheduled”. With the proxy connected, those rows switch to **Live** and alerts for the routes on screen appear.

The local dev server is the same proxy plus the static files, so live data works on your machine without Cloudflare:

```bash
python3 scripts/build_data.py   # optional; data/ is already built
node proxy/dev-server.mjs       # or: npm start
```

Open http://127.0.0.1:8787 . No `npm install` is required.

Address search uses [OpenStreetMap Nominatim](https://nominatim.openstreetmap.org/). The map uses Esri World Street Map tiles (sources include TomTom and OpenStreetMap).

## Attribution

Contains information licensed under the [Open Government Licence – Toronto](https://open.toronto.ca/open-data-licence/).

The same sentence is in the page footer. The timetable and the realtime feeds are City of Toronto / TTC open data. Map data is © OpenStreetMap contributors, © CARTO. Leaflet is included under its BSD-2-Clause license (`vendor/leaflet/LICENSE`).

## Tests

```bash
node --test
```

That checks the Toronto timetable math (including overnight trips), the GTFS-Realtime decoder, and that the Queen & Yonge demo pin has real stops and afternoon arrivals in the built index.
