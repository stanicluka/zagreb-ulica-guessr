"""
Fetch Zagreb streets from OpenStreetMap, merge segments by name,
filter major tier, and export GeoJSON for the quiz app.
"""

from __future__ import annotations

import csv
import json
import re
import unicodedata
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

import requests
from shapely.geometry import LineString, MultiLineString, mapping
from shapely.ops import linemerge, unary_union

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"
RAW_DIR = DATA_DIR / "raw"

OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
REGISTRY_URL = (
    "https://data.zagreb.hr/dataset/8e0bd4c4-4b6f-49b9-8327-f2ef9c213b05/"
    "resource/e232d55f-16f7-4310-bb30-ecdaf4b21066/download/rpj_ulica.csv"
)

MAJOR_HIGHWAY_REGEX = "^(motorway|trunk|primary|secondary|tertiary|unclassified|living_street)$"
RESIDENTIAL_HIGHWAY_REGEX = "^residential$"
ZAGREB_RELATION_ID = 226224
ZAGREB_BBOX = (45.613, 15.769, 45.970, 16.230)

MAJOR_HIGHWAYS = {
    "motorway",
    "trunk",
    "primary",
    "secondary",
    "tertiary",
    "unclassified",
    "living_street",
}

RESIDENTIAL_HIGHWAYS = {"residential"}

EXCLUDED_HIGHWAYS = {
    "service",
    "footway",
    "path",
    "cycleway",
    "steps",
    "track",
    "pedestrian",
    "bridleway",
    "corridor",
    "elevator",
    "escape",
    "proposed",
    "construction",
}

HIGHWAY_PRIORITY = {
    "motorway": 7,
    "trunk": 6,
    "primary": 5,
    "secondary": 4,
    "tertiary": 3,
    "unclassified": 2,
    "living_street": 1,
    "residential": 0,
}


def slugify(name: str) -> str:
    normalized = unicodedata.normalize("NFKD", name)
    ascii_name = normalized.encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_name.lower()).strip("-")
    if slug:
        return slug
    return re.sub(r"\s+", "-", name.lower())


def fetch_overpass(query: str) -> dict:
    last_error = None
    headers = {
        "User-Agent": "zagreb-ulica-guessr/1.0 (local data build)",
        "Content-Type": "application/x-www-form-urlencoded",
        "Accept": "application/json",
    }
    for url in OVERPASS_URLS:
        try:
            response = requests.post(
                url,
                data={"data": query},
                headers=headers,
                timeout=180,
            )
            response.raise_for_status()
            return response.json()
        except requests.RequestException as error:
            last_error = error
    raise RuntimeError(f"All Overpass endpoints failed: {last_error}")


def overpass_query_streets(highway_regex: str) -> str:
    return f"""
[out:json][timeout:180];
relation({ZAGREB_RELATION_ID});
map_to_area -> .zagreb;
(
  way(area.zagreb)["highway"~"{highway_regex}"]["name"];
);
out geom;
"""


def merge_osm_results(results: list[dict]) -> dict:
    elements = []
    seen_ids = set()
    for result in results:
        for element in result.get("elements", []):
            element_id = (element.get("type"), element.get("id"))
            if element_id in seen_ids:
                continue
            seen_ids.add(element_id)
            elements.append(element)
    return {"elements": elements}


def overpass_query_boundary() -> str:
    return f"""
[out:json][timeout:120];
relation({ZAGREB_RELATION_ID});
out body;
>;
out geom;
"""


def way_to_linestring(way: dict) -> LineString | None:
    coords = []
    for node in way.get("geometry", []):
        if "lat" in node and "lon" in node:
            coords.append((node["lon"], node["lat"]))
    if len(coords) < 2:
        return None
    return LineString(coords)


def classify_tier(highway: str) -> str | None:
    if highway in EXCLUDED_HIGHWAYS:
        return None
    if highway in MAJOR_HIGHWAYS:
        return "major"
    if highway in RESIDENTIAL_HIGHWAYS:
        return "residential"
    return "minor"


def pick_highway(highways: set[str]) -> str:
    return max(highways, key=lambda h: HIGHWAY_PRIORITY.get(h, -1))


