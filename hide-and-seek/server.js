"use strict";

/*
 * Hide & Seek — autoritativer Multiplayer-Server.
 *
 * Ein Zoowärter (Sucher) jagt bis zu 15 Tiere (Verstecker) über eine gewählte
 * Map. Der Server hält den kompletten Spielzustand, rechnet Bewegung, Sicht
 * und Treffer und schickt jedem Client nur das, was er sehen darf.
 *
 * Phasen:  lobby -> voting -> playing -> results -> lobby
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");

// ---------------------------------------------------------------- Konstanten
const PORT = process.env.PORT || 3000;
const TICK_MS = 50; // 20 Hz

// Timer per Umgebungsvariable überschreibbar (praktisch zum Testen).
const envInt = (name, def) => { const v = parseInt(process.env[name], 10); return Number.isFinite(v) && v > 0 ? v : def; };
const VOTE_SECONDS = envInt("VOTE_SECONDS", 15);
const HIDE_SECONDS = envInt("HIDE_SECONDS", 20); // Sucher ist am Rundenstart so lange eingefroren
const ROUND_SECONDS = envInt("ROUND_SECONDS", 600); // 10 Minuten
const RESULT_SECONDS = envInt("RESULT_SECONDS", 8);

const MAX_HIDERS = 15;
const MIN_HUMANS = envInt("MIN_HUMANS", 1);    // so wenige echte Spieler genügen — Bots füllen auf
const BOT_FILL_TO = envInt("BOT_FILL_TO", 6);  // auf so viele Teilnehmer wird mit Bots aufgefüllt (0 = keine Bots)
const BOT_SEEK_RANGE = 470;                    // so weit "sieht" ein Bot-Wärter Tiere
const BOT_FLEE_RANGE = 300;                    // ab dieser Nähe flieht ein Bot-Tier
const BOT_NAMES = ["Rex","Luna","Emma","Bruno","Nala","Milo","Kira","Ben","Rocky","Frida","Paul","Maja","Sam","Toni","Lea","Otto"];

const PLAYER_RADIUS = 20;
const HIDER_SPEED = 205; // px/s
const SEEKER_SPEED = 220; // px/s — minimal schneller, damit Jagen möglich ist
const VIEW_RADIUS = 360; // so weit sieht der Sucher Tiere (plus Sichtlinie)
const SHOOT_RANGE = 540;
const SHOOT_COOLDOWN = 650; // ms
const SURVIVE_REWARD = 10; // Münzen pro Überlebendem

const ANIMALS = ["🦁","🐯","🐻","🦊","🐰","🐼","🐨","🐷","🐮","🐸","🦝","🦌","🐗","🐺","🦓","🐹","🐭","🦔"];

// ------------------------------------------------------------------- Maps
// Wände sind Rechtecke {x,y,w,h}: sie blockieren Bewegung, Sicht und Schüsse.
// Häuser sind begehbare Gebäude [x,y,w,h,door]: ein Ring aus Mauern mit einer
// Türlücke (door = n|e|s|w). Sie werden unten zu normalen Wänden aufgelöst, so
// dass Bewegung/Sicht/Schuss automatisch dieselbe Logik nutzen.
const HOUSE_WALL_T = 22; // Mauerdicke der Häuser
const HOUSE_DOOR_W = 84; // Breite der Türöffnung

const MAPS = {
  zoo: {
    id: "zoo", name: "Zoo", emoji: "🦁",
    theme: { ground: "#5a8f3c", grid: "#6aa049", wall: "#8d6748", wallTop: "#a67c52", roof: "#b5533a" },
    width: 1800, height: 1200,
    walls: [
      [220,180,260,120],[700,150,180,260],[1150,180,300,120],
      [300,520,140,300],[620,560,320,120],[1080,520,120,300],
      [1360,560,260,140],[520,860,260,140],[900,880,360,120],
      [1450,860,180,220],[120,900,140,200],
    ],
    houses: [ [950,320,190,190,"s"], [500,320,190,190,"s"] ],
  },
  jungle: {
    id: "jungle", name: "Dschungel", emoji: "🌴",
    theme: { ground: "#2f6d4f", grid: "#37795a", wall: "#245c3f", wallTop: "#2e7a52", roof: "#7a4a2b" },
    width: 1700, height: 1150,
    walls: [
      [180,160,120,120],[420,300,140,90],[760,180,110,140],[1080,240,130,120],[1360,160,120,120],
      [260,540,130,120],[560,600,160,100],[900,560,120,140],[1200,600,150,110],[1480,560,120,130],
      [200,860,140,110],[520,900,120,130],[860,880,150,110],[1180,900,130,120],[1460,860,120,130],
    ],
    houses: [ [600,360,190,190,"e"], [1360,340,190,190,"s"] ],
  },
  desert: {
    id: "desert", name: "Wüste", emoji: "🏜️",
    theme: { ground: "#d9b26a", grid: "#e0bd7c", wall: "#a9743f", wallTop: "#c68a4d", roof: "#9c5a2c" },
    width: 1750, height: 1150,
    walls: [
      [240,200,200,160],[620,160,160,200],[1050,220,220,150],[1420,180,180,180],
      [180,560,180,180],[520,620,220,150],[980,580,160,200],[1360,600,220,160],
      [300,880,200,150],[720,900,240,140],[1150,880,180,170],[1500,860,160,180],
    ],
    houses: [ [820,380,190,190,"s"], [240,400,190,190,"e"] ],
  },
};

// Ein Haus [x,y,w,h,door] -> Perimeter-Mauern [x,y,w,h] mit einer Türlücke.
function houseToWalls([x, y, w, h, door]) {
  const t = HOUSE_WALL_T, g = HOUSE_DOOR_W, out = [];
  const hEdge = (py, hasDoor) => {            // waagerechte Kante (Nord/Süd)
    if (!hasDoor) { out.push([x, py, w, t]); return; }
    const c = x + w / 2;
    out.push([x, py, (c - g / 2) - x, t]);
    out.push([c + g / 2, py, (x + w) - (c + g / 2), t]);
  };
  const vEdge = (px, hasDoor) => {            // senkrechte Kante (West/Ost), eingerückt
    const y0 = y + t, len = h - 2 * t;
    if (!hasDoor) { out.push([px, y0, t, len]); return; }
    const c = y + h / 2;
    out.push([px, y0, t, (c - g / 2) - y0]);
    out.push([px, c + g / 2, t, (y0 + len) - (c + g / 2)]);
  };
  hEdge(y, door === "n");
  hEdge(y + h - t, door === "s");
  vEdge(x, door === "w");
  vEdge(x + w - t, door === "e");
  return out;
}

// Häuser einmalig in normale Wände auflösen (Kollision/Sicht/Schuss gelten dann automatisch).
for (const id in MAPS) {
  const m = MAPS[id];
  m.houses = m.houses || [];
  for (const ho of m.houses) for (const seg of houseToWalls(ho)) m.walls.push(seg);
}

const MAP_IDS = Object.keys(MAPS);

// ----------------------------------------------------------------- Helpers
const rnd = (min, max) => Math.random() * (max - min) + min;
const rndInt = (min, max) => Math.floor(rnd(min, max + 1));
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const dist2 = (ax, ay, bx, by) => (ax - bx) ** 2 + (ay - by) ** 2;

// Kreis (x,y,r) trifft eine der Wände?
function hitsWall(map, x, y, r) {
  for (const [wx, wy, ww, wh] of map.walls) {
    const cx = clamp(x, wx, wx + ww);
    const cy = clamp(y, wy, wy + wh);
    if (dist2(x, y, cx, cy) < r * r) return true;
  }
  return false;
}

// Liang-Barsky: schneidet die Strecke die Wand? -> Sicht/Schuss blockiert.
function segHitsRect(x0, y0, x1, y1, rx, ry, rw, rh) {
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  const p = [-dx, dx, -dy, dy];
  const q = [x0 - rx, rx + rw - x0, y0 - ry, ry + rh - y0];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) { if (q[i] < 0) return false; }
    else {
      const r = q[i] / p[i];
      if (p[i] < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
  }
  return true;
}

// Freie Sicht zwischen zwei Punkten?
function hasLOS(map, x0, y0, x1, y1) {
  for (const [wx, wy, ww, wh] of map.walls) {
    if (segHitsRect(x0, y0, x1, y1, wx, wy, ww, wh)) return false;
  }
  return true;
}

// Distanz bis zur ersten Wand entlang eines normierten Strahls (sonst maxDist).
function rayWallDist(map, ox, oy, dx, dy, maxDist) {
  let best = maxDist;
  for (const [rx, ry, rw, rh] of map.walls) {
    let tmin = 0, tmax = Infinity;
    // X-Slab
    if (dx === 0) { if (ox < rx || ox > rx + rw) continue; }
    else {
      let ta = (rx - ox) / dx, tb = (rx + rw - ox) / dx;
      if (ta > tb) [ta, tb] = [tb, ta];
      tmin = Math.max(tmin, ta); tmax = Math.min(tmax, tb);
    }
    // Y-Slab
    if (dy === 0) { if (oy < ry || oy > ry + rh) continue; }
    else {
      let ta = (ry - oy) / dy, tb = (ry + rh - oy) / dy;
      if (ta > tb) [ta, tb] = [tb, ta];
      tmin = Math.max(tmin, ta); tmax = Math.min(tmax, tb);
    }
    if (tmax >= tmin && tmax >= 0) {
      const t = tmin >= 0 ? tmin : 0;
      if (t < best) best = t;
    }
  }
  return best;
}

function freeSpawn(map, away) {
  for (let i = 0; i < 300; i++) {
    const x = rnd(60, map.width - 60), y = rnd(60, map.height - 60);
    if (hitsWall(map, x, y, PLAYER_RADIUS + 6)) continue;
    if (away && dist2(x, y, away.x, away.y) < 340 * 340) continue;
    return { x, y };
  }
  return { x: map.width / 2, y: map.height / 2 };
}

// -------------------------------------------------------------- Spielzustand
/** @type {Map<import('ws').WebSocket, Player>} */
const players = new Map();
const coinsByPid = new Map(); // pid -> Münzen (überlebt Reconnect solange der Server läuft)

