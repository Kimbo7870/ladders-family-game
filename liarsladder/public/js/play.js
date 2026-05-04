const socket = io();

const PLAYER_KEY = 'ladderGamePlayerId';

let appState = null;
let privateState = null;
let joined = false;
let joinColor = randomColor();
let joinAvatarData = '';
let joinNameDraft = '';
let selectedBadgeId = null;
let stagedPlays = [];
let answerDraft = '';
let choiceDraft = '';
let lastQuizKey = '';
let lastChallengeDeadline = 0;
let countdownTimer = null;
let heicLoader = null;
let powerInfoOpen = false;
let spinReveal = null;
let spinRevealTimer = null;
let spinRevealLabelTimer = null;
let spinPendingTurnKey = '';
let spinRevealDoneTurnKey = '';
let tradeMode = null;
let tradeSelectedIds = new Set();

const SPIN_REVEAL_MS = 2600;

const app = document.getElementById('phoneApp');
const storedPlayerId = localStorage.getItem(PLAYER_KEY);
if (storedPlayerId) socket.emit('player:reconnect', { playerId: storedPlayerId });
render();

socket.on('join:accepted', ({ playerId }) => {
  localStorage.setItem(PLAYER_KEY, playerId);
  joined = true;
});

socket.on('join:rejected', ({ reason }) => {
  alert(reason || 'Could not join.');
});

socket.on('reconnect:accepted', () => {
  joined = true;
});

socket.on('reconnect:rejected', () => {
  localStorage.removeItem(PLAYER_KEY);
  joined = false;
  render();
});

socket.on('game:reset', () => {
  localStorage.removeItem(PLAYER_KEY);
  joined = false;
  privateState = null;
  selectedBadgeId = null;
  stagedPlays = [];
  tradeMode = null;
  tradeSelectedIds = new Set();
  answerDraft = '';
  choiceDraft = '';
  lastQuizKey = '';
  clearSpinReveal();
  render();
});

socket.on('state', (payload) => {
  appState = payload.public;
  privateState = payload.private;
  if (privateState) joined = true;
  if (!appState || appState.phase !== 'powerup') {
    tradeMode = null;
    tradeSelectedIds = new Set();
  }
  syncQuizDraftKey();
  syncSpinReveal();
  render();
});

socket.on('spin:result', (spin) => {
  beginSpinReveal(spin && spin.realSpin);
});

