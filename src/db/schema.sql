-- Local SQLite schema (plan 02 §6). Every statement is idempotent
-- (`IF NOT EXISTS`) so `openDatabase()` can re-apply this on every run, not
-- just the first.

CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vertical TEXT NOT NULL,
  place_id TEXT,
  name TEXT NOT NULL,
  name_norm TEXT NOT NULL,
  area TEXT NOT NULL,
  city TEXT NOT NULL,
  lat REAL,
  lng REAL,
  phone TEXT,
  email TEXT,
  address TEXT,
  website_verdict TEXT,
  website_url TEXT,
  quality_score REAL NOT NULL DEFAULT 0,
  -- 1 = a client of the Owner: kept for ever by `purge`. 0 = a prospect (see src/db/purge.ts).
  is_client INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_businesses_vertical_area ON businesses (vertical, area);
-- Partial: `place_id` is only meaningful (and only unique) once set — a
-- source with no place-id concept must not collide on a shared NULL.
CREATE UNIQUE INDEX IF NOT EXISTS idx_businesses_place_id
  ON businesses (place_id) WHERE place_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_businesses_name_norm_address ON businesses (name_norm, address);
CREATE INDEX IF NOT EXISTS idx_businesses_website_verdict ON businesses (website_verdict);

CREATE TABLE IF NOT EXISTS business_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  url TEXT,
  handle TEXT,
  followers INTEGER,
  raw_json TEXT,
  scraped_at TEXT NOT NULL,
  UNIQUE (business_id, source)
);

CREATE TABLE IF NOT EXISTS business_media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  file_path TEXT NOT NULL,
  phash TEXT,
  scraped_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_business_media_business_id ON business_media (business_id);
CREATE INDEX IF NOT EXISTS idx_business_media_phash ON business_media (phash);

CREATE TABLE IF NOT EXISTS catalog_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  vertical TEXT NOT NULL,
  slug TEXT NOT NULL,
  category TEXT,
  name TEXT NOT NULL,
  name_en TEXT,
  description TEXT,
  description_en TEXT,
  price REAL,
  price_label TEXT,
  photo_path TEXT,
  duration INTEGER,
  icon_path TEXT,
  source TEXT NOT NULL,
  scraped_at TEXT NOT NULL,
  UNIQUE (business_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_catalog_items_business_id ON catalog_items (business_id);

CREATE TABLE IF NOT EXISTS scrape_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_run_at TEXT NOT NULL,
  last_error TEXT
);

CREATE INDEX IF NOT EXISTS idx_scrape_jobs_status_next_run_at ON scrape_jobs (status, next_run_at);

-- One PENDING job per (source, target); done/failed history rows may repeat.
CREATE UNIQUE INDEX IF NOT EXISTS idx_scrape_jobs_pending_unique ON scrape_jobs (source, target) WHERE status = 'pending';
