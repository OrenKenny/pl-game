#!/usr/bin/env node
/**
 * build-players.js
 *
 * Converts a single exported spreadsheet (players.csv) into players.json.
 *
 * Expected CSV layout — one row per PLAYER-CLUB pair, with identity fields
 * (PlayerId, Player, Country, Born) only filled on the first row of each
 * player's block:
 *
 *   PlayerId,Player,Country,Born,Clubs,MatchesPlayed,Goals,Assists,NonPenaltyGoals
 *   1,Erling Haaland,NOR,2000,Manchester City,132,112,24,92
 *   2,Igor Thiago,BRA,2001,Brentford,38,22,1,14
 *   3,Ollie Watkins,ENG,1995,Aston Villa,221,91,37,86
 *   4,Morgan Gibbs-White,ENG,2000,Nottingham,143,32,30,28
 *   ,,,Wolves,11,1,0,1
 *   5,João Pedro,BRA,2001,Brighton,58,19,9,10
 *   ,,,Chelsea,35,15,5,15
 *   ,,,Watford,28,3,1,3
 *
 * Career totals are computed by SUMMING all of a player's club rows
 * (so the per-row stats must be per-club, not career totals — see note below).
 *
 * Usage:
 *   node build-players.js players.csv ../players.json
 *
 * Output shape:
 * {
 *   "meta": { "generatedAt": "...", "numPlayers": N },
 *   "players": [
 *     {
 *       "id": 5,
 *       "name": "João Pedro",
 *       "country": "BRA",
 *       "born": 2001,
 *       "career": { "matchesPlayed": 121, "goals": 37, "assists": 15, "nonPenaltyGoals": 28 },
 *       "clubGoals": [
 *         { "club": "Brighton", "matches": 58, "goals": 19 },
 *         { "club": "Chelsea",  "matches": 35, "goals": 15 },
 *         { "club": "Watford",  "matches": 28, "goals": 3  }
 *       ],
 *       "totalGoals": 37,
 *       "aliases": ["pedro"]
 *     }
 *   ]
 * }
 *
 * Requires Node 18+, no npm dependencies.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { parse as parseArgs } from "node:util";

// --- tiny CSV parser (RFC-4180 style: quoted fields, "" escapes) -------------
function parseCsv(text) {
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field); field = "";
    } else if (c === "\n") {
      row.push(field); rows.push(row); row = []; field = "";
    } else if (c !== "\r") {
      field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function readSheet(path) {
  const rows = parseCsv(readFileSync(path, "utf8"));
  const header = rows.shift().map(h => h.trim().toLowerCase().replace(/\s+/g, ""));
  return rows
    .filter(r => r.some(c => c.trim()))
    .map(r => Object.fromEntries(header.map((h, i) => [h, r[i]?.trim() ?? ""])));
}

const int = s => {
  const n = parseInt(String(s).replace(/[^0-9-]/g, ""), 10);
  return Number.isNaN(n) ? null : n;
};

function slugify(name) {
  return name.toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

// --- main build --------------------------------------------------------------
function build(csvPath, outPath) {
  const rows = readSheet(csvPath);
  if (!rows.length) throw new Error("players.csv is empty");

  const players = new Map(); // id -> player being accumulated
  let current = null;       // player whose block we are inside

  for (const r of rows) {
    // forward-fill: blank PlayerId means "more clubs for the current player"
    if (r.playerid) {
      const id = r.playerid;
      if (players.has(id)) throw new Error(`Duplicate PlayerId block: ${id} (${r.player})`);
      current = {
        id,
        name: r.player.replace(/\s+/g, " ").trim(),
        country: r.country || null,
        born: int(r.born),
        clubs: [],
        career: { matchesPlayed: 0, goals: 0, assists: 0, nonPenaltyGoals: 0 },
      };
      players.set(id, current);
    } else if (!current) {
      throw new Error("Row before the first player block has no PlayerId");
    }

    if (!r.clubs) throw new Error(`Row for ${current.name} has no club name`);

    // this row = one player-club pair
    const club = {
      club: r.clubs.trim(),
      matches: int(r.matchesplayed) ?? 0,
      goals: int(r.goals) ?? 0,
      assists: int(r.assists) ?? 0,
      nonPenaltyGoals: int(r.nonpenaltygoals) ?? 0,
    };
    current.clubs.push(club);
    current.career.matchesPlayed += club.matches;
    current.career.goals += club.goals;
    current.career.assists += club.assists;
    current.career.nonPenaltyGoals += club.nonPenaltyGoals;
  }

  const list = [...players.values()].map(p => ({
    id: p.id,
    name: p.name,
    country: p.country,
    position: null, // add a Position column to the sheet to enable this
    born: p.born,
    career: p.career,
    clubGoals: p.clubs
      .slice()
      .sort((a, b) => b.goals - a.goals)
      .map(c => ({ club: c.club, matches: c.matches, goals: c.goals })),
    totalGoals: p.career.goals,
    aliases: [slugify(p.name.split(" ").at(-1))].filter(Boolean),
  })).sort((a, b) => b.career.goals - a.career.goals);

  // sanity checks
  const names = new Set();
  for (const p of list) {
    if (names.has(p.name)) console.warn(`⚠ duplicate name: ${p.name}`);
    names.add(p.name);
  }

  const out = {
    meta: {
      generatedAt: new Date().toISOString(),
      source: "Excel export (player-club rows)",
      numPlayers: list.length,
    },
    players: list,
  };
  writeFileSync(outPath, JSON.stringify(out));
  console.log(`Wrote ${list.length} players to ${outPath}`);
  console.log(`Top scorer: ${list[0].name} (${list[0].career.goals} goals)`);
}

// --- CLI ---------------------------------------------------------------------
const { positionals } = parseArgs({ allowPositionals: true });
if (positionals.length < 2) {
  console.error("Usage: node build-players.js <players.csv> <output.json>");
  process.exit(1);
}
build(positionals[0], positionals[1]);