function randomColor() {
  const colors = ['#ef476f', '#ffd166', '#06d6a0', '#118ab2', '#8338ec', '#f77f00', '#4cc9f0', '#f72585'];
  return colors[Math.floor(Math.random() * colors.length)];
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function avatarStyle(color, avatarData) {
  if (avatarData) return `background-image:url('${avatarData}')`;
  return `background-color:${color || '#ffd166'}`;
}

function ownPlayer() {
  if (!appState || !privateState) return null;
  return appState.players.find((player) => player.id === privateState.playerId);
}

function currentPlayer() {
  if (!appState || !appState.currentTurn) return null;
  return appState.players.find((player) => player.id === appState.currentTurn.playerId);
}

function currentTurnKey() {
  return appState && appState.currentTurn ? appState.currentTurn.id || appState.currentTurn.playerId : '';
}

function clearSpinReveal() {
  if (spinRevealTimer) clearTimeout(spinRevealTimer);
  if (spinRevealLabelTimer) clearTimeout(spinRevealLabelTimer);
  spinRevealTimer = null;
  spinRevealLabelTimer = null;
  spinReveal = null;
  spinPendingTurnKey = '';
  spinRevealDoneTurnKey = '';
}

function beginSpinReveal(finalNumber = null) {
  const turnKey = currentTurnKey();
  if (!turnKey) return;
  const final = Number(finalNumber) || null;
  if (spinReveal && spinReveal.turnKey === turnKey) {
    if (final && !spinReveal.final) spinReveal.final = final;
    return;
  }
  if (spinRevealDoneTurnKey === turnKey) return;
  clearSpinReveal();
  const now = Date.now();
  spinReveal = {
    turnKey,
    final,
    showResultAt: now + SPIN_REVEAL_MS - 300,
    endsAt: now + SPIN_REVEAL_MS,
    resultVisible: false
  };
  spinRevealLabelTimer = setTimeout(() => {
    spinRevealLabelTimer = null;
    if (spinReveal && spinReveal.turnKey === turnKey) {
      spinReveal.resultVisible = true;
      updateSpinRevealResult();
    }
  }, SPIN_REVEAL_MS - 300);
  spinRevealTimer = setTimeout(() => {
    spinRevealTimer = null;
    spinRevealDoneTurnKey = turnKey;
    spinReveal = null;
    render();
  }, SPIN_REVEAL_MS + 40);
  render();
}

function syncSpinReveal() {
  if (!privateState || !appState || appState.phase !== 'spin') {
    clearSpinReveal();
    return;
  }
  const turnKey = currentTurnKey();
  if (privateState.canSpin && (!spinReveal || spinReveal.turnKey !== turnKey)) {
    clearSpinReveal();
    return;
  }
  if (privateState.canClaim && privateState.realSpin && spinRevealDoneTurnKey !== turnKey && (!spinReveal || spinReveal.turnKey !== turnKey)) {
    beginSpinReveal(privateState.realSpin);
  }
}

function spinRevealActive() {
  return Boolean(spinReveal && spinReveal.turnKey === currentTurnKey() && Date.now() < spinReveal.endsAt);
}

function spinRevealResultVisible() {
  return Boolean(spinReveal && (spinReveal.resultVisible || Date.now() >= spinReveal.showResultAt));
}

function updateSpinRevealResult() {
  if (!spinReveal || !spinReveal.final) return;
  const status = document.getElementById('spinRevealStatus');
  const center = document.getElementById('spinRevealCenter');
  if (status) status.textContent = `Landed on ${spinReveal.final}`;
  if (center) center.textContent = String(spinReveal.final);
}

function captureFocus() {
  const active = document.activeElement;
  if (!active || active.id !== 'answerInput') return null;
  return {
    id: active.id,
    start: active.selectionStart,
    end: active.selectionEnd
  };
}

function restoreFocus(focus) {
  if (!focus) return;
  const input = document.getElementById(focus.id);
  if (!input) return;
  input.focus();
  const end = Math.min(input.value.length, focus.end == null ? input.value.length : focus.end);
  input.setSelectionRange(Math.min(input.value.length, focus.start == null ? end : focus.start), end);
}

function render() {
  const focus = captureFocus();
  if (!appState || !joined || !privateState) {
    renderJoin();
    restoreFocus(focus);
    return;
  }

  if (appState.phase === 'lobby') renderLobbyJoined();
  else if (appState.phase === 'win') renderWin();
  else renderGame();
  restoreFocus(focus);
}

function renderJoin() {
  app.innerHTML = `<section class="phone-card stack">
    <div class="phone-header">
      <div id="avatarPreview" class="phone-avatar" style="${avatarStyle(joinColor, joinAvatarData)}"></div>
      <div>
        <h1 class="phone-title">Join Ladder Game</h1>
        <div class="phone-muted">Enter a name and choose an avatar.</div>
      </div>
    </div>
    <div class="field">
      <label>Name</label>
      <input id="joinName" maxlength="16" autocomplete="name" placeholder="Name" value="${escapeHtml(joinNameDraft)}">
    </div>
    <div class="row">
      <input id="colorPicker" type="color" value="${joinColor}" title="Change color">
      <button id="photoButton" class="secondary-button" type="button">Upload photo</button>
      <input id="photoInput" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" class="hidden">
    </div>
    <button id="joinButton" class="primary-button">Join Game</button>
  </section>`;

  document.getElementById('colorPicker').oninput = (event) => {
    joinColor = event.target.value;
    joinAvatarData = '';
    document.getElementById('avatarPreview').setAttribute('style', avatarStyle(joinColor, joinAvatarData));
  };
  document.getElementById('joinName').oninput = (event) => {
    joinNameDraft = event.target.value;
  };
  document.getElementById('photoButton').onclick = () => document.getElementById('photoInput').click();
  document.getElementById('photoInput').onchange = handlePhoto;
  document.getElementById('joinButton').onclick = () => {
    const name = document.getElementById('joinName').value.trim();
    socket.emit('player:join', { name, color: joinColor, avatarData: joinAvatarData });
  };
}

async function handlePhoto(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) {
    showBriefError('Image too large.');
    joinAvatarData = '';
    renderJoin();
    return;
  }

  try {
    joinAvatarData = await avatarDataUrlFromFile(file);
    document.getElementById('avatarPreview').setAttribute('style', avatarStyle(joinColor, joinAvatarData));
  } catch {
    joinAvatarData = '';
    showBriefError('Could not use that photo.');
    renderJoin();
  }
}

