// lib/liveEvents.js — Agency-scoped real-time event broadcaster for SSE streams.
// Uses Postgres LISTEN/NOTIFY across instances when available, with automatic EventEmitter fallback (e.g., PGlite tests).
"use strict";

const crypto = require("crypto");
const { EventEmitter } = require("events");

const CHANNEL = "wh_live";
const INSTANCE_ID = crypto.randomUUID();
const bus = new EventEmitter();
bus.setMaxListeners(0);

const listenersByPool = new WeakMap();
const open = new Set(); // ends each live stream
const held = new Map(); // pool → listener state, for closeAll

function cleanupListener(pool, state) {
  listenersByPool.delete(pool);
  held.delete(pool);
  if (state && !state.released) {
    state.released = true;
    try {
      if (state.client && typeof state.client.release === "function") state.client.release(true);
    } catch {
      // ignore double-release errors
    }
    state.client = null;
  }
}

async function ensurePgListener(pool) {
  if (!pool || typeof pool.connect !== "function" || listenersByPool.has(pool)) return;
  const state = { client: null, released: false };
  listenersByPool.set(pool, state);
  held.set(pool, state);
  try {
    const client = await pool.connect();
    if (!client || typeof client.on !== "function") {
      if (client && typeof client.release === "function") client.release();
      listenersByPool.delete(pool);
      return;
    }
    state.client = client;
    client.on("notification", (msg) => {
      if (msg.channel !== CHANNEL || !msg.payload) return;
      try {
        const evt = JSON.parse(msg.payload);
        // Local bus.emit already fired in this process; ignore reflected notifications from self.
        if (evt && evt.agencyId && evt.src !== INSTANCE_ID) bus.emit(`agency:${evt.agencyId}`, evt);
      } catch {
        // ignore malformed notification payload
      }
    });
    client.on("error", () => cleanupListener(pool, state));
    await client.query(`LISTEN ${CHANNEL}`);
  } catch {
    // PGlite / test pools may not support LISTEN; release the client cleanly and rely on EventEmitter.
    cleanupListener(pool, state);
  }
}

/** Broadcasts a non-PII event ({ agencyId, topic, id, sheetId? }) locally and across instances via NOTIFY. */
async function publish(pool, evt) {
  if (!evt || !evt.agencyId || !evt.topic) return;
  const payload = {
    agencyId: String(evt.agencyId),
    topic: String(evt.topic),
    id: evt.id ? String(evt.id) : null,
    sheetId: evt.sheetId ? String(evt.sheetId) : null,
    src: INSTANCE_ID,
    at: Date.now()
  };
  bus.emit(`agency:${payload.agencyId}`, payload);
  if (pool && typeof pool.query === "function") {
    try {
      await pool.query("SELECT pg_notify($1, $2)", [CHANNEL, JSON.stringify(payload)]);
    } catch {
      // Ignore on engines without pg_notify
    }
  }
}

/** Subscribes to agency-scoped events for one topic ("cold_call" | "lead"). Returns unsubscribe(). */
function subscribe(pool, agencyId, topic, handler) {
  ensurePgListener(pool).catch(() => {});
  const key = `agency:${agencyId}`;
  const listener = (evt) => {
    if (!topic || evt.topic === topic) handler(evt);
  };
  bus.on(key, listener);
  return () => {
    bus.off(key, listener);
  };
}

/** Remembers a live response so a restart can end it. Returns the forget function. */
function trackStream(res) {
  const end = () => res.end();
  open.add(end);
  return () => open.delete(end);
}

/** For shutdown: ends every live stream and gives the LISTEN connection back, so the server and pool can close. */
function closeAll() {
  for (const end of open) end();
  open.clear();
  for (const [pool, state] of held) cleanupListener(pool, state);
}

module.exports = { CHANNEL, publish, subscribe, trackStream, closeAll };
