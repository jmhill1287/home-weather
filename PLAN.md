# Home Weather App — Build Plan

A personal, mobile-first weather app for home monitoring and severe-weather prep: live radar, forecasts, SPC outlooks and tornado probabilities, NWS alerts, NOAA Weather Radio, and a "severe mode" that takes over when a warning hits home.

Written 2026-12-05. Every data source below was checked live that day.

**Update 2026-12-17:** the home screen becomes an everyday weather app and switches to severe weather during an event. Several forecasts are compared, and the radar gets a forecast loop. See §7 (Phases 8–12).

**Update 2026-12-18:** the classic radar (AtticRadar) is gone; see Phase 15. Sections 1 and 5 describe it as it was, and the files they name are in git history up to `accb8e5`.

## Decisions (2026-12-05)

| Topic | Decision |
|---|---|
| Hosting | **Docker on an Ubuntu home server**, reached over HTTPS through a Cloudflare Tunnel (set up outside this repo). Cloudflare hosting comes later (Phase 7). The server code is written so it can move there without a rewrite. |
| Severe alerts to phone | **Home Assistant critical notifications** |
| Places | **Home only** |
| Personal weather station | None. Use the nearest NWS observation station. |
| "Emergency weather stations" | **NOAA Weather Radio streams.** A battery NWR receiver is already at home as the offline backup. |

---

## 1. Where the app started (2026-12-05)