async function avatarDataUrlFromFile(file) {
  const isHeic = /hei(c|f)$/i.test(file.name) || /heic|heif/i.test(file.type);

  try {
    return await cropBlobToJpegDataUrl(file);
  } catch (nativeError) {
    if (!isHeic) throw nativeError;
  }

  await ensureHeic2Any();
  const converted = await withTimeout(
    window.heic2any({ blob: file, toType: 'image/jpeg', quality: 0.88 }),
    15000
  );
  const blob = Array.isArray(converted) ? converted[0] : converted;
  return cropBlobToJpegDataUrl(blob);
}

function cropBlobToJpegDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      fn(value);
    };
    const timer = setTimeout(() => done(reject, new Error('Image decode timed out')), 7000);
    image.onload = () => {
      clearTimeout(timer);
      try {
        const size = Math.min(image.naturalWidth || image.width, image.naturalHeight || image.height);
        if (!size) throw new Error('Image had no dimensions');
        const sourceX = ((image.naturalWidth || image.width) - size) / 2;
        const sourceY = ((image.naturalHeight || image.height) - size) / 2;
        const canvas = document.createElement('canvas');
        canvas.width = 384;
        canvas.height = 384;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, sourceX, sourceY, size, size, 0, 0, 384, 384);
        done(resolve, canvas.toDataURL('image/jpeg', 0.86));
      } catch (error) {
        done(reject, error);
      }
    };
    image.onerror = () => {
      clearTimeout(timer);
      done(reject, new Error('Image decode failed'));
    };
    image.src = url;
  });
}

function ensureHeic2Any() {
  if (typeof window.heic2any === 'function') return Promise.resolve();
  if (heicLoader) return heicLoader;
  heicLoader = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/vendor/heic2any.min.js';
    script.onload = () => {
      if (typeof window.heic2any === 'function') resolve();
      else reject(new Error('HEIC converter did not initialize'));
    };
    script.onerror = () => reject(new Error('HEIC converter failed to load'));
    document.head.appendChild(script);
  });
  return heicLoader;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Conversion timed out')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function showBriefError(message) {
  const old = document.querySelector('.brief-error');
  if (old) old.remove();
  const node = document.createElement('div');
  node.className = 'brief-error phone-muted';
  node.textContent = message;
  app.prepend(node);
  setTimeout(() => node.remove(), 1600);
}

function renderLobbyJoined() {
  const me = ownPlayer() || privateState;
  const names = appState.players.map((player) => player.name).join(', ');
  app.innerHTML = `<section class="phone-card stack">
    ${renderHeader(me)}
    <div>${appState.players.length} player(s) in lobby: ${escapeHtml(names)}</div>
    <button id="startGame" class="primary-button" ${appState.players.length < 2 ? 'disabled' : ''}>Start Game</button>
    <button id="leaveGame" class="secondary-button">Leave Game</button>
  </section>`;
  document.getElementById('startGame').onclick = () => socket.emit('game:start');
  document.getElementById('leaveGame').onclick = () => {
    socket.emit('player:leave');
    localStorage.removeItem(PLAYER_KEY);
    joined = false;
    privateState = null;
    render();
  };
}

