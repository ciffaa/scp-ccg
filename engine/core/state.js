// engine/core/state.js
// Чистое состояние игры, маллиган и базовые переходы ходов (без DOM).

import {
  parseSupportCharges,
  isPassiveSupport,
  executeEffect,
  runUnitTriggers,
  runSupportTurnEndTriggers,
  findUnitByUid
} from './effects.js';

export const RUNE_THRESHOLDS = [25, 20, 15, 10, 5];
export const LANE_LIMIT = 4;
export const SUPPORT_LIMIT = 4;
export const HAND_LIMIT = 10;

let uidCounter = 1;

function shuffle(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function createCardInstance(base, prefix = 'c') {
  const keywords = Array.isArray(base.keywords) ? [...base.keywords] : [];
  const health = Number(base.health || 0);
  const effects = Array.isArray(base.effects) ? structuredClone(base.effects) : [];
  return {
    ...structuredClone(base),
    uid: `${base.id}_${prefix}_${uidCounter++}`,
    keywords,
    effects,
    attack: Number(base.attack || 0),
    health,
    maxHealth: health,
    ward: keywords.includes('ward'),
    cover: keywords.includes('cover'),
    shroud: false,
    silenced: false,
    exhausted: true,
    tempAttack: 0,
    charges: base.type === 'support' ? parseSupportCharges(base) : 0,
    usedThisTurn: false,
    passive: base.type === 'support' ? isPassiveSupport(base) : false
  };
}

export function createUnitFromCard(card, laneName) {
  const hasCharge = !card.silenced && card.keywords.includes('charge');
  const hasGuard = !card.silenced && card.keywords.includes('guard');
  const health = Math.max(1, Number(card.health || 1));
  return {
    ...card,
    health,
    maxHealth: health,
    exhausted: !hasCharge,
    cover: !hasGuard && (laneName === 'breach' || card.keywords.includes('cover')) && !card.silenced
  };
}

function makeDeckFromCatalog(catalog, seedOffset = 0) {
  const ordered = catalog.map((_, i) => catalog[(i + seedOffset) % catalog.length]);
  const deck = [];

  for (const base of ordered) {
    const copies = base.rarity === 'unique' ? 1 : 2;
    for (let c = 0; c < copies; c++) {
      deck.push(createCardInstance(base, `d${seedOffset}`));
    }
  }
  return shuffle(deck).slice(0, Math.min(30, deck.length));
}

export function buildDeckFromDefinition(catalog, deckDef, prefix = 'dk') {
  if (!deckDef || !Array.isArray(deckDef.cards) || deckDef.cards.length === 0) {
    return makeDeckFromCatalog(catalog, prefix === 'bot' ? 7 : 0);
  }
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const deck = [];

  for (const entry of deckDef.cards) {
    const base = byId.get(entry.id);
    if (!base) continue;
    const maxAllowed = base.rarity === 'unique' ? 1 : 3;
    const count = Math.max(0, Math.min(maxAllowed, Number(entry.count || 1)));
    for (let i = 0; i < count; i++) {
      deck.push(createCardInstance(base, prefix));
    }
  }
  return shuffle(deck);
}

export function createPlayer(id, name, deck, hasGenerator, deckName = 'Свободная колода') {
  return {
    id,
    name,
    deckName,
    hp: 30,
    maxHp: 30,
    runesRemaining: [...RUNE_THRESHOLDS],
    maxMagicka: 0,
    magicka: 0,
    tempMagicka: 0,
    generatorCharges: hasGenerator ? 3 : 0,
    generatorUsedThisTurn: false,
    deck,
    hand: [],
    discard: [],
    supports: [],
    lanes: {
      containment: [],
      breach: []
    }
  };
}

export function createGameState(catalog, { playerDeckDef = null, botDeckDef = null, skipMulligan = false } = {}) {
  const playerDeck = buildDeckFromDefinition(catalog, playerDeckDef, 'p');
  const botDeck = buildDeckFromDefinition(catalog, botDeckDef, 'bot');

  const state = {
    catalog: structuredClone(catalog),
    turn: 1,
    phase: skipMulligan ? 'playing' : 'mulligan',
    activePlayer: 'player',
    winner: null,
    pendingProtocol: null,
    players: {
      player: createPlayer('player', 'Вы', playerDeck, true, playerDeckDef?.name || 'Свободная колода'),
      bot: createPlayer('bot', 'ИИ Фонда', botDeck, false, botDeckDef?.name || 'Свободная колода')
    },
    log: []
  };

  drawCards(state, 'player', 3, { emit: false });
  drawCards(state, 'bot', 4, { emit: false });

  if (skipMulligan) {
    startTurn(state, 'player');
  }
  return state;
}

function mulliganHand(state, playerId, replaceUids) {
  const player = state.players[playerId];
  const targetHandSize = player.hand.length;
  const toReplace = new Set(replaceUids);
  const kept = [];
  const returned = [];

  for (const card of player.hand) {
    if (toReplace.has(card.uid)) returned.push(card);
    else kept.push(card);
  }

  if (returned.length === 0) return 0;

  player.hand = kept;
  for (let i = 0; i < returned.length && player.deck.length > 0; i++) {
    player.hand.push(player.deck.pop());
  }

  player.deck.push(...returned);
  player.deck = shuffle(player.deck);

  while (player.hand.length < targetHandSize && player.deck.length > 0) {
    player.hand.push(player.deck.pop());
  }

  return returned.length;
}

export function applyMulligan(state, playerReplaceUids = []) {
  if (state.phase !== 'mulligan' || state.winner) return false;

  const playerSwapped = mulliganHand(state, 'player', playerReplaceUids);
  const botReplaceUids = state.players.bot.hand
    .filter((c) => Number(c.cost || 0) >= 4)
    .map((c) => c.uid);
  const botSwapped = mulliganHand(state, 'bot', botReplaceUids);

  state.phase = 'playing';
  logEvent(
    state,
    `Пересдача руки: вы заменили ${playerSwapped} из 3, ИИ — ${botSwapped}.`
  );
  startTurn(state, 'player');
  return true;
}

export function logEvent(state, text) {
  state.log.unshift(text);
  if (state.log.length > 60) state.log.length = 60;
}

function actorPhrase(player, playerId, secondPersonVerb, thirdPersonVerb) {
  return playerId === 'player'
    ? `Вы ${secondPersonVerb}`
    : `${player.name} ${thirdPersonVerb}`;
}

export function cleanupDeadUnits(state) {
  let totalRemoved = 0;
  let guardLoops = 0;

  while (guardLoops < 6) {
    guardLoops++;
    const newlyDead = [];

    for (const playerId of ['player', 'bot']) {
      const player = state.players[playerId];
      for (const laneName of ['containment', 'breach']) {
        const alive = [];
        for (const unit of player.lanes[laneName]) {
          if (unit.type === 'creature' && Number(unit.health) <= 0) {
            player.discard.push(unit);
            newlyDead.push({ ownerId: playerId, laneName, unit });
            logEvent(state, `${unit.name} уничтожен и отправлен в Архив.`);
            totalRemoved++;
          } else {
            alive.push(unit);
          }
        }
        player.lanes[laneName] = alive;
      }
    }

    if (newlyDead.length === 0) break;

    for (const dead of newlyDead) {
      if (!dead.unit.silenced) {
        runUnitTriggers(state, dead.ownerId, dead.laneName, dead.unit, 'on_destroy');
      }
    }
  }

  return totalRemoved;
}

export function drawCards(state, playerId, count, { fromRune = false, emit = true } = {}) {
  const player = state.players[playerId];
  const drawn = [];

  for (let i = 0; i < count; i++) {
    if (state.winner) break;

    if (player.deck.length === 0) {
      if (player.runesRemaining.length > 0) {
        const threshold = player.runesRemaining.shift();
        player.hp = Math.min(player.hp, threshold);
        logEvent(state, `Истощение колоды: сорван Уровень тревоги (${threshold} HP) у «${player.name}».`);
        triggerRuneDraw(state, playerId);
        continue;
      } else {
        player.hp = 0;
        state.winner = playerId === 'player' ? 'bot' : 'player';
        logEvent(state, `«${player.name}» теряет целостность Зоны из-за истощения.`);
        break;
      }
    }

    const card = player.deck.pop();
    if (!fromRune && player.hand.length >= HAND_LIMIT) {
      player.discard.push(card);
      logEvent(state, `Рука полна: ${card.name} отправлен в Архив.`);
      continue;
    }

    player.hand.push(card);
    drawn.push(card);

    if (fromRune && card.keywords.includes('protocol') && playerId === 'player' && !state.pendingProtocol) {
      state.pendingProtocol = { playerId, cardUid: card.uid, cardName: card.name };
      if (emit) logEvent(state, `ПРОТОКОЛ: ${card.name} доступен для бесплатного розыгрыша.`);
    }
  }

  return drawn;
}

function triggerRuneDraw(state, playerId) {
  const drawn = drawCards(state, playerId, 1, { fromRune: true, emit: false });
  const card = drawn[0];
  if (!card) return;

  if (card.keywords.includes('protocol')) {
    if (playerId === 'player') {
      state.pendingProtocol = { playerId, cardUid: card.uid, cardName: card.name };
      logEvent(state, `ПРОТОКОЛ! Вы можете бесплатно разыграть ${card.name}.`);
    } else {
      const bot = state.players.bot;
      if (card.type === 'creature') {
        const lane = bot.lanes.containment.length <= bot.lanes.breach.length ? 'containment' : 'breach';
        playCard(state, 'bot', card.uid, { laneName: lane }, { free: true });
      } else if (card.type === 'action') {
        const enemyTarget =
          state.players.player.lanes.containment.find((u) => !u.shroud) ||
          state.players.player.lanes.breach.find((u) => !u.shroud);
        if (enemyTarget) {
          playCard(state, 'bot', card.uid, { targetUid: enemyTarget.uid }, { free: true });
        }
      }
    }
  }
}

export function damageSite(state, targetPlayerId, amount) {
  if (state.winner || amount <= 0) return;
  const target = state.players[targetPlayerId];
  target.hp = Math.max(0, target.hp - amount);
  logEvent(state, `Зона «${target.name}» получает ${amount} урона (осталось ${target.hp} HP).`);

  while (target.runesRemaining.length > 0 && target.hp <= target.runesRemaining[0]) {
    const broken = target.runesRemaining.shift();
    logEvent(state, `Сорван Уровень тревоги на отметке ${broken} HP у «${target.name}»!`);
    triggerRuneDraw(state, targetPlayerId);
  }

  if (target.hp <= 0) {
    state.winner = targetPlayerId === 'player' ? 'bot' : 'player';
    logEvent(state, `Победа: ${state.players[state.winner].name}!`);
  }
}

export function getAvailableEnergy(player) {
  return player.magicka + player.tempMagicka;
}

export function spendEnergy(player, cost) {
  let left = cost;
  const fromTemp = Math.min(player.tempMagicka, left);
  player.tempMagicka -= fromTemp;
  left -= fromTemp;
  player.magicka = Math.max(0, player.magicka - left);
}

export function useGenerator(state, playerId) {
  const player = state.players[playerId];
  if (state.phase !== 'playing' || state.activePlayer !== playerId || state.winner) return false;
  if (player.generatorCharges <= 0 || player.generatorUsedThisTurn) return false;

  player.generatorCharges -= 1;
  player.generatorUsedThisTurn = true;
  player.tempMagicka += 1;
  logEvent(state, `${actorPhrase(player, playerId, 'активируете', 'активирует')} Резервный генератор (+1 Энергии).`);
  return true;
}

export function startTurn(state, playerId) {
  if (state.winner) return;
  state.activePlayer = playerId;
  const player = state.players[playerId];
  const enemyId = playerId === 'player' ? 'bot' : 'player';
  const enemy = state.players[enemyId];

  player.maxMagicka = Math.min(12, player.maxMagicka + 1);
  player.magicka = player.maxMagicka;
  player.tempMagicka = 0;
  player.generatorUsedThisTurn = false;

  for (const sup of player.supports) {
    sup.usedThisTurn = false;
  }

  for (const laneName of ['containment', 'breach']) {
    for (const unit of [...player.lanes[laneName]]) {
      unit.exhausted = false;
      unit.tempAttack = 0;
      unit.cover = false;
      runUnitTriggers(state, playerId, laneName, unit, 'on_turn_start');
    }
    for (const unit of [...enemy.lanes[laneName]]) {
      unit.tempAttack = 0;
      runUnitTriggers(state, enemyId, laneName, unit, 'on_opponent_turn_start');
    }
  }

  if (state.turn > 1 || playerId === 'bot') {
    drawCards(state, playerId, 1);
  }
  cleanupDeadUnits(state);
}

export function endTurn(state) {
  if (state.phase !== 'playing' || state.winner) return;
  const current = state.activePlayer;
  const player = state.players[current];

  for (const laneName of ['containment', 'breach']) {
    for (const unit of [...player.lanes[laneName]]) {
      runUnitTriggers(state, current, laneName, unit, 'on_turn_end');
    }
  }
  runSupportTurnEndTriggers(state, current);
  cleanupDeadUnits(state);

  if (state.winner) return;

  for (const pid of ['player', 'bot']) {
    for (const laneName of ['containment', 'breach']) {
      for (const unit of state.players[pid].lanes[laneName]) {
        unit.tempAttack = 0;
      }
    }
  }

  const next = current === 'player' ? 'bot' : 'player';
  if (next === 'player') state.turn += 1;
  logEvent(state, `Ход передан: ${state.players[next].name}.`);
  startTurn(state, next);
}

export function playCard(state, playerId, cardUid, target = 'containment', { free = false } = {}) {
  if (state.phase !== 'playing' || state.winner) return false;
  const player = state.players[playerId];
  const idx = player.hand.findIndex((c) => c.uid === cardUid);
  if (idx === -1) return false;

  const card = player.hand[idx];
  const isProtocolFree = free || state.pendingProtocol?.cardUid === cardUid;
  const cost = isProtocolFree ? 0 : Number(card.cost || 0);
  if (!isProtocolFree && getAvailableEnergy(player) < cost) return false;

  const ctx = typeof target === 'string' ? { laneName: target } : { ...(target || {}) };
  const laneName = ctx.laneName || 'containment';

  if (card.type === 'creature') {
    if (player.lanes[laneName].length >= LANE_LIMIT) return false;
    player.hand.splice(idx, 1);
    if (!isProtocolFree) spendEnergy(player, cost);

    const unit = createUnitFromCard(card, laneName);
    player.lanes[laneName].push(unit);
    const laneLabel = laneName === 'breach' ? 'Зону прорыва' : 'Сектор сдерживания';
    logEvent(state, `${actorPhrase(player, playerId, 'выставляете', 'выставляет')} ${unit.name} в ${laneLabel}.`);
    runUnitTriggers(state, playerId, laneName, unit, 'on_summon');
  } else if (card.type === 'support') {
    if (player.supports.length >= SUPPORT_LIMIT) return false;
    player.hand.splice(idx, 1);
    if (!isProtocolFree) spendEnergy(player, cost);

    card.charges = parseSupportCharges(card);
    card.usedThisTurn = false;
    card.passive = isPassiveSupport(card);
    player.supports.push(card);
    logEvent(state, `${actorPhrase(player, playerId, 'размещаете', 'размещает')} поддержку ${card.name} (${card.charges} зар.).`);
  } else if (card.type === 'item') {
    const found = ctx.targetUid ? findUnitByUid(state, ctx.targetUid) : null;
    if (!found || found.ownerId !== playerId) return false;

    player.hand.splice(idx, 1);
    if (!isProtocolFree) spendEnergy(player, cost);

    const targetUnit = found.unit;
    targetUnit.attack += Number(card.attack || 0);
    targetUnit.health += Number(card.health || 0);
    targetUnit.maxHealth += Number(card.health || 0);

    for (const kw of card.keywords || []) {
      if (!targetUnit.keywords.includes(kw)) targetUnit.keywords.push(kw);
      if (kw === 'ward') targetUnit.ward = true;
    }

    logEvent(
      state,
      `${actorPhrase(player, playerId, 'надеваете', 'надевает')} ${card.name} на ${targetUnit.name} (+${card.attack}/+${card.health}).`
    );

    for (const eff of card.effects || []) {
      if (eff.trigger === 'on_equip') {
        executeEffect(state, playerId, card, eff, { laneName: found.laneName, unit: targetUnit });
      } else {
        targetUnit.effects.push(structuredClone(eff));
      }
    }
  } else if (card.type === 'action') {
    const playEffects = (card.effects || []).filter((e) => e.trigger === 'on_play');
    if (playEffects.length > 0) {
      const found = ctx.targetUid ? findUnitByUid(state, ctx.targetUid) : null;
      if (playEffects.some((e) => e.target === 'target_creature')) {
        if (!found) return false;
        if (found.ownerId !== playerId && found.unit.shroud) return false;
      }
    }

    player.hand.splice(idx, 1);
    if (!isProtocolFree) spendEnergy(player, cost);
    logEvent(state, `${actorPhrase(player, playerId, 'разыгрываете', 'разыгрывает')} действие ${card.name}.`);

    for (const eff of playEffects) {
      executeEffect(state, playerId, card, eff, { ...ctx, sourceIsAction: true });
    }
    player.discard.push(card);
  } else {
    return false;
  }

  if (state.pendingProtocol?.cardUid === cardUid) {
    state.pendingProtocol = null;
  }
  cleanupDeadUnits(state);
  return true;
}