This repo is a fork of [SteepAtticStairs/AtticRadar](https://github.com/SteepAtticStairs/AtticRadar), plus your Dec 5 commits: Mapbox → MapLibre/OpenFreeMap (`patch.js`) and a `Dockerfile`.

### Worth keeping
- **Radar engine.** Client-side NEXRAD Level 2 and Level 3 parsing (`app/radar/libnexrad/`), velocity dealiasing (WASM), and WebGL rendering onto the map (`app/radar/plot/`). This is the hard part and it is already done.
- Storm tracks, TVS and mesocyclone plotting (`app/radar/libnexrad_helpers/level3/storm_tracks/`).
- Alert polygon handling, including zone-based alerts via bundled county/forecast zone shapes (`app/alerts/`).
- NOAA Weather Radio station list and stream links (`app/radio/data/`).
- Test fixtures in `data/`: the 2013 Moore tornado (`KTLX20130520_*`), tornado-emergency and PDS alert JSON, and a HIGH-risk outlook. These can drive a replay mode for testing severe mode on a calm day.

### Broken as of 2026-12-05 (all fixed in Phase 0)

| Problem | Effect | Fix |
|---|---|---|
| `corsproxy.io` returns **401 "A valid API key is required"** (`app/core/utils.js:9`) | Broke everything routed through `ut.phpProxy`: storm tracks/TVS/MDA and other latest Level 3 from NWS tgftp, radar status messages, METARs, NHC hurricanes, lightning, SPC outlook text | Own allowlisted proxy in `server/` (see §3). The fallback in the comments, allorigins, is also down (522). |
| SPC now ships **Conditional Intensity Group** areas ("CIG1"…) *inside* the tornado / wind / hail files, with a solid gray fill | The app drew them fully opaque: a gray blob hiding the probability contours under it | Split CIG features out and draw them as hatching (single, cross, dense cross for CIG1–3) with a dashed outline; popup lists both the probability and the CIG |
| `noaa-nexrad-level2` S3 bucket returns **403 Access Denied** (`app/radar/libnexrad/loaders_nexrad.js:53,55`) | Only the Level 2 auto-update path used it, and the current UI never reaches that path (Level 2 only arrives by file upload, which turns auto-update off). It matters for the new radar in Phase 3. | Changed to `unidata-nexrad-level2` (CORS ok, same key layout). Its newest file runs ~10–12 min behind real time, which is why the chunks feed is the Phase 3 stretch goal. |
| SPC **"significant" (hatched) layers frozen since 2026-03-03** (`sigtorn`, `sigwind`, `sighail` in `app/spc/urls.js`) | None in practice: they were commented out of the menu | Removed the dead URLs; CIG replaces them |
| MapLibre renamed CSS classes `mapboxgl-*` → `maplibregl-*` | Alert popup and custom control styles in `index.css` no longer applied | Renamed in `index.css` and `app/core/map/map.js` |

### Housekeeping (all but the last item done in Phase 0)
- `index.html:821-827` loads the **original author's Google Analytics tag** (`G-DFPY4VLRJR`), so your usage is reported to their account. Remove it.
- `CNAME` points at `atticradar.steepatticstairs.net`. Remove it.
- `index.html:979-980` loads `maplibre-gl@4` (floating major). Pin an exact version.
- `Dockerfile` reruns `patch.js` on source that is already patched. This is harmless but can be removed.
- **Code reuse:** the upstream README asks people to contact the author before reusing AtticRadar code in their own projects, and the repo has no LICENSE file. For a private personal app this is low stakes. Before publishing a public repo that contains the ported radar engine, message the author (contact details are in the upstream README).

---

## 2. What the app does (screens)

Mobile-first: bottom tab bar on phones, side rail on tablet and desktop, dark theme by default, large touch targets, safe-area insets for notched phones. Installable as a PWA (home-screen icon, full-screen, no browser chrome).

**Now** (home screen)
- Current conditions from the nearest NWS observation station (`api.weather.gov/stations/{id}/observations/latest`; no proxy needed)
- Active alerts for home, with the most severe pinned to the top
- **"Your risk today" card**: SPC Day 1 category, tornado / wind / hail % and CIG level *at your home* (point-in-polygon on the SPC GeoJSON), plus a Day 2–3 strip
- Next 12 hours (hourly) and 7-day forecast from NWS
- Hazardous Weather Outlook summary from your NWS office
- A freshness stamp on every card ("updated 2 min ago"), turning amber or red when stale

**Radar**
- Single-site NEXRAD at full resolution: reflectivity, velocity, storm-relative velocity, CC, ZDR, and other products (the existing engine)
- National and regional composite view for zoomed-out looks and fast loops
- Overlays: warning polygons, watches, MDs, storm tracks, TVS/MDA, lightning, local storm reports, home marker with range rings
- Loop with scrubber; auto-select the nearest radar to home

**Outlooks**
- SPC Convective Outlook Day 1–8, with switches for categorical, tornado, wind, hail, CIG, and probabilistic Day 4–8
- Active watches and Mesoscale Discussions, with full text
- Today's storm reports (SPC) and local storm reports (IEM)
- Fire weather outlooks (already wired in the current app)

**Alerts**
- List and detail of active alerts, plus a "home" filter
- Visual tiers: Tornado Emergency, PDS, and "considerable/destructive" damage tags get distinct styling
- Parsed impact tags from the CAP data: hazard, source (radar-indicated vs. observed), max hail and wind, tornado damage threat

**Radio**
- NOAA Weather Radio transmitters that cover home, with a streaming player where an online stream exists
- Works in the background on phones, so it can be left playing during an event

**Severe mode** (automatic)
- Triggers when home is inside a Tornado Warning, a destructive Severe Thunderstorm Warning, or a Flash Flood Emergency polygon
- Full-screen banner, warning text highlights, time remaining
- **Storm ETA**: the CAP `eventMotionDescription` gives storm position, direction, and speed. Project it to give "reaches home in ~N min" (clearly labeled as an estimate).
- Radar locked on home with fastest refresh. The screen stays awake (Wake Lock API).
- Shelter checklist: shoes, helmet, phone charged, battery radio on
- A lighter "watch mode" when home is in a watch, or in SPC Enhanced+ / tornado ≥10%: a prep checklist covering device charging, flashlights, radio batteries, and shelter clearance
- Opening a Home Assistant alert notification lands directly in severe mode (`https://<app>/#/severe`)

---

## 3. Architecture

```
 Phone / PC (installed PWA)
 ┌──────────────────────────────┐
 │ Vite + React + TypeScript    │
 │ MapLibre GL + radar engine   │──── direct (CORS ok) ───▶ api.weather.gov, spc.noaa.gov,
 │ service worker (offline)     │                           NEXRAD S3, IEM, Open-Meteo
 └──────────────┬───────────────┘
                │ HTTPS via Cloudflare Tunnel
                ▼
 Home machine (Docker Compose)
 ┌──────────────────────────────┐
 │ app server (Hono on Node)    │──── keyed forecasts ────▶ Pirate Weather, Google
 │  - serves the built PWA      │     + cache
 │  - /config.json: home        │
 └──────────────────────────────┘

 Home Assistant (already running)
 ┌──────────────────────────────┐
 │ NWS alerts for home          │──── critical notification ──▶ HA companion app
 │ automation by alert severity │     (bypasses Silent / DND)     (tap → app severe mode)
 └──────────────────────────────┘
```

**Main rule: the app keeps working if the home server is unreachable.** Most sources allow CORS, so the browser calls them directly. Once the PWA is installed, its service worker caches the app itself. During a home power or internet outage, a phone on cellular can still open the app and load radar (Level 3 and Level 2 straight from S3), alerts, outlooks, and forecasts. Only the keyed forecasts drop out. This is also why Phase 7 (Cloudflare) is worth doing.

**Home server**
- One Docker Compose service, replacing `http-server` in the current `Dockerfile`.
- Built on **[Hono](https://hono.dev)**, which runs on both Node and Cloudflare Workers. The API code written for Docker now can move to a Worker in Phase 7 without a rewrite.
- There was a `/proxy` for feeds without CORS headers, limited to an allowlist. Only the classic radar used it, so it went too (Phase 15). METARs, hurricanes, lightning and tgftp would need one again.

**HTTPS is required, not optional.** Service workers (offline support and home-screen install), the Wake Lock API, and geolocation only work over HTTPS. A phone opening `http://192.168.x.x:3333` gets none of them. Done with a **Cloudflare Tunnel** pointed at the server's port: a real certificate, the same address on Wi-Fi and cellular, and no open router ports. If the tunnel's hostname is public, put Cloudflare Access in front of it, since `/config.json` hands out the home location. `localhost` on the PC counts as secure, so desktop development needs no setup.

**Severe alerts (Home Assistant)**
- HA does the alerting itself, rather than the app server telling HA. HA is already running, and alerting then still works if the app server is down.
- Source: the NWS Alerts integration (HACS), or a plain REST sensor on `api.weather.gov/alerts/active?point=<home>`. Pick one after looking at your HA setup.
- Automation tiers:
  - **Critical** (sounds in Silent/Focus): Tornado Warning, Tornado Emergency, PDS, destructive Severe Thunderstorm Warning, Flash Flood Emergency
  - **Normal:** Tornado/Severe Thunderstorm Watch, Severe Thunderstorm Warning, Flash Flood Warning
  - **Morning summary:** SPC Day 1 at Slight or higher for home
- Critical notifications on iOS use `push: sound: critical: 1`; Android uses the `alarm_stream` channel. Which one depends on your phone.
- The notification's tap action opens `https://<app>/#/severe`.

**Frontend stack**
- Vite + React + TypeScript
- MapLibre GL JS, pinned to an exact version
- TanStack Query for polling, caching, and per-source refresh intervals
- `vite-plugin-pwa` (Workbox) for install and offline support. The last-known data goes to IndexedDB.
- Radar engine ported from `app/radar/` into a TypeScript module that decodes in a Web Worker and renders through a MapLibre custom WebGL layer. The parsers are mostly self-contained. The coupling to jQuery and globals (`$('#dataDiv').data(...)`, `window.atticData`) gets replaced with plain function inputs and outputs.

**Repo layout**
```
home-weather/
  web/                 the PWA (its design rules are in web/DESIGN.md)
    src/screens/       one file per screen
    src/components/    the cards and charts on them
    src/data/          one typed client per source (nws, spc, iem, forecast/, ...)
    src/radar/         NEXRAD decoders, worker, WebGL layer, forecast radar
    src/map/           the shared MapLibre map
  server/              Hono app: static hosting, /config.json, /api/forecast (Node now, Workers later)
  docker-compose.yml
  PLAN.md
```

**Configuration:** the home location lives in a git-ignored `.env` (`HOME_LAT`, `HOME_LON`, `HOME_NAME`; see `.env.example`). The server hands it to every device at `/config.json`, and each device remembers it for offline use. Without it, each device picks its own home. It never goes in committed files.

---

## 4. Data sources (checked 2026-12-05)

| Feature | Source | Browser-direct? |
|---|---|---|
| Alerts (authoritative) | `api.weather.gov/alerts/active?point=lat,lon` | ✅ |
| Alert polygons incl. zone-based | `realearth.ssec.wisc.edu/api/shapes?products=NWS-Alerts-All` (used by current app) | ✅ |
| Forecast, hourly, HWO, AFD | `api.weather.gov/points/…` → `gridpoints/…/forecast`, `/products/types/HWO/locations/{WFO}` | ✅ |
| Current conditions | `api.weather.gov/stations/{id}/observations/latest` (station list from `points/…`) | ✅ |
| SPC outlooks Day 1–8, tornado %, CIG | `spc.noaa.gov/products/outlook/day*otlk_*.lyr.geojson`, `…/exper/day4-8/day*prob.lyr.geojson` | ✅ |
| Watches / MDs | `spc.noaa.gov/products/watch/ActiveWW.kmz`, `…/md/ActiveMD.kmz` | ✅ |
| Today's storm reports | `spc.noaa.gov/climo/reports/today.csv` | ✅ |
| Local storm reports | `mesonet.agron.iastate.edu/geojson/lsr.geojson?hours=N` | ✅ |
| NEXRAD Level 2 (full volumes) | `unidata-nexrad-level2.s3.amazonaws.com` | ✅ (the old `noaa-nexrad-level2` bucket returns 403) |
| NEXRAD Level 2 real-time chunks | `unidata-nexrad-level2-chunks.s3.amazonaws.com` | ✅ |
| NEXRAD Level 3 (listing + files) | `unidata-nexrad-level3.s3.amazonaws.com` | ✅ |
| Latest Level 3 straight from NWS | `tgftp.nws.noaa.gov/SL.us008001/DF.of/DC.radar/…/sn.last` | ❌ → proxy |
| Composite and single-site radar tiles | IEM `cache/tile.py/1.0.0/nexrad-n0q-900913/…`, `…/ridge::{RADAR}-{PROD}-0/…` | ✅ |
| METARs | `aviationweather.gov/api/data/metar` | ❌ → proxy |
| Hurricanes | `nhc.noaa.gov/CurrentStorms.json` | ❌ → proxy |
| Lightning | Blitzortung placefile via saratoga-weather.org (current app) | ❌ → proxy |
| NOAA Weather Radio audio | wxradio.org / Broadcastify stream URLs | ✅ (`<audio>` needs no CORS) |
| Model fields (CAPE, shear) — optional | `api.open-meteo.com` | ✅ |

**Suggested refresh rates** (normal → severe mode): alerts 2 min → 30 s · radar 60 s → 15 s (chunks ~5 s) · LSRs 5 min → 2 min · SPC outlooks/watches/MDs 10 min → 2 min · forecast 30 min.

---

## 5. Phases

Each phase ends with something you can use.

### Phase 0: Get the current radar working again (small; do first)
- [x] Switch the Level 2 bucket to `unidata-nexrad-level2`
- [x] Draw SPC CIG areas as hatching instead of an opaque gray fill; drop the frozen significant-layer URLs
- [x] Remove the upstream GA tag and `CNAME`; pin MapLibre to 4.7.1; rename `mapboxgl-*` CSS classes
- [x] Add `server/` (Hono on Node) with the allowlisted `/proxy` and static hosting. Point `ut.phpProxy` at it. Replace `http-server` in the `Dockerfile` (now Node 24, non-root, health check), and add `docker-compose.yml`.
- [x] SPC GeoJSON is fetched directly (it allows CORS), not through the proxy
- **Done when:** `docker compose up` on the PC serves the app, and latest L2, latest L3, METARs, lightning, and NHC all load.

### Phase 1: New app shell and the "Now" screen
- [x] Scaffold `web/` (Vite 8, React 19, TypeScript, PWA, tab bar on phones / side rail on desktop, dark theme), served by `server/` at `/`; the classic radar moved to `/classic/`
- [x] Settings: home location (device GPS, town/ZIP search via Open-Meteo, or typed coordinates; stored on device) and units
- [x] Typed data clients for NWS points, observations, forecast, alerts, and office text
- [x] "Now" screen: alert status band, current conditions, hourly and 7-day forecast, freshness stamps on every section
- [x] Pulled forward from Phase 2: the "Your risk today" SPC card (category meter, tornado/wind/hail %, CIG, days 2–3)
- [x] Dev-only replay of the 2023 Selma tornado emergency (`#/?demo=alerts`) to check the warning state
- [x] Home set once on the server (`.env`), so every device opens on it; "Other places" looks at somewhere else (search, device location, recent places) with a "Back to home" bar on every screen that also shows any warning at home. Looking elsewhere is never saved, so the app always reopens on home.
- [x] HTTPS through a Cloudflare Tunnel to the home server, and the app installed on the phone's home screen (instead of Tailscale)
- [ ] Confirm the offline service worker registers in real Chrome / on the phone (the editor's built-in browser blocks service workers, so it couldn't be checked there)
- **Done when:** you can open it from your home screen, on Wi-Fi or cellular, and see today's weather and alerts for home.

Notes from building it:
- Only 41 of ~120 NWS offices still publish a Hazardous Weather Outlook through the API. The office-text section uses the HWO when there is one and falls back to the Area Forecast Discussion's key messages.
- Plain CSS with design tokens instead of Tailwind. The design rules live in `web/DESIGN.md`.

### Phase 2: Outlooks and alerts
- [x] SPC client: Day 1–8 layers, CIG, watches/MDs (KMZ unzipped in the browser with `fflate`; text from SPC's HTML pages)
- [x] "Your risk today" point query and card (done in Phase 1)
- [x] Map foundation (`web/src/map/`): MapLibre 6 with OpenFreeMap's dark style recolored to the app palette, home marker, tap-to-list everything under the finger
- [x] Outlook tab: "week at a glance" day strip (home's risk for each day in SPC colors), hazard picker, official SPC fills and legend, CIG hatching, at-home sentence
- [x] Watches and mesoscale discussions on the map and in a list, with SPC's text, watch chance and PDS flag
- [x] Storm reports from the last 24 hours (IEM local storm reports: tornado, wind, hail in SPC colors)
- [x] Alerts tab: warnings map (storm-based warnings nationwide plus SPC watch outlines), lists for home, warnings within 100 miles, and the rest of the state; "Show on map"; alert count badge on the tab
- **Done when:** you can answer "what's my tornado risk today and what's active right now" in two taps.

Notes from building it:
- SPC's Day 4–8 product was last issued Dec 2 when this was built (SPC's own page says so). The app drops Day 4–8 days that are expired or overlap Days 1–3, and the freshness stamp turns red on stale issues.
- MapLibre's `load` event waits for every tile; the map sets up on `style.load` instead.
- Zone-based alerts (watches, advisories) are listed but not drawn; drawing them needs NWS zone shapes (the classic app bundles these in `app/alerts/zones/`).

### Phase 3a: Everyday radar (done)
- [x] National mosaic from IEM tiles with a 30-minute loop and real valid times
- [x] Single-site Level 3 radar in `web/src/radar/`: super-res reflectivity (153) and velocity (154), plus the older 94 / 99. Fetch and decode in a Web Worker; draw with a MapLibre custom WebGL layer.
- [x] Own bzip2 decoder (`bzip2.ts`, CRC-checked; byte-identical to Python's on test files). The npm `bz2` package mis-decodes the first byte of these files; `seek-bzip` needs Node's Buffer.
- [x] One triangle strip per scan with flat shading: about 3–5 MB per scan on a busy day, 10 MB for Hurricane Ian
- [x] Warnings, watches, home marker and 50 / 100 mile range rings over the radar
- [x] Radar screen: site picker (6 nearest radars to home), product picker, loop timeline with notches at real scan times, play / pause, tap to read dBZ or velocity in your units, scan age that turns amber and red
- [x] Tested on live scans and 10 saved files (Moore 2013, Harvey 2017, Ian 2022, and others)
- **Done when:** the Radar tab is the one you open day to day. The classic radar stays linked for Level 2 and dual-pol.

### Phase 3b: Full radar engine
Part 1, from Level 3 (done):
- [x] Dual-pol: correlation coefficient (161), differential reflectivity (159), specific differential phase (163), with their own color scales; CC calls out low values as possible debris
- [x] Tilt picker for the four lowest tilts the archive carries (N0–N3). Tilts are labeled by number and the real angle is shown, because it varies by scan pattern (one radar's second Level 3 tilt was 1.3°, not 0.9°).
- [x] Storm tracks (58): each cell's ID, past track and 15-minute forecast points. Tapping a cell gives its motion and, if its forecast track passes within 10 miles of home, roughly when (labeled as an estimate).
- [x] Tornado vortex signatures as red triangles and mesocyclones (141) as yellow circles, matched to the scan on screen. The signatures came from product 61 until Phase 18.
- [x] Checked against the Apr 19, 2023 Oklahoma outbreak files: storm E3's track passes 1.5 km from Shawnee 10 minutes after the 8:55 PM scan, matching when the Shawnee tornado hit

Part 2, Level 2 and real time:
- [x] Level 2 decoder (`web/src/radar/level2.ts`): message 31 radials, REF / VEL / RHO / ZDR, 16-bit ZDR squeezed to 8 bits. Decodes saved volumes (Harvey 2017, Ian 2022, D.C. 2022).
- [x] Real-time lowest tilt from the chunks bucket (`live.ts`, in the worker): newest volume with the 999 → 1 wrap, fetches only new chunks, stops once the lowest reflectivity and velocity sweeps are complete (~1.2 MB per volume). Appears as the newest loop notch (a ring) when it's newer than Level 3, tagged "Live, Level 2".
- [x] Watch the live notch appear in the browser between a new volume starting and its Level 3 file arriving (seen 2026-12-23: KEOX reflectivity, 113 s ahead of Level 3)
- Since 2026-12-23 the live sweep is for reflectivity, CC and ZDR only, not velocity; see Phase 17.

Not planned (decided 2026-12-05; storm-relative velocity was on this list until Phase 17): full Level 2 volumes (every tilt), velocity dealiasing, hydrometeor classification and hurricane-size memory work. They help someone reading storm structure; for getting ready at home, NWS warnings, storm tracks, tornado signatures and correlation coefficient already cover it. They're in the Phase 6 backlog. The classic radar is still served at `/classic/` for anything else; its link in the Radar panel was removed on Dec 17 at the owner's request.

### Phase 4: Home Assistant alerts (done, except the optional morning summary)
Set up in Home Assistant (reviewed 2026-12-05, changed 2026-12-17 with your OK):
- [x] HACS NWS Alerts integration watching home by GPS
- [x] "NWS CRITICAL WARNING" (was "NWS TORNADO WARNING"; entity ID unchanged): critical phone push (sounds in Silent mode) for each new Tornado Warning, Extreme Wind Warning, Flash Flood Emergency and destructive Severe Thunderstorm Warning, deduped by alert ID, queued
- [x] The title says which: Tornado Emergency, PDS Tornado Warning, Tornado Warning, Flash Flood Emergency, Extreme Wind Warning or Destructive Severe Thunderstorm Warning. With several at once, the title names the worst and the message lists each.
- [x] Emergencies, PDS and destructive storms match NWS's wording ("TORNADO EMERGENCY", "PARTICULARLY DANGEROUS SITUATION", "FLASH FLOOD EMERGENCY", "DESTRUCTIVE STORM") in the headline and description, because the integration passes no damage-threat fields. The app itself reads the threat tags.
- [x] "NWS Severe Weather Alert": normal push for Severe Thunderstorm and Flash Flood Warnings and Tornado, Severe Thunderstorm, Flash Flood and Flood Watches, deduped, queued. It leaves out the flash flood emergencies and destructive storms that now go critical, so one warning never sends two pushes. A PDS watch is labeled as one.
- [x] "Until" is when the hazard ends (`Ends`, falling back to `Expires`), with the weekday when it isn't today: "Until Sun 6:00 PM"
- [x] Tapping a critical push opens this app's severe mode (`#/severe`); a normal push opens the Now screen. Both open in Safari: an iPhone link can't open an installed web app.
- [x] Checked only by rendering the templates in HA against sample alerts. No test notification was sent, and none should be: a critical alert would frighten the household.
- [ ] Optional: morning summary when SPC has home at Slight or higher. Needs an SPC outlook sensor in HA first.
- **Done when:** the worst alerts all sound in Silent mode and say what they are at a glance (done).

### Phase 5: Severe mode and resilience
- [x] Severe mode (`#/severe`): opens by itself once per warning when home is in a Tornado Warning (any), a destructive Severe Thunderstorm Warning, an Extreme Wind Warning or a Flash Flood Emergency. Shows the warning in its NWS color, time left, the storm's arrival, NWS's "What to do", a shelter checklist (tornado, wind or flood) and other alerts for home. After it's closed, a bar in the warning's color stays on every screen.
- [x] Watch mode: a "Be ready" card with a prep checklist on the Now screen when home is in a Tornado or Severe Thunderstorm Watch, or SPC has home at Enhanced+ or 10%+ tornado today. Checklist ticks are kept per warning / per day on the device.
- [x] Storm ETA from `eventMotionDescription`: straight-line projection of the cell (or line segment) to its closest point to home: "Reaches home around 8:00 PM" or "Closest around 8:00 PM, about 5 miles to the south". Checked against live tornado warnings on 2026-12-05 (matched the warning text's own timing).
- [x] Wake Lock while severe mode is open (says so when the browser can't); alerts every 30 s during a watch or warning (1 min otherwise); radar scans every 30 s and the live feed every 15 s during a warning
- [x] **Practice mode** (Settings > Practice) instead of a Moore replay: the real Jan 12, 2023 Selma tornado emergency, moved so the storm starts 7 miles from home heading for it (about 8 minutes out), labeled "Practice" everywhere, device only, ends after 45 minutes. Its polygon shows on the radar and alerts maps. No saved NWS alert text exists for Moore 2013, and radar replay isn't included.
- [ ] Offline: app shell cached; last-known alerts, radar frame, and outlook shown with a clear STALE banner
- [ ] Graceful degradation when the home server is unreachable: hide or flag the proxied layers, keep everything direct
- [ ] Low-bandwidth mode: text-only alerts and a single radar frame, for when cell networks are overloaded
- **Done when:** a practice warning runs severe mode end to end (done), and the app still works on cellular with the home server stopped.

### Phase 5b: Weather radio (done)
- [x] Radio tab: the NOAA Weather Radio transmitters that broadcast to home's county, from NWS's live county coverage list (`weather.gov/source/nwr/JS/CCL.js`, fetched once a day). Frequency first, then the site, distance, which part of the county it reaches, the NWS office, and any outage NWS lists. Ordered by rough signal strength (power over distance squared).
- [x] "Setting up a battery radio": the frequency to tune to and home's SAME county code
- [x] Live streams from wxradio.org's Icecast status list (checked every 5 minutes). Listen on any transmitter that streams; if none of home's do, the three nearest online streams within 150 miles.
- [x] One player for the whole app: keeps playing across screens, a bar with Stop above the tabs, lock-screen controls (Media Session), reconnects after drops (fails after ~7 s if a stream never connects). Audio only ever starts from a tap.
- [x] Severe mode links to it
- Not checked yet: playback with the phone locked in the installed app

### Phase 6: Backlog
- Full Level 2 radar, dealiasing, hydrometeor classification (moved from Phase 3b). Storm-relative velocity was here too; it's done, see Phase 17.
- Mesoanalysis images (SPC meso page: CAPE, shear, STP)
- Hurricane tracks and cones (port of the existing module)
- HA extras: flash lights or announce on speakers for a Tornado Warning; a weather card on your HA dashboard
- Personal weather station, if you get one (the existing code already reads WeatherFlow Tempest)
- More saved places (work, family)
- Tides (already in the current app, if relevant)

### Phase 7: Explore Cloudflare
- [ ] Deploy the same Hono server to a Cloudflare Worker, and the PWA to Cloudflare Pages
- [ ] Compare with the home setup: works during a home outage, latency, free-tier limits
- [ ] Decide: move fully, or keep home as primary with Cloudflare as a fallback address
- Note: HA alerts still depend on home power. WEA and your battery radio cover that gap.

---

## 6. Safety and resilience notes

- This app adds to official warnings; it does not replace them. Keep **Wireless Emergency Alerts** on. Your **battery NOAA Weather Radio** is the backup that works when the power and internet are both out; the app and Home Assistant cannot.
- While everything is hosted at home, a home power outage takes down HA's critical alerts and the app server. The installed PWA on cellular still covers radar, alerts, and outlooks (see §3).
- Every panel says so when its data is old, and stays quiet while it's current. Stale data that looks current is the main way a personal weather app can mislead you.
- Put the router, modem, and the home server (and the HA host) on a small UPS. Most home-internet outages during storms are power-related.
- Use the NWS's own text for warnings. The app only highlights it; it never rewrites it.
- Forecasts from other providers (§7) are for everyday weather only. Warnings, watches, and severe mode still come only from the NWS and SPC.

---

## 7. Update: everyday weather first (planned 2026-12-17)

The home screen becomes an everyday weather app, like Apple Weather or Carrot: right now, today, the next hours, and the next 10 days. When severe weather is happening at home, it switches back to severe weather information on its own. Several forecast providers are compared side by side, and the radar gets a forecast loop for the next several hours. All severe features stay: severe mode, watch mode, the risk ladder, the Outlook, Alerts, and Radio tabs, practice mode, and the Home Assistant links.

| You asked for | Where it's planned |
|---|---|
| 1. An everyday weather home screen | Phase 9 (built on Phase 8) |
| 2. Severe weather layout during an event | Phase 10 |
| 3. The unexplained bars under the forecast | Phase 9, "The 10-day bars" |
| 4. Compare forecasts from several free providers | Phase 8 (data) and Phase 11 (screens) |
| 5. Forecast radar for the next several hours | Phase 12 |

### What the review found

- **The Now screen is built around severe weather.** Top to bottom it shows the alert band, the "Be ready" card, conditions and the SPC risk ladder, then a 12-hour strip, 7 days, and the forecast office text. That follows `web/DESIGN.md` rule 2 ("state first, numbers second"), which lists "giant temperature as the first thing on screen" under *Tried and rejected*. This update reverses that choice on calm days only.
- **The bars are temperature range bars** (`daily__bar` in `web/src/components/Forecasts.tsx`). Each full bar spans the week's coldest low to its warmest high. The bright part is that day's low to high. Nothing on screen says so. Below 420 px wide (most phones) the bar drops to its own line under the forecast text, so it looks like an underline.
- **All forecast data comes from NWS.** There are no weather icons, UV, sunrise or sunset times, rain or snow amounts, or days past 7, and the hourly strip covers 12 hours.
- **Severe logic is already in one place.** `useHomeSevere()` (`web/src/lib/severe.ts`) returns `shelter` (a warning that opens severe mode) and `ready` (a watch, or SPC Enhanced+ / 10%+ tornado). The home screen's layout can be driven by the same hook.
- **The radar loop only covers the past.** The mosaic is IEM tiles for the last 30 minutes, and the scrubber has no notion of future frames.
- **The server holds no secrets yet.** `/proxy` is an allowlist for feeds without CORS. `.env` holds only the home location.

### Forecast providers (checked 2026-12-17)

| Provider | Cost and limit | Key | Called from | What it adds | Plan |
|---|---|---|---|---|---|
| NWS (api.weather.gov) | Free | None | Browser (CORS ok) | Forecaster-edited forecast. Gridpoint data adds rain and snow amounts, sky cover, and thunder chance. | Keep. Add gridpoint data. |
| [Open-Meteo](https://open-meteo.com) | Free for non-commercial use, under 10,000 calls/day | None | Browser (CORS ok) | Several raw models in one call (checked: NBM, HRRR, GFS, ECMWF, ICON, GEM). Also 15-minute precipitation, UV, sunrise and sunset, 16 days, and air quality. | Main source for everyday details and for the comparison |
| [Pirate Weather](https://pirateweather.net) | 10,000 calls/month free (more with a donation) | Free key | Server (the key must not reach the browser) | Its own blend, minute-by-minute rain for the next hour | Add |
| [Google Weather API](https://developers.google.com/maps/documentation/weather/overview) | 10,000 calls/month free for current, hourly (up to 240 h), daily (up to 10 days), and alerts. The minute forecast and map tiles are a separate "Pro" SKU with 5,000 free. Billing must be enabled on the Cloud project. | Key | Server | An independent forecast, not built from the same US models | Add, with a quota cap on the key so it can never bill |
| [MET Norway](https://api.met.no) | Free, CC BY 4.0. Requires an identifying User-Agent and honoring `Expires`. | None | Server | In the US it's ECMWF-based, so it mostly repeats Open-Meteo's ECMWF | Optional, off by default |

Not included: Apple WeatherKit (needs the $99/year developer program), OpenWeatherMap One Call 3.0 (1,000 free calls/day, but a card on file is required), and Tomorrow.io (500 free calls/day; possible later).

**Providers are not independent.** NWS starts from NBM. MET Norway is ECMWF in the US. Pirate Weather blends GFS, HRRR, NBM, and ECMWF. A plain average of providers would count the same model several times, so the comparison counts each underlying model once (decision 3).

### Forecast radar sources (checked 2026-12-17)

| Source | Result |
|---|---|
| **IEM HRRR simulated reflectivity tiles** (`hrrr::REFD-F{minute}-{run}`; `REFP` adds rain, snow, and ice colors) | **Use.** Free, no key, CORS ok, 15-minute frames out to 18 hours, same tile style as the current mosaic. On Dec 17 at 7:14 AM Central, IEM's newest run was from 4:00 AM, so the useful range was about the next 14 hours. |
| RainViewer nowcast | Gone. Removed from the free API on Jan 1, 2026; its `nowcast` list comes back empty. |
| Google weather map tiles | No. Pro SKU, and each tile is a billable call. A 6-hour loop on a phone loads a few hundred tiles, so the free 5,000 would last about a dozen loops a month. |
| Tomorrow.io map tiles | No. Each tile counts against 500 calls/day. |

HRRR is due to be replaced by RRFS, and IEM's layer names may change when it is. Keep the tile URL logic in one function in `web/src/radar/source.ts`.

### Decisions (made 2026-12-17: the recommended option for all five)

| # | Question | Decided | Not chosen |
|---|---|---|---|
| 1 | What switches the home screen to the severe layout? | A Tornado, Severe Thunderstorm, Flash Flood, or Extreme Wind **warning**, or a Tornado or Severe Thunderstorm **watch**, for home. A practice warning counts too. SPC Enhanced+ days with no watch keep the everyday layout, with the "Be ready" card on top. | Also switch on SPC Enhanced+ days, or for warnings within 25 miles of home |
| 2 | Colors on the 10-day bars | A temperature color ramp, stated in DESIGN.md as an exception to rule 1 (temperature colors are a weather convention too) | Stay gray and add a labeled scale |
| 3 | What counts in the comparison | One vote each: NWS, Google, Pirate Weather, and Open-Meteo's ECMWF, GFS, ICON, GEM. HRRR counts for its first 18 hours. NBM is shown but not counted, since NWS starts from it. MET Norway is off. | Count every provider equally |
| 4 | Keyed providers when looking at another place | Home only (cached on the server). Other places use NWS and Open-Meteo. | Every place, which uses more of the free calls |
| 5 | Weather icons | One-color line icons in the app's gray and white (rule 1) | Colored icons, like Apple's |

### Phase 8: Forecast sources (foundation for 9 and 11) (done)
- [x] `web/src/data/forecast/types.ts`: one shape for every source (current, hourly, daily, next-hour rain) in SI units. `conditions.ts` maps NWS icon codes, WMO codes (Open-Meteo), Pirate Weather icons and Google condition types onto one list of 15 conditions; hours carry day or night.
- [x] Days mean the same thing from every source: the high is 7 AM–7 PM, the low is the night *after* (NWS's "high today, low tonight"), and chances and totals run 7 AM to 7 AM. Sources that only give hours go through `daysFromHours` (`days.ts`). Google's days already run 7 AM to 7 AM; Pirate Weather's `temperatureHigh` / `temperatureLow` use 6–6, which is close enough.
- [x] Adapters:
  - `nws.ts`: days from the 12-hour forecast (with NWS's text), hours from the hourly forecast, and rain, snow and ice amounts, gusts and sky cover from the gridpoint layers
  - `openMeteo.ts`: one call for six models (ECMWF, GFS, ICON, GEM, HRRR, NBM), and one for Open-Meteo's blend (current conditions, UV, sunrise and sunset, 15-minute rain, 16 days)
  - `pirate.ts` and `google.ts`: through the home server (`keyed.ts`)
- [x] Server: `GET /api/forecast/<source>` in `server/src/forecasts.js`. Built for Cloudflare Workers too (web-standard APIs only).
  - Looks up home only (from `.env`), so the URL takes no coordinates and can't be used for anywhere else. Coordinates are rounded to 2 decimals.
  - Keys come from `.env` (`PIRATE_WEATHER_KEY`, `GOOGLE_WEATHER_KEY`) and never reach the browser or the logs
  - One cache for every device: Pirate Weather 15 minutes, Google 30 minutes. Requests that arrive together share one upstream call.
  - On a failed refresh it serves the last forecast marked `stale` and waits 5 minutes before trying again (an hour after a rejected key)
  - Monthly ceiling of 9,000 calls per source, under the 10,000 free. At normal refresh rates it can't be reached; it guards against a failure loop.
  - `GET /api/forecast` reports each source's calls this month, for Settings (Phase 11)
- [x] `/config.json` lists the keyed sources that are set up (`forecastSources`); each device remembers the list for offline use
- [x] `.env.example` and `docker-compose.yml` have both keys (blank = off), with the Google key restriction, quota and budget-alert steps
- [x] `consensus.ts`: for each hour and day, the median, low-to-high spread and number of sources; the condition is the most common one. Sources turned off, or more than 6 hours old, drop out, and the result says which and why. HRRR counts for its first 18 hours and not for days.
- [x] `useForecastSources(place)` in `web/src/data/queries.ts` gathers every source for a place, ready for Phases 9 and 11. Nothing on screen uses it yet.
- [x] Tests: `npm test` in `web/` (Vitest, 86 tests on saved NWS and Open-Meteo responses, hand-built Pirate Weather and Google ones checked against live responses, and the consensus math) and `npm test` in `server/` (12 tests on the cache, ceiling, errors and key handling). `npm run test:live` in `web/` checks the real NWS and Open-Meteo APIs.
- Call budget: Pirate Weather, one call every 15 minutes, about 2,900 a month of the 10,000. Google, 4 calls every 30 minutes, about 5,800 a month of the 10,000. NWS and Open-Meteo limits don't matter at this volume.
- **Done when:** every configured source for home comes back in one shape (checked live for all of them, Pirate Weather and Google with real keys on Dec 17), and the app still works with no keys set (checked: the server reports no keyed sources and the app carries on).

Notes from building it:
- Open-Meteo's `gfs_seamless` starts with HRRR's numbers, so GFS is `gfs_global`. Otherwise HRRR would be counted twice.
- Each Open-Meteo model's rain chance comes from that model's own ensemble, except HRRR's, which is copied from NBM. HRRR's is dropped.
- First live comparison (Norman, Dec 17): highs for the next 4 days within 2–4 °F across NWS and four models. Lows spread wider (up to 14 °F), as raw models often do on clear nights.
- Google does give a snow amount: `snowQpf` is the snow itself (depth), while `qpf` is all precipitation as melted water. Its day halves and hours both have it.
- Not built: MET Norway. In the US it's ECMWF, which is already here. It can be added the same way as Pirate Weather if wanted.
- Checked with real keys for home (Dec 17): both came back in the expected shape, and their highs were within a few degrees of NWS and the models. Fixed along the way:
  - Pirate Weather's hourly `liquidAccumulation` is rounded to 0.01 inch and lags; an hour's rain is now its rate (mm/h). The day totals match the rates added up.
  - Pirate Weather icons like `drizzle` and `breezy` have no `-day`/`-night`, so those hours take day or night from the sun times. Freezing-rain icons read as a wintry mix.
  - Pirate Weather's daily icon picks wind over light rain (a 64% rain day came back "breezy"), so its days now take their sky from their hours, like the models.
  - NWS split icons like `fog/sct` ("patchy fog, then partly sunny") read as fog for the whole day. Now rain or snow in either half wins, and otherwise it's how the period ends.
- The test fixtures for Pirate Weather and Google stay hand-built (matched to the live field names and units), since the live responses were for home.

### Phase 9: Everyday home screen (items 1 and 3) (done)
On a calm day, the Now screen shows, top to bottom:
1. Place, clock, and a slim alert line ("No alerts for home · checked just now"). The alert state is still the first thing on screen; it's just small when nothing is wrong. "Alerts unavailable" and any alert stay big.
2. **Now:** a big temperature (the nearest station's, or Open-Meteo's estimate when no station has reported), the sky with its icon, today's high and low, feels-like, and a one-line summary written from the hourly data ("Rain likely after 3 PM. Colder tomorrow.")
3. **Next hour:** shown only when rain or snow is due within 2 hours. Minute by minute from Pirate Weather (home only), or Open-Meteo's 15-minute steps for 2 hours, with NWS's light / moderate / heavy rates marked.
4. **Hourly:** 48 hours in a strip that scrolls, with an icon, temperature, rain chance, sunrise and sunset slotted in, and the weekday at midnight
5. **10 days:** icon with rain chance, low, range bar, high. Tapping a day shows NWS's text, its rain, snow, UV and sun times, and its hours.
6. **Severe storms:** one line on quiet days ("No severe storms expected today", linked to Outlook, plus the next Marginal+ day if there is one). It becomes the risk ladder at Marginal, and moves up under Now at Slight+.
7. **Details:** tiles for wind and gusts, UV, humidity and dew point, the next sunrise or sunset, pressure with its 3-hour trend (from the station's recent observations), visibility, rain and snow for the next 24 hours, and air quality (Open-Meteo's US AQI, in the EPA's colors)
8. **Forecasts compared** (Phase 11)
9. **Forecaster's notes** (HWO or AFD): its summary, with "Read the full …"

On wide screens the forecast (1–5) is the left column and 6, 7 and 9 are the right.

The 10-day bars (item 3):
- [x] Keep the low, bar, and high on one line at every width. The sky text moves into the icon's label.
- [x] Add a dot for the current temperature on today's bar
- [x] Color the bright part by temperature (decision 2)
- [x] Caption the list once: "Bars show each day's low to high, on the scale of the whole 10 days"

Also:
- [x] A weather icon set mapped from the shared condition list: Lucide's line icons (ISC license) in the text color, `components/WxIcon.tsx`
- [x] A day with both rain and snow is a wintry mix (`wetter` in `conditions.ts`); heavy snow still reads as heavy snow, and storms win over both
- [x] Use NWS's forecast where it has one. UV, sunrise and sunset, anything NWS leaves empty, and days 8–10 come from Open-Meteo (`data/forecast/everyday.ts`). Every section keeps its freshness stamp and names its source.
- [x] DESIGN.md: rule 2 is now "state first when it matters"; the temperature ramp is written in as rule 1's one exception; the calm Now screen is described. The screen modes come with Phase 10.
- **Done when:** on a calm day the first screenful answers "what's it like now, today, and this week?", and no severe feature has been lost. (Checked on a phone-sized and a desktop screen with home's live data. With the demo alerts, the alert band and the severe bar still show, and severe mode still opens on its own. The demo flag lives in the URL's hash, so severe mode drops it once it opens; that was already so.)

Notes from building it:
- Open-Meteo's blend showed heavy snow on day 8 while giving it a 10% chance: the icon comes from one model run, the chance from its ensemble. Hours under 20% now count as cloudy when a day's sky is built from hours.
- NWS's forecast covers 7 days, so days 8–10 are always Open-Meteo's, and the stamp under the list says so.
- The 12-hour strip's wind column is gone; wind is in the details tiles and in each day's text.

### Phase 10: The home screen follows the weather (item 2) (done)
- [x] `web/src/lib/homeMode.ts` turns home's alerts and today's SPC risk into one of three modes:
  - **calm:** nothing in effect
  - **heads-up:** an advisory, or a watch or warning that isn't for severe storms (Wind Advisory, Winter Storm Warning, Heat Advisory, Flood Watch), or SPC Marginal+ today. Everyday layout, with the alert card in its NWS color, or the "Be ready" card, on top.
  - **severe:** as chosen in decision 1. Alerts NWS still lists after their end time don't count.
- [x] Severe layout on Now:
  1. The status band in the warning's color, with time left and the storm's arrival (shared with severe mode, `components/StormEta.tsx`)
  2. "Open severe mode", edged in the warning's color, when there's a warning to shelter from. During a watch, the "Be ready" card instead.
  3. A small radar card (`components/RadarCard.tsx`): the newest mosaic, with warnings and watches around home. Tapping it opens Radar. It loads on its own, so calm days don't load MapLibre.
  4. The risk ladder
  5. Warnings within 50 miles (`components/NearbyWarnings.tsx`)
  6. The HWO (or the AFD where the office doesn't publish one)
  7. A compact weather strip (now and the next 12 hours), with 10 days and details folded below
- [x] A switch under the band ("Severe weather" / "Everyday weather"), remembered until the event ends. A new watch or warning for home brings the severe layout back.
- [x] When the last watch or warning ends, switch back by itself and say so ("Tornado Watch ended at 9:00 PM.", or "Practice ended at …"). The note stays 3 hours, or until OK.
- [x] No changes to: severe mode (`#/severe`), the warning bar on every screen, Wake Lock, faster polling, Home Assistant links
- [x] Check it with Settings > Practice and with `#/?demo=alerts`
- **Done when:** a practice warning switches Now to the severe layout without a tap, and it returns to everyday weather by itself when practice ends. (Checked on phone and desktop sizes: practice switched the layout, the band showed "Reaches home around 11:51 AM. In about 7 min.", the radar card showed the practice warning around home, and ending practice brought back everyday weather with "Practice ended at 11:45 AM.")

Notes from building it:
- The severe layout is only for home. Another place always gets the everyday layout, with home's warning in the bar above it.
- The demo alerts' storm track is from 2023, so their arrival line says "past home". Practice moves the track to now.

### Phase 11: Compare forecasts (item 4) (done)
- [x] A "Forecasts compared" card on Now (`components/CompareCard.tsx`), in the everyday layout after the details:
  - The consensus high and low for today and tomorrow, with each range under it
  - The spread: "Sources agree within 3° on the highs and lows", or "Sources disagree by 15° on tonight’s low: 19° (GEM) to 34° (ICON)"
  - The range of rain chances
  - How many forecasts are behind the numbers, and which are loading or didn't answer
- [x] A compare screen (`#/forecasts`, opened from the card):
  - A table for each of the next 10 days: every forecast's sky, high, low, rain chance and amount, with the middle value on top
  - A 48-hour temperature chart (`components/TempChart.tsx`): one gray line per forecast, the counted range shaded, the middle value bold, and a crosshair that names each forecast's value
  - When each forecast was issued (or fetched, where the source doesn't say)
- [x] Settings > Forecast sources (`components/SourceSettings.tsx`): turn each one on or off. It also shows which keyed sources the server has, and how many of their free calls it has used this month.
- [x] Attribution: NWS, Open-Meteo (CC BY 4.0), "Powered by Pirate Weather", "Includes weather data from Google" (each only where its data is shown). MET Norway stays off (decision 3), so it isn't credited.
- **Done when:** the card shows today's spread from at least four sources, and turning a source off changes it. (Checked with home's live data: the card showed 7 counted forecasts. Turning GEM off in Settings made it 6 and changed tonight's low range from 19–34° to 28–34°.)

Notes from building it:
- Today's rain chance and amount count only the hours still ahead (`withRestOfToday` in `compare.ts`). Without that, models that had light rain at 7 AM read 100% at noon on a dry afternoon.
- On Dec 17 GEM ran 10° colder than every other forecast for the night (19° against 28–34°); its hourly curve showed the drop was the model's own, not a units or time zone mistake. Naming the forecasts at each end of a disagreement came from that.
- The server counts keyed calls in memory, so the monthly count starts over when the server restarts. The cache times (15 and 30 minutes) keep a month well under the free tiers anyway; the ceiling is a backstop.

### Phase 12: Forecast radar (item 5) (done)
- [x] `web/src/radar/source.ts`: `forecastRun` reads the newest HRRR run time from IEM's `refd_0000.json`, and `forecastTiles` builds tile URLs with that explicit run time. Frames that are already past are left off (`forecastFrames` in `radar/forecast.ts`).
- [x] The loop timeline continues past "now" into the forecast. Forecast notches are hollow on a dashed stretch after a "Now" mark. A Radar / Forecast switch next to Play, so a loop plays one or the other. Default: the next 6 hours in 15-minute steps. Option: the next 12 hours in hourly steps.
- [x] Forecast frames always show the HRRR composite, even from a single-site product. A label stays on the map: "Forecast from the HRRR model, run 10:00 AM. Shows where storms could be, not radar." The run's age turns amber after 4 hours and red after 6.
- [x] Rain / snow colors (the `REFP` layer) with a legend: rain, snow, freezing rain, sleet. The default from November through March.
- [x] Load only the frames near the playhead (`radar/ForecastLayer.tsx`), one raster layer per frame like `MosaicLayer`.
- [ ] Optional: a "next 2 hours" mini-loop on the Now screen's radar card. Not done; the card stays a still picture.
- **Done when:** on a rainy day you can scrub from 30 minutes ago to 6 hours ahead in one timeline, and it's always clear which frames are a forecast. (Checked Dec 17 with rain and snow over the Southern Appalachians: one timeline from the radar scan at 11:34 AM to the forecast for 6:30 PM, and crossing Now brings up the forecast label and the run's age.)

Notes from building it:
- The switch reads Radar / Forecast, not Past / Future: it says what each one is.
- The run-age colors moved from 3 and 6 hours to 4 and 6. IEM's newest run is normally 2 to 3½ hours old (16Z at 18:20Z on Dec 17), so amber at 3 hours would show most of the time.
- A run's frames come out over about an hour, and a frame not made yet is a 503. So `forecastRun` also reads the run of the furthest frame it needs, and uses the run before while the newest is still coming out.
- IEM now and then serves an empty `refd_*.json` while rewriting it; that counts as "don't know", not an error.
- About 24 tiles a frame on a laptop screen. Keeping 3 to 8 frames on the map instead of 24 is about 70 to 190 tiles instead of 580.
- The map credits on wide screens now stay right of the radar panel; with the forecast credit added they had run under it.
- Colors for the `REFP` legend are from pyIEM's `radar_ptype`.

### Phase 13: Less copy, and a radar picture on Now (2026-12-18) (done)
- [x] Source names and "updated … ago" stamps are silent while data is current; an amber stamp appears once it's old. This replaces "every section keeps its freshness stamp and names its source" (Phase 9), including the 10-day bars' caption.
- [x] Explanations cut from the Now, Radar, Alerts, Radio, severe mode and Settings screens. How forecasts are counted is behind "About these forecasts" on the compare screen; every source is credited in Settings.
- [x] No red text: very old data is bold amber. Red stays for NWS and SPC colors (DESIGN.md rule 8).
- [x] The checklists are gone: the shelter checklist in severe mode, and the "Be ready" card during a watch or on an Enhanced+ day (Phase 5's watch mode). Severe mode itself, NWS's "What to do", the severe layout and the risk ladder stay.
- [x] The national mosaic as a still picture under the hourly forecast (`components/RadarSnapshot.tsx`), at the Radar screen's opening zoom, with its time under it. Tapping it opens Radar. This brings the map code to the Now screen on calm days too; it loads after everything else, and a failure leaves a link in its place.

### Phase 14: The hourly chart (2026-12-18) (done)
- [x] The scrolling hourly strip on the Now screen is now a chart of the next 24 hours (12 in the severe layout): a bead an hour, colored and placed by temperature, under a rail with the sky's icons, with chance of rain or snow at the foot and night shaded. Chosen from three drafts (a curve, beads, a landscape) with the sky added to the beads. It replaces Phase 9's 48-hour strip; later hours are still in the 10-day rows. See DESIGN.md, "Now screen".

### Phase 15: The classic radar is gone (2026-12-18) (done)
- [x] AtticRadar removed: its code, test recordings, icons, Electron and Browserify setup, and `/classic/`. The Radar tab covers everyday and severe use. Lost with it: full Level 2 volumes from a file, dealiased and storm-relative velocity, METAR plots, lightning, hurricane tracks, tides and surface fronts.
- [x] `/proxy` removed, since nothing else used it
- [x] The image now holds only the server and the built app
- [x] README rewritten for this app, with credit to AtticRadar for what came from it

### Phase 16: Day and night, and only what's near home (2026-12-21) (done)
- [x] Each of the 10 days shows two icons, daytime and night, each with its own rain chance (`DayWx.daytime` and `.night`). A sunny day with storms after dark read as a stormy day.
- [x] The Outlook screen's watches, mesoscale discussions and storm reports are only those within 100 miles of the place. Distances to an area are now to its nearest edge rather than its nearest corner, which also tightens "warnings within 100 miles" and "within 50 miles".
- [x] The Alerts screen's "Elsewhere in (state)" list is gone, and with it the statewide alerts request.

### Phase 17: Storm relative velocity (2026-12-23) (done)
- [x] A "Storm relative" switch inside Velocity, beside the tilts: the same scans with the storms' own motion taken out, so rotation stands out (`radar/relative.ts`, computed in the worker). It keeps the loop's place, works at every tilt, and shows the motion used ("Storms moving northeast at 51 mph").
- [x] The motion is the radar's own average, read from the header of its storm relative product (N0S, 56), matched to each scan by time. That product is only 1 km and 16 colors, so its picture isn't used.
- [x] With no storms tracked for 15 minutes the switch is off and says so.
- [x] Velocity no longer uses the live Level 2 sweep. Raw Level 2 winds past the radar's limit wrap around and read as blowing the other way: 21% of gates in the Mar 31, 2023 Little Rock tornado scan, the tornado's own winds among them. Level 3 velocity is already corrected, and came 1 to 2 minutes after the scan started on the radars checked. The live feed now stops once the lowest reflectivity sweep is in.
- [x] Checked against NWS's own product for that Little Rock scan (37,053 gates): the same color on 97.7%, within one color step on all.
- Limit: one average motion for the whole picture, so a storm moving differently from the rest is slightly off. Using a tapped storm's own motion could come later.

### Phase 18: Radar fixes (2026-12-23) (done)
Five things from an audit of the radar that could mislead in severe weather:
- [x] Tornado vortex signatures show again. The archive stopped carrying their product (NTV, 61) in May 2022, so the triangles never appeared. They now come from the table of storms that comes with composite reflectivity (NCR, 37), about 50 KB per volume scan. Checked against 229 early-2022 scans that have both: all 279 signatures matched, none extra. The table gives the middle of the storm, not the rotation (typically about 5 miles apart, 12 at most), and one row per storm even if it has several signatures.
- [x] When a phone takes back the map's graphics memory, the map starts over from the plain basemap and every layer adds itself back. Before, the radar alone stayed missing, which looked like clear skies.
- [x] The live sweep is downloaded once even when two products ask for it together, and its pieces are used in order. Before, the picture could be missing a third of the circle until the next scan.
- [x] An open popup follows the map: another frame, product or tilt updates the reading, or says there's no echo there. Storms, signatures and warnings that are gone drop out of it (`map/picks.ts`).
- [x] A scan that fails to load is tried again every minute, as the message says (`lib/retry.ts`).

### Phase 19: Less data and memory for the radar (2026-12-23) (done)
- [x] The lists of radar files, asked for every minute or so, came to 15 to 25 MB an hour, more than the radar itself. Now about 0.5 MB (measured at KMOB, KEOX and KTLX). `listScans` asks only for files since the oldest one in the loop, and reads a whole day only when a radar has been quiet. The live feed asks whether the next volume has started instead of listing all of them, and lists them all only when the next one is 12 minutes overdue.
- [x] Scans that leave the loop are let go, and at most 16 (two loops) are kept. Replaying an hour of the Apr 2, 2025 Paducah outbreak: 109 MB held instead of 233, and 121 instead of 329 after looking at three products. The live sweep is kept for one radar at a time.
- [x] The Radar screen starts with the nearest radar instead of Oklahoma City's while the weather service looks up the place's own. They were the same for 49 of 50 cities. The other was New Orleans, whose old radar (KLIX) was still in the list; Hammond (KHDC) replaced it, so KLIX is gone.

### Phase 20: The rest of the radar audit (2026-12-23) (done)
- [x] The loop goes by time, not position (`radar/loop.ts`). Switching product or tilt, or a new scan arriving, keeps the moment on screen, and that scan loads first. A different radar starts at its newest.
- [x] When a radar's newest scan is 20 minutes old, the panel offers the nearest one that is sending and reaches the place. It stays quiet while the live feed still works.
- [x] A tapped storm shows its rotation, hail and height, from the table of storms (NCR). A mesocyclone shows its strength and speed, from the table in its own file (NMD), and is drawn thicker the stronger it is. Checked on 854 storms and 534 circles. That table stops at the 36 strongest circles; any others show no strength.
- [x] Scans unpack and draw in 28 ms instead of 66 on a desktop, with identical output on 112 real files. 400 damaged files were all rejected.
- [x] Tapping where the map is blank says "No echo", and radar readings give the beam's height.
- [x] The live sweep's radials meet, so no hairline gaps show.
- [x] A second tap on a map moves an open popup instead of only closing it, and popups keep clear of the radar panel.

### Order
8 → 9 → 10 → 11, since each builds on the one before. Phase 12 doesn't depend on any of them.

Added to the Phase 6 backlog:
- An extrapolated nowcast: move the real radar's echoes forward for the next hour, as RainViewer used to. For the first hour it beats a model, but it's a project of its own.
- Tomorrow.io as another forecast source