function renderHeader(player) {
  const current = currentPlayer();
  const phase =
    appState.phase === 'spin'
      ? current
        ? `${current.name}'s turn`
        : 'Spin phase'
      : appState.phase === 'quiz'
        ? 'Quiz phase'
        : appState.phase === 'powerup'
          ? 'Power-up phase'
          : appState.phase;
  return `<div class="phone-header">
    <div class="phone-avatar" style="${avatarStyle(player.color, player.avatarData)}"></div>
    <div>
      <h1 class="phone-title">${escapeHtml(player.name)}</h1>
      <div class="phone-muted">Square ${privateState.position} · ${escapeHtml(phase)}</div>
    </div>
  </div>`;
}

function renderGame() {
  const me = ownPlayer() || privateState;
  let body = '';
  if (privateState.infoReveals && privateState.infoReveals.length) {
    body += renderInfoReveals();
  }
  body += renderNotice();

  if (appState.phase === 'spin') body += renderSpin();
  if (appState.phase === 'quiz') body += renderQuiz();
  if (appState.phase === 'powerup') body += renderPowerup();

  app.innerHTML = `<section class="phone-card stack">
    ${renderHeader(me)}
    ${renderInventorySummary()}
    ${body}
  </section>`;
  bindGameControls();
}

function renderInventorySummary() {
  const badges = privateState.badges || [];
  if (!badges.length) return `<div class="phone-muted">Inventory empty</div>`;
  const labels = badges.map((badge) => badge.label);
  return `<div class="phone-muted">Inventory: ${escapeHtml(labels.join(', '))}</div>`;
}

function renderNotice() {
  return privateState.notice ? `<div class="info-reveal phone-notice">${escapeHtml(privateState.notice)}</div>` : '';
}

function dismissPhoneNotice() {
  if (!privateState || !privateState.notice) return;
  privateState.notice = '';
  document.querySelectorAll('.phone-notice').forEach((node) => node.remove());
  socket.emit('notice:clear');
}

function renderInfoReveals() {
  return privateState.infoReveals
    .map(
      (info) => `<div class="info-reveal"><strong>${escapeHtml(info.type)} on ${escapeHtml(info.targetName)}</strong><br>${escapeHtml(info.result)}</div>`
    )
    .join('');
}

function renderSpin() {
  if (privateState.canSpin && spinPendingTurnKey === currentTurnKey()) {
    return renderSpinWheel(null, true);
  }

  if (privateState.canSpin) {
    return `<div class="stack"><div class="phone-muted">Your turn.</div><button id="spinButton" class="primary-button">SPIN</button></div>`;
  }

  if (privateState.canClaim) {
    const revealing = spinRevealActive();
    if (revealing) return renderSpinWheel(spinReveal.final, false, spinRevealResultVisible());
    const buttons = [1, 2, 3, 4, 5, 6]
      .map((n) => `<button class="claim-button ${privateState.truthSet.includes(n) ? 'truth' : 'lie'}" data-claim="${n}">${n}</button>`)
      .join('');
    return `<div class="stack">
      <div class="phone-muted">Real spin: ${privateState.realSpin}</div>
      <div class="claim-grid">${buttons}</div>
      ${renderCategorySelection()}
    </div>`;
  }

  if (privateState.pendingQuizSelection) {
    return renderCategorySelection();
  }

  if (privateState.canChallenge) {
    const remaining = challengeRemaining();
    return `<div class="stack">
      <div>${escapeHtml(currentPlayer() ? currentPlayer().name : 'Player')} claimed ${appState.currentTurn.claim}.</div>
      <button id="challengeButton" class="danger-button challenge-button">CHALLENGE</button>
      <button id="skipButton" class="secondary-button">Skip</button>
      <div id="challengeCountdown" class="phone-muted">${remaining}s left</div>
    </div>`;
  }

  if (privateState.votedSkip) {
    return `<div class="phone-muted">Skip locked. Waiting for challenge window.</div>`;
  }

  const current = currentPlayer();
  return `<div class="phone-muted">${current ? escapeHtml(current.name) : 'Another player'} is playing.</div>`;
}

