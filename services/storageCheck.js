// services/storageCheck.js — Weekly check of the photo storage: finds files no table points to any more (left behind by
// deleted units, abandoned imports, old flyers). It only REPORTS by default (a dry run: count and size, plus the CRM owner is
// told through system alerts). Files are deleted only when STORAGE_CLEANUP_DELETE=true, and only files older than a week.
// On R2 the bucket itself is listed and the switch is R2_CLEANUP_DELETE, so a value left from the old storage deletes nothing.
"use strict";

const Supabase = require("../lib/supabase");

const BUCKET = "listing-images";
const MIN_AGE_DAYS = 7;
const DELETE_BATCH = 200;

// Every place a stored file's path or link can be kept. A file is in use if any of these mention its name.
const REFERENCES = `
  /* vis:exempt: the check must see every unit and project of every agency, private or not */
  SELECT url::text AS u FROM listing_images UNION ALL SELECT flyer_url FROM listings UNION ALL SELECT logo_url FROM agencies
  UNION ALL SELECT url FROM project_images UNION ALL SELECT storage_path FROM project_images
  UNION ALL SELECT url FROM project_materials UNION ALL SELECT storage_path FROM project_materials
  UNION ALL SELECT invoice_url FROM commissions UNION ALL SELECT avatar_path FROM brokers
  UNION ALL SELECT collateral::text FROM listings UNION ALL SELECT flyer_cache::text FROM listings UNION ALL SELECT details::text FROM listings
  UNION ALL SELECT brochure::text FROM projects UNION ALL SELECT collateral::text FROM projects UNION ALL SELECT media::text FROM projects
  UNION ALL SELECT photos::text FROM import_rows
  UNION ALL SELECT payload::text FROM web_imports UNION ALL SELECT result::text FROM web_imports`;

/** Files in the app bucket that nothing refers to and that are older than a week: { count, bytes, names (first batch) }. */
async function findOrphans(pool, { limit = DELETE_BATCH } = {}) {
  if (Supabase.isR2) return findR2Orphans(pool, { limit });
  const has = await pool.query("SELECT to_regclass('storage.objects') AS t");
  if (!has.rows[0]?.t) return { count: 0, bytes: 0, names: [], available: false };
  const sql = `
    WITH refs AS (${REFERENCES}),
    orphans AS (
      SELECT o.name, COALESCE((o.metadata->>'size')::bigint, 0) AS bytes FROM storage.objects o
       WHERE o.bucket_id = $1 AND o.created_at < NOW() - make_interval(days => $2::int)
         AND NOT EXISTS (SELECT 1 FROM refs r WHERE r.u IS NOT NULL AND position(CASE WHEN o.name LIKE 'thumbs/%' THEN substr(o.name, 8) ELSE o.name END IN r.u) > 0))
    SELECT (SELECT count(*)::int FROM orphans) AS count, (SELECT COALESCE(sum(bytes), 0)::bigint FROM orphans) AS bytes,
           ARRAY(SELECT name FROM orphans ORDER BY name LIMIT $3) AS names`;
  const { rows } = await pool.query(sql, [BUCKET, MIN_AGE_DAYS, limit]);
  return { count: rows[0].count, bytes: Number(rows[0].bytes), names: rows[0].names, available: true };
}

// Only what the app itself uploads: anything else in the bucket (map tiles, pictures put there by hand) is never looked at.
const R2_PREFIXES = ["listings/", "flyers/", "avatars/", "thumbs/listings/", "thumbs/flyers/", "thumbs/avatars/"];
const FILE_EXT = "(?:jpe?g|png|webp|pdf)";
// Names the reference search can recognise for certain; a file with any other name is left alone.
const SAFE_NAME = new RegExp(`^[A-Za-z0-9._-]+\\.${FILE_EXT}$`);
const NAME_SQL = `[A-Za-z0-9._-]+\\.${FILE_EXT}`;
// Logs that only say what happened: they are large, and a mention there does not keep a file in use.
const LOG_TABLES = ["operation_logs", "usage_events", "audit_logs", "error_events", "ops_daily", "search_log", "schema_migrations"];
const MAX_ORPHAN_SHARE = 0.5; // more than half unused means the check is wrong, not the bucket: delete nothing
const baseName = (key) => key.slice(key.lastIndexOf("/") + 1);

