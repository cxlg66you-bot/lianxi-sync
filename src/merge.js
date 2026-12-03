/** Shared merge helpers for schulte / sudoku / guandan sync payloads. */

export const APPS = ["schulte", "sudoku", "guandan"];

export function laterIso(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return a >= b ? a : b;
}

export function minTime(a, b) {
  if (a == null || a === undefined) return b ?? null;
  if (b == null || b === undefined) return a ?? null;
  const na = Number(a);
  const nb = Number(b);
  if (!Number.isFinite(na)) return Number.isFinite(nb) ? nb : null;
  if (!Number.isFinite(nb)) return na;
  return na <= nb ? na : nb;
}

/** Same rule as the schulte site: complete beats incomplete; faster (then fewer errors) wins; else more progress. */
export function isSchulteBetter(prev, cand) {
  if (!prev) return true;
  const prevComplete = prev.kind !== "progress";
  const candComplete = cand.kind !== "progress";
  if (candComplete && !prevComplete) return true;
  if (!candComplete && prevComplete) return false;
  if (candComplete) {
    if (cand.ms < prev.bestMs) return true;
    if (cand.ms === prev.bestMs && cand.errors < (prev.bestErrors || 0)) return true;
    return false;
  }
  if ((cand.progress || 0) > (prev.bestProgress || 0)) return true;
  if (cand.progress === prev.bestProgress && cand.ms < (prev.bestMs || Infinity)) return true;
  return false;
}

function asSchulteCand(row) {
  return {
    kind: row.kind,
    ms: row.bestMs,
    errors: row.bestErrors || 0,
    progress: row.bestProgress,
  };
}

export function mergeSchulte(local, remote) {
  const scores = {};
  const aScores = (local && local.scores && typeof local.scores === "object") ? local.scores : {};
  const bScores = (remote && remote.scores && typeof remote.scores === "object") ? remote.scores : {};
  const keys = new Set([...Object.keys(aScores), ...Object.keys(bScores)]);
  for (const key of keys) {
    const a = aScores[key];
    const b = bScores[key];
    if (!a) {
      scores[key] = b;
      continue;
    }
    if (!b) {
      scores[key] = a;
      continue;
    }
    const useA = isSchulteBetter(b, asSchulteCand(a));
    const best = useA ? a : b;
    const other = useA ? b : a;
    const later = laterIso(a.updatedAt, b.updatedAt) === a.updatedAt ? a : b;
    scores[key] = {
      kind: best.kind,
      bestMs: best.bestMs,
      bestErrors: best.bestErrors,
      bestProgress: best.bestProgress != null ? best.bestProgress : other.bestProgress,
      plays: Math.max(Number(a.plays) || 0, Number(b.plays) || 0),
      updatedAt: laterIso(a.updatedAt, b.updatedAt),
      lastMs: later.lastMs,
      lastErrors: later.lastErrors,
      lastProgress: later.lastProgress,
    };
  }
  return { scores };
}

function mergeDaily(a, b) {
  const left = a && typeof a === "object" ? a : { streak: 0, lastDate: "" };
  const right = b && typeof b === "object" ? b : { streak: 0, lastDate: "" };
  if (!left.lastDate) return { streak: Number(right.streak) || 0, lastDate: right.lastDate || "" };
  if (!right.lastDate) return { streak: Number(left.streak) || 0, lastDate: left.lastDate || "" };
  if (left.lastDate === right.lastDate) {
    return { lastDate: left.lastDate, streak: Math.max(Number(left.streak) || 0, Number(right.streak) || 0) };
  }
  const later = left.lastDate > right.lastDate ? left : right;
  return { lastDate: later.lastDate, streak: Number(later.streak) || 0 };
}

function mergeChallenge(a, b) {
  if (!a || typeof a !== "object" || a.totalTime == null) return b && typeof b === "object" ? b : null;
  if (!b || typeof b !== "object" || b.totalTime == null) return a;
  return Number(a.totalTime) <= Number(b.totalTime) ? a : b;
}

export function mergeSudoku(local, remote) {
  const aRec = (local && local.records && typeof local.records === "object") ? local.records : {};
  const bRec = (remote && remote.records && typeof remote.records === "object") ? remote.records : {};
  const records = {};
  const keys = new Set([...Object.keys(aRec), ...Object.keys(bRec)]);
  for (const key of keys) {
    const a = aRec[key];
    const b = bRec[key];
    if (!a) {
      records[key] = b;
      continue;
    }
    if (!b) {
      records[key] = a;
      continue;
    }
    const later = (a.lastAt || "") >= (b.lastAt || "") ? a : b;
    records[key] = {
      ...later,
      wins: Math.max(Number(a.wins) || 0, Number(b.wins) || 0),
      plays: Math.max(Number(a.plays) || 0, Number(b.plays) || 0),
      bestTime: minTime(a.bestTime, b.bestTime),
      lastTime: later.lastTime,
      lastAt: later.lastAt,
    };
  }
  return {
    records,
    daily: mergeDaily(local && local.daily, remote && remote.daily),
    challengeBest: mergeChallenge(local && local.challengeBest, remote && remote.challengeBest),
  };
}

