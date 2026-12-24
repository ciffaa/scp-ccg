// app.js — интерфейс, визуал карточек-досье, SVG-стрелки, пауза/скорость ИИ и цикл партии.

import {
  createGameState,
  applyMulligan,
  endTurn,
  playCard,
  useGenerator,
  getAvailableEnergy,
  logEvent,
  cleanupDeadUnits,
  LANE_LIMIT,
  RUNE_THRESHOLDS
} from './engine/core/state.js';
import { canAttackTarget, resolveAttack, getEffectiveAttack } from './engine/core/combat.js';
import { activateSupport, getSupportTargetMode } from './engine/core/effects.js';
import { createBotTurnContext, getNextBotAction, executeBotAction } from './engine/core/ai.js';
import { loadCustomDecks, deleteCustomDeck, createDeckBuilder } from './deckbuilder.js';

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

const SPEED_KEY = 'scp_ccg_ai_speed_v1';
const SPEED_ORDER = ['normal', 'fast', 'slow'];
const SPEED_META = {
  slow: { label: '0.5×', factor: 1.65 },
  normal: { label: '1×', factor: 1.0 },
  fast: { label: '2×', factor: 0.52 }
};

const ARROW_COLORS = {
  atk: { stroke: '#ff5c5c', glow: '#ff4242' },
  card: { stroke: '#f0b83a', glow: '#e0a82e' },
  sup: { stroke: '#58a6ff', glow: '#4b8fe2' },
  player: { stroke: '#58d68d', glow: '#38a169' }
};

const ATTRIBUTE_META = {
  keter: { label: 'Кетер', color: '#e05252' },
  science: { label: 'Наука', color: '#4b8fe2' },
  foundation: { label: 'Фонд и МОГ', color: '#e0a82e' },
  euclid: { label: 'Евклид', color: '#38a169' },
  safe: { label: 'Сдерживание', color: '#9b6be8' }
};

const KEYWORD_LABELS = {
  guard: 'Охрана',
  lethal: 'Мем-угроза',
  ward: 'Якорь реальности',
  silence: 'Амнезиак',
  breakthrough: 'Прорыв',
  drain: 'Поглощение',
  protocol: 'Протокол',
  charge: 'Рывок',
  last_gasp: 'Нарушение',
  cover: 'Укрытие',
  shroud: 'Скрыт от действий'
};

const KEYWORD_BADGES = {
  guard: '🛡 Охрана',
  lethal: '☠ Мем-угроза',
  ward: '◈ Якорь',
  silence: '✕ Амнезиак',
  breakthrough: '» Прорыв',
  drain: '✚ Поглощ.',
  protocol: '⚑ Протокол',
  charge: '⚡ Рывок',
  last_gasp: '✦ Наруш.',
  cover: '◒ Укрытие',
  shroud: '⊘ Скрыт'
};

const KEYWORD_DESCRIPTIONS = {
  guard: 'Противник обязан сначала уничтожить это существо на данной линии.',
  lethal: 'Уничтожает любое существо, которому нанесло хотя бы 1 урона.',
  ward: 'Полностью блокирует первое получение любого урона.',
  silence: 'Снимает с существа все тексты, теги и эффекты.',
  breakthrough: 'Избыточный урон при уничтожении защитника переносится на Зону врага.',
  drain: 'Восстанавливает вашу Зону на величину нанесённого урона.',
  protocol: 'При срыве Уровня тревоги можно разыграть немедленно за 0 Энергии.',
  charge: 'Может атаковать в тот же ход, когда было призвано.',
  last_gasp: 'Эффект срабатывает при уничтожении существа.',
  cover: 'Нельзя атаковать вражескими существами до начала вашего следующего хода.',
  shroud: 'Нельзя выбрать целью вражеских действий.'
};

const TYPE_LABELS = {
  creature: 'Существо',
  action: 'Действие',
  item: 'Снаряжение',
  support: 'Поддержка'
};

const missingArtUrls = new Set();

function loadAiSpeed() {
  try {
    const saved = localStorage.getItem(SPEED_KEY);
    if (saved && SPEED_META[saved]) return saved;
  } catch {
    // ignore storage errors
  }
  return 'normal';
}

