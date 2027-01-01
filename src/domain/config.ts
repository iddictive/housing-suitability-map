import type {
  CityConfig,
  Criterion,
  EvaluationProfile,
  LatLng,
  LoadStage,
  LoadStageId,
  MapBounds,
  Poi,
  PolygonArea,
  RegionOption,
  ScoreBandId,
} from './types'

/**
 * Greater Boston bounding box expanded north to 42.4185 so Boston, Cambridge,
 * Somerville, Brookline, Chelsea, and Winthrop all fall strictly inside the
 * seeded metro bundle for instant zero-network cache hits.
 */
export const BOSTON_BOUNDS: MapBounds = {
  south: 42.2279,
  west: -71.1912,
  north: 42.4185,
  east: -70.9234,
}

export const BOSTON_CENTER: LatLng = {
  lat: 42.3555,
  lng: -71.0605,
}

/** Simplified municipal polygons (Nominatim/OSM) for organic Greater Boston clipping. */
const BOSTON_CITY_RING: LatLng[] = [
  { lat: 42.2829, lng: -71.1912 },
  { lat: 42.2759, lng: -71.183 },
  { lat: 42.2758, lng: -71.1748 },
  { lat: 42.2672, lng: -71.1743 },
  { lat: 42.2551, lng: -71.1586 },
  { lat: 42.2558, lng: -71.1466 },
  { lat: 42.236, lng: -71.1427 },
  { lat: 42.2279, lng: -71.1307 },
  { lat: 42.2344, lng: -71.1226 },
  { lat: 42.2392, lng: -71.1264 },
  { lat: 42.248, lng: -71.1093 },
  { lat: 42.2608, lng: -71.1115 },
  { lat: 42.2598, lng: -71.1028 },
  { lat: 42.2698, lng: -71.0891 },
  { lat: 42.2715, lng: -71.0675 },
  { lat: 42.2672, lng: -71.0618 },
  { lat: 42.2718, lng: -71.0537 },
  { lat: 42.2769, lng: -71.0544 },
  { lat: 42.278, lng: -71.0416 },
  { lat: 42.2894, lng: -71.0353 },
  { lat: 42.3053, lng: -71.0417 },
  { lat: 42.3089, lng: -71.0285 },
  { lat: 42.3053, lng: -71.0099 },
  { lat: 42.3138, lng: -70.9888 },
  { lat: 42.3001, lng: -70.9756 },
  { lat: 42.3012, lng: -70.9491 },
  { lat: 42.311, lng: -70.9375 },
  { lat: 42.3351, lng: -70.9234 },
  { lat: 42.3664, lng: -70.9487 },
  { lat: 42.3543, lng: -70.9739 },
  { lat: 42.3635, lng: -70.9867 },
  { lat: 42.365, lng: -71.0104 },
  { lat: 42.3761, lng: -71.0061 },
  { lat: 42.3871, lng: -70.9859 },
  { lat: 42.3926, lng: -70.9873 },
  { lat: 42.3967, lng: -71.0155 },
  { lat: 42.3842, lng: -71.0267 },
  { lat: 42.3841, lng: -71.0446 },
  { lat: 42.3867, lng: -71.0666 },
  { lat: 42.389, lng: -71.0709 },
  { lat: 42.3953, lng: -71.0674 },
  { lat: 42.3823, lng: -71.081 },
  { lat: 42.3689, lng: -71.064 },
  { lat: 42.369, lng: -71.0695 },
  { lat: 42.3587, lng: -71.078 },
  { lat: 42.3531, lng: -71.1132 },
  { lat: 42.3681, lng: -71.1177 },
  { lat: 42.374, lng: -71.1301 },
  { lat: 42.3612, lng: -71.1481 },
  { lat: 42.3601, lng: -71.1675 },
  { lat: 42.3503, lng: -71.1748 },
  { lat: 42.3401, lng: -71.1667 },
  { lat: 42.3334, lng: -71.1675 },
  { lat: 42.3304, lng: -71.157 },
  { lat: 42.3515, lng: -71.1241 },
  { lat: 42.3498, lng: -71.1065 },
  { lat: 42.3438, lng: -71.1055 },
  { lat: 42.3239, lng: -71.1166 },
  { lat: 42.3227, lng: -71.1237 },
  { lat: 42.2973, lng: -71.1469 },
  { lat: 42.2946, lng: -71.1521 },
  { lat: 42.3038, lng: -71.1647 },
]