function quizBetter(a, b) {
  const ar = Number(a.right) || 0;
  const br = Number(b.right) || 0;
  if (ar !== br) return ar > br;
  const aa = Number(a.all) || 0;
  const ba = Number(b.all) || 0;
  if (aa !== ba) return aa > ba;
  return (a.at || 0) >= (b.at || 0);
}

export function mergeGuandan(local, remote) {
  const scenes = {};
  for (const src of [remote, local]) {
    const bag = src && src.scenes && typeof src.scenes === "object" ? src.scenes : {};
    for (const [id, rec] of Object.entries(bag)) {
      if (!rec || typeof rec !== "object") continue;
      const prev = scenes[id];
      if (!prev) {
        scenes[id] = { ...rec };
        continue;
      }
      const done = !!(prev.done || rec.done);
      const times = [prev.at, rec.at].filter((n) => typeof n === "number" && Number.isFinite(n));
      const at = times.length ? Math.min(...times) : rec.at || prev.at;
      scenes[id] = {
        ...prev,
        ...rec,
        done,
        title: rec.title || prev.title,
        at,
      };
    }
  }
  const drills = {};
  const aDrills = (local && local.drills && typeof local.drills === "object") ? local.drills : {};
  const bDrills = (remote && remote.drills && typeof remote.drills === "object") ? remote.drills : {};
  for (const kind of new Set([...Object.keys(aDrills), ...Object.keys(bDrills)])) {
    const a = aDrills[kind];
    const b = bDrills[kind];
    if (!a) {
      drills[kind] = b;
      continue;
    }
    if (!b) {
      drills[kind] = a;
      continue;
    }
    const later = (a.at || 0) >= (b.at || 0) ? a : b;
    drills[kind] = {
      attempts: Math.max(Number(a.attempts) || 0, Number(b.attempts) || 0),
      solved: Math.max(Number(a.solved) || 0, Number(b.solved) || 0),
      lastOk: later.lastOk,
      at: later.at,
    };
  }
  const quizzes = {};
  const aQ = (local && local.quizzes && typeof local.quizzes === "object") ? local.quizzes : {};
  const bQ = (remote && remote.quizzes && typeof remote.quizzes === "object") ? remote.quizzes : {};
  for (const bank of new Set([...Object.keys(aQ), ...Object.keys(bQ)])) {
    const a = aQ[bank];
    const b = bQ[bank];
    if (!a) {
      quizzes[bank] = b;
      continue;
    }
    if (!b) {
      quizzes[bank] = a;
      continue;
    }
    quizzes[bank] = quizBetter(a, b) ? a : b;
  }
  return { scenes, drills, quizzes };
}

export function mergeApp(app, local, remote) {
  if (app === "schulte") return mergeSchulte(local || { scores: {} }, remote || { scores: {} });
  if (app === "sudoku") return mergeSudoku(local || {}, remote || {});
  if (app === "guandan") return mergeGuandan(local || {}, remote || {});
  throw new Error("unknown app");
}

/** Easy-to-read alphabet: no 0/O/1/I/L. 32 symbols. */
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 12;

export function normalizeCode(input) {
  if (typeof input !== "string") return "";
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function formatCode(code) {
  const raw = normalizeCode(code);
  const parts = [];
  for (let i = 0; i < raw.length; i += 4) parts.push(raw.slice(i, i + 4));
  return parts.join("-");
}

export function isValidCode(input) {
  const raw = normalizeCode(input);
  if (raw.length !== CODE_LENGTH) return false;
  for (let i = 0; i < raw.length; i += 1) {
    if (!CODE_ALPHABET.includes(raw[i])) return false;
  }
  return true;
}

export function generateCode(randomBytes) {
  const bytes = randomBytes || (typeof crypto !== "undefined" && crypto.getRandomValues
    ? crypto.getRandomValues(new Uint8Array(CODE_LENGTH))
    : null);
  if (!bytes || bytes.length < CODE_LENGTH) throw new Error("no entropy");
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return formatCode(out);
}

export const HASH_PREFIX = "lianxi-sync:v1:";

export async function hashCode(code) {
  const raw = normalizeCode(code);
  const data = new TextEncoder().encode(HASH_PREFIX + raw);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const len = Math.max(a.length, b.length);
  let out = a.length === b.length ? 0 : 1;
  for (let i = 0; i < len; i += 1) {
    const ca = a.charCodeAt(i) || 0;
    const cb = b.charCodeAt(i) || 0;
    out |= ca ^ cb;
  }
  return out === 0;
}
