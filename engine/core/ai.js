// engine/core/ai.js
// Пошаговый тактический ИИ для бота (без обращения к DOM).

import {
  LANE_LIMIT,
  SUPPORT_LIMIT,
  getAvailableEnergy,
  playCard,
  endTurn
} from './state.js';
import {
  canAttackTarget,
  resolveAttack,
  getEffectiveAttack
} from './combat.js';
import {
  activateSupport,
  getSupportTargetMode
} from './effects.js';

const LANES = ['containment', 'breach'];

const HIGH_VALUE_ABILITIES = new Set([
  'scp_682',
  'scp_173',
  'scp_999',
  'scp_3000',
  'scp_049',
  'scp_106',
  'scp_096',
  'scp_2006'
]);

function getAllUnits(player) {
  return [
    ...player.lanes.containment.map((unit) => ({ lane: 'containment', unit })),
    ...player.lanes.breach.map((unit) => ({ lane: 'breach', unit }))
  ];
}

function getLanePower(player, lane) {
  return player.lanes[lane].reduce((sum, u) => sum + getEffectiveAttack(u), 0);
}

function evaluateThreat(unit) {
  const atk = getEffectiveAttack(unit);
  const hp = Math.max(0, Number(unit.health || 0));
  let score = atk * 2.2 + hp * 1.1;

  if (!unit.silenced) {
    if (unit.keywords.includes('lethal')) score += 4.5;
    if (unit.keywords.includes('guard')) score += 3.0;
    if (unit.keywords.includes('drain')) score += 2.5;
    if (unit.keywords.includes('breakthrough')) score += 1.5;
    if (unit.keywords.includes('last_gasp')) score += 1.5;
    if (unit.ward) score += 2.5;
    if (unit.shroud) score += 2.0;

    if (unit.id === 'scp_682') score += 8;
    else if (unit.id === 'scp_173') score += 6;
    else if (unit.id === 'scp_999') score += 5;
    else if (unit.id === 'scp_3000') score += 5;
    else if (unit.id === 'scp_049') score += 4.5;
    else if (unit.id === 'scp_096') score += 4;
    else if (unit.id === 'scp_106') score += 4;
  }

  return score;
}

function evaluateSilenceValue(unit, state) {
  if (unit.silenced || unit.shroud) return 0;
  let score = 0;

  if (HIGH_VALUE_ABILITIES.has(unit.id)) score += 7;
  if (unit.ward) score += 4;
  if (unit.keywords.includes('guard')) score += 4;
  if (unit.keywords.includes('lethal')) score += 4;
  if (unit.keywords.includes('drain')) score += 3;
  if (unit.keywords.includes('last_gasp')) score += 2.5;
  if (unit.keywords.includes('breakthrough')) score += 1.5;

  const base = state.catalog.find((c) => c.id === unit.id);
  if (base && unit.attack > Number(base.attack || 0)) score += 3;

  return score;
}

function pickDamageTarget(state, amount, { isAction = true } = {}) {
  const enemies = getAllUnits(state.players.player).filter(
    ({ unit }) => !(isAction && unit.shroud)
  );
  if (!enemies.length) return null;

  let best = null;
  let bestScore = -Infinity;

  for (const entry of enemies) {
    const { unit } = entry;
    const threat = evaluateThreat(unit);
    let score = threat;

    if (unit.ward) {
      score = threat >= 11 ? threat * 0.5 : -5;
    } else if (unit.health <= amount) {
      score = threat + 10 - (amount - unit.health) * 0.8;
    } else if (unit.id === 'scp_096' || unit.id === 'scp_2006') {
      score -= 8;
    } else {
      score = threat * 0.45;
    }

    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }

  return bestScore > 2 ? best : null;
}

function pickBounceTarget(state, damageValue) {
  const enemies = getAllUnits(state.players.player).filter(({ unit }) => !unit.shroud);
  if (!enemies.length) return null;

  let best = null;
  let bestScore = -Infinity;

  for (const entry of enemies) {
    const { unit } = entry;
    const threat = evaluateThreat(unit);
    let score = threat + Number(unit.cost || 0) * 1.8;
    if (!unit.ward && unit.health <= damageValue) score += 6;
    if (unit.keywords.includes('guard')) score += 3;

    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }

  return bestScore >= 7 ? best : null;
}

function pickBestLaneForCreature(state, card) {
  const bot = state.players.bot;
  const player = state.players.player;
  const freeLanes = LANES.filter((l) => bot.lanes[l].length < LANE_LIMIT);
  if (freeLanes.length === 0) return null;
  if (freeLanes.length === 1) return freeLanes[0];

  let bestLane = freeLanes[0];
  let bestScore = -Infinity;

  for (const lane of freeLanes) {
    const myCount = bot.lanes[lane].length;
    const enemyUnits = player.lanes[lane];
    const enemyPower = getLanePower(player, lane);
    let score = -myCount * 1.2;

    if (card.id === 'scp_173') {
      score += enemyUnits.length === 0 ? 12 : -6;
    }

    if (card.id === 'scp_2521') {
      if (enemyUnits.length > 0) {
        const avgThreat = enemyUnits.reduce((s, u) => s + evaluateThreat(u), 0) / enemyUnits.length;
        score += avgThreat * 1.5;
      } else {
        score -= 10;
      }
    }

    if (card.id === 'scp_2317') {
      const kills = enemyUnits.filter((u) => !u.ward && u.health <= 2).length;
      score += enemyUnits.length * 3 + kills * 5;
    }

    if (card.id === 'scp_3000') {
      const opp = enemyUnits[myCount] || enemyUnits[0];
      if (opp) score += evaluateSilenceValue(opp, state);
    }

    if (card.keywords.includes('guard')) {
      score += enemyPower * 2.2;
      if (lane === 'containment') score += 0.5;
    } else if (lane === 'breach') {
      if (card.keywords.includes('lethal') || Number(card.health || 0) <= 3 || HIGH_VALUE_ABILITIES.has(card.id)) {
        score += 3.5;
      } else {
        score += 1.0;
      }
    }

    if (enemyUnits.some((u) => u.id === 'scp_173' && !u.silenced) && myCount === 0) {
      score += 7;
    }

    if (score > bestScore) {
      bestScore = score;
      bestLane = lane;
    }
  }

  return bestLane;
}

function pickBestItemTarget(state, card) {
  const units = getAllUnits(state.players.bot);
  if (!units.length) return null;

  let best = null;
  let bestScore = -Infinity;

  for (const entry of units) {
    const { lane, unit } = entry;
    let score = evaluateThreat(unit);

    if (!unit.exhausted) {
      score += 7;
      if (canAttackTarget(state, 'bot', lane, unit.uid, 'site')) score += 3;
    }
    if (card.id === 'scp_035' && unit.health <= 1) score -= 3;
    if (card.id === 'scp_5000' && unit.keywords.includes('guard')) score += 3;

    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }

  return best;
}

function findNextSupportAction(state, ctx) {
  const bot = state.players.bot;
  const readySupports = [...bot.supports]
    .filter((s) => !s.passive && !s.usedThisTurn && s.charges > 0 && !ctx.skippedSupports.has(s.uid))
    .sort((a, b) => (a.id === 'scp_294' ? -1 : b.id === 'scp_294' ? 1 : 0));

  for (const sup of readySupports) {
    const mode = getSupportTargetMode(sup);
    if (mode === 'none') {
      return { type: 'activate_support', supportUid: sup.uid, support: sup, targetCtx: {} };
    }
    if (mode === 'friendly_lane') {
      if (sup.id === 'scp_2000' && !bot.discard.some((c) => c.type === 'creature')) continue;
      const freeLanes = LANES.filter((l) => bot.lanes[l].length < LANE_LIMIT);
      if (!freeLanes.length) continue;
      freeLanes.sort((a, b) => getLanePower(state.players.player, b) - getLanePower(state.players.player, a));
      return {
        type: 'activate_support',
        supportUid: sup.uid,
        support: sup,
        targetCtx: { laneName: freeLanes[0] }
      };
    }
    if (mode === 'friendly_creature') {
      const myUnits = getAllUnits(bot);
      if (!myUnits.length) continue;
      myUnits.sort((a, b) => {
        const scoreA = evaluateThreat(a.unit) + (a.unit.rarity === 'unique' ? 6 : 0);
        const scoreB = evaluateThreat(b.unit) + (b.unit.rarity === 'unique' ? 6 : 0);
        return scoreA - scoreB;
      });
      if (evaluateThreat(myUnits[0].unit) <= 10) {
        return {
          type: 'activate_support',
          supportUid: sup.uid,
          support: sup,
          targetCtx: { targetUid: myUnits[0].unit.uid },
          targetUnit: myUnits[0].unit
        };
      }
    }
    if (mode === 'any_creature') {
      const actEff = (sup.effects || []).find((e) => e.trigger === 'on_activate');
      const dmg = Number(actEff?.value || 2);
      const target = pickDamageTarget(state, dmg, { isAction: false });
      if (target) {
        return {
          type: 'activate_support',
          supportUid: sup.uid,
          support: sup,
          targetCtx: { targetUid: target.unit.uid },
          targetUnit: target.unit
        };
      }
    }
  }

  return null;
}