const CAMBRIDGE_CITY_RING: LatLng[] = [
  { lat: 42.3865, lng: -71.1604 },
  { lat: 42.3812, lng: -71.1552 },
  { lat: 42.3751, lng: -71.1544 },
  { lat: 42.3736, lng: -71.14 },
  { lat: 42.3651, lng: -71.1437 },
  { lat: 42.3685, lng: -71.1329 },
  { lat: 42.3739, lng: -71.1308 },
  { lat: 42.3684, lng: -71.1179 },
  { lat: 42.3559, lng: -71.1171 },
  { lat: 42.3529, lng: -71.1125 },
  { lat: 42.3544, lng: -71.091 },
  { lat: 42.3591, lng: -71.0773 },
  { lat: 42.369, lng: -71.0695 },
  { lat: 42.3689, lng: -71.064 },
  { lat: 42.374, lng: -71.076 },
  { lat: 42.3743, lng: -71.1031 },
  { lat: 42.4043, lng: -71.1346 },
  { lat: 42.3974, lng: -71.1436 },
  { lat: 42.401, lng: -71.1521 },
  { lat: 42.3945, lng: -71.1585 },
  { lat: 42.3901, lng: -71.1571 },
]

const SOMERVILLE_CITY_RING: LatLng[] = [
  { lat: 42.4043, lng: -71.1346 },
  { lat: 42.3743, lng: -71.1031 },
  { lat: 42.3732, lng: -71.0727 },
  { lat: 42.3802, lng: -71.0757 },
  { lat: 42.381, lng: -71.0807 },
  { lat: 42.3919, lng: -71.0733 },
  { lat: 42.3997, lng: -71.0792 },
  { lat: 42.4005, lng: -71.0967 },
  { lat: 42.3962, lng: -71.1004 },
  { lat: 42.4002, lng: -71.1124 },
  { lat: 42.4051, lng: -71.1155 },
  { lat: 42.4107, lng: -71.128 },
  { lat: 42.4133, lng: -71.1299 },
  { lat: 42.4181, lng: -71.1266 },
  { lat: 42.4168, lng: -71.1316 },
]

const BROOKLINE_CITY_RING: LatLng[] = [
  { lat: 42.3143, lng: -71.1789 },
  { lat: 42.2946, lng: -71.1521 },
  { lat: 42.3021, lng: -71.1402 },
  { lat: 42.3227, lng: -71.1237 },
  { lat: 42.3239, lng: -71.1166 },
  { lat: 42.3404, lng: -71.1106 },
  { lat: 42.3438, lng: -71.1055 },
  { lat: 42.3498, lng: -71.1065 },
  { lat: 42.3498, lng: -71.1286 },
]

const CHELSEA_CITY_RING: LatLng[] = [
  { lat: 42.387, lng: -71.0551 },
  { lat: 42.3842, lng: -71.0267 },
  { lat: 42.3888, lng: -71.0191 },
  { lat: 42.3982, lng: -71.0147 },
  { lat: 42.401, lng: -71.0087 },
  { lat: 42.4059, lng: -71.0262 },
  { lat: 42.4142, lng: -71.0332 },
  { lat: 42.402, lng: -71.0406 },
  { lat: 42.3967, lng: -71.0528 },
  { lat: 42.3927, lng: -71.0497 },
]

const WINTHROP_CITY_RING: LatLng[] = [
  { lat: 42.365, lng: -71.0104 },
  { lat: 42.3635, lng: -70.9867 },
  { lat: 42.3543, lng: -70.9739 },
  { lat: 42.3664, lng: -70.9487 },
  { lat: 42.3869, lng: -70.9245 },
  { lat: 42.4077, lng: -70.9592 },
  { lat: 42.3869, lng: -70.9861 },
  { lat: 42.3851, lng: -70.9938 },
  { lat: 42.3793, lng: -70.9953 },
  { lat: 42.3761, lng: -71.0061 },
]

export const BOSTON_METRO_BOUNDARY_AREAS: PolygonArea[] = [
  { points: BOSTON_CITY_RING },
  { points: CAMBRIDGE_CITY_RING },
  { points: SOMERVILLE_CITY_RING },
  { points: BROOKLINE_CITY_RING },
  { points: CHELSEA_CITY_RING },
  { points: WINTHROP_CITY_RING },
]

