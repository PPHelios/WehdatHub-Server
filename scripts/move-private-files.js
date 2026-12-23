// scripts/move-private-files.js — Moves files that should not be public (contract and document photos of units, internal project
// files) from the public R2 bucket to the private one (R2_PRIVATE_BUCKET, lib/privateStorage.js).
// Usage: node --env-file=.env scripts/move-private-files.js            (counts only, changes nothing)
//        node --env-file=.env scripts/move-private-files.js --apply    (safe to repeat; a failed file stays where it is)
// Each file: copy, save the new key, then delete the public copy (and its small copy) unless another row still uses it.
"use strict";

const { createPool } = require("../lib/db");
const Storage = require("../lib/supabase");

const FIND = `/* vis:exempt: maintenance job over every agency's files */
  SELECT DISTINCT url FROM listing_images WHERE role IN ('document', 'unrelated') AND url <> '' AND url NOT LIKE 'private/%'
  UNION SELECT storage_path FROM project_materials WHERE NOT client_visible AND storage_path IS NOT NULL AND storage_path NOT LIKE 'private/%'`;
const STILL_USED = `/* vis:exempt: maintenance job over every agency's files */
  SELECT 1 FROM listing_images WHERE url = $1 UNION ALL SELECT 1 FROM project_materials WHERE storage_path = $1 OR url = $1
  UNION ALL SELECT 1 FROM project_images WHERE storage_path = $1 OR url = $1 LIMIT 1`;

async function run(pool, { apply = false } = {}) {
  const { rows } = await pool.query(FIND);
  const out = { found: rows.length, moved: 0, kept_public_copy: 0, skipped: 0, failed: 0 };
  if (!apply) return out;
  for (const { url } of rows) {
    const key = await Storage.copyForPrivacy(url, true);
    if (!key) { out.failed++; continue; }
    if (key === url) { out.skipped++; continue; } // an outside link
    await pool.query("UPDATE listing_images SET url = $2 WHERE url = $1 AND role IN ('document', 'unrelated')", [url, key]);
    await pool.query("UPDATE project_materials SET url = $2, storage_path = $2 WHERE storage_path = $1 AND NOT client_visible", [url, key]);
    out.moved++;
    if ((await pool.query(STILL_USED, [url])).rows.length) out.kept_public_copy++;
    else if (!(await Storage.deleteStorageFiles([url]))) out.kept_public_copy++;
  }
  return out;
}

if (require.main === module) {
  (async () => {
    if (!Storage.hasPrivateBucket) throw new Error("Set R2_PRIVATE_BUCKET (and the R2_* settings) first.");
    const pool = createPool();
    try {
      console.log(JSON.stringify(await run(pool, { apply: process.argv.includes("--apply") })));
    } finally {
      await pool.end();
    }
  })().catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { run };
