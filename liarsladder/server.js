const express = require('express');
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const { Server } = require('socket.io');

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(ROOT, 'public')));
app.use('/media', express.static(path.join(ROOT, 'media')));
app.get('/play', (_req, res) => res.sendFile(path.join(ROOT, 'public', 'play.html')));

const DEFAULT_LADDERS = {
  4: 25,
  9: 31,
  18: 38,
  27: 55
};

const DEFAULT_SNAKES = {
  76: 39,
  82: 45,
  88: 48,
  94: 58
};

const DEFAULT_BOARD_SETTINGS = {
  snakeCount: 4,
  ladderCount: 4,
  distribution: 'split',
  maxSnakeDiff: 40,
  maxLadderDiff: 40,
  quizGap: 3
};

const FOOD_REWARD_SQUARES = [25, 50, 75];
const FOOD_BONUS_CHANCE = 0.10;
const FOOD_TRADE_IN_COST = 7;
const FOOD_TRADE_OUT_COUNT = 3;
const CATEGORY_REMAINING_WEIGHT_BOOST = 1.35;

const CATEGORY_FILES = [
  ['Country', 'country.json'],
  ['Puzzle', 'puzzle.json'],
  ['Song', 'song.json'],
  ['Movie-Image', 'movie_image.json'],
  ['Movie-Audio', 'movie_audio.json'],
  ['Movie-Info', 'movie_info.json'],
  ['50/50', 'fifty_fifty.json'],
  ['Multiple Choice', 'multiple_choice.json']
];

const AVATAR_COLORS = [
  '#ef476f',
  '#ffd166',
  '#06d6a0',
  '#118ab2',
  '#8338ec',
  '#f77f00',
  '#4cc9f0',
  '#f72585',
  '#90be6d',
  '#f94144',
  '#43aa8b',
  '#577590'
];

const EDITED_SONG_SUBTYPES = ['sample', 'slowed', 'reversed', 'sped_up', 'extra_slow', 'extra_fast'];

const SONG_INSTRUCTIONS = {
  standard: 'The song will play normally. Guess the song.',
  instrumental: 'The instrumental track will play. Guess the song.',
  custom_mix: 'The custom mix will play. Guess the song.',
  sample: 'Random 1-second samples of the song will play. Guess the song.',
  slowed: 'The song will play slowly. Guess the song.',
  extra_slow: 'The song will play very slowly. Guess the song.',
  reversed: 'The song will play backwards. Guess the song.',
  sped_up: 'The song will play quickly. Guess the song.',
  extra_fast: 'The song will play super quickly. Guess the song.'
};

let qrDataUrl = '';
let questions = loadQuestions();
let timers = new Set();
let activeSummary = null;
let state = freshState();

function freshState() {
  return {
    gameId: id('game'),
    phase: 'lobby',
    players: [],
    eventLog: [],
    eventSeq: 0,
    currentTurnIndex: 0,
    currentTurn: null,
    quizMode: 'auto',
    challengeBadgeCount: 1,
    quizBadgeCount: 2,
    winCondition: 'exact',
    quizQueue: [],
    deferredQuizQueue: [],
    currentQuiz: null,
    quizDev: null,
    quizRoundIndex: 0,
    quizRoundTotal: 0,
    quizRoundSummary: null,
    summary: null,
    powerup: null,
    board: defaultBoard(),
    winnerId: null,
    startedAt: null,
    lockSeq: 0,
    infoRevealSeq: 0
  };
}

function id(prefix) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
}

function localIps() {
  const nets = os.networkInterfaces();
  const addresses = [];
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) addresses.push(net.address);
    }
  }
  return addresses.length ? addresses : ['localhost'];
}

const HOSTS = localIps();
const HOST = HOSTS[0];
const TV_URL = `http://${HOST}:${PORT}/`;
const PLAY_URL = `http://${HOST}:${PORT}/play`;

QRCode.toDataURL(PLAY_URL)
  .then((data) => {
    qrDataUrl = data;
    broadcastState();
  })
  .catch(() => {
    qrDataUrl = '';
  });

function loadQuestions() {
  const byCategory = {};
  const editedSongBag = shuffledEditedSongBag();
  for (const [category, file] of CATEGORY_FILES) {
    const full = path.join(ROOT, 'quizzes', file);
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
      byCategory[category] = parsed.map((question, index) =>
        prepareQuestionRuntime({
          ...question,
          id: question.id || `${file}_${index + 1}`,
          category,
          file,
          played: false
        }, editedSongBag)
      );
    } catch {
      byCategory[category] = [];
    }
  }
  return byCategory;
}

function shuffledEditedSongBag() {
  const bag = [];
  while (bag.length < 256) {
    bag.push(...randomSample(EDITED_SONG_SUBTYPES, EDITED_SONG_SUBTYPES.length));
  }
  return bag;
}

function prepareQuestionRuntime(question, editedSongBag) {
  if (question.category !== 'Song') return question;
  const originalSubtype = String(question.subtype || 'standard');
  if (originalSubtype === 'edited') {
    const assigned = editedSongBag.shift() || EDITED_SONG_SUBTYPES[Math.floor(Math.random() * EDITED_SONG_SUBTYPES.length)];
    return {
      ...question,
      original_subtype: originalSubtype,
      assigned_subtype: assigned,
      subtype: assigned,
      instruction: SONG_INSTRUCTIONS[assigned] || question.instruction || SONG_INSTRUCTIONS.standard
    };
  }
  return {
    ...question,
    instruction: question.instruction || SONG_INSTRUCTIONS[originalSubtype] || SONG_INSTRUCTIONS.standard
  };
}

function resetQuestionRuntime() {
  questions = loadQuestions();
}

function defaultBoard() {
  return {
    ladders: { ...DEFAULT_LADDERS },
    snakes: { ...DEFAULT_SNAKES },
    settings: { ...DEFAULT_BOARD_SETTINGS }
  };
}

function sanitizeBoardSettings(input = {}) {
  const distribution = ['split', 'random', 'normalized'].includes(input.distribution)
    ? input.distribution
    : DEFAULT_BOARD_SETTINGS.distribution;
  return {
    snakeCount: clampInt(input.snakeCount, DEFAULT_BOARD_SETTINGS.snakeCount, 0, 12),
    ladderCount: clampInt(input.ladderCount, DEFAULT_BOARD_SETTINGS.ladderCount, 0, 12),
    distribution,
    maxSnakeDiff: clampInt(input.maxSnakeDiff, DEFAULT_BOARD_SETTINGS.maxSnakeDiff, 1, 98),
    maxLadderDiff: clampInt(input.maxLadderDiff, DEFAULT_BOARD_SETTINGS.maxLadderDiff, 1, 98),
    quizGap: clampInt(input.quizGap, DEFAULT_BOARD_SETTINGS.quizGap, 1, 99)
  };
}