function saveAiSpeed(speed) {
  try {
    localStorage.setItem(SPEED_KEY, speed);
  } catch {
    // ignore storage errors
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getAttrMeta(card) {
  const code = Array.isArray(card?.attributes) ? card.attributes[0] : null;
  return ATTRIBUTE_META[code] || { label: 'Нейтральный', color: '#7f8c9a' };
}

function getCardStamp(item) {
  const base = catalog.find((c) => c.id === item.id) || item;
  const num = String(item?.attribution?.scpNumber || base?.attribution?.scpNumber || '').trim();
  if (/^SCP-\d+/i.test(num)) return num.toUpperCase();
  if (num) return num.toUpperCase().slice(0, 14);
  if (String(item.id || '').startsWith('token_')) return 'ОБЪЕКТ';
  return 'ФОНД SCP';
}

function getArtUrl(item) {
  const base = catalog.find((c) => c.id === item.id) || item;
  const file = item?.art?.file || base?.art?.file || '';
  if (!file) return '';
  return file.startsWith('./') || file.startsWith('http') ? file : `./${file}`;
}

function createArtFrame(item, { inspector = false } = {}) {
  const attr = getAttrMeta(item);
  const frame = document.createElement('div');
  frame.className = `card-art ${inspector ? 'inspector-frame' : ''}`;
  frame.style.setProperty('--attr', attr.color);

  frame.innerHTML = `
    <span class="art-code">${esc(getCardStamp(item))}</span>
  `;

  const artUrl = getArtUrl(item);
  if (artUrl && !missingArtUrls.has(artUrl)) {
    const img = document.createElement('img');
    img.src = artUrl;
    img.alt = item.name || '';
    img.loading = 'lazy';
    frame.appendChild(img);
  }

  return frame;
}

function getRuWikiUrl(attribution) {
  if (!attribution) return null;
  if (attribution.translationUrl) return attribution.translationUrl;
  const num = String(attribution.scpNumber || '').trim();
  if (/^SCP-\d+(?:-[A-Z0-9]+)*$/i.test(num)) {
    return `https://scpfoundation.net/${num.toLowerCase()}`;
  }
  if (attribution.sourceUrl) return 'https://scpfoundation.net/';
  return null;
}

function collectKeywordCodes(unit, includeState = false) {
  const codes = [];
  if (includeState && unit.ward) codes.push('ward');
  if (includeState && unit.cover) codes.push('cover');
  if (includeState && unit.shroud) codes.push('shroud');
  if (includeState && unit.silenced) codes.push('silence');
  for (const kw of unit.keywords || []) {
    if (!codes.includes(kw)) codes.push(kw);
  }
  return codes;
}

function renderKeywordTagsHtml(unit) {
  const codes = collectKeywordCodes(unit, true);
  if (!codes.length) return '';
  return `<div class="kw-tags">${codes
    .map((k) => `<span class="kw-tag kw-${esc(k)}">${esc(KEYWORD_BADGES[k] || KEYWORD_LABELS[k] || k)}</span>`)
    .join('')}</div>`;
}

function formatCardStatLine(card) {
  const attr = getAttrMeta(card);
  if (card.type === 'creature') return `${card.attack}/${card.health} · ${attr.label}`;
  if (card.type === 'item') return `+${card.attack}/+${card.health} · Снаряжение`;
  return `${TYPE_LABELS[card.type] || card.type}${card.type === 'support' ? ` · ${card.charges || 3} зар.` : ''}`;
}

function formatShortDesc(card) {
  return String(card.text || '')
    .replace(/^Поддержка\s*\([^)]+\)\.\s*/i, '')
    .replace(/^Снаряжение\.\s*/i, '');
}

function spawnFloatFx(parent, text, type = 'dmg') {
  if (!parent || !text) return;
  const tag = document.createElement('span');
  tag.className = `float-fx ${type}`;
  tag.textContent = text;
  parent.appendChild(tag);
  setTimeout(() => tag.remove(), 980);
}

function pulseClass(el, className, duration = 480) {
  if (!el || !className) return;
  el.classList.remove(className);
  void el.offsetWidth;
  el.classList.add(className);
  setTimeout(() => el.classList.remove(className), duration);
}

/* =========================================
   Анимированные SVG-стрелки боя
   ========================================= */
function initFxLayer() {
  const svg = document.getElementById('fxLayer');
  if (!svg) return;
  const markers = Object.entries(ARROW_COLORS)
    .map(([key, c]) => `
      <marker id="fxHead-${key}" markerWidth="10" markerHeight="10" refX="7" refY="5" orient="auto">
        <path d="M0,1 L8,5 L0,9 L2,5 Z" fill="${c.stroke}"></path>
      </marker>
    `).join('');
  svg.innerHTML = `<defs>${markers}</defs><g id="fxAiGroup"></g><g id="fxPlayerGroup"></g>`;
}

function getElCenter(el) {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return null;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function buildArrowMarkup(fromPt, toPt, variant = 'atk') {
  if (!fromPt || !toPt) return '';
  const dx = toPt.x - fromPt.x;
  const dy = toPt.y - fromPt.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 10) return '';

  const c = ARROW_COLORS[variant] || ARROW_COLORS.atk;
  const ux = dx / dist;
  const uy = dy / dist;
  const nx = -uy;
  const ny = ux;
  const arc = Math.min(68, Math.max(18, dist * 0.2));

  let cx = (fromPt.x + toPt.x) / 2 + nx * arc;
  let cy = (fromPt.y + toPt.y) / 2 + ny * arc;
  if (cy < 12) {
    cx = (fromPt.x + toPt.x) / 2 - nx * arc;
    cy = (fromPt.y + toPt.y) / 2 - ny * arc;
  }
  cx = Math.max(12, Math.min(window.innerWidth - 12, cx));
  cy = Math.max(12, Math.min(window.innerHeight - 12, cy));

  const d = `M ${fromPt.x.toFixed(1)} ${fromPt.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${toPt.x.toFixed(1)} ${toPt.y.toFixed(1)}`;
  return `
    <path d="${d}" class="fx-arrow-glow" stroke="${c.glow}"></path>
    <path d="${d}" class="fx-arrow-line ${variant === 'player' ? 'player' : ''}" stroke="${c.stroke}" marker-end="url(#fxHead-${variant})"></path>
    <circle cx="${fromPt.x.toFixed(1)}" cy="${fromPt.y.toFixed(1)}" r="4.5" fill="${c.stroke}"></circle>
    <circle cx="${toPt.x.toFixed(1)}" cy="${toPt.y.toFixed(1)}" r="11" class="fx-reticle" stroke="${c.stroke}"></circle>
  `;
}

let playerArrowTimer = null;

function setAiArrowMarkup(markup) {
  const g = document.getElementById('fxAiGroup');
  if (g) g.innerHTML = markup || '';
}

function flashPlayerArrow(fromEl, toEl, variant = 'player', duration = 520) {
  const fromPt = getElCenter(fromEl);
  const toPt = getElCenter(toEl);
  const g = document.getElementById('fxPlayerGroup');
  if (!g || !fromPt || !toPt) return;

  if (playerArrowTimer) clearTimeout(playerArrowTimer);
  g.innerHTML = buildArrowMarkup(fromPt, toPt, variant);
  playerArrowTimer = setTimeout(() => {
    const group = document.getElementById('fxPlayerGroup');
    if (group) group.innerHTML = '';
    playerArrowTimer = null;
  }, duration);
}

function findUnitEl(uid) {
  if (!uid) return null;
  return document.querySelector(`[data-uid="${CSS.escape(uid)}"]`);
}

function findSupportEl(uid) {
  if (!uid) return null;
  return document.querySelector(`[data-sup-uid="${CSS.escape(uid)}"]`);
}

function updateAiArrow() {
  if (!aiTelegraph) {
    setAiArrowMarkup('');
    return;
  }

  let fromEl = null;
  let toEl = null;
  let variant = 'atk';

  if (aiTelegraph.type === 'attack') {
    fromEl = findUnitEl(aiTelegraph.attackerUid);
    toEl = aiTelegraph.targetType === 'site'
      ? document.getElementById('playerBar')
      : findUnitEl(aiTelegraph.targetUid);
    variant = 'atk';
  } else if (aiTelegraph.type === 'play_card') {
    fromEl = document.querySelector('.card-back.ai-playing') || document.getElementById('botHand');
    if (aiTelegraph.target?.targetUid) {
      toEl = findUnitEl(aiTelegraph.target.targetUid);
    } else if (aiTelegraph.card?.type === 'support') {
      toEl = document.getElementById('botSupports');
    } else if (aiTelegraph.target?.laneName) {
      toEl = document.getElementById(`lane-bot-${aiTelegraph.target.laneName}`);
    }
    variant = 'card';
  } else if (aiTelegraph.type === 'activate_support') {
    fromEl = findSupportEl(aiTelegraph.supportUid) || document.getElementById('botSupports');
    if (aiTelegraph.targetCtx?.targetUid) {
      toEl = findUnitEl(aiTelegraph.targetCtx.targetUid);
    } else if (aiTelegraph.targetCtx?.laneName) {
      toEl = document.getElementById(`lane-bot-${aiTelegraph.targetCtx.laneName}`);
    }
    variant = 'sup';
  }

  setAiArrowMarkup(buildArrowMarkup(getElCenter(fromEl), getElCenter(toEl), variant));
}

/* =========================================
   Состояние UI и цикл партии
   ========================================= */
let catalog = [];
let builtInDecks = [];
let customDecks = [];
let selectedDeckId = null;
let state = null;
let selectedHandUid = null;
let selectedAttacker = null;
let selectedSupportUid = null;
let mulliganReplaceUids = new Set();
let deckBuilder = null;
let prevSnapshot = null;
let lastAttackerUid = null;
let botBusy = false;
let botTurnToken = 0;
let aiTelegraph = null;
let aiPaused = false;
let aiSpeed = loadAiSpeed();

function getAllDecks() {
  return [...builtInDecks, ...customDecks];
}

function clearSelection() {
  selectedHandUid = null;
  selectedAttacker = null;
  selectedSupportUid = null;
}

function getSelectedHandCard() {
  return state.players.player.hand.find((c) => c.uid === selectedHandUid) || null;
}

function getSelectedSupport() {
  return state.players.player.supports.find((s) => s.uid === selectedSupportUid) || null;
}

function syncPauseAndSpeedUI() {
  const pauseBtn = document.getElementById('pauseBtn');
  const speedBtn = document.getElementById('speedBtn');
  if (pauseBtn) {
    pauseBtn.textContent = aiPaused ? '▶ Далее' : '⏸ Пауза';
    pauseBtn.classList.toggle('pause-active', aiPaused);
  }
  if (speedBtn) {
    speedBtn.textContent = SPEED_META[aiSpeed]?.label || '1×';
    speedBtn.title = `Скорость ИИ: ${SPEED_META[aiSpeed]?.label || '1×'}`;
  }
}

async function waitPausable(baseMs, token) {
  const factor = SPEED_META[aiSpeed]?.factor ?? 1.0;
  let remaining = Math.max(80, Math.round(baseMs * factor));
  const step = 60;

  while (remaining > 0) {
    if (token !== botTurnToken || !state || state.winner) return false;
    if (aiPaused) {
      await delay(step);
      continue;
    }
    const chunk = Math.min(step, remaining);
    await delay(chunk);
    remaining -= chunk;
  }
  return token === botTurnToken && Boolean(state) && !state.winner;
}

function showAiToast(label, cardOrSup, subtitle = '') {
  const el = document.getElementById('aiToast');
  if (!el || !cardOrSup) return;
  const attr = getAttrMeta(cardOrSup);
  el.style.setProperty('--attr', attr.color);
  el.innerHTML = `
    <div class="row" style="margin-bottom:2px;">
      <span class="pill" style="color:var(--accent);font-weight:700;">${esc(label)}</span>
      <span class="nowrap" style="font-size:11px;color:#ffe08a;">⚡ ${cardOrSup.cost ?? 0}</span>
    </div>
    <strong style="font-size:12px;">${esc(cardOrSup.name)}</strong>
    <div class="pill" style="margin-top:2px;color:#c8d2de;">${esc(subtitle || formatShortDesc(cardOrSup))}</div>
  `;
  el.classList.add('visible');
}

function hideAiToast() {
  const el = document.getElementById('aiToast');
  if (el) el.classList.remove('visible');
}

function captureSnapshot(st) {
  const units = new Map();
  for (const owner of ['player', 'bot']) {
    for (const lane of ['containment', 'breach']) {
      for (const u of st.players[owner].lanes[lane]) {
        units.set(u.uid, {
          health: u.health,
          attack: getEffectiveAttack(u),
          ward: Boolean(u.ward),
          silenced: Boolean(u.silenced)
        });
      }
    }
  }
  return {
    playerHp: st.players.player.hp,
    botHp: st.players.bot.hp,
    playerRunes: st.players.player.runesRemaining.length,
    botRunes: st.players.bot.runesRemaining.length,
    units
  };
}

function computeVisualDiff(st, prev) {
  const diff = {
    unitFx: new Map(),
    playerHpDelta: 0,
    botHpDelta: 0,
    playerRuneBroken: false,
    botRuneBroken: false
  };
  if (!prev || st.phase !== 'playing') return diff;

  diff.playerHpDelta = st.players.player.hp - prev.playerHp;
  diff.botHpDelta = st.players.bot.hp - prev.botHp;
  diff.playerRuneBroken = st.players.player.runesRemaining.length < prev.playerRunes;
  diff.botRuneBroken = st.players.bot.runesRemaining.length < prev.botRunes;

  for (const owner of ['player', 'bot']) {
    for (const lane of ['containment', 'breach']) {
      for (const u of st.players[owner].lanes[lane]) {
        const old = prev.units.get(u.uid);
        if (!old) {
          diff.unitFx.set(u.uid, { anim: 'anim-summon' });
        } else if (u.health < old.health) {
          diff.unitFx.set(u.uid, {
            anim: 'anim-hit',
            floatText: `-${old.health - u.health}`,
            floatType: 'dmg'
          });
        } else if (old.ward && !u.ward) {
          diff.unitFx.set(u.uid, {
            anim: 'anim-ward',
            floatText: 'ЯКОРЬ!',
            floatType: 'info'
          });
        } else if (u.health > old.health) {
          diff.unitFx.set(u.uid, {
            anim: 'anim-heal',
            floatText: `+${u.health - old.health}`,
            floatType: 'heal'
          });
        } else if (!old.silenced && u.silenced) {
          diff.unitFx.set(u.uid, {
            anim: 'anim-hit',
            floatText: 'АМНЕЗИАК',
            floatType: 'info'
          });
        } else if (u.uid === lastAttackerUid) {
          diff.unitFx.set(u.uid, { anim: 'anim-attack' });
        }
      }
    }
  }

  return diff;
}

async function runBotTurnAnimated() {
  if (botBusy || !state || state.winner || state.activePlayer !== 'bot') return;
  const token = ++botTurnToken;
  botBusy = true;
  const ctx = createBotTurnContext();

  try {
    if (!(await waitPausable(420, token))) return;

    while (!state.winner && state.phase === 'playing' && state.activePlayer === 'bot') {
      const action = getNextBotAction(state, ctx);
      if (!action) break;

      if (action.type === 'end_turn') {
        hideAiToast();
        aiTelegraph = null;
        render();
        if (!(await waitPausable(260, token))) return;
        executeBotAction(state, action, ctx);
        render();
        break;
      }

      if (action.type === 'play_card') {
        aiTelegraph = action;
        const laneLabel = action.target?.laneName === 'breach'
          ? 'Зона прорыва'
          : action.target?.laneName === 'containment'
            ? 'Сектор сдерживания'
            : '';
        const targetSub = action.targetUnit
          ? `Цель: ${action.targetUnit.name}`
          : laneLabel
            ? `Линия: ${laneLabel}`
            : formatShortDesc(action.card);

        showAiToast('ИИ разыгрывает карту', action.card, targetSub);
        render();

        if (!(await waitPausable(760, token))) return;

        const ok = executeBotAction(state, action, ctx);
        aiTelegraph = null;
        render();

        if (ok && !(await waitPausable(460, token))) return;
        hideAiToast();
        continue;
      }

      if (action.type === 'activate_support') {
        aiTelegraph = action;
        const targetSub = action.targetUnit ? `Цель: ${action.targetUnit.name}` : formatShortDesc(action.support);
        showAiToast('Поддержка ИИ', action.support, targetSub);
        render();

        if (!(await waitPausable(680, token))) return;

        const ok = executeBotAction(state, action, ctx);
        aiTelegraph = null;
        render();

        if (ok && !(await waitPausable(420, token))) return;
        hideAiToast();
        continue;
      }

      if (action.type === 'attack') {
        hideAiToast();
        aiTelegraph = action;
        render();

        if (!(await waitPausable(720, token))) return;

        lastAttackerUid = action.attackerUid;
        const ok = executeBotAction(state, action, ctx);
        aiTelegraph = null;
        render();

        if (ok && !(await waitPausable(460, token))) return;
      }
    }
  } finally {
    if (token === botTurnToken) {
      botBusy = false;
      aiTelegraph = null;
      hideAiToast();
      setAiArrowMarkup('');
      render();
    }
  }
}

function renderMulliganDialog() {
  const container = document.getElementById('mulliganCards');
  const subtitle = document.getElementById('mulliganSubtitle');
  const confirmBtn = document.getElementById('confirmMulliganBtn');

  subtitle.textContent = `Колода «${state.players.player.deckName}» против «${state.players.bot.deckName}». Тапни по картам для замены.`;
  container.innerHTML = '';

  state.players.player.hand.forEach((card) => {
    const attr = getAttrMeta(card);
    const marked = mulliganReplaceUids.has(card.uid);

    const el = document.createElement('div');
    el.style.setProperty('--attr', attr.color);
    el.className = `mulligan-card ${marked ? 'replace' : ''}`;
    el.innerHTML = `
      <div class="row">
        <strong>${esc(card.name)}</strong>
        <div class="row" style="gap:5px;flex-shrink:0;">
          <span class="nowrap">⚡ ${card.cost}</span>
          <span class="mulligan-badge">${marked ? 'Заменить' : 'Оставить'}</span>
          <button type="button" class="info-btn" aria-label="Досье карты">i</button>
        </div>
      </div>
      <div class="pill">${esc(formatCardStatLine(card))}</div>
      <div class="card-desc">${esc(formatShortDesc(card))}</div>
    `;

    el.querySelector('.info-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      openInspector(card, false);
    });

    el.onclick = () => {
      if (mulliganReplaceUids.has(card.uid)) {
        mulliganReplaceUids.delete(card.uid);
      } else {
        mulliganReplaceUids.add(card.uid);
      }
      renderMulliganDialog();
    };

    container.appendChild(el);
  });

  const count = mulliganReplaceUids.size;
  confirmBtn.textContent = count === 0
    ? 'Оставить все и начать'
    : `Заменить (${count}) и начать`;
}