function renderSpinWheel(finalNumber, rolling = false, showResult = false) {
  const final = Number(finalNumber || privateState.realSpin || 1);
  const landing = 360 * 6 - (final - 1) * 60;
  const start = landing - 2160;
  const labels = [1, 2, 3, 4, 5, 6]
    .map((n) => `<span style="--i:${n - 1}">${n}</span>`)
    .join('');
  return `<div class="spin-reveal">
    <div id="spinRevealStatus" class="spin-status">${showResult ? `Landed on ${final}` : 'Spinning...'}</div>
    <div class="spin-wheel-shell">
      <div class="spin-pointer"></div>
      <div class="spin-wheel ${rolling ? 'rolling' : 'landed'}" style="--start:${start}deg;--landing:${landing}deg">${labels}</div>
      <div id="spinRevealCenter" class="spin-wheel-center">${showResult ? final : ''}</div>
    </div>
  </div>`;
}

function renderCategorySelection() {
  const selection = privateState.pendingQuizSelection;
  if (!selection) return '';
  const buttons = selection.options
    .map((category) => `<button class="category-button" data-category="${escapeHtml(category)}">${escapeHtml(category)}</button>`)
    .join('');
  return `<div class="stack">
    <div class="phone-muted">Choose quiz category for square ${selection.square}</div>
    <div class="category-grid">${buttons}</div>
  </div>`;
}

function challengeRemaining() {
  if (!appState.currentTurn || !appState.currentTurn.deadline) return '0.0';
  const remaining = Math.max(0, appState.currentTurn.deadline - Date.now()) / 1000;
  return remaining.toFixed(1);
}

function startChallengeTicker() {
  if (!privateState || !privateState.canChallenge || !appState.currentTurn) {
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = null;
    return;
  }
  if (lastChallengeDeadline === appState.currentTurn.deadline && countdownTimer) return;
  lastChallengeDeadline = appState.currentTurn.deadline;
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    const node = document.getElementById('challengeCountdown');
    if (node) node.textContent = `${challengeRemaining()}s left`;
  }, 100);
}

function syncQuizDraftKey() {
  const quiz = appState && appState.currentQuiz;
  const key = quiz ? `${quiz.id}:${quiz.stage}` : '';
  if (!quiz || (quiz.id && lastQuizKey && !lastQuizKey.startsWith(quiz.id))) {
    answerDraft = '';
    choiceDraft = '';
  }
  if (quiz && quiz.id && !lastQuizKey.startsWith(quiz.id)) {
    answerDraft = '';
    choiceDraft = '';
  }
  lastQuizKey = key;
}