export const DEFAULT_CELL_SIZE_METERS = 100
export const RESOLUTION_OPTIONS = [50, 100, 150, 200] as const
export const DEFAULT_OVERLAY_OPACITY = 0.52
export const CRIME_RADIUS_METERS = 220
export const REGISTRY_RISK_RADIUS_METERS = 350
export const API_CACHE_VERSION = 'housing-score-v27'
export const API_CACHE_TTL_MS = 1000 * 60 * 60 * 24
export const API_CACHE_STALE_TTL_MS = 1000 * 60 * 60 * 24 * 7
export const ZONE_SNAPSHOT_TTL_MS = 1000 * 60 * 60 * 24
export const BOSTON_SEED_V2_PATH = 'data/boston-seed.v2.json'
export const US_CHUNKS_BASE_URLS = [
  'https://raw.githubusercontent.com/iddictive/housing-suitability-map/us-data',
  'https://cdn.jsdelivr.net/gh/iddictive/housing-suitability-map@us-data',
] as const
export const US_CHUNK_GRID_LAT_DEG = 0.25
export const US_CHUNK_GRID_LNG_DEG = 0.25
export const MAX_CUSTOM_CHUNK_LAT_SPAN = 0.72
export const MAX_CUSTOM_CHUNK_LNG_SPAN = 0.92
export const MAX_CUSTOM_LIVE_LAT_SPAN = 0.24
export const MAX_CUSTOM_LIVE_LNG_SPAN = 0.3
export const MAJOR_ROAD_HARD_NOISE_METERS = 30
export const MAJOR_ROAD_SOFT_NOISE_METERS = 180
export const RAIL_HARD_NOISE_METERS = 45
export const RAIL_SOFT_NOISE_METERS = 280
export const AIRPORT_HARD_NOISE_METERS = 900
export const AIRPORT_SOFT_NOISE_METERS = 4200
export const TRAFFIC_MAX_AADT = 85_000
export const BUILDING_STORE_LIMIT = 120_000
export const RESIDENTIAL_BUILDING_EVIDENCE_METERS = 95
export const ROAD_SURFACE_NO_GO_BUFFER_METERS = 12
export const METERS_PER_DEGREE_LAT = 111_320
export const CRIME_RESOURCE_ID = 'b973d8cb-eeb2-4e7e-99da-c92938efc9c0'
export const MAX_CITY_LAT_SPAN = 0.16
export const MAX_CITY_LNG_SPAN = 0.2

/**
 * Healthy, CORS-enabled Overpass endpoints in priority order.
 * Broken overpass.kumi.systems (HTTP 504) has been removed.
 */
export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
] as const

