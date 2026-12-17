// Browser storage for one Yard Preview visit.
// The gallery key and the "lead already sent" flag share one clock so they
// expire together. localStorage keeps that visit for 30 days. sessionStorage
// is only a fallback and a source for copying an older tab-only value.
// Nothing here contacts HubSpot.
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.AlohaLeadStore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var VISIT_KEY = "aloha-yard-visit-at-v1";
  var TTL_MS = 30 * 24 * 60 * 60 * 1000;
  var FUTURE_SKEW_MS = 5 * 60 * 1000;

  function clockOf(now) {
    if (typeof now === "number" && Number.isFinite(now)) return now;
    return Date.now();
  }

  function stampFresh(savedAt, now) {
    if (typeof savedAt !== "number" || !Number.isFinite(savedAt)) return false;
    var age = now - savedAt;
    if (age < -FUTURE_SKEW_MS) return false;
    return age < TTL_MS;
  }

  function present(record, savedAt) {
    var copy = {};
    var key;
    for (key in record) {
      if (Object.prototype.hasOwnProperty.call(record, key) && key !== "savedAt") copy[key] = record[key];
    }
    if (typeof savedAt === "number" && Number.isFinite(savedAt)) copy.savedAt = savedAt;
    return copy;
  }

  function rawVisitStamp(storage) {
    if (!storage || typeof storage.getItem !== "function") return null;
    var raw;
    try { raw = storage.getItem(VISIT_KEY); }
    catch (e) { return null; }
    if (!raw) return null;
    var stamp = Number(raw);
    if (!Number.isFinite(stamp)) return null;
    return stamp;
  }

  function clearVisit(storage) {
    if (!storage || typeof storage.removeItem !== "function") return;
    try { storage.removeItem(VISIT_KEY); }
    catch (e) {}
  }

  function freshVisitStamp(storage, now) {
    var stamp = rawVisitStamp(storage);
    if (stamp == null) return null;
    if (!stampFresh(stamp, now)) {
      clearVisit(storage);
      return null;
    }
    return stamp;
  }

  // The first save in a visit starts the clock. Later saves join it, so the
  // gallery and the lead flag expire on the same day.
  function ensureVisitStamp(storage, now, preferred) {
    var current = freshVisitStamp(storage, now);
    if (current != null) return current;
    var stamp = stampFresh(preferred, now) ? preferred : now;
    if (storage && typeof storage.setItem === "function") {
      try { storage.setItem(VISIT_KEY, String(stamp)); }
      catch (e) {}
    }
    return stamp;
  }

  function createVisitStore(options) {
    var STORAGE_KEY = options.key;

    function classify(data, now, storage) {
      var record;
      try { record = options.parse(data); }
      catch (e) { return { state: "malformed" }; }
      if (!record) return { state: "malformed" };
      if (!Object.prototype.hasOwnProperty.call(data, "savedAt")) {
        return { state: "legacy", record: record };
      }
      if (typeof data.savedAt !== "number" || !Number.isFinite(data.savedAt)) {
        return { state: "malformed" };
      }
      var visit = rawVisitStamp(storage);
      var stamp = visit == null ? data.savedAt : Math.min(data.savedAt, visit);
      if (!stampFresh(stamp, now)) return { state: "expired" };
      return { state: "ok", record: record, savedAt: stamp };
    }

    function inspect(storage, now) {
      if (!storage || typeof storage.getItem !== "function") return { state: "empty" };
      var raw;
      try { raw = storage.getItem(STORAGE_KEY); }
      catch (e) { return { state: "denied" }; }
      if (!raw) return { state: "empty" };
      try { return classify(JSON.parse(raw), now, storage); }
      catch (e) { return { state: "malformed" }; }
    }

    function clearKey(storage) {
      if (!storage || typeof storage.removeItem !== "function") return;
      try { storage.removeItem(STORAGE_KEY); }
      catch (e) {}
    }

    function clearIfStale(storage, now) {
      var visit = rawVisitStamp(storage);
      if (visit != null && !stampFresh(visit, now)) clearVisit(storage);
    }

    function remember(storage, record, now) {
      if (!storage || typeof storage.setItem !== "function") return null;
      var src = record || {};
      if (typeof options.valid === "function" && !options.valid(src)) return null;
      var clock = clockOf(now);
      var existing = inspect(storage, clock);
      var preferred = null;
      if (existing.state === "ok") preferred = existing.savedAt;
      else if (typeof src.savedAt === "number") preferred = src.savedAt;
      var savedAt = ensureVisitStamp(storage, clock, preferred);
      var body = options.payload(src, savedAt);
      if (!body) return null;
      try { storage.setItem(STORAGE_KEY, JSON.stringify(body)); }
      catch (e) { return null; }
      var parsed;
      try { parsed = options.parse(body); }
      catch (e) { return null; }
      if (!parsed) return null;
      return present(parsed, savedAt);
    }

    function finishOk(storage, found, now) {
      if (freshVisitStamp(storage, now) == null) ensureVisitStamp(storage, now, found.savedAt);
      return present(found.record, found.savedAt);
    }

    function read(storage, now) {
      var clock = clockOf(now);
      var found = inspect(storage, clock);
      if (found.state === "expired" || found.state === "malformed") {
        clearKey(storage);
        clearIfStale(storage, clock);
        return null;
      }
      if (found.state !== "ok") return null;
      return finishOk(storage, found, clock);
    }

    function fromTab(tab, now) {
      var prior = inspect(tab, now);
      if (prior.state === "expired" || prior.state === "malformed") {
        clearKey(tab);
        clearIfStale(tab, now);
        return null;
      }
      if (prior.state === "ok") return present(prior.record, prior.savedAt);
      if (prior.state === "legacy") return present(prior.record);
      return null;
    }

    function migrate(durable, tab, prior, now) {
      var seed = prior.state === "ok" ? present(prior.record, prior.savedAt) : prior.record;
      var saved = remember(durable, seed, now);
      if (saved) {
        clearKey(tab);
        return saved;
      }
      return fromTab(tab, now);
    }

    // durable is localStorage. tab is sessionStorage from the previous version.
    // An expired local visit is not revived from the tab.
    function load(durable, tab, now) {
      var clock = clockOf(now);
      var found = inspect(durable, clock);
      if (found.state === "ok") {
        clearKey(tab);
        return finishOk(durable, found, clock);
      }
      if (found.state === "expired") {
        clearKey(durable);
        clearKey(tab);
        clearIfStale(durable, clock);
        clearIfStale(tab, clock);
        return null;
      }
      if (found.state === "legacy") return migrate(durable, tab, found, clock);
      if (found.state === "malformed") clearKey(durable);
      if (found.state === "denied") return fromTab(tab, clock);
      var prior = inspect(tab, clock);
      if (prior.state === "ok" || prior.state === "legacy") return migrate(durable, tab, prior, clock);
      if (prior.state === "expired" || prior.state === "malformed") {
        clearKey(tab);
        clearIfStale(tab, clock);
      }
      return null;
    }

    // Writes the durable store. If that store is blocked, keeps the value
    // for this tab only.
    function persist(durable, tab, record, now) {
      var saved = remember(durable, record, now);
      if (saved) {
        clearKey(tab);
        return saved;
      }
      return remember(tab, record, now);
    }

    return {
      STORAGE_KEY: STORAGE_KEY,
      VISIT_KEY: VISIT_KEY,
      TTL_MS: TTL_MS,
      read: read,
      remember: remember,
      load: load,
      persist: persist,
    };
  }

  return {
    VISIT_KEY: VISIT_KEY,
    TTL_MS: TTL_MS,
    createVisitStore: createVisitStore,
  };
});