function openMulliganDialog() {
  mulliganReplaceUids = new Set();
  renderMulliganDialog();
  const dialog = document.getElementById('mulliganDialog');
  if (!dialog.open) dialog.showModal();
}

function finishMulligan() {
  const dialog = document.getElementById('mulliganDialog');
  if (state && state.phase === 'mulligan') {
    applyMulligan(state, [...mulliganReplaceUids]);
  }
  mulliganReplaceUids.clear();
  prevSnapshot = null;
  if (dialog.open) dialog.close();
  render();
}

function pickBotDeck(playerDeckDef) {
  const candidates = builtInDecks.filter((d) => d.id !== playerDeckDef?.id);
  if (candidates.length > 0) {
    return candidates[Math.floor(Math.random() * candidates.length)];
  }
  return builtInDecks[0] || playerDeckDef || null;
}

function startNewMatch(deckId = selectedDeckId) {
  botTurnToken += 1;
  botBusy = false;
  aiPaused = false;
  aiTelegraph = null;
  hideAiToast();
  setAiArrowMarkup('');
  syncPauseAndSpeedUI();

  const all = getAllDecks();
  const playerDeckDef = all.find((d) => d.id === deckId) || all[0] || null;
  selectedDeckId = playerDeckDef?.id || null;
  const botDeckDef = pickBotDeck(playerDeckDef);

  state = createGameState(catalog, { playerDeckDef, botDeckDef });
  clearSelection();
  prevSnapshot = null;
  lastAttackerUid = null;
  logEvent(state, `Матч: «${state.players.player.deckName}» против «${state.players.bot.deckName}».`);
  render();
  if (state.phase === 'mulligan') {
    openMulliganDialog();
  }
}