const game = {
  phase: "lobby",
  map: null,
  choices: [], // Map-IDs zur Abstimmung
  votes: {}, // pid -> mapId
  phaseEndsAt: 0,
  roundEndsAt: 0,
  seekerFrozenUntil: 0,
  results: null, // { survivors, seekerName, reason }
};

let nextId = 1;

class Player {
  constructor(ws, pid, name) {
    this.ws = ws;
    this.bot = false;
    this.wp = null; this._wpAt = 0; this._idleUntil = 0; // Bot-KI
    this.id = nextId++;
    this.pid = pid;
    this.name = name;
    this.host = false;
    this.role = null; // 'seeker' | 'hider'
    this.animal = null;
    this.x = 0; this.y = 0; this.angle = 0;
    this.ax = 0; this.ay = 0; // Eingaberichtung
    this.alive = true;
    this.lastShot = 0;
    this.reward = 0;
    this.coins = coinsByPid.get(pid) || 0;
  }
}

function list() { return [...players.values()]; }
function humans() { return [...players.values()].filter((p) => !p.bot); }
function humanCount() { return humans().length; }

function send(p, msg) {
  if (!p.bot && p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(msg));
}
function broadcast(msg) {
  const s = JSON.stringify(msg);
  for (const p of players.values()) if (!p.bot && p.ws && p.ws.readyState === 1) p.ws.send(s);
}

