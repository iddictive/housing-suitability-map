use serde::{Deserialize, Serialize};

pub const METERS_PER_DEGREE_LAT: f64 = 111_320.0;
pub const RESIDENTIAL_BUILDING_EVIDENCE_METERS: f64 = 95.0;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct LatLng {
    pub lat: f64,
    pub lng: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct MapBounds {
    pub south: f64,
    pub west: f64,
    pub north: f64,
    pub east: f64,
}

pub fn round5(v: f64) -> f64 {
    (v * 1e5).round() / 1e5
}

pub fn round_pt(p: LatLng) -> LatLng {
    LatLng {
        lat: round5(p.lat),
        lng: round5(p.lng),
    }
}

pub fn meters_per_deg_lng(b: MapBounds) -> f64 {
    let ref_lat = (b.south + b.north) * 0.5;
    (METERS_PER_DEGREE_LAT * (ref_lat * std::f64::consts::PI / 180.0).cos()).max(1.0)
}

pub fn expand_bounds_meters(b: MapBounds, meters: f64) -> MapBounds {
    let lat_pad = meters / METERS_PER_DEGREE_LAT;
    let lng_pad = meters / meters_per_deg_lng(b);
    MapBounds {
        south: b.south - lat_pad,
        west: b.west - lng_pad,
        north: b.north + lat_pad,
        east: b.east + lng_pad,
    }
}

pub fn compute_bbox(pts: &[LatLng]) -> Option<MapBounds> {
    if pts.is_empty() {
        return None;
    }
    let mut south = f64::INFINITY;
    let mut west = f64::INFINITY;
    let mut north = f64::NEG_INFINITY;
    let mut east = f64::NEG_INFINITY;
    for p in pts {
        if p.lat < south { south = p.lat; }
        if p.lat > north { north = p.lat; }
        if p.lng < west { west = p.lng; }
        if p.lng > east { east = p.lng; }
    }
    Some(MapBounds { south, west, north, east })
}

pub fn bounds_intersect(a: MapBounds, b: MapBounds) -> bool {
    a.south <= b.north && a.north >= b.south && a.west <= b.east && a.east >= b.west
}

pub fn bounds_contain_bounds(outer: MapBounds, inner: MapBounds) -> bool {
    inner.south >= outer.south
        && inner.west >= outer.west
        && inner.north <= outer.north
        && inner.east <= outer.east
}

pub fn polygon_area_sqm(pts: &[LatLng], ref_bounds: MapBounds) -> f64 {
    if pts.len() < 3 {
        return 0.0;
    }
    let m_lng = meters_per_deg_lng(ref_bounds);
    let mut area = 0.0;
    for i in 0..pts.len() {
        let a = pts[i];
        let b = pts[(i + 1) % pts.len()];
        let x1 = (a.lng - ref_bounds.west) * m_lng;
        let y1 = (ref_bounds.north - a.lat) * METERS_PER_DEGREE_LAT;
        let x2 = (b.lng - ref_bounds.west) * m_lng;
        let y2 = (ref_bounds.north - b.lat) * METERS_PER_DEGREE_LAT;
        area += x1 * y2 - x2 * y1;
    }
    area.abs() * 0.5
}

pub fn polyline_length_meters(pts: &[LatLng], ref_bounds: MapBounds) -> f64 {
    if pts.len() < 2 {
        return 0.0;
    }
    let m_lng = meters_per_deg_lng(ref_bounds);
    let mut total = 0.0;
    for w in pts.windows(2) {
        let dx = (w[1].lng - w[0].lng) * m_lng;
        let dy = (w[1].lat - w[0].lat) * METERS_PER_DEGREE_LAT;
        total += dx.hypot(dy);
    }
    total
}

pub fn point_in_ring(point: LatLng, ring: &[LatLng]) -> bool {
    let mut inside = false;
    let x = point.lng;
    let y = point.lat;
    let mut j = ring.len().saturating_sub(1);
    for i in 0..ring.len() {
        let pi = ring[i];
        let pj = ring[j];
        if (pi.lat > y) != (pj.lat > y)
            && x < ((pj.lng - pi.lng) * (y - pi.lat)) / (pj.lat - pi.lat) + pi.lng
        {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn clip_half_plane<F, I>(input: &[LatLng], is_inside: F, intersect: I) -> Vec<LatLng>
where
    F: Fn(LatLng) -> bool,
    I: Fn(LatLng, LatLng) -> LatLng,
{
    if input.len() < 3 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(input.len() + 2);
    let mut prev = *input.last().unwrap();
    let mut prev_in = is_inside(prev);
    for &curr in input {
        let curr_in = is_inside(curr);
        if curr_in {
            if !prev_in {
                out.push(intersect(prev, curr));
            }
            out.push(curr);
        } else if prev_in {
            out.push(intersect(prev, curr));
        }
        prev = curr;
        prev_in = curr_in;
    }
    out
}

pub fn clip_polygon(ring: &[LatLng], b: MapBounds) -> Vec<LatLng> {
    if ring.len() < 3 {
        return Vec::new();
    }
    let Some(bbox) = compute_bbox(ring) else {
        return Vec::new();
    };
    if !bounds_intersect(bbox, b) {
        return Vec::new();
    }
    if bounds_contain_bounds(b, bbox) {
        return ring.to_vec();
    }
    let mut out = clip_half_plane(
        ring,
        |p| p.lng >= b.west,
        |a, c| {
            let d = c.lng - a.lng;
            let t = if d.abs() < 1e-12 { 0.0 } else { (b.west - a.lng) / d };
            LatLng { lat: a.lat + t * (c.lat - a.lat), lng: b.west }
        },
    );
    if out.len() < 3 { return Vec::new(); }
    out = clip_half_plane(
        &out,
        |p| p.lng <= b.east,
        |a, c| {
            let d = c.lng - a.lng;
            let t = if d.abs() < 1e-12 { 0.0 } else { (b.east - a.lng) / d };
            LatLng { lat: a.lat + t * (c.lat - a.lat), lng: b.east }
        },
    );
    if out.len() < 3 { return Vec::new(); }
    out = clip_half_plane(
        &out,
        |p| p.lat >= b.south,
        |a, c| {
            let d = c.lat - a.lat;
            let t = if d.abs() < 1e-12 { 0.0 } else { (b.south - a.lat) / d };
            LatLng { lat: b.south, lng: a.lng + t * (c.lng - a.lng) }
        },
    );
    if out.len() < 3 { return Vec::new(); }
    out = clip_half_plane(
        &out,
        |p| p.lat <= b.north,
        |a, c| {
            let d = c.lat - a.lat;
            let t = if d.abs() < 1e-12 { 0.0 } else { (b.north - a.lat) / d };
            LatLng { lat: b.north, lng: a.lng + t * (c.lng - a.lng) }
        },
    );
    if out.len() >= 3 { out } else { Vec::new() }
}

fn clip_segment(a: LatLng, b: LatLng, bounds: MapBounds) -> Option<(LatLng, LatLng)> {
    let dx = b.lng - a.lng;
    let dy = b.lat - a.lat;
    let mut t0 = 0.0_f64;
    let mut t1 = 1.0_f64;
    let checks = [
        (-dx, a.lng - bounds.west),
        (dx, bounds.east - a.lng),
        (-dy, a.lat - bounds.south),
        (dy, bounds.north - a.lat),
    ];
    for (p, q) in checks {
        if p.abs() < 1e-15 {
            if q < 0.0 {
                return None;
            }
        } else {
            let r = q / p;
            if p < 0.0 {
                if r > t1 { return None; }
                if r > t0 { t0 = r; }
            } else {
                if r < t0 { return None; }
                if r < t1 { t1 = r; }
            }
        }
    }
    Some((
        LatLng { lat: a.lat + t0 * dy, lng: a.lng + t0 * dx },
        LatLng { lat: a.lat + t1 * dy, lng: a.lng + t1 * dx },
    ))
}

pub fn clip_polyline(pts: &[LatLng], bounds: MapBounds) -> Vec<Vec<LatLng>> {
    if pts.len() < 2 {
        return Vec::new();
    }
    let Some(bbox) = compute_bbox(pts) else {
        return Vec::new();
    };
    if !bounds_intersect(bbox, bounds) {
        return Vec::new();
    }
    if bounds_contain_bounds(bounds, bbox) {
        return vec![pts.to_vec()];
    }
    let mut out = Vec::new();
    let mut curr: Vec<LatLng> = Vec::new();
    for w in pts.windows(2) {
        if let Some((s, e)) = clip_segment(w[0], w[1], bounds) {
            if curr.is_empty() {
                curr.push(s);
                curr.push(e);
            } else {
                let last = *curr.last().unwrap();
                if (last.lat - s.lat).abs() < 1e-7 && (last.lng - s.lng).abs() < 1e-7 {
                    curr.push(e);
                } else {
                    if curr.len() >= 2 {
                        out.push(std::mem::take(&mut curr));
                    }
                    curr.push(s);
                    curr.push(e);
                }
            }
        } else if curr.len() >= 2 {
            out.push(std::mem::take(&mut curr));
        } else {
            curr.clear();
        }
    }
    if curr.len() >= 2 {
        out.push(curr);
    }
    out
}

fn pt_to_seg_dist_sq(x: f64, y: f64, ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    let dx = bx - ax;
    let dy = by - ay;
    let len_sq = dx * dx + dy * dy;
    if len_sq == 0.0 {
        return (x - ax).powi(2) + (y - ay).powi(2);
    }
    let t = (((x - ax) * dx + (y - ay) * dy) / len_sq).clamp(0.0, 1.0);
    (x - (ax + t * dx)).powi(2) + (y - (ay + t * dy)).powi(2)
}

pub fn simplify_polyline(pts: &[LatLng], tol_meters: f64, ref_bounds: MapBounds) -> Vec<LatLng> {
    let n = pts.len();
    if n <= 2 || tol_meters <= 0.0 {
        return pts.iter().copied().map(round_pt).collect();
    }
    let m_lng = meters_per_deg_lng(ref_bounds);
    let xs: Vec<f64> = pts.iter().map(|p| (p.lng - ref_bounds.west) * m_lng).collect();
    let ys: Vec<f64> = pts.iter().map(|p| (ref_bounds.north - p.lat) * METERS_PER_DEGREE_LAT).collect();
    let mut keep = vec![false; n];
    keep[0] = true;
    keep[n - 1] = true;
    let tol_sq = tol_meters * tol_meters;
    let mut stack = vec![(0usize, n - 1)];
    while let Some((start, end)) = stack.pop() {
        let mut max_d = -1.0;
        let mut max_i = start;
        for i in (start + 1)..end {
            let d = pt_to_seg_dist_sq(xs[i], ys[i], xs[start], ys[start], xs[end], ys[end]);
            if d > max_d {
                max_d = d;
                max_i = i;
            }
        }
        if max_d > tol_sq && max_i > start && max_i < end {
            keep[max_i] = true;
            stack.push((start, max_i));
            stack.push((max_i, end));
        }
    }
    pts.iter()
        .enumerate()
        .filter(|(i, _)| keep[*i])
        .map(|(_, &p)| round_pt(p))
        .collect()
}

pub fn simplify_ring(ring: &[LatLng], tol_meters: f64, ref_bounds: MapBounds) -> Vec<LatLng> {
    if ring.len() <= 4 || tol_meters <= 0.0 {
        return ring.iter().copied().map(round_pt).collect();
    }
    let m_lng = meters_per_deg_lng(ref_bounds);
    let x0 = (ring[0].lng - ref_bounds.west) * m_lng;
    let y0 = (ref_bounds.north - ring[0].lat) * METERS_PER_DEGREE_LAT;
    let mut far_idx = ring.len() / 2;
    let mut max_d = -1.0;
    for (i, p) in ring.iter().enumerate().skip(1) {
        let dx = (p.lng - ref_bounds.west) * m_lng - x0;
        let dy = (ref_bounds.north - p.lat) * METERS_PER_DEGREE_LAT - y0;
        let d = dx * dx + dy * dy;
        if d > max_d {
            max_d = d;
            far_idx = i;
        }
    }
    let a = simplify_polyline(&ring[..=far_idx], tol_meters, ref_bounds);
    let mut second = ring[far_idx..].to_vec();
    second.push(ring[0]);
    let b = simplify_polyline(&second, tol_meters, ref_bounds);
    let mut merged = a;
    if b.len() > 2 {
        merged.extend_from_slice(&b[1..b.len() - 1]);
    }
    if merged.len() >= 3 {
        merged
    } else {
        ring.iter().take(3).copied().map(round_pt).collect()
    }
}

pub fn same_pt(a: LatLng, b: LatLng) -> bool {
    (a.lat - b.lat).abs() < 1e-6 && (a.lng - b.lng).abs() < 1e-6
}

pub fn stitch_rings(segments: Vec<Vec<LatLng>>) -> Vec<Vec<LatLng>> {
    let mut remaining = segments;
    let mut rings = Vec::new();
    while !remaining.is_empty() {
        let mut ring = remaining.remove(0);
        if ring.len() < 2 {
            continue;
        }
        let mut changed = true;
        while changed && !ring.is_empty() {
            changed = false;
            let mut found = None;
            let rs = ring[0];
            let re = *ring.last().unwrap();
            for (i, seg) in remaining.iter().enumerate() {
                if seg.len() < 2 {
                    continue;
                }
                let ss = seg[0];
                let se = *seg.last().unwrap();
                if same_pt(re, ss) {
                    found = Some((i, 0));
                    break;
                } else if same_pt(re, se) {
                    found = Some((i, 1));
                    break;
                } else if same_pt(rs, se) {
                    found = Some((i, 2));
                    break;
                } else if same_pt(rs, ss) {
                    found = Some((i, 3));
                    break;
                }
            }
            if let Some((idx, mode)) = found {
                let mut seg = remaining.remove(idx);
                match mode {
                    0 => ring.extend_from_slice(&seg[1..]),
                    1 => {
                        seg.reverse();
                        ring.extend_from_slice(&seg[1..]);
                    }
                    2 => {
                        seg.pop();
                        seg.extend(ring);
                        ring = seg;
                    }
                    3 => {
                        seg.reverse();
                        seg.pop();
                        seg.extend(ring);
                        ring = seg;
                    }
                    _ => {}
                }
                changed = true;
            }
        }
        if ring.len() > 3 && same_pt(ring[0], *ring.last().unwrap()) {
            ring.pop();
            rings.push(ring);
        }
    }
    rings
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn encode_bitmask_base64(bits: &[u8]) -> String {
    let byte_len = bits.len().div_ceil(8);
    let mut bytes = vec![0u8; byte_len];
    for (i, &bit) in bits.iter().enumerate() {
        if bit != 0 {
            bytes[i >> 3] |= 1 << (i & 7);
        }
    }
    let mut out = String::with_capacity(byte_len.div_ceil(3) * 4);
    let mut i = 0;
    while i < byte_len {
        let b0 = bytes[i] as usize;
        let b1 = if i + 1 < byte_len { bytes[i + 1] as usize } else { 0 };
        let b2 = if i + 2 < byte_len { bytes[i + 2] as usize } else { 0 };
        let triplet = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64[(triplet >> 18) & 63] as char);
        out.push(B64[(triplet >> 12) & 63] as char);
        out.push(if i + 1 < byte_len { B64[(triplet >> 6) & 63] as char } else { '=' });
        out.push(if i + 2 < byte_len { B64[triplet & 63] as char } else { '=' });
        i += 3;
    }
    out
}

pub fn decode_bitmask_base64(b64: &str, expected_cells: usize) -> Vec<u8> {
    let mut lookup = [0u8; 128];
    for (i, &ch) in B64.iter().enumerate() {
        lookup[ch as usize] = i as u8;
    }
    let clean: Vec<u8> = b64.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if clean.is_empty() {
        return vec![0u8; expected_cells];
    }
    let pad = if clean.ends_with(b"==") {
        2
    } else if clean.ends_with(b"=") {
        1
    } else {
        0
    };
    let byte_len = (clean.len() * 3 / 4).saturating_sub(pad);
    let mut bytes = Vec::with_capacity(byte_len);
    let mut i = 0;
    while i + 3 < clean.len() {
        let c0 = lookup[clean[i] as usize] as usize;
        let c1 = lookup[clean[i + 1] as usize] as usize;
        let c2 = if clean[i + 2] == b'=' { 0 } else { lookup[clean[i + 2] as usize] as usize };
        let c3 = if clean[i + 3] == b'=' { 0 } else { lookup[clean[i + 3] as usize] as usize };
        let t = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
        if bytes.len() < byte_len { bytes.push(((t >> 16) & 255) as u8); }
        if bytes.len() < byte_len { bytes.push(((t >> 8) & 255) as u8); }
        if bytes.len() < byte_len { bytes.push((t & 255) as u8); }
        i += 4;
    }
    let mut bits = vec![0u8; expected_cells];
    let total = expected_cells.min(bytes.len() * 8);
    for bit_i in 0..total {
        bits[bit_i] = (bytes[bit_i >> 3] >> (bit_i & 7)) & 1;
    }
    bits
}

pub fn build_dilated_seed_mask(
    seed_cells: &[u8],
    cols: usize,
    rows: usize,
    cell_size_meters: f64,
) -> Vec<u8> {
    let mut mask = vec![0u8; cols * rows];
    let radius_cells = (RESIDENTIAL_BUILDING_EVIDENCE_METERS / cell_size_meters)
        .ceil()
        .max(1.0) as isize;
    let max_d_sq = (RESIDENTIAL_BUILDING_EVIDENCE_METERS / cell_size_meters + 0.35).powi(2);
    let mut offsets = Vec::new();
    for dr in -radius_cells..=radius_cells {
        for dc in -radius_cells..=radius_cells {
            if ((dr * dr + dc * dc) as f64) <= max_d_sq {
                offsets.push((dr, dc));
            }
        }
    }
    for r in 0..rows {
        let row_off = r * cols;
        for c in 0..cols {
            if seed_cells[row_off + c] == 0 {
                continue;
            }
            for &(dr, dc) in &offsets {
                let nr = r as isize + dr;
                let nc = c as isize + dc;
                if nr >= 0 && nr < rows as isize && nc >= 0 && nc < cols as isize {
                    mask[nr as usize * cols + nc as usize] = 1;
                }
            }
        }
    }
    mask
}
