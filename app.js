// app.js — интерфейс и цикл партии для SCP ККИ.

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
import { loadCustomDecks, deleteCustomDeck, createDeckBuilder } from './deckbuilder.js';

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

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

function formatKeywords(unit, includeState = false) {
  const labels = collectKeywordCodes(unit, includeState).map((k) => KEYWORD_LABELS[k] || k);
  return labels.join(' · ') || 'без тегов';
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
        <div class="row" style="gap:6px;flex-shrink:0;">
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
  const all = getAllDecks();
  const playerDeckDef = all.find((d) => d.id === deckId) || all[0] || null;
  selectedDeckId = playerDeckDef?.id || null;
  const botDeckDef = pickBotDeck(playerDeckDef);

  state = createGameState(catalog, { playerDeckDef, botDeckDef });
  clearSelection();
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
  const art = item.art || base.art || {};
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

  const artPath = art.file
    ? (art.file.startsWith('./') || art.file.startsWith('http') ? art.file : `./${art.file}`)
    : '';
  const artHtml = artPath
    ? `<img class="inspector-art" src="${esc(artPath)}" alt="${esc(item.name)}" onerror="this.style.display='none'">`
    : '';

  body.innerHTML = `
    <div class="row" style="align-items:flex-start;">
      <strong style="font-size:15px;">${esc(item.name)}</strong>
      <span class="attr-badge" style="--attr:${attr.color};">${esc(attr.label)}</span>
    </div>
    ${artHtml}
    <div class="pill">${esc(statsLine)} · ${esc(rarityLabel)}</div>
    <div style="font-size:13px;line-height:1.4;">${esc(item.text || base.text || 'Нет описания.')}</div>
    ${item.silenced ? '<div class="pill" style="color:#ff9b9b;">На существо действует Амнезиак — способности отключены.</div>' : ''}
    ${kwHtml}
    <div class="pill" style="border-top:1px solid #2b3442;padding-top:8px;line-height:1.5;">
      Автор(ы): ${esc(authors)} · Лицензия: ${esc(a.license || 'CC BY-SA 3.0')}<br>
      ${linksHtml}
    </div>
  `;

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

function runBotTurn() {
  while (state.activePlayer === 'bot' && !state.winner) {
    const bot = state.players.bot;
    const player = state.players.player;

    for (const sup of [...bot.supports]) {
      if (sup.passive || sup.usedThisTurn || sup.charges <= 0) continue;
      const mode = getSupportTargetMode(sup);
      if (mode === 'none') {
        activateSupport(state, 'bot', sup.uid);
      } else if (mode === 'friendly_lane') {
        const lane = bot.lanes.containment.length <= bot.lanes.breach.length ? 'containment' : 'breach';
        activateSupport(state, 'bot', sup.uid, { laneName: lane });
      } else if (mode === 'friendly_creature') {
        const myUnit = bot.lanes.containment[0] || bot.lanes.breach[0];
        if (myUnit) activateSupport(state, 'bot', sup.uid, { targetUid: myUnit.uid });
      } else if (mode === 'any_creature') {
        const enemyUnit = player.lanes.containment[0] || player.lanes.breach[0];
        if (enemyUnit) activateSupport(state, 'bot', sup.uid, { targetUid: enemyUnit.uid });
      }
    }

    const playable = bot.hand
      .filter((c) => Number(c.cost || 0) <= getAvailableEnergy(bot))
      .sort((a, b) => b.cost - a.cost);

    let playedAny = false;
    for (const card of playable) {
      if (card.type === 'creature') {
        const lane = bot.lanes.containment.length <= bot.lanes.breach.length ? 'containment' : 'breach';
        if (playCard(state, 'bot', card.uid, { laneName: lane })) {
          playedAny = true;
          break;
        }
      } else if (card.type === 'support') {
        if (playCard(state, 'bot', card.uid)) {
          playedAny = true;
          break;
        }
      } else if (card.type === 'item') {
        const myUnit = bot.lanes.containment[0] || bot.lanes.breach[0];
        if (myUnit && playCard(state, 'bot', card.uid, { targetUid: myUnit.uid })) {
          playedAny = true;
          break;
        }
      } else if (card.type === 'action') {
        const enemyUnit =
          player.lanes.containment.find((u) => !u.shroud) ||
          player.lanes.breach.find((u) => !u.shroud);
        if (enemyUnit && playCard(state, 'bot', card.uid, { targetUid: enemyUnit.uid })) {
          playedAny = true;
          break;
        }
      }
    }
    if (playedAny) continue;

    for (const lane of ['containment', 'breach']) {
      for (const unit of [...bot.lanes[lane]]) {
        if (state.winner) break;
        if (!bot.lanes[lane].includes(unit)) continue;
        if (canAttackTarget(state, 'bot', lane, unit.uid, 'site')) {
          resolveAttack(state, 'bot', lane, unit.uid, 'site');
        } else {
          const target = player.lanes[lane].find((u) =>
            canAttackTarget(state, 'bot', lane, unit.uid, 'unit', u.uid)
          );
          if (target) resolveAttack(state, 'bot', lane, unit.uid, 'unit', target.uid);
        }
      }
    }

    endTurn(state);
  }
}

function isUnitTargetable(owner, lane, unit) {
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

function renderPlayerBar(barId, player, isTargetable = false) {
  const el = document.getElementById(barId);
  el.className = `bar player-bar ${isTargetable ? 'targetable' : ''}`;
  const runesHtml = RUNE_THRESHOLDS.map((t) => {
    const intact = player.runesRemaining.includes(t);
    return `<span class="rune ${intact ? '' : 'broken'}">${t}</span>`;
  }).join('');

  el.innerHTML = `
    <div class="row">
      <strong>${esc(player.name)}: ${player.hp} HP</strong>
      <span class="nowrap">⚡ ${getAvailableEnergy(player)}/${player.maxMagicka}</span>
    </div>
    <div class="pill">${esc(player.deckName)}</div>
    <div class="runes" title="Уровни тревоги">${runesHtml}</div>
    <div class="pill">Рука ${player.hand.length} · Кол. ${player.deck.length} · Арх. ${player.discard.length}</div>
  `;
}

function renderUnit(unit, owner, lane) {
  const el = document.createElement('div');
  const attr = getAttrMeta(unit);
  const ready = owner === 'player' && state.phase === 'playing' && state.activePlayer === 'player' && !unit.exhausted && getEffectiveAttack(unit) > 0;
  const isSel = selectedAttacker?.uid === unit.uid;
  const targetable = isUnitTargetable(owner, lane, unit);

  el.style.setProperty('--attr', attr.color);
  el.className = `unit ${owner === 'bot' ? 'enemy' : ''} ${ready ? 'ready' : ''} ${isSel ? 'selected' : ''} ${targetable ? 'targetable' : ''}`;
  el.innerHTML = `
    <div class="row">
      <strong>${esc(unit.name)}</strong>
      <div class="row" style="gap:5px;flex-shrink:0;">
        <span class="nowrap">${getEffectiveAttack(unit)}/${Math.max(0, unit.health)}</span>
        <button type="button" class="info-btn" aria-label="Досье карты">i</button>
      </div>
    </div>
    <div class="pill">${esc(formatKeywords(unit, true))}</div>
  `;

  el.querySelector('.info-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    openInspector(unit, true);
  });
  attachInspectorGestures(el, unit, true);

  el.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.phase !== 'playing' || state.winner || state.activePlayer !== 'player') return;

    const handCard = getSelectedHandCard();
    const sup = getSelectedSupport();

    if (handCard && (handCard.type === 'item' || handCard.type === 'action')) {
      const isFree = state.pendingProtocol?.cardUid === handCard.uid;
      if (playCard(state, 'player', handCard.uid, { targetUid: unit.uid }, { free: isFree })) {
        clearSelection();
        render();
      }
      return;
    }

    if (sup) {
      const mode = getSupportTargetMode(sup);
      if ((mode === 'friendly_creature' && owner === 'player') || mode === 'any_creature') {
        if (activateSupport(state, 'player', sup.uid, { targetUid: unit.uid })) {
          clearSelection();
          render();
        }
      }
      return;
    }

    if (owner === 'player') {
      selectedHandUid = null;
      selectedSupportUid = null;
      selectedAttacker = isSel ? null : { lane, uid: unit.uid };
      render();
    } else if (selectedAttacker && selectedAttacker.lane === lane) {
      if (resolveAttack(state, 'player', lane, selectedAttacker.uid, 'unit', unit.uid)) {
        clearSelection();
        render();
      }
    }
  });
  return el;
}

function renderSupports(ownerId, containerId) {
  const box = document.getElementById(containerId);
  const owner = state.players[ownerId];
  const handCard = getSelectedHandCard();
  const canDropSupport = ownerId === 'player' && state.phase === 'playing' && handCard?.type === 'support';

  box.className = `supports-bar ${canDropSupport ? 'targetable' : ''}`;
  box.innerHTML = `<span class="pill">${ownerId === 'player' ? 'Ваши поддержки:' : 'Поддержки ИИ:'}</span>`;

  if (owner.supports.length === 0) {
    box.innerHTML += `<span class="pill">${canDropSupport ? 'тапни сюда, чтобы разместить' : 'нет'}</span>`;
  }

  owner.supports.forEach((sup) => {
    const chip = document.createElement('div');
    const attr = getAttrMeta(sup);
    const ready = ownerId === 'player' && state.phase === 'playing' && state.activePlayer === 'player' && !sup.passive && !sup.usedThisTurn && sup.charges > 0;
    const isSel = selectedSupportUid === sup.uid;

    chip.style.setProperty('--attr', attr.color);
    chip.className = `support-chip ${ready ? 'ready' : ''} ${isSel ? 'selected' : ''}`;
    chip.innerHTML = `
      <span>${esc(sup.name)} · ${sup.passive ? 'авто ' : '⚡'}${sup.charges}</span>
      <button type="button" class="info-btn" aria-label="Досье поддержки">i</button>
    `;

    chip.querySelector('.info-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      openInspector(sup, true);
    });
    attachInspectorGestures(chip, sup, true);

    if (ready) {
      chip.onclick = (e) => {
        e.stopPropagation();
        selectedHandUid = null;
        selectedAttacker = null;
        const mode = getSupportTargetMode(sup);
        if (mode === 'none') {
          if (activateSupport(state, 'player', sup.uid)) {
            clearSelection();
            render();
          }
        } else {
          selectedSupportUid = isSel ? null : sup.uid;
          render();
        }
      };
    }
    box.appendChild(chip);
  });

  box.onclick = () => {
    if (!canDropSupport || state.winner || state.activePlayer !== 'player') return;
    const isFree = state.pendingProtocol?.cardUid === handCard.uid;
    if (playCard(state, 'player', handCard.uid, {}, { free: isFree })) {
      clearSelection();
      render();
    }
  };
}