function ensureHost() {
  const hs = humans();
  if (!hs.some((p) => p.host) && hs[0]) hs[0].host = true;
}

// ------------------------------------------------------------------- Bots
let botCounter = 0;
function addBot() {
  const p = new Player(null, "bot_" + nextId, "🤖 " + BOT_NAMES[botCounter++ % BOT_NAMES.length]);
  p.bot = true;
  players.set(p.id, p);
  return p;
}
function removeBots() { for (const p of [...players.values()]) if (p.bot) players.delete(p.id); }

// ------------------------------------------------------------ Phasenwechsel
function startVoting() {
  if (humanCount() < MIN_HUMANS) return;
  game.phase = "voting";
  game.choices = MAP_IDS.slice(); // aktuell alle drei Maps
  game.votes = {};
  game.phaseEndsAt = Date.now() + VOTE_SECONDS * 1000;
}

function tallyVotes() {
  const count = {};
  for (const id of game.choices) count[id] = 0;
  for (const pid in game.votes) {
    const m = game.votes[pid];
    if (m in count) count[m]++;
  }
  let best = game.choices[0], bestN = -1;
  for (const id of game.choices) {
    if (count[id] > bestN) { bestN = count[id]; best = id; }
  }
  return best;
}

function startRound() {
  const mapId = tallyVotes();
  const map = MAPS[mapId];
  game.map = map;

  // Fehlende Plätze mit Bots auffüllen, damit auch solo gespielt werden kann.
  removeBots();
  const target = Math.min(16, Math.max(BOT_FILL_TO, humanCount()));
  while (list().length < target) addBot();

  const ps = list();
  // Zufälligen Sucher wählen, Rest sind Tiere (max. 15, Überzählige = Zuschauer).
  const seekerIdx = rndInt(0, ps.length - 1);
  let hiderCount = 0;
  ps.forEach((p, i) => {
    p.reward = 0;
    if (i === seekerIdx) {
      p.role = "seeker";
      p.animal = "🧑‍🌾"; // Zoowärter
      p.alive = true;
      const s = freeSpawn(map, null);
      p.x = s.x; p.y = s.y;
      game._seekerSpawn = s;
    } else if (hiderCount < MAX_HIDERS) {
      hiderCount++;
      p.role = "hider";
      p.animal = pick(ANIMALS);
      p.alive = true;
    } else {
      p.role = "spectator";
      p.animal = null;
      p.alive = false;
    }
  });
  // Tiere weit weg vom Sucher verteilen.
  for (const p of ps) {
    if (p.role === "hider") {
      const s = freeSpawn(map, game._seekerSpawn);
      p.x = s.x; p.y = s.y; p.ax = 0; p.ay = 0;
    }
  }
  for (const p of ps) { p.wp = null; p._wpAt = 0; p._idleUntil = 0; p.lastShot = 0; }

  const now = Date.now();
  game.phase = "playing";
  game.roundEndsAt = now + ROUND_SECONDS * 1000;
  game.seekerFrozenUntil = now + HIDE_SECONDS * 1000;
  game.results = null;

  // Jeder Client bekommt seine Map + Rolle + Tier einmalig.
  for (const p of ps) {
    send(p, {
      type: "round",
      map: { id: map.id, name: map.name, emoji: map.emoji, theme: map.theme, width: map.width, height: map.height, walls: map.walls, houses: map.houses },
      role: p.role,
      animal: p.animal,
      roundSeconds: ROUND_SECONDS,
      hideSeconds: HIDE_SECONDS,
    });
  }
}