export const CITY_OPTIONS: CityConfig[] = [
  {
    id: 'ma-boston',
    countryCode: 'us',
    state: 'MA',
    city: 'Boston',
    bounds: BOSTON_BOUNDS,
    boundaryAreas: BOSTON_METRO_BOUNDARY_AREAS,
    center: { lat: 42.3588, lng: -71.0707 },
    scoreCenter: BOSTON_CENTER,
    checkpoints: [
      { name: 'Back Bay', lat: 42.3503, lng: -71.081 },
      { name: 'Beacon Hill', lat: 42.3588, lng: -71.0707 },
      { name: 'Downtown Crossing', lat: 42.3555, lng: -71.0605 },
      { name: 'South End', lat: 42.3388, lng: -71.0738 },
      { name: 'Fenway', lat: 42.3456, lng: -71.0968 },
      { name: 'Longwood', lat: 42.3385, lng: -71.1065 },
      { name: 'Seaport', lat: 42.3519, lng: -71.0445 },
      { name: 'South Boston', lat: 42.3334, lng: -71.0495 },
      { name: 'Jamaica Plain', lat: 42.3097, lng: -71.1151 },
      { name: 'Dorchester', lat: 42.3016, lng: -71.0676 },
      { name: 'Charlestown', lat: 42.3782, lng: -71.0602 },
      { name: 'East Boston', lat: 42.3751, lng: -71.0392 },
      { name: 'Allston', lat: 42.3539, lng: -71.1325 },
      { name: 'Brighton', lat: 42.3494, lng: -71.1502 },
      { name: 'Brookline Village', lat: 42.3329, lng: -71.1185 },
      { name: 'Coolidge Corner', lat: 42.3424, lng: -71.1212 },
      { name: 'Cambridgeport', lat: 42.3598, lng: -71.1076 },
      { name: 'Harvard Square', lat: 42.3734, lng: -71.1189 },
      { name: 'Kendall Square', lat: 42.3626, lng: -71.0856 },
      { name: 'Somerville', lat: 42.3876, lng: -71.0995 },
    ],
  },
  {
    id: 'ma-cambridge',
    countryCode: 'us',
    state: 'MA',
    city: 'Cambridge',
    bounds: { south: 42.352, west: -71.161, north: 42.4052, east: -71.0635 },
    boundaryAreas: [{ points: CAMBRIDGE_CITY_RING }],
    center: { lat: 42.3736, lng: -71.1097 },
    checkpoints: [
      { name: 'Harvard Square', lat: 42.3734, lng: -71.1189 },
      { name: 'Central Square', lat: 42.3654, lng: -71.1038 },
      { name: 'Kendall Square', lat: 42.3626, lng: -71.0856 },
      { name: 'Porter Square', lat: 42.3884, lng: -71.1191 },
      { name: 'Cambridgeport', lat: 42.3598, lng: -71.1076 },
      { name: 'East Cambridge', lat: 42.3712, lng: -71.0829 },
    ],
  },
  {
    id: 'ma-somerville',
    countryCode: 'us',
    state: 'MA',
    city: 'Somerville',
    bounds: { south: 42.372, west: -71.1355, north: 42.4184, east: -71.0705 },
    boundaryAreas: [{ points: SOMERVILLE_CITY_RING }],
    center: { lat: 42.3876, lng: -71.0995 },
    checkpoints: [
      { name: 'Davis Square', lat: 42.3967, lng: -71.1223 },
      { name: 'Union Square', lat: 42.3797, lng: -71.0954 },
      { name: 'Assembly', lat: 42.3927, lng: -71.0799 },
      { name: 'Winter Hill', lat: 42.3907, lng: -71.0912 },
      { name: 'Magoun Square', lat: 42.3934, lng: -71.1065 },
    ],
  },
  {
    id: 'ma-brookline',
    countryCode: 'us',
    state: 'MA',
    city: 'Brookline',
    bounds: { south: 42.2942, west: -71.1795, north: 42.3515, east: -71.105 },
    boundaryAreas: [{ points: BROOKLINE_CITY_RING }],
    center: { lat: 42.3318, lng: -71.1212 },
    checkpoints: [
      { name: 'Brookline Village', lat: 42.3329, lng: -71.1185 },
      { name: 'Coolidge Corner', lat: 42.3424, lng: -71.1212 },
      { name: 'Washington Square', lat: 42.3391, lng: -71.1343 },
      { name: 'Brookline Hills', lat: 42.3316, lng: -71.1266 },
      { name: 'Chestnut Hill', lat: 42.3207, lng: -71.1571 },
    ],
  },
  {
    id: 'ru-moscow',
    countryCode: 'ru',
    state: 'RU',
    city: 'Moscow',
    bounds: { south: 55.6958, west: 37.5473, north: 55.8158, east: 37.6873 },
    center: { lat: 55.7558, lng: 37.6173 },
    checkpoints: [
      { name: 'Tverskoy', lat: 55.7654, lng: 37.6056 },
      { name: 'Khamovniki', lat: 55.7337, lng: 37.5685 },
      { name: 'Tagansky', lat: 55.7408, lng: 37.6546 },
      { name: 'Presnensky', lat: 55.7602, lng: 37.5629 },
      { name: 'Meshchansky', lat: 55.7796, lng: 37.6274 },
      { name: 'Zamoskvorechye', lat: 55.7357, lng: 37.6286 },
    ],
  },
  {
    id: 'ru-saint-petersburg',
    countryCode: 'ru',
    state: 'RU',
    city: 'Saint Petersburg',
    bounds: { south: 59.8789, west: 30.2451, north: 59.9989, east: 30.3851 },
    center: { lat: 59.9386, lng: 30.3141 },
    checkpoints: [
      { name: 'Admiralteysky', lat: 59.9253, lng: 30.3086 },
      { name: 'Petrogradsky', lat: 59.9653, lng: 30.3115 },
      { name: 'Vasileostrovsky', lat: 59.9425, lng: 30.2592 },
      { name: 'Central district', lat: 59.9343, lng: 30.3351 },
      { name: 'Moskovsky', lat: 59.8893, lng: 30.3186 },
    ],
  },
  {
    id: 'ru-kazan',
    countryCode: 'ru',
    state: 'RU',
    city: 'Kazan',
    bounds: { south: 55.7308, west: 49.0367, north: 55.8508, east: 49.1767 },
    center: { lat: 55.7908, lng: 49.1067 },
    checkpoints: [
      { name: 'Kazan center', lat: 55.7961, lng: 49.1088 },
      { name: 'Vakhitovsky', lat: 55.7836, lng: 49.1233 },
      { name: 'Novo-Savinovsky', lat: 55.8318, lng: 49.1347 },
      { name: 'Privolzhsky', lat: 55.7511, lng: 49.1942 },
      { name: 'Kirovsky', lat: 55.8173, lng: 49.051 },
    ],
  },
  {
    id: 'ru-yekaterinburg',
    countryCode: 'ru',
    state: 'RU',
    city: 'Yekaterinburg',
    bounds: { south: 56.7788, west: 60.5358, north: 56.8988, east: 60.6758 },
    center: { lat: 56.8389, lng: 60.6057 },
    checkpoints: [
      { name: 'Yekaterinburg center', lat: 56.8389, lng: 60.6057 },
      { name: 'VIZ', lat: 56.8372, lng: 60.5606 },
      { name: 'Uralmash', lat: 56.8966, lng: 60.5967 },
      { name: 'Botanichesky', lat: 56.7951, lng: 60.6336 },
      { name: 'Pionersky', lat: 56.8617, lng: 60.6335 },
    ],
  },
]

