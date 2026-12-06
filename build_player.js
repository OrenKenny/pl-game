/**
 * daily-five.js
 *
 * Each day (UTC), picks 5 sets of 3 player IDs from players.json and shows
 * the combined career goals of each trio as the target. The user must guess
 * three players whose career goals sum to that target.
 *
 * Design notes:
 *  - The date is hashed into a seed, so every player worldwide gets the same
 *    5 rounds on the same day, with no server needed.
 *  - The target is DERIVED from a seeded trio, so a valid answer always exists.
 *  - Any trio summing to the target counts as correct (the hidden trio is one
 *    of possibly many solutions).
 */

// ---------- seeded RNG (deterministic per date) ------------------------------
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dateSeed(dateStr) {
  let h = 1779033703;
  for (const c of dateStr) {
    h = Math.imul(h ^ c.charCodeAt(0), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return h >>> 0;
}

function todayUTC() {
  return new Date().toISOString().slice(0, 10); // "2026-12-06"
}

// ---------- core: build the day's five rounds --------------------------------
/**
 * @param {Array} players  the players array from players.json
 * @param {string} dateStr e.g. "2026-12-06"
 * @param {number} rounds  how many trios to generate (default 5)
 * @returns {{date: string, rounds: Array<{target:number, hiddenIds:number[]}>}}
 */
function buildDailyRounds(players, dateStr = todayUTC(), rounds = 5) {
  const rng = mulberry32(dateSeed(dateStr));

  // Fisher-Yates shuffle driven by the seeded RNG; we pull fresh shuffled
  // slices until we have `rounds` distinct trios.
  const usable = players.filter(p => p.career && typeof p.career.goals === "number");
  const roundsOut = [];
  const usedTargets = new Set();
  let offset = 0;

  while (roundsOut.length < rounds) {
    // shuffle a copy; vary the start point each iteration using the RNG stream
    const arr = usable.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    // take 3 players starting at a random-ish offset, wrapping around
    const start = Math.floor(rng() * (arr.length - 3));
    const trio = [arr[start], arr[start + 1], arr[start + 2]];

    const target = trio.reduce((s, p) => s + p.career.goals, 0);

    // avoid two rounds with the same target on the same day
    if (usedTargets.has(target)) continue;
    usedTargets.add(target);

    roundsOut.push({
      target,
      hiddenIds: trio.map(p => p.id),
    });
    offset++;
  }

  return { date: dateStr, rounds: roundsOut };
}

// ---------- guessing ----------------------------------------------------------
/**
 * Check a user's guess (3 player objects) against a round's target.
 * Returns per-player higher/lower hints for a Wordle-like feel.
 */
function checkGuess(target, chosen) {
  if (!Array.isArray(chosen) || chosen.length !== 3)
    return { valid: false, reason: "Pick exactly three players." };
  const ids = chosen.map(p => p.id);
  if (new Set(ids).size !== 3)
    return { valid: false, reason: "Choose three different players." };

  const sum = chosen.reduce((s, p) => s + p.career.goals, 0);
  return {
    valid: true,
    correct: sum === target,
    sum,
    diff: sum - target,
    hints: chosen.map(p => ({
      name: p.name,
      goals: p.career.goals,
      direction: p.career.goals === target ? "=" : (p.career.goals < target ? "too low" : "too high"),
    })),
  };
}

// ---------- persistence (localStorage, per date) ------------------------------
const STORAGE_PREFIX = "pl-game-";

function loadState(dateStr) {
  const raw = localStorage.getItem(STORAGE_PREFIX + dateStr);
  return raw ? JSON.parse(raw) : { rounds: [] };
}

function saveState(dateStr, state) {
  localStorage.setItem(STORAGE_PREFIX + dateStr, JSON.stringify(state));
}

// ---------- game controller (wire this to your UI) ----------------------------
async function startGame() {
  const players = (await fetch("players.json").then(r => r.json())).players;
  const byId = new Map(players.map(p => [p.id, p]));
  const daily = buildDailyRounds(players);
  const state = loadState(daily.date);

  /**
   * Get round i: { target, guesses: [...], solved }
   */
  function getRound(i) {
    const r = state.rounds[i] || { guesses: [], solved: false };
    return { target: daily.rounds[i].target, ...r };
  }

  /**
   * Submit a guess for round i. `chosenIds` = [id, id, id].
   * Returns the check result; updates localStorage.
   */
  function submitGuess(i, chosenIds) {
    const round = getRound(i);
    const chosen = chosenIds.map(id => {
      const p = byId.get(id);
      if (!p) throw new Error(`Unknown player id: ${id}`);
      return p;
    });
    const result = checkGuess(round.target, chosen);
    if (!result.valid) return result;

    round.guesses.push({ ids: chosenIds, sum: result.sum, correct: result.correct });
    if (result.correct) round.solved = true;
    state.rounds[i] = round;
    saveState(daily.date, state);
    return result;
  }

  return {
    date: daily.date,
    numRounds: daily.rounds.length,
    getRound,
    submitGuess,
  };
}

// ---------- example UI wiring (replace with your own rendering) ---------------
document.addEventListener("DOMContentLoaded", async () => {
  const game = await startGame();

  game.getRound(0); // -> { target: 187, guesses: [], solved: false }
  // Submitting a guess for round 0 with player ids 1, 5, 9:
  // const res = game.submitGuess(0, [1, 5, 9]);
  // res.correct  -> boolean
  // res.sum      -> what the user's trio adds up to
  // res.diff     -> how far off the target
  // res.hints    -> per-player goals + "too low"/"too high"

  // Example display of the day's five targets:
  for (let i = 0; i < game.numRounds; i++) {
    const r = game.getRound(i);
    console.log(`Round ${i + 1}: guess three players totalling ${r.target} goals`);
  }
});