function aliveHiders() { return list().filter((p) => p.role === "hider" && p.alive); }

function endRound(reason) {
  const survivors = aliveHiders();
  const seeker = list().find((p) => p.role === "seeker");
  for (const p of survivors) {
    p.coins += SURVIVE_REWARD;
    p.reward = SURVIVE_REWARD;
    coinsByPid.set(p.pid, p.coins);
  }
  game.results = {
    reason,
    seekerName: seeker ? seeker.name : "—",
    survivors: survivors.map((p) => ({ name: p.name, animal: p.animal })),
  };
  game.phase = "results";
  game.phaseEndsAt = Date.now() + RESULT_SECONDS * 1000;
}

function toLobby() {
  game.phase = "lobby";
  game.map = null;
  game.results = null;
  removeBots();
  for (const p of players.values()) {
    p.role = null; p.animal = null; p.alive = true; p.ax = 0; p.ay = 0;
  }
}

// -------------------------------------------------------------- Simulation
function stepPlaying(dt, now) {
  const map = game.map;
  const frozenSeeker = now < game.seekerFrozenUntil;
  for (const p of players.values()) {
    if (p.role === "spectator" || !p.alive) continue;
    if (p.role === "seeker" && frozenSeeker) continue;
    let ax = p.ax, ay = p.ay;
    const len = Math.hypot(ax, ay);
    if (len > 1) { ax /= len; ay /= len; }
    const speed = p.role === "seeker" ? SEEKER_SPEED : HIDER_SPEED;
    const dx = ax * speed * dt, dy = ay * speed * dt;
    // Achsengetrennt bewegen, damit man an Wänden entlanggleitet.
    let nx = clamp(p.x + dx, PLAYER_RADIUS, map.width - PLAYER_RADIUS);
    if (hitsWall(map, nx, p.y, PLAYER_RADIUS)) nx = p.x;
    let ny = clamp(p.y + dy, PLAYER_RADIUS, map.height - PLAYER_RADIUS);
    if (hitsWall(map, nx, ny, PLAYER_RADIUS)) ny = p.y;
    p.x = nx; p.y = ny;
  }
}