export const REGION_OPTIONS: RegionOption[] = [
  { code: 'AL', name: 'Alabama', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'AK', name: 'Alaska', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'AZ', name: 'Arizona', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'AR', name: 'Arkansas', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'CA', name: 'California', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'CO', name: 'Colorado', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'CT', name: 'Connecticut', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'DE', name: 'Delaware', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'FL', name: 'Florida', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'GA', name: 'Georgia', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'HI', name: 'Hawaii', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'ID', name: 'Idaho', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'IL', name: 'Illinois', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'IN', name: 'Indiana', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'IA', name: 'Iowa', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'KS', name: 'Kansas', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'KY', name: 'Kentucky', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'LA', name: 'Louisiana', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'ME', name: 'Maine', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'MD', name: 'Maryland', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'MA', name: 'Massachusetts', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'MI', name: 'Michigan', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'MN', name: 'Minnesota', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'MS', name: 'Mississippi', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'MO', name: 'Missouri', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'MT', name: 'Montana', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'NE', name: 'Nebraska', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'NV', name: 'Nevada', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'NH', name: 'New Hampshire', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'NJ', name: 'New Jersey', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'NM', name: 'New Mexico', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'NY', name: 'New York', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'NC', name: 'North Carolina', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'ND', name: 'North Dakota', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'OH', name: 'Ohio', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'OK', name: 'Oklahoma', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'OR', name: 'Oregon', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'PA', name: 'Pennsylvania', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'RI', name: 'Rhode Island', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'SC', name: 'South Carolina', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'SD', name: 'South Dakota', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'TN', name: 'Tennessee', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'TX', name: 'Texas', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'UT', name: 'Utah', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'VT', name: 'Vermont', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'VA', name: 'Virginia', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'WA', name: 'Washington', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'WV', name: 'West Virginia', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'WI', name: 'Wisconsin', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'WY', name: 'Wyoming', countryCode: 'us', countryName: 'USA', supportsPostalCode: true },
  { code: 'RU', name: 'Russia', countryCode: 'ru', countryName: 'Russia', supportsPostalCode: false },
]

