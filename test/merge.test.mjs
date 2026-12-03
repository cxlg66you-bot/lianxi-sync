import {
  isSchulteBetter,
  mergeSchulte,
  mergeSudoku,
  mergeGuandan,
  mergeApp,
  normalizeCode,
  formatCode,
  isValidCode,
  generateCode,
  hashCode,
  timingSafeEqualHex,
} from "../src/merge.js";

function assert(cond, msg) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exitCode = 1;
  } else {
    console.log("ok:", msg);
  }
}

assert(normalizeCode("abcd-efgh-2345") === "ABCDEFGH2345", "normalize strips dashes and uppercases");
assert(formatCode("ABCDEFGH2345") === "ABCD-EFGH-2345", "format groups by 4");
assert(isValidCode("ABCD-EFGH-2345"), "valid 12-char code");
assert(!isValidCode("ABCD-EFGH-234O"), "rejects O (not in alphabet)");
assert(!isValidCode("SHORT"), "rejects short codes");

const code = generateCode(Uint8Array.from({ length: 12 }, (_, i) => i + 3));
assert(isValidCode(code), "generated code from bytes is valid: " + code);

const h1 = await hashCode("ABCD-EFGH-2345");
const h2 = await hashCode("abcdefgh2345");
assert(h1 === h2 && h1.length === 64, "hash is stable after normalize");
assert(timingSafeEqualHex(h1, h2), "timing-safe equal on same hash");
assert(!timingSafeEqualHex(h1, "00".repeat(32)), "timing-safe unequal");

// schulte: keep faster complete time, max plays, do not drop best
const schulte = mergeSchulte(
  {
    scores: {
      "standard|classic:5:": { kind: "time", bestMs: 12000, bestErrors: 1, plays: 4, updatedAt: "2026-12-01T10:00:00.000Z", lastMs: 15000 },
      "only-local": { kind: "time", bestMs: 9000, bestErrors: 0, plays: 1, updatedAt: "2026-12-02T01:00:00.000Z" },
    },
  },
  {
    scores: {
      "standard|classic:5:": { kind: "time", bestMs: 10000, bestErrors: 2, plays: 3, updatedAt: "2026-12-02T08:00:00.000Z", lastMs: 10000 },
      "only-remote": { kind: "progress", bestProgress: 8, bestMs: 20000, plays: 2, updatedAt: "2026-12-01T00:00:00.000Z" },
    },
  },
);
assert(schulte.scores["standard|classic:5:"].bestMs === 10000, "schulte keeps faster best");
assert(schulte.scores["standard|classic:5:"].plays === 4, "schulte plays takes max, not sum");
assert(schulte.scores["standard|classic:5:"].bestErrors === 2, "bestErrors comes from the better (faster) row");
assert(schulte.scores["only-local"].bestMs === 9000, "union keeps local-only key");
assert(schulte.scores["only-remote"].bestProgress === 8, "union keeps remote-only key");

const completeBeatsProgress = isSchulteBetter(
  { kind: "progress", bestProgress: 20, bestMs: 5000 },
  { kind: "time", ms: 30000, errors: 3, progress: 25 },
);
assert(completeBeatsProgress, "completed run beats incomplete progress");

// sudoku
const sudoku = mergeSudoku(
  {
    records: {
      "classic-easy": { wins: 2, plays: 5, bestTime: 90000, lastAt: "2026-12-01T00:00:00.000Z", lastTime: 95000 },
      "daily-2026-12-01": { wins: 1, plays: 1, bestTime: 40000, lastAt: "2026-12-01T12:00:00.000Z" },
    },
    daily: { streak: 3, lastDate: "2026-12-01" },
    challengeBest: { totalTime: 200000, at: "2026-11-30T00:00:00.000Z" },
  },
  {
    records: {
      "classic-easy": { wins: 4, plays: 4, bestTime: 70000, lastAt: "2026-12-02T00:00:00.000Z", lastTime: 70000 },
    },
    daily: { streak: 1, lastDate: "2026-12-02" },
    challengeBest: { totalTime: 180000, at: "2026-12-01T00:00:00.000Z" },
  },
);
assert(sudoku.records["classic-easy"].bestTime === 70000, "sudoku keeps faster bestTime");
assert(sudoku.records["classic-easy"].wins === 4 && sudoku.records["classic-easy"].plays === 5, "sudoku wins/plays take max");
assert(sudoku.records["daily-2026-12-01"].wins === 1, "sudoku keeps unique daily record");
assert(sudoku.daily.lastDate === "2026-12-02" && sudoku.daily.streak === 1, "sudoku daily uses later date");
assert(sudoku.challengeBest.totalTime === 180000, "sudoku challenge keeps faster total");

const dailySame = mergeSudoku(
  { records: {}, daily: { streak: 5, lastDate: "2026-12-02" }, challengeBest: null },
  { records: {}, daily: { streak: 2, lastDate: "2026-12-02" }, challengeBest: null },
);
assert(dailySame.daily.streak === 5, "same-day daily streak takes max");

// guandan
const gd = mergeGuandan(
  {
    scenes: { a: { done: true, title: "A", at: 200 }, b: { done: false, title: "B", at: 50 } },
    drills: { wild: { attempts: 3, solved: 2, lastOk: true, at: 10 } },
    quizzes: { final: { right: 10, all: 15, at: 1 } },
  },
  {
    scenes: { a: { done: true, title: "A", at: 100 }, c: { done: true, title: "C", at: 9 } },
    drills: { wild: { attempts: 5, solved: 1, lastOk: false, at: 20 }, bomb: { attempts: 1, solved: 1, lastOk: true, at: 3 } },
    quizzes: { final: { right: 13, all: 15, at: 2 }, intro: { right: 8, all: 8, at: 4 } },
  },
);
assert(gd.scenes.a.done && gd.scenes.a.at === 100, "scene union keeps done and earliest at");
assert(gd.scenes.c.done && gd.scenes.b.title === "B", "scene union keeps both sides");
assert(gd.drills.wild.attempts === 5 && gd.drills.wild.solved === 2, "drill counts take max");
assert(gd.drills.wild.lastOk === false, "drill lastOk follows later timestamp");
assert(gd.quizzes.final.right === 13, "quiz keeps better score");
assert(gd.quizzes.intro.right === 8, "quiz union keeps unique bank");

const identity = mergeApp("schulte", schulte, schulte);
assert(identity.scores["standard|classic:5:"].bestMs === 10000, "mergeApp schulte is idempotent on already-merged data");

if (process.exitCode) {
  console.error("some tests failed");
} else {
  console.log("all merge tests passed");
}