function scoreCardPlayOption(state, card) {
  const bot = state.players.bot;
  const player = state.players.player;

  if (card.type === 'support') {
    if (bot.supports.length >= SUPPORT_LIMIT) return null;
    let priority = Number(card.cost || 0) * 1.6 + 4;
    if (card.id === 'scp_294') priority += 12;
    if (card.id === 'scp_140') priority += 6;
    if (card.id === 'scp_2000' && !bot.discard.some((c) => c.type === 'creature')) {
      priority -= 10;
    }
    return { card, target: {}, targetUnit: null, priority };
  }

  if (card.type === 'creature') {
    const laneName = pickBestLaneForCreature(state, card);
    if (!laneName) return null;
    let priority = Number(card.cost || 0) * 2.1 + 5;
    if (card.keywords.includes('charge')) priority += 3;
    if (card.id === 'scp_085') priority += 4;
    if (card.id === 'scp_2521' && player.lanes[laneName].length === 0) priority -= 8;
    return { card, target: { laneName }, targetUnit: null, priority };
  }

  if (card.type === 'item') {
    const picked = pickBestItemTarget(state, card);
    if (!picked) return null;
    const priority = Number(card.cost || 0) * 1.8 + (!picked.unit.exhausted ? 8 : 3);
    return { card, target: { targetUid: picked.unit.uid }, targetUnit: picked.unit, priority };
  }

  if (card.type === 'action') {
    const playEffects = (card.effects || []).filter((e) => e.trigger === 'on_play');
    const primary = playEffects[0];
    if (!primary) return null;

    if (primary.action === 'silence') {
      const enemies = getAllUnits(player);
      let best = null;
      let bestVal = 0;
      for (const entry of enemies) {
        const val = evaluateSilenceValue(entry.unit, state);
        if (val > bestVal) {
          bestVal = val;
          best = entry;
        }
      }
      const minThreshold = bot.hand.length >= 8 ? 2 : 4;
      if (!best || bestVal < minThreshold) return null;
      return { card, target: { targetUid: best.unit.uid }, targetUnit: best.unit, priority: bestVal + 6 };
    }

    if (primary.action === 'damage') {
      const target = pickDamageTarget(state, Number(primary.value || 2), { isAction: true });
      if (!target) return null;
      const kills = !target.unit.ward && target.unit.health <= Number(primary.value || 2);
      return {
        card,
        target: { targetUid: target.unit.uid },
        targetUnit: target.unit,
        priority: evaluateThreat(target.unit) + (kills ? 9 : 2)
      };
    }

    if (primary.action === 'bounce_and_damage') {
      const target = pickBounceTarget(state, Number(primary.value || 2));
      if (!target) return null;
      return {
        card,
        target: { targetUid: target.unit.uid },
        targetUnit: target.unit,
        priority: evaluateThreat(target.unit) + Number(target.unit.cost || 0) + 4
      };
    }
  }

  return null;
}