export const MAJOR_CITIES_BY_REGION: Record<string, string[]> = {
  AL: ['Birmingham', 'Huntsville', 'Montgomery', 'Mobile', 'Tuscaloosa'],
  AK: ['Anchorage', 'Fairbanks', 'Juneau', 'Wasilla'],
  AZ: ['Phoenix', 'Tucson', 'Mesa', 'Chandler', 'Scottsdale', 'Tempe'],
  AR: ['Little Rock', 'Fayetteville', 'Fort Smith', 'Springdale', 'Jonesboro'],
  CA: ['Los Angeles', 'San Diego', 'San Jose', 'San Francisco', 'Sacramento', 'Oakland', 'Irvine'],
  CO: ['Denver', 'Colorado Springs', 'Aurora', 'Fort Collins', 'Boulder', 'Lakewood'],
  CT: ['Bridgeport', 'New Haven', 'Stamford', 'Hartford', 'Waterbury'],
  DE: ['Wilmington', 'Dover', 'Newark'],
  FL: ['Jacksonville', 'Miami', 'Tampa', 'Orlando', 'St. Petersburg', 'Fort Lauderdale'],
  GA: ['Atlanta', 'Augusta', 'Savannah', 'Columbus', 'Athens'],
  HI: ['Honolulu', 'Hilo', 'Kailua', 'Kapolei'],
  ID: ['Boise', 'Meridian', 'Nampa', 'Idaho Falls', 'Pocatello'],
  IL: ['Chicago', 'Aurora', 'Naperville', 'Joliet', 'Evanston'],
  IN: ['Indianapolis', 'Fort Wayne', 'Evansville', 'South Bend', 'Bloomington'],
  IA: ['Des Moines', 'Cedar Rapids', 'Davenport', 'Sioux City', 'Iowa City'],
  KS: ['Wichita', 'Overland Park', 'Kansas City', 'Olathe', 'Topeka'],
  KY: ['Louisville', 'Lexington', 'Bowling Green', 'Owensboro'],
  LA: ['New Orleans', 'Baton Rouge', 'Shreveport', 'Lafayette', 'Lake Charles'],
  ME: ['Portland', 'Lewiston', 'Bangor', 'South Portland'],
  MD: ['Baltimore', 'Frederick', 'Rockville', 'Gaithersburg', 'Annapolis'],
  MA: ['Boston', 'Cambridge', 'Somerville', 'Brookline', 'Worcester', 'Springfield', 'Lowell'],
  MI: ['Detroit', 'Grand Rapids', 'Ann Arbor', 'Lansing', 'Troy'],
  MN: ['Minneapolis', 'Saint Paul', 'Rochester', 'Duluth', 'Bloomington'],
  MS: ['Jackson', 'Gulfport', 'Southaven', 'Biloxi', 'Hattiesburg'],
  MO: ['Kansas City', 'St. Louis', 'Springfield', 'Columbia', 'Independence'],
  MT: ['Billings', 'Missoula', 'Great Falls', 'Bozeman', 'Helena'],
  NE: ['Omaha', 'Lincoln', 'Bellevue', 'Grand Island'],
  NV: ['Las Vegas', 'Henderson', 'Reno', 'North Las Vegas', 'Sparks'],
  NH: ['Manchester', 'Nashua', 'Concord', 'Dover', 'Portsmouth'],
  NJ: ['Newark', 'Jersey City', 'Paterson', 'Elizabeth', 'Hoboken'],
  NM: ['Albuquerque', 'Las Cruces', 'Santa Fe', 'Rio Rancho'],
  NY: ['New York', 'Buffalo', 'Rochester', 'Yonkers', 'Syracuse', 'Albany'],
  NC: ['Charlotte', 'Raleigh', 'Greensboro', 'Durham', 'Winston-Salem', 'Asheville'],
  ND: ['Fargo', 'Bismarck', 'Grand Forks', 'Minot'],
  OH: ['Columbus', 'Cleveland', 'Cincinnati', 'Toledo', 'Akron', 'Dayton'],
  OK: ['Oklahoma City', 'Tulsa', 'Norman', 'Broken Arrow', 'Edmond'],
  OR: ['Portland', 'Eugene', 'Salem', 'Bend', 'Beaverton'],
  PA: ['Philadelphia', 'Pittsburgh', 'Allentown', 'Harrisburg', 'Erie'],
  RI: ['Providence', 'Warwick', 'Cranston', 'Pawtucket'],
  SC: ['Charleston', 'Columbia', 'Greenville', 'Myrtle Beach', 'Spartanburg'],
  SD: ['Sioux Falls', 'Rapid City', 'Aberdeen', 'Brookings'],
  TN: ['Nashville', 'Memphis', 'Knoxville', 'Chattanooga', 'Franklin'],
  TX: ['Houston', 'San Antonio', 'Dallas', 'Austin', 'Fort Worth', 'Plano'],
  UT: ['Salt Lake City', 'West Valley City', 'Provo', 'Ogden', 'Sandy'],
  VT: ['Burlington', 'South Burlington', 'Rutland', 'Montpelier'],
  VA: ['Virginia Beach', 'Richmond', 'Arlington', 'Alexandria', 'Norfolk'],
  WA: ['Seattle', 'Spokane', 'Tacoma', 'Bellevue', 'Vancouver'],
  WV: ['Charleston', 'Huntington', 'Morgantown', 'Parkersburg'],
  WI: ['Milwaukee', 'Madison', 'Green Bay', 'Kenosha', 'Appleton'],
  WY: ['Cheyenne', 'Casper', 'Laramie', 'Gillette'],
  RU: [
    'Moscow',
    'Saint Petersburg',
    'Kazan',
    'Yekaterinburg',
    'Novosibirsk',
    'Nizhny Novgorod',
    'Samara',
    'Rostov-on-Don',
    'Krasnodar',
    'Perm',
  ],
}

