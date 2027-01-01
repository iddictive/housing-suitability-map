#!/usr/bin/env node
/**
 * Resumable background collector for precomputed US housing-suitability chunks.
 *
 * Architecture:
 * - Lives on orphan branch `us-data` of `iddictive/housing-suitability-map` via an isolated
 *   local checkout (`~/.cache/housing-suitability-us-data`), so `main` and `gh-pages` stay clean.
 * - Downloads ONE Geofabrik US state `.osm.pbf` at a time into system `/tmp` (deleted right after),
 *   slices all populated `0.25° x 0.25°` tiles locally via native Rust `us-tile-builder` (zero
 *   Overpass rate limits, 100% building footprints + POIs + roads + water + landuse), merges state
 *   border tiles seamlessly, enriches metro tiles with keyless public crime/311 APIs, updates
 *   `manifest.json`, and commits + pushes each completed state to `origin/us-data`.
 *
 * Usage:
 *   node scripts/collect-us-chunks.mjs --states district-of-columbia,massachusetts
 *   node scripts/collect-us-chunks.mjs --all --max-states 2
 *   node scripts/collect-us-chunks.mjs --status
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const RUST_BIN = path.join(REPO_ROOT, 'scripts/us-tile-builder/target/release/us-tile-builder')
const DATA_DIR = path.join(os.homedir(), '.cache/housing-suitability-us-data')
const STATE_DIR = path.join(os.homedir(), '.cache/housing-suitability-us-data-state')
const LOCK_PATH = path.join(STATE_DIR, 'collector.lock')
const PROGRESS_PATH = path.join(STATE_DIR, 'progress.json')
const REMOTE_URL = 'git@github.com:iddictive/housing-suitability-map.git'
const DATA_BRANCH = 'us-data'

/** All 50 US states + DC ordered by urban population priority so top metros land first. */
const US_STATES = [
  { slug: 'district-of-columbia', code: 'DC', geofabrik: 'north-america/us/district-of-columbia-latest.osm.pbf' },
  { slug: 'massachusetts', code: 'MA', geofabrik: 'north-america/us/massachusetts-latest.osm.pbf' },
  { slug: 'new-york', code: 'NY', geofabrik: 'north-america/us/new-york-latest.osm.pbf' },
  { slug: 'new-jersey', code: 'NJ', geofabrik: 'north-america/us/new-jersey-latest.osm.pbf' },
  { slug: 'california', code: 'CA', geofabrik: 'north-america/us/california-latest.osm.pbf' },
  { slug: 'illinois', code: 'IL', geofabrik: 'north-america/us/illinois-latest.osm.pbf' },
  { slug: 'washington', code: 'WA', geofabrik: 'north-america/us/washington-latest.osm.pbf' },
  { slug: 'texas', code: 'TX', geofabrik: 'north-america/us/texas-latest.osm.pbf' },
  { slug: 'florida', code: 'FL', geofabrik: 'north-america/us/florida-latest.osm.pbf' },
  { slug: 'pennsylvania', code: 'PA', geofabrik: 'north-america/us/pennsylvania-latest.osm.pbf' },
  { slug: 'georgia', code: 'GA', geofabrik: 'north-america/us/georgia-latest.osm.pbf' },
  { slug: 'colorado', code: 'CO', geofabrik: 'north-america/us/colorado-latest.osm.pbf' },
  { slug: 'virginia', code: 'VA', geofabrik: 'north-america/us/virginia-latest.osm.pbf' },
  { slug: 'maryland', code: 'MD', geofabrik: 'north-america/us/maryland-latest.osm.pbf' },
  { slug: 'north-carolina', code: 'NC', geofabrik: 'north-america/us/north-carolina-latest.osm.pbf' },
  { slug: 'arizona', code: 'AZ', geofabrik: 'north-america/us/arizona-latest.osm.pbf' },
  { slug: 'oregon', code: 'OR', geofabrik: 'north-america/us/oregon-latest.osm.pbf' },
  { slug: 'minnesota', code: 'MN', geofabrik: 'north-america/us/minnesota-latest.osm.pbf' },
  { slug: 'michigan', code: 'MI', geofabrik: 'north-america/us/michigan-latest.osm.pbf' },
  { slug: 'ohio', code: 'OH', geofabrik: 'north-america/us/ohio-latest.osm.pbf' },
  { slug: 'connecticut', code: 'CT', geofabrik: 'north-america/us/connecticut-latest.osm.pbf' },
  { slug: 'rhode-island', code: 'RI', geofabrik: 'north-america/us/rhode-island-latest.osm.pbf' },
  { slug: 'tennessee', code: 'TN', geofabrik: 'north-america/us/tennessee-latest.osm.pbf' },
  { slug: 'indiana', code: 'IN', geofabrik: 'north-america/us/indiana-latest.osm.pbf' },
  { slug: 'missouri', code: 'MO', geofabrik: 'north-america/us/missouri-latest.osm.pbf' },
  { slug: 'wisconsin', code: 'WI', geofabrik: 'north-america/us/wisconsin-latest.osm.pbf' },
  { slug: 'utah', code: 'UT', geofabrik: 'north-america/us/utah-latest.osm.pbf' },
  { slug: 'nevada', code: 'NV', geofabrik: 'north-america/us/nevada-latest.osm.pbf' },
  { slug: 'south-carolina', code: 'SC', geofabrik: 'north-america/us/south-carolina-latest.osm.pbf' },
  { slug: 'alabama', code: 'AL', geofabrik: 'north-america/us/alabama-latest.osm.pbf' },
  { slug: 'louisiana', code: 'LA', geofabrik: 'north-america/us/louisiana-latest.osm.pbf' },
  { slug: 'kentucky', code: 'KY', geofabrik: 'north-america/us/kentucky-latest.osm.pbf' },
  { slug: 'oklahoma', code: 'OK', geofabrik: 'north-america/us/oklahoma-latest.osm.pbf' },
  { slug: 'iowa', code: 'IA', geofabrik: 'north-america/us/iowa-latest.osm.pbf' },
  { slug: 'kansas', code: 'KS', geofabrik: 'north-america/us/kansas-latest.osm.pbf' },
  { slug: 'arkansas', code: 'AR', geofabrik: 'north-america/us/arkansas-latest.osm.pbf' },
  { slug: 'mississippi', code: 'MS', geofabrik: 'north-america/us/mississippi-latest.osm.pbf' },
  { slug: 'nebraska', code: 'NE', geofabrik: 'north-america/us/nebraska-latest.osm.pbf' },
  { slug: 'new-mexico', code: 'NM', geofabrik: 'north-america/us/new-mexico-latest.osm.pbf' },
  { slug: 'idaho', code: 'ID', geofabrik: 'north-america/us/idaho-latest.osm.pbf' },
  { slug: 'new-hampshire', code: 'NH', geofabrik: 'north-america/us/new-hampshire-latest.osm.pbf' },
  { slug: 'maine', code: 'ME', geofabrik: 'north-america/us/maine-latest.osm.pbf' },
  { slug: 'hawaii', code: 'HI', geofabrik: 'north-america/us/hawaii-latest.osm.pbf' },
  { slug: 'delaware', code: 'DE', geofabrik: 'north-america/us/delaware-latest.osm.pbf' },
  { slug: 'west-virginia', code: 'WV', geofabrik: 'north-america/us/west-virginia-latest.osm.pbf' },
  { slug: 'montana', code: 'MT', geofabrik: 'north-america/us/montana-latest.osm.pbf' },
  { slug: 'south-dakota', code: 'SD', geofabrik: 'north-america/us/south-dakota-latest.osm.pbf' },
  { slug: 'north-dakota', code: 'ND', geofabrik: 'north-america/us/north-dakota-latest.osm.pbf' },
  { slug: 'alaska', code: 'AK', geofabrik: 'north-america/us/alaska-latest.osm.pbf' },
  { slug: 'vermont', code: 'VT', geofabrik: 'north-america/us/vermont-latest.osm.pbf' },
  { slug: 'wyoming', code: 'WY', geofabrik: 'north-america/us/wyoming-latest.osm.pbf' },
]

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`)
}

function crimeSeverityWeight(category = '', description = '') {
  const text = `${category} ${description}`.toLowerCase()
  if (
    /(sick assist|sick\/injured|medical|towed|towing|motor vehicle accident|m\/v accident|m\/v -|m\/v plates|val -|violation of auto law|traffic collision|traffic|lost\/ missing|lost property|found property|property - lost|property - found|property - accidental|investigate person|investigate property|missing person|verbal dispute|service to other|sudden death|death investigation|fire report|landlord|animal incident|license premise|warrant arrest|recovered - mv|recovered vehicle|case closure|courtesy report|non-criminal|administrative|parking|shoplift|fraud|forgery|counterfeit|embezzle|bicycle|theft from building|larceny all others|petit larceny|other-theft|other-crime)/.test(
      text,
    )
  ) {
    return 0
  }
  if (
    /(homicide|murder|manslaughter|shooting|ballistics|firearm|weapon|gun|robbery|aggravated assault|assault - aggravated|felony assault|rape|sex|kidnap|arson|stabbing|strangul|carjack|violent-crime)/.test(
      text,
    )
  ) {
    return 6.0
  }
  if (/(drug|narcotic|controlled substance|prostitution|affray)/.test(text)) {
    return 3.5
  }
  if (
    /(assault|battery|threat|harass|burglary|breaking|auto theft|motor vehicle theft|theft from mv|from vehicle|vehicle-crime|stolen|vandal|malicious|criminal mischief|trespass|disorderly|disturbing the peace|criminal-damage|public-order|anti-social|grand larceny|larceny from)/.test(
      text,
    )
  ) {
    return 1.2
  }
  if (/part one|felony/.test(text)) return 2.0
  return 0.25
}

/** Compact spatial cell aggregation (65m grid) matching Boston seed so crime stays rich & tiny. */
function aggregateCrimeToCells(incidents, cellDeg = 0.0006) {
  const buckets = new Map()
  for (const inc of incidents) {
    const w = inc.severityWeight ?? crimeSeverityWeight(inc.category, inc.description)
    if (w <= 0) continue
    const r = Math.floor(inc.lat / cellDeg)
    const c = Math.floor(inc.lng / cellDeg)
    const k = `${r},${c}`
    let b = buckets.get(k)
    if (!b) {
      b = { latSum: 0, lngSum: 0, wSum: 0, count: 0, topW: -1, category: inc.category, description: inc.description }
      buckets.set(k, b)
    }
    b.latSum += inc.lat * w
    b.lngSum += inc.lng * w
    b.wSum += w
    b.count += 1
    if (w > b.topW) {
      b.topW = w
      b.category = inc.category
      b.description = inc.description
    }
  }
  const out = []
  let idx = 0
  for (const b of buckets.values()) {
    out.push({
      id: `cr-${idx++}`,
      lat: Math.round((b.latSum / b.wSum) * 1e5) / 1e5,
      lng: Math.round((b.lngSum / b.wSum) * 1e5) / 1e5,
      category: b.category || 'Crime',
      description: b.description || 'Incident',
      severityWeight: Math.round(b.wSum * 100) / 100,
    })
  }
  return out
}

async function fetchJsonTimeout(url, timeoutMs = 25_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'housing-suitability-us-collector/1.0' },
      signal: controller.signal,
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

/** Keyless public street-level crime fetchers keyed by US state code. */
async function fetchStateOpenCrime(stateCode) {
  const incidents = []
  const noiseComplaints = []
  const cutoffIso = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

  const tryFetch = async (label, fn) => {
    try {
      const before = incidents.length
      await fn()
      log(`  [crime:${label}] +${incidents.length - before} raw incidents`)
    } catch (err) {
      log(`  [crime:${label}] skipped (${err.message})`)
    }
  }

  if (stateCode === 'MA') {
    // Reuse exact full-year Boston PD crime already calibrated in boston-seed.v2.json if present,
    // else fetch live from Boston CKAN.
    await tryFetch('boston-seed', async () => {
      const seedPath = path.join(REPO_ROOT, 'public/data/boston-seed.v2.json')
      if (fs.existsSync(seedPath)) {
        const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'))
        for (const c of seed?.main?.crimeIncidents ?? []) {
          incidents.push(c)
        }
        return
      }
      const sql = `SELECT "_id","OFFENSE_DESCRIPTION","UCR_PART","Lat","Long" FROM "b973d8cb-eeb2-4e7e-99da-c92938efc9c0" WHERE "Lat" IS NOT NULL AND "Long" IS NOT NULL AND "OCCURRED_ON_DATE" >= '${cutoffIso}' LIMIT 25000`
      const data = await fetchJsonTimeout(`https://data.boston.gov/api/3/action/datastore_search_sql?sql=${encodeURIComponent(sql)}`)
      for (const r of data?.result?.records ?? []) {
        const lat = Number(r.Lat)
        const lng = Number(r.Long)
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
        const w = crimeSeverityWeight(r.UCR_PART ?? '', r.OFFENSE_DESCRIPTION ?? '')
        if (w > 0) incidents.push({ id: `bos-${r._id}`, lat, lng, category: r.UCR_PART ?? '', description: r.OFFENSE_DESCRIPTION ?? '', severityWeight: w })
      }
    })
  } else if (stateCode === 'DC') {
    await tryFetch('dc-mpd', async () => {
      const url = 'https://maps2.dcgis.dc.gov/dcgis/rest/services/FEEDS/MPD/MapServer/8/query?f=json&where=1%3D1&outFields=CCN,OFFENSE,LATITUDE,LONGITUDE&returnGeometry=false&resultRecordCount=2000'
      const data = await fetchJsonTimeout(url)
      for (const [i, f] of (data?.features ?? []).entries()) {
        const a = f.attributes ?? {}
        const lat = Number(a.LATITUDE)
        const lng = Number(a.LONGITUDE)
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
        const off = String(a.OFFENSE ?? '')
        const w = crimeSeverityWeight(off, off)
        if (w > 0) incidents.push({ id: `dc-${a.CCN ?? i}`, lat, lng, category: off, description: off, severityWeight: w })
      }
    })
  } else if (stateCode === 'NY') {
    await tryFetch('nyc-nypd', async () => {
      const url = 'https://data.cityofnewyork.us/resource/5uac-w243.json?$select=cmplnt_num,ofns_desc,law_cat_cd,latitude,longitude&$where=latitude%20IS%20NOT%20NULL%20AND%20longitude%20IS%20NOT%20NULL&$order=cmplnt_fr_dt%20DESC&$limit=30000'
      const rows = await fetchJsonTimeout(url, 35_000)
      for (const [i, r] of rows.entries()) {
        const lat = Number(r.latitude)
        const lng = Number(r.longitude)
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
        const w = crimeSeverityWeight(r.law_cat_cd ?? '', r.ofns_desc ?? '')
        if (w > 0) incidents.push({ id: `nyc-${r.cmplnt_num ?? i}`, lat, lng, category: r.law_cat_cd ?? '', description: r.ofns_desc ?? '', severityWeight: w })
      }
    })
    await tryFetch('nyc-311-noise', async () => {
      const url = 'https://data.cityofnewyork.us/resource/erm2-nwe9.json?$select=latitude,longitude&$where=complaint_type%20like%20%27Noise%25%27%20AND%20latitude%20IS%20NOT%20NULL&$order=created_date%20DESC&$limit=12000'
      const rows = await fetchJsonTimeout(url, 30_000)
      for (const r of rows) {
        const lat = Number(r.latitude)
        const lng = Number(r.longitude)
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          noiseComplaints.push({ lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5 })
        }
      }
    })
  } else if (stateCode === 'CA') {
    await tryFetch('sf-sfpd', async () => {
      const url = `https://data.sfgov.org/resource/wg3w-h783.json?$select=incident_id,incident_category,incident_subcategory,latitude,longitude&$where=incident_datetime%20%3E=%20%27${cutoffIso}T00:00:00%27%20AND%20latitude%20IS%20NOT%20NULL&$order=incident_datetime%20DESC&$limit=20000`
      const rows = await fetchJsonTimeout(url, 35_000)
      for (const [i, r] of rows.entries()) {
        const lat = Number(r.latitude)
        const lng = Number(r.longitude)
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
        const w = crimeSeverityWeight(r.incident_category ?? '', r.incident_subcategory ?? '')
        if (w > 0) incidents.push({ id: `sf-${r.incident_id ?? i}`, lat, lng, category: r.incident_category ?? '', description: r.incident_subcategory ?? '', severityWeight: w })
      }
    })
    await tryFetch('la-lapd', async () => {
      const url = 'https://data.lacity.org/resource/2nrs-mtv8.json?$select=dr_no,crm_cd_desc,lat,lon&$where=lat%20%3E%2033%20AND%20lon%20%3C%20-117&$order=date_occ%20DESC&$limit=20000'
      const rows = await fetchJsonTimeout(url, 35_000)
      for (const [i, r] of rows.entries()) {
        const lat = Number(r.lat)
        const lng = Number(r.lon)
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
        const w = crimeSeverityWeight('LAPD', r.crm_cd_desc ?? '')
        if (w > 0) incidents.push({ id: `la-${r.dr_no ?? i}`, lat, lng, category: 'LAPD', description: r.crm_cd_desc ?? '', severityWeight: w })
      }
    })
  } else if (stateCode === 'IL') {
    await tryFetch('chicago-cpd', async () => {
      const minYear = Math.max(2024, new Date().getFullYear() - 1)
      const url = `https://data.cityofchicago.org/resource/ijzp-q8t2.json?$select=id,primary_type,description,latitude,longitude&$where=year%20%3E=%20${minYear}%20AND%20latitude%20IS%20NOT%20NULL&$order=date%20DESC&$limit=25000`
      const rows = await fetchJsonTimeout(url, 35_000)
      for (const [i, r] of rows.entries()) {
        const lat = Number(r.latitude)
        const lng = Number(r.longitude)
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
        const w = crimeSeverityWeight(r.primary_type ?? '', r.description ?? '')
        if (w > 0) incidents.push({ id: `chi-${r.id ?? i}`, lat, lng, category: r.primary_type ?? '', description: r.description ?? '', severityWeight: w })
      }
    })
  } else if (stateCode === 'WA') {
    await tryFetch('seattle-spd', async () => {
      const url = 'https://data.seattle.gov/resource/tazs-3rd5.json?$select=report_number,offense,offense_sub_category,latitude,longitude&$where=latitude%20%3E%2047&$order=offense_date%20DESC&$limit=20000'
      const rows = await fetchJsonTimeout(url, 35_000)
      for (const [i, r] of rows.entries()) {
        const lat = Number(r.latitude)
        const lng = Number(r.longitude)
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
        const w = crimeSeverityWeight(r.offense ?? '', r.offense_sub_category ?? '')
        if (w > 0) incidents.push({ id: `sea-${r.report_number ?? i}`, lat, lng, category: r.offense ?? '', description: r.offense_sub_category ?? '', severityWeight: w })
      }
    })
  } else if (stateCode === 'TX') {
    await tryFetch('austin-apd', async () => {
      const url = 'https://data.austintexas.gov/resource/fdj4-gpfu.json?$select=incident_report_number,crime_type,latitude,longitude&$where=latitude%20IS%20NOT%20NULL&$order=occ_date_time%20DESC&$limit=15000'
      const rows = await fetchJsonTimeout(url, 35_000)
      for (const [i, r] of rows.entries()) {
        const lat = Number(r.latitude)
        const lng = Number(r.longitude)
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
        const w = crimeSeverityWeight(r.crime_type ?? '', r.crime_type ?? '')
        if (w > 0) incidents.push({ id: `atx-${r.incident_report_number ?? i}`, lat, lng, category: r.crime_type ?? '', description: r.crime_type ?? '', severityWeight: w })
      }
    })
    await tryFetch('dallas-dpd', async () => {
      const url = 'https://www.dallasopendata.com/resource/qv6i-rri7.json?$select=incidentnum,offincident,geocoded_column&$where=geocoded_column%20IS%20NOT%20NULL&$order=date1%20DESC&$limit=15000'
      const rows = await fetchJsonTimeout(url, 35_000)
      for (const [i, r] of rows.entries()) {
        const lat = Number(r.geocoded_column?.latitude)
        const lng = Number(r.geocoded_column?.longitude)
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
        const w = crimeSeverityWeight(r.offincident ?? '', r.offincident ?? '')
        if (w > 0) incidents.push({ id: `dal-${r.incidentnum ?? i}`, lat, lng, category: r.offincident ?? '', description: r.offincident ?? '', severityWeight: w })
      }
    })
  } else if (stateCode === 'PA') {
    await tryFetch('philly-ppd', async () => {
      const sql = `SELECT cartodb_id,text_general_code,point_y,point_x FROM incidents_part1_part2 WHERE dispatch_date >= '${cutoffIso}' AND point_y IS NOT NULL AND point_x IS NOT NULL LIMIT 25000`
      const data = await fetchJsonTimeout(`https://phl.carto.com/api/v2/sql?q=${encodeURIComponent(sql)}`, 35_000)
      for (const r of data?.rows ?? []) {
        const lat = Number(r.point_y)
        const lng = Number(r.point_x)
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
        const w = crimeSeverityWeight(r.text_general_code ?? '', r.text_general_code ?? '')
        if (w > 0) incidents.push({ id: `phl-${r.cartodb_id}`, lat, lng, category: r.text_general_code ?? '', description: r.text_general_code ?? '', severityWeight: w })
      }
    })
  } else if (stateCode === 'MD') {
    await tryFetch('baltimore-bpd', async () => {
      const url = 'https://egisdata.baltimorecity.gov/egis/rest/services/GeoSpatialized_Tables/Part1_Crime/FeatureServer/0/query?f=json&where=Latitude%20%3E%2039&outFields=RowID,Description,Latitude,Longitude&returnGeometry=false&resultRecordCount=15000&orderByFields=CrimeDateTime%20DESC'
      const data = await fetchJsonTimeout(url, 35_000)
      for (const [i, f] of (data?.features ?? []).entries()) {
        const a = f.attributes ?? {}
        const lat = Number(a.Latitude)
        const lng = Number(a.Longitude)
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
        const d = String(a.Description ?? '')
        const w = crimeSeverityWeight(d, d)
        if (w > 0) incidents.push({ id: `bal-${a.RowID ?? i}`, lat, lng, category: d, description: d, severityWeight: w })
      }
    })
  }

  return {
    incidents: stateCode === 'MA' && incidents.length > 0 && incidents[0].id?.startsWith('cell-')
      ? incidents
      : aggregateCrimeToCells(incidents),
    noiseComplaints,
  }
}

