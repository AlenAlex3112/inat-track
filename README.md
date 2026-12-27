# iNat Track

Turns a year of someone's iNaturalist observations into an animated satellite map, with a 1080p MP4 to download.
It is a static page: no server, no build step, no API key.

## Publish on GitHub Pages
1. Create a repository and push this folder to its `main` branch.
2. In the repository, open Settings > Pages, choose "Deploy from a branch", then `main` and `/ (root)`.
3. Link straight to a year with `?user=USERNAME&year=2026`.

## Run locally
Browsers block modules opened from disk, so serve the folder: `python -m http.server 8000`, then open http://localhost:8000.
Run the tests with `npm test` (Node 20 or later, nothing to install).

## How points are chosen
- Public records accurate to 1 km or better, or with no accuracy given, form the route.
- Obscured or vaguer records count only on days with no such record, and appear as a wide approximate area.
- Nearby consecutive records merge into one stop. The distance follows the "Closest view" setting (10, 30 or 100 km).
- Up to three records that need over 1,000 km/h both to reach and to leave are dropped and listed on the page.
- Coordinates are rounded to 0.01 degrees, about 1 km. Street addresses are never shown.
- Each stop names its rarest species: the one with the fewest records on iNaturalist overall. Identifications above or below species level, captive or cultivated records and obscured records at exact stops are not considered. The identification may still be unconfirmed.
- Photos appear only if they carry an open licence, and never from an obscured record at an exact stop.

## Shorter videos
"Shorten to" picks a target length and visits only as many stops as fit. The first and last stops are always kept.
Of the rest, three in four are chosen as the stop farthest from everything already kept, and one in four fills the longest gap in the calendar.
Cuts under 3 minutes also move faster, up to 1.75 times at 30 seconds, so more places fit.
Skipped stops stay on the map as small dots, and the end card still counts the whole year.
The page states how far the most distant skipped stop is from one that is shown. The code is in `js/thin.js`.

## Making video
"File size" sets the compression: best (1080p, 9 Mbps), medium (1080p, 4 Mbps) or small (720p, about 1.8 Mbps). Rates are for landscape and portrait.
MP4 export needs a browser with WebCodecs, such as current Chrome or Edge on a computer. Keep the tab open while it runs.

## Summary image
"Save summary as JPG" saves the closing card in the chosen shape at twice the video's resolution (3840 x 2160 in landscape).

## Why not Google satellite
Google's map policies do not allow exporting its map content for use elsewhere, which a downloadable video would do.
Imagery sources are set at the top of `js/tiles.js`.

## Credits
| What | Source | Licence |
|---|---|---|
| Close imagery | [EOxCloudless](https://cloudless.eox.at) by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2016) | CC BY 4.0 |
| Wide imagery | NASA Blue Marble, via GIBS | Public domain |
| India boundary | [DataMeet](https://github.com/datameet/maps) composite, following the Survey of India boundary | CC0 |
| Other borders, state lines, city names | Natural Earth | Public domain |
| Observations and photos | iNaturalist and its observers | As marked on each photo |
| MP4 writer | [Mediabunny](https://mediabunny.dev) | MPL-2.0 |
| Typeface | Barlow | SIL OFL 1.1 |

The credit line drawn on every frame is a licence condition, so keep it in shared videos.