/**
 * Capability-gated criteria: `registry` is marked `optionalWhenEmpty: true` so when
 * `registryRiskPoints` is empty it is hidden from UI controls and excluded from scoring weights.
 */
export const INITIAL_CRITERIA: Criterion[] = [
  { id: 'parks', label: 'Parks', enabled: true, weight: 72, thresholdKm: 1.2, mode: 'nearIsGood' },
  { id: 'groceries', label: 'Groceries', enabled: true, weight: 68, thresholdKm: 1, mode: 'nearIsGood' },
  { id: 'noise', label: 'Noise', enabled: true, weight: 84, thresholdKm: 1.15, mode: 'farIsGood' },
  { id: 'transit', label: 'Transit', enabled: true, weight: 64, thresholdKm: 0.9, mode: 'nearIsGood' },
  { id: 'center', label: 'Center', enabled: true, weight: 48, thresholdKm: 12, mode: 'centerAccess' },
  {
    id: 'crime',
    label: 'Crime',
    enabled: true,
    weight: 96,
    thresholdKm: 1,
    mode: 'belowAverageIsGood',
    optionalWhenEmpty: true,
  },
  {
    id: 'registry',
    label: 'Registry',
    enabled: false,
    weight: 0,
    thresholdKm: 1,
    mode: 'belowAverageIsGood',
    optionalWhenEmpty: true,
  },
]

/**
 * Clean 2x2 scoring profiles (all weights strictly <= 100; resolves 2+2+1 orphan layout).
 */
export const EVALUATION_PROFILES: EvaluationProfile[] = [
  {
    id: 'balanced',
    label: 'Balanced',
    weights: { parks: 72, groceries: 68, noise: 84, transit: 64, center: 48, crime: 96, registry: 70 },
  },
  {
    id: 'quiet',
    label: 'Quiet',
    weights: { parks: 80, groceries: 48, noise: 100, transit: 34, center: 28, crime: 100, registry: 80 },
  },
  {
    id: 'carfree',
    label: 'Car-free',
    weights: { parks: 56, groceries: 84, noise: 68, transit: 100, center: 76, crime: 86, registry: 65 },
  },
  {
    id: 'family',
    label: 'Family',
    weights: { parks: 92, groceries: 74, noise: 94, transit: 48, center: 34, crime: 100, registry: 90 },
  },
]