function injectCrimeIntoTiles(tileSummaries, crimeIncidents, noiseComplaints) {
  if (crimeIncidents.length === 0 && noiseComplaints.length === 0) return

  const byTileCrime = new Map()
  for (const c of crimeIncidents) {
    const key = `${Math.floor(c.lat / 0.25)}_${Math.floor(c.lng / 0.25)}`
    let arr = byTileCrime.get(key)
    if (!arr) {
      arr = []
      byTileCrime.set(key, arr)
    }
    arr.push(c)
  }

  const byTileNoise = new Map()
  for (const p of noiseComplaints) {
    const key = `${Math.floor(p.lat / 0.25)}_${Math.floor(p.lng / 0.25)}`
    let arr = byTileNoise.get(key)
    if (!arr) {
      arr = []
      byTileNoise.set(key, arr)
    }
    arr.push(p)
  }

  for (const summary of tileSummaries) {
    const cList = byTileCrime.get(summary.key) ?? []
    const nList = byTileNoise.get(summary.key) ?? []
    if (cList.length === 0 && nList.length === 0) continue

    const filePath = path.join(DATA_DIR, summary.file)
    if (!fs.existsSync(filePath)) continue
    const tile = JSON.parse(zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8'))

    if (cList.length > 0) {
      const seen = new Set((tile.crimeIncidents ?? []).map((x) => x.id))
      tile.crimeIncidents = tile.crimeIncidents ?? []
      for (const item of cList) {
        if (!seen.has(item.id)) {
          tile.crimeIncidents.push(item)
          seen.add(item.id)
        }
      }
      summary.crime = tile.crimeIncidents.length
    }
    if (nList.length > 0) {
      tile.noiseComplaints = [...(tile.noiseComplaints ?? []), ...nList]
    }

    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(tile)))
    const tmp = `${filePath}.${process.pid}.tmp`
    fs.writeFileSync(tmp, gz)
    fs.renameSync(tmp, filePath)
    summary.bytes = gz.length
  }
}

