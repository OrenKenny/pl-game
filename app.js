/**
 * app.js — PL Goals Daily
 * Requires: index.html + style.css + players.json in the same folder.
 * players.json shape: { meta: {...}, players: [ { id, name, country, born,
 *   career: { matchesPlayed, goals, assists, nonPenaltyGoals }, clubGoals: [...] } ] }
 */

"use strict";

// ================= daily seeded generation ===================================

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
  return new Date().toISOString().slice(0, 10);
}

/**
 * Build the day's rounds: 5 seeded trios; the target is the trio's
 * combined career goals, so a valid answer always exists.
 */
function buildDailyRounds(players, dateStr, rounds = 5) {
  const rng = mulberry32(dateSeed(dateStr));
  const usable = players.filter(p => p.career && typeof p.career.goals === "number");
  const out = [];
  const seenTargets = new Set();

  let guard = 0;
  while (out.length < rounds && guard < 200) {
    guard++;
    const arr = usable.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    const start = Math.floor(rng() * (arr.length - 3));
    const trio = arr.slice(start, start + 3);
    const target = trio.reduce((s, p) => s + p.career.goals, 0);
    if (seenTargets.has(target)) continue;
    seenTargets.add(target);
    out.push({ target, hiddenIds: trio.map(p => p.id) });
  }
  return out;
}

// ================= persistence ===============================================

const STORAGE_PREFIX = "pl-game-";

function loadState(dateStr) {
  try { return JSON.parse(localStorage.getItem(STORAGE_PREFIX + dateStr)) || {}; }
  catch { return {}; }
}
function saveState(dateStr, state) {
  localStorage.setItem(STORAGE_PREFIX + dateStr, JSON.stringify(state));
}

// ================= game controller ===========================================

async function startGame() {
  const resp = await fetch("players.json");
  if (!resp.ok) throw new Error("players.json not found — is it next to index.html?");
  const data = await resp.json();
  const players = data.players;
  const byId = new Map(players.map(p => [p.id, p]));

  const dateStr = todayUTC();
  const rounds = buildDailyRounds(players, dateStr, 5);
  const state = loadState(dateStr); // { rounds: { 0: {guesses, solved, picks} , ...} }

  function roundState(i) {
    return state.rounds?.[i] || { guesses: [], solved: false, picks: [] };
  }

  function updateRound(i, patch) {
    state.rounds = state.rounds || {};
    state.rounds[i] = { ...roundState(i), ...patch };
    saveState(dateStr, state);
  }

  return { players, byId, dateStr, rounds, roundState, updateRound };
}

// ================= UI ========================================================