function openInspector(item, isOnBoard = false) {
  const dialog = document.getElementById('cardDialog');
  const body = document.getElementById('cardInspectorBody');
  const attr = getAttrMeta(item);
  const base = catalog.find((c) => c.id === item.id) || item;
  const a = item.attribution || base.attribution || {};
  const authors = Array.isArray(a.allAuthors) && a.allAuthors.length
    ? a.allAuthors.join(', ')
    : (a.originalAuthor || '—');

  let statsLine = `${TYPE_LABELS[item.type] || item.type} · Стоимость: ${item.cost ?? 0}`;
  if (item.type === 'creature') {
    const atk = isOnBoard ? getEffectiveAttack(item) : Number(item.attack || 0);
    const hp = isOnBoard ? `${Math.max(0, item.health)}/${item.maxHealth || item.health}` : Number(item.health || 0);
    statsLine += ` · Атака/HP: ${atk}/${hp}`;
  } else if (item.type === 'item') {
    statsLine += ` · Бонус: +${item.attack || 0}/+${item.health || 0}`;
  } else if (item.type === 'support') {
    statsLine += ` · Заряды: ${item.charges ?? 3}`;
  }

  const kwCodes = collectKeywordCodes(item, isOnBoard);
  const kwHtml = kwCodes.length > 0
    ? `<div class="kw-box">${kwCodes.map((k) =>
        `<div><strong>${esc(KEYWORD_LABELS[k] || k)}:</strong> ${esc(KEYWORD_DESCRIPTIONS[k] || '')}</div>`
      ).join('')}</div>`
    : '';

  const rarityLabel = item.rarity === 'unique' ? 'Уникальная (1 копия)' : 'Обычная';
  const ruUrl = getRuWikiUrl(a);
  const links = [];
  if (ruUrl) links.push(`<a href="${esc(ruUrl)}" target="_blank" rel="noopener">Читать на русском (scpfoundation.net)</a>`);
  if (a.sourceUrl) links.push(`<a href="${esc(a.sourceUrl)}" target="_blank" rel="noopener">Оригинал (EN)</a>`);
  const linksHtml = links.length > 0 ? links.join(' · ') : '<span class="pill">Токен / базовый объект</span>';

  body.innerHTML = '';

  const header = document.createElement('div');
  header.className = 'row';
  header.style.alignItems = 'flex-start';
  header.innerHTML = `
    <strong style="font-size:15px;">${esc(item.name)}</strong>
    <span class="attr-badge" style="--attr:${attr.color};">${esc(attr.label)}</span>
  `;
  body.appendChild(header);
  body.appendChild(createArtFrame(item, { inspector: true }));

  const details = document.createElement('div');
  details.style.display = 'flex';
  details.style.flexDirection = 'column';
  details.style.gap = '8px';
  details.innerHTML = `
    <div class="pill">${esc(statsLine)} · ${esc(rarityLabel)}</div>
    <div style="font-size:13px;line-height:1.4;">${esc(item.text || base.text || 'Нет описания.')}</div>
    ${item.silenced ? '<div class="pill" style="color:#ff9b9b;">На существо действует Амнезиак — способности отключены.</div>' : ''}
    ${kwHtml}
    <div class="pill" style="border-top:1px solid #2b3442;padding-top:8px;line-height:1.5;">
      Автор(ы): ${esc(authors)} · Лицензия: ${esc(a.license || 'CC BY-SA 3.0')}<br>
      ${linksHtml}
    </div>
  `;
  body.appendChild(details);

  if (!dialog.open) dialog.showModal();
}