function updateHint() {
  const hint = document.getElementById('hintBar');
  const cancelBtn = document.getElementById('cancelBtn');
  const handCard = getSelectedHandCard();
  const sup = getSelectedSupport();

  cancelBtn.style.display = (handCard || sup || selectedAttacker) ? 'inline-block' : 'none';

  if (state.phase === 'mulligan') {
    hint.textContent = 'Выберите стартовые карты для замены.';
  } else if (handCard) {
    if (handCard.type === 'creature') hint.textContent = `Тапни свою линию, чтобы выставить ${handCard.name}.`;
    else if (handCard.type === 'support') hint.textContent = `Тапни панель «Ваши поддержки», чтобы разместить ${handCard.name}.`;
    else if (handCard.type === 'item') hint.textContent = `Тапни своё существо на столе, чтобы надеть ${handCard.name}.`;
    else if (handCard.type === 'action') hint.textContent = `Тапни цель на столе для действия ${handCard.name}.`;
  } else if (sup) {
    const mode = getSupportTargetMode(sup);
    if (mode === 'friendly_lane') hint.textContent = `Тапни свою линию для активации ${sup.name}.`;
    else if (mode === 'friendly_creature') hint.textContent = `Тапни своё существо для активации ${sup.name}.`;
    else if (mode === 'any_creature') hint.textContent = `Тапни любое существо на столе для активации ${sup.name}.`;
  } else if (selectedAttacker) {
    hint.textContent = 'Тапни врага на той же линии или панель «ИИ» для атаки Зоны.';
  } else {
    hint.textContent = 'Тапни карту, поддержку или зелёное существо. Долгий тап / «i» — досье.';
  }
}

