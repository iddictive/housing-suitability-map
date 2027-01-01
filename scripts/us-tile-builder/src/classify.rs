use std::collections::HashMap;

pub const NON_RESIDENTIAL_BUILDINGS: &[&str] = &[
    "commercial",
    "construction",
    "civic",
    "college",
    "garage",
    "garages",
    "greenhouse",
    "hangar",
    "hospital",
    "hotel",
    "industrial",
    "kiosk",
    "office",
    "parking",
    "public",
    "retail",
    "roof",
    "school",
    "service",
    "shed",
    "sports_hall",
    "stadium",
    "train_station",
    "transportation",
    "university",
    "warehouse",
];

const HARD_WATER: &[&str] = &[
    "basin",
    "canal",
    "dock",
    "lagoon",
    "lake",
    "moat",
    "oxbow",
    "pond",
    "reflecting_pool",
    "reservoir",
    "river",
    "stream_pool",
];

const SURFACE_WATERWAYS: &[&str] = &["canal", "dock", "river", "riverbank"];

const ALCOHOL_SHOPS: &[&str] = &[
    "alcohol",
    "wine",
    "beverages",
    "tobacco",
    "e-cigarette",
    "cannabis",
];

const EXCLUDED_GROCERY_MARKERS: &[&str] = &[
    "alcohol",
    "liquor",
    "wine",
    "beer",
    "craft beer",
    "spirits",
    "vodka",
    "whisky",
    "whiskey",
    "smoke shop",
    "smoke &",
    "vape",
    "tobacco",
    "cigar",
    "cannabis",
    "dispensary",
    "dollar tree",
    "dollar general",
    "family dollar",
    "99 cents",
    "cvs",
    "walgreens",
    "rite aid",
    "newsstand",
];

pub fn is_underground(tags: &HashMap<String, String>) -> bool {
    if tags.get("location").map(String::as_str) == Some("underground") {
        return true;
    }
    if tags.get("covered").map(String::as_str) == Some("yes") {
        return true;
    }
    if let Some(t) = tags.get("tunnel") {
        if t != "no" {
            return true;
        }
    }
    if let Some(l) = tags.get("layer") {
        if let Ok(n) = l.parse::<f64>() {
            if n < 0.0 {
                return true;
            }
        }
    }
    false
}

pub fn is_elevated(tags: &HashMap<String, String>) -> bool {
    if let Some(b) = tags.get("bridge") {
        if b != "no" {
            return true;
        }
    }
    if tags.get("embankment").map(String::as_str) == Some("yes") {
        return true;
    }
    if let Some(l) = tags.get("layer") {
        if let Ok(n) = l.parse::<f64>() {
            if n > 0.0 {
                return true;
            }
        }
    }
    false
}

pub fn is_residential_or_unknown_building(tags: &HashMap<String, String>) -> bool {
    let Some(b) = tags.get("building") else {
        return false;
    };
    if b == "no" {
        return false;
    }
    !NON_RESIDENTIAL_BUILDINGS.contains(&b.as_str())
}

pub fn classify_poi(tags: &HashMap<String, String>) -> Option<(&'static str, String)> {
    let amenity = tags.get("amenity").map(String::as_str).unwrap_or("");
    let shop = tags.get("shop").map(String::as_str).unwrap_or("");
    let leisure = tags.get("leisure").map(String::as_str).unwrap_or("");
    let pt = tags.get("public_transport").map(String::as_str).unwrap_or("");
    let rail = tags.get("railway").map(String::as_str).unwrap_or("");

    if matches!(leisure, "park" | "garden" | "nature_reserve") {
        return Some(("parks", leisure.to_string()));
    }
    if matches!(amenity, "bar" | "pub" | "nightclub" | "music_venue") || leisure == "nightclub" {
        let sk = if amenity == "nightclub" || leisure == "nightclub" || amenity == "music_venue" {
            "nightclub"
        } else {
            "bar"
        };
        return Some(("noise", sk.to_string()));
    }
    if matches!(pt, "station" | "stop_position")
        || matches!(rail, "station" | "subway_entrance" | "tram_stop")
    {
        let sk = if !rail.is_empty() { rail } else { pt };
        return Some(("transit", sk.to_string()));
    }
    if matches!(amenity, "cafe" | "pharmacy" | "library") {
        return Some(("groceries", amenity.to_string()));
    }
    if matches!(shop, "bakery" | "books") {
        return Some(("groceries", shop.to_string()));
    }
    if ALCOHOL_SHOPS.contains(&shop) {
        return None;
    }
    if matches!(
        shop,
        "supermarket"
            | "grocery"
            | "greengrocer"
            | "organic"
            | "health_food"
            | "farm"
            | "deli"
            | "butcher"
            | "seafood"
            | "convenience"
    ) {
        let mut combined = String::new();
        for k in ["name", "brand", "operator"] {
            if let Some(v) = tags.get(k) {
                combined.push_str(v);
                combined.push(' ');
            }
        }
        let lower = combined.to_ascii_lowercase();
        if EXCLUDED_GROCERY_MARKERS.iter().any(|m| lower.contains(m)) {
            return None;
        }
        let sk = if shop == "supermarket" {
            "supermarket"
        } else if shop == "convenience" {
            "convenience"
        } else {
            "grocery"
        };
        return Some(("groceries", sk.to_string()));
    }
    None
}