function runGit(args, cwd = DATA_DIR, allowFailure = false) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      PATH: `${process.env.PATH ?? '/usr/bin:/bin'}:${os.homedir()}/.local/bin:/opt/homebrew/bin`,
    },
    timeout: 180_000,
  })
  if (res.status !== 0 && !allowFailure) {
    throw new Error(`git ${args.join(' ')} failed (${res.status}): ${res.stderr || res.stdout}`)
  }
  return res
}

function ensureDataCheckout() {
  fs.mkdirSync(STATE_DIR, { recursive: true })
  if (!fs.existsSync(path.join(DATA_DIR, '.git'))) {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    runGit(['init', '-b', DATA_BRANCH], DATA_DIR)
    runGit(['remote', 'add', 'origin', REMOTE_URL], DATA_DIR)
    const fetchRes = runGit(['fetch', '--depth=1', 'origin', DATA_BRANCH], DATA_DIR, true)
    if (fetchRes.status === 0) {
      runGit(['checkout', '-B', DATA_BRANCH, 'FETCH_HEAD'], DATA_DIR)
    } else {
      // First-time orphan branch initialization
      fs.writeFileSync(
        path.join(DATA_DIR, 'README.md'),
        '# Housing Suitability Map — Precomputed US Spatial Chunks (`us-data`)\n\nAuto-generated 0.25° × 0.25° gzipped OSM + open-data chunks consumed by the web app.\n',
      )
      fs.writeFileSync(
        path.join(DATA_DIR, 'manifest.json'),
        JSON.stringify(
          {
            version: 1,
            gridLatDeg: 0.25,
            gridLngDeg: 0.25,
            updatedAt: new Date().toISOString(),
            completedStates: [],
            totalStates: US_STATES.length,
            tiles: {},
          },
          null,
          2,
        ) + '\n',
      )
      runGit(['add', 'README.md', 'manifest.json'], DATA_DIR)
      runGit(['commit', '--no-verify', '-m', 'chore(us-data): initialize US chunk manifest'], DATA_DIR)
      runGit(['push', '-u', 'origin', DATA_BRANCH], DATA_DIR)
    }
  } else {
    // Sync with remote us-data if ahead
    const fetchRes = runGit(['fetch', '--depth=1', 'origin', DATA_BRANCH], DATA_DIR, true)
    if (fetchRes.status === 0) {
      runGit(['reset', '--hard', 'FETCH_HEAD'], DATA_DIR, true)
    }
  }
}