export const FALLBACK_POIS: Poi[] = [
  { id: 'park-common', name: 'Boston Common', category: 'parks', lat: 42.355, lng: -71.0656 },
  { id: 'park-esplanade', name: 'Charles River Esplanade', category: 'parks', lat: 42.3588, lng: -71.0786 },
  { id: 'park-emerald', name: 'Emerald Necklace', category: 'parks', lat: 42.3429, lng: -71.0972 },
  { id: 'park-jamaica', name: 'Jamaica Pond', category: 'parks', lat: 42.3162, lng: -71.1208 },
  { id: 'park-franklin', name: 'Franklin Park', category: 'parks', lat: 42.303, lng: -71.091 },
  { id: 'grocery-dtx', name: 'Downtown Crossing Market', category: 'groceries', lat: 42.3561, lng: -71.0597 },
  { id: 'grocery-backbay', name: 'Back Bay Market', category: 'groceries', lat: 42.3489, lng: -71.0831 },
  { id: 'grocery-cambridge', name: 'Central Square Market', category: 'groceries', lat: 42.3654, lng: -71.1038 },
  { id: 'grocery-southend', name: 'South End Market', category: 'groceries', lat: 42.3419, lng: -71.0717 },
  { id: 'grocery-jp', name: 'Jamaica Plain Market', category: 'groceries', lat: 42.3097, lng: -71.1151 },
  { id: 'noise-fenway', name: 'Fenway nightlife', category: 'noise', lat: 42.3467, lng: -71.0972 },
  { id: 'noise-seaport', name: 'Seaport nightlife', category: 'noise', lat: 42.3508, lng: -71.0432 },
  { id: 'noise-dtx', name: 'Downtown nightlife', category: 'noise', lat: 42.3554, lng: -71.0622 },
  { id: 'noise-cambridge', name: 'Central Square nightlife', category: 'noise', lat: 42.3655, lng: -71.1034 },
  { id: 'transit-park', name: 'Park Street', category: 'transit', lat: 42.3564, lng: -71.0624 },
  { id: 'transit-backbay', name: 'Back Bay', category: 'transit', lat: 42.3474, lng: -71.0757 },
  { id: 'transit-north', name: 'North Station', category: 'transit', lat: 42.3663, lng: -71.0622 },
  { id: 'transit-ruggles', name: 'Ruggles', category: 'transit', lat: 42.3364, lng: -71.0893 },
  { id: 'transit-south', name: 'South Station', category: 'transit', lat: 42.3523, lng: -71.0552 },
]

export const INITIAL_LOAD_STAGES: Record<LoadStageId, LoadStage> = {
  osm: { label: 'OSM', status: 'idle' },
  crime: { label: 'Crime', status: 'idle' },
  registry: { label: 'Registry', status: 'idle' },
  noise: { label: 'Noise', status: 'idle' },
  traffic: { label: 'Traffic', status: 'idle' },
  buildings: { label: 'Buildings', status: 'idle' },
}

export type ScoreBandDefinition = {
  id: ScoreBandId
  min: number
  max: number
  range: string
  label: string
  color: string
  rgb: readonly [number, number, number]
}

/**
 * High-dynamic-range cartographic score bands:
 * crimson -> terracotta -> amber -> emerald -> teal-cyan -> luminous cerulean blue.
 */
export const SCORE_BANDS: readonly ScoreBandDefinition[] = [
  { id: 'non-residential', min: 0, max: 0, range: '0', label: 'Non-residential', color: '#a8332a', rgb: [168, 51, 42] },
  { id: 'critical', min: 1, max: 20, range: '1-20', label: 'Critical', color: '#c04034', rgb: [192, 64, 52] },
  { id: 'very-poor', min: 21, max: 30, range: '21-30', label: 'Very poor', color: '#d15a3b', rgb: [209, 90, 59] },
  { id: 'poor', min: 31, max: 40, range: '31-40', label: 'Poor', color: '#df7d3a', rgb: [223, 125, 58] },
  { id: 'below-average', min: 41, max: 50, range: '41-50', label: 'Below average', color: '#e5a33c', rgb: [229, 163, 60] },
  { id: 'average', min: 51, max: 60, range: '51-60', label: 'Average', color: '#d8be48', rgb: [216, 190, 72] },
  { id: 'good', min: 61, max: 70, range: '61-70', label: 'Good', color: '#78b85e', rgb: [120, 184, 94] },
  { id: 'very-good', min: 71, max: 80, range: '71-80', label: 'Very good', color: '#39a86c', rgb: [57, 168, 108] },
  { id: 'excellent', min: 81, max: 90, range: '81-90', label: 'Excellent', color: '#1ca8b8', rgb: [28, 168, 184] },
  { id: 'top', min: 91, max: 100, range: '91-100', label: 'Top', color: '#3b8df6', rgb: [59, 141, 246] },
] as const
