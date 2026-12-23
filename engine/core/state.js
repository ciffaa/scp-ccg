// engine/core/state.js
// Чистое состояние игры и базовые переходы ходов (без DOM).

export const RUNE_THRESHOLDS = [25, 20, 15, 10, 5];
export const LANE_LIMIT = 4;
export const HAND_LIMIT = 10;

function shuffle(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function makeDeckFromCatalog(catalog, seedOffset = 0) {
  const creaturesAndActions = catalog.filter((c) => c.type === 'creature' || c.type === 'action');
  const pool = creaturesAndActions.length > 0 ? creaturesAndActions : catalog;
  const deck = [];
  let idx = 0;

  while (deck.length < 24 && pool.length > 0) {
    const base = pool[(idx + seedOffset) % pool.length];
    const copies = base.rarity === 'unique' ? 1 : 2;
    for (let c = 0; c < copies && deck.length < 24; c++) {
      deck.push({
        ...structuredClone(base),
        uid: `${base.id}_${seedOffset}_${deck.length}_${Math.random().toString(36).slice(2, 6)}`,
        keywords: Array.isArray(base.keywords) ? [...base.keywords] : [],
        attack: Number(base.attack || 0),
        health: Number(base.health || 0),
        maxHealth: Number(base.health || 0),
        ward: Array.isArray(base.keywords) && base.keywords.includes('ward'),
        cover: Array.isArray(base.keywords) && base.keywords.includes('cover'),
        silenced: false,
        exhausted: true,
        tempAttack: 0,
        charges: base.type === 'support' ? 3 : 0
      });
    }
    idx++;
  }
  return shuffle(deck);
}

export function createPlayer(id, name, deck, hasGenerator) {
  return {
    id,
    name,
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
    lanes: {
      containment: [], // Сектор сдерживания
      breach: []       // Зона прорыва (Укрытие на 1 ход)
    }
  };
}

export function createGameState(catalog) {
  const playerDeck = makeDeckFromCatalog(catalog, 0);
  const botDeck = makeDeckFromCatalog(catalog, 7);

  const state = {
    turn: 1,
    activePlayer: 'player',
    winner: null,
    pendingProtocol: null,
    players: {
      player: createPlayer('player', 'Вы', playerDeck, true),
      bot: createPlayer('bot', 'ИИ Фонда', botDeck, false)
    },
    log: []
  };

  drawCards(state, 'player', 3, { emit: false });
  drawCards(state, 'bot', 4, { emit: false });
  startTurn(state, 'player');
  return state;
}

export function logEvent(state, text) {
  state.log.unshift(text);
  if (state.log.length > 40) state.log.length = 40;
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
        logEvent(state, `Истощение колоды: сорван Уровень тревоги (${threshold} HP) у ${player.name}.`);
        triggerRuneDraw(state, playerId);
        continue;
      } else {
        player.hp = 0;
        state.winner = playerId === 'player' ? 'bot' : 'player';
        logEvent(state, `${player.name} теряет целостность Зоны из-за истощения.`);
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

    if (fromRune && !emit && card.keywords.includes('protocol') && playerId === 'player') {
      state.pendingProtocol = { playerId, cardUid: card.uid };
    }
  }

  return drawn;
}

function triggerRuneDraw(state, playerId) {
  const player = state.players[playerId];
  const drawn = drawCards(state, playerId, 1, { fromRune: true, emit: false });
  const card = drawn[0];
  if (!card) return;

  if (card.keywords.includes('protocol')) {
    if (playerId === 'player') {
      state.pendingProtocol = { playerId, cardUid: card.uid };
      logEvent(state, `ПРОТОКОЛ! Вы можете бесплатно разыграть ${card.name}.`);
    } else {
      playCard(state, 'bot', card.uid, 'containment', { free: true });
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
  if (state.activePlayer !== playerId || state.winner) return false;
  if (player.generatorCharges <= 0 || player.generatorUsedThisTurn) return false;

  player.generatorCharges -= 1;
  player.generatorUsedThisTurn = true;
  player.tempMagicka += 1;
  logEvent(state, `${player.name} активирует Резервный генератор (+1 Энергии).`);
  return true;
}

export function startTurn(state, playerId) {
  if (state.winner) return;
  state.activePlayer = playerId;
  const player = state.players[playerId];
  const enemy = state.players[playerId === 'player' ? 'bot' : 'player'];

  player.maxMagicka = Math.min(12, player.maxMagicka + 1);
  player.magicka = player.maxMagicka;
  player.tempMagicka = 0;
  player.generatorUsedThisTurn = false;

  for (const laneName of ['containment', 'breach']) {
    for (const unit of player.lanes[laneName]) {
      unit.exhausted = false;
      unit.tempAttack = 0;
      if (laneName === 'breach') {
        unit.cover = false;
      }
    }
    // Эффект SCP-173: если напротив пусто, бьёт по Зоне активного игрока
    for (const unit of enemy.lanes[laneName]) {
      if (unit.id === 'scp_173' && !unit.silenced && player.lanes[laneName].length === 0) {
        logEvent(state, `SCP-173 атакует из тени: -3 HP по Зоне «${player.name}».`);
        damageSite(state, playerId, 3);
      }
    }
  }

  if (state.turn > 1 || playerId === 'bot') {
    drawCards(state, playerId, 1);
  }
}

export function endTurn(state) {
  if (state.winner) return;
  const current = state.activePlayer;
  const next = current === 'player' ? 'bot' : 'player';
  if (next === 'player') state.turn += 1;
  logEvent(state, `Ход передан: ${state.players[next].name}.`);
  startTurn(state, next);
}

export function playCard(state, playerId, cardUid, laneName = 'containment', { free = false } = {}) {
  if (state.winner) return false;
  const player = state.players[playerId];
  const enemy = state.players[playerId === 'player' ? 'bot' : 'player'];
  const idx = player.hand.findIndex((c) => c.uid === cardUid);
  if (idx === -1) return false;

  const card = player.hand[idx];
  const cost = free ? 0 : Number(card.cost || 0);
  if (!free && getAvailableEnergy(player) < cost) return false;

  if (card.type === 'creature' && player.lanes[laneName].length >= LANE_LIMIT) {
    return false;
  }

  player.hand.splice(idx, 1);
  if (!free) spendEnergy(player, cost);

  if (card.type === 'action') {
    const targetUnit = enemy.lanes.containment[0] || enemy.lanes.breach[0];
    if (targetUnit) {
      targetUnit.health -= 2;
      logEvent(state, `${player.name} разыгрывает ${card.name} (-2 HP по ${targetUnit.name}).`);
      if (targetUnit.health <= 0) {
        const lane = enemy.lanes.containment.includes(targetUnit) ? 'containment' : 'breach';
        enemy.lanes[lane] = enemy.lanes[lane].filter((u) => u.uid !== targetUnit.uid);
        enemy.discard.push(targetUnit);
      }
    } else {
      damageSite(state, enemy.id, 2);
      logEvent(state, `${player.name} разыгрывает ${card.name} (2 урона Зоне).`);
    }
    player.discard.push(card);
  } else {
    const hasCharge = !card.silenced && card.keywords.includes('charge');
    const unit = {
      ...card,
      exhausted: !hasCharge,
      cover: laneName === 'breach' && !card.silenced
    };
    player.lanes[laneName].push(unit);
    logEvent(state, `${player.name} выставляет ${unit.name} в ${laneName === 'breach' ? 'Зону прорыва' : 'Сектор сдерживания'}.`);
  }

  if (state.pendingProtocol?.cardUid === cardUid) {
    state.pendingProtocol = null;
  }
  return true;
}
