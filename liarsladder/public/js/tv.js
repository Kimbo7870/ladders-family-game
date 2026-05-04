const socket = io();

const defaultLadders = { 4: 25, 9: 31, 18: 38, 27: 55 };
const defaultSnakes = { 76: 39, 82: 45, 88: 48, 94: 58 };

let appState = null;
let displayPositions = {};
let animatingPlayers = new Set();
let expandedEvents = new Set();
let settingsOpen = false;
let curtainLifted = false;
let audioContext = null;
let currentSource = null;
let currentStopTimer = null;
let audioToken = 0;
let audioStatus = 'idle';
let audioPrep = null;
let activeAudioKey = '';
let quizHudTimer = null;
let winDetailsView = 'main';

socket.emit('tv:join');

socket.on('state', (payload) => {
  appState = payload.public;
  if (appState.phase !== 'win') winDetailsView = 'main';
  syncDisplayPositions();
  syncAudioPreparation();
  render();
});

socket.on('board:move', ({ moves }) => {
  for (const move of moves || []) animatePath(move);
});

socket.on('board:transport', ({ playerId, to, duration }) => {
  animatingPlayers.add(playerId);
  setTimeout(() => {
    displayPositions[playerId] = to;
    animatingPlayers.delete(playerId);
    renderBoard();
  }, duration || 800);
});

socket.on('quiz:stage', ({ stage }) => {
  const quiz = appState && appState.currentQuiz;
  if (stage === 'countdown') {
    prepareAudio(quiz);
  } else if (stage === 'audioPlaying') {
    startPreparedAudio(quiz);
  } else {
    stopAudio();
    audioPrep = null;
  }
  if (stage !== 'consequence') curtainLifted = false;
});

socket.on('quiz:consequence', ({ wrongMoves, startDelay }) => {
  stopAudio();
  if (wrongMoves && wrongMoves.length) {
    const delay = Number(startDelay || 800);
    curtainLifted = true;
    renderQuiz();
    setTimeout(() => {
      for (const move of wrongMoves) animatePath(move);
    }, delay);
    const max = Math.max(...wrongMoves.map((move) => (move.path.length - 1) * move.msPerStep));
    setTimeout(() => {
      curtainLifted = false;
      renderQuiz();
    }, delay + max + 500);
  }
});

socket.on('powerup:resolveStart', () => {
  renderPowerupOverlay();
});

socket.on('game:reset', () => {
  displayPositions = {};
  animatingPlayers = new Set();
  expandedEvents = new Set();
  settingsOpen = false;
  curtainLifted = false;
  winDetailsView = 'main';
  stopAudio();
});

document.getElementById('settingsButton').addEventListener('click', () => {
  settingsOpen = !settingsOpen;
  renderSettings();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowRight') return;
  const button = activeContinueButton();
  if (!button) return;
  event.preventDefault();
  button.classList.add('key-active');
  if (event.repeat) return;
  triggerTvContinue();
});

document.addEventListener('keyup', (event) => {
  if (event.key !== 'ArrowRight') return;
  const button = activeContinueButton();
  if (button) button.classList.remove('key-active');
});

function activeContinueButton() {
  return document.getElementById('summaryContinue') || document.getElementById('quizContinue');
}

function triggerTvContinue() {
  if (appState && appState.summary) socket.emit('summary:continue');
  else if (appState && appState.phase === 'quizDev') socket.emit('quizDev:continue');
  else if (appState && appState.currentQuiz) socket.emit('quiz:continue');
}

