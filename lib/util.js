'use strict';

/** Deterministic hashing / small math helpers shared by the simulator and analytics. */

function fnv1a(str, seed = 0) {
  let h = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mix32(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Deterministic pseudo-random number in [0, 1) derived from a string key and an
 * integer index. Same inputs always produce the same value on every machine.
 */
function rand(key, index = 0) {
  const k = String(key);
  const i = (Number(index) | 0) >>> 0;
  // mix32 is a bijection on 32-bit integers, so multiplying the index by an odd
  // constant and mixing gives a uniformly distributed 32-bit value even for
  // consecutive indices (index 0 is folded into the key hash instead).
  const base = fnv1a(k, 0x9e3779b9);
  const mixed = mix32((base ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0);
  return mixed / 4294967296;
}

function randInt(key, index, min, maxInclusive) {
  return min + Math.floor(rand(key, index) * (maxInclusive - min + 1));
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function round(n, digits = 0) {
  const f = Math.pow(10, digits);
  return Math.round((Number(n) + Number.EPSILON) * f) / f;
}

function sum(list, fn) {
  let total = 0;
  for (const item of list) total += fn(item);
  return total;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** "HH:MM" in UTC for a millisecond timestamp. */
function utcHm(ms) {
  const d = new Date(ms);
  return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
}

/** "YYYY-MM-DD" in UTC. */
function utcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** ISO string without milliseconds: 2026-12-29T10:15:00Z */
function iso(ms) {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}

function isoToMs(value) {
  const t = Date.parse(value);
  return Number.isNaN(t) ? 0 : t;
}

function pct(part, whole, digits = 1) {
  if (!whole) return 0;
  return round((part / whole) * 100, digits);
}

function sortDescBy(keyFn) {
  return (a, b) => keyFn(b) - keyFn(a);
}

module.exports = {
  fnv1a,
  mix32,
  rand,
  randInt,
  clamp,
  round,
  sum,
  pad2,
  utcHm,
  utcDate,
  iso,
  isoToMs,
  pct,
  sortDescBy
};
