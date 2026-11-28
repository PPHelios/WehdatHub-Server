// lib/liveEvents.js — Agency-scoped real-time event broadcaster for SSE streams.
// Uses Postgres LISTEN/NOTIFY across instances when available, with automatic EventEmitter fallback (e.g., PGlite tests).
"use strict";

const { EventEmitter } = require("events");

const CHANNEL = "wh_live";
const bus = new EventEmitter();
bus.setMaxListeners(0);

const listenersByPool = new WeakMap();

async function ensurePgListener(pool) {
  if (!pool || typeof pool.connect !== "function" || listenersByPool.has(pool)) return;
  // Mark immediately so concurrent subscribers don't open multiple LISTEN connections.
  const state = { client: null, closed: false };
  listenersByPool.set(pool, state);
  try {
    const client = await pool.connect();
    if (!client || typeof client.on !== "function") {
      if (client && typeof client.release === "function") client.release();
      return;
    }
    state.client = client;
    client.on("notification", (msg) => {
      if (msg.channel !== CHANNEL || !msg.payload) return;
      try {
        const evt = JSON.parse(msg.payload);
        if (evt && evt.agencyId) bus.emit(`agency:${evt.agencyId}`, evt);
      } catch {
        // ignore malformed notification payload
      }
    });
    client.on("error", () => {
      listenersByPool.delete(pool);
    });
    await client.query(`LISTEN ${CHANNEL}`);
  } catch {
    // PGlite / test pools may not support LISTEN; EventEmitter fallback still works locally.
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

module.exports = { CHANNEL, publish, subscribe };