function renderQuiz() {
  const quiz = appState.currentQuiz;
  if (!quiz) return `<div class="phone-muted">Waiting for quiz.</div>`;
  const stage = quiz.stage;
  const question = quiz.question || {};

  if (['curtain', 'header', 'instruction', 'countdown'].includes(stage)) {
    return `<div class="phone-muted">Quiz starting...</div>`;
  }
  if (stage === 'reveal' || stage === 'consequence' || stage === 'between') {
    return `<div class="phone-muted">Results are on the TV.</div>`;
  }
  if (!['answer', 'audioPlaying', 'audioPaused'].includes(stage)) {
    return `<div class="phone-muted">Waiting...</div>`;
  }

  if (privateState.quizAnswer && privateState.quizAnswer.locked) {
    return `<div class="phone-muted">Answer locked. Waiting for others.</div>`;
  }

  const top = `<div><strong>${escapeHtml(question.category)}</strong><br><span class="phone-muted">${escapeHtml(question.question)}</span></div>`;
  if (question.category === '50/50' || question.category === 'Multiple Choice') {
    const buttons = (question.options || [])
      .map((option) => `<button class="choice-button ${choiceDraft === option ? 'selected' : ''}" data-choice="${escapeHtml(option)}">${escapeHtml(option)}</button>`)
      .join('');
    return `<div class="stack">${top}<div class="choice-grid">${buttons}</div><button id="goodButton" class="commit-button">I'm good</button></div>`;
  }

  return `<div class="stack">
    ${top}
    <input id="answerInput" class="answer-input" autocomplete="off" autocapitalize="off" spellcheck="false" value="${escapeHtml(answerDraft)}" placeholder="Type answer">
    <button id="goodButton" class="commit-button">I'm good</button>
  </div>`;
}

function renderPowerup() {
  if (appState.powerup && appState.powerup.locked && appState.powerup.locked[privateState.playerId]) {
    const waiting = appState.players
      .filter((player) => !(appState.powerup.locked || {})[player.id])
      .map((player) => player.name)
      .join(', ');
    return `<div class="phone-muted">Waiting for: ${escapeHtml(waiting || 'TV')}</div>${renderPowerupInfo()}`;
  }

  if (tradeMode === 'toFood') return renderFoodTradeIn();

  const stagedIds = new Set(stagedPlays.map((play) => play.badgeId));
  const powerButtons = (privateState.badges || [])
    .filter((badge) => !stagedIds.has(badge.id))
    .map((badge) => `<button class="power-button ${selectedBadgeId === badge.id ? 'selected' : ''}" data-badge-id="${badge.id}">${escapeHtml(badge.label)}</button>`)
    .join('');
  const targetButtons = appState.players
    .map((player) => `<button class="target-button" data-target-id="${player.id}">${escapeHtml(player.name)}</button>`)
    .join('');
  const staged = stagedPlays
    .map(
      (play, index) => `<div class="staged-item"><span>${escapeHtml(play.label)} on ${escapeHtml(play.targetName)}</span><button class="x-button" data-remove-index="${index}">×</button></div>`
    )
    .join('');
  const nonFoodCount = (privateState.badges || []).filter((badge) => badge.type !== 'food' && !stagedIds.has(badge.id)).length;
  const foodCount = (privateState.badges || []).filter((badge) => badge.type === 'food' && !stagedIds.has(badge.id)).length;

  return `<div class="stack">
    <div class="phone-muted">Tap a power-up, tap a target, then Done.</div>
    <div class="trade-grid">
      <button id="tradeToFood" class="secondary-button" ${nonFoodCount < 7 ? 'disabled' : ''}>Trade 7 badges → Food</button>
      <button id="tradeFromFood" class="secondary-button" ${foodCount < 1 ? 'disabled' : ''}>Trade Food → 3 badges</button>
    </div>
    <div class="power-grid">${powerButtons || '<div class="phone-muted">No power-ups available</div>'}</div>
    <div class="target-grid">${targetButtons}</div>
    <div class="stack">${staged}</div>
    <button id="donePowerups" class="commit-button">Done</button>
    ${renderPowerupInfo()}
  </div>`;
}

function renderPowerupInfo() {
  return `<button id="powerInfoToggle" class="power-info-toggle" title="Power-up info">?</button>
    <div class="power-info-panel ${powerInfoOpen ? '' : 'hidden'}">
      <strong>Power-ups</strong>
      <p><b>+ / - Movement:</b> move a target forward or back. Snakes/ladders trigger after the chain.</p>
      <p><b>Block:</b> cancels movement and Slot badges aimed at that target this phase.</p>
      <p><b>Slot:</b> self-only. Adds extra truthful numbers on your next spin, max 5 used.</p>
      <p><b>Info:</b> privately reveals Truth Rate, Recent History, or Inspect details.</p>
      <p><b>Food:</b> redeem for the target player during power-up resolution. The TV pauses so food can be handed out.</p>
      <p><b>Trades:</b> select 7 non-food badges for 1 Food badge, or trade 1 Food badge for 3 random non-food badges.</p>
    </div>`;
}