function doShoot(seeker) {
  const now = Date.now();
  if (game.phase !== "playing") return;
  if (seeker.role !== "seeker" || !seeker.alive) return;
  if (now < game.seekerFrozenUntil) return;
  if (now - seeker.lastShot < SHOOT_COOLDOWN) return;
  seeker.lastShot = now;

  const map = game.map;
  const dx = Math.cos(seeker.angle), dy = Math.sin(seeker.angle);
  const wallDist = rayWallDist(map, seeker.x, seeker.y, dx, dy, SHOOT_RANGE);
  let hitDist = wallDist;
  let target = null;

  for (const h of aliveHiders()) {
    const rx = h.x - seeker.x, ry = h.y - seeker.y;
    const t = rx * dx + ry * dy; // Projektion auf den Strahl
    if (t < 0 || t > hitDist) continue;
    const perp = Math.abs(rx * dy - ry * dx); // Abstand zur Strahllinie
    if (perp <= PLAYER_RADIUS + 4) { target = h; hitDist = t; }
  }

  const endX = seeker.x + dx * hitDist, endY = seeker.y + dy * hitDist;
  broadcast({ type: "shot", x1: seeker.x, y1: seeker.y, x2: endX, y2: endY, hit: !!target });

  if (target) {
    target.alive = false;
    target.ax = 0; target.ay = 0;
    broadcast({ type: "caught", name: target.name, animal: target.animal, by: seeker.name });
    if (aliveHiders().length === 0) endRound("caught");
  }
}

// ----------------------------------------------------------------- Bot-KI
function botWander(bot, map, now) {
  if (!bot.wp || dist2(bot.x, bot.y, bot.wp.x, bot.wp.y) < 45 * 45 || now - bot._wpAt > 3500) {
    bot.wp = freeSpawn(map, null);
    bot._wpAt = now;
    if (bot.role === "hider" && Math.random() < 0.35) bot._idleUntil = now + rndInt(700, 2000);
  }
  if (bot.role === "hider" && bot._idleUntil && now < bot._idleUntil) { bot.ax = 0; bot.ay = 0; return; }
  const ang = Math.atan2(bot.wp.y - bot.y, bot.wp.x - bot.x);
  bot.ax = Math.cos(ang); bot.ay = Math.sin(ang); bot.angle = ang;
}

