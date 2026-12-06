#!/usr/bin/env python3
"""Prepare TripWise destination, attraction and accommodation datasets.

Uses only the Python standard library. Raw inputs are never modified.
"""
from __future__ import annotations
import argparse, csv, json, math, re
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path


def load_json(path: Path):
    with path.open('r', encoding='utf-8') as f:
        return json.load(f)


def save_json(path: Path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write('\n')


def norm_text(value):
    if value is None:
        return None
    if isinstance(value, str):
        value = re.sub(r'\s+', ' ', value).strip()
        return value or None
    return value


def valid_coord(lat, lon):
    try:
        lat, lon = float(lat), float(lon)
        return math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180
    except (TypeError, ValueError):
        return False


def tokens(s):
    return {x for x in re.findall(r'[a-z0-9]+', (s or '').lower()) if len(x) > 2}


def coordinate_name_status(destination_name, display_name):
    if not display_name:
        return 'missing_display_name'
    a, b = tokens(destination_name), tokens(display_name)
    if not a:
        return 'manual_review'
    # A match on at least one meaningful destination token is a weak signal, not proof.
    return 'name_token_match' if a & b else 'manual_review_name_match'


# OSM values are retained in raw_category. This map only normalises broad classes;
# it deliberately does not assert that a feature is a verified tourist attraction.
CATEGORY_MAP = {
    'place_of_worship':'religious_site', 'temple':'religious_site', 'monastery':'religious_site',
    'wayside_shrine':'religious_site', 'wayside_cross':'religious_site', 'chapel':'religious_site',
    'park':'park_or_garden', 'garden':'park_or_garden', 'wood':'park_or_garden', 'grassland':'park_or_garden',
    'nature_reserve':'nature', 'glacier':'nature', 'peak':'nature', 'cave_entrance':'nature',
    'hot_spring':'nature', 'beach':'nature', 'waterfall':'nature', 'lake':'nature',
    'museum':'museum_or_gallery', 'gallery':'museum_or_gallery',
    'artwork':'public_art', 'monument':'heritage_site', 'memorial':'heritage_site',
    'ruins':'heritage_site', 'archaeological_site':'heritage_site', 'castle':'heritage_site',
    'fort':'heritage_site', 'city_gate':'heritage_site', 'tomb':'heritage_site',
    'palace':'heritage_site', 'heritage':'heritage_site', 'heritage_building':'heritage_site',
    'attraction':'attraction', 'viewpoint':'viewpoint', 'zoo':'wildlife_or_zoo',
    'theme_park':'entertainment', 'cave':'nature', 'island':'nature', 'picnic_site':'park_or_garden'
}
REVIEW_CATEGORIES = {
    'yes','no','building','industrial','landuse','public','manor','machine','locomotive',
    'aircraft','cannon','milestone','tree','tree_row','heath','scrub','wreck','cinema',
    'guest_house','camp_site','information','district','boundary','amenity'
}


def main():
    p = argparse.ArgumentParser(description='Clean TripWise JSON datasets and create an audit report.')
    p.add_argument('--raw-dir', default='raw', help='Folder containing the four raw JSON files')
    p.add_argument('--output-dir', default='processed', help='Output folder')
    args = p.parse_args()
    raw, out = Path(args.raw_dir), Path(args.output_dir)

    destinations = load_json(raw/'destinations.json')
    coordinates = load_json(raw/'destination_coordinates.json')
    attraction_doc = load_json(raw/'attractions_osm_raw.json')
    accommodation_doc = load_json(raw/'accommodations_osm_raw.json')
    raw_attractions = attraction_doc.get('attractions', [])
    raw_accommodations = accommodation_doc.get('accommodations', [])

    # Destination master table: one row per supplied destination, regardless of POI coverage.
    destination_ids = set()
    clean_destinations, destination_audit = [], []
    attraction_counts = Counter(str(x.get('destination_id')) for x in raw_attractions)
    accommodation_counts = Counter(str(x.get('destination_id')) for x in raw_accommodations)
    coordinate_count = 0
    for d in destinations:
        did = int(d['destinationId'])
        if did in destination_ids:
            raise ValueError(f'Duplicate destinationId: {did}')
        destination_ids.add(did)
        c = coordinates.get(str(did)) or coordinates.get(did)
        coord_ok = bool(c and valid_coord(c.get('lat'), c.get('lon')))
        if coord_ok:
            coordinate_count += 1
        coord_status = coordinate_name_status(d.get('name'), c.get('display_name') if c else None) if coord_ok else 'missing_or_invalid'
        record = {
            'destination_id': did,
            'name': norm_text(d.get('name')),
            'country': norm_text(d.get('country')),
            'state': norm_text(d.get('state')),
            'region_type': norm_text(d.get('region_type')),
            'types': d.get('types') or [],
            'activities': d.get('activities') or [],
            'accommodations': d.get('accommodations') or [],
            'popularity': d.get('popularity'),
            'popularity_tier': d.get('popularity_tier'),
            'price_level': d.get('price_level'),
            'why_popular': norm_text(d.get('why_popular')),
            'coordinates': ({'latitude': float(c['lat']), 'longitude': float(c['lon']),
                            'display_name': norm_text(c.get('display_name')),
                            'geocoder': c.get('geocoder'), 'osm_type': c.get('osm_type'), 'osm_id': c.get('osm_id')}
                           if coord_ok else None),
            'coordinate_quality': coord_status,
            'attraction_count_raw': attraction_counts.get(str(did), 0),
            'accommodation_count_raw': accommodation_counts.get(str(did), 0),
        }
        clean_destinations.append(record)
        flags = []
        if not coord_ok: flags.append('missing_or_invalid_coordinates')
        elif coord_status == 'manual_review_name_match': flags.append('verify_geocoded_place_matches_destination')
        if record['attraction_count_raw'] == 0: flags.append('no_osm_attraction_records')
        if record['accommodation_count_raw'] == 0: flags.append('no_osm_accommodation_records')
        destination_audit.append({
            'destination_id': did, 'name': record['name'], 'state': record['state'],
            'has_coordinates': coord_ok, 'coordinate_quality': coord_status,
            'attraction_count': record['attraction_count_raw'],
            'accommodation_count': record['accommodation_count_raw'],
            'review_flags': ';'.join(flags) if flags else 'none'
        })

    # Attractions: deduplicate only exact OSM IDs. Similar-name/location pairs are flagged,
    # not silently deleted, because some sites have legitimate node/way/relation representations.
    seen_ids, clean_attractions, review_attractions = set(), [], []
    duplicate_exact_id_count = 0
    name_location_index = defaultdict(list)
    for a in raw_attractions:
        aid = norm_text(a.get('attraction_id'))
        if aid and aid in seen_ids:
            duplicate_exact_id_count += 1
            continue
        if aid: seen_ids.add(aid)
        raw_cat = norm_text(a.get('category')) or 'unknown'
        norm_cat = CATEGORY_MAP.get(raw_cat, 'other')
        name = norm_text(a.get('name'))
        lat, lon = a.get('latitude'), a.get('longitude')
        coord_ok = valid_coord(lat, lon)
        flags = []
        if not name: flags.append('missing_name')
        if not coord_ok: flags.append('missing_or_invalid_coordinates')
        if raw_cat in REVIEW_CATEGORIES or norm_cat == 'other': flags.append('review_osm_category')
        if not aid: flags.append('missing_attraction_id')
        # Flag nearby records with same normalised name within 100m; do not remove them.
        duplicate_candidate = False
        if name and coord_ok:
            key = (str(a.get('destination_id')), re.sub(r'[^a-z0-9]+','',name.lower()))
            for old_lat, old_lon in name_location_index[key]:
                # Haversine distance, metres.
                p1,p2=math.radians(float(lat)),math.radians(old_lat)
                dp=math.radians(float(lat)-old_lat); dl=math.radians(float(lon)-old_lon)
                h=math.sin(dp/2)**2+math.cos(p1)*math.cos(p2)*math.sin(dl/2)**2
                if 6371000*2*math.asin(min(1,math.sqrt(h))) <= 100:
                    duplicate_candidate = True; break
            name_location_index[key].append((float(lat),float(lon)))
        if duplicate_candidate: flags.append('possible_duplicate_same_name_within_100m')
        row = {
            'attraction_id': aid,
            'destination_id': int(a['destination_id']) if a.get('destination_id') is not None else None,
            'destination_name': norm_text(a.get('destination_name')),
            'state': norm_text(a.get('state')),
            'country': norm_text(a.get('country')),
            'name': name,
            'category': norm_cat,
            'raw_category': raw_cat,
            'latitude': float(lat) if coord_ok else None,
            'longitude': float(lon) if coord_ok else None,
            'distance_from_destination_km': a.get('distance_from_destination_km'),
            'description': norm_text(a.get('description')),
            'opening_hours': norm_text(a.get('opening_hours')),
            'website_url': norm_text(a.get('website_url')),
            'image_url': norm_text(a.get('image_url')),
            'fee': norm_text(a.get('fee')),
            'access': norm_text(a.get('access')),
            'operator': norm_text(a.get('operator')),
            'wikidata': norm_text(a.get('wikidata')),
            'wikipedia': norm_text(a.get('wikipedia')),
            'address': norm_text(a.get('address')),
            'source': norm_text(a.get('source')) or 'OpenStreetMap',
            'source_url': norm_text(a.get('source_url')),
            'osm_type': a.get('osm_type'), 'osm_id': a.get('osm_id'),
            'verification_status': 'unverified_osm_candidate',
            'review_flags': flags
        }
        clean_attractions.append(row)
        if flags:
            review_attractions.append(row)

    # Accommodation records: keep them, but make the lack of verification explicit.
    seen_acc, clean_accommodations = set(), []
    duplicate_acc_count = 0
    for a in raw_accommodations:
        aid = norm_text(a.get('accommodation_id'))
        if aid and aid in seen_acc:
            duplicate_acc_count += 1
            continue
        if aid: seen_acc.add(aid)
        lat, lon = a.get('latitude'), a.get('longitude')
        coord_ok = valid_coord(lat, lon)
        flags=[]
        if not norm_text(a.get('name')): flags.append('missing_name')
        if not coord_ok: flags.append('missing_or_invalid_coordinates')
        if a.get('price_per_night') is None: flags.append('price_unavailable')
        if a.get('rating') is None: flags.append('rating_unavailable')
        if not a.get('image_url'): flags.append('image_unavailable')
        if not a.get('website_url'): flags.append('website_unavailable')
        clean_accommodations.append({
            'accommodation_id': aid,
            'destination_id': int(a['destination_id']) if a.get('destination_id') is not None else None,
            'destination_name': norm_text(a.get('destination_name')),
            'state': norm_text(a.get('state')), 'country': norm_text(a.get('country')),
            'name': norm_text(a.get('name')),
            'accommodation_type': norm_text(a.get('accommodation_type')) or 'unknown',
            'price_per_night': a.get('price_per_night'), 'currency': a.get('currency') or 'INR',
            'rating': a.get('rating'), 'rating_count': a.get('rating_count'),
            'amenities': a.get('amenities') or [],
            'latitude': float(lat) if coord_ok else None, 'longitude': float(lon) if coord_ok else None,
            'address': norm_text(a.get('address')), 'website_url': norm_text(a.get('website_url')),
            'image_url': norm_text(a.get('image_url')), 'source': norm_text(a.get('source')) or 'OpenStreetMap',
            'source_url': norm_text(a.get('source_url')), 'osm_type': a.get('osm_type'), 'osm_id': a.get('osm_id'),
            'verification_status': 'unverified_osm_record_not_confirmed_bookable',
            'review_flags': flags
        })

    # Write outputs.
    save_json(out/'destinations_clean.json', {
        'metadata': {'generated_at': datetime.now(timezone.utc).isoformat(), 'record_count': len(clean_destinations),
                     'source': 'provided TripWise destinations.json + destination_coordinates.json',
                     'note': 'All source destinations are retained, including those without coordinates or attractions.'},
        'destinations': clean_destinations})
    save_json(out/'attractions_clean.json', {
        'metadata': {'generated_at': datetime.now(timezone.utc).isoformat(), 'record_count': len(clean_attractions),
                     'source': 'OpenStreetMap via Overpass API', 'license': attraction_doc.get('metadata',{}).get('license'),
                     'attribution': attraction_doc.get('metadata',{}).get('attribution','© OpenStreetMap contributors'),
                     'note': 'Exact duplicate OSM IDs removed only. Similar features are flagged, not silently deleted. All records remain unverified candidates.'},
        'attractions': clean_attractions})
    save_json(out/'attractions_review.json', {
        'metadata': {'record_count': len(review_attractions), 'note': 'Records with one or more review flags; inspect before using for automated itinerary generation.'},
        'attractions': review_attractions})
    save_json(out/'accommodations_clean.json', {
        'metadata': {'generated_at': datetime.now(timezone.utc).isoformat(), 'record_count': len(clean_accommodations),
                     'source': 'OpenStreetMap', 'license': accommodation_doc.get('metadata',{}).get('license'),
                     'attribution': accommodation_doc.get('metadata',{}).get('attribution','© OpenStreetMap contributors'),
                     'note': 'Mapped accommodation candidates; not independently verified, active, available or bookable.'},
        'accommodations': clean_accommodations})

    # Per-destination report and summaries.
    with (out/'destination_quality.csv').open('w', newline='', encoding='utf-8-sig') as f:
        writer=csv.DictWriter(f, fieldnames=list(destination_audit[0].keys()))
        writer.writeheader(); writer.writerows(destination_audit)

    category_counts=Counter(x['category'] for x in clean_attractions)
    raw_category_counts=Counter(x['raw_category'] for x in clean_attractions)
    attraction_field_counts={field:sum(bool(x.get(field)) for x in clean_attractions) for field in
        ['description','opening_hours','website_url','image_url','fee','access','operator','wikidata','wikipedia','address']}
    no_attractions=[x for x in destination_audit if x['attraction_count']==0]
    no_coords=[x for x in destination_audit if not x['has_coordinates']]
    coord_review=[x for x in destination_audit if x['coordinate_quality']=='manual_review_name_match']
    report={
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'input_files': {'destinations':'raw/destinations.json','coordinates':'raw/destination_coordinates.json',
                        'attractions':'raw/attractions_osm_raw.json','accommodations':'raw/accommodations_osm_raw.json'},
        'counts': {'destinations_source':len(destinations),'destinations_clean':len(clean_destinations),
                   'destinations_with_valid_coordinates':coordinate_count,'destinations_without_valid_coordinates':len(no_coords),
                   'destinations_with_name_match_warning':len(coord_review),
                   'destinations_with_at_least_one_attraction':len(destinations)-len(no_attractions),
                   'destinations_without_attraction_records':len(no_attractions),
                   'raw_attractions':len(raw_attractions),'clean_attractions':len(clean_attractions),
                   'attractions_sent_to_review':len(review_attractions),'duplicate_attraction_ids_removed':duplicate_exact_id_count,
                   'raw_accommodations':len(raw_accommodations),'clean_accommodations':len(clean_accommodations),
                   'duplicate_accommodation_ids_removed':duplicate_acc_count,
                   'destinations_with_accommodation_records':len(set(str(x.get('destination_id')) for x in clean_accommodations))},
        'attraction_field_completeness': attraction_field_counts,
        'attraction_normalised_category_counts': dict(category_counts.most_common()),
        'attraction_raw_category_counts': dict(raw_category_counts.most_common()),
        'destinations_without_attractions': no_attractions,
        'destinations_without_coordinates': no_coords,
        'coordinate_name_match_review': coord_review,
        'important_data_limitations': [
            'OpenStreetMap records are community-mapped candidates, not independently verified tourist attractions.',
            'Missing descriptions, opening hours, fees, access details and images must not be invented.',
            'Accommodation records are not proof that a property is active, available or bookable; price and rating fields are mostly absent.',
            'Coordinate name-token matching is only a triage signal. Manually verify flagged locations and important destinations.',
            'The clean files preserve uncertain records with flags rather than silently deleting potentially valid places.'
        ]
    }
    save_json(out/'data_quality_report.json', report)

    print(json.dumps(report['counts'], indent=2))
    print(f"\nOutputs written to: {out.resolve()}")
    print('Review destination_quality.csv and data_quality_report.json before model training.')

if __name__ == '__main__':
    main()