function renderFoodTradeIn() {
  const selected = tradeSelectedIds;
  const badges = (privateState.badges || []).filter((badge) => badge.type !== 'food');
  const buttons = badges
    .map((badge) => `<button class="power-button ${selected.has(badge.id) ? 'selected' : ''}" data-trade-badge-id="${badge.id}">${escapeHtml(badge.label)}</button>`)
    .join('');
  return `<div class="stack">
    <div class="phone-muted">Select exactly 7 non-food badges to trade for 1 Food badge.</div>
    <div class="phone-muted">${selected.size}/7 selected</div>
    <div class="power-grid">${buttons || '<div class="phone-muted">No non-food badges available</div>'}</div>
    <div class="trade-grid">
      <button id="confirmTradeToFood" class="commit-button" ${selected.size !== 7 ? 'disabled' : ''}>Trade for Food</button>
      <button id="cancelTrade" class="secondary-button">Cancel</button>
    </div>
    ${renderPowerupInfo()}
  </div>`;
}

function renderWin() {
  const me = ownPlayer() || privateState;
  const winner = appState.players.find((player) => player.id === appState.winnerId);
  const ranked = [...appState.players].sort((a, b) => b.position - a.position);
  app.innerHTML = `<section class="phone-card stack">
    ${renderHeader(me)}
    <h1 class="phone-title">${escapeHtml(winner ? winner.name : 'Player')} WINS!</h1>
    <div class="phone-muted">Your final square: ${privateState.position}</div>
    ${ranked.map((player) => `<div class="staged-item"><span>${escapeHtml(player.name)}</span><span>Square ${player.position}</span></div>`).join('')}
  </section>`;
}