function botThink(bot, now) {
  const map = game.map;
  if (bot.role === "seeker") {
    // Nächstes Tier mit freier Sichtlinie in Reichweite suchen und jagen.
    let target = null, best = BOT_SEEK_RANGE * BOT_SEEK_RANGE;
    for (const h of aliveHiders()) {
      const d2 = dist2(bot.x, bot.y, h.x, h.y);
      if (d2 < best && hasLOS(map, bot.x, bot.y, h.x, h.y)) { best = d2; target = h; }
    }
    if (target) {
      const ang = Math.atan2(target.y - bot.y, target.x - bot.x);
      bot.angle = ang; bot.ax = Math.cos(ang); bot.ay = Math.sin(ang); bot.wp = null;
      if (now >= game.seekerFrozenUntil && Math.sqrt(best) < SHOOT_RANGE * 0.92) doShoot(bot);
    } else {
      botWander(bot, map, now);
    }
  } else if (bot.role === "hider") {
    // Vor dem Sucher fliehen, sonst umherstreifen / sich verstecken.
    const seeker = list().find((p) => p.role === "seeker");
    let fleeing = false;
    if (seeker) {
      const d2 = dist2(bot.x, bot.y, seeker.x, seeker.y);
      if (d2 < BOT_FLEE_RANGE * BOT_FLEE_RANGE && hasLOS(map, bot.x, bot.y, seeker.x, seeker.y)) {
        const ang = Math.atan2(bot.y - seeker.y, bot.x - seeker.x);
        bot.ax = Math.cos(ang); bot.ay = Math.sin(ang); bot.angle = ang;
        bot.wp = null; bot._idleUntil = 0; fleeing = true;
      }
    }
    if (!fleeing) botWander(bot, map, now);
  }
}

// --------------------------------------------------------- State an Clients
function playersFor(recipient) {
  const arr = [];
  const playing = game.phase === "playing";
  for (const p of players.values()) {
    if (!playing) {
      // Lobby/Voting/Results: nur Namen/Rollen, keine Positionen nötig.
      arr.push({ id: p.id, name: p.name, host: p.host, role: p.role, animal: p.animal, alive: p.alive });
      continue;
    }
    // Während des Spiels Sicht filtern:
    const isSelf = p.id === recipient.id;
    let visible = isSelf;
    if (!isSelf) {
      if (recipient.role === "seeker") {
        // Sucher sieht nur lebende Tiere in Reichweite + mit Sichtlinie.
        if (p.role === "hider" && p.alive &&
            dist2(recipient.x, recipient.y, p.x, p.y) <= VIEW_RADIUS * VIEW_RADIUS &&
            hasLOS(game.map, recipient.x, recipient.y, p.x, p.y)) visible = true;
      } else if (recipient.role === "hider" || recipient.role === "spectator") {
        // Tiere/Zuschauer sehen den Sucher immer und alle lebenden Tiere.
        if (p.role === "seeker") visible = true;
        else if (p.role === "hider" && p.alive) visible = true;
      }
    }
    if (visible) {
      arr.push({ id: p.id, name: p.name, role: p.role, animal: p.animal, alive: p.alive, x: Math.round(p.x), y: Math.round(p.y), angle: +p.angle.toFixed(2) });
    }
  }
  return arr;
}

function buildState(recipient, now) {
  const msg = {
    type: "state",
    phase: game.phase,
    you: { id: recipient.id, host: recipient.host, role: recipient.role, animal: recipient.animal, alive: recipient.alive, coins: recipient.coins },
    counts: { players: humanCount(), hidersAlive: aliveHiders().length, hidersTotal: list().filter((p) => p.role === "hider").length },
    players: playersFor(recipient),
    minPlayers: MIN_HUMANS,
  };
  if (game.phase === "voting") {
    const c = {};
    for (const id of game.choices) c[id] = 0;
    for (const pid in game.votes) if (game.votes[pid] in c) c[game.votes[pid]]++;
    msg.voteLeft = Math.max(0, Math.ceil((game.phaseEndsAt - now) / 1000));
    msg.choices = game.choices.map((id) => ({ id, name: MAPS[id].name, emoji: MAPS[id].emoji, votes: c[id] }));
    msg.yourVote = game.votes[recipient.pid] || null;
  } else if (game.phase === "playing") {
    msg.timeLeft = Math.max(0, Math.ceil((game.roundEndsAt - now) / 1000));
    msg.hideLeft = Math.max(0, Math.ceil((game.seekerFrozenUntil - now) / 1000));
    msg.shootReady = now - recipient.lastShot >= SHOOT_COOLDOWN;
  } else if (game.phase === "results" && game.results) {
    msg.resultLeft = Math.max(0, Math.ceil((game.phaseEndsAt - now) / 1000));
    msg.results = game.results;
    msg.yourReward = recipient.reward;
  }
  return msg;
}