function clampInt(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function generateBoard(settingsInput = {}) {
  const settings = sanitizeBoardSettings(settingsInput);
  let best = null;

  for (let attempt = 0; attempt < 300; attempt += 1) {
    const board = {
      ladders: {},
      snakes: {},
      settings
    };
    const usedStarts = new Set();
    const usedEnds = new Set();
    const usedSquares = new Set([1, 100]);

    placePieces('ladder', settings.ladderCount, settings.maxLadderDiff, settings.distribution, board, usedStarts, usedEnds, usedSquares);
    placePieces('snake', settings.snakeCount, settings.maxSnakeDiff, settings.distribution, board, usedStarts, usedEnds, usedSquares);

    const placed = Object.keys(board.ladders).length + Object.keys(board.snakes).length;
    if (!best || placed > best.placed) best = { board, placed };
    if (Object.keys(board.ladders).length === settings.ladderCount && Object.keys(board.snakes).length === settings.snakeCount) {
      return board;
    }
  }

  return best ? best.board : defaultBoard();
}

function placePieces(kind, count, maxDiff, distribution, board, usedStarts, usedEnds, usedSquares) {
  for (let i = 0; i < count; i += 1) {
    const candidates = pieceCandidates(kind, maxDiff, distribution, usedStarts, usedEnds, usedSquares);
    if (!candidates.length) return;
    const choice = weightedChoice(candidates);
    if (!choice) return;
    if (kind === 'ladder') board.ladders[choice.start] = choice.end;
    else board.snakes[choice.start] = choice.end;
    usedStarts.add(choice.start);
    usedEnds.add(choice.end);
    usedSquares.add(choice.start);
    usedSquares.add(choice.end);
  }
}

function pieceCandidates(kind, maxDiff, distribution, usedStarts, usedEnds, usedSquares) {
  const candidates = [];
  for (let start = 2; start <= 99; start += 1) {
    if (usedSquares.has(start) || usedEnds.has(start)) continue;
    if (distribution === 'split') {
      if (kind === 'ladder' && start > 50) continue;
      if (kind === 'snake' && start < 51) continue;
    }

    const minEnd = kind === 'ladder' ? start + 1 : Math.max(2, start - maxDiff);
    const maxEnd = kind === 'ladder' ? Math.min(99, start + maxDiff) : start - 1;
    for (let end = minEnd; end <= maxEnd; end += 1) {
      if (usedSquares.has(end) || usedStarts.has(end) || end === start) continue;
      const diff = Math.abs(end - start);
      if (diff < 4 || diff > maxDiff) continue;
      let weight = distributionWeight(kind, distribution, start);
      const startGap = minDistanceToSet(start, usedStarts);
      const endGap = minDistanceToSet(end, usedEnds);
      weight *= Math.max(0.25, Math.min(1.6, startGap / 10));
      weight *= Math.max(0.35, Math.min(1.4, endGap / 8));
      weight *= 0.8 + Math.min(diff, maxDiff) / Math.max(1, maxDiff);
      candidates.push({ start, end, weight });
    }
  }
  return candidates;
}

function distributionWeight(kind, distribution, start) {
  if (distribution === 'random') return 1;
  if (distribution === 'split') return 1;
  if (kind === 'snake') return 0.5 + (start / 100) * 2.2;
  return 0.5 + ((100 - start) / 100) * 2.2;
}

function minDistanceToSet(value, set) {
  if (!set.size) return 20;
  let min = 100;
  for (const other of set) min = Math.min(min, Math.abs(value - other));
  return min;
}

function weightedChoice(candidates) {
  const total = candidates.reduce((sum, item) => sum + item.weight, 0);
  let r = Math.random() * total;
  for (const item of candidates) {
    r -= item.weight;
    if (r <= 0) return item;
  }
  return candidates[candidates.length - 1] || null;
}

function schedule(fn, ms) {
  const handle = setTimeout(() => {
    timers.delete(handle);
    fn();
  }, ms);
  timers.add(handle);
  return handle;
}

function clearTimer(handle) {
  if (!handle) return;
  clearTimeout(handle);
  timers.delete(handle);
}

function clearTimers() {
  for (const handle of timers) clearTimeout(handle);
  timers.clear();
  if (activeSummary && activeSummary.resolve) activeSummary.resolve();
  activeSummary = null;
}

function sleep(ms) {
  return new Promise((resolve) => schedule(resolve, ms));
}

function playerById(playerId) {
  return state.players.find((player) => player.id === playerId);
}

function activePlayers() {
  return state.players;
}

function connectedPlayers() {
  return state.players.filter((player) => player.connected);
}

function isAutoQuizMode() {
  return state.quizMode === 'auto' || state.quizMode === 'foodAuto';
}

function isFoodMode() {
  return state.quizMode === 'foodAuto';
}

function freshStats() {
  return {
    turnsTruth: 0,
    turnsLie: 0,
    quiz: { correct: 0, wrong: 0, abstain: 0, byCategory: {} },
    challengesMade: { correct: 0, total: 0 },
    badgesEarned: 0,
    powerupsUsed: 0,
    powerupUses: [],
    displacement: { totalAbs: 0, byTarget: {} }
  };
}

function playerStats(player) {
  if (!player.stats) player.stats = freshStats();
  return player.stats;
}

function recordTurnStats(player, truth) {
  const stats = playerStats(player);
  if (truth) stats.turnsTruth += 1;
  else stats.turnsLie += 1;
}

function recordQuizStats(player, category, status) {
  const stats = playerStats(player);
  if (!stats.quiz.byCategory[category]) {
    stats.quiz.byCategory[category] = { correct: 0, wrong: 0, abstain: 0 };
  }
  if (status === 'correct') {
    stats.quiz.correct += 1;
    stats.quiz.byCategory[category].correct += 1;
  } else if (status === 'wrong') {
    stats.quiz.wrong += 1;
    stats.quiz.byCategory[category].wrong += 1;
  } else {
    stats.quiz.abstain += 1;
    stats.quiz.byCategory[category].abstain += 1;
  }
}

function recordPowerupUse(user, target, badge) {
  const stats = playerStats(user);
  stats.powerupsUsed += 1;
  stats.powerupUses.push({
    index: stats.powerupUses.length + 1,
    badge: badgeLabel(badge),
    targetId: target.id,
    targetName: target.name,
    targetSquare: target.position
  });
}

function recordDisplacement(user, target, badge) {
  if (!user || !target || user.id === target.id || !badge || badge.type !== 'move') return;
  const amount = Math.abs(badge.value || 0);
  if (!amount) return;
  const stats = playerStats(user);
  stats.displacement.totalAbs += amount;
  if (!stats.displacement.byTarget[target.id]) {
    stats.displacement.byTarget[target.id] = {
      targetId: target.id,
      targetName: target.name,
      positive: 0,
      negative: 0
    };
  }
  if (badge.value > 0) stats.displacement.byTarget[target.id].positive += amount;
  else stats.displacement.byTarget[target.id].negative += amount;
}

function addEvent(text, details = '') {
  state.eventSeq += 1;
  state.eventLog.unshift({
    id: state.eventSeq,
    text,
    details,
    at: Date.now()
  });
  state.eventLog = state.eventLog.slice(0, 120);
}

function badgeLabel(badge) {
  if (!badge) return '';
  if (badge.type === 'move') return badge.value > 0 ? `+${badge.value}` : String(badge.value);
  if (badge.type === 'block') return 'Block';
  if (badge.type === 'slot') return 'Slot';
  if (badge.type === 'food') return 'Food';
  if (badge.type === 'truthRate') return 'Truth Rate';
  if (badge.type === 'recentHistory') return 'Recent History';
  if (badge.type === 'inspect') return 'Inspect';
  return badge.type;
}

function makeBadge(type, value = null) {
  const badge = { id: id('badge'), type };
  if (value !== null) badge.value = value;
  badge.label = badgeLabel(badge);
  return badge;
}

function awardBadge() {
  const r = Math.random();
  if (r < 0.30) return makeBadge('move', 1 + Math.floor(Math.random() * 6));
  if (r < 0.60) return makeBadge('move', -(1 + Math.floor(Math.random() * 6)));
  if (r < 0.65) return makeBadge('block');
  if (r < 0.85) return makeBadge('slot');
  if (r < 0.90) return makeBadge('truthRate');
  if (r < 0.95) return makeBadge('recentHistory');
  return makeBadge('inspect');
}

function giveBadges(player, count) {
  const badges = [];
  for (let i = 0; i < count; i += 1) {
    const badge = awardBadge();
    player.badges.push(badge);
    badges.push(badge);
  }
  playerStats(player).badgesEarned += badges.length;
  return badges;
}

function giveFoodBadge(player) {
  const badge = makeBadge('food');
  player.badges.push(badge);
  playerStats(player).badgesEarned += 1;
  return badge;
}

function giveRewardBadges(player, count, source) {
  const badges = giveBadges(player, Math.max(0, Number(count || 0)));
  const foodBonus = badges.length ? maybeGiveFoodBonus(player, source) : null;
  return { badges, foodBonus };
}

function maybeGiveFoodBonus(player, source) {
  if (!isFoodMode() || Math.random() >= FOOD_BONUS_CHANCE) return null;
  const badge = giveFoodBadge(player);
  addEvent(`${player.name} hit the 10% food bonus from ${source} and gained a Food badge.`);
  return badge;
}

function formatList(items) {
  const clean = items.filter(Boolean).map(String);
  if (!clean.length) return '';
  if (clean.length === 1) return clean[0];
  if (clean.length === 2) return `${clean[0]} and ${clean[1]}`;
  return `${clean.slice(0, -1).join(', ')}, and ${clean[clean.length - 1]}`;
}

function badgeLabelsText(badges) {
  return formatList((badges || []).map(badgeLabel));
}

function personalRewardText(reward) {
  let text = reward.badges.length ? `You gain ${badgeLabelsText(reward.badges)}.` : 'You gain no badges.';
  if (reward.foodBonus) text += ' You hit the 10% food bonus and gain Food.';
  return text;
}

function eventRewardText(player, reward) {
  const pieces = [];
  if (reward.badges.length) {
    pieces.push(`${reward.badges.length} badge${reward.badges.length === 1 ? '' : 's'} (${badgeLabelsText(reward.badges)})`);
  }
  if (reward.foodBonus) pieces.push('Food bonus');
  return `${player.name} gained ${pieces.length ? formatList(pieces) : 'no badges'}.`;
}

function addFoodRedemption(foodRedemptions, target) {
  foodRedemptions.set(target.id, {
    playerId: target.id,
    name: target.name,
    count: (foodRedemptions.get(target.id)?.count || 0) + 1
  });
}

function foodRedemptionItems(foodRedemptions) {
  const byCount = new Map();
  for (const redemption of foodRedemptions.values()) {
    if (!byCount.has(redemption.count)) byCount.set(redemption.count, []);
    byCount.get(redemption.count).push(redemption.name);
  }
  return [...byCount.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([count, names]) => ({
      text: `${formatList(names.sort((a, b) => a.localeCompare(b)))} redeemed ${count === 1 ? 'a food badge' : `${count} food badges`}.`
    }));
}

function randomBackN() {
  return 1 + Math.floor(Math.random() * 10);
}

function squareSatisfiesWin(square) {
  return state.winCondition === 'exact' ? square === 100 : square >= 100;
}

function boardQuizGap(board = state.board) {
  return clampInt(
    board && board.settings ? board.settings.quizGap : DEFAULT_BOARD_SETTINGS.quizGap,
    DEFAULT_BOARD_SETTINGS.quizGap,
    1,
    99
  );
}

function isQuizSquare(square) {
  const gap = boardQuizGap();
  return square >= 1 && square <= 99 && square % gap === 0;
}

function isFoodRewardSquare(square) {
  return isFoodMode() && FOOD_REWARD_SQUARES.includes(Number(square));
}

function foodSquaresClaimed(player) {
  if (!Array.isArray(player.foodSquaresClaimed)) player.foodSquaresClaimed = [];
  return player.foodSquaresClaimed;
}

function awardFoodSquareIfNeeded(player) {
  if (!player || !isFoodRewardSquare(player.position)) return null;
  const claimed = foodSquaresClaimed(player);
  if (claimed.includes(player.position)) return null;
  claimed.push(player.position);
  const badge = giveFoodBadge(player);
  player.notice = `You landed on food square ${player.position} and gained a Food badge.`;
  addEvent(`${player.name} landed on food square ${player.position} and gained a Food badge.`);
  return badge;
}

function transportDestination(square) {
  return state.board.ladders[square] || state.board.snakes[square] || null;
}

function transportType(square) {
  if (state.board.ladders[square]) return 'ladder';
  if (state.board.snakes[square]) return 'snake';
  return null;
}

function previewMoveOutcome(start, delta) {
  const move = buildPath(start, delta);
  const outcome = {
    from: start,
    landing: move.final,
    final: move.final,
    transport: null,
    won: move.won
  };

  if (!move.won) {
    const destination = transportDestination(move.final);
    if (destination) {
      outcome.transport = {
        kind: transportType(move.final),
        from: move.final,
        to: destination
      };
      outcome.final = destination;
    }
  }

  return outcome;
}

function moveNotice(action, amount, outcome) {
  const transport = outcome.transport
    ? `, then ${outcome.transport.kind} ${outcome.transport.from} -> ${outcome.transport.to}`
    : '';
  return `${action} ${amount}: square ${outcome.from} -> ${outcome.final}${transport}.`;
}

function clearPhoneNotices() {
  for (const player of state.players) player.notice = '';
}

function ensureQuizRoundSummary() {
  if (!state.quizRoundSummary) {
    state.quizRoundSummary = { players: {} };
  }
  for (const player of state.players) {
    if (!state.quizRoundSummary.players[player.id]) {
      state.quizRoundSummary.players[player.id] = {
        playerId: player.id,
        start: player.position,
        final: player.position,
        correct: 0,
        wrong: 0,
        abstain: 0,
        badges: 0,
        moves: []
      };
    }
  }
}

function playerSummary(player) {
  ensureQuizRoundSummary();
  return state.quizRoundSummary.players[player.id];
}

function summaryTransportText(outcome) {
  return outcome.transport ? `${outcome.transport.kind} ${outcome.transport.from} -> ${outcome.transport.to}` : '';
}

function previewPowerupChainOutcome(start, chain) {
  let position = start;
  const moves = [];
  for (const play of chain) {
    if (!play.badge || play.badge.type !== 'move') continue;
    const before = position;
    const path = buildPath(position, play.badge.value);
    position = path.final;
    moves.push({
      label: badgeLabel(play.badge),
      from: before,
      to: position
    });
    if (path.won) break;
  }

  const outcome = {
    from: start,
    landing: position,
    final: position,
    moves,
    transport: null
  };
  const destination = transportDestination(position);
  if (destination) {
    outcome.transport = {
      kind: transportType(position),
      from: position,
      to: destination
    };
    outcome.final = destination;
  }
  return outcome;
}

async function showTemporarySummary(summary) {
  if (!summary || !summary.items || !summary.items.length) return;
  if (activeSummary) finishSummary(activeSummary.id);
  summary.endsAt = Date.now() + 10000;
  state.summary = summary;
  broadcastState();
  await new Promise((resolve) => {
    const timer = schedule(() => finishSummary(summary.id), 10000);
    activeSummary = { id: summary.id, timer, resolve };
  });
}

function finishSummary(summaryId) {
  if (!activeSummary || activeSummary.id !== summaryId) return;
  clearTimer(activeSummary.timer);
  const resolve = activeSummary.resolve;
  activeSummary = null;
  if (state.summary && state.summary.id === summaryId) state.summary = null;
  broadcastState();
  resolve();
}

async function showBlockingSummary(summary) {
  if (!summary || !summary.items || !summary.items.length) return;
  if (activeSummary) finishSummary(activeSummary.id);
  summary.endsAt = null;
  state.summary = summary;
  broadcastState();
  await new Promise((resolve) => {
    activeSummary = { id: summary.id, timer: null, resolve };
  });
}

function buildPath(start, delta) {
  const path = [start];
  let pos = start;
  let won = false;

  if (delta === 0) return { path, final: pos, won };

  if (delta < 0) {
    for (let i = 0; i < Math.abs(delta); i += 1) {
      pos = Math.max(1, pos - 1);
      path.push(pos);
      if (pos === 1) break;
    }
    return { path, final: pos, won };
  }

  if (state.winCondition === 'pass') {
    for (let i = 0; i < delta; i += 1) {
      pos = Math.min(100, pos + 1);
      path.push(pos);
      if (pos >= 100) {
        won = true;
        break;
      }
    }
    return { path, final: pos, won };
  }

  let direction = 1;
  for (let i = 0; i < delta; i += 1) {
    if (direction === 1 && pos === 100) direction = -1;
    if (direction === 1) {
      pos += 1;
      path.push(pos);
      if (pos === 100 && i === delta - 1) won = true;
      if (pos === 100 && i < delta - 1) direction = -1;
    } else {
      pos = Math.max(1, pos - 1);
      path.push(pos);
    }
  }
  return { path, final: pos, won };
}

function unplayedCategories() {
  return CATEGORY_FILES.map(([category]) => category).filter((category) =>
    (questions[category] || []).some((question) => !question.played)
  );
}

function unplayedCategoryCounts() {
  return CATEGORY_FILES.map(([category]) => ({
    category,
    remaining: (questions[category] || []).filter((question) => !question.played).length
  })).filter((item) => item.remaining > 0);
}

function weightedCategorySample(count) {
  const pool = unplayedCategoryCounts();
  const result = [];
  const minRemaining = Math.min(...pool.map((item) => item.remaining));
  const maxRemaining = Math.max(...pool.map((item) => item.remaining));

  while (pool.length && result.length < count) {
    const weighted = pool.map((item) => {
      const spread = maxRemaining === minRemaining ? 0 : (item.remaining - minRemaining) / (maxRemaining - minRemaining);
      return {
        ...item,
        weight: 1 + spread * CATEGORY_REMAINING_WEIGHT_BOOST
      };
    });
    const total = weighted.reduce((sum, item) => sum + item.weight, 0);
    let roll = Math.random() * total;
    let selectedIndex = 0;
    for (let i = 0; i < weighted.length; i += 1) {
      roll -= weighted[i].weight;
      if (roll <= 0) {
        selectedIndex = i;
        break;
      }
    }
    result.push(pool[selectedIndex].category);
    pool.splice(selectedIndex, 1);
  }
  return result;
}

function randomSample(list, count) {
  const pool = [...list];
  const result = [];
  while (pool.length && result.length < count) {
    const index = Math.floor(Math.random() * pool.length);
    result.push(pool.splice(index, 1)[0]);
  }
  return result;
}

function randomUnplayedQuestion(category) {
  const pool = (questions[category] || []).filter((question) => !question.played);
  if (!pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

function selectQuestionFromCategory(category) {
  const question = randomUnplayedQuestion(category);
  if (!question) return null;
  question.played = true;
  return cleanQuestion(question);
}

function selectQuestionFlat() {
  const pool = [];
  for (const [category] of CATEGORY_FILES) {
    for (const question of questions[category] || []) {
      if (!question.played) pool.push(question);
    }
  }
  if (!pool.length) return null;
  const question = pool[Math.floor(Math.random() * pool.length)];
  question.played = true;
  return cleanQuestion(question);
}

function cleanQuestion(question) {
  return JSON.parse(JSON.stringify(question));
}

function allQuestionsInOrder() {
  const fresh = loadQuestions();
  const ordered = [];
  for (const [category] of CATEGORY_FILES) {
    for (const question of fresh[category] || []) {
      ordered.push(cleanQuestion(question));
    }
  }
  return ordered;
}

function devPreviewPlayers() {
  return [
    { id: 'dev_correct', name: 'Correct', color: '#42d392', avatarData: '' },
    { id: 'dev_wrong', name: 'Wrong', color: '#ff5c77', avatarData: '' },
    { id: 'dev_abstain', name: 'Abstain', color: '#9aa3b7', avatarData: '' }
  ];
}

function correctAnswerText(question) {
  if (!question) return '';
  if (question.category === 'Song') {
    const title = question.name || (question.acceptable_answers && question.acceptable_answers[0]);
    if (question.artist && title) return `${question.artist} - ${title}`;
    if (title) return String(title);
  }
  if (question.category === 'Movie-Audio' && question.name) return String(question.name);
  if (question.acceptable_answer) return String(question.acceptable_answer);
  if (question.acceptable_answers && question.acceptable_answers.length) return String(question.acceptable_answers[0]);
  if (question.name) return String(question.name);
  return 'Correct answer';
}

function wrongAnswerText(question) {
  if (question && (question.category === '50/50' || question.category === 'Multiple Choice')) {
    const correct = normalizeAnswer(question.acceptable_answer);
    const wrong = (question.options || []).find((option) => normalizeAnswer(option) !== correct);
    if (wrong) return String(wrong);
  }
  return 'Wrong answer';
}

function queueQuiz(playerId, square, queueName, selectionMode) {
  if (!isQuizSquare(square)) return null;

  const targetQueue = queueName === 'deferred' ? state.deferredQuizQueue : state.quizQueue;
  const q = {
    id: id('quizq'),
    playerId,
    square,
    selectionMode,
    options: [],
    question: null,
    createdAt: Date.now()
  };

  if (selectionMode === 'player') {
    if (!unplayedCategories().length) {
      addEvent(`Quiz trigger at square ${square} expired — no quizzes remain.`);
      return null;
    }
  } else {
    q.question = selectQuestionFlat();
    if (!q.question) {
      addEvent(`Quiz trigger at square ${square} expired — no quizzes remain.`);
      return null;
    }
  }

  targetQueue.push(q);
  const player = playerById(playerId);
  addEvent(`${player ? player.name : 'A player'} landed on quiz square ${square} — quiz queued.`);
  return q;
}

function finalizePendingQuizSelections() {
  for (const q of state.quizQueue) {
    if (!q.question) {
      q.question = selectQuestionFlat();
      q.options = [];
      if (!q.question) q.expired = true;
    }
  }
  state.quizQueue = state.quizQueue.filter((q) => {
    if (q.expired) {
      addEvent(`Quiz trigger at square ${q.square} expired — no quizzes remain.`);
      return false;
    }
    return true;
  });
}

function nextPendingSelection(playerId) {
  const q = state.quizQueue.find(
    (item) => item.playerId === playerId && item.selectionMode === 'player' && !item.question
  );
  if (!q) return null;
  if (!q.options.length) q.options = weightedCategorySample(3);
  return { queueId: q.id, square: q.square, options: q.options };
}

function publicQuestion(question) {
  if (!question) return null;
  const copy = { ...question };
  delete copy.acceptable_answers;
  delete copy.acceptable_answer;
  delete copy.played;
  return copy;
}

function buildPublicStats() {
  return state.players.map((player) => {
    const stats = playerStats(player);
    const turnTotal = stats.turnsTruth + stats.turnsLie;
    return {
      playerId: player.id,
      name: player.name,
      color: player.color,
      avatarData: player.avatarData,
      square: player.position,
      truthRate: turnTotal ? Math.round((stats.turnsTruth / turnTotal) * 100) : null,
      turnsTruth: stats.turnsTruth,
      turnsLie: stats.turnsLie,
      quiz: stats.quiz,
      challengesMade: stats.challengesMade,
      badgesEarned: stats.badgesEarned,
      powerupsUsed: stats.powerupsUsed,
      powerupUses: stats.powerupUses,
      displacement: stats.displacement
    };
  });
}

function publicState(includeEventDetails = false) {
  return {
    gameId: state.gameId,
    phase: state.phase,
    quizMode: state.quizMode,
    challengeBadgeCount: state.challengeBadgeCount,
    quizBadgeCount: state.quizBadgeCount,
    winCondition: state.winCondition,
    board: state.board,
    summary: state.summary,
    stats: state.phase === 'win' ? buildPublicStats() : null,
    quizDev: state.phase === 'quizDev' && state.quizDev
      ? {
          index: state.quizDev.index + 1,
          total: state.quizDev.questions.length
        }
      : null,
    tvUrl: TV_URL,
    playUrl: PLAY_URL,
    qrDataUrl,
    players: state.players.map((player) => ({
      id: player.id,
      name: player.name,
      color: player.color,
      avatarData: player.avatarData,
      position: player.position,
      badgeCount: player.badges.length,
      nextSlots: player.nextSlots,
      connected: player.connected
    })),
    currentTurn: state.currentTurn
      ? {
          id: state.currentTurn.id,
          playerId: state.currentTurn.playerId,
          status: state.currentTurn.status,
          claim: state.currentTurn.claim || null,
          deadline: state.currentTurn.deadline || null,
          skipVotes: state.currentTurn.skipVotes || []
        }
      : null,
    quizQueueCount: state.quizQueue.length + state.deferredQuizQueue.length,
    currentQuiz: state.currentQuiz
      ? {
          id: state.currentQuiz.id,
          index: state.quizRoundIndex || 0,
          total: state.quizRoundTotal || ((state.quizRoundIndex || 0) + state.quizQueue.length),
          stage: state.currentQuiz.stage,
          question: publicQuestion(state.currentQuiz.question),
          correctAnswer: ['reveal', 'consequence', 'between'].includes(state.currentQuiz.stage)
            ? correctAnswerText(state.currentQuiz.question)
            : null,
          endsAt: state.currentQuiz.endsAt || null,
          reveal: state.currentQuiz.reveal || null,
          devMode: Boolean(state.currentQuiz.devMode),
          devPreviewPlayers: state.currentQuiz.devMode ? devPreviewPlayers() : null,
          replayCount: state.currentQuiz.replayCount || 0
        }
      : null,
    powerup: state.powerup
      ? {
          locked: state.powerup.locked,
          resolving: state.powerup.resolving,
          message: state.powerup.message || ''
        }
      : null,
    winnerId: state.winnerId,
    eventLog: state.eventLog.map((entry) => ({
      id: entry.id,
      text: entry.text,
      details: includeEventDetails ? entry.details : ''
    }))
  };
}

function privateState(player) {
  if (!player) return null;
  const isCurrent = state.currentTurn && state.currentTurn.playerId === player.id;
  const canChallenge =
    state.phase === 'spin' &&
    state.currentTurn &&
    state.currentTurn.status === 'challenge' &&
    !isCurrent &&
    player.connected &&
    !(state.currentTurn.skipVotes || []).includes(player.id);

  return {
    playerId: player.id,
    name: player.name,
    color: player.color,
    avatarData: player.avatarData,
    position: player.position,
    badges: player.badges,
    nextSlots: player.nextSlots,
    isCurrentTurn: Boolean(isCurrent),
    canSpin: Boolean(isCurrent && state.currentTurn.status === 'awaitingSpin'),
    canClaim: Boolean(isCurrent && state.currentTurn.status === 'awaitingClaim'),
    realSpin: isCurrent ? state.currentTurn.realSpin || null : null,
    truthSet: isCurrent ? state.currentTurn.truthSet || [] : [],
    pendingQuizSelection: isCurrent ? nextPendingSelection(player.id) : null,
    canChallenge,
    votedSkip: Boolean(state.currentTurn && (state.currentTurn.skipVotes || []).includes(player.id)),
    notice: player.notice || '',
    infoReveals: player.infoReveals || [],
    quizAnswer:
      state.currentQuiz && ['answer', 'audioPlaying', 'audioPaused'].includes(state.currentQuiz.stage)
        ? state.currentQuiz.answers[player.id] || null
        : null
  };
}

function emitToPlayer(player, payload) {
  if (player.socketId) {
    io.to(player.socketId).emit('state', payload);
  }
}

function broadcastState() {
  io.to('tv').emit('state', { public: publicState(true), private: null });
  for (const player of state.players) {
    emitToPlayer(player, { public: publicState(false), private: privateState(player) });
  }
}

function emitBoardMove(moves) {
  io.emit('board:move', { moves });
}

async function animateAndApplyMove(player, delta, options = {}) {
  const {
    msPerStep = 200,
    queueName = 'current',
    selectionMode = 'auto',
    checkWin = true,
    allowTransport = true,
    triggerQuiz = true,
    reason = 'move'
  } = options;

  const move = buildPath(player.position, delta);
  if (move.path.length > 1) {
    emitBoardMove([{ playerId: player.id, path: move.path, msPerStep, reason }]);
    await sleep((move.path.length - 1) * msPerStep);
  }

  player.position = move.final;
  awardFoodSquareIfNeeded(player);
  broadcastState();

  if (checkWin && move.won) {
    await declareWinner(player.id);
    return { won: true };
  }

  if (triggerQuiz && isQuizSquare(player.position)) {
    queueQuiz(player.id, player.position, queueName, selectionMode);
  }

  if (allowTransport) {
    const destination = transportDestination(player.position);
    if (destination) {
      const from = player.position;
      io.emit('board:transport', {
        playerId: player.id,
        from,
        to: destination,
        kind: transportType(from),
        duration: 800
      });
      await sleep(800);
      player.position = destination;
      awardFoodSquareIfNeeded(player);
      addEvent(`${player.name} hit a ${transportType(from)} at ${from} → ${destination}.`);
      broadcastState();

      if (checkWin && squareSatisfiesWin(destination)) {
        await declareWinner(player.id);
        return { won: true };
      }

      if (triggerQuiz && isQuizSquare(player.position)) {
        queueQuiz(player.id, player.position, queueName, selectionMode);
      }
    }
  }

  broadcastState();
  return { won: false, reachedWin: move.won || player.position >= 100 };
}

async function declareWinner(playerId) {
  if (state.winnerId) return;
  state.winnerId = playerId;
  state.phase = 'win';
  const winner = playerById(playerId);
  addEvent(`${winner ? winner.name : 'A player'} WINS!`);
  io.emit('game:win', { winnerId: playerId });
  broadcastState();
}

function startGame() {
  if (state.phase !== 'lobby' || state.players.length < 2) return;
  resetQuestionRuntime();
  state.phase = 'spin';
  state.startedAt = Date.now();
  state.currentTurnIndex = 0;
  for (const player of state.players) {
    player.position = 1;
    player.badges = [];
    player.nextSlots = 0;
    player.foodSquaresClaimed = [];
    player.history = [];
    player.stats = freshStats();
    player.notice = '';
    player.infoReveals = [];
  }
  clearPhoneNotices();
  addEvent('Game started.');
  broadcastState();
  beginTurn();
}

function startSpinPhase() {
  if (state.winnerId) return;
  clearPhoneNotices();
  state.summary = null;
  state.phase = 'spin';
  state.powerup = null;
  state.currentQuiz = null;
  state.quizQueue = [...state.deferredQuizQueue];
  state.deferredQuizQueue = [];
  state.currentTurnIndex = 0;
  addEvent('Spin phase started.');
  broadcastState();
  beginTurn();
}

function beginTurn() {
  if (state.winnerId || state.phase !== 'spin') return;

  if (state.currentTurnIndex >= state.players.length) {
    finishSpinPhase();
    return;
  }

  const player = state.players[state.currentTurnIndex];
  if (!player || !player.connected) {
    if (player) addEvent(`${player.name}'s turn skipped — disconnected.`);
    state.currentTurnIndex += 1;
    schedule(beginTurn, 250);
    broadcastState();
    return;
  }

  state.currentTurn = {
    id: id('turn'),
    playerId: player.id,
    status: 'awaitingSpin',
    skipVotes: [],
    startedAt: Date.now()
  };
  addEvent(`${player.name}'s turn.`);
  broadcastState();
}

function finishSpinPhase() {
  finalizePendingQuizSelections();
  state.currentTurn = null;
  if (state.quizQueue.length) {
    startQuizPhase();
  } else {
    startPowerupPhase();
  }
}

function skipCurrentTurn(reason = 'skipped') {
  if (!state.currentTurn || state.phase !== 'spin') return;
  const player = playerById(state.currentTurn.playerId);
  if (player) addEvent(`${player.name}'s turn ${reason}.`);
  clearTimer(state.currentTurn.challengeTimer);
  state.currentTurn = null;
  state.currentTurnIndex += 1;
  broadcastState();
  schedule(beginTurn, 250);
}

function rollSpin(player) {
  const slots = Math.min(5, Math.max(0, player.nextSlots || 0));
  player.nextSlots = 0;
  const realSpin = 1 + Math.floor(Math.random() * 6);
  const remaining = [1, 2, 3, 4, 5, 6].filter((n) => n !== realSpin);
  const extras = randomSample(remaining, slots);
  return { realSpin, truthSet: [realSpin, ...extras], slotsUsed: slots };
}

async function handleClaim(player, claim) {
  const turn = state.currentTurn;
  if (!turn || turn.status !== 'awaitingClaim' || turn.playerId !== player.id) return;
  if (!Number.isInteger(claim) || claim < 1 || claim > 6) return;

  turn.status = 'moving';
  turn.claim = claim;
  turn.truth = turn.truthSet.includes(claim);
  broadcastState();

  const result = await animateAndApplyMove(player, claim, {
    msPerStep: 200,
    queueName: 'current',
    selectionMode: 'player',
    checkWin: false,
    reason: 'claim'
  });
  turn.pendingWin = Boolean(result.reachedWin || squareSatisfiesWin(player.position));
  if (state.winnerId) return;

  turn.status = 'challenge';
  turn.deadline = Date.now() + 10000;
  turn.skipVotes = [];
  turn.challengeTimer = schedule(() => resolveNoChallenge('timer'), 10000);
  addEvent(`${player.name} claimed ${claim} — challenge window open.`);
  broadcastState();

  if (!eligibleChallengers().length) {
    resolveNoChallenge('no challengers');
  }
}

function eligibleChallengers() {
  if (!state.currentTurn) return [];
  return connectedPlayers().filter((player) => player.id !== state.currentTurn.playerId);
}

function allChallengersSkipped() {
  const eligible = eligibleChallengers();
  return eligible.length > 0 && eligible.every((player) => state.currentTurn.skipVotes.includes(player.id));
}

async function resolveNoChallenge(reason) {
  const turn = state.currentTurn;
  if (!turn || turn.status !== 'challenge') return;
  turn.status = 'resolved';
  clearTimer(turn.challengeTimer);
  finalizePendingQuizSelections();

  const player = playerById(turn.playerId);
  if (player) {
    player.history.push({
      turnNumber: player.history.length + 1,
      realSpin: turn.realSpin,
      claim: turn.claim,
      truth: turn.truth,
      contested: false
    });
    recordTurnStats(player, turn.truth);
    addEvent(
      `${player.name} claimed ${turn.claim} — moved to square ${player.position}.`,
      `Real spin: ${turn.realSpin}. Truth-set: {${turn.truthSet.join(', ')}}. Claim: ${turn.claim} — ${
        turn.truth ? 'TRUTH' : 'LIE (uncontested)'
      }. Closed by ${reason}.`
    );
  }

  state.currentTurn = null;
  state.currentTurnIndex += 1;
  if (turn.pendingWin && player && squareSatisfiesWin(player.position)) {
    await declareWinner(player.id);
    return;
  }
  broadcastState();
  schedule(beginTurn, 500);
}

async function resolveChallenge(challenger) {
  const turn = state.currentTurn;
  if (!turn || turn.status !== 'challenge') return;

  turn.status = 'resolved';
  clearTimer(turn.challengeTimer);
  finalizePendingQuizSelections();

  const current = playerById(turn.playerId);
  if (!current || !challenger) return;

  current.history.push({
    turnNumber: current.history.length + 1,
    realSpin: turn.realSpin,
    claim: turn.claim,
    truth: turn.truth,
    contested: true
  });
  recordTurnStats(current, turn.truth);

  if (turn.truth) {
    playerStats(challenger).challengesMade.total += 1;
    const reward = giveRewardBadges(current, state.challengeBadgeCount, 'a challenge');
    const back = randomBackN();
    const outcome = previewMoveOutcome(challenger.position, -back);
    const backText = moveNotice('Back', back, outcome);
    current.notice = `You got challenged by ${challenger.name}. You told the truth. ${challenger.name} goes ${backText} ${personalRewardText(reward)}`;
    challenger.notice = `You challenged ${current.name}. They told the truth. You go ${backText}`;
    addEvent(
      `${challenger.name} challenged ${current.name} — ${current.name} told the truth (rolled ${turn.realSpin}, claimed ${turn.claim}). ${eventRewardText(current, reward)} ${challenger.name} ${backText}`
    );
    io.emit('challenge:result', { playerId: current.id, challengerId: challenger.id, truth: true, back });
    await animateAndApplyMove(challenger, -back, {
      msPerStep: 200,
      queueName: 'current',
      selectionMode: 'auto',
      reason: 'challenge-back'
    });
    if (state.winnerId) return;
    if (turn.pendingWin && squareSatisfiesWin(current.position)) {
      state.currentTurn = null;
      await declareWinner(current.id);
      return;
    }
  } else {
    playerStats(challenger).challengesMade.total += 1;
    playerStats(challenger).challengesMade.correct += 1;
    const reward = giveRewardBadges(challenger, state.challengeBadgeCount, 'a challenge');
    const back = randomBackN();
    const outcome = previewMoveOutcome(current.position, -back);
    const backText = moveNotice('Back', back, outcome);
    current.notice = `You got challenged by ${challenger.name}. You lied. You go ${backText}`;
    challenger.notice = `You challenged ${current.name}. They lied! ${personalRewardText(reward)}`;
    addEvent(
      `${challenger.name} challenged ${current.name} — ${current.name} LIED (rolled ${turn.realSpin}, claimed ${turn.claim}). ${eventRewardText(challenger, reward)} ${current.name} ${backText}`
    );
    io.emit('challenge:result', { playerId: current.id, challengerId: challenger.id, truth: false, back });
    await animateAndApplyMove(current, -back, {
      msPerStep: 200,
      queueName: 'current',
      selectionMode: 'auto',
      reason: 'challenge-back'
    });
  }

  if (state.winnerId) return;
  state.currentTurn = null;
  state.currentTurnIndex += 1;
  broadcastState();
  schedule(beginTurn, 2500);
}

function startQuizPhase() {
  if (state.winnerId) return;
  clearPhoneNotices();
  finalizePendingQuizSelections();
  state.summary = null;
  state.quizRoundSummary = { players: {} };
  state.quizRoundIndex = 0;
  state.quizRoundTotal = state.quizQueue.length;
  ensureQuizRoundSummary();
  state.phase = 'quiz';
  state.currentTurn = null;
  addEvent('Quiz phase started.');
  broadcastState();
  schedule(startNextQuiz, 200);
}

function startNextQuiz() {
  if (state.winnerId || state.phase !== 'quiz') return;
  let queued = state.quizQueue.shift();
  while (queued && !queued.question) {
    queued.question = selectQuestionFlat();
    if (!queued.question) queued = state.quizQueue.shift();
  }
  if (!queued) {
    endQuizPhase();
    return;
  }
  state.quizRoundIndex += 1;

  state.currentQuiz = {
    id: id('quiz'),
    queueId: queued.id,
    triggerPlayerId: queued.playerId,
    question: queued.question,
    stage: 'curtain',
    answers: {},
    reveal: null,
    replayCount: 0,
    endsAt: null
  };
  addEvent(`Quiz started: ${queued.question.category}.`);
  io.emit('quiz:stage', { stage: 'curtain' });
  broadcastState();

  schedule(() => {
    if (!state.currentQuiz || state.currentQuiz.stage !== 'curtain') return;
    state.currentQuiz.stage = 'header';
    io.emit('quiz:stage', { stage: 'header' });
    broadcastState();
    if (isAutoQuizMode()) schedule(advanceQuizFromHeader, 3000);
  }, 1300);
}

function startQuizDevMode() {
  if (state.phase !== 'lobby' || state.players.length) return;
  const questionsInOrder = allQuestionsInOrder();
  if (!questionsInOrder.length) {
    addEvent('Quiz dev mode unavailable — no quizzes found.');
    broadcastState();
    return;
  }
  clearTimers();
  activeSummary = null;
  state.phase = 'quizDev';
  state.quizDev = {
    questions: questionsInOrder,
    index: -1
  };
  state.quizRoundIndex = 0;
  state.quizRoundTotal = questionsInOrder.length;
  state.currentQuiz = null;
  state.currentTurn = null;
  state.summary = null;
  addEvent(`Quiz dev mode started: ${questionsInOrder.length} question(s).`);
  startNextDevQuiz();
}

function startNextDevQuiz() {
  if (state.phase !== 'quizDev' || !state.quizDev) return;
  clearTimer(state.currentQuiz && state.currentQuiz.answerTimer);
  state.quizDev.index += 1;
  const question = state.quizDev.questions[state.quizDev.index];
  if (!question) {
    quitQuizDevMode('complete');
    return;
  }
  state.quizRoundIndex = state.quizDev.index + 1;
  state.quizRoundTotal = state.quizDev.questions.length;
  state.currentQuiz = {
    id: id('devquiz'),
    queueId: null,
    triggerPlayerId: null,
    question,
    stage: 'header',
    answers: {},
    reveal: null,
    replayCount: 0,
    endsAt: null,
    devMode: true
  };
  addEvent(`Quiz dev preview ${state.quizRoundIndex}/${state.quizRoundTotal}: ${question.category}.`);
  io.emit('quiz:stage', { stage: 'header' });
  broadcastState();
}

function advanceDevQuiz() {
  if (state.phase !== 'quizDev' || !state.currentQuiz) return;
  const stage = state.currentQuiz.stage;
  if (stage === 'header') {
    if (isAudioQuestion(state.currentQuiz.question)) setDevQuizStage('instruction');
    else startDevAnswerStage();
  } else if (stage === 'instruction') {
    setDevQuizStage('countdown');
  } else if (stage === 'countdown') {
    startDevAudioPlayback();
  } else if (stage === 'audioPlaying') {
    setDevQuizStage('audioPaused');
  } else if (stage === 'audioPaused' || stage === 'answer') {
    revealDevQuiz();
  } else if (stage === 'reveal' || stage === 'between') {
    startNextDevQuiz();
  }
}

function setDevQuizStage(stage) {
  if (state.phase !== 'quizDev' || !state.currentQuiz) return;
  clearTimer(state.currentQuiz.answerTimer);
  state.currentQuiz.stage = stage;
  state.currentQuiz.endsAt = null;
  io.emit('quiz:stage', { stage });
  broadcastState();
  if (stage === 'countdown') {
    state.currentQuiz.answerTimer = schedule(startDevAudioPlayback, 3000);
  }
}

function startDevAnswerStage() {
  if (state.phase !== 'quizDev' || !state.currentQuiz) return;
  setDevQuizStage('answer');
}

function startDevAudioPlayback() {
  if (state.phase !== 'quizDev' || !state.currentQuiz) return;
  clearTimer(state.currentQuiz.answerTimer);
  state.currentQuiz.stage = 'audioPlaying';
  const seconds = Number(state.currentQuiz.question.play_length_seconds || 15);
  state.currentQuiz.endsAt = Date.now() + seconds * 1000;
  io.emit('quiz:stage', { stage: 'audioPlaying', replayCount: state.currentQuiz.replayCount });
  broadcastState();
  state.currentQuiz.answerTimer = schedule(() => {
    if (state.phase === 'quizDev' && state.currentQuiz && state.currentQuiz.stage === 'audioPlaying') {
      setDevQuizStage('audioPaused');
    }
  }, seconds * 1000);
}

function replayDevAudio() {
  if (state.phase !== 'quizDev' || !state.currentQuiz || state.currentQuiz.stage !== 'audioPaused') return;
  state.currentQuiz.replayCount += 1;
  setDevQuizStage('countdown');
}

function revealDevQuiz() {
  if (state.phase !== 'quizDev' || !state.currentQuiz) return;
  clearTimer(state.currentQuiz.answerTimer);
  const question = state.currentQuiz.question;
  state.currentQuiz.stage = 'reveal';
  state.currentQuiz.endsAt = null;
  state.currentQuiz.reveal = {
    dev_correct: {
      playerId: 'dev_correct',
      answerText: correctAnswerText(question),
      status: 'correct',
      originalStatus: 'correct'
    },
    dev_wrong: {
      playerId: 'dev_wrong',
      answerText: wrongAnswerText(question),
      status: 'wrong',
      originalStatus: 'wrong'
    },
    dev_abstain: {
      playerId: 'dev_abstain',
      answerText: '',
      status: 'abstain',
      originalStatus: 'abstain'
    }
  };
  io.emit('quiz:stage', { stage: 'reveal' });
  broadcastState();
}

function quitQuizDevMode(reason = 'quit') {
  clearTimer(state.currentQuiz && state.currentQuiz.answerTimer);
  state.quizDev = null;
  state.currentQuiz = null;
  state.quizRoundIndex = 0;
  state.quizRoundTotal = 0;
  state.summary = null;
  state.phase = 'lobby';
  io.emit('quiz:stage', { stage: 'closed' });
  addEvent(reason === 'complete' ? 'Quiz dev mode complete.' : 'Quiz dev mode closed.');
  broadcastState();
}

function isAudioQuestion(question) {
  return question && (question.category === 'Song' || question.category === 'Movie-Audio');
}

function advanceQuizFromHeader() {
  if (!state.currentQuiz || state.currentQuiz.stage !== 'header') return;
  if (isAudioQuestion(state.currentQuiz.question)) {
    state.currentQuiz.stage = 'instruction';
    io.emit('quiz:stage', { stage: 'instruction' });
    broadcastState();
    schedule(() => {
      if (!state.currentQuiz || state.currentQuiz.stage !== 'instruction') return;
      state.currentQuiz.stage = 'countdown';
      io.emit('quiz:stage', { stage: 'countdown' });
      broadcastState();
      schedule(startAudioPlayback, 3000);
    }, 2000);
  } else {
    startAnswerStage();
  }
}

function startAnswerStage() {
  if (!state.currentQuiz) return;
  state.currentQuiz.stage = 'answer';
  const timerSeconds = Number(state.currentQuiz.question.timer || 15);
  state.currentQuiz.endsAt = isAutoQuizMode() ? Date.now() + timerSeconds * 1000 : null;
  io.emit('quiz:stage', { stage: 'answer' });
  broadcastState();
  if (isAutoQuizMode()) {
    state.currentQuiz.answerTimer = schedule(() => revealQuiz(), timerSeconds * 1000);
  }
}

function startAudioPlayback() {
  if (!state.currentQuiz || state.currentQuiz.stage !== 'countdown') return;
  state.currentQuiz.stage = 'audioPlaying';
  const seconds = Number(state.currentQuiz.question.play_length_seconds || 15);
  state.currentQuiz.endsAt = Date.now() + seconds * 1000;
  io.emit('quiz:stage', { stage: 'audioPlaying', replayCount: state.currentQuiz.replayCount });
  broadcastState();
  state.currentQuiz.answerTimer = schedule(() => {
    if (!state.currentQuiz || state.currentQuiz.stage !== 'audioPlaying') return;
    if (allConnectedAnswered()) {
      revealQuiz();
    } else {
      state.currentQuiz.stage = 'audioPaused';
      state.currentQuiz.endsAt = null;
      io.emit('quiz:stage', { stage: 'audioPaused' });
      broadcastState();
    }
  }, seconds * 1000);
}

function allConnectedAnswered() {
  if (!state.currentQuiz) return false;
  const active = connectedPlayers();
  if (!active.length) return true;
  return active.every((player) => state.currentQuiz.answers[player.id] && state.currentQuiz.answers[player.id].locked);
}

function normalizeAnswer(value) {
  return String(value || '').trim().toLowerCase();
}

function evaluateAnswer(question, answer) {
  if (!answer || answer.abstain) return 'abstain';
  if (question.category === '50/50' || question.category === 'Multiple Choice') {
    if (!answer.value) return 'abstain';
    return normalizeAnswer(answer.value) === normalizeAnswer(question.acceptable_answer) ? 'correct' : 'wrong';
  }
  const value = normalizeAnswer(answer.value);
  if (!value) return 'abstain';
  return (question.acceptable_answers || []).some((accepted) => normalizeAnswer(accepted) === value)
    ? 'correct'
    : 'wrong';
}

function revealQuiz() {
  if (!state.currentQuiz || state.currentQuiz.stage === 'reveal') return;
  clearTimer(state.currentQuiz.answerTimer);

  const reveal = {};
  for (const player of state.players) {
    const answer = state.currentQuiz.answers[player.id] || { value: '', locked: false, abstain: true };
    const status = evaluateAnswer(state.currentQuiz.question, answer);
    reveal[player.id] = {
      playerId: player.id,
      answerText: answer.value || '',
      status,
      originalStatus: status
    };
  }

  state.currentQuiz.stage = 'reveal';
  state.currentQuiz.reveal = reveal;
  state.currentQuiz.endsAt = null;
  io.emit('quiz:stage', { stage: 'reveal' });
  broadcastState();
}

async function beginQuizConsequences() {
  if (!state.currentQuiz || state.currentQuiz.stage !== 'reveal') return;
  state.currentQuiz.stage = 'consequence';

  const wrongMoves = [];
  const awards = [];
  const wrongByJoinOrder = [];

  for (const player of state.players) {
    const result = state.currentQuiz.reveal[player.id];
    if (!result) continue;
    recordQuizStats(player, state.currentQuiz.question.category, result.status);
    if (result.status === 'correct') {
      const reward = giveRewardBadges(player, state.quizBadgeCount, 'a quiz');
      const summary = playerSummary(player);
      summary.correct += 1;
      summary.badges += reward.badges.length + (reward.foodBonus ? 1 : 0);
      awards.push({ playerId: player.id, badges: [...reward.badges, ...(reward.foodBonus ? [reward.foodBonus] : [])] });
      player.notice = `You answered correctly! ${personalRewardText(reward)}`;
      addEvent(`${player.name} answered correctly — ${eventRewardText(player, reward)}`);
    } else if (result.status === 'wrong') {
      playerSummary(player).wrong += 1;
      wrongByJoinOrder.push(player);
    } else {
      playerSummary(player).abstain += 1;
      player.notice = 'You abstained. No effect.';
      addEvent(`${player.name} abstained.`);
    }
  }

  for (const player of wrongByJoinOrder) {
    const back = randomBackN();
    const move = buildPath(player.position, -back);
    const outcome = previewMoveOutcome(player.position, -back);
    wrongMoves.push({ playerId: player.id, path: move.path, msPerStep: 200, back });
    player.pendingQuizBack = { back, move };
    playerSummary(player).moves.push({
      action: 'Back',
      amount: back,
      from: outcome.from,
      to: outcome.final,
      transport: summaryTransportText(outcome)
    });
    player.notice = `You answered wrong. You go ${moveNotice('Back', back, outcome)}`;
    addEvent(`${player.name} answered wrong — ${moveNotice('Back', back, outcome)}`);
  }

  const startDelay = wrongMoves.length ? 800 : 0;
  io.emit('quiz:consequence', { wrongMoves, awards, startDelay });
  broadcastState();

  let maxDuration = 0;
  for (const item of wrongMoves) maxDuration = Math.max(maxDuration, (item.path.length - 1) * 200);
  if (wrongMoves.length) await sleep(startDelay + maxDuration + 500);

  for (const player of wrongByJoinOrder) {
    const pending = player.pendingQuizBack;
    if (!pending) continue;
    delete player.pendingQuizBack;
    player.position = pending.move.final;
    awardFoodSquareIfNeeded(player);

    const destination = transportDestination(player.position);
    if (destination) {
      const from = player.position;
      io.emit('board:transport', {
        playerId: player.id,
        from,
        to: destination,
        kind: transportType(from),
        duration: 800
      });
      await sleep(800);
      player.position = destination;
      awardFoodSquareIfNeeded(player);
      addEvent(`${player.name} hit a ${transportType(from)} at ${from} → ${destination}.`);
    }
  }

  broadcastState();
  ensureQuizRoundSummary();
  for (const player of state.players) {
    playerSummary(player).final = player.position;
  }

  if (state.quizMode === 'manual') {
    state.currentQuiz.stage = 'between';
    io.emit('quiz:stage', { stage: 'between' });
    broadcastState();
  } else {
    schedule(() => {
      if (state.quizQueue.length) startNextQuiz();
      else endQuizPhase();
    }, 700);
  }
}

function buildQuizRoundSummary() {
  if (!state.quizRoundSummary) return null;
  ensureQuizRoundSummary();
  const items = state.players.map((player) => {
    const summary = playerSummary(player);
    return {
      playerId: player.id,
      name: player.name,
      avatarData: player.avatarData,
      color: player.color,
      correct: summary.correct,
      wrong: summary.wrong,
      abstain: summary.abstain,
      from: summary.start,
      to: player.position,
      badges: summary.badges,
      moves: summary.moves
    };
  });
  return {
    id: id('summary'),
    type: 'quiz',
    title: 'Quiz Round Summary',
    items
  };
}

async function endQuizPhase() {
  if (state.winnerId) return;
  state.currentQuiz = null;
  io.emit('quiz:stage', { stage: 'closed' });
  await showTemporarySummary(buildQuizRoundSummary());
  state.quizRoundSummary = null;
  startPowerupPhase();
}

function startPowerupPhase() {
  if (state.winnerId) return;
  clearPhoneNotices();
  state.summary = null;
  state.phase = 'powerup';
  state.currentTurn = null;
  state.currentQuiz = null;
  state.powerup = {
    locked: {},
    stagedBy: {},
    lockOrder: {},
    resolving: false,
    message: 'Power-up phase — apply your badges'
  };
  for (const player of state.players) {
    player.infoReveals = [];
    if (!player.connected) {
      state.powerup.locked[player.id] = true;
      state.powerup.stagedBy[player.id] = [];
    }
  }
  addEvent('Power-up phase started.');
  broadcastState();
  checkPowerupReady();
}

function validatePowerupPlays(player, staged) {
  const available = new Map(player.badges.map((badge) => [badge.id, badge]));
  const used = new Set();
  const plays = [];
  let slotCount = 0;

  for (const item of staged || []) {
    const badge = available.get(item.badgeId);
    const target = playerById(item.targetId);
    if (!badge || !target || used.has(badge.id)) continue;
    if (badge.type === 'slot' && target.id !== player.id) continue;
    if (badge.type === 'slot') {
      slotCount += 1;
      if (slotCount > 5) continue;
    }
    used.add(badge.id);
    recordPowerupUse(player, target, badge);
    plays.push({
      id: id('play'),
      userId: player.id,
      targetId: target.id,
      badge,
      stagedIndex: plays.length
    });
  }

  player.badges = player.badges.filter((badge) => !used.has(badge.id));
  return plays;
}

function tradeBadgesForFood(player, badgeIds = []) {
  const requested = [...new Set((badgeIds || []).map(String))].slice(0, FOOD_TRADE_IN_COST);
  if (requested.length !== FOOD_TRADE_IN_COST) return false;
  const available = new Map(player.badges.map((badge) => [badge.id, badge]));
  const selected = requested.map((badgeId) => available.get(badgeId));
  if (selected.some((badge) => !badge || badge.type === 'food')) return false;
  const remove = new Set(requested);
  player.badges = player.badges.filter((badge) => !remove.has(badge.id));
  player.badges.push(makeBadge('food'));
  player.notice = `Traded ${FOOD_TRADE_IN_COST} non-food badges for 1 Food badge.`;
  addEvent(`${player.name} traded ${FOOD_TRADE_IN_COST} non-food badges for 1 Food badge.`);
  return true;
}

function tradeFoodForBadges(player) {
  const food = player.badges.find((badge) => badge.type === 'food');
  if (!food) return false;
  player.badges = player.badges.filter((badge) => badge.id !== food.id);
  const badges = [];
  for (let i = 0; i < FOOD_TRADE_OUT_COUNT; i += 1) {
    const badge = awardBadge();
    player.badges.push(badge);
    badges.push(badge);
  }
  player.notice = `Traded 1 Food badge for ${FOOD_TRADE_OUT_COUNT} random badges: ${badgeLabelsText(badges)}.`;
  addEvent(`${player.name} traded 1 Food badge for ${FOOD_TRADE_OUT_COUNT} random badges.`);
  return true;
}

function checkPowerupReady() {
  if (state.phase !== 'powerup' || !state.powerup || state.powerup.resolving) return;
  const waiting = state.players.filter((player) => player.connected && !state.powerup.locked[player.id]);
  if (!waiting.length) resolvePowerups();
  else broadcastState();
}

async function resolvePowerups() {
  if (!state.powerup || state.powerup.resolving) return;
  state.powerup.resolving = true;
  state.powerup.message = 'Resolving power-ups';

  const allPlays = [];
  const playersByLock = [...state.players].sort((a, b) => {
    const ao = state.powerup.lockOrder[a.id] ?? 999999;
    const bo = state.powerup.lockOrder[b.id] ?? 999999;
    return ao - bo;
  });

  for (const player of playersByLock) {
    const plays = state.powerup.stagedBy[player.id] || [];
    plays.forEach((play, index) => {
      allPlays.push({
        ...play,
        globalOrder: (state.powerup.lockOrder[player.id] || 0) * 1000 + index
      });
    });
  }

  if (!allPlays.length) {
    state.powerup.message = 'No badges used this round';
    io.emit('powerup:empty');
    broadcastState();
    await sleep(1500);
    startSpinPhase();
    return;
  }

  io.emit('powerup:resolveStart');
  broadcastState();

  let lastInfoRevealAt = 0;
  const foodRedemptions = new Map();
  const summaryItems = [];
  const targetOrder = [];
  const grouped = new Map();
  for (const play of allPlays) {
    if (!grouped.has(play.targetId)) {
      grouped.set(play.targetId, []);
      targetOrder.push(play.targetId);
    }
    grouped.get(play.targetId).push(play);
  }
  targetOrder.sort((a, b) => {
    const firstA = Math.min(...grouped.get(a).map((play) => play.globalOrder));
    const firstB = Math.min(...grouped.get(b).map((play) => play.globalOrder));
    return firstA - firstB;
  });

  for (const targetId of targetOrder) {
    if (state.winnerId) return;
    const target = playerById(targetId);
    if (!target) continue;
    const chain = grouped.get(targetId).sort((a, b) => a.globalOrder - b.globalOrder);
    const chainStart = target.position;
    const hasBlock = chain.some((play) => play.badge.type === 'block');

    if (hasBlock) {
      io.emit('powerup:block', { targetId });
      const movementPlays = chain.filter((play) => play.badge.type === 'move');
      const slotCount = chain.filter((play) => play.badge.type === 'slot').length;
      const foodPlays = chain.filter((play) => play.badge.type === 'food');
      const blockUsers = [...new Set(chain.filter((play) => play.badge.type === 'block').map((play) => {
        const user = playerById(play.userId);
        return user ? user.name : 'A player';
      }))];
      const would = previewPowerupChainOutcome(chainStart, movementPlays);
      summaryItems.push({
        kind: 'blocked',
        targetId: target.id,
        targetName: target.name,
        from: chainStart,
        to: chainStart,
        wouldTo: would.final,
        moves: movementPlays.map((play) => badgeLabel(play.badge)),
        slots: slotCount,
        blockUsers
      });
      for (const play of chain.filter((item) => item.badge.type === 'truthRate' || item.badge.type === 'recentHistory' || item.badge.type === 'inspect')) {
        revealInfo(play);
        lastInfoRevealAt = Date.now();
      }
      for (const play of foodPlays) {
        const user = playerById(play.userId);
        addFoodRedemption(foodRedemptions, target);
        addEvent(`${user ? user.name : 'A player'} redeemed Food for ${target.name}.`);
      }
      addEvent(`${target.name}'s chain was blocked.`);
      await sleep(700);
      continue;
    }

    const appliedMoves = [];
    let slotCount = 0;
    let transportNote = '';
    for (const play of chain) {
      if (state.winnerId) return;
      const user = playerById(play.userId);
      if (!user) continue;

      if (play.badge.type === 'move') {
        const outcome = previewMoveOutcome(target.position, play.badge.value);
        const direction = play.badge.value > 0 ? 'Forward' : 'Back';
        const amount = Math.abs(play.badge.value);
        appliedMoves.push(badgeLabel(play.badge));
        recordDisplacement(user, target, play.badge);
        addEvent(`${user.name} played ${badgeLabel(play.badge)} on ${target.name}.`);
        target.notice = `${user.name} used ${badgeLabel(play.badge)} on you. You go ${moveNotice(direction, amount, outcome)}`;
        if (user.id !== target.id) {
          user.notice = `You used ${badgeLabel(play.badge)} on ${target.name}. ${target.name} goes ${moveNotice(direction, amount, outcome)}`;
        }
        broadcastState();
        const result = await animateAndApplyMove(target, play.badge.value, {
          msPerStep: 100,
          queueName: 'deferred',
          selectionMode: 'auto',
          checkWin: false,
          allowTransport: false,
          triggerQuiz: false,
          reason: 'powerup'
        });
        if (result.won) return;
      } else if (play.badge.type === 'slot') {
        target.nextSlots = Math.min(5, (target.nextSlots || 0) + 1);
        slotCount += 1;
        addEvent(`${user.name} applied a Slot badge to ${target.name}.`);
        broadcastState();
      } else if (play.badge.type === 'truthRate' || play.badge.type === 'recentHistory' || play.badge.type === 'inspect') {
        revealInfo(play);
        lastInfoRevealAt = Date.now();
        addEvent(`${user.name} used ${badgeLabel(play.badge)} on ${target.name}.`);
      } else if (play.badge.type === 'food') {
        addFoodRedemption(foodRedemptions, target);
        addEvent(`${user.name} redeemed Food for ${target.name}.`);
      }
    }

    awardFoodSquareIfNeeded(target);
    if (isQuizSquare(target.position)) queueQuiz(target.id, target.position, 'deferred', 'auto');

    const destination = transportDestination(target.position);
    if (destination) {
      const from = target.position;
      io.emit('board:transport', {
        playerId: target.id,
        from,
        to: destination,
        kind: transportType(from),
        duration: 800
      });
      await sleep(800);
      target.position = destination;
      awardFoodSquareIfNeeded(target);
      transportNote = `${transportType(from)} ${from} -> ${destination}`;
      addEvent(`${target.name} hit a ${transportType(from)} at ${from} → ${destination}.`);
      if (isQuizSquare(target.position)) queueQuiz(target.id, target.position, 'deferred', 'auto');
      broadcastState();
    }

    if (squareSatisfiesWin(target.position)) {
      await declareWinner(target.id);
      return;
    }

    if (appliedMoves.length || slotCount || target.position !== chainStart) {
      summaryItems.push({
        kind: 'resolved',
        targetId: target.id,
        targetName: target.name,
        from: chainStart,
        to: target.position,
        moves: appliedMoves,
        slots: slotCount,
        transport: transportNote
      });
    }
  }

  if (lastInfoRevealAt) {
    const remaining = Math.max(0, 5000 - (Date.now() - lastInfoRevealAt));
    if (remaining) await sleep(remaining);
    for (const player of state.players) player.infoReveals = [];
  }

  await showBlockingSummary({
    id: id('food'),
    type: 'food',
    title: 'Food Redemption',
    items: foodRedemptionItems(foodRedemptions)
  });

  await showTemporarySummary({
    id: id('summary'),
    type: 'powerup',
    title: 'Power-up Summary',
    items: summaryItems
  });
  startSpinPhase();
}

function revealInfo(play) {
  const user = playerById(play.userId);
  const target = playerById(play.targetId);
  if (!user || !target) return;

  let result = '';
  if (play.badge.type === 'truthRate') {
    if (!target.history.length) result = 'No data yet';
    else {
      const truths = target.history.filter((entry) => entry.truth).length;
      const truthful = Math.round((truths / target.history.length) * 100);
      result = `Truthful: ${truthful}%, Lying: ${100 - truthful}%`;
    }
  } else if (play.badge.type === 'recentHistory') {
    if (!target.history.length) result = 'No turns played yet';
    else result = target.history.slice(-3).map((entry) => (entry.truth ? 'Truth' : 'Lie')).join(', ');
  } else if (play.badge.type === 'inspect') {
    if (!target.history.length) result = 'No turns played yet';
    else {
      const last = target.history[target.history.length - 1];
      result = `Real spin: ${last.realSpin}, Claim: ${last.claim}, Verdict: ${last.truth ? 'TRUTH' : 'LIE'}`;
    }
  }

  state.infoRevealSeq += 1;
  user.infoReveals.push({
    id: state.infoRevealSeq,
    targetName: target.name,
    type: badgeLabel(play.badge),
    result
  });
  emitToPlayer(user, { public: publicState(false), private: privateState(user) });
}

function resetGame() {
  clearTimers();
  resetQuestionRuntime();
  state = freshState();
  addEvent('Game reset.');
  io.emit('game:reset');
  broadcastState();
}

io.on('connection', (socket) => {
  socket.on('tv:join', () => {
    socket.join('tv');
    socket.emit('state', { public: publicState(true), private: null });
  });

  socket.on('player:join', ({ name, color, avatarData } = {}) => {
    if (state.phase === 'quizDev') {
      socket.emit('join:rejected', { reason: 'Quiz dev mode is active' });
      return;
    }
    if (state.phase !== 'lobby') {
      socket.emit('join:rejected', { reason: 'Game already started' });
      return;
    }
    if (state.players.length >= 8) {
      socket.emit('join:rejected', { reason: 'Game is full' });
      return;
    }

    const cleanName = String(name || '').trim().slice(0, 16) || `Player ${state.players.length + 1}`;
    const player = {
      id: id('player'),
      socketId: socket.id,
      name: cleanName,
      color: color || AVATAR_COLORS[state.players.length % AVATAR_COLORS.length],
      avatarData: avatarData || '',
      position: 1,
      badges: [],
      nextSlots: 0,
      foodSquaresClaimed: [],
      history: [],
      stats: freshStats(),
      connected: true,
      notice: '',
      infoReveals: []
    };
    socket.playerId = player.id;
    state.players.push(player);
    addEvent(`${player.name} joined.`);
    socket.emit('join:accepted', { playerId: player.id, gameId: state.gameId });
    broadcastState();
  });

  socket.on('player:reconnect', ({ playerId } = {}) => {
    const player = playerById(playerId);
    if (!player) {
      socket.emit('reconnect:rejected');
      return;
    }
    player.connected = true;
    player.socketId = socket.id;
    socket.playerId = player.id;
    if (player.disconnectTimer) {
      clearTimer(player.disconnectTimer);
      player.disconnectTimer = null;
    }
    socket.emit('reconnect:accepted', { playerId: player.id, gameId: state.gameId });
    addEvent(`${player.name} reconnected.`);
    broadcastState();
  });

  socket.on('player:leave', () => {
    const player = playerById(socket.playerId);
    if (!player || state.phase !== 'lobby') return;
    state.players = state.players.filter((item) => item.id !== player.id);
    addEvent(`${player.name} left.`);
    socket.emit('game:reset');
    broadcastState();
  });

  socket.on('settings:update', ({ quizMode, winCondition, challengeBadgeCount, quizBadgeCount } = {}) => {
    if (quizMode === 'auto' || quizMode === 'manual' || quizMode === 'foodAuto') state.quizMode = quizMode;
    if (state.phase === 'lobby' && (winCondition === 'pass' || winCondition === 'exact')) {
      state.winCondition = winCondition;
    }
    if (challengeBadgeCount !== undefined) state.challengeBadgeCount = clampInt(challengeBadgeCount, state.challengeBadgeCount, 0, 20);
    if (quizBadgeCount !== undefined) state.quizBadgeCount = clampInt(quizBadgeCount, state.quizBadgeCount, 0, 20);
    broadcastState();
  });

  socket.on('board:generate', ({ settings } = {}) => {
    if (state.phase !== 'lobby') return;
    state.board = generateBoard(settings || {});
    addEvent(
      `Board generated: ${Object.keys(state.board.snakes).length} snakes, ${Object.keys(state.board.ladders).length} ladders, quiz gap ${boardQuizGap(state.board)}.`
    );
    broadcastState();
  });

  socket.on('summary:continue', () => {
    if (activeSummary) finishSummary(activeSummary.id);
  });

  socket.on('quizDev:start', startQuizDevMode);
  socket.on('quizDev:continue', advanceDevQuiz);
  socket.on('quizDev:skip', startNextDevQuiz);
  socket.on('quizDev:quit', () => quitQuizDevMode('quit'));

  socket.on('game:start', startGame);
  socket.on('game:reset', resetGame);

  socket.on('turn:spin', () => {
    const player = playerById(socket.playerId);
    const turn = state.currentTurn;
    if (!player || !turn || turn.playerId !== player.id || turn.status !== 'awaitingSpin') return;
    clearPhoneNotices();
    const spin = rollSpin(player);
    turn.realSpin = spin.realSpin;
    turn.truthSet = spin.truthSet;
    turn.slotsUsed = spin.slotsUsed;
    turn.status = 'awaitingClaim';
    socket.emit('spin:result', spin);
    broadcastState();
  });

  socket.on('notice:clear', () => {
    const player = playerById(socket.playerId);
    if (!player) return;
    player.notice = '';
    emitToPlayer(player, { public: publicState(false), private: privateState(player) });
  });

  socket.on('turn:claim', ({ claim } = {}) => {
    const player = playerById(socket.playerId);
    if (!player) return;
    handleClaim(player, Number(claim));
  });

  socket.on('challenge:skip', () => {
    const player = playerById(socket.playerId);
    if (!player || !state.currentTurn || state.currentTurn.status !== 'challenge') return;
    if (player.id === state.currentTurn.playerId) return;
    if (!state.currentTurn.skipVotes.includes(player.id)) state.currentTurn.skipVotes.push(player.id);
    if (allChallengersSkipped() && !state.currentTurn.pendingWin) resolveNoChallenge('all skipped');
    else broadcastState();
  });

  socket.on('challenge:challenge', () => {
    const player = playerById(socket.playerId);
    if (!player || !state.currentTurn || state.currentTurn.status !== 'challenge') return;
    if (player.id === state.currentTurn.playerId) return;
    resolveChallenge(player);
  });

  socket.on('quiz:chooseCategory', ({ queueId, category } = {}) => {
    const player = playerById(socket.playerId);
    if (!player || !state.currentTurn || state.currentTurn.playerId !== player.id) return;
    const q = state.quizQueue.find((item) => item.id === queueId && item.playerId === player.id && !item.question);
    if (!q || !q.options.includes(category)) return;
    q.question = selectQuestionFromCategory(category) || selectQuestionFlat();
    q.options = [];
    broadcastState();
  });

  socket.on('quiz:answer', ({ value } = {}) => {
    const player = playerById(socket.playerId);
    if (!player || !state.currentQuiz) return;
    if (!['answer', 'audioPlaying', 'audioPaused'].includes(state.currentQuiz.stage)) return;
    state.currentQuiz.answers[player.id] = {
      value: typeof value === 'string' ? value : '',
      locked: true,
      abstain: !String(value || '').trim()
    };
    if (allConnectedAnswered() && state.currentQuiz.stage !== 'audioPaused') revealQuiz();
    else broadcastState();
  });

  socket.on('quiz:continue', () => {
    if (state.phase === 'quizDev') {
      advanceDevQuiz();
      return;
    }
    if (state.phase !== 'quiz' || !state.currentQuiz) return;
    if (state.currentQuiz.stage === 'header') advanceQuizFromHeader();
    else if (state.currentQuiz.stage === 'answer' && state.quizMode === 'manual') revealQuiz();
    else if (state.currentQuiz.stage === 'audioPaused') revealQuiz();
    else if (state.currentQuiz.stage === 'reveal') beginQuizConsequences();
    else if (state.currentQuiz.stage === 'between') {
      if (state.quizQueue.length) startNextQuiz();
      else endQuizPhase();
    }
  });

  socket.on('quiz:replay', () => {
    if (state.phase === 'quizDev') {
      replayDevAudio();
      return;
    }
    if (!state.currentQuiz || state.currentQuiz.stage !== 'audioPaused') return;
    state.currentQuiz.replayCount += 1;
    state.currentQuiz.stage = 'countdown';
    io.emit('quiz:stage', { stage: 'countdown' });
    broadcastState();
    schedule(startAudioPlayback, 3000);
  });

  socket.on('quiz:override', ({ playerId } = {}) => {
    if (!state.currentQuiz || state.currentQuiz.stage !== 'reveal' || !state.currentQuiz.reveal[playerId]) return;
    const result = state.currentQuiz.reveal[playerId];
    if (result.status === 'abstain') return;
    result.status = result.status === 'correct' ? 'wrong' : 'correct';
    broadcastState();
  });

  socket.on('powerup:done', ({ staged } = {}) => {
    const player = playerById(socket.playerId);
    if (!player || state.phase !== 'powerup' || !state.powerup || state.powerup.locked[player.id]) return;
    const plays = validatePowerupPlays(player, staged || []);
    state.powerup.locked[player.id] = true;
    state.powerup.stagedBy[player.id] = plays;
    state.lockSeq += 1;
    state.powerup.lockOrder[player.id] = state.lockSeq;
    checkPowerupReady();
  });

  socket.on('powerup:trade', ({ direction, badgeIds } = {}) => {
    const player = playerById(socket.playerId);
    if (!player || state.phase !== 'powerup' || !state.powerup || state.powerup.locked[player.id]) return;
    if (direction === 'toFood') tradeBadgesForFood(player, badgeIds);
    else if (direction === 'fromFood') tradeFoodForBadges(player);
    broadcastState();
  });

  socket.on('disconnect', () => {
    const player = playerById(socket.playerId);
    if (!player) return;
    player.connected = false;
    addEvent(`${player.name} disconnected.`);

    if (state.phase === 'spin' && state.currentTurn && state.currentTurn.playerId === player.id) {
      player.disconnectTimer = schedule(() => {
        if (!player.connected && state.currentTurn && state.currentTurn.playerId === player.id) {
          skipCurrentTurn('skipped after disconnect');
        }
      }, 5000);
    }

    if (state.phase === 'powerup' && state.powerup && !state.powerup.locked[player.id]) {
      state.powerup.locked[player.id] = true;
      state.powerup.stagedBy[player.id] = [];
      checkPowerupReady();
    }

    broadcastState();
  });
});

server.listen(PORT, () => {
  console.log(`Ladder Game server running`);
  for (const host of HOSTS) {
    console.log(`TV view:     http://${host}:${PORT}/`);
    console.log(`Player view: http://${host}:${PORT}/play`);
  }
});
