# What changed: online descriptions and a real itinerary builder

## How to run
1. `npm install`
2. Copy `.env.example` to `.env` and set the paths (your existing `.env` still works; adding `WIKI_USER_AGENT` is recommended).
3. Start the Python recommendation API on port 8000 as before. It is now needed for recommendations,
   ratings and learning: `uvicorn api:app --reload --port 8000` in `recommendation_model`.
4. `npm run dev` (or `npm start`) and open http://localhost:3000

The computer needs internet access. The first time a place is opened, descriptions are fetched from Wikipedia
and saved to `data/wiki-cache.json`, so later visits are instant. Building an itinerary for a new place can take
5–20 seconds the first time.

## Descriptions on every card
- Destination cards (Destinations page, recommendation results, itinerary results) show a short description
  fetched from Wikipedia, with a "Wikipedia ↗" source link.
- The destination page shows a longer "About" text, plus "Why travellers go" from the dataset.
- Attractions without a dataset description get one from Wikipedia/Wikidata when OpenStreetMap links them.
- Destination images fall back to the Wikipedia photo when there is no local image.
- Descriptions load as the card scrolls into view, so the page doesn't make 300 requests at once.

## Online learning: clicks per arm -> rating, popularity and ranking (update 3)
Needs the updated Python files from `TripWise-Bandit-Python-update.zip` (copy them into
`TripWise-Data-Preparation/recommendation_model`). The full explanation is in `recommendation_model/BANDIT.md`.

- Recommendations are now ranked by **Contextual Thompson Sampling** in the Python API.
- Each destination is an **arm**. The only feedback is **clicks**: opening a destination page or
  pressing "Plan a trip here". Cards shown above a clicked card count as skips. There is no ratings page.
- Each destination has a **live TripWise rating** (★) that starts from the dataset popularity and rises
  with clicks (and falls a little with skips). It's shown on destination cards, recommendation cards,
  similar-destination cards and the destination page.
- Recommendation cards say **why** they were picked ("similar to Hampi", "popular with TripWise users").
- New page **How it learns** (`/bandit`): totals, a slider showing how 10 (or 50) clicks change a rating,
  the model's learned weights, a clicks-per-arm table (shown, clicks, click-through rate, skips, α, β),
  and the latest clicks.
- Visitors get an anonymous random cookie id (`tw_uid`) so the model can learn each visitor's taste.
  No login or personal data.
- New files: `public/js/feedback.js`, `public/js/destinationFeedback.js`, `public/js/bandit.js`,
  `public/css/bandit.css`, `views/bandit/index.ejs`. Changed: `server.js` (cookie + `/api/events`,
  `/api/popularity`, `/api/bandit/stats`, `/bandit`), the recommendation and itinerary scripts, and the views.

## Real photos and a sideways-scrolling attractions row (update 2)
- Only about 1 in 18 attractions in the dataset links to Wikipedia, so the site now finds the rest by
  **name and location**: nearby Wikipedia articles first, then a full-text search, then geotagged photos
  on **Wikimedia Commons** taken within 400 m whose file name contains the place name. Spelling variants
  are handled ("Dashashvamedh", "Dasaswamedh" and "Dashashwamedh" Ghat all match).
- If nothing reliable is found, the card keeps the representative image. It never guesses a photo from a
  different place ("Kedar Temple" will not get a "Kedar Ghat" photo).
- Commons photos show the photographer and licence on the image, linked to the file page. Keep this visible:
  it is required by the licence.
- On the destination page the attractions are now one horizontal row with ← → buttons (swipe on phones).
  Photos and descriptions load only as cards scroll into view, so a page with 150+ places stays fast.
- Itinerary stops now also get real photos (with credits).
- Fixes: a data-index bug that could make attraction lookups return "not found"; the planner merging
  different places that share one word ("Krishna Bazaar" / "Krishna Temple"); the same temple being
  planned twice under two spellings; the coordinates line overflowing on phones (now shown as
  "25.3356° N, 83.0076° E · View on map").

## Build itinerary
`POST /itinerary/generate` now really plans the trip:
1. Collects places: OpenStreetMap attractions from the dataset within 30 km, plus landmarks found near the
   destination through Wikipedia's geosearch (useful where the dataset has few or no attractions).
2. Merges duplicates and scores each place (type, Wikipedia coverage, match with the chosen interests,
   distance from the centre).
3. Picks the best places for the number of days and the pace (relaxed 3 / balanced 4 / packed 5 a day).
4. Groups nearby places into the same day and orders them by the shortest walk/drive.
5. Adds times (start 9:00, lunch break, visit length by place type, travel estimate), a Google Maps route
   link per day, "If you have more time" extras and the nearest places to stay.

The build panel now also has interest chips and a pace selector, and each recommendation card has
"Plan a trip here →".

## New files
- `services/dataStore.js`: loads and caches the JSON datasets
- `services/wikiClient.js`: Wikipedia/Wikidata API calls with a request queue, retries and a disk cache
- `services/placeInfoService.js`: finds the right Wikipedia article for a destination or attraction
- `services/itineraryPlanner.js`: the itinerary algorithm
- `routes/infoRoutes.js`: `GET /api/info/destination/:id` and `GET /api/info/attraction/:id`
- `public/js/placeInfo.js`: fills descriptions into the cards in the browser

## Changed files
`server.js`, `routes/itineraryRoutes.js`, `routes/destinationRoutes.js`, `routes/imageRoutes.js`,
`public/js/itinerary.js`, `public/js/recommendations.js`, the three CSS files, and the views
`destinations/index.ejs`, `destinations/show.ejs`, `itinerary/index.ejs`, `recommendations/index.ejs`.
`package.json` tells nodemon to ignore `data/` so cache writes don't restart the server.

## Please note
- Times and distances are estimates (straight line × 1.35 at about 22 km/h). The Google Maps link gives real times.
- Wikipedia text and photos are CC BY-SA. Keep the "Wikipedia" source links visible.
- OpenStreetMap opening hours and fees can be out of date.
