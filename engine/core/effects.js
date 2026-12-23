// engine/core/effects.js
// Исполнитель декларативных эффектов из cards.json (без обращения к DOM).

import {
  LANE_LIMIT,
  HAND_LIMIT,
  createCardInstance,
  createUnitFromCard,
  damageSite,
  drawCards,
  logEvent,
  cleanupDeadUnits
} from './state.js';

const TOKEN_TEMPLATES = {
  scp_049: {
    id: 'token_scp_049_2',
    name: 'Экземпляр SCP-049-2',
    type: 'creature',
    attributes: ['euclid'],
    rarity: 'common',
    cost: 2,
    attack: 2,
    health: 2,
    keywords: [],
    text: 'Реанимированный экземпляр.',
    effects: []
  },
  scp_3008: {
    id: 'token_scp_3008_2',
    name: 'Сотрудник SCP-3008-2',
    type: 'creature',
    attributes: ['foundation'],
    rarity: 'common',
    cost: 1,
    attack: 1,
    health: 2,
    keywords: ['guard'],
    text: 'Охрана.',
    effects: []
  },
  scp_140: {
    id: 'token_daevite',
    name: 'Культист даэвитов',
    type: 'creature',
    attributes: ['keter'],
    rarity: 'common',
    cost: 2,
    attack: 2,
    health: 1,
    keywords: ['charge'],
    text: 'Рывок.',
    effects: []
  },
  scp_610: {
    id: 'token_scp_610_spawn',
    name: 'Заражённый SCP-610',
    type: 'creature',
    attributes: ['keter'],
    rarity: 'common',
    cost: 1,
    attack: 1,
    health: 1,
    keywords: [],
    text: 'Порождение Ненавидящей плоти.',
    effects: []
  }
};

function randomItem(arr) {
  if (!arr.length) return null;
  return arr[Math.floor(Math.random() * arr.length)];
}

export function getEnemyId(playerId) {
  return playerId === 'player' ? 'bot' : 'player';
}