function bindGameControls() {
  startChallengeTicker();

  const spin = document.getElementById('spinButton');
  if (spin) spin.onclick = () => {
    dismissPhoneNotice();
    spinPendingTurnKey = currentTurnKey();
    render();
    socket.emit('turn:spin');
  };

  document.querySelectorAll('[data-claim]').forEach((button) => {
    button.onclick = () => {
      dismissPhoneNotice();
      socket.emit('turn:claim', { claim: Number(button.dataset.claim) });
    };
  });

  const challenge = document.getElementById('challengeButton');
  if (challenge) challenge.onclick = () => {
    dismissPhoneNotice();
    socket.emit('challenge:challenge');
  };

  const skip = document.getElementById('skipButton');
  if (skip) skip.onclick = () => {
    dismissPhoneNotice();
    socket.emit('challenge:skip');
  };

  document.querySelectorAll('[data-category]').forEach((button) => {
    button.onclick = () => {
      dismissPhoneNotice();
      const selection = privateState.pendingQuizSelection;
      if (!selection) return;
      socket.emit('quiz:chooseCategory', { queueId: selection.queueId, category: button.dataset.category });
    };
  });

  const input = document.getElementById('answerInput');
  if (input) {
    input.oninput = (event) => {
      answerDraft = event.target.value;
    };
  }

  document.querySelectorAll('[data-choice]').forEach((button) => {
    button.onclick = () => {
      dismissPhoneNotice();
      const value = button.dataset.choice;
      choiceDraft = choiceDraft === value ? '' : value;
      render();
    };
  });

  const good = document.getElementById('goodButton');
  if (good) {
    good.onclick = () => {
      dismissPhoneNotice();
      const quiz = appState.currentQuiz;
      if (!quiz) return;
      const question = quiz.question || {};
      const value = question.category === '50/50' || question.category === 'Multiple Choice' ? choiceDraft : answerDraft;
      socket.emit('quiz:answer', { value });
    };
  }

  document.querySelectorAll('[data-badge-id]').forEach((button) => {
    button.onclick = () => {
      dismissPhoneNotice();
      const id = button.dataset.badgeId;
      selectedBadgeId = selectedBadgeId === id ? null : id;
      render();
    };
  });

  document.querySelectorAll('[data-target-id]').forEach((button) => {
    button.onclick = () => stageSelectedPower(button.dataset.targetId);
  });

  document.querySelectorAll('[data-remove-index]').forEach((button) => {
    button.onclick = () => {
      dismissPhoneNotice();
      stagedPlays.splice(Number(button.dataset.removeIndex), 1);
      render();
    };
  });

  const done = document.getElementById('donePowerups');
  if (done) {
    done.onclick = () => {
      dismissPhoneNotice();
      socket.emit('powerup:done', {
        staged: stagedPlays.map((play) => ({ badgeId: play.badgeId, targetId: play.targetId }))
      });
      stagedPlays = [];
      selectedBadgeId = null;
      tradeMode = null;
      tradeSelectedIds = new Set();
      render();
    };
  }

  const tradeToFood = document.getElementById('tradeToFood');
  if (tradeToFood) {
    tradeToFood.onclick = () => {
      dismissPhoneNotice();
      stagedPlays = [];
      selectedBadgeId = null;
      tradeSelectedIds = new Set();
      tradeMode = 'toFood';
      render();
    };
  }

  document.querySelectorAll('[data-trade-badge-id]').forEach((button) => {
    button.onclick = () => {
      dismissPhoneNotice();
      const id = button.dataset.tradeBadgeId;
      if (tradeSelectedIds.has(id)) tradeSelectedIds.delete(id);
      else if (tradeSelectedIds.size < 7) tradeSelectedIds.add(id);
      render();
    };
  });

  const confirmTradeToFood = document.getElementById('confirmTradeToFood');
  if (confirmTradeToFood) {
    confirmTradeToFood.onclick = () => {
      dismissPhoneNotice();
      socket.emit('powerup:trade', { direction: 'toFood', badgeIds: [...tradeSelectedIds] });
      tradeMode = null;
      tradeSelectedIds = new Set();
      render();
    };
  }

  const cancelTrade = document.getElementById('cancelTrade');
  if (cancelTrade) {
    cancelTrade.onclick = () => {
      dismissPhoneNotice();
      tradeMode = null;
      tradeSelectedIds = new Set();
      render();
    };
  }

  const tradeFromFood = document.getElementById('tradeFromFood');
  if (tradeFromFood) {
    tradeFromFood.onclick = () => {
      dismissPhoneNotice();
      stagedPlays = [];
      selectedBadgeId = null;
      tradeMode = null;
      tradeSelectedIds = new Set();
      socket.emit('powerup:trade', { direction: 'fromFood' });
      render();
    };
  }

  const powerInfo = document.getElementById('powerInfoToggle');
  if (powerInfo) {
    powerInfo.onclick = () => {
      powerInfoOpen = !powerInfoOpen;
      render();
    };
  }
}

function stageSelectedPower(targetId) {
  dismissPhoneNotice();
  if (!selectedBadgeId) return;
  const badge = (privateState.badges || []).find((item) => item.id === selectedBadgeId);
  const target = appState.players.find((player) => player.id === targetId);
  if (!badge || !target) return;
  if (badge.type === 'slot' && target.id !== privateState.playerId) return;
  const slotAlready = stagedPlays.filter((play) => {
    const stagedBadge = (privateState.badges || []).find((item) => item.id === play.badgeId);
    return stagedBadge && stagedBadge.type === 'slot';
  }).length;
  if (badge.type === 'slot' && slotAlready >= 5) return;

  stagedPlays.push({
    badgeId: badge.id,
    targetId: target.id,
    label: badge.label,
    targetName: target.name
  });
  selectedBadgeId = null;
  render();
}