function syncDisplayPositions() {
  if (!appState) return;
  for (const player of appState.players) {
    if (!animatingPlayers.has(player.id)) displayPositions[player.id] = player.position;
  }
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function avatarStyle(player) {
  if (player.avatarData) return `background-image:url('${player.avatarData}')`;
  return `background-color:${player.color || '#ffd166'}`;
}

function squareCoord(square) {
  const rowFromBottom = Math.floor((square - 1) / 10);
  const offset = (square - 1) % 10;
  const col = rowFromBottom % 2 === 0 ? offset : 9 - offset;
  const rowFromTop = 9 - rowFromBottom;
  return {
    col,
    row: rowFromTop,
    x: (col + 0.5) * 10,
    y: (rowFromTop + 0.5) * 10
  };
}

function gridStyle(square) {
  const coord = squareCoord(square);
  return `grid-column:${coord.col + 1};grid-row:${coord.row + 1}`;
}

function render() {
  if (!appState) return;
  renderBanner();
  renderBoard();
  renderSidebar();
  renderSettings();
  renderQuiz();
  renderPowerupOverlay();
  renderSummary();
  renderWin();
}

function boardLadders() {
  return (appState && appState.board && appState.board.ladders) || defaultLadders;
}

function boardSnakes() {
  return (appState && appState.board && appState.board.snakes) || defaultSnakes;
}

function boardQuizGap() {
  const raw = appState && appState.board && appState.board.settings ? appState.board.settings.quizGap : 3;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return 3;
  return Math.max(1, Math.min(99, parsed));
}

function isBoardQuizSquare(square) {
  const gap = boardQuizGap();
  return square >= 1 && square <= 99 && square % gap === 0;
}

function isAutoQuizMode() {
  return appState && (appState.quizMode === 'auto' || appState.quizMode === 'foodAuto');
}

function isFoodMode() {
  return appState && appState.quizMode === 'foodAuto';
}

function isFoodRewardSquare(square) {
  return isFoodMode() && [25, 50, 75].includes(square);
}

function renderBanner() {
  const banner = document.getElementById('banner');
  const current = appState.currentTurn && appState.players.find((p) => p.id === appState.currentTurn.playerId);
  const queue = appState.quizQueueCount ? `<div class="banner-subtitle">${appState.quizQueueCount} quiz trigger(s) queued</div>` : '';

  if (appState.phase === 'lobby') {
    banner.innerHTML = `<div><div class="banner-title">Waiting for players...</div>${queue}</div>`;
  } else if (appState.phase === 'spin' && current) {
    const status = appState.currentTurn.status;
    const text =
      status === 'awaitingSpin'
        ? `${current.name}'s turn`
        : status === 'awaitingClaim'
          ? `${current.name} is choosing a claim`
          : status === 'challenge'
            ? `${current.name} claimed ${appState.currentTurn.claim} — challenge window open`
            : `${current.name}'s move`;
    banner.innerHTML = `<div><div class="banner-title">${escapeHtml(text)}</div>${queue}</div>`;
  } else if (appState.phase === 'quiz') {
    banner.innerHTML = `<div><div class="banner-title">Quiz phase</div><div class="banner-subtitle">Curtain is active</div></div>`;
  } else if (appState.phase === 'quizDev') {
    const dev = appState.quizDev;
    const subtitle = dev ? `Preview ${dev.index}/${dev.total}` : 'Preview mode';
    banner.innerHTML = `<div><div class="banner-title">Quiz Dev Mode</div><div class="banner-subtitle">${escapeHtml(subtitle)}</div></div>`;
  } else if (appState.phase === 'powerup') {
    const msg = appState.powerup ? appState.powerup.message : 'Power-up phase';
    banner.innerHTML = `<div><div class="banner-title">${escapeHtml(msg)}</div>${queue}</div>`;
  } else if (appState.phase === 'win') {
    banner.innerHTML = `<div><div class="banner-title">Game complete</div></div>`;
  }
}

function renderBoard() {
  const board = document.getElementById('board');
  const currentId = appState.currentTurn ? appState.currentTurn.playerId : null;
  const bySquare = new Map();
  for (const player of appState.players) {
    const pos = displayPositions[player.id] || player.position;
    if (!bySquare.has(pos)) bySquare.set(pos, []);
    bySquare.get(pos).push(player);
  }

  let html = '';
  for (let square = 1; square <= 100; square += 1) {
    const quiz = isBoardQuizSquare(square) ? ' quiz' : '';
    const food = isFoodRewardSquare(square);
    const destination = boardLadders()[square] || boardSnakes()[square];
    const players = bySquare.get(square) || [];
    html += `<div class="cell${quiz}" style="${gridStyle(square)}"><span>${square}</span>`;
    if (food) html += `<span class="food-square-icon" title="Food reward">🍽</span>`;
    if (destination) html += `<span class="destination-label">→ ${destination}</span>`;
    if (players.length === 1) {
      const player = players[0];
      html += `<div class="avatar-row single"><div class="avatar single ${player.id === currentId ? 'current' : ''}" style="${avatarStyle(player)}" title="${escapeHtml(player.name)}"></div></div>`;
    } else if (players.length > 1) {
      html += `<div class="avatar-row multi">`;
      for (const player of players) {
        html += `<div class="avatar small ${player.id === currentId ? 'current' : ''}" style="${avatarStyle(player)}" title="${escapeHtml(player.name)}"></div>`;
      }
      html += `</div>`;
    }
    html += `</div>`;
  }
  html += renderConnectionsSvg();
  board.innerHTML = html;
}

function renderConnectionsSvg() {
  let svg = '<svg class="board-svg" viewBox="0 0 100 100" preserveAspectRatio="none">';
  for (const [from, to] of Object.entries(boardLadders())) {
    const a = squareCoord(Number(from));
    const b = squareCoord(Number(to));
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const ox = (-dy / len) * 1.3;
    const oy = (dx / len) * 1.3;
    svg += `<line x1="${a.x + ox}" y1="${a.y + oy}" x2="${b.x + ox}" y2="${b.y + oy}" stroke="#8b5a2b" stroke-width="0.9" opacity="0.62"/>`;
    svg += `<line x1="${a.x - ox}" y1="${a.y - oy}" x2="${b.x - ox}" y2="${b.y - oy}" stroke="#8b5a2b" stroke-width="0.9" opacity="0.62"/>`;
    for (const t of [0.22, 0.42, 0.62, 0.82]) {
      const x = a.x + dx * t;
      const y = a.y + dy * t;
      svg += `<line x1="${x + ox}" y1="${y + oy}" x2="${x - ox}" y2="${y - oy}" stroke="#8b5a2b" stroke-width="0.75" opacity="0.62"/>`;
    }
  }
  for (const [from, to] of Object.entries(boardSnakes())) {
    const a = squareCoord(Number(from));
    const b = squareCoord(Number(to));
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const curve = Number(from) % 2 === 0 ? 8 : -8;
    svg += `<path d="M ${a.x} ${a.y} C ${midX + curve} ${a.y}, ${midX - curve} ${b.y}, ${b.x} ${b.y}" fill="none" stroke="#2d8659" stroke-width="1.7" opacity="0.62" stroke-linecap="round"/>`;
    svg += `<circle cx="${a.x}" cy="${a.y}" r="1.7" fill="#2d8659" opacity="0.72"/>`;
  }
  svg += '</svg>';
  return svg;
}

function renderSidebar() {
  renderLobbyPanel();
  renderPlayerList();
  renderEventLog();
}

function renderLobbyPanel() {
  const panel = document.getElementById('lobbyPanel');
  if (appState.phase !== 'lobby') {
    panel.innerHTML = `<h2 class="side-title">Game</h2><div class="phone-muted">Player URL</div><div class="url">${escapeHtml(appState.playUrl)}</div>`;
    return;
  }

  panel.innerHTML = `
    <h2 class="side-title">Lobby</h2>
    ${appState.qrDataUrl ? `<img class="qr" src="${appState.qrDataUrl}" alt="QR code">` : ''}
    <div class="url">${escapeHtml(appState.playUrl)}</div>
    <div class="field">
      <label>Win condition</label>
      <select id="winConditionSelect">
        <option value="exact" ${appState.winCondition === 'exact' ? 'selected' : ''}>Must land exactly on 100</option>
        <option value="pass" ${appState.winCondition === 'pass' ? 'selected' : ''}>Land on or pass 100</option>
      </select>
    </div>
    <div class="field">
      <label>Quiz mode</label>
      <select id="quizModeSelect">
        <option value="auto" ${appState.quizMode === 'auto' ? 'selected' : ''}>Auto</option>
        <option value="foodAuto" ${appState.quizMode === 'foodAuto' ? 'selected' : ''}>Food Auto</option>
        <option value="manual" ${appState.quizMode === 'manual' ? 'selected' : ''}>Manual</option>
      </select>
    </div>
    <button id="startGame" class="primary-button" ${appState.players.length < 2 ? 'disabled' : ''}>Start Game</button>
  `;
  document.getElementById('startGame').onclick = () => socket.emit('game:start');
  document.getElementById('winConditionSelect').onchange = (event) =>
    socket.emit('settings:update', { winCondition: event.target.value });
  document.getElementById('quizModeSelect').onchange = (event) =>
    socket.emit('settings:update', { quizMode: event.target.value });
}

function renderPlayerList() {
  const panel = document.getElementById('playerList');
  const currentId = appState.currentTurn ? appState.currentTurn.playerId : null;
  const rows = appState.players
    .map(
      (player) => `
      <div class="player-row ${player.id === currentId ? 'current' : ''} ${player.connected ? '' : 'disconnected'}">
        <div class="mini-avatar" style="${avatarStyle(player)}"></div>
        <div>
          <div>${escapeHtml(player.name)}</div>
          <div class="player-meta">Square ${player.position}${player.connected ? '' : ' · disconnected'}</div>
        </div>
        <div>
          <span class="badge-pill">⚡${player.badgeCount}</span>
          ${player.nextSlots ? `<span class="badge-pill">S${player.nextSlots}</span>` : ''}
        </div>
      </div>
    `
    )
    .join('');
  panel.innerHTML = `<h2 class="side-title">Players</h2>${rows || '<div class="phone-muted">No players yet</div>'}`;
}

function renderEventLog() {
  const panel = document.getElementById('eventLog');
  const entries = appState.eventLog
    .map(
      (entry) => `
      <div class="event-entry ${expandedEvents.has(entry.id) ? 'expanded' : ''}" data-event-id="${entry.id}">
        <div>${escapeHtml(entry.text)}</div>
        ${entry.details ? `<div class="event-details">${escapeHtml(entry.details)}</div>` : ''}
      </div>
    `
    )
    .join('');
  panel.innerHTML = `<h2 class="side-title">Event Log</h2><div class="event-list">${entries}</div>`;
  panel.querySelectorAll('.event-entry').forEach((entry) => {
    entry.onclick = () => {
      const id = Number(entry.dataset.eventId);
      if (expandedEvents.has(id)) expandedEvents.delete(id);
      else expandedEvents.add(id);
      renderEventLog();
    };
  });
}

function renderSettings() {
  const modal = document.getElementById('settingsModal');
  if (!settingsOpen || !appState) {
    modal.classList.add('hidden');
    modal.innerHTML = '';
    return;
  }
  modal.classList.remove('hidden');
  const boardSettings = (appState.board && appState.board.settings) || {
    snakeCount: 4,
    ladderCount: 4,
    distribution: 'split',
    maxSnakeDiff: 40,
    maxLadderDiff: 40,
    quizGap: 3
  };
  modal.innerHTML = `
    <h2 class="side-title">Settings</h2>
    <div class="field">
      <label>Quiz mode</label>
      <select id="settingsQuizMode">
        <option value="auto" ${appState.quizMode === 'auto' ? 'selected' : ''}>Auto</option>
        <option value="foodAuto" ${appState.quizMode === 'foodAuto' ? 'selected' : ''}>Food Auto</option>
        <option value="manual" ${appState.quizMode === 'manual' ? 'selected' : ''}>Manual</option>
      </select>
    </div>
    <div class="settings-grid">
      <div class="field">
        <label>Challenge power-up count</label>
        <input id="challengeBadgeCountInput" type="number" min="0" max="20" value="${Number(appState.challengeBadgeCount == null ? 1 : appState.challengeBadgeCount)}">
      </div>
      <div class="field">
        <label>Quiz power-up count</label>
        <input id="quizBadgeCountInput" type="number" min="0" max="20" value="${Number(appState.quizBadgeCount == null ? 2 : appState.quizBadgeCount)}">
      </div>
    </div>
    ${
      appState.phase === 'lobby'
        ? `<div class="settings-divider"></div>
          <h2 class="side-title">Board Generator</h2>
          <div class="settings-grid">
            <div class="field">
              <label>Snakes</label>
              <input id="snakeCountInput" type="number" min="0" max="12" value="${Number(boardSettings.snakeCount)}">
            </div>
            <div class="field">
              <label>Ladders</label>
              <input id="ladderCountInput" type="number" min="0" max="12" value="${Number(boardSettings.ladderCount)}">
            </div>
          </div>
          <div class="field">
            <label>Distribution</label>
            <select id="distributionSelect">
              <option value="split" ${boardSettings.distribution === 'split' ? 'selected' : ''}>Split</option>
              <option value="normalized" ${boardSettings.distribution === 'normalized' ? 'selected' : ''}>Normalized</option>
              <option value="random" ${boardSettings.distribution === 'random' ? 'selected' : ''}>Random</option>
            </select>
          </div>
          <div class="settings-grid">
            <div class="field">
              <label>Max snake diff</label>
              <input id="maxSnakeDiffInput" type="number" min="1" max="98" value="${Number(boardSettings.maxSnakeDiff)}">
            </div>
            <div class="field">
              <label>Max ladder diff</label>
              <input id="maxLadderDiffInput" type="number" min="1" max="98" value="${Number(boardSettings.maxLadderDiff)}">
            </div>
          </div>
          <div class="field">
            <label>Quiz box gap</label>
            <input id="quizGapInput" type="number" min="1" max="99" value="${Number(boardSettings.quizGap || 3)}">
          </div>
          <button id="generateBoard" class="secondary-button">Generate Board</button>
          ${
            appState.players.length === 0
              ? `<div class="settings-divider settings-divider-loose"></div><button id="quizDevStart" class="secondary-button dev-button">Quiz (dev)</button>`
              : ''
          }`
        : ''
    }
    <div class="settings-actions"><button id="resetGame" class="danger-button reset-button">Reset Game</button></div>
  `;
  document.getElementById('settingsQuizMode').onchange = (event) =>
    socket.emit('settings:update', { quizMode: event.target.value });
  document.getElementById('challengeBadgeCountInput').onchange = (event) =>
    socket.emit('settings:update', { challengeBadgeCount: event.target.value });
  document.getElementById('quizBadgeCountInput').onchange = (event) =>
    socket.emit('settings:update', { quizBadgeCount: event.target.value });
  const generate = document.getElementById('generateBoard');
  if (generate) {
    generate.onclick = () => {
      socket.emit('board:generate', {
        settings: {
          snakeCount: document.getElementById('snakeCountInput').value,
          ladderCount: document.getElementById('ladderCountInput').value,
          distribution: document.getElementById('distributionSelect').value,
          maxSnakeDiff: document.getElementById('maxSnakeDiffInput').value,
          maxLadderDiff: document.getElementById('maxLadderDiffInput').value,
          quizGap: document.getElementById('quizGapInput').value
        }
      });
    };
  }
  const quizDev = document.getElementById('quizDevStart');
  if (quizDev) quizDev.onclick = () => socket.emit('quizDev:start');
  document.getElementById('resetGame').onclick = () => {
    if (confirm('Reset entire game?')) socket.emit('game:reset');
  };
}

function renderQuiz() {
  const curtain = document.getElementById('quizCurtain');
  const quiz = appState.currentQuiz;
  if (!['quiz', 'quizDev'].includes(appState.phase) || !quiz) {
    clearQuizHudTimer();
    curtain.className = 'quiz-curtain hidden';
    curtain.innerHTML = '';
    return;
  }

  curtain.className = `quiz-curtain ${curtainLifted ? 'lifted' : ''}`;
  const stage = quiz.stage;
  const question = quiz.question || {};
  const hud = renderQuizHud(quiz);
  let controls = '';
  if (appState.phase === 'quizDev') {
    if (stage !== 'countdown') {
      controls += `<button id="quizContinue" class="secondary-button quiz-continue">Continue</button>`;
    }
    controls += `<button id="quizSkip" class="secondary-button quiz-continue quiz-skip">Skip Question</button>`;
    controls += `<button id="quizQuit" class="danger-button quiz-continue quiz-quit">Quit Dev</button>`;
  } else if ((stage === 'header' && appState.quizMode === 'manual') || (stage === 'answer' && appState.quizMode === 'manual') || stage === 'audioPaused' || stage === 'reveal' || stage === 'between') {
    controls += `<button id="quizContinue" class="secondary-button quiz-continue">Continue</button>`;
  }
  if (stage === 'audioPaused') {
    controls += `<button id="quizReplay" class="secondary-button quiz-continue quiz-replay">Replay</button>`;
  }
  const controlBlock = controls ? `<div class="quiz-controls">${controls}</div>` : '';

  let body = '';
  if (stage === 'curtain') {
    body = `<div class="quiz-panel"><div class="quiz-title">TRIVIA</div></div>`;
  } else if (stage === 'header') {
    body = renderQuizHeader(question, appState.phase !== 'quizDev' && isAutoQuizMode());
  } else if (stage === 'instruction') {
    body = `<div class="quiz-panel"><div class="quiz-category">${escapeHtml(question.category)}</div><div class="quiz-question">${escapeHtml(question.instruction || 'Listen carefully')}</div></div>`;
  } else if (stage === 'countdown') {
    body = `<div class="quiz-panel"><div class="countdown-sequence"><span>3</span><span>2</span><span>1</span></div></div>`;
  } else if (stage === 'audioPlaying') {
    body = renderAudioPlayingDisplay(question, quiz);
  } else if (stage === 'audioPaused') {
    body = `<div class="quiz-panel">${renderQuestionTop(question)}<div class="quiz-question">Audio paused</div><div class="phone-muted">Replay the sample or continue to reveal.</div></div>`;
  } else if (stage === 'answer') {
    body = renderQuizAnswerDisplay(question);
  } else if (stage === 'reveal') {
    body = renderReveal(quiz);
  } else if (stage === 'consequence') {
    body = renderReveal(quiz);
  } else if (stage === 'between') {
    body = `<div class="quiz-panel"><div class="quiz-title">Round resolved</div><div class="quiz-question">Continue to the next quiz or power-ups.</div></div>`;
  }
  curtain.innerHTML = hud + controlBlock + body;
  syncQuizHudTimer(quiz);

  const continueButton = document.getElementById('quizContinue');
  if (continueButton) continueButton.onclick = () => triggerTvContinue();
  const skipButton = document.getElementById('quizSkip');
  if (skipButton) skipButton.onclick = () => socket.emit('quizDev:skip');
  const quitButton = document.getElementById('quizQuit');
  if (quitButton) quitButton.onclick = () => socket.emit('quizDev:quit');
  const replayButton = document.getElementById('quizReplay');
  if (replayButton) replayButton.onclick = () => socket.emit('quiz:replay');
  curtain.querySelectorAll('.reveal-strip').forEach((strip) => {
    strip.onclick = () => socket.emit('quiz:override', { playerId: strip.dataset.playerId });
  });
}

function renderQuizHud(quiz) {
  const index = Number(quiz.index || 0);
  const total = Number(quiz.total || 0);
  const progress = total ? `${index}/${total}` : '';
  const countdown = quiz.endsAt ? quizCountdownText(quiz.endsAt) : '';
  return `<div class="quiz-hud">
    <div class="quiz-progress">${escapeHtml(progress)}</div>
    <div id="quizCountdownNumber" class="quiz-countdown-number ${quiz.endsAt ? '' : 'hidden'}">${escapeHtml(countdown)}</div>
  </div>`;
}

function quizCountdownText(endsAt) {
  return String(Math.max(0, Math.ceil((Number(endsAt) - Date.now()) / 1000)));
}

function clearQuizHudTimer() {
  if (!quizHudTimer) return;
  clearInterval(quizHudTimer);
  quizHudTimer = null;
}

function syncQuizHudTimer(quiz) {
  clearQuizHudTimer();
  if (!quiz || !quiz.endsAt) return;
  quizHudTimer = setInterval(() => {
    const node = document.getElementById('quizCountdownNumber');
    if (!node) {
      clearQuizHudTimer();
      return;
    }
    node.textContent = quizCountdownText(quiz.endsAt);
    if (Date.now() >= Number(quiz.endsAt)) clearQuizHudTimer();
  }, 150);
}

function renderQuizHeader(question, timed) {
  return `<div class="quiz-panel">
    ${renderQuestionTop(question)}
    ${timed ? `<div class="timer-bar"><div class="timer-fill" style="animation: shrink 3s linear forwards"></div></div>` : ''}
  </div>`;
}

function renderQuestionTop(question) {
  return `<div class="quiz-category">${escapeHtml(question.category || 'Quiz')}</div><div class="quiz-question">${escapeHtml(question.question || '')}</div>`;
}

function renderTimerBar(seconds, endsAt = null) {
  const total = Math.max(0.2, Number(seconds) || 0);
  let delay = '';
  if (endsAt) {
    const remaining = Math.max(0, (Number(endsAt) - Date.now()) / 1000);
    const elapsed = Math.max(0, Math.min(total, total - remaining));
    delay = `animation-delay:-${elapsed.toFixed(3)}s;`;
  }
  return `<div class="timer-bar"><div class="timer-fill" style="animation: shrink ${total.toFixed(3)}s linear forwards;${delay}"></div></div>`;
}

function mediaSrc(path) {
  if (!path) return '';
  return path.startsWith('/') ? path : `/${path}`;
}

function imageTag(path, cls = 'quiz-image') {
  const src = mediaSrc(path);
  if (!src) return `<div class="${cls}">Media not found</div>`;
  return `<img class="${cls}" src="${escapeHtml(src)}" alt="" onerror="this.outerHTML='<div class=&quot;${cls}&quot;>Media not found</div>'">`;
}

function renderQuizAnswerDisplay(question) {
  let specific = '';
  if (question.category === 'Country') {
    specific = `<div class="quiz-media-grid">
      <div class="top">${imageTag(question.images && question.images.top)}</div>
      ${imageTag(question.images && question.images.bottom_left)}
      ${imageTag(question.images && question.images.bottom_right)}
    </div>`;
  } else if (question.category === 'Puzzle' || question.category === 'Movie-Image') {
    specific = imageTag(question.image);
  } else if (question.category === 'Movie-Info') {
    const fields = [
      ['Year', question.year],
      ['Actors', question.main_actors],
      ['Director', question.director],
      ['IMDb', question.imdb_score]
    ].filter(([, value]) => value);
    specific = `<div class="options-tv">${fields
      .map(([label, value]) => `<div class="option-tv">${escapeHtml(label)}: ${escapeHtml(value)}</div>`)
      .join('')}</div>`;
  } else if (question.category === '50/50' || question.category === 'Multiple Choice') {
    specific = `<div class="options-tv">${(question.options || [])
      .map((option) => `<div class="option-tv">${escapeHtml(option)}</div>`)
      .join('')}</div>`;
  } else if (question.category === 'Song' || question.category === 'Movie-Audio') {
    specific = `<div class="quiz-title">Audio quiz</div>`;
  }

  const timer = isAutoQuizMode() && appState.phase !== 'quizDev' && question.timer ? renderTimerBar(question.timer, appState.currentQuiz && appState.currentQuiz.endsAt) : '';
  const devPreview = appState.phase === 'quizDev' ? renderDevPhonePreview(question) : '';
  return `<div class="quiz-panel">${renderQuestionTop(question)}${specific}${timer}${devPreview}</div>`;
}

function renderAudioPlayingDisplay(question, quiz) {
  if (!['playing', 'error', 'ended'].includes(audioStatus)) {
    return `<div class="quiz-panel">${renderQuestionTop(question)}<div class="quiz-title audio-loading-title">Loading audio<span class="loading-dots" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span></div></div>`;
  }
  const status =
    audioStatus === 'playing'
      ? 'Listening...'
      : audioStatus === 'error'
        ? 'Audio unavailable'
        : 'Audio ended';
  const timer = audioStatus === 'playing' ? renderTimerBar(Math.max(1, Number(question.play_length_seconds || 15)), quiz && quiz.endsAt) : '';
  return `<div class="quiz-panel">${renderQuestionTop(question)}<div class="quiz-title">${escapeHtml(status)}</div>${timer}</div>`;
}

function renderDevPhonePreview(question) {
  let control = '';
  if (question.category === '50/50' || question.category === 'Multiple Choice') {
    control = `<div class="dev-choice-grid">${(question.options || [])
      .map((option) => `<div class="dev-choice">${escapeHtml(option)}</div>`)
      .join('')}</div>`;
  } else {
    control = `<div class="dev-input">Type answer</div>`;
  }
  return `<div class="dev-phone-preview">
    <div class="dev-phone-title">Phone preview</div>
    <div class="dev-phone-question">${escapeHtml(question.question || '')}</div>
    ${control}
    <div class="dev-phone-submit">I'm good</div>
  </div>`;
}

function renderReveal(quiz) {
  const players = quiz.devPreviewPlayers || appState.players;
  const answer = quiz.correctAnswer || revealAnswerText(quiz.question || {});
  const answerLabel = answer && /^answer:/i.test(answer) ? answer : `Answer: ${answer}`;
  const answerBlock = answer ? `<div class="reveal-correct-answer">${escapeHtml(answerLabel)}</div>` : '';
  const strips = players
    .map((player) => {
      const result = quiz.reveal && quiz.reveal[player.id] ? quiz.reveal[player.id] : { answerText: '', status: 'abstain' };
      return `<div class="reveal-strip" data-player-id="${player.id}">
        <div class="mini-avatar" style="${avatarStyle(player)};width:54px;height:54px;justify-self:center"></div>
        <strong>${escapeHtml(player.name)}</strong>
        <div class="reveal-answer">${escapeHtml(result.answerText || '(blank)')}</div>
        <div class="verdict-bar ${result.status}"></div>
      </div>`;
    })
    .join('');
  return `<div class="quiz-panel"><div class="quiz-category">Reveal</div>${answerBlock}<div class="reveal-grid">${strips}</div></div>`;
}

function revealAnswerText(question) {
  if (!question || !['Song', 'Movie-Audio'].includes(question.category)) return '';
  const title = question.name || '';
  if (question.artist && title) return `Answer: ${question.artist} - ${title}`;
  if (title) return `Answer: ${title}`;
  return '';
}

function renderPowerupOverlay() {
  const overlay = document.getElementById('powerupOverlay');
  if (!appState || appState.phase !== 'powerup' || (appState.powerup && appState.powerup.resolving)) {
    overlay.classList.add('hidden');
    overlay.innerHTML = '';
    return;
  }

  const locked = appState.powerup ? appState.powerup.locked : {};
  const rows = appState.players
    .map((player) => `${locked[player.id] ? '✓' : '⏳'} ${escapeHtml(player.name)}`)
    .join('<br>');
  overlay.classList.remove('hidden');
  overlay.innerHTML = `<div class="powerup-card"><h2>Power-up phase</h2><p>Use power-ups or press Done.</p><div class="phone-muted">${rows}</div></div>`;
}

function renderSummary() {
  const overlay = document.getElementById('summaryOverlay');
  if (!appState || !appState.summary) {
    overlay.className = 'summary-overlay hidden';
    overlay.innerHTML = '';
    return;
  }

  const summary = appState.summary;
  overlay.className = `summary-overlay ${summary.type === 'food' ? 'food-redemption-overlay' : ''}`;
  const items = (summary.items || []).map((item) => {
    if (summary.type === 'food') return renderFoodSummaryItem(item);
    if (summary.type === 'quiz') return renderQuizSummaryItem(item);
    return renderPowerupSummaryItem(item);
  }).join('');
  overlay.innerHTML = `<div class="summary-card ${summary.type === 'food' ? 'food-redemption-card' : ''}">
    <div class="summary-header">
      <h2>${escapeHtml(summary.title || 'Summary')}</h2>
      <button id="summaryContinue" class="secondary-button summary-continue">Continue</button>
    </div>
    <div class="summary-list">${items}</div>
  </div>`;
  document.getElementById('summaryContinue').onclick = () => triggerTvContinue();
}

function renderFoodSummaryItem(item) {
  return `<div class="food-redemption-line">${escapeHtml(item.text || '')}</div>`;
}

function renderQuizSummaryItem(item) {
  const moves = (item.moves || [])
    .map((move) => `${escapeHtml(move.action)} ${move.amount}: ${move.from} -> ${move.to}${move.transport ? ` (${escapeHtml(move.transport)})` : ''}`)
    .join('; ');
  return `<div class="summary-row">
    <div class="mini-avatar" style="${avatarStyle(item)}"></div>
    <div>
      <strong>${escapeHtml(item.name)}</strong>
      <div class="summary-counts">
        <span class="summary-good">${Number(item.correct || 0)}</span>
        <span class="summary-bad">${Number(item.wrong || 0)}</span>
        <span class="summary-neutral">${Number(item.abstain || 0)}</span>
      </div>
    </div>
    <div class="summary-detail">
      <div>Square ${Number(item.from)} -> ${Number(item.to)}</div>
      <div>${moves || 'No movement'} · +${Number(item.badges || 0)} badges</div>
    </div>
  </div>`;
}

function renderPowerupSummaryItem(item) {
  let text = '';
  if (item.kind === 'blocked') {
    const canceled = [];
    if (item.moves && item.moves.length) canceled.push(`movement ${item.moves.join(', ')}`);
    if (item.slots) canceled.push(`${item.slots} Slot badge${item.slots === 1 ? '' : 's'}`);
    const would = item.wouldTo !== item.from ? `; would have moved ${item.from} -> ${item.wouldTo}` : '';
    text = `${(item.blockUsers || ['Block']).join(', ')} blocked ${item.targetName}. ${canceled.length ? `Canceled ${canceled.join(' and ')}${would}.` : 'No movement happened.'}`;
  } else {
    const moves = item.moves && item.moves.length ? ` via ${item.moves.join(', ')}` : '';
    const transport = item.transport ? ` (${item.transport})` : '';
    const slots = item.slots ? ` · +${item.slots} Slot${item.slots === 1 ? '' : 's'}` : '';
    text = `${item.targetName} moved ${item.from} -> ${item.to}${moves}${transport}${slots}.`;
  }
  return `<div class="summary-row summary-row-wide">
    <div class="summary-detail">${escapeHtml(text)}</div>
  </div>`;
}

function renderWin() {
  const screen = document.getElementById('winScreen');
  if (appState.phase !== 'win' || !appState.winnerId) {
    screen.classList.add('hidden');
    screen.innerHTML = '';
    return;
  }
  const winner = appState.players.find((player) => player.id === appState.winnerId);
  const others = [...appState.players].filter((player) => player.id !== appState.winnerId).sort((a, b) => b.position - a.position);
  screen.classList.remove('hidden');
  if (winDetailsView === 'overview') screen.innerHTML = renderWinOverview();
  else if (winDetailsView.startsWith('player:')) screen.innerHTML = renderPlayerWinDetail(winDetailsView.slice(7));
  else if (winDetailsView === 'quiz') screen.innerHTML = renderQuizStatsDetail();
  else if (winDetailsView === 'powerups') screen.innerHTML = renderPowerupStatsDetail();
  else if (winDetailsView === 'displacement') screen.innerHTML = renderDisplacementStatsDetail();
  else {
    screen.innerHTML = `<div class="win-content">
      <div class="winner-avatar" style="${avatarStyle(winner || {})}"></div>
      <div class="winner-label">WINNER</div>
      <h1 class="winner-name">${escapeHtml(winner ? winner.name : 'Winner')}</h1>
      <div class="win-actions"><button class="secondary-button" data-win-view="overview">View Details</button></div>
      <div class="leaderboard">
        ${others
          .map(
            (player) => `<div class="player-row"><div class="mini-avatar" style="${avatarStyle(player)}"></div><div>${escapeHtml(player.name)}</div><div>Square ${player.position}</div></div>`
          )
          .join('')}
      </div>
    </div>`;
  }
  screen.querySelectorAll('[data-win-view]').forEach((button) => {
    button.onclick = () => {
      winDetailsView = button.dataset.winView || 'main';
      renderWin();
    };
  });
}

function winStats() {
  return appState.stats || [];
}

function aggregateGameStats() {
  return winStats().reduce(
    (totals, player) => {
      totals.truth += Number(player.turnsTruth || 0);
      totals.lie += Number(player.turnsLie || 0);
      totals.correct += Number(player.quiz && player.quiz.correct || 0);
      totals.wrong += Number(player.quiz && player.quiz.wrong || 0);
      totals.abstain += Number(player.quiz && player.quiz.abstain || 0);
      totals.challengeCorrect += Number(player.challengesMade && player.challengesMade.correct || 0);
      totals.challengeTotal += Number(player.challengesMade && player.challengesMade.total || 0);
      totals.badges += Number(player.badgesEarned || 0);
      totals.powerups += Number(player.powerupsUsed || 0);
      totals.displacement += Number(player.displacement && player.displacement.totalAbs || 0);
      return totals;
    },
    { truth: 0, lie: 0, correct: 0, wrong: 0, abstain: 0, challengeCorrect: 0, challengeTotal: 0, badges: 0, powerups: 0, displacement: 0 }
  );
}

function percentText(part, total) {
  return total ? `${Math.round((part / total) * 100)}%` : 'N/A';
}

function renderWinOverview() {
  const totals = aggregateGameStats();
  const turnTotal = totals.truth + totals.lie;
  const rows = winStats()
    .map((player) => {
      const playerTurns = Number(player.turnsTruth || 0) + Number(player.turnsLie || 0);
      const challenge = player.challengesMade || { correct: 0, total: 0 };
      const quiz = player.quiz || { correct: 0, wrong: 0, abstain: 0 };
      return `<tr>
        <td>${escapeHtml(player.name)}</td>
        <td>${percentText(Number(player.turnsTruth || 0), playerTurns)}</td>
        <td>${Number(quiz.correct || 0)}/${Number(quiz.wrong || 0)}/${Number(quiz.abstain || 0)}</td>
        <td>${Number(challenge.correct || 0)}/${Number(challenge.total || 0)}</td>
        <td>${Number(player.badgesEarned || 0)}</td>
        <td>${Number(player.powerupsUsed || 0)}</td>
        <td>${Number(player.displacement && player.displacement.totalAbs || 0)}</td>
      </tr>`;
    })
    .join('');

  return renderWinDetailShell(
    'Game Details',
    'main',
    `<div class="stats-grid">
      <div class="stat-card">
        <span>Truthful Rate</span>
        <strong>${percentText(totals.truth, turnTotal)}</strong>
        <small>${totals.truth} truth / ${totals.lie} lie</small>
      </div>
      <button class="stat-card clickable" data-win-view="quiz">
        <span>Overall Quiz</span>
        <strong>${totals.correct}/${totals.wrong}/${totals.abstain}</strong>
        <small>Correct / wrong / abstain</small>
      </button>
      <div class="stat-card">
        <span>Challenges</span>
        <strong>${totals.challengeCorrect}/${totals.challengeTotal}</strong>
        <small>Correct challenges</small>
      </div>
      <button class="stat-card clickable" data-win-view="powerups">
        <span>Badges / Power-ups</span>
        <strong>${totals.badges}/${totals.powerups}</strong>
        <small>Earned / used</small>
      </button>
      <button class="stat-card clickable" data-win-view="displacement">
        <span>Total Displaced</span>
        <strong>${totals.displacement}</strong>
        <small>Absolute movement by badges</small>
      </button>
    </div>
    <div class="stats-table-wrap">
      <table class="stats-table">
        <thead><tr><th>Player</th><th>Truth</th><th>Quiz C/W/A</th><th>Challenge</th><th>Badges</th><th>Used</th><th>Displaced</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="7">No stats recorded.</td></tr>'}</tbody>
      </table>
    </div>`
  );
}

function renderWinDetailShell(title, backView, body, activeView = winDetailsView) {
  return `<div class="win-content win-detail-content">
    <div class="detail-topbar">
      <button class="secondary-button" data-win-view="${escapeHtml(backView)}">Back</button>
      <h1>${escapeHtml(title)}</h1>
    </div>
    ${renderWinDetailTabs(activeView)}
    ${body}
  </div>`;
}

function renderWinDetailTabs(activeView) {
  const tabs = [
    `<button class="stats-tab ${activeView === 'overview' ? 'active' : ''}" data-win-view="overview">Overall</button>`,
    ...winStats().map((player) => {
      const view = `player:${player.playerId}`;
      return `<button class="stats-tab ${activeView === view ? 'active' : ''}" data-win-view="${escapeHtml(view)}">${escapeHtml(player.name)}</button>`;
    })
  ];
  return `<div class="stats-tabs">${tabs.join('')}</div>`;
}

function renderPlayerWinDetail(playerId) {
  const player = winStats().find((item) => item.playerId === playerId) || winStats()[0];
  if (!player) return renderWinDetailShell('Player Details', 'main', '<div class="phone-muted">No player stats recorded.</div>', 'overview');

  const quiz = player.quiz || { correct: 0, wrong: 0, abstain: 0, byCategory: {} };
  const challenge = player.challengesMade || { correct: 0, total: 0 };
  const turns = Number(player.turnsTruth || 0) + Number(player.turnsLie || 0);
  const displacement = player.displacement || { totalAbs: 0, byTarget: {} };
  const powerupRows = (player.powerupUses || [])
    .map(
      (use) => `<tr>
        <td>${Number(use.index || 0)}</td>
        <td>${escapeHtml(use.badge)}</td>
        <td>${escapeHtml(use.targetName)}</td>
        <td>${Number(use.targetSquare || 1)}</td>
      </tr>`
    )
    .join('');
  const categoryRows = Object.entries(quiz.byCategory || {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([category, counts]) => `<tr>
        <td>${escapeHtml(category)}</td>
        <td class="summary-good-text">${Number(counts.correct || 0)}</td>
        <td class="summary-bad-text">${Number(counts.wrong || 0)}</td>
        <td class="summary-neutral-text">${Number(counts.abstain || 0)}</td>
      </tr>`
    )
    .join('');
  const displacementRows = Object.values(displacement.byTarget || {})
    .sort((a, b) => (Number(b.positive || 0) + Number(b.negative || 0)) - (Number(a.positive || 0) + Number(a.negative || 0)))
    .map(
      (item) => `<tr>
        <td>${escapeHtml(item.targetName)}</td>
        <td class="summary-good-text">+${Number(item.positive || 0)}</td>
        <td class="summary-bad-text">-${Number(item.negative || 0)}</td>
        <td>${Number(item.positive || 0) + Number(item.negative || 0)}</td>
      </tr>`
    )
    .join('');

  return renderWinDetailShell(
    `${player.name} Details`,
    'main',
    `<div class="stats-grid">
      <div class="stat-card">
        <span>Truthful Rate</span>
        <strong>${percentText(Number(player.turnsTruth || 0), turns)}</strong>
        <small>${Number(player.turnsTruth || 0)} truth / ${Number(player.turnsLie || 0)} lie</small>
      </div>
      <div class="stat-card">
        <span>Quiz</span>
        <strong>${Number(quiz.correct || 0)}/${Number(quiz.wrong || 0)}/${Number(quiz.abstain || 0)}</strong>
        <small>Correct / wrong / abstain</small>
      </div>
      <div class="stat-card">
        <span>Challenges</span>
        <strong>${Number(challenge.correct || 0)}/${Number(challenge.total || 0)}</strong>
        <small>Correct challenges made</small>
      </div>
      <div class="stat-card">
        <span>Badges / Used</span>
        <strong>${Number(player.badgesEarned || 0)}/${Number(player.powerupsUsed || 0)}</strong>
        <small>Earned / power-ups used</small>
      </div>
      <div class="stat-card">
        <span>Displaced</span>
        <strong>${Number(displacement.totalAbs || 0)}</strong>
        <small>Total absolute movement</small>
      </div>
    </div>
    <div class="player-detail-grid">
      <div class="stats-table-wrap detail-scroll">
        <table class="stats-table">
          <thead><tr><th>Category</th><th>Correct</th><th>Wrong</th><th>Abstain</th></tr></thead>
          <tbody>${categoryRows || '<tr><td colspan="4">No quiz stats.</td></tr>'}</tbody>
        </table>
      </div>
      <div class="stats-table-wrap detail-scroll">
        <table class="stats-table">
          <thead><tr><th>Use #</th><th>Badge</th><th>Target</th><th>Target Square</th></tr></thead>
          <tbody>${powerupRows || '<tr><td colspan="4">No power-ups used.</td></tr>'}</tbody>
        </table>
      </div>
      <div class="stats-table-wrap detail-scroll player-detail-wide">
        <table class="stats-table">
          <thead><tr><th>Target</th><th>Positive</th><th>Negative</th><th>Total Abs</th></tr></thead>
          <tbody>${displacementRows || '<tr><td colspan="4">No displacement applied to others.</td></tr>'}</tbody>
        </table>
      </div>
    </div>`,
    `player:${player.playerId}`
  );
}

function renderQuizStatsDetail() {
  const rows = [];
  for (const player of winStats()) {
    const byCategory = player.quiz && player.quiz.byCategory ? player.quiz.byCategory : {};
    for (const [category, counts] of Object.entries(byCategory)) {
      rows.push({ player: player.name, category, counts });
    }
  }
  rows.sort((a, b) => a.category.localeCompare(b.category) || a.player.localeCompare(b.player));
  return renderWinDetailShell(
    'Quiz Breakdown',
    'overview',
    `<div class="stats-table-wrap detail-scroll">
      <table class="stats-table">
        <thead><tr><th>Category</th><th>Player</th><th>Correct</th><th>Wrong</th><th>Abstain</th></tr></thead>
        <tbody>${rows
          .map(
            (row) => `<tr>
              <td>${escapeHtml(row.category)}</td>
              <td>${escapeHtml(row.player)}</td>
              <td class="summary-good-text">${Number(row.counts.correct || 0)}</td>
              <td class="summary-bad-text">${Number(row.counts.wrong || 0)}</td>
              <td class="summary-neutral-text">${Number(row.counts.abstain || 0)}</td>
            </tr>`
          )
          .join('') || '<tr><td colspan="5">No quiz stats recorded.</td></tr>'}</tbody>
      </table>
    </div>`
  );
}

function renderPowerupStatsDetail() {
  const rows = [];
  for (const player of winStats()) {
    for (const use of player.powerupUses || []) {
      rows.push({
        player: player.name,
        index: use.index,
        badge: use.badge,
        targetName: use.targetName,
        targetSquare: use.targetSquare
      });
    }
  }
  rows.sort((a, b) => a.player.localeCompare(b.player) || a.index - b.index);
  return renderWinDetailShell(
    'Badge And Power-up Use',
    'overview',
    `<div class="stats-table-wrap detail-scroll">
      <table class="stats-table">
        <thead><tr><th>Player</th><th>Use #</th><th>Badge</th><th>Target</th><th>Target Square</th></tr></thead>
        <tbody>${rows
          .map(
            (row) => `<tr>
              <td>${escapeHtml(row.player)}</td>
              <td>${Number(row.index || 0)}</td>
              <td>${escapeHtml(row.badge)}</td>
              <td>${escapeHtml(row.targetName)}</td>
              <td>${Number(row.targetSquare || 1)}</td>
            </tr>`
          )
          .join('') || '<tr><td colspan="5">No power-ups were used.</td></tr>'}</tbody>
      </table>
    </div>`
  );
}

function renderDisplacementStatsDetail() {
  const rows = [];
  for (const player of winStats()) {
    const byTarget = player.displacement && player.displacement.byTarget ? player.displacement.byTarget : {};
    for (const item of Object.values(byTarget)) {
      rows.push({
        user: player.name,
        target: item.targetName,
        positive: Number(item.positive || 0),
        negative: Number(item.negative || 0),
        total: Number(item.positive || 0) + Number(item.negative || 0)
      });
    }
  }
  rows.sort((a, b) => b.total - a.total || a.user.localeCompare(b.user) || a.target.localeCompare(b.target));
  return renderWinDetailShell(
    'Displacement Details',
    'overview',
    `<div class="stats-table-wrap detail-scroll">
      <table class="stats-table">
        <thead><tr><th>Player</th><th>Target</th><th>Positive</th><th>Negative</th><th>Total Abs</th></tr></thead>
        <tbody>${rows
          .map(
            (row) => `<tr>
              <td>${escapeHtml(row.user)}</td>
              <td>${escapeHtml(row.target)}</td>
              <td class="summary-good-text">+${row.positive}</td>
              <td class="summary-bad-text">-${row.negative}</td>
              <td>${row.total}</td>
            </tr>`
          )
          .join('') || '<tr><td colspan="5">No displacement power-ups were applied to other players.</td></tr>'}</tbody>
      </table>
    </div>`
  );
}

function animatePath(move) {
  if (!move || !move.path || !move.path.length) return;
  animatingPlayers.add(move.playerId);
  let index = 0;
  const tick = () => {
    displayPositions[move.playerId] = move.path[index];
    renderBoard();
    index += 1;
    if (index < move.path.length) {
      setTimeout(tick, move.msPerStep || 200);
    } else {
      animatingPlayers.delete(move.playerId);
    }
  };
  tick();
}

function getAudioContext() {
  if (!audioContext) audioContext = new (window.AudioContext || window.webkitAudioContext)();
  return audioContext;
}

async function ensureAudioContext() {
  const audioContext = getAudioContext();
  if (audioContext.state === 'suspended') await audioContext.resume();
  return audioContext;
}

function isAudioQuestionForTv(question) {
  return question && (question.category === 'Song' || question.category === 'Movie-Audio');
}

function audioQuestionKey(quiz) {
  if (!quiz || !quiz.question) return '';
  return `${quiz.id || quiz.queueId || 'quiz'}:${Number(quiz.replayCount || 0)}`;
}

function syncAudioPreparation() {
  const quiz = appState && appState.currentQuiz;
  if (!quiz || !isAudioQuestionForTv(quiz.question)) return;
  if (quiz.stage === 'countdown') prepareAudio(quiz);
  if (quiz.stage === 'audioPlaying') startPreparedAudio(quiz);
}

function stopAudio(nextStatus = 'idle') {
  audioToken += 1;
  activeAudioKey = '';
  if (currentStopTimer) {
    clearTimeout(currentStopTimer);
    currentStopTimer = null;
  }
  if (currentSource) {
    try {
      currentSource.stop();
    } catch {}
    currentSource = null;
  }
  if (audioStatus !== nextStatus) {
    audioStatus = nextStatus;
    renderQuiz();
  }
}

function prepareAudio(quiz) {
  if (!quiz || !isAudioQuestionForTv(quiz.question)) return null;
  const key = audioQuestionKey(quiz);
  if (audioPrep && audioPrep.key === key) return audioPrep;

  const prep = {
    key,
    started: false,
    status: 'loading',
    data: null,
    error: null,
    promise: null
  };
  prep.promise = prepareAudioData(quiz.question)
    .then((data) => {
      if (audioPrep === prep) {
        prep.status = 'ready';
        prep.data = data;
      }
      return data;
    })
    .catch((error) => {
      if (audioPrep === prep) {
        prep.status = 'error';
        prep.error = error;
      }
      return null;
    });
  audioPrep = prep;
  return prep;
}

async function startPreparedAudio(quiz) {
  if (!quiz || !isAudioQuestionForTv(quiz.question)) return;
  const key = audioQuestionKey(quiz);
  if (activeAudioKey === key && (audioStatus === 'playing' || audioStatus === 'loading')) return;
  const prep = prepareAudio(quiz);
  if (!prep || prep.started) return;

  const token = audioToken + 1;
  audioToken = token;
  activeAudioKey = key;
  clearAudioHandles();

  if (!prep.data) {
    audioStatus = 'loading';
    renderQuiz();
  }

  try {
    const data = prep.data || (await prep.promise);
    if (!data) throw prep.error || new Error('audio preparation failed');
    if (token !== audioToken || activeAudioKey !== key) return;
    prep.started = true;
    await startAudioData(data, token, key);
  } catch (error) {
    if (token === audioToken && activeAudioKey === key) {
      audioStatus = 'error';
      renderQuiz();
    }
    console.warn('Audio playback failed:', error.message);
  }
}

async function startAudioData(data, token, key) {
  const { ctx, buffer, playbackRate, offset, duration } = data;
  if (ctx.state === 'suspended') await ctx.resume();
  if (token !== audioToken || activeAudioKey !== key) return;

  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = playbackRate;
  source.connect(ctx.destination);
  currentSource = source;
  const sourceDuration = Math.min(duration * playbackRate, Math.max(0.2, buffer.duration - offset));
  source.onended = () => {
    if (currentSource === source) currentSource = null;
    if (currentStopTimer) {
      clearTimeout(currentStopTimer);
      currentStopTimer = null;
    }
    if (token === audioToken && activeAudioKey === key && audioStatus === 'playing') {
      audioStatus = 'ended';
      renderQuiz();
    }
  };
  source.start(0, offset, sourceDuration);
  audioStatus = 'playing';
  renderQuiz();
  currentStopTimer = setTimeout(() => {
    if (token === audioToken && activeAudioKey === key) stopAudio('ended');
  }, Math.max(1, duration) * 1000);
}

async function prepareAudioData(question) {
  const ctx = getAudioContext();
  const response = await fetch(mediaSrc(question.path));
  if (!response.ok) throw new Error('missing media');
  const array = await response.arrayBuffer();
  let buffer = await ctx.decodeAudioData(array);
  let playbackRate = 1;
  let offset = 0;
  let duration = positiveNumber(question.play_length_seconds, 15);

  if (question.category === 'Song') {
    if (question.subtype === 'slowed') playbackRate = 0.7;
    if (question.subtype === 'extra_slow') playbackRate = 0.5;
    if (question.subtype === 'sped_up') playbackRate = 1.5;
    if (question.subtype === 'extra_fast') playbackRate = 2;
    if (question.subtype === 'reversed') buffer = reverseBuffer(ctx, buffer);
    if (question.subtype === 'sample') buffer = sampleBuffer(ctx, buffer, duration);
    offset = randomPercentOffset(buffer, question, duration, playbackRate, 75);
  } else if (question.category === 'Movie-Audio') {
    offset = randomPercentOffset(buffer, question, duration, playbackRate, 100);
  } else {
    offset = Number(question.start_seconds || 0);
  }

  return { ctx, buffer, playbackRate, offset, duration };
}

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function clampNumber(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function randomPercentOffset(buffer, question, duration, playbackRate, defaultMaxPercent) {
  const minPct = clampNumber(question.start_percent_min, 0, 0, 100);
  const maxPct = clampNumber(question.start_percent_max, defaultMaxPercent, 0, 100);
  const lowPct = Math.min(minPct, maxPct);
  const highPct = Math.max(minPct, maxPct);
  const desiredBufferSeconds = Math.max(0.2, duration * playbackRate);
  const latestOffset = Math.max(0, buffer.duration - desiredBufferSeconds);
  const lowOffset = Math.min(buffer.duration * (lowPct / 100), latestOffset);
  const highOffset = Math.min(buffer.duration * (highPct / 100), latestOffset);
  if (highOffset <= lowOffset) return lowOffset;
  return lowOffset + Math.random() * (highOffset - lowOffset);
}

function clearAudioHandles() {
  if (currentStopTimer) {
    clearTimeout(currentStopTimer);
    currentStopTimer = null;
  }
  if (currentSource) {
    try {
      currentSource.stop();
    } catch {}
    currentSource = null;
  }
}

function reverseBuffer(ctx, buffer) {
  const out = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  for (let c = 0; c < buffer.numberOfChannels; c += 1) {
    const input = buffer.getChannelData(c);
    const output = out.getChannelData(c);
    for (let i = 0; i < input.length; i += 1) output[i] = input[input.length - 1 - i];
  }
  return out;
}

function sampleBuffer(ctx, buffer, seconds) {
  const length = Math.min(seconds * buffer.sampleRate, buffer.length);
  const out = ctx.createBuffer(buffer.numberOfChannels, length, buffer.sampleRate);
  const chunk = buffer.sampleRate;
  for (let c = 0; c < buffer.numberOfChannels; c += 1) {
    const input = buffer.getChannelData(c);
    const output = out.getChannelData(c);
    for (let outPos = 0; outPos < length; outPos += chunk) {
      const sourceStart = Math.floor(Math.random() * Math.max(1, input.length - chunk));
      for (let i = 0; i < chunk && outPos + i < length; i += 1) {
        output[outPos + i] = input[sourceStart + i] || 0;
      }
    }
  }
  return out;
}

const style = document.createElement('style');
style.textContent = '@keyframes shrink { from { transform: scaleX(1); } to { transform: scaleX(0); } }';
document.head.appendChild(style);
