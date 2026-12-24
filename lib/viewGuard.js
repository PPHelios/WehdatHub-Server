// lib/viewGuard.js — Read-only guard for the test number's "view another agency" mode. While a request runs in that mode,
// the shared pool refuses every statement that is not a plain read, so nothing can be written to the agency being viewed.
// The sample office (lib/sampleOffice.js) runs the same way, but its reads go to the "sample" schema, inside a read-only transaction.
// Jobs and Telegram run outside the request, so they never enter this mode.
"use strict";

const { AsyncLocalStorage } = require("async_hooks");

const store = new AsyncLocalStorage();

/** Runs fn with the read-only guard on (everything inside the request). */
const runReadOnly = (fn) => store.run(true, fn);
const SAMPLE = "sample";
/** Runs fn inside the sample office: read-only, and every query reads the sample tables first. */
const runSample = (fn) => store.run(SAMPLE, fn);
const inSample = () => store.getStore() === SAMPLE;
const active = () => store.getStore() === true || inSample();
/** Runs fn with the guard off: only for diagnostics rows (the search log) that never touch the agency's own data. */
const runWritable = (fn) => (inSample() ? fn() : store.run(false, fn)); // the sample office has no diagnostics rows

const READ = /^\s*(select|with)\b/i;
// Anything that can change data, sequences or session settings, even inside a SELECT. Fails closed.
const WRITE = /\b(insert|update|delete|merge|alter|drop|create|truncate|grant|revoke|copy|vacuum|reindex|nextval|setval|set_config|call|do)\b|\block\s+table\b/i;

/** True only for a plain read statement. */
function isReadOnlySql(text) {
  return typeof text === "string" && READ.test(text) && !WRITE.test(text.replace(/'[^']*'/g, "''")); // a word inside quotes ('call') is data
}

const blocked = () => {
  const err = new Error("Read only while viewing another agency");
  err.code = "VIEW_READ_ONLY";
  return err;
};

/** One read from the sample tables. The path is set for this transaction only, so the connection goes back as it was. */
// Postgres itself refuses a write inside this transaction, so here only the first word is checked.
const sampleQuery = (connect, text, rest) => (/^[\s(]*(select|with)\b/i.test(text) ? store.run(false, () => readSample(connect, text, rest)) : Promise.reject(blocked()));
async function readSample(connect, text, rest) {
  const client = await connect();
  let broken = null;
  try {
    await client.query("BEGIN READ ONLY; SET LOCAL search_path = sample, public");
    const result = await client.query(text, ...rest);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch((e) => { broken = e; });
    throw err;
  } finally {
    client.release(broken || undefined);
  }
}

/** Wraps query() on the pool and on clients it hands out. Idempotent. */
function guardPool(pool) {
  if (!pool || pool.__viewGuard) return pool;
  const query = pool.query.bind(pool);
  const connect = pool.connect.bind(pool);
  pool.query = (text, ...rest) => {
    if (inSample()) return sampleQuery(connect, text, rest);
    return active() && !isReadOnlySql(text) ? Promise.reject(blocked()) : query(text, ...rest);
  };
  pool.connect = async (...args) => {
    if (inSample()) return { query: (text, ...rest) => sampleQuery(connect, text, rest), release() {} };
    const client = await connect(...args);
    if (client && !client.__viewGuard) {
      const cq = client.query.bind(client);
      client.query = (text, ...rest) => (active() && !isReadOnlySql(text) ? Promise.reject(blocked()) : cq(text, ...rest));
      client.__viewGuard = true;
    }
    return client;
  };
  pool.__viewGuard = true;
  return pool;
}

module.exports = {
  runWritable, runReadOnly, runSample, inSample, active, isReadOnlySql, guardPool };