export function parseSupportCharges(card) {
  if (Number.isFinite(Number(card.uses)) && Number(card.uses) > 0) {
    return Number(card.uses);
  }
  const match = String(card.text || '').match(/\((\d+)\s*заряд/i);
  return match ? Number(match[1]) : 3;
}

export function isPassiveSupport(card) {
  const effects = Array.isArray(card.effects) ? card.effects : [];
  return effects.length > 0 && !effects.some((e) => e.trigger === 'on_activate');
}

export function getSupportTargetMode(support) {
  const act = (support.effects || []).find((e) => e.trigger === 'on_activate');
  if (!act) return 'passive';
  if (act.target === 'target_creature') {
    return act.condition === 'friendly_creature_selected' ? 'friendly_creature' : 'any_creature';
  }
  if (act.target === 'selected_lane') return 'friendly_lane';
  return 'none';
}

export function silenceUnit(state, unit) {
  unit.silenced = true;
  unit.keywords = [];
  unit.ward = false;
  unit.cover = false;
  unit.shroud = false;
  unit.tempAttack = 0;
  unit.effects = [];
  logEvent(state, `Амнезиак: с ${unit.name} сняты все эффекты и теги.`);
}

export function damageUnit(state, ownerId, laneName, unit, amount, { sourceIsAction = false } = {}) {
  if (!unit || amount <= 0 || state.winner) return false;

  if (sourceIsAction && unit.shroud) {
    logEvent(state, `${unit.name} защищён от вражеских действий.`);
    return false;
  }

  if (unit.ward) {
    unit.ward = false;
    logEvent(state, `Якорь реальности блокирует урон по ${unit.name}.`);
    return true;
  }

  unit.health -= amount;
  logEvent(state, `${unit.name} получает ${amount} урона (осталось ${Math.max(0, unit.health)} HP).`);

  if (unit.health > 0 && !unit.silenced) {
    runUnitTriggers(state, ownerId, laneName, unit, 'on_damage_taken');
  }
  return true;
}

export function findUnitByUid(state, uid) {
  for (const ownerId of ['player', 'bot']) {
    for (const laneName of ['containment', 'breach']) {
      const idx = state.players[ownerId].lanes[laneName].findIndex((u) => u.uid === uid);
      if (idx !== -1) {
        return { ownerId, laneName, index: idx, unit: state.players[ownerId].lanes[laneName][idx] };
      }
    }
  }
  return null;
}

export function executeEffect(state, ownerId, source, effect, ctx = {}) {
  if (!effect || state.winner) return false;
  const owner = state.players[ownerId];
  const enemyId = getEnemyId(ownerId);
  const enemy = state.players[enemyId];
  const value = Number(effect.value || 1);
  const laneName = ctx.laneName || 'containment';

  switch (effect.action) {
    case 'damage': {
      if (effect.target === 'enemy_site') {
        if (effect.condition === 'enemy_lane_empty' && enemy.lanes[laneName].length > 0) {
          return false;
        }
        logEvent(state, `${source.name} наносит ${value} урона Зоне «${enemy.name}».`);
        damageSite(state, enemyId, value);
        return true;
      }

      if (effect.target === 'enemy_lane_creatures') {
        const targets = [...enemy.lanes[laneName]];
        if (!targets.length) return false;
        logEvent(state, `${source.name} наносит по ${value} урона врагам на линии.`);
        for (const t of targets) {
          damageUnit(state, enemyId, laneName, t, value);
        }
        cleanupDeadUnits(state);
        return true;
      }

      if (effect.target === 'equipped_creature' && ctx.unit) {
        damageUnit(state, ownerId, laneName, ctx.unit, value);
        cleanupDeadUnits(state);
        return true;
      }

      if (effect.target === 'target_creature') {
        const found = ctx.targetUid ? findUnitByUid(state, ctx.targetUid) : null;
        if (!found) return false;
        damageUnit(state, found.ownerId, found.laneName, found.unit, value, {
          sourceIsAction: ctx.sourceIsAction && found.ownerId !== ownerId
        });
        cleanupDeadUnits(state);
        return true;
      }
      return false;
    }

    case 'destroy': {
      if (effect.target === 'random_enemy_in_lane') {
        const pool = enemy.lanes[laneName];
        if (!pool.length) return false;
        const victim = randomItem(pool);
        victim.health = 0;
        logEvent(state, `${source.name} мгновенно уничтожает ${victim.name}.`);
        cleanupDeadUnits(state);
        return true;
      }
      return false;
    }

    case 'summon_token': {
      const targetLane = ctx.laneName || (owner.lanes.containment.length < LANE_LIMIT ? 'containment' : 'breach');
      if (owner.lanes[targetLane].length >= LANE_LIMIT) return false;
      const tpl = TOKEN_TEMPLATES[source.id] || {
        id: `token_${source.id}`,
        name: 'Аномальный токен',
        type: 'creature',
        attributes: [],
        rarity: 'common',
        cost: 1,
        attack: value,
        health: value,
        keywords: [],
        effects: []
      };
      const card = createCardInstance(tpl, 'tok');
      const unit = createUnitFromCard(card, targetLane);
      owner.lanes[targetLane].push(unit);
      logEvent(state, `${source.name} призывает ${unit.name} (${unit.attack}/${unit.health}).`);
      return true;
    }

    case 'buff_attack_temp': {
      if (!ctx.unit) return false;
      ctx.unit.tempAttack = Number(ctx.unit.tempAttack || 0) + value;
      logEvent(state, `${ctx.unit.name} в ярости: +${value} к атаке до конца хода!`);
      return true;
    }

    case 'silence': {
      if (effect.target === 'target_creature') {
        const found = ctx.targetUid ? findUnitByUid(state, ctx.targetUid) : null;
        if (!found) return false;
        if (ctx.sourceIsAction && found.ownerId !== ownerId && found.unit.shroud) {
          logEvent(state, `${found.unit.name} защищён от вражеских действий.`);
          return false;
        }
        silenceUnit(state, found.unit);
        return true;
      }
      if (effect.target === 'random_enemy_creature') {
        const allEnemies = [...enemy.lanes.containment, ...enemy.lanes.breach];
        if (!allEnemies.length) return false;
        silenceUnit(state, randomItem(allEnemies));
        return true;
      }
      if (effect.target === 'opposite_enemy') {
        const oppLane = enemy.lanes[laneName];
        if (!oppLane.length) return false;
        const idx = owner.lanes[laneName].indexOf(ctx.unit);
        const victim = oppLane[idx] || oppLane[0];
        if (!victim) return false;
        silenceUnit(state, victim);
        return true;
      }
      return false;
    }

    case 'draw': {
      drawCards(state, ownerId, value);
      logEvent(state, `${source.name}: добор карт (+${value}) для «${owner.name}».`);
      return true;
    }

    case 'buff_stats_and_ward': {
      if (!ctx.unit) return false;
      ctx.unit.ward = true;
      if (!ctx.unit.keywords.includes('ward')) ctx.unit.keywords.push('ward');
      ctx.unit.shroud = true;
      logEvent(state, `${ctx.unit.name} получает Якорь реальности и защиту от вражеских действий.`);
      return true;
    }

    case 'heal_full': {
      if (!ctx.unit || ctx.unit.health >= ctx.unit.maxHealth) return false;
      ctx.unit.health = ctx.unit.maxHealth;
      logEvent(state, `${ctx.unit.name} полностью регенерирует (${ctx.unit.health} HP).`);
      return true;
    }

    case 'heal': {
      if (effect.target === 'friendly_site') {
        if (owner.hp >= owner.maxHp) return false;
        owner.hp = Math.min(owner.maxHp, owner.hp + value);
        logEvent(state, `${source.name} восстанавливает Зоне «${owner.name}» +${value} HP (${owner.hp} HP).`);
        return true;
      }
      return false;
    }

    case 'move_lane': {
      if (!ctx.unit) return false;
      const otherLane = laneName === 'containment' ? 'breach' : 'containment';
      if (owner.lanes[otherLane].length >= LANE_LIMIT) return false;
      const idx = owner.lanes[laneName].findIndex((u) => u.uid === ctx.unit.uid);
      if (idx === -1) return false;
      owner.lanes[laneName].splice(idx, 1);
      owner.lanes[otherLane].push(ctx.unit);
      logEvent(
        state,
        `${ctx.unit.name} уходит в ${otherLane === 'breach' ? 'Зону прорыва' : 'Сектор сдерживания'}.`
      );
      return true;
    }

    case 'transform_cost_plus': {
      const found = ctx.targetUid ? findUnitByUid(state, ctx.targetUid) : null;
      if (!found || found.ownerId !== ownerId) return false;
      const creatures = state.catalog.filter((c) => c.type === 'creature' && c.id !== found.unit.id);
      if (!creatures.length) return false;

      const targetCost = Number(found.unit.cost || 0) + value;
      let candidates = creatures.filter((c) => Number(c.cost) === targetCost);
      if (!candidates.length) {
        candidates = creatures.filter((c) => Number(c.cost) >= targetCost);
      }
      if (!candidates.length) {
        const maxCost = Math.max(...creatures.map((c) => Number(c.cost || 0)));
        candidates = creatures.filter((c) => Number(c.cost) === maxCost);
      }

      const nextBase = randomItem(candidates);
      const nextCard = createCardInstance(nextBase, 'tr');
      const nextUnit = createUnitFromCard(nextCard, found.laneName);
      owner.lanes[found.laneName][found.index] = nextUnit;
      logEvent(state, `${source.name} превращает ${found.unit.name} в ${nextUnit.name} (${nextUnit.attack}/${nextUnit.health}).`);
      return true;
    }

    case 'bounce_and_damage': {
      const found = ctx.targetUid ? findUnitByUid(state, ctx.targetUid) : null;
      if (!found) return false;
      if (ctx.sourceIsAction && found.ownerId !== ownerId && found.unit.shroud) {
        logEvent(state, `${found.unit.name} защищён от вражеских действий.`);
        return false;
      }

      damageUnit(state, found.ownerId, found.laneName, found.unit, value);
      if (found.unit.health <= 0) {
        cleanupDeadUnits(state);
        return true;
      }

      const targetOwner = state.players[found.ownerId];
      targetOwner.lanes[found.laneName].splice(found.index, 1);
      const template = state.catalog.find((c) => c.id === found.unit.id) || found.unit;
      const fresh = createCardInstance(template, 'bnc');
      if (targetOwner.hand.length < HAND_LIMIT) {
        targetOwner.hand.push(fresh);
        logEvent(state, `${found.unit.name} возвращён в руку «${targetOwner.name}».`);
      } else {
        targetOwner.discard.push(fresh);
        logEvent(state, `Рука полна: ${found.unit.name} отправлен в Архив.`);
      }
      return true;
    }

    case 'taunt_lane': {
      if (ctx.unit && !ctx.unit.keywords.includes('guard')) {
        ctx.unit.keywords.push('guard');
      }
      return true;
    }

    case 'resurrect': {
      const targetLane = ctx.laneName || 'containment';
      if (owner.lanes[targetLane].length >= LANE_LIMIT) return false;
      const deadCreatures = owner.discard.filter((c) => c.type === 'creature');
      if (!deadCreatures.length) return false;

      const picked = randomItem(deadCreatures);
      const dIdx = owner.discard.indexOf(picked);
      if (dIdx !== -1) owner.discard.splice(dIdx, 1);

      const template = state.catalog.find((c) => c.id === picked.id) || picked;
      const freshCard = createCardInstance(template, 'res');
      const unit = createUnitFromCard(freshCard, targetLane);
      owner.lanes[targetLane].push(unit);
      logEvent(state, `${source.name} восстанавливает из Архива ${unit.name}.`);
      return true;
    }

    case 'draw_and_ramp_temp': {
      drawCards(state, ownerId, value);
      owner.tempMagicka += value;
      logEvent(state, `${source.name}: +${value} карта и +${value} Энергии на ход.`);
      return true;
    }

    default:
      return false;
  }
}

export function runUnitTriggers(state, ownerId, laneName, unit, triggerName, extraCtx = {}) {
  if (!unit || unit.silenced || state.winner) return;
  const effects = Array.isArray(unit.effects) ? unit.effects : [];
  for (const eff of effects) {
    if (eff.trigger === triggerName) {
      executeEffect(state, ownerId, unit, eff, { laneName, unit, ...extraCtx });
    }
  }
}

export function runSupportTurnEndTriggers(state, ownerId) {
  const owner = state.players[ownerId];
  const remaining = [];

  for (const sup of owner.supports) {
    if (state.winner) {
      remaining.push(sup);
      continue;
    }
    const endEffects = (sup.effects || []).filter((e) => e.trigger === 'on_turn_end');
    if (endEffects.length > 0 && sup.charges > 0) {
      let triggered = false;
      for (const eff of endEffects) {
        const lane = owner.lanes.containment.length < LANE_LIMIT
          ? 'containment'
          : owner.lanes.breach.length < LANE_LIMIT
            ? 'breach'
            : null;
        if (lane && executeEffect(state, ownerId, sup, eff, { laneName: lane })) {
          triggered = true;
        }
      }
      if (triggered) {
        sup.charges -= 1;
      }
    }

    if (sup.charges <= 0) {
      owner.discard.push(sup);
      logEvent(state, `Поддержка ${sup.name} исчерпала заряды и ушла в Архив.`);
    } else {
      remaining.push(sup);
    }
  }
  owner.supports = remaining;
}

export function activateSupport(state, playerId, supportUid, targetCtx = {}) {
  if (state.winner || state.activePlayer !== playerId) return false;
  const player = state.players[playerId];
  const idx = player.supports.findIndex((s) => s.uid === supportUid);
  if (idx === -1) return false;

  const sup = player.supports[idx];
  if (sup.passive || sup.usedThisTurn || sup.charges <= 0) return false;

  const activeEffects = (sup.effects || []).filter((e) => e.trigger === 'on_activate');
  if (!activeEffects.length) return false;

  let succeeded = false;
  for (const eff of activeEffects) {
    if (executeEffect(state, playerId, sup, eff, targetCtx)) {
      succeeded = true;
    }
  }
  if (!succeeded) return false;

  sup.usedThisTurn = true;
  sup.charges -= 1;
  if (sup.charges <= 0) {
    player.supports.splice(idx, 1);
    player.discard.push(sup);
    logEvent(state, `Поддержка ${sup.name} исчерпала заряды и ушла в Архив.`);
  }
  cleanupDeadUnits(state);
  return true;
}
