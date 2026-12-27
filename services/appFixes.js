// services/appFixes.js — Quick app fixes without a store update: which phones may ask, and the update server they ask.
// Off until the platform owner opens it on their page. The app asks GET /api/v1/app-fixes first and looks for a fix only
// when told it is open; while it is off the update server's phone routes answer 404 as well.
// The update server is @hot-updater/server on our own Postgres (ota_* tables, migration 211) and R2. Fixes are uploaded only
// by the app repo's "Quick app fix" workflow, with APP_FIXES_TOKEN. Every fix is signed there; the app refuses any other.
"use strict";

const crypto = require("crypto");
const { getConfig } = require("../config");
const PilotSwitch = require("./pilotSwitch");
const Supabase = require("../lib/supabase");

const SWITCH = "app_fixes"; // app_settings: { mode: "off"|"list"|"all", phones, by, at }

/** → { mode, phones } */
const switchState = async (db) => (await PilotSwitch.read(db, SWITCH)) || { mode: "off", phones: [] };
const setSwitch = (db, choice, by) => PilotSwitch.save(db, SWITCH, choice, by);

/** Whether this phone may look for a fix. A signed-out phone (null) only when it is open for everyone. */
const openFor = async (db, broker) => PilotSwitch.covers(await switchState(db), broker?.phone_normalized || null);

// The library's SQL core on the app's own pool.
const rowsOf = async (client, { sql, params }) => {
  const r = await client.query(sql, [...params]);
  return { rows: r.rows, changes: r.rowCount ?? 0 };
};
const executorOf = (pool) => ({
  dialect: "postgresql",
  execute: (statement) => rowsOf(pool, statement),
  async transaction(fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn({ execute: (statement) => rowsOf(client, statement) });
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
});

// The workflow writes files as s3://<bucket>/<key>; here they are only read.
const keyOf = (uri) => new URL(uri).pathname.slice(1).split("/").map(decodeURIComponent).join("/");
const storage = {
  name: "r2",
  protocol: "s3",
  get: async ({ storageUri }) => {
    const response = await Supabase.r2File(keyOf(storageUri));
    return { response: response?.ok ? response : null };
  },
  getDownloadUrl: async ({ storageUri }) => ({ url: Supabase.photoUrl(keyOf(storageUri)) })
};

const sameToken = (given, token) => {
  const h = (v) => crypto.createHash("sha256").update(String(v)).digest();
  return crypto.timingSafeEqual(h(given), h(token));
};

/** Mounts the update server under /app-fixes: /admin for the workflow (token), the rest for phones (the switch). */
function mountAppFixes(app, { pool }) {
  let handlers = null; // loaded on the first request that is let in: nothing of it runs while the switch is off and no fix is uploaded
  const load = async () => {
    const [{ createHotUpdater, toNodeHandler }, core] = await Promise.all([import("@hot-updater/server"), import("@hot-updater/plugin-core")]);
    const database = core.createEngineDatabase({ name: "pg", adapter: core.createSqlAdapter({ executor: executorOf(pool), tablePrefix: "ota_" }) });
    const server = createHotUpdater({ database, storage, clientAccess: "public" });
    return { admin: toNodeHandler(server.handlers.admin), client: toNodeHandler(server.handlers.client) };
  };
  const serve = (which) => async (req, res, next) => {
    try {
      handlers = handlers || load().catch((err) => { handlers = null; throw err; });
      await (await handlers)[which](req, res);
    } catch (err) {
      next(err);
    }
  };

  app.use("/app-fixes/admin", (req, res, next) => {
    const { token } = getConfig().appFixes;
    if (!token) return res.sendStatus(404);
    if (!sameToken(req.get("authorization") || "", `Bearer ${token}`)) return res.status(401).json({ error: "unauthorized" });
    next();
  }, serve("admin"));

  app.use("/app-fixes", async (req, res, next) => {
    try {
      const RateLimit = require("../lib/rateLimit");
      if (!(await RateLimit.apiGate(pool, res, `app_fixes:ip:${req.ip}`, RateLimit.LIMITS.appFixesIp))) return;
      const state = await switchState(pool);
      if (state.mode === "off") return res.sendStatus(404);
      // Pilot phones only: the phone must show who it is (the app sends its sign-in with the update check).
      if (state.mode === "list") {
        const token = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(String(req.get("authorization") || ""))?.[1];
        const session = token ? await require("../lib/webAuth").getSession(pool, token) : null;
        if (!PilotSwitch.covers(state, session?.broker?.phone_normalized || null)) return res.sendStatus(404);
        const origSet = res.setHeader.bind(res);
        res.setHeader = (name, value) => {
          const low = String(name).toLowerCase();
          if (low === "cache-control" || low === "cdn-cache-control") return origSet(name, "private, no-store");
          if (low === "vary" && !/\bauthorization\b/i.test(String(value))) return origSet(name, `${value}, Authorization`);
          return origSet(name, value);
        };
        origSet("Cache-Control", "private, no-store");
        origSet("Vary", "Authorization");
      }
      next();
    } catch (err) {
      next(err);
    }
  }, serve("client"));
}

module.exports = { switchState, setSwitch, openFor, mountAppFixes };