function findNextPlayCardAction(state, ctx) {
  const bot = state.players.bot;
  const energy = getAvailableEnergy(bot);
  const candidates = [];

  for (const card of bot.hand) {
    if (ctx.skippedCards.has(card.uid)) continue;
    if (Number(card.cost || 0) > energy) continue;
    const option = scoreCardPlayOption(state, card);
    if (option) candidates.push(option);
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => b.priority - a.priority);
  const chosen = candidates[0];
  return {
    type: 'play_card',
    cardUid: chosen.card.uid,
    card: chosen.card,
    target: chosen.target,
    targetUnit: chosen.targetUnit
  };
}

function getDirectFaceDamage(state) {
  const bot = state.players.bot;
  let total = 0;
  for (const lane of LANES) {
    for (const unit of bot.lanes[lane]) {
      if (canAttackTarget(state, 'bot', lane, unit.uid, 'site')) {
        total += getEffectiveAttack(unit);
      }
    }
  }
  return total;
}

function scoreUnitTrade(attacker, defender, state) {
  const atk = getEffectiveAttack(attacker);
  const def = getEffectiveAttack(defender);
  const atkLethal = !attacker.silenced && attacker.keywords.includes('lethal');
  const defLethal = !defender.silenced && defender.keywords.includes('lethal');

  const atkDmg = defender.ward ? 0 : atk;
  const defDmg = attacker.ward ? 0 : def;

  const defenderDies = !defender.ward && (atkDmg >= defender.health || (atkLethal && atkDmg > 0));
  const attackerDies = !attacker.ward && (defDmg >= attacker.health || (defLethal && defDmg > 0));

  const attackerVal = evaluateThreat(attacker);
  const defenderVal = evaluateThreat(defender);

  let score = 0;

  if (defenderDies && !attackerDies) {
    score = defenderVal * 1.6 + 7 - defDmg * 0.6;
  } else if (defenderDies && attackerDies) {
    score = (defenderVal - attackerVal) * 1.4 + 2.5;
  } else if (!defenderDies && !attackerDies) {
    if (defender.ward) {
      score = defenderVal >= 10 && atk <= 3 ? 6 : -3;
    } else if (defender.id === 'scp_682' && !defender.silenced) {
      score = -12;
    } else if (defender.id === 'scp_096' && !defender.silenced) {
      score = -9;
    } else {
      score = atkDmg * 0.9 - defDmg * 1.3;
    }
  } else {
    if (defender.ward && defenderVal >= 12 && attackerVal <= 5) {
      score = 3;
    } else {
      score = -attackerVal * 1.5 - 6;
    }
  }

  if (!defender.silenced && defender.keywords.includes('guard')) {
    score += 3;
  }

  if (!attacker.silenced && attacker.keywords.includes('drain') && atkDmg > 0 && state.players.bot.hp <= 18) {
    score += atkDmg * 0.9;
  }

  if (!attacker.silenced && attacker.keywords.includes('breakthrough') && defenderDies && atkDmg > defender.health) {
    score += (atkDmg - defender.health) * 1.2;
  }

  return score;
}