/** Every file name mentioned in any text or JSON column of the database (a new table or column is covered by itself). */
async function namesInUse(pool) {
  const client = await pool.connect();
  try {
    const { rows: cols } = await client.query(
      `SELECT c.table_name AS t, array_agg(c.column_name::text ORDER BY c.column_name::text) AS cols
         FROM information_schema.columns c
         JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name AND x.table_type = 'BASE TABLE'
        WHERE c.table_schema = 'public' AND c.is_generated = 'NEVER' AND c.data_type IN ('text', 'character varying', 'json', 'jsonb', 'ARRAY') AND NOT (c.table_name = ANY($1::text[]))
        GROUP BY c.table_name ORDER BY c.table_name`,
      [LOG_TABLES]
    );
    const id = (s) => `"${String(s).replaceAll('"', '""')}"`;
    const names = new Set();
    await client.query("SET statement_timeout = '120s'"); // a weekly read of whole tables
    for (const { t, cols: list } of cols) {
      // A link may be URL-encoded: %2F ends a folder name just as / does.
      const { rows } = await client.query(
        `SELECT DISTINCT m.x[1] AS name FROM (SELECT concat_ws(' ', ${list.map((c) => `${id(c)}::text`).join(", ")}) AS s FROM public.${id(t)}) r
          CROSS JOIN LATERAL regexp_matches(replace(replace(r.s, '%2F', '/'), '%2f', '/'), $1, 'gi') AS m(x)
          WHERE r.s ~* $2`,
        [`(${NAME_SQL})`, `\\.${FILE_EXT}`]
      );
      for (const r of rows) names.add(r.name);
    }
    return names;
  } finally {
    await client.query("RESET statement_timeout").catch(() => {});
    client.release();
  }
}

/** The same report for the R2 bucket. The database is read after the bucket, so a file attached meanwhile counts as in use. */
async function findR2Orphans(pool, { limit = DELETE_BATCH, now = new Date() } = {}) {
  const before = now.getTime() - MIN_AGE_DAYS * 24 * 3600 * 1000;
  const { rows: agencies } = await pool.query("SELECT id FROM agencies");
  const old = [];
  for (const prefix of [...R2_PREFIXES, ...agencies.flatMap((a) => ["", "thumbs/"].flatMap((p) => [`${p}${a.id}/brand/`, `${p}${a.id}/projects/`]))]) {
    let token = null;
    do {
      const page = await Supabase.listFiles(prefix, token);
      for (const f of page.files) if (f.key.startsWith(prefix) && f.modified.getTime() < before && SAFE_NAME.test(baseName(f.key))) old.push(f);
      token = page.next;
    } while (token);
  }
  const used = old.length ? await namesInUse(pool) : new Set();
  // Names are random or time-stamped, so the name alone identifies a file; a small copy shares its original's name.
  const orphans = old.filter((f) => !used.has(baseName(f.key)));
  const suspicious = orphans.length > old.length * MAX_ORPHAN_SHARE;
  return {
    count: orphans.length, bytes: orphans.reduce((n, f) => n + f.size, 0),
    names: suspicious ? [] : orphans.map((f) => f.key).sort().slice(0, limit), available: true, suspicious
  };
}

/** The delete switch: tolerant of stray spaces, case and quotes from the hosting dashboard (e.g. " true "). */
function deleteSwitchOn(value = process.env.STORAGE_CLEANUP_DELETE) {
  return /^(true|1|on|yes)$/i.test(String(value ?? "").trim().replace(/^["']|["']$/g, "").trim());
}

/** One weekly run: reports the orphans; deletes a batch of them only when the delete switch is on. */
async function run(pool, { deleteFiles = deleteSwitchOn((Supabase.isR2 ? process.env.R2_CLEANUP_DELETE : process.env.STORAGE_CLEANUP_DELETE) || "") } = {}) {
  const found = await findOrphans(pool);
  let deleted = 0;
  if (deleteFiles && found.names.length) {
    const ok = await Supabase.deleteStorageFiles(found.names);
    if (ok) deleted = found.names.length;
  }
  // More than half of the files looked unused: nothing was deleted, so it is reported like a dry run.
  return { orphans: found.count, orphan_bytes: found.bytes, deleted, dry_run: !deleteFiles || Boolean(found.suspicious), ...(found.suspicious ? { suspicious: true } : {}) };
}

const checkJob = () => ({
  name: "storage_check",
  everyMs: 7 * 24 * 3600 * 1000,
  run: ({ pool }) => run(pool).then((counts) => ({
    counts,
    watermark: { orphans: counts.orphans, bytes: counts.orphan_bytes, dry_run: counts.dry_run, deleted: counts.deleted, ...(Supabase.isR2 ? { r2: true } : {}), ...(counts.suspicious ? { suspicious: true } : {}) }
  }))
});

module.exports = { BUCKET, MIN_AGE_DAYS, findOrphans, run, checkJob, deleteSwitchOn };