def merge_group(lines: list[LineString]) -> LineString | MultiLineString:
    if not lines:
        raise ValueError("Cannot merge empty line list")
    if len(lines) == 1:
        return lines[0]

    merged = linemerge(unary_union(lines))
    if merged.is_empty:
        return MultiLineString(lines)
    return merged


def geometry_to_feature(geometry, properties: dict) -> dict:
    bounds = geometry.bounds
    return {
        "type": "Feature",
        "properties": {
            **properties,
            "bounds": [bounds[0], bounds[1], bounds[2], bounds[3]],
            "length_m": round(geometry.length * 111_320, 1),
        },
        "geometry": mapping(geometry),
    }


def build_street_features(osm_data: dict) -> list[dict]:
    grouped: dict[str, dict] = defaultdict(
        lambda: {"lines": [], "highways": set(), "names": set()}
    )

    for element in osm_data.get("elements", []):
        if element.get("type") != "way":
            continue

        tags = element.get("tags", {})
        name = tags.get("name", "").strip()
        highway = tags.get("highway", "").strip()
        if not name or not highway:
            continue

        tier = classify_tier(highway)
        if tier is None:
            continue

        line = way_to_linestring(element)
        if line is None:
            continue

        key = name.casefold()
        grouped[key]["lines"].append(line)
        grouped[key]["highways"].add(highway)
        grouped[key]["names"].add(name)
        grouped[key]["tier"] = tier if grouped[key].get("tier") != "major" else "major"
        if tier == "major":
            grouped[key]["tier"] = "major"
        elif grouped[key].get("tier") != "major" and tier == "residential":
            grouped[key]["tier"] = "residential"

    features: list[dict] = []
    for key, payload in grouped.items():
        lines = payload["lines"]
        if not lines:
            continue

        canonical_name = sorted(payload["names"], key=len)[-1]
        highway = pick_highway(payload["highways"])
        tier = payload.get("tier", classify_tier(highway) or "minor")

        try:
            geometry = merge_group(lines)
        except Exception:
            geometry = MultiLineString(lines) if len(lines) > 1 else lines[0]

        street_id = slugify(canonical_name)
        features.append(
            geometry_to_feature(
                geometry,
                {
                    "name": canonical_name,
                    "street_id": street_id,
                    "highway": highway,
                    "tier": tier,
                    "segment_count": len(lines),
                },
            )
        )

    features.sort(key=lambda f: f["properties"]["name"].casefold())
    return features


def build_boundary_feature(boundary_data: dict) -> dict | None:
    relation = None
    ways: dict[int, list[tuple[float, float]]] = {}
    outer_way_ids: set[int] = set()

    for element in boundary_data.get("elements", []):
        if element.get("type") == "relation" and element.get("id") == ZAGREB_RELATION_ID:
            relation = element
            for member in element.get("members", []):
                if member.get("type") == "way" and member.get("role") == "outer":
                    outer_way_ids.add(member.get("ref"))
        elif element.get("type") == "way":
            geometry = element.get("geometry")
            if geometry:
                ways[element["id"]] = [
                    (node["lon"], node["lat"])
                    for node in geometry
                    if "lat" in node and "lon" in node
                ]

    if not relation:
        south, west, north, east = ZAGREB_BBOX
        return {
            "type": "Feature",
            "properties": {"name": "Grad Zagreb"},
            "geometry": {
                "type": "Polygon",
                "coordinates": [
                    [
                        [west, south],
                        [east, south],
                        [east, north],
                        [west, north],
                        [west, south],
                    ]
                ],
            },
        }

    outer_lines = [
        LineString(ways[way_id])
        for way_id in outer_way_ids
        if way_id in ways and len(ways[way_id]) >= 2
    ]
    if not outer_lines:
        south, west, north, east = ZAGREB_BBOX
        return {
            "type": "Feature",
            "properties": {"name": "Grad Zagreb"},
            "geometry": {
                "type": "Polygon",
                "coordinates": [
                    [
                        [west, south],
                        [east, south],
                        [east, north],
                        [west, north],
                        [west, south],
                    ]
                ],
            },
        }

    merged = linemerge(unary_union(outer_lines))
    geometry = mapping(merged)
    if geometry["type"] == "LineString":
        geometry = {"type": "Polygon", "coordinates": [geometry["coordinates"]]}
    elif geometry["type"] == "MultiLineString":
        geometry = {"type": "MultiPolygon", "coordinates": [[[line]] for line in geometry["coordinates"]]}

    return {
        "type": "Feature",
        "properties": {"name": "Grad Zagreb"},
        "geometry": geometry,
    }


