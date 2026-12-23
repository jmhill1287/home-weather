# Design notes

The app is read in a hurry, sometimes half-awake at 2 AM with a storm coming. Every screen should answer "is home OK?" before anything else.

## Rules

1. **Hue means hazard.** The interface is dusk blue-gray and warm white. Every color on screen is a weather convention: SPC risk categories, NWS hazard colors, the EPA's air quality colors. If something is colorful, the weather made it so. Don't add brand or decorative color. One exception: the hourly beads and the 10-day bars use the weather-map temperature ramp (violet and blue for cold, through green and yellow, to red for hot), `src/lib/tempColor.ts`. Temperature colors are a weather convention too, and only those two use them. Sky colors (below), chosen in Settings, bend this to "color means weather": the page is the sky at home, and it goes gray while any alert is in effect so hazard colors still stand alone.
2. **State first when it matters.** The alert line is always the first thing under the place name. When nothing is in effect it's one quiet line ("No alerts for home") and the weather leads with a big temperature. A warning fills the band with its NWS color. During a watch or warning for severe storms, the whole Now screen turns to the severe layout (below).
3. **Old data says so; current data stays quiet.** No section names its source or its last update while the data is current. Once it's older than it should be, an amber stamp says how old, then turns bold (`Freshness`). No stamp means nothing is stale.
4. **Calm stays calm.** No motion except in response to a tap.
5. **Use NWS words.** Alert text is shown as issued; the app only highlights it ("What to do" first).
6. **Home is never out of sight.** Looking at another place puts a bar on every screen naming it, with "Back to home"; a warning at home shows in that bar in its NWS color. On maps, the filled dot is always home and a ring marks the other place.
7. **Explain once, elsewhere.** The app is for the people who live here, and they've read it. Screens show the weather, not how the app works: no captions on how to read a chart, where data comes from, or where a setting lives. Sources are listed in Settings, how forecasts are counted is behind "About these forecasts", and setup is in the README. Say something only when it's out of the ordinary (a source is down, a forecast isn't radar).
8. **Copy is never red.** Red text on a weather app is upsetting. Trouble and old data are amber. Red appears only as the weather's own color: an alert's band or swatch, a risk level, a map.

## Tokens (`src/styles/base.css`)

The palette is an evening sky, not a storm: dark enough for 2 AM, light and warm enough that an ordinary day doesn't look like a warning.

| Name | Hex | Use |
|---|---|---|
| Dusk | `#2A3042` | page |
| Porch | `#363D52` | raised surfaces |
| Fence line | `#4C546B` | lines, empty meter steps (`--fence`) |
| Lamplight | `#F4F2EE` | text |
| Haze | `#B7BBC8` | secondary text |
| Stale | `#E8B04A` | old data and things that aren't working; bold when very old |

Cards, bands and maps have 16 px corners; buttons and small controls 8 px.

### Sky colors (Settings › Colors, `src/lib/sky.ts`)

Dusk is the default. Each device can pick Sky instead, which paints the same tokens in the color of the sky at home. The sky comes from the station's latest report (else Open-Meteo), the same one the Now card shows, so the page and the card's sun or moon always agree. It's always home's sky, even while looking at another place (rule 6).

| Sky | When | Page | Raised | Lines | Text | Secondary |
|---|---|---|---|---|---|---|
| Clear | clear, partly cloudy or windy, by day | `#BFDCF3` | `#E1EEF9` | `#9CC0DE` | `#0F2741` | `#3D5A78` |
| Cloudy | mostly cloudy, overcast, fog, haze, smoke, unknown | `#C9D5E1` | `#E3EAF1` | `#A9B9C9` | `#14263A` | `#43566B` |
| Rain or snow | drizzle, rain, snow, mix, storms | `#AEBBC8` | `#C5D0DB` | `#8E9EAE` | `#14212E` | `#3A4857` |
| Night | after dark, any weather | `#1D2B47` | `#293857` | `#3D4F73` | `#EEF2FA` | `#A9B6CF` |
| Any alert | any alert in effect for home, by day | `#E4E6E9` | `#F5F6F7` | `#C6CACF` | `#1C2128` | `#555D67` |
| Any alert, night | the same, after dark | `#26282C` | `#313338` | `#46494F` | `#F2F2F2` | `#B4B7BC` |

- The light skies darken the stale color to `#5F3D00` so it still reads.
- Maps (`.wxmap`) and the Radar screen keep Dusk in every sky, since the basemap is drawn dark.
- On an iPhone home-screen app, a light sky puts a strip in the text color behind the status bar, so its white clock and battery stay readable.
- The sky changes without animation (rule 4). The app reopens on the last sky it showed (`index.html`) instead of flashing Dusk first, and the phone's bar color follows the page.

Weather colors live with their data: SPC categories in `src/data/spc.ts`, NWS hazard colors in `src/data/alertColors.ts`.

## App icon (`public/icon.svg`)

Sun over home: a white house with the sun coming up behind the roof, on sky blue (`#3F8DD0`). It sits outside the app, so rule 1 doesn't apply, and its colors are the sky's anyway. The house keeps it apart from the phone's own weather app, which shares the name "Weather" on the home screen. The tile is full bleed and the drawing stays inside Android's maskable safe zone; `npm run icons` makes every size from it with no padding (`pwa-assets.config.ts`).

## Type

- **Big Shoulders** (variable, optical sizes): big figures and alert headlines. Condensed, modeled on Chicago's civic signage.
- **Atkinson Hyperlegible Next** (variable): everything else. Designed by the Braille Institute for low vision; holds up under stress.
- Scale: 14 / 16 / 18 / 21 / 24 / 36 / 48 / 60 / 72 / 96 px. Nothing that matters goes below 14. 96 is only for the temperature right now.
- No all-caps labels, no monospace labels, sentence case everywhere.

## Now screen, calm days (`screens/NowScreen.tsx`)

- Top to bottom on phones: the alert line, right now (temperature, sky, today's high and low, feels-like, a one-line summary), the next hour when rain or snow is due within 2 hours, the next 24 hours, the radar picture, 10 days, severe storms, details, forecasts compared, the forecaster's notes. On wide screens the forecast is the left column and severe storms, details, the comparison and notes the right.
- The forecast is NWS's where it has one (a forecaster checked it), filled in from Open-Meteo for UV, sunrise and sunset and days 8–10 (`data/forecast/everyday.ts`).
- The hourly chart (`components/HourlyChart.tsx`, `lib/hourly.ts`) is 24 beads on strings, one an hour, all in view without scrolling. A bead's height and color are its temperature, and the high and low are labeled. The strings hang from a rail that shows the sky: it breaks where the weather changes, with an icon over each stretch and its name where that fits. Where short stretches crowd, rain and snow keep their icons first. Chance of rain or snow stands at the foot as gray bars (10% and up) with the highest labeled, and that space closes up on a dry day. Night is shaded, sunset to sunrise.
- Dragging, tapping or the arrow keys pick an hour: its bead, string and stretch of rail light up, and the line above the chart gives the temperature, sky, chance, and sunrise or sunset. Scrolling the page over the chart doesn't change the hour. Hours past the next 24 are under each of the 10 days.
- The radar picture (`components/RadarSnapshot.tsx`, `RadarCard.tsx`) is a still of the newest national mosaic with warnings and watches, at the zoom the Radar screen opens with (`RADAR_ZOOM`), and the time it was taken under it. Tapping it opens Radar. The map code loads after the rest of the screen, and if it can't run, a link takes its place. Map credits are on the Radar screen and in Settings, since they'd cover a third of a map that small.
- Weather icons are one-color line icons (Lucide, `components/WxIcon.tsx`) in the text color. An icon only shows rain or snow when the source gives it at least a 20% chance. Rain and snow in the same stretch show as a wintry mix.
- Each of the 10 days has two icons, the daytime (7 AM to 7 PM) and then the night after, each with its own chance of rain or snow under it. One icon for the day let evening storms make a sunny day look stormy.
- The 10-day bars: the whole bar is the coldest low to the warmest high of the 10 days, and the bright part is that day's low to high, colored by temperature. A white dot on today's bar is the temperature now.
- Severe storms: one line on quiet days, linked to the Outlook. The risk ladder appears from Marginal, and moves up under right now from Slight.
- The next-hour chart is minute by minute from Pirate Weather (home only), or 15-minute steps for 2 hours from Open-Meteo. Bars are on a log scale with NWS's light / moderate / heavy rain rates marked.

## Forecasts compared (`components/CompareCard.tsx`, `screens/ForecastsScreen.tsx`)

- The card gives today's and tomorrow's high, low and rain chance as the middle value (median) of the counted forecasts, big, with their range small under it. One sentence says how far apart they are; when they're more than 5 °F (3 °C) apart it names the forecasts at each end ("19° (GEM) to 34° (ICON)"), so one forecast off on its own is easy to see.
- Counting follows decision 3: each underlying model once. NBM and Open-Meteo's blend are shown, marked "not counted". HRRR counts for its first 18 hours, so it sits out whole days.
- For today, rain chance and amounts count only the hours still ahead; a wet morning shouldn't make a dry afternoon read 100%.
- The 48-hour chart has no colored lines (rule 1): every forecast is a thin gray line, the counted range is shaded, the middle value is the bold white line. A crosshair (pointer, tap, or the arrow keys) lists every forecast's value at that hour, highest first, and buttons under the chart pick out one forecast's line. The day table is the chart's table view.
- Attribution sits at the foot of the compare screen: NWS, Open-Meteo (CC BY 4.0) for the models, "Powered by Pirate Weather" and "Includes weather data from Google" when those are shown.

## Now screen modes (`lib/homeMode.ts`)

- **Calm:** nothing in effect. The everyday layout, with the one quiet alert line.
- **Heads-up:** an advisory, a watch or warning that isn't for severe storms (Wind Advisory, Winter Storm Warning, Flood Watch), or SPC Marginal+ today. The everyday layout, with the alert in its NWS color on top.
- **Severe:** a Tornado, Severe Thunderstorm, Flash Flood or Extreme Wind warning, or a Tornado or Severe Thunderstorm watch, for home. Practice warnings count. An Enhanced or High risk day with no watch is still a heads-up.
- The severe layout, top to bottom on phones: the band (with time left and when the warned storm reaches home), the layout switch, "Open severe mode" when there's a warning to shelter from, the radar picture, the risk ladder, warnings within 50 miles, the forecasters' notes, then right now and the next 12 hours, with 10 days and details folded. On wide screens radar, risk and nearby warnings are the left column.
- The radar picture is the same one as on calm days, moved to the top.
- The switch ("Severe weather" / "Everyday weather") shows only during a severe event. The choice lasts until the event ends; a new watch or warning brings the severe layout back.
- When the last watch or warning ends, the screen goes back to everyday weather by itself and says so ("Tornado Watch ended at 9:00 PM."), for 3 hours or until OK.
- The severe layout is only for home. Another place always gets the everyday layout; home's warning stays in the bar above it (rule 6).

## Maps (`src/map/`)

- The basemap is OpenFreeMap's dark style recolored to the tokens: land Dusk, water and roads a shade darker, borders and place names in Haze. It carries no hue, so every color on a map is hazard data.
- SPC outlook areas sit under state borders and city names; warnings, watches, discussions and reports draw on top.
- Watches use NWS watch colors, discussions SPC's blue (lightened for the dark map), storm reports SPC's red / blue / green.
- Tapping the map lists everything under the finger, top layer first. If the list doesn't fit where it opens, the map moves just enough that it does. With a popup open, another tap moves it to the new spot, or closes it if nothing is there.
- The Outlook screen's watches, discussions and storm reports are only those within 100 miles of the place (measured to the nearest edge); the outlook areas themselves stay national. The Alerts screen lists alerts for the place and warnings within 100 miles, nothing farther.

## Radar (`src/radar/`, `screens/RadarScreen.tsx`)

- The map is the screen. Controls float: radar site and scan age at the top, product / loop / color scale in a panel at the bottom (bottom-left on desktop). The panel's handle (tap, or swipe down / up) folds it to just the loop, the scan time and the product name, and each device remembers the choice.
- Radar palettes are weather conventions, so they're allowed a full spectrum: the NWS reflectivity ramp, and velocity with inbound green and outbound red. Everything around them stays dusk blue-gray.
- The loop timeline places each scan by its real time, so gaps in the radar's schedule are visible.
- **Forecast radar** (`radar/ForecastLayer.tsx`, `radar/forecast.ts`): the HRRR model's simulated radar follows the radar on the same timeline. Radar gets the first 30% of the track, then a "Now" mark, then the forecast on a dashed track with hollow notches, so a forecast frame can't pass for a scan. Radar | Forecast next to Play picks which part the loop plays; scrubbing across Now flips it.
  - Whenever a forecast frame shows, a dashed-edge label stays on the map: "Forecast, not radar". The top-right chip gives the run's age instead of the scan's. It turns amber after 4 hours and bold after 6; IEM's newest run is normally 2 to 3½ hours old, so amber means a run was missed.
  - The forecast is always the model's national composite, whichever product the radar shows, so the product row, tilts, range rings and storm tracks step aside while it shows.
  - Next 6 hours in 15-minute steps, or next 12 in hourly steps. Colors: radar colors, or rain and snow (IEM's green rain, blue snow, red freezing rain, purple sleet, with a legend). Rain and snow is the default from November through March. Both choices are remembered on the device.
  - Only the frame on screen, the one before it and the next two (four while playing, plus the first two for when the loop starts over) are on the map; playback waits up to 4 seconds for the next frame's tiles.
- Velocity is shown in the person's wind unit and described in words ("12 mph away from the radar").
- **Storm relative** is a switch inside Velocity, on the tilts' row so the panel stays short enough on a phone to leave home in view. It uses velocity's colors. The storm motion it takes out is always written above the color scale, and a tapped reading ends "relative to the storms". When the radar isn't tracking storms, the switch dims and a line says why.

- The loop stays on the moment being looked at when the product or tilt changes. Only picking another radar goes back to the newest scan.
- When the radar stops sending, an amber line above the products says how old its last scan is, with one button to switch to the nearest radar that works. The app never switches by itself.
- A tapped storm gives a short line each for where it's headed, rotation, hail and height, and leaves out rotation and hail when there are none. Rotation is the radar's own rank, "9 of 25", since NWS has no words for the steps in between; under 5 it's "weak rotation". Mesocyclone circles get thicker with rank and stay yellow.
- A radar reading always gives the beam's height, because "No echo" far from the radar can mean the rain is below the beam.

## Severe mode (`screens/SevereScreen.tsx`)

- A warning to shelter from opens it once; after that, a bar in the warning's NWS color sits above every screen until the warning ends. It takes over by being first and biggest, never by flashing (rule 4 holds here too).
- Order follows what to do next: the warning and time left, when the storm reaches home, the radar, then NWS's "What to do" (verbatim). There are no checklists, here or during a watch: they were tried and dropped.
- The storm's arrival is always labeled an estimate and names the NWS position time it came from.
- Practice is marked with a dashed white outline and "Practice:" in every title. Dashes, not a color, because color is reserved for hazards (rule 1).

## Weather radio (`screens/RadioScreen.tsx`)

- The frequency is the biggest thing on each station, since it's what a battery radio is tuned to. The SAME code sits right under the list for the same reason.
- One line at the foot says the online streams can lag or drop out, and to rely on the battery radio.
- Audio never starts by itself. While it plays, a bar above the tabs names the station and has Stop, on every screen.

## Signature element

The SPC risk meter (`RiskLadder`): six steps in SPC's official fills (thunderstorms, then levels 1–5), lit up to home's level, with "Slight risk, level 2 of 5" under it.

Its companion on the Outlook screen is the week at a glance (`DayStrip`): each outlook day is a button showing home's risk in the same SPC colors, so the riskiest day stands out before anything is tapped.

## Tried and rejected

- The hourly strip: 48 columns of icon, temperature and percent that scrolled sideways. It took reading every column to see the shape of the day.
- Near-black workstation background with one accent color: too generic.
- A decorative radar-color stripe: breaks rule 1.
- Giant temperature as the first thing on screen, above the alert state. The alert line now always comes first, small when nothing is in effect, and the temperature leads only after it.
- Overcast, the first palette (page `#161D25`, colors named after parts of a storm): right at 2 AM during a warning, but every ordinary day looked like one too. Replaced by Dusk.
- Daylight (light from sunrise to sunset), compared with Dusk and Sky before choosing Dusk as the default. Sky became the Settings option instead.
- The first icon, a house under two arcs: the arcs read as Wi-Fi, so it passed for a smart-home app. Its home-screen sizes also had a white frame from the icon generator's default padding.