function broadcastState(now) {
  for (const p of players.values()) send(p, buildState(p, now));
}

// ------------------------------------------------------------- Haupt-Loop
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.1, (now - lastTick) / 1000);
  lastTick = now;

  if (game.phase === "voting") {
    const hs = humans();
    const everyoneVoted = hs.length > 0 && hs.every((p) => game.votes[p.pid]);
    if (now >= game.phaseEndsAt || everyoneVoted) {
      if (humanCount() >= MIN_HUMANS) startRound();
      else toLobby();
    }
  } else if (game.phase === "playing") {
    for (const p of players.values()) if (p.bot && p.alive && p.role !== "spectator") botThink(p, now);
    stepPlaying(dt, now);
    if (aliveHiders().length === 0) endRound("caught");
    else if (now >= game.roundEndsAt) endRound("time");
  } else if (game.phase === "results") {
    if (now >= game.phaseEndsAt) toLobby();
  }

  broadcastState(now);
}, TICK_MS);

// ------------------------------------------------------ Nachrichten-Handler
function onMessage(p, raw) {
  let m;
  try { m = JSON.parse(raw); } catch { return; }
  switch (m.type) {
    case "start":
      if (p.host && game.phase === "lobby" && humanCount() >= MIN_HUMANS) startVoting();
      break;
    case "vote":
      if (game.phase === "voting" && game.choices.includes(m.map)) game.votes[p.pid] = m.map;
      break;
    case "input":
      p.ax = clamp(+m.ax || 0, -1, 1);
      p.ay = clamp(+m.ay || 0, -1, 1);
      if (typeof m.angle === "number" && isFinite(m.angle)) p.angle = m.angle;
      break;
    case "shoot":
      doShoot(p);
      break;
    case "setName":
      if (typeof m.name === "string" && m.name.trim()) p.name = m.name.trim().slice(0, 16);
      break;
  }
}

// --------------------------------------------------------- HTTP + WebSocket
const PUBLIC = path.join(__dirname, "public");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

const server = http.createServer((req, res) => {
  let url = decodeURIComponent(req.url.split("?")[0]);
  if (url === "/") url = "/index.html";
  const safe = path.normalize(url).replace(/^(\.\.[/\\])+/, "");
  const file = path.join(PUBLIC, safe);
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("Not found"); return; }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server });
wss.on("connection", (ws) => {
  let player = null;
  ws.on("message", (raw) => {
    // Erste Nachricht muss "hello" sein und legt den Spieler an.
    if (!player) {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type !== "hello") return;
      const pid = (typeof m.pid === "string" && m.pid) ? m.pid.slice(0, 40) : "p" + nextId;
      const name = (typeof m.name === "string" && m.name.trim()) ? m.name.trim().slice(0, 16) : "Spieler";
      player = new Player(ws, pid, name);
      players.set(player.id, player);
      ensureHost();
      send(player, { type: "welcome", id: player.id, host: player.host });
      return;
    }
    onMessage(player, raw);
  });

  ws.on("close", () => {
    if (!player) return;
    const wasSeeker = player.role === "seeker";
    players.delete(player.id);
    ensureHost();
    if (humanCount() === 0) { if (game.phase !== "lobby") toLobby(); return; }
    if (game.phase === "playing") {
      if (wasSeeker) endRound("seeker_left");
      else if (aliveHiders().length === 0 && list().some((p) => p.role === "hider")) endRound("caught");
    } else if (game.phase === "voting" && humanCount() < MIN_HUMANS) {
      toLobby();
    }
  });
});

server.listen(PORT, () => {
  console.log(`\n🦁 Hide & Seek läuft auf  http://localhost:${PORT}\n`);
  console.log("   Öffne die Seite in mehreren Browser-Tabs/Geräten zum Testen.");
  console.log(`   Solo? Fehlende Plätze füllen Bots 🤖 — der Host startet die Runde.\n`);
});