def download_registry() -> set[str]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    registry_path = RAW_DIR / "rpj_ulica.csv"
    RAW_DIR.mkdir(parents=True, exist_ok=True)

    if not registry_path.exists():
        response = requests.get(REGISTRY_URL, timeout=60)
        response.raise_for_status()
        registry_path.write_bytes(response.content)

    names: set[str] = set()
    with registry_path.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle, delimiter=";")
        for row in reader:
            street_name = (row.get("UL_IME") or "").strip()
            if street_name:
                names.add(street_name)
    return names


def write_geojson(path: Path, features: list[dict]) -> None:
    path.write_text(
        json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False),
        encoding="utf-8",
    )


def main() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    RAW_DIR.mkdir(parents=True, exist_ok=True)

    print("Fetching major Zagreb streets from Overpass API...")
    major_raw = fetch_overpass(overpass_query_streets(MAJOR_HIGHWAY_REGEX))
    (RAW_DIR / "streets_major_raw.json").write_text(
        json.dumps(major_raw), encoding="utf-8"
    )

    print("Fetching residential Zagreb streets from Overpass API...")
    residential_raw = fetch_overpass(overpass_query_streets(RESIDENTIAL_HIGHWAY_REGEX))
    (RAW_DIR / "streets_residential_raw.json").write_text(
        json.dumps(residential_raw), encoding="utf-8"
    )

    streets_data = merge_osm_results([major_raw, residential_raw])
    (RAW_DIR / "streets_raw.json").write_text(
        json.dumps(streets_data), encoding="utf-8"
    )

    print("Fetching Zagreb boundary...")
    boundary_data = fetch_overpass(overpass_query_boundary())
    (RAW_DIR / "boundary_raw.json").write_text(
        json.dumps(boundary_data), encoding="utf-8"
    )

    print("Downloading official street registry...")
    registry_names = download_registry()

    print("Building street features...")
    all_features = build_street_features(streets_data)
    major_features = [f for f in all_features if f["properties"]["tier"] == "major"]
    residential_features = [
        f for f in all_features if f["properties"]["tier"] == "residential"
    ]

    boundary_feature = build_boundary_feature(boundary_data)
    boundary_collection = {
        "type": "FeatureCollection",
        "features": [boundary_feature] if boundary_feature else [],
    }

    write_geojson(DATA_DIR / "streets-major.geojson", major_features)
    write_geojson(DATA_DIR / "streets-residential.geojson", residential_features)
    write_geojson(DATA_DIR / "streets-all.geojson", all_features)
    (DATA_DIR / "zagreb-boundary.geojson").write_text(
        json.dumps(boundary_collection, ensure_ascii=False),
        encoding="utf-8",
    )

    osm_names = {f["properties"]["name"] for f in all_features}
    missing_in_osm = sorted(registry_names - osm_names)

    manifest = {
        "built_at": datetime.now(timezone.utc).isoformat(),
        "source": "OpenStreetMap via Overpass API",
        "registry_source": REGISTRY_URL,
        "counts": {
            "major": len(major_features),
            "residential": len(residential_features),
            "all_named": len(all_features),
            "registry_total": len(registry_names),
            "registry_missing_in_osm": len(missing_in_osm),
        },
        "missing_in_osm_sample": missing_in_osm[:25],
    }
    (DATA_DIR / "streets-manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    print(f"Major streets: {len(major_features)}")
    print(f"Residential streets: {len(residential_features)}")
    print(f"All named streets: {len(all_features)}")
    print(f"Registry streets missing in OSM: {len(missing_in_osm)}")
    print("Done.")


if __name__ == "__main__":
    main()