function readManifest() {
  const p = path.join(DATA_DIR, 'manifest.json')
  if (fs.existsSync(p)) {
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  }
  return {
    version: 1,
    gridLatDeg: 0.25,
    gridLngDeg: 0.25,
    updatedAt: new Date().toISOString(),
    completedStates: [],
    totalStates: US_STATES.length,
    tiles: {},
  }
}

function writeManifest(manifest) {
  manifest.updatedAt = new Date().toISOString()
  manifest.totalStates = US_STATES.length
  const p = path.join(DATA_DIR, 'manifest.json')
  const tmp = `${p}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n')
  fs.renameSync(tmp, p)
}

function readProgress() {
  if (fs.existsSync(PROGRESS_PATH)) {
    return JSON.parse(fs.readFileSync(PROGRESS_PATH, 'utf8'))
  }
  return { completed: [], failed: {}, updatedAt: null }
}

function writeProgress(progress) {
  progress.updatedAt = new Date().toISOString()
  fs.mkdirSync(STATE_DIR, { recursive: true })
  const tmp = `${PROGRESS_PATH}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(progress, null, 2) + '\n')
  fs.renameSync(tmp, PROGRESS_PATH)
}

function acquireLock() {
  fs.mkdirSync(STATE_DIR, { recursive: true })
  if (fs.existsSync(LOCK_PATH)) {
    try {
      const existingPid = Number(fs.readFileSync(LOCK_PATH, 'utf8').trim())
      if (existingPid > 0) {
        process.kill(existingPid, 0)
        return false
      }
    } catch {
      // Stale lockfile from crashed/slept process
    }
  }
  fs.writeFileSync(LOCK_PATH, `${process.pid}\n`)
  return true
}