function findNextCombatAction(state) {
  const bot = state.players.bot;
  const player = state.players.player;

  // 1. Проверка летала по Зоне игрока
  if (getDirectFaceDamage(state) >= player.hp) {
    for (const lane of LANES) {
      for (const unit of bot.lanes[lane]) {
        if (canAttackTarget(state, 'bot', lane, unit.uid, 'site')) {
          return {
            type: 'attack',
            lane,
            attackerUid: unit.uid,
            attacker: unit,
            targetType: 'site',
            targetUid: null,
            targetUnit: null
          };
        }
      }
    }
  }

  // 2. Лучший размен или удар в лицо
  let bestMove = null;
  let bestScore = 0.5;

  for (const lane of LANES) {
    for (const unit of bot.lanes[lane]) {
      if (unit.exhausted || getEffectiveAttack(unit) <= 0) continue;

      for (const enemy of player.lanes[lane]) {
        if (!canAttackTarget(state, 'bot', lane, unit.uid, 'unit', enemy.uid)) continue;
        const s = scoreUnitTrade(unit, enemy, state);
        if (s > bestScore) {
          bestScore = s;
          bestMove = {
            type: 'attack',
            lane,
            attackerUid: unit.uid,
            attacker: unit,
            targetType: 'unit',
            targetUid: enemy.uid,
            targetUnit: enemy
          };
        }
      }

      if (canAttackTarget(state, 'bot', lane, unit.uid, 'site')) {
        const atk = getEffectiveAttack(unit);
        let faceScore = atk * 1.45 + 2.0;

        if (player.hp <= 12) faceScore += 4;
        if (!unit.silenced && unit.keywords.includes('drain') && bot.hp <= 20) faceScore += atk * 0.8;

        const nextRune = player.runesRemaining[0];
        if (nextRune && player.hp > nextRune && player.hp - atk <= nextRune && atk <= 2) {
          faceScore -= 1.8;
        }

        if (faceScore > bestScore) {
          bestScore = faceScore;
          bestMove = {
            type: 'attack',
            lane,
            attackerUid: unit.uid,
            attacker: unit,
            targetType: 'site',
            targetUid: null,
            targetUnit: null
          };
        }
      }
    }
  }

  return bestMove;
}

export function createBotTurnContext() {
  return {
    phase: 'pre_supports',
    skippedCards: new Set(),
    skippedSupports: new Set(),
    steps: 0
  };
}

export function getNextBotAction(state, ctx) {
  if (state.winner || state.phase !== 'playing' || state.activePlayer !== 'bot') {
    return null;
  }
  if (ctx.steps >= 35) {
    return { type: 'end_turn' };
  }

  while (true) {
    if (ctx.phase === 'pre_supports') {
      const act = findNextSupportAction(state, ctx);
      if (act) return act;
      ctx.phase = 'pre_play';
    } else if (ctx.phase === 'pre_play') {
      const act = findNextPlayCardAction(state, ctx);
      if (act) return act;
      ctx.phase = 'combat';
    } else if (ctx.phase === 'combat') {
      const act = findNextCombatAction(state);
      if (act) return act;
      ctx.phase = 'post_supports';
    } else if (ctx.phase === 'post_supports') {
      const act = findNextSupportAction(state, ctx);
      if (act) return act;
      ctx.phase = 'post_play';
    } else if (ctx.phase === 'post_play') {
      const act = findNextPlayCardAction(state, ctx);
      if (act) return act;
      return { type: 'end_turn' };
    } else {
      return { type: 'end_turn' };
    }
  }
}

export function executeBotAction(state, action, ctx) {
  if (!action || state.winner || state.activePlayer !== 'bot') return false;
  ctx.steps += 1;

  if (action.type === 'activate_support') {
    const ok = activateSupport(state, 'bot', action.supportUid, action.targetCtx || {});
    if (!ok) ctx.skippedSupports.add(action.supportUid);
    return ok;
  }

  if (action.type === 'play_card') {
    const ok = playCard(state, 'bot', action.cardUid, action.target || {});
    if (!ok) {
      ctx.skippedCards.add(action.cardUid);
    } else if (action.card?.type === 'support') {
      // Сразу даём шанс активировать свежевыложенную поддержку (например, SCP-294)
      ctx.phase = ctx.phase === 'post_play' ? 'post_supports' : 'pre_supports';
    }
    return ok;
  }

  if (action.type === 'attack') {
    const ok = resolveAttack(
      state,
      'bot',
      action.lane,
      action.attackerUid,
      action.targetType,
      action.targetUid
    );
    if (!ok) ctx.phase = 'post_supports';
    return ok;
  }

  if (action.type === 'end_turn') {
    endTurn(state);
    return true;
  }

  return false;
}

export function runBotTurn(state) {
  const ctx = createBotTurnContext();
  while (!state.winner && state.phase === 'playing' && state.activePlayer === 'bot') {
    const action = getNextBotAction(state, ctx);
    if (!action) break;
    executeBotAction(state, action, ctx);
    if (action.type === 'end_turn') break;
  }
}
