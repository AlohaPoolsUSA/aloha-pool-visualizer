// Successful image generations, counted per US Central calendar month.
// Each success is its own blob under usage/YYYY-MM/. Counting is a list of
// those keys, so two requests cannot lose an update the way a single counter
// key can. The cap is MONTHLY_GENERATION_CAP (Netlify env, Functions scope).
// netlify.toml values are not visible to functions. Unset means 2000.

import { envGet, isProductionStore } from "./guard.mjs";

export const DEFAULT_MONTHLY_CAP = 2000;
export const PREVIEW_MONTHLY_CAP = 2;
export const PAUSE_MESSAGE = "Our design preview is taking a short break. Please contact us and a specialist will help you.";
const TIME_ZONE = "America/Chicago";

// MONTHLY_GENERATION_CAP wins when it is a whole number.
// Unset: production allows 2000. Any other context allows 2, so a deploy
// preview cannot spend the production image budget on its own counter.
export function readCap() {
  const configured = readConfiguredCap();
  if (configured == null) return DEFAULT_MONTHLY_CAP;
  return configured;
}

export function readCapForHost(host) {
  const configured = readConfiguredCap();
  if (configured != null) return configured;
  if (!isProductionStore(host)) return PREVIEW_MONTHLY_CAP;
  return DEFAULT_MONTHLY_CAP;
}

function readConfiguredCap() {
  const raw = envGet("MONTHLY_GENERATION_CAP").trim();
  if (!raw) return null;
  if (!/^\d+$/.test(raw)) return null;
  const cap = Number(raw);
  if (!Number.isSafeInteger(cap)) return null;
  return cap;
}

export function monthKey(date) {
  const formatted = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  return formatted.slice(0, 7);
}

export function nextMonthKey(month) {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return month;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]);
  const next = new Date(Date.UTC(year, monthIndex, 1));
  const y = next.getUTCFullYear();
  const m = String(next.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function prefixFor(month) {
  return `usage/${month}/`;
}

export async function countMonth(store, month) {
  let count = 0;
  const prefix = prefixFor(month);
  for await (const page of store.list({ prefix, paginate: true })) {
    count += page.blobs.length;
  }
  return count;
}

export async function recordGeneration(store, month) {
  const id = crypto.randomUUID();
  await store.set(`${prefixFor(month)}${id}`, "1", {
    metadata: { createdAt: String(Date.now()) },
    onlyIfNew: true,
  });
}

export async function capDecision(store, month, cap) {
  const count = await countMonth(store, month);
  return { month, count, cap, allowed: count < cap };
}

export async function fillToCap(store, month, cap) {
  let count = await countMonth(store, month);
  const room = cap - count;
  if (room <= 0) return count;
  // A preview proof fills a tiny cap. Refuse a huge fill so one request
  // cannot write thousands of blobs.
  if (room > 20) {
    const error = new Error("cap-too-large");
    error.cap = cap;
    error.count = count;
    throw error;
  }
  for (let i = 0; i < room; i++) {
    await recordGeneration(store, month);
    count += 1;
  }
  return count;
}

export async function clearMonth(store, month) {
  const keys = [];
  for await (const page of store.list({ prefix: prefixFor(month), paginate: true })) {
    for (const blob of page.blobs) keys.push(blob.key);
  }
  for (const key of keys) await store.delete(key);
  return keys.length;
}