let game;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function renderRound(i) {
  const rs = game.roundState(i);
  const round = game.rounds[i];

  const card = el("section", "round-card");
  card.dataset.round = i;

  const head = el("div", "round-head");
  head.append(el("div", "round-title", `Round ${i + 1} of ${game.rounds.length}`));
  const t = el("div", "target", String(round.target));
  t.append(el("small", null, "combined career PL goals"));
  head.append(t);
  card.append(head);

  // 3 slots
  const slots = el("div", "slots");
  for (let s = 0; s < 3; s++) {
    const slot = el("div", "slot" + (rs.picks?.[s] != null ? " filled" : ""));
    slot.dataset.slot = s;
    const pid = rs.picks?.[s];
    if (pid != null) {
      const p = game.byId.get(pid);
      slot.append(el("span", null, p.name));
      slot.append(el("span", "slot-goals", `${p.career.goals} goals`));
      slot.title = "Click to remove";
    } else {
      slot.append(el("span", null, `Player ${s + 1}`));
    }
    slot.addEventListener("click", () => removePick(i, s));
    slots.append(slot);
  }
  card.append(slots);

  // search (hidden when solved)
  if (!rs.solved) {
    const row = el("div", "search-row");
    const input = el("input", "search");
    input.type = "text";
    input.placeholder = "Search a player…";
    input.autocomplete = "off";
    const list = el("div", "suggestions");
    list.style.display = "none";

    input.addEventListener("input", () => {
      const q = input.value.trim().toLowerCase();
      list.innerHTML = "";
      if (q.length < 2) { list.style.display = "none"; return; }
      const picks = rs.picks || [];
      const matches = game.players
        .filter(p => p.name.toLowerCase().includes(q) && !picks.includes(p.id))
        .sort((a, b) => b.career.goals - a.career.goals)
        .slice(0, 8);
      for (const p of matches) {
        const item = el("div", "suggestion");
        item.append(el("span", null, p.name));
        item.append(el("span", "meta", `${p.country || ""} · ${p.career.goals} goals`));
        item.addEventListener("mousedown", (ev) => {   // mousedown beats input blur
          ev.preventDefault();
          addPick(i, p.id);
          input.value = "";
          list.style.display = "none";
        });
        list.append(item);
      }
      list.style.display = matches.length ? "block" : "none";
    });
    input.addEventListener("blur", () => setTimeout(() => (list.style.display = "none"), 150));

    row.append(input, list);
    card.append(row);

    // actions + live sum
    const actions = el("div", "actions");
    const submit = el("button", "btn btn-primary", "Submit guess");
    submit.disabled = (rs.picks?.length || 0) !== 3;
    submit.addEventListener("click", () => submitGuess(i));
    const clear = el("button", "btn btn-ghost", "Clear");
    clear.addEventListener("click", () => { game.updateRound(i, { picks: [] }); rerender(i); });
    const live = el("div", "live-sum");
    updateLiveSum(live, rs.picks || []);
    actions.append(submit, clear, live);
    card.append(actions);
  }

  // feedback history
  const fb = el("div", "feedback");
  for (const g of rs.guesses || []) {
    const row = el("div", "guess-row" + (g.correct ? " correct" : ""));
    const names = g.ids.map(id => game.byId.get(id)?.name).join(", ");
    row.append(el("span", "names", names));
    const sum = el("span", "sum " + (g.correct ? "" : g.sum > round.target ? "over" : "under"),
      `${g.sum} (${g.sum > round.target ? "+" : ""}${g.sum - round.target})`);
    row.append(sum);
    fb.append(row);
  }
  card.append(fb);

  if (rs.solved) card.append(el("div", "solved-banner", "🎉 Correct — " + (rs.guesses?.length || 0) + " guess(es)"));

  return card;
}

function updateLiveSum(live, picks) {
  const total = picks.reduce((s, id) => s + (game.byId.get(id)?.career.goals || 0), 0);
  live.innerHTML = "";
  live.append(el("span", null, "Selected: "));
  live.append(el("strong", null, `${total} goals`));
}

function addPick(roundIdx, playerId) {
  const rs = game.roundState(roundIdx);
  const picks = [...(rs.picks || [])];
  if (picks.length >= 3 || picks.includes(playerId)) return;
  picks.push(playerId);
  game.updateRound(roundIdx, { picks });
  rerender(roundIdx);
}

function removePick(roundIdx, slotIdx) {
  const rs = game.roundState(roundIdx);
  const picks = [...(rs.picks || [])];
  picks.splice(slotIdx, 1);
  game.updateRound(roundIdx, { picks });
  rerender(roundIdx);
}

function submitGuess(roundIdx) {
  const rs = game.roundState(roundIdx);
  const round = game.rounds[roundIdx];
  const picks = rs.picks || [];
  if (picks.length !== 3) return;

  const sum = picks.reduce((s, id) => s + game.byId.get(id).career.goals, 0);
  const correct = sum === round.target;
  const guesses = [...(rs.guesses || []), { ids: picks, sum, correct }];
  game.updateRound(roundIdx, { guesses, solved: correct, picks: correct ? picks : [] });
  rerender(roundIdx);
}

function rerender(roundIdx) {
  const old = document.querySelector(`.round-card[data-round="${roundIdx}"]`);
  old.replaceWith(renderRound(roundIdx));
}

// ================= boot ======================================================

document.addEventListener("DOMContentLoaded", async () => {
  try {
    game = await startGame();
  } catch (err) {
    document.getElementById("rounds").append(el("p", null, "⚠ " + err.message));
    return;
  }
  document.getElementById("game-date").textContent =
    new Date(game.dateStr + "T00:00:00Z").toUTCString().slice(0, 16) + " (UTC)";

  const main = document.getElementById("rounds");
  game.rounds.forEach((_, i) => main.append(renderRound(i)));
});