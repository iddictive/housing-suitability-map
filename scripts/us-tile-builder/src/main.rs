mod classify;
mod geo;

use chrono::Utc;
use classify::{
    classify_land_penalty, classify_noise_way, classify_poi, inferred_aadt,
    is_residential_or_unknown_building, park_strength,
};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use geo::{
    bounds_intersect, build_dilated_seed_mask, clip_polygon, clip_polyline, compute_bbox,
    decode_bitmask_base64, encode_bitmask_base64, expand_bounds_meters, meters_per_deg_lng,
    point_in_ring, polygon_area_sqm, polyline_length_meters, round5, same_pt, simplify_polyline,
    simplify_ring, stitch_rings, LatLng, MapBounds, METERS_PER_DEGREE_LAT,
};
use osmpbf::{Element, ElementReader, RelMemberType};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::env;
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

const SEED_CELL_METERS: f64 = 75.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Poi {
    id: String,
    name: String,
    category: String,
    #[serde(rename = "subKind", skip_serializing_if = "Option::is_none")]
    sub_kind: Option<String>,
    lat: f64,
    lng: f64,
    #[serde(rename = "areaSqm", skip_serializing_if = "Option::is_none")]
    area_sqm: Option<u64>,
    #[serde(rename = "parkStrength", skip_serializing_if = "Option::is_none")]
    park_strength: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    points: Option<Vec<LatLng>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct NoiseSegment {
    id: String,
    name: String,
    kind: String,
    #[serde(rename = "roadClass", skip_serializing_if = "Option::is_none")]
    road_class: Option<String>,
    points: Vec<LatLng>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LandPenaltyArea {
    id: String,
    name: String,
    kind: String,
    points: Vec<LatLng>,
    #[serde(skip_serializing_if = "Option::is_none")]
    holes: Option<Vec<Vec<LatLng>>>,
    #[serde(rename = "maxScore")]
    max_score: f64,
    #[serde(rename = "isLinear", skip_serializing_if = "Option::is_none")]
    is_linear: Option<bool>,
    #[serde(rename = "bufferMeters", skip_serializing_if = "Option::is_none")]
    buffer_meters: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TrafficSegment {
    id: String,
    aadt: u32,
    points: Vec<LatLng>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ResidentialSeedGrid {
    #[serde(rename = "cellSizeMeters")]
    cell_size_meters: f64,
    cols: usize,
    rows: usize,
    bounds: MapBounds,
    #[serde(rename = "maskBase64")]
    mask_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TilePayload {
    v: u32,
    k: String,
    b: MapBounds,
    g: String,
    pois: Vec<Poi>,
    #[serde(rename = "noiseSegments")]
    noise_segments: Vec<NoiseSegment>,
    #[serde(rename = "landPenaltyAreas")]
    land_penalty_areas: Vec<LandPenaltyArea>,
    #[serde(rename = "trafficSegments")]
    traffic_segments: Vec<TrafficSegment>,
    #[serde(rename = "crimeIncidents", default)]
    crime_incidents: Vec<serde_json::Value>,
    #[serde(rename = "noiseComplaints", default)]
    noise_complaints: Vec<LatLng>,
    #[serde(rename = "residentialSeedGrid")]
    residential_seed_grid: Option<ResidentialSeedGrid>,
    #[serde(rename = "buildingTotalCount")]
    building_total_count: usize,
}

#[derive(Debug, Serialize)]
struct TileSummary {
    key: String,
    file: String,
    bytes: usize,
    buildings: usize,
    pois: usize,
    crime: usize,
    bounds: MapBounds,
}

#[derive(Debug, Serialize)]
struct RunSummary {
    state: String,
    tiles: Vec<TileSummary>,
    total_buildings: usize,
    total_bytes: usize,
}

struct KeptWay {
    id: i64,
    tags: HashMap<String, String>,
    refs: Vec<i64>,
}

struct KeptRelation {
    id: i64,
    tags: HashMap<String, String>,
    outer_ways: Vec<i64>,
    inner_ways: Vec<i64>,
}

struct TileAcc {
    bounds: MapBounds,
    pois: Vec<Poi>,
    poi_dedup: HashSet<String>,
    noise_segments: Vec<NoiseSegment>,
    land_areas: Vec<LandPenaltyArea>,
    traffic_segments: Vec<TrafficSegment>,
    seed_cols: usize,
    seed_rows: usize,
    seed_cells: Vec<u8>,
    building_count: usize,
}

impl TileAcc {
    fn new(bounds: MapBounds) -> Self {
        let m_lng = meters_per_deg_lng(bounds);
        let width_m = ((bounds.east - bounds.west) * m_lng).max(SEED_CELL_METERS);
        let height_m = ((bounds.north - bounds.south) * METERS_PER_DEGREE_LAT).max(SEED_CELL_METERS);
        let seed_cols = (width_m / SEED_CELL_METERS).ceil().max(1.0) as usize;
        let seed_rows = (height_m / SEED_CELL_METERS).ceil().max(1.0) as usize;
        Self {
            bounds,
            pois: Vec::new(),
            poi_dedup: HashSet::new(),
            noise_segments: Vec::new(),
            land_areas: Vec::new(),
            traffic_segments: Vec::new(),
            seed_cols,
            seed_rows,
            seed_cells: vec![0u8; seed_cols * seed_rows],
            building_count: 0,
        }
    }

    fn stamp_building(&mut self, lat: f64, lng: f64) {
        let m_lng = meters_per_deg_lng(self.bounds);
        let col = (((lng - self.bounds.west) * m_lng) / SEED_CELL_METERS).floor() as isize;
        let row = (((self.bounds.north - lat) * METERS_PER_DEGREE_LAT) / SEED_CELL_METERS).floor() as isize;
        if col >= 0 && col < self.seed_cols as isize && row >= 0 && row < self.seed_rows as isize {
            self.seed_cells[row as usize * self.seed_cols + col as usize] = 1;
            self.building_count += 1;
        }
    }

    fn push_poi(&mut self, poi: Poi) {
        let is_walk = poi.category == "groceries"
            && matches!(
                poi.sub_kind.as_deref(),
                Some("cafe" | "pharmacy" | "library" | "bakery" | "books")
            );
        let key = if poi.category == "transit" {
            format!(
                "t-{:.4}-{:.4}",
                (poi.lat * 2500.0).round() / 2500.0,
                (poi.lng * 2500.0).round() / 2500.0
            )
        } else if is_walk {
            format!(
                "w-{}-{:.4}-{:.4}",
                poi.sub_kind.as_deref().unwrap_or(""),
                (poi.lat * 1050.0).round() / 1050.0,
                (poi.lng * 1050.0).round() / 1050.0
            )
        } else {
            format!(
                "{}-{}-{:.5}-{:.5}",
                poi.category,
                poi.sub_kind.as_deref().unwrap_or(""),
                poi.lat,
                poi.lng
            )
        };
        if self.poi_dedup.insert(key) {
            self.pois.push(poi);
        }
    }
}

fn tile_key(lat: f64, lng: f64, grid_lat: f64, grid_lng: f64) -> (i32, i32) {
    (
        (lat / grid_lat).floor() as i32,
        (lng / grid_lng).floor() as i32,
    )
}

fn tile_bounds(lat_idx: i32, lng_idx: i32, grid_lat: f64, grid_lng: f64) -> MapBounds {
    MapBounds {
        south: lat_idx as f64 * grid_lat,
        north: (lat_idx + 1) as f64 * grid_lat,
        west: lng_idx as f64 * grid_lng,
        east: (lng_idx + 1) as f64 * grid_lng,
    }
}

fn overlapping_tiles(b: MapBounds, grid_lat: f64, grid_lng: f64) -> Vec<(i32, i32)> {
    let min_lat = (b.south / grid_lat).floor() as i32;
    let max_lat = ((b.north - 1e-9) / grid_lat).floor() as i32;
    let min_lng = (b.west / grid_lng).floor() as i32;
    let max_lng = ((b.east - 1e-9) / grid_lng).floor() as i32;
    // Safety guard against planet/ocean mega-polygons spanning 50+ tiles
    if (max_lat - min_lat) > 28 || (max_lng - min_lng) > 36 {
        return Vec::new();
    }
    let mut out = Vec::new();
    for la in min_lat..=max_lat {
        for ln in min_lng..=max_lng {
            out.push((la, ln));
        }
    }
    out
}

fn lookup_coord(sorted_ids: &[i64], coords: &[(f32, f32)], id: i64) -> Option<LatLng> {
    let idx = sorted_ids.binary_search(&id).ok()?;
    let (lat, lng) = coords[idx];
    if lat.is_nan() || lng.is_nan() {
        return None;
    }
    Some(LatLng {
        lat: lat as f64,
        lng: lng as f64,
    })
}

fn read_existing_tile(path: &Path) -> Option<TilePayload> {
    let file = File::open(path).ok()?;
    let mut dec = GzDecoder::new(BufReader::new(file));
    let mut buf = Vec::new();
    dec.read_to_end(&mut buf).ok()?;
    serde_json::from_slice(&buf).ok()
}

fn merge_tiles(existing: TilePayload, incoming: TilePayload) -> TilePayload {
    fn union_by<T, F: Fn(&T) -> &str>(mut a: Vec<T>, b: Vec<T>, key: F) -> Vec<T> {
        let mut seen: HashSet<String> = a.iter().map(|x| key(x).to_string()).collect();
        for item in b {
            if seen.insert(key(&item).to_string()) {
                a.push(item);
            }
        }
        a
    }

    let merged_grid = match (existing.residential_seed_grid, incoming.residential_seed_grid) {
        (Some(ea), Some(eb)) if ea.cols == eb.cols && ea.rows == eb.rows => {
            let cells = ea.cols * ea.rows;
            let mut ba = decode_bitmask_base64(&ea.mask_base64, cells);
            let bb = decode_bitmask_base64(&eb.mask_base64, cells);
            for i in 0..cells {
                ba[i] |= bb[i];
            }
            Some(ResidentialSeedGrid {
                cell_size_meters: ea.cell_size_meters,
                cols: ea.cols,
                rows: ea.rows,
                bounds: ea.bounds,
                mask_base64: encode_bitmask_base64(&ba),
            })
        }
        (Some(ea), None) => Some(ea),
        (_, Some(eb)) => Some(eb),
        (None, None) => None,
    };

    let mut crime = existing.crime_incidents;
    let mut crime_ids: HashSet<String> = crime
        .iter()
        .filter_map(|v| v.get("id").and_then(|s| s.as_str()).map(str::to_string))
        .collect();
    for c in incoming.crime_incidents {
        let id = c.get("id").and_then(|s| s.as_str()).unwrap_or("").to_string();
        if id.is_empty() || crime_ids.insert(id) {
            crime.push(c);
        }
    }

    let mut complaints = existing.noise_complaints;
    complaints.extend(incoming.noise_complaints);

    TilePayload {
        v: 1,
        k: incoming.k,
        b: incoming.b,
        g: incoming.g,
        pois: union_by(existing.pois, incoming.pois, |p| &p.id),
        noise_segments: union_by(existing.noise_segments, incoming.noise_segments, |s| &s.id),
        land_penalty_areas: union_by(existing.land_penalty_areas, incoming.land_penalty_areas, |a| &a.id),
        traffic_segments: union_by(existing.traffic_segments, incoming.traffic_segments, |t| &t.id),
        crime_incidents: crime,
        noise_complaints: complaints,
        residential_seed_grid: merged_grid,
        building_total_count: existing.building_total_count.max(incoming.building_total_count),
    }
}

fn default_label(cat: &str) -> &'static str {
    match cat {
        "parks" => "Park",
        "groceries" => "Store",
        "noise" => "Venue",
        "transit" => "Station",
        _ => "Place",
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = env::args().collect();
    let mut pbf_path: Option<PathBuf> = None;
    let mut out_dir: Option<PathBuf> = None;
    let mut state_code = String::from("US");
    let mut grid_lat = 0.25_f64;
    let mut grid_lng = 0.25_f64;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--pbf" => { i += 1; pbf_path = args.get(i).map(PathBuf::from); }
            "--out-dir" => { i += 1; out_dir = args.get(i).map(PathBuf::from); }
            "--state" => { i += 1; if let Some(v) = args.get(i) { state_code = v.clone(); } }
            "--grid-lat" => { i += 1; if let Some(v) = args.get(i) { grid_lat = v.parse()?; } }
            "--grid-lng" => { i += 1; if let Some(v) = args.get(i) { grid_lng = v.parse()?; } }
            _ => {}
        }
        i += 1;
    }

    let pbf_path = pbf_path.ok_or("--pbf required")?;
    let out_dir = out_dir.ok_or("--out-dir required")?;
    let tiles_dir = out_dir.join("tiles/z025");
    fs::create_dir_all(&tiles_dir)?;

    let mut tiles: BTreeMap<(i32, i32), TileAcc> = BTreeMap::new();
    let mut building_first_nodes: Vec<i64> = Vec::new();
    let mut kept_ways: Vec<KeptWay> = Vec::new();
    let mut kept_relations: Vec<KeptRelation> = Vec::new();
    let mut rel_member_way_ids: HashSet<i64> = HashSet::new();

    // Pass 1: collect POI nodes, relevant ways, building representative nodes, and multipolygon relations.
    let reader1 = ElementReader::from_path(&pbf_path)?;
    reader1.for_each(|el| match el {
        Element::DenseNode(dn) => {
            let mut tags = HashMap::new();
            for (k, v) in dn.tags() {
                tags.insert(k.to_string(), v.to_string());
            }
            if tags.is_empty() {
                return;
            }
            if let Some((cat, sub_kind)) = classify_poi(&tags) {
                let lat = dn.lat();
                let lng = dn.lon();
                let is_walk = cat == "groceries"
                    && matches!(sub_kind.as_str(), "cafe" | "pharmacy" | "library" | "bakery" | "books");
                let name = if is_walk {
                    sub_kind.clone()
                } else {
                    tags.get("name")
                        .cloned()
                        .unwrap_or_else(|| default_label(cat).to_string())
                };
                let tk = tile_key(lat, lng, grid_lat, grid_lng);
                let tb = tile_bounds(tk.0, tk.1, grid_lat, grid_lng);
                let acc = tiles.entry(tk).or_insert_with(|| TileAcc::new(tb));
                acc.push_poi(Poi {
                    id: format!("n{}", dn.id()),
                    name,
                    category: cat.to_string(),
                    sub_kind: Some(sub_kind),
                    lat: round5(lat),
                    lng: round5(lng),
                    area_sqm: None,
                    park_strength: if cat == "parks" { Some(park_strength(0.0)) } else { None },
                    points: None,
                });
            }
        }
        Element::Node(n) => {
            let mut tags = HashMap::new();
            for (k, v) in n.tags() {
                tags.insert(k.to_string(), v.to_string());
            }
            if tags.is_empty() {
                return;
            }
            if let Some((cat, sub_kind)) = classify_poi(&tags) {
                let lat = n.lat();
                let lng = n.lon();
                let is_walk = cat == "groceries"
                    && matches!(sub_kind.as_str(), "cafe" | "pharmacy" | "library" | "bakery" | "books");
                let name = if is_walk {
                    sub_kind.clone()
                } else {
                    tags.get("name")
                        .cloned()
                        .unwrap_or_else(|| default_label(cat).to_string())
                };
                let tk = tile_key(lat, lng, grid_lat, grid_lng);
                let tb = tile_bounds(tk.0, tk.1, grid_lat, grid_lng);
                let acc = tiles.entry(tk).or_insert_with(|| TileAcc::new(tb));
                acc.push_poi(Poi {
                    id: format!("n{}", n.id()),
                    name,
                    category: cat.to_string(),
                    sub_kind: Some(sub_kind),
                    lat: round5(lat),
                    lng: round5(lng),
                    area_sqm: None,
                    park_strength: if cat == "parks" { Some(park_strength(0.0)) } else { None },
                    points: None,
                });
            }
        }
        Element::Way(w) => {
            let mut tags = HashMap::new();
            for (k, v) in w.tags() {
                tags.insert(k.to_string(), v.to_string());
            }
            if tags.is_empty() {
                return;
            }
            if is_residential_or_unknown_building(&tags) {
                if let Some(first_ref) = w.refs().next() {
                    building_first_nodes.push(first_ref);
                }
            }
            let keep = classify_poi(&tags).is_some()
                || classify_noise_way(&tags).is_some()
                || classify_land_penalty(&tags).is_some();
            if keep {
                let refs: Vec<i64> = w.refs().collect();
                if refs.len() >= 2 {
                    kept_ways.push(KeptWay {
                        id: w.id(),
                        tags,
                        refs,
                    });
                }
            }
        }
        Element::Relation(r) => {
            let mut tags = HashMap::new();
            for (k, v) in r.tags() {
                tags.insert(k.to_string(), v.to_string());
            }
            if tags.get("type").map(String::as_str) != Some("multipolygon") {
                return;
            }
            let keep = classify_land_penalty(&tags).is_some()
                || matches!(
                    tags.get("leisure").map(String::as_str),
                    Some("park" | "nature_reserve")
                );
            if !keep {
                return;
            }
            let mut outer_ways = Vec::new();
            let mut inner_ways = Vec::new();
            for m in r.members() {
                if m.member_type == RelMemberType::Way {
                    let role = m.role().unwrap_or("");
                    if role == "inner" {
                        inner_ways.push(m.member_id);
                    } else {
                        outer_ways.push(m.member_id);
                    }
                    rel_member_way_ids.insert(m.member_id);
                }
            }
            if !outer_ways.is_empty() {
                kept_relations.push(KeptRelation {
                    id: r.id(),
                    tags,
                    outer_ways,
                    inner_ways,
                });
            }
        }
    })?;

    // Pass 1b: if multipolygon relations reference untagged member ways, collect their node refs.
    let mut member_way_refs: HashMap<i64, Vec<i64>> = HashMap::new();
    for w in &kept_ways {
        if rel_member_way_ids.contains(&w.id) {
            member_way_refs.insert(w.id, w.refs.clone());
        }
    }
    let missing_rel_ways: HashSet<i64> = rel_member_way_ids
        .iter()
        .copied()
        .filter(|id| !member_way_refs.contains_key(id))
        .collect();
    if !missing_rel_ways.is_empty() {
        let reader1b = ElementReader::from_path(&pbf_path)?;
        reader1b.for_each(|el| {
            if let Element::Way(w) = el {
                if missing_rel_ways.contains(&w.id()) {
                    let refs: Vec<i64> = w.refs().collect();
                    if refs.len() >= 2 {
                        member_way_refs.insert(w.id(), refs);
                    }
                }
            }
        })?;
    }

    // Collect & deduplicate ALL needed node IDs (compact sorted Vec<i64> -> minimal RAM).
    let mut needed_ids: Vec<i64> = Vec::with_capacity(
        building_first_nodes.len() + kept_ways.len() * 8 + member_way_refs.len() * 8,
    );
    needed_ids.extend_from_slice(&building_first_nodes);
    for w in &kept_ways {
        needed_ids.extend_from_slice(&w.refs);
    }
    for refs in member_way_refs.values() {
        needed_ids.extend_from_slice(refs);
    }
    needed_ids.sort_unstable();
    needed_ids.dedup();

    // Pass 2: resolve coordinates ONLY for needed_ids.
    let mut coords: Vec<(f32, f32)> = vec![(f32::NAN, f32::NAN); needed_ids.len()];
    if !needed_ids.is_empty() {
        let reader2 = ElementReader::from_path(&pbf_path)?;
        reader2.for_each(|el| match el {
            Element::DenseNode(dn) => {
                if let Ok(idx) = needed_ids.binary_search(&dn.id()) {
                    coords[idx] = (dn.lat() as f32, dn.lon() as f32);
                }
            }
            Element::Node(n) => {
                if let Ok(idx) = needed_ids.binary_search(&n.id()) {
                    coords[idx] = (n.lat() as f32, n.lon() as f32);
                }
            }
            _ => {}
        })?;
    }

    // Stamp all residential/unknown buildings into their tiles' 75m seed grids.
    for nid in building_first_nodes {
        if let Some(pt) = lookup_coord(&needed_ids, &coords, nid) {
            let tk = tile_key(pt.lat, pt.lng, grid_lat, grid_lng);
            let tb = tile_bounds(tk.0, tk.1, grid_lat, grid_lng);
            let acc = tiles.entry(tk).or_insert_with(|| TileAcc::new(tb));
            acc.stamp_building(pt.lat, pt.lng);
        }
    }

    // Process kept ways into intersecting tiles.
    for w in &kept_ways {
        let pts: Vec<LatLng> = w
            .refs
            .iter()
            .filter_map(|&id| lookup_coord(&needed_ids, &coords, id))
            .collect();
        if pts.len() < 2 {
            continue;
        }
        let Some(bbox) = compute_bbox(&pts) else {
            continue;
        };
        let is_closed = pts.len() >= 4 && same_pt(pts[0], *pts.last().unwrap());

        // 1. Way POI (parks, supermarkets, stations, bars)
        if let Some((cat, sub_kind)) = classify_poi(&w.tags) {
            let center = LatLng {
                lat: (bbox.south + bbox.north) * 0.5,
                lng: (bbox.west + bbox.east) * 0.5,
            };
            let tk = tile_key(center.lat, center.lng, grid_lat, grid_lng);
            let tb = tile_bounds(tk.0, tk.1, grid_lat, grid_lng);
            let area_sqm = if is_closed {
                polygon_area_sqm(&pts[..pts.len() - 1], tb).round() as u64
            } else {
                0
            };
            if cat == "parks" && sub_kind == "garden" && area_sqm < 1_500 && !w.tags.contains_key("name") {
                // skip tiny unnamed private gardens
            } else {
                let is_walk = cat == "groceries"
                    && matches!(sub_kind.as_str(), "cafe" | "pharmacy" | "library" | "bakery" | "books");
                let name = if is_walk {
                    sub_kind.clone()
                } else {
                    w.tags
                        .get("name")
                        .cloned()
                        .unwrap_or_else(|| default_label(cat).to_string())
                };
                let park_points = if cat == "parks" && is_closed && area_sqm >= 30_000 {
                    let clip_b = expand_bounds_meters(tb, 350.0);
                    let clipped = clip_polygon(&pts[..pts.len() - 1], clip_b);
                    let simp = simplify_ring(&clipped, 45.0, tb);
                    if simp.len() >= 3 { Some(simp) } else { None }
                } else {
                    None
                };
                let acc = tiles.entry(tk).or_insert_with(|| TileAcc::new(tb));
                acc.push_poi(Poi {
                    id: format!("w{}", w.id),
                    name,
                    category: cat.to_string(),
                    sub_kind: Some(sub_kind),
                    lat: round5(center.lat),
                    lng: round5(center.lng),
                    area_sqm: if area_sqm > 0 { Some(area_sqm) } else { None },
                    park_strength: if cat == "parks" { Some(park_strength(area_sqm as f64)) } else { None },
                    points: park_points,
                });
            }
        }

        // 2. Noise & Traffic segments
        if let Some((kind, road_class)) = classify_noise_way(&w.tags) {
            let pad = if kind == "airport" { 4200.0 } else { 450.0 };
            for tk in overlapping_tiles(expand_bounds_meters(bbox, pad), grid_lat, grid_lng) {
                let tb = tile_bounds(tk.0, tk.1, grid_lat, grid_lng);
                let clip_b = expand_bounds_meters(tb, pad);
                for (seg_idx, part) in clip_polyline(&pts, clip_b).into_iter().enumerate() {
                    let simp = simplify_polyline(&part, 18.0, tb);
                    if simp.len() < 2 || polyline_length_meters(&simp, tb) < 60.0 {
                        continue;
                    }
                    let id = if seg_idx == 0 {
                        format!("{state_code}:w{}", w.id)
                    } else {
                        format!("{state_code}:w{}-{}", w.id, seg_idx)
                    };
                    let name = w
                        .tags
                        .get("name")
                        .cloned()
                        .unwrap_or_else(|| road_class.clone());
                    let acc = tiles.entry(tk).or_insert_with(|| TileAcc::new(tb));
                    let aadt = if kind == "road" { inferred_aadt(&road_class) } else { 0 };
                    if aadt >= 11_000 {
                        acc.traffic_segments.push(TrafficSegment {
                            id: format!("osm-{id}"),
                            aadt,
                            points: simp.clone(),
                        });
                    }
                    acc.noise_segments.push(NoiseSegment {
                        id,
                        name,
                        kind: kind.to_string(),
                        road_class: Some(road_class.clone()),
                        points: simp,
                    });
                }
            }
        }

        // 3. Land penalty areas (linear expressways/rivers + polygons)
        if let Some((kind, max_score)) = classify_land_penalty(&w.tags) {
            let is_linear = (kind == "road" || kind == "water") && !is_closed;
            let pad = 350.0;
            for tk in overlapping_tiles(expand_bounds_meters(bbox, pad), grid_lat, grid_lng) {
                let tb = tile_bounds(tk.0, tk.1, grid_lat, grid_lng);
                let clip_b = expand_bounds_meters(tb, pad);
                let name = w
                    .tags
                    .get("name")
                    .cloned()
                    .unwrap_or_else(|| kind.to_string());
                if is_linear {
                    let buf_m = if kind == "road" {
                        12.0
                    } else if matches!(w.tags.get("waterway").map(String::as_str), Some("river" | "riverbank")) {
                        35.0
                    } else {
                        20.0
                    };
                    for (seg_idx, part) in clip_polyline(&pts, clip_b).into_iter().enumerate() {
                        let simp = simplify_polyline(&part, 18.0, tb);
                        if simp.len() < 2 || polyline_length_meters(&simp, tb) < 80.0 {
                            continue;
                        }
                        let acc = tiles.entry(tk).or_insert_with(|| TileAcc::new(tb));
                        acc.land_areas.push(LandPenaltyArea {
                            id: format!("{state_code}:lw{}-{}", w.id, seg_idx),
                            name: name.clone(),
                            kind: kind.to_string(),
                            points: simp,
                            holes: None,
                            max_score,
                            is_linear: Some(true),
                            buffer_meters: Some(buf_m),
                        });
                    }
                } else if is_closed {
                    let ring = &pts[..pts.len() - 1];
                    let clipped = clip_polygon(ring, clip_b);
                    if clipped.len() < 3 {
                        continue;
                    }
                    let min_area = if kind == "open-space" { 15_000.0 } else if kind == "residential" { 12_000.0 } else { 4_000.0 };
                    let area_sqm = polygon_area_sqm(&clipped, tb);
                    if area_sqm < min_area {
                        continue;
                    }
                    let tol = if clipped.len() > 400 { 55.0 } else { 22.0 };
                    let simp = simplify_ring(&clipped, tol, tb);
                    if simp.len() < 3 {
                        continue;
                    }
                    let acc = tiles.entry(tk).or_insert_with(|| TileAcc::new(tb));
                    acc.land_areas.push(LandPenaltyArea {
                        id: format!("{state_code}:pw{}", w.id),
                        name,
                        kind: kind.to_string(),
                        points: simp,
                        holes: None,
                        max_score,
                        is_linear: None,
                        buffer_meters: None,
                    });
                }
            }
        }
    }

    // Process multipolygon relations (major lakes, rivers, islands, airports, large parks/industrial).
    for rel in &kept_relations {
        let Some((kind, max_score)) = classify_land_penalty(&rel.tags) else {
            continue;
        };
        let resolve_segs = |ids: &[i64]| -> Vec<Vec<LatLng>> {
            ids.iter()
                .filter_map(|wid| member_way_refs.get(wid))
                .map(|refs| {
                    refs.iter()
                        .filter_map(|&nid| lookup_coord(&needed_ids, &coords, nid))
                        .collect::<Vec<_>>()
                })
                .filter(|pts| pts.len() >= 2)
                .collect()
        };
        let outers = stitch_rings(resolve_segs(&rel.outer_ways));
        if outers.is_empty() {
            continue;
        }
        let inners = stitch_rings(resolve_segs(&rel.inner_ways));
        let name = rel
            .tags
            .get("name")
            .cloned()
            .unwrap_or_else(|| kind.to_string());

        for (o_idx, outer) in outers.iter().enumerate() {
            let Some(bbox) = compute_bbox(outer) else {
                continue;
            };
            let rel_holes: Vec<&Vec<LatLng>> = inners
                .iter()
                .filter(|h| h.first().is_some_and(|&p| point_in_ring(p, outer)))
                .collect();
            for tk in overlapping_tiles(expand_bounds_meters(bbox, 350.0), grid_lat, grid_lng) {
                let tb = tile_bounds(tk.0, tk.1, grid_lat, grid_lng);
                let clip_b = expand_bounds_meters(tb, 350.0);
                let clipped = clip_polygon(outer, clip_b);
                if clipped.len() < 3 {
                    continue;
                }
                let min_area = if kind == "open-space" { 20_000.0 } else { 5_000.0 };
                if polygon_area_sqm(&clipped, tb) < min_area {
                    continue;
                }
                let tol = if clipped.len() > 400 { 55.0 } else { 24.0 };
                let simp_outer = simplify_ring(&clipped, tol, tb);
                if simp_outer.len() < 3 {
                    continue;
                }
                let mut simp_holes = Vec::new();
                for h in &rel_holes {
                    let Some(hb) = compute_bbox(h) else { continue };
                    if !bounds_intersect(hb, clip_b) { continue; }
                    let ch = clip_polygon(h, clip_b);
                    if ch.len() < 3 || polygon_area_sqm(&ch, tb) < 8_000.0 { continue; }
                    let sh = simplify_ring(&ch, tol.max(30.0), tb);
                    if sh.len() >= 3 {
                        simp_holes.push(sh);
                    }
                }
                let acc = tiles.entry(tk).or_insert_with(|| TileAcc::new(tb));
                acc.land_areas.push(LandPenaltyArea {
                    id: format!("{state_code}:pr{}-{}", rel.id, o_idx),
                    name: name.clone(),
                    kind: kind.to_string(),
                    points: simp_outer,
                    holes: if simp_holes.is_empty() { None } else { Some(simp_holes) },
                    max_score,
                    is_linear: None,
                    buffer_meters: None,
                });
            }
        }
    }

    let now_iso = Utc::now().to_rfc3339();
    let mut summaries = Vec::new();
    let mut total_buildings = 0usize;
    let mut total_bytes = 0usize;

    for ((la, ln), acc) in tiles {
        // Skip empty uninhabited desert/ocean tiles (zero buildings and < 3 POIs)
        if acc.building_count == 0 && acc.pois.len() < 3 {
            continue;
        }
        let key = format!("{la}_{ln}");
        let file_rel = format!("tiles/z025/{key}.json.gz");
        let file_path = out_dir.join(&file_rel);

        let seed_grid = if acc.building_count > 0 {
            let dilated = build_dilated_seed_mask(
                &acc.seed_cells,
                acc.seed_cols,
                acc.seed_rows,
                SEED_CELL_METERS,
            );
            Some(ResidentialSeedGrid {
                cell_size_meters: SEED_CELL_METERS,
                cols: acc.seed_cols,
                rows: acc.seed_rows,
                bounds: acc.bounds,
                mask_base64: encode_bitmask_base64(&dilated),
            })
        } else {
            None
        };

        let incoming = TilePayload {
            v: 1,
            k: key.clone(),
            b: acc.bounds,
            g: now_iso.clone(),
            pois: acc.pois,
            noise_segments: acc.noise_segments,
            land_penalty_areas: acc.land_areas,
            traffic_segments: acc.traffic_segments,
            crime_incidents: Vec::new(),
            noise_complaints: Vec::new(),
            residential_seed_grid: seed_grid,
            building_total_count: acc.building_count,
        };

        // Seamlessly merge with any previously written tile (e.g. neighboring state border tile!)
        let final_tile = if let Some(existing) = read_existing_tile(&file_path) {
            merge_tiles(existing, incoming)
        } else {
            incoming
        };

        let json_bytes = serde_json::to_vec(&final_tile)?;
        let tmp_path = tiles_dir.join(format!(".{key}.{}.tmp", std::process::id()));
        let mut gz = GzEncoder::new(BufWriter::new(File::create(&tmp_path)?), Compression::default());
        gz.write_all(&json_bytes)?;
        let writer = gz.finish()?;
        drop(writer);
        let compressed_size = fs::metadata(&tmp_path)?.len() as usize;
        fs::rename(&tmp_path, &file_path)?;

        total_buildings += final_tile.building_total_count;
        total_bytes += compressed_size;
        summaries.push(TileSummary {
            key,
            file: file_rel,
            bytes: compressed_size,
            buildings: final_tile.building_total_count,
            pois: final_tile.pois.len(),
            crime: final_tile.crime_incidents.len(),
            bounds: final_tile.b,
        });
    }

    let summary = RunSummary {
        state: state_code,
        tiles: summaries,
        total_buildings,
        total_bytes,
    };
    println!("{}", serde_json::to_string(&summary)?);
    Ok(())
}
