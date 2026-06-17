# Zagreb Ulica Guessr

A Seterra-style quiz for learning streets in Grad Zagreb. You get a street name, then click the matching street on an interactive map.

## Features

- Major streets mode (primary/secondary/tertiary and similar main roads)
- Click-to-answer quiz flow
- Reveal button with zoom to the correct street
- Skip, timer, progress tracking, and end-screen stats
- Retry missed streets

## Quick start

1. Install Python dependencies:

```bash
pip install -r scripts/requirements.txt
```

2. Build the street datasets from OpenStreetMap:

```bash
python scripts/build_geojson.py
```

This creates:

- `data/streets-major.geojson`
- `data/streets-residential.geojson`
- `data/streets-all.geojson`
- `data/zagreb-boundary.geojson`
- `data/streets-manifest.json`

3. Serve the app locally:

```bash
python -m http.server 8080
```

Then open `http://localhost:8080`.

You can also use VS Code Live Server.

## How the data pipeline works

`scripts/build_geojson.py`:

1. Downloads named highway ways inside the Grad Zagreb admin boundary from the Overpass API
2. Merges connected OSM segments that share the same street name
3. Classifies streets into `major`, `residential`, and `minor` tiers
4. Cross-references the official Zagreb street registry CSV from [data.zagreb.hr](https://data.zagreb.hr/)
5. Exports GeoJSON used by the frontend

Streets are rendered as clickable centerlines (not polygon footprints), which is how OpenStreetMap models roads.

## Project structure

```
zagreb ulica guessr/
├── index.html
├── quiz.html
├── css/style.css
├── js/
│   ├── map.js
│   ├── quiz.js
│   └── utils.js
├── data/
├── scripts/
│   ├── build_geojson.py
│   └── requirements.txt
└── README.md
```

## Notes

- The first data build needs internet access for Overpass and the Zagreb open-data CSV.
- If a street has disconnected OSM segments, clicking any segment with that name counts as correct.
- Residential and neighborhood quiz modes are planned next.

## Data sources

- OpenStreetMap contributors (ODbL)
- Registar naziva ulica, Grad Zagreb open data portal