function render() {
  cleanupDeadUnits(state);
  const p = state.players.player;
  const b = state.players.bot;

  document.getElementById('turnInfo').textContent = state.winner
    ? `Победитель: ${state.players[state.winner].name}`
    : state.phase === 'mulligan'
      ? 'Пересдача руки'
      : `Ход ${state.turn} · ${state.activePlayer === 'player' ? 'Ваш ход' : 'ИИ'}`;

  const canHitBotSite = Boolean(
    selectedAttacker && canAttackTarget(state, 'player', selectedAttacker.lane, selectedAttacker.uid, 'site')
  );
  renderPlayerBar('botBar', b, canHitBotSite);
  renderPlayerBar('playerBar', p, false);

  const protoBanner = document.getElementById('protocolBanner');
  const protoCard = state.pendingProtocol
    ? p.hand.find((c) => c.uid === state.pendingProtocol.cardUid)
    : null;
  if (protoCard) {
    protoBanner.classList.add('active');
    document.getElementById('protocolText').textContent =
      `Протокол готов: ${protoCard.name} можно разыграть за 0 Энергии.`;
  } else {
    state.pendingProtocol = null;
    protoBanner.classList.remove('active');
  }

  const genBtn = document.getElementById('genBtn');
  genBtn.textContent = `Генератор: ${p.generatorCharges}`;
  genBtn.disabled = state.phase !== 'playing' || p.generatorCharges <= 0 || p.generatorUsedThisTurn || state.activePlayer !== 'player' || Boolean(state.winner);

  const endTurnBtn = document.getElementById('endTurnBtn');
  endTurnBtn.textContent = state.winner ? 'Новая партия' : 'Конец хода';
  endTurnBtn.disabled = state.phase !== 'playing';

  renderSupports('bot', 'botSupports');
  renderSupports('player', 'playerSupports');

  const handCard = getSelectedHandCard();
  const sup = getSelectedSupport();
  const wantPlayerLane =
    state.phase === 'playing' && (
      (handCard?.type === 'creature') ||
      (sup && getSupportTargetMode(sup) === 'friendly_lane')
    );

  for (const [owner, obj] of [['player', p], ['bot', b]]) {
    for (const lane of ['containment', 'breach']) {
      const box = document.getElementById(`${owner}-${lane}`);
      const laneEl = document.getElementById(`lane-${owner}-${lane}`);
      const laneTargetable = owner === 'player' && wantPlayerLane && obj.lanes[lane].length < LANE_LIMIT;
      laneEl.className = `lane ${laneTargetable ? 'targetable' : ''}`;

      box.innerHTML = '';
      obj.lanes[lane].forEach((u) => box.appendChild(renderUnit(u, owner, lane)));
      laneEl.onclick = () => {
        if (owner !== 'player' || state.phase !== 'playing' || state.activePlayer !== 'player' || state.winner) return;
        if (handCard?.type === 'creature') {
          const isFree = state.pendingProtocol?.cardUid === handCard.uid;
          if (playCard(state, 'player', handCard.uid, { laneName: lane }, { free: isFree })) {
            clearSelection();
            render();
          }
        } else if (sup && getSupportTargetMode(sup) === 'friendly_lane') {
          if (activateSupport(state, 'player', sup.uid, { laneName: lane })) {
            clearSelection();
            render();
          }
        }
      };
    }
  }

  const handEl = document.getElementById('hand');
  handEl.innerHTML = '';
  p.hand.forEach((card) => {
    const attr = getAttrMeta(card);
    const isProto = state.pendingProtocol?.cardUid === card.uid;

    const el = document.createElement('div');
    el.style.setProperty('--attr', attr.color);
    el.className = `card ${selectedHandUid === card.uid ? 'selected' : ''} ${isProto ? 'protocol' : ''}`;
    el.innerHTML = `
      <div class="row" style="align-items:flex-start;">
        <strong>${esc(card.name)}</strong>
        <div class="row" style="gap:4px;flex-shrink:0;">
          <span class="nowrap">${isProto ? '0*' : card.cost}</span>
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
    attachInspectorGestures(el, card, false);

    el.onclick = () => {
      if (state.phase !== 'playing') return;
      selectedAttacker = null;
      selectedSupportUid = null;
      selectedHandUid = selectedHandUid === card.uid ? null : card.uid;
      render();
    };
    handEl.appendChild(el);
  });

  document.getElementById('botBar').onclick = () => {
    if (selectedAttacker && resolveAttack(state, 'player', selectedAttacker.lane, selectedAttacker.uid, 'site')) {
      clearSelection();
      render();
    }
  };

  updateHint();
  document.getElementById('log').innerHTML = state.log.map((line) => `<div>• ${esc(line)}</div>`).join('');
}

function renderDeckDialog() {
  const list = document.getElementById('deckList');
  list.innerHTML = '';

  getAllDecks().forEach((d) => {
    const total = (d.cards || []).reduce((sum, item) => sum + Number(item.count || 0), 0);
    const badges = (d.attributes || []).map((code) => {
      const meta = ATTRIBUTE_META[code] || { label: code, color: '#7f8c9a' };
      return `<span class="attr-badge" style="--attr:${meta.color};">${esc(meta.label)}</span>`;
    }).join(' ');
    const customBadge = d.custom
      ? '<span class="attr-badge" style="--attr:#e0a82e;">Своя</span>'
      : '';
    const isCurrent = d.id === selectedDeckId;

    const box = document.createElement('div');
    box.className = `deck-option ${isCurrent ? 'active' : ''}`;
    box.innerHTML = `
      <div class="row">
        <strong>${esc(d.name)}</strong>
        <span class="pill">${total} карт</span>
      </div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;">${customBadge}${badges}</div>
      <div class="pill">${esc(d.description || '')}</div>
      <div class="row" style="justify-content:flex-end;gap:6px;flex-wrap:wrap;">
        ${d.custom ? '<button type="button" class="edit-btn">Изменить</button><button type="button" class="del-btn danger">Удалить</button>' : ''}
        <button type="button" class="play-btn ${isCurrent ? '' : 'primary'}">${isCurrent ? 'Перезапустить' : 'Играть'}</button>
      </div>
    `;

    box.querySelector('.play-btn').onclick = () => {
      document.getElementById('deckDialog').close();
      startNewMatch(d.id);
    };

    if (d.custom) {
      box.querySelector('.edit-btn').onclick = () => {
        document.getElementById('deckDialog').close();
        deckBuilder.open(d);
      };
      box.querySelector('.del-btn').onclick = () => {
        customDecks = deleteCustomDeck(d.id);
        if (selectedDeckId === d.id) {
          selectedDeckId = builtInDecks[0]?.id || customDecks[0]?.id || null;
        }
        renderDeckDialog();
      };
    }

    list.appendChild(box);
  });
}

function bindUI() {
  deckBuilder = createDeckBuilder({
    getCatalog: () => catalog,
    attributeMeta: ATTRIBUTE_META,
    formatCardStatLine,
    openInspector,
    esc,
    onSave: (savedDeck, startImmediately) => {
      customDecks = loadCustomDecks();
      if (startImmediately) {
        startNewMatch(savedDeck.id);
      } else {
        renderDeckDialog();
        const dd = document.getElementById('deckDialog');
        if (!dd.open) dd.showModal();
      }
    }
  });

  document.getElementById('confirmMulliganBtn').onclick = () => finishMulligan();

  document.getElementById('mulliganDialog').addEventListener('cancel', (e) => {
    e.preventDefault();
    mulliganReplaceUids.clear();
    finishMulligan();
  });

  document.getElementById('decksBtn').onclick = () => {
    renderDeckDialog();
    document.getElementById('deckDialog').showModal();
  };

  document.getElementById('newDeckBtn').onclick = () => {
    document.getElementById('deckDialog').close();
    deckBuilder.open(null);
  };

  document.getElementById('cancelBtn').onclick = () => {
    clearSelection();
    render();
  };

  document.getElementById('selectProtocolBtn').onclick = () => {
    if (!state.pendingProtocol) return;
    clearSelection();
    selectedHandUid = state.pendingProtocol.cardUid;
    render();
  };

  document.getElementById('genBtn').onclick = () => {
    if (useGenerator(state, 'player')) render();
  };

  document.getElementById('endTurnBtn').onclick = () => {
    if (state.winner) {
      startNewMatch(selectedDeckId);
      return;
    }
    clearSelection();
    endTurn(state);
    render();
    setTimeout(() => {
      runBotTurn();
      render();
    }, 250);
  };

  document.getElementById('creditsBtn').onclick = () => {
    const list = document.getElementById('creditsList');
    list.innerHTML = catalog.map((c) => {
      const a = c.attribution || {};
      const authors = Array.isArray(a.allAuthors) && a.allAuthors.length
        ? a.allAuthors.join(', ')
        : (a.originalAuthor || '—');
      const ruUrl = getRuWikiUrl(a);
      const ruLink = ruUrl ? `<a href="${esc(ruUrl)}" target="_blank" rel="noopener">RU</a> · ` : '';
      return `<div style="margin-bottom:6px;"><strong>${esc(c.name)}</strong> — ${esc(authors)} · ${ruLink}<a href="${esc(a.sourceUrl || '#')}" target="_blank" rel="noopener">EN</a></div>`;
    }).join('');
    document.getElementById('creditsDialog').showModal();
  };
}

async function boot() {
  const [cardsRes, decksRes] = await Promise.all([
    fetch('./content/data/cards.json', { cache: 'no-store' }),
    fetch('./content/data/decks.json', { cache: 'no-store' }).catch(() => null)
  ]);

  if (!cardsRes.ok) {
    throw new Error(`Не удалось загрузить cards.json (HTTP ${cardsRes.status})`);
  }

  catalog = await cardsRes.json();
  if (decksRes && decksRes.ok) {
    const loadedDecks = await decksRes.json();
    if (Array.isArray(loadedDecks)) builtInDecks = loadedDecks;
  }

  customDecks = loadCustomDecks();
  selectedDeckId = builtInDecks[0]?.id || customDecks[0]?.id || null;
  bindUI();
  startNewMatch(selectedDeckId);
}

boot().catch((err) => {
  const hint = document.getElementById('hintBar');
  if (hint) {
    hint.style.color = '#ff7b7b';
    hint.textContent = 'Ошибка запуска: ' + (err?.message || String(err));
  }
});