function releaseLock() {
  try {
    if (fs.existsSync(LOCK_PATH) && Number(fs.readFileSync(LOCK_PATH, 'utf8').trim()) === process.pid) {
      fs.unlinkSync(LOCK_PATH)
    }
  } catch {
    // Ignore cleanup errors
  }
}

function downloadPbf(geofabrikRel, destPath) {
  const url = `https://download.geofabrik.de/${geofabrikRel}`
  log(`  downloading ${url}`)
  execFileSync('curl', ['-fsSL', '--retry', '3', '--retry-delay', '5', '-o', destPath, url], {
    stdio: 'inherit',
    timeout: 600_000,
  })
}

async function processState(stateDef, manifest, progress) {
  const tmpPbf = path.join(os.tmpdir(), `hsm-${stateDef.slug}-${process.pid}.osm.pbf`)
  try {
    const t0 = Date.now()
    log(`=== [${stateDef.code}] ${stateDef.slug} ===`)
    downloadPbf(stateDef.geofabrik, tmpPbf)
    const pbfMb = (fs.statSync(tmpPbf).size / (1024 * 1024)).toFixed(1)
    log(`  slicing ${pbfMb} MB PBF with native Rust us-tile-builder...`)

    const rustOut = execFileSync(
      RUST_BIN,
      ['--pbf', tmpPbf, '--out-dir', DATA_DIR, '--state', stateDef.code],
      { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, timeout: 600_000 },
    )
    const summary = JSON.parse(rustOut.trim())
    log(
      `  built ${summary.tiles.length} tiles (${summary.total_buildings.toLocaleString()} buildings, ${(summary.total_bytes / (1024 * 1024)).toFixed(2)} MB gz)`,
    )

    // Delete large temp PBF immediately after slicing
    fs.unlinkSync(tmpPbf)

    // Enrich metro tiles with keyless public crime / 311 datasets
    const { incidents, noiseComplaints } = await fetchStateOpenCrime(stateDef.code)
    if (incidents.length > 0 || noiseComplaints.length > 0) {
      injectCrimeIntoTiles(summary.tiles, incidents, noiseComplaints)
    }

    // Update manifest index
    for (const t of summary.tiles) {
      const prev = manifest.tiles[t.key]
      const states = Array.from(new Set([...(prev?.states ?? []), stateDef.code])).sort()
      manifest.tiles[t.key] = {
        file: t.file,
        bytes: t.bytes,
        buildings: t.buildings,
        pois: t.pois,
        ...(t.crime > 0 ? { crime: t.crime } : {}),
        states,
      }
    }
    if (!manifest.completedStates.includes(stateDef.slug)) {
      manifest.completedStates.push(stateDef.slug)
    }
    writeManifest(manifest)

    // Commit & push this state atomically to origin/us-data
    runGit(['add', 'manifest.json', 'tiles/'], DATA_DIR)
    const diffCheck = runGit(['diff', '--cached', '--quiet'], DATA_DIR, true)
    if (diffCheck.status !== 0) {
      runGit(
        [
          'commit',
          '--no-verify',
          '-m',
          `chore(us-data): add ${stateDef.code} (${summary.tiles.length} tiles, ${(summary.total_bytes / (1024 * 1024)).toFixed(1)} MB gz)`,
        ],
        DATA_DIR,
      )
      runGit(['push', 'origin', DATA_BRANCH], DATA_DIR)
      log(`  pushed ${stateDef.code} to origin/${DATA_BRANCH} in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
    } else {
      log(`  no tile diff for ${stateDef.code}`)
    }

    if (!progress.completed.includes(stateDef.slug)) {
      progress.completed.push(stateDef.slug)
    }
    delete progress.failed[stateDef.slug]
    writeProgress(progress)
  } catch (err) {
    log(`  ERROR [${stateDef.code}]: ${err.message}`)
    progress.failed[stateDef.slug] = {
      error: err.message,
      at: new Date().toISOString(),
    }
    writeProgress(progress)
    throw err
  } finally {
    try {
      if (fs.existsSync(tmpPbf)) fs.unlinkSync(tmpPbf)
    } catch {
      // Ignore temp cleanup errors
    }
  }
}

function parseCli() {
  const args = process.argv.slice(2)
  const opts = { status: false, all: false, states: [], maxStates: Infinity, force: false }
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]
    if (a === '--status') opts.status = true
    else if (a === '--all') opts.all = true
    else if (a === '--force') opts.force = true
    else if (a === '--states') opts.states = (args[++i] ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    else if (a === '--max-states') opts.maxStates = Number(args[++i] ?? '1')
  }
  return opts
}

async function main() {
  const opts = parseCli()

  if (opts.status) {
    const progress = readProgress()
    const manifest = fs.existsSync(path.join(DATA_DIR, 'manifest.json')) ? readManifest() : null
    console.log(
      JSON.stringify(
        {
          completedCount: progress.completed.length,
          totalStates: US_STATES.length,
          completedStates: progress.completed,
          failed: progress.failed,
          tileCount: manifest ? Object.keys(manifest.tiles).length : 0,
          updatedAt: progress.updatedAt,
        },
        null,
        2,
      ),
    )
    return
  }

  if (!fs.existsSync(RUST_BIN)) {
    throw new Error(`Rust binary missing at ${RUST_BIN}; build with cargo build --release first`)
  }

  if (!acquireLock()) {
    log('Another collector instance is already running; exiting cleanly.')
    return
  }
  process.on('exit', releaseLock)
  process.on('SIGINT', () => { releaseLock(); process.exit(130) })
  process.on('SIGTERM', () => { releaseLock(); process.exit(143) })

  ensureDataCheckout()
  const manifest = readManifest()
  const progress = readProgress()

  // Sync progress with manifest.completedStates in case of fresh state dir
  for (const s of manifest.completedStates ?? []) {
    if (!progress.completed.includes(s)) progress.completed.push(s)
  }

  let queue = opts.states.length > 0
    ? US_STATES.filter((s) => opts.states.includes(s.slug) || opts.states.includes(s.code.toLowerCase()))
    : US_STATES

  if (!opts.force) {
    queue = queue.filter((s) => !progress.completed.includes(s.slug))
  }

  if (queue.length === 0) {
    log(`All ${US_STATES.length} US states/DC are already built and pushed to origin/${DATA_BRANCH}!`)
    return
  }

  const batch = queue.slice(0, Number.isFinite(opts.maxStates) ? opts.maxStates : queue.length)
  log(`Starting US chunks batch: ${batch.map((s) => s.code).join(', ')} (${progress.completed.length}/${US_STATES.length} already done)`)

  for (const stateDef of batch) {
    try {
      await processState(stateDef, manifest, progress)
    } catch {
      // Continue to next state on transient error; failed state retries on next launchd tick
    }
    // Brief polite pause between states
    await new Promise((r) => setTimeout(r, 2000))
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
