# TripWise — Dataset Preparation Pack

This pack prepares the current TripWise India dataset for recommendation-model development.

## Included raw source files

- `raw/destinations.json` — 300 destination profiles supplied for TripWise.
- `raw/destination_coordinates.json` — cached destination coordinates.
- `raw/attractions_osm_raw.json` — latest uploaded OSM attraction collection (18,666 records).
- `raw/accommodations_osm_raw.json` — OSM accommodation collection (373 records).

The raw files are preserved unchanged. Do not edit them manually; rerun the preparation script after changing or replacing an input.

## Run the pipeline

Requires Python 3.9+ and no third-party packages.

From this folder:

```powershell
python scripts/prepare_datasets.py
```

Or specify folders:

```powershell
python scripts/prepare_datasets.py --raw-dir raw --output-dir processed
```

## Generated files

| File | Purpose |
|---|---|
| `processed/destinations_clean.json` | One unified record for each of the 300 destinations, including coordinates when available and attraction/accommodation counts. |
| `processed/attractions_clean.json` | Normalised attraction records. Exact duplicate OSM IDs are removed; uncertain records are retained with review flags. |
| `processed/attractions_review.json` | Attraction records with one or more review flags. Inspect before itinerary use. |
| `processed/accommodations_clean.json` | Normalised accommodation candidates with explicit unverified status and missing-data flags. |
| `processed/destination_quality.csv` | One row per destination; useful for filtering destinations that need manual enrichment. |
| `processed/data_quality_report.json` | Coverage, missing fields, category distributions and known limitations. |

## Important modelling guidance

1. **Destination recommendation:** all 300 destinations can be used. Destination features include types, activities, price level, popularity and coordinates (where available). A destination does not need attraction descriptions to be eligible for destination recommendation.
2. **Itinerary generation:** use curated and verified attraction records. Do not invent opening hours, fees, durations or descriptions. Where data is incomplete, show a limited-data message or ask the user to confirm details.
3. **Accommodation recommendation:** the 373 OSM records cover only a small subset of destinations and are not verified bookable listings. Do not train a property-quality or price predictor from missing price/rating data. First use them as exploratory candidates, then collect verified accommodation data.
4. **Contextual bandit:** do not treat the current destination profiles as interaction labels. Start with a content-based baseline and evaluate it; use real user feedback (click, save, like, reject) to update the contextual bandit. Clearly label simulated interactions if used in experiments.
5. **Coordinate review:** the script's name-token match is only a triage heuristic, not proof of geospatial correctness. Manually verify important locations, including any flagged coordinate mismatch.

## OpenStreetMap attribution and license

Attraction and accommodation data are from OpenStreetMap contributors. Preserve attribution and comply with the Open Database License (ODbL) when redistributing or using derived databases. Source links are retained per record where supplied.

## Recommended next step

Open `processed/destination_quality.csv`, filter `attraction_count = 0`, and manually enrich priority destinations (starting with Haflong). Keep manual additions in a separate reviewed file or mark their source and verification status clearly.
