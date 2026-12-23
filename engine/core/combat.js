// engine/core/combat.js
// Расчёт боя между существами или по Зоне противника.

import { damageSite, logEvent } from './state.js';

export function getEffectiveAttack(unit) {
  return Math.max(0, Number(unit.attack || 0) + Number(unit.tempAttack || 0));
}

export function getLaneGuards(enemyPlayer, laneName) {
  return enemyPlayer.lanes[laneName].filter((u) => !u.silenced && u.keywords.includes('guard'));
}

export function canAttackTarget(state, attackerId, laneName, attackerUid, targetType, targetUid = null) {
  if (state.winner || state.activePlayer !== attackerId) return false;
  const attackerPlayer = state.players[attackerId];
  const enemyPlayer = state.players[attackerId === 'player' ? 'bot' : 'player'];
  const attacker = attackerPlayer.lanes[laneName].find((u) => u.uid === attackerUid);
  if (!attacker || attacker.exhausted || getEffectiveAttack(attacker) <= 0) return false;

  const guards = getLaneGuards(enemyPlayer, laneName);

  if (targetType === 'site') {
    return guards.length === 0;
  }

  const defender = enemyPlayer.lanes[laneName].find((u) => u.uid === targetUid);
  if (!defender || defender.cover) return false;
  if (guards.length > 0 && !defender.keywords.includes('guard')) return false;
  return true;
}

export function resolveAttack(state, attackerId, laneName, attackerUid, targetType, targetUid = null) {
  if (!canAttackTarget(state, attackerId, laneName, attackerUid, targetType, targetUid)) {
    return false;
  }

  const attackerPlayer = state.players[attackerId];
  const enemyPlayer = state.players[attackerId === 'player' ? 'bot' : 'player'];
  const attacker = attackerPlayer.lanes[laneName].find((u) => u.uid === attackerUid);
  const atkPower = getEffectiveAttack(attacker);

  attacker.exhausted = true;

  if (targetType === 'site') {
    logEvent(state, `${attacker.name} атакует Зону «${enemyPlayer.name}» на ${atkPower}.`);
    damageSite(state, enemyPlayer.id, atkPower);
    if (!attacker.silenced && attacker.keywords.includes('drain')) {
      attackerPlayer.hp = Math.min(attackerPlayer.maxHp, attackerPlayer.hp + atkPower);
    }
    return true;
  }

  const defender = enemyPlayer.lanes[laneName].find((u) => u.uid === targetUid);
  const defPower = getEffectiveAttack(defender);

  // 1. Обмен уроном с учётом Якоря реальности (ward)
  let atkDmg = atkPower;
  let defDmg = defPower;

  if (defender.ward) {
    defender.ward = false;
    atkDmg = 0;
    logEvent(state, `Якорь реальности блокирует урон по ${defender.name}.`);
  }
  if (attacker.ward) {
    attacker.ward = false;
    defDmg = 0;
    logEvent(state, `Якорь реальности блокирует ответный урон по ${attacker.name}.`);
  }

  defender.health -= atkDmg;
  attacker.health -= defDmg;

  // 2. Мем-угроза (lethal)
  if (!attacker.silenced && attacker.keywords.includes('lethal') && atkDmg > 0) {
    defender.health = 0;
  }
  if (!defender.silenced && defender.keywords.includes('lethal') && defDmg > 0) {
    attacker.health = 0;
  }

  // 3. Поглощение (drain) и Прорыв (breakthrough)
  if (!attacker.silenced && attacker.keywords.includes('drain') && atkDmg > 0) {
    attackerPlayer.hp = Math.min(attackerPlayer.maxHp, attackerPlayer.hp + atkDmg);
  }
  if (!attacker.silenced && attacker.keywords.includes('breakthrough') && defender.health < 0) {
    const excess = Math.abs(defender.health);
    damageSite(state, enemyPlayer.id, excess);
  }

  // 4. Зачистка погибших
  const deadDefs = enemyPlayer.lanes[laneName].filter((u) => u.health <= 0);
  const deadAtks = attackerPlayer.lanes[laneName].filter((u) => u.health <= 0);

  if (deadDefs.length > 0) {
    enemyPlayer.lanes[laneName] = enemyPlayer.lanes[laneName].filter((u) => u.health > 0);
    enemyPlayer.discard.push(...deadDefs);
  }
  if (deadAtks.length > 0) {
    attackerPlayer.lanes[laneName] = attackerPlayer.lanes[laneName].filter((u) => u.health > 0);
    attackerPlayer.discard.push(...deadAtks);
  }

  logEvent(state, `${attacker.name} сразился с ${defender.name}.`);
  return true;
}