function attachInspectorGestures(el, item, isOnBoard = false) {
  let timer = null;
  let startX = 0;
  let startY = 0;
  let longPressFired = false;

  el.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.info-btn')) return;
    if (e.button !== undefined && e.button !== 0) return;
    longPressFired = false;
    startX = e.clientX;
    startY = e.clientY;
    timer = setTimeout(() => {
      longPressFired = true;
      openInspector(item, isOnBoard);
    }, 450);
  });

  el.addEventListener('pointermove', (e) => {
    if (!timer) return;
    if (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10) {
      clearTimeout(timer);
      timer = null;
    }
  });

  const cancelTimer = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  el.addEventListener('pointerup', cancelTimer);
  el.addEventListener('pointercancel', cancelTimer);

  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    cancelTimer();
    openInspector(item, isOnBoard);
  });

  el.addEventListener('click', (e) => {
    if (longPressFired) {
      e.stopPropagation();
      e.preventDefault();
      longPressFired = false;
    }
  }, true);
}

function isUnitTargetable(owner, lane, unit) {
  if (botBusy) return false;
  const handCard = getSelectedHandCard();
  const sup = getSelectedSupport();

  if (handCard) {
    if (handCard.type === 'item') return owner === 'player';
    if (handCard.type === 'action') return !(owner === 'bot' && unit.shroud);
  }
  if (sup) {
    const mode = getSupportTargetMode(sup);
    if (mode === 'friendly_creature') return owner === 'player';
    if (mode === 'any_creature') return true;
  }
  if (selectedAttacker && owner === 'bot' && selectedAttacker.lane === lane) {
    return canAttackTarget(state, 'player', lane, selectedAttacker.uid, 'unit', unit.uid);
  }
  return false;
}