pub fn classify_noise_way(tags: &HashMap<String, String>) -> Option<(&'static str, String)> {
    if is_underground(tags) {
        return None;
    }
    if tags.get("aeroway").map(String::as_str) == Some("runway") {
        return Some(("airport", "runway".to_string()));
    }
    if let Some(rail) = tags.get("railway").map(String::as_str) {
        if rail == "subway" && !is_elevated(tags) {
            return None;
        }
        if matches!(rail, "rail" | "light_rail" | "subway") {
            return Some(("rail", rail.to_string()));
        }
    }
    if let Some(hw) = tags.get("highway").map(String::as_str) {
        if matches!(hw, "motorway" | "trunk" | "primary" | "secondary") {
            return Some(("road", hw.to_string()));
        }
    }
    None
}

pub fn classify_land_penalty(tags: &HashMap<String, String>) -> Option<(&'static str, f64)> {
    let underground = is_underground(tags);
    let natural = tags.get("natural").map(String::as_str).unwrap_or("");
    let place = tags.get("place").map(String::as_str).unwrap_or("");
    let water = tags.get("water").map(String::as_str);
    let waterway = tags.get("waterway").map(String::as_str).unwrap_or("");
    let landuse = tags.get("landuse").map(String::as_str).unwrap_or("");
    let rail = tags.get("railway").map(String::as_str).unwrap_or("");
    let amenity = tags.get("amenity").map(String::as_str).unwrap_or("");
    let hw = tags.get("highway").map(String::as_str).unwrap_or("");
    let leisure = tags.get("leisure").map(String::as_str).unwrap_or("");

    let is_water = matches!(natural, "water" | "bay" | "strait")
        || matches!(place, "sea" | "ocean")
        || water.is_some_and(|w| HARD_WATER.contains(&w))
        || (SURFACE_WATERWAYS.contains(&waterway) && !underground)
        || matches!(landuse, "reservoir" | "basin");
    if is_water {
        return Some(("water", 0.0));
    }
    if tags.contains_key("aeroway") {
        return Some(("airport", 0.0));
    }
    if !underground
        && (rail == "yard"
            || (rail == "station" && tags.get("station").map(String::as_str) != Some("subway"))
            || landuse == "railway")
    {
        return Some(("rail-yard", 0.0));
    }
    if landuse == "industrial"
        || tags.get("power").map(String::as_str) == Some("plant")
        || tags.get("man_made").map(String::as_str) == Some("wastewater_plant")
    {
        return Some(("industrial", 0.0));
    }
    if !underground && matches!(hw, "motorway" | "trunk") {
        return Some(("road", 0.0));
    }
    if matches!(landuse, "commercial" | "retail") {
        return Some(("commercial", 0.76));
    }
    if matches!(amenity, "school" | "university" | "college" | "hospital")
        || matches!(landuse, "education" | "institutional")
    {
        return Some(("civic", 0.78));
    }
    if landuse == "cemetery" || amenity == "grave_yard" {
        return Some(("cemetery", 0.0));
    }
    if landuse == "residential" {
        return Some(("residential", 1.0));
    }
    if matches!(place, "island" | "islet") {
        return Some(("land", 1.0));
    }
    if matches!(landuse, "forest" | "meadow" | "greenfield" | "recreation_ground" | "village_green")
        || matches!(leisure, "park" | "nature_reserve" | "recreation_ground")
        || matches!(natural, "wood" | "wetland")
    {
        return Some(("open-space", 0.48));
    }
    None
}

pub fn inferred_aadt(road_class: &str) -> u32 {
    match road_class {
        "motorway" => 85_000,
        "trunk" => 55_000,
        "primary" => 26_000,
        "secondary" => 11_000,
        _ => 0,
    }
}

pub fn park_strength(area_sqm: f64) -> f64 {
    let v = ((area_sqm.max(0.0).sqrt() - 40.0) / 320.0).clamp(0.05, 1.0);
    (v * 1000.0).round() / 1000.0
}