function renderBotHand(bot) {
  const box = document.getElementById('botHand');
  if (!box) return;

  const playingUid = aiTelegraph?.type === 'play_card' ? aiTelegraph.cardUid : null;
  const cardsHtml = bot.hand.length > 0
    ? bot.hand.map((c) => `<div class="card-back ${c.uid === playingUid ? 'ai-playing' : ''}"></div>`).join('')
    : '<span class="pill">пусто</span>';

  box.innerHTML = `
    <span class="pill nowrap">Рука ИИ (${bot.hand.length})</span>
    <div class="bot-hand-cards">${cardsHtml}</div>
  `;
}

function buildBreachGaugeSvg(player, isBot) {
  const active = RUNE_THRESHOLDS.map((t) => player.runesRemaining.includes(t));
  const segClass = (idx) => `breach-seg ${active[idx] ? 'active' : 'broken'}`;
  const icon = isBot ? '👁' : '🛡';

  return `
    <div class="avatar-gauge">
      <svg viewBox="0 0 100 100" class="breach-svg" aria-hidden="true">
        <circle cx="50" cy="50" r="46" class="bezel-outer" />
        <circle cx="50" cy="50" r="39" class="bezel-inner" />
        <line x1="12.3" y1="71.8" x2="21.9" y2="66.3" class="${segClass(0)}" />
        <path d="M 12.8 57.9 A 38 38 0 0 1 38.3 13.9" class="${segClass(1)}" />
        <line x1="50" y1="6.5" x2="50" y2="17.5" class="${segClass(2)}" />
        <path d="M 61.7 13.9 A 38 38 0 0 1 87.2 57.9" class="${segClass(3)}" />
        <line x1="87.7" y1="71.8" x2="78.1" y2="66.3" class="${segClass(4)}" />
      </svg>
      <div class="avatar-core ${isBot ? 'bot' : 'player'}">${icon}</div>
      <div class="hp-hex">${player.hp}</div>
    </div>
  `;
}

function renderPlayerBar(barId, player, isTargetable = false, hpDelta = 0, runeBroken = false, isAiTarget = false) {
  const el = document.getElementById(barId);
  const isBot = barId === 'botBar';
  el.className = `bar player-bar hud-avatar-bar ${isTargetable ? 'targetable' : ''} ${isAiTarget ? 'ai-target' : ''}`;

  el.innerHTML = buildBreachGaugeSvg(player, isBot);

  
