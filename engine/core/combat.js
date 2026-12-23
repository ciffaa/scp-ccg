// engine/core/combat.js
// Расчёт боя между существами или по Зоне противника.

import { damageSite, logEvent, cleanupDeadUnits } from './state.js';
import { runUnitTriggers } from './effects.js';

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
  if (!defender) return false;

  // Охрана всегда отменяет Укрытие — охранника можно атаковать даже в Зоне прорыва
  const defenderIsGuard = !defender.silenced && defender.keywords.includes('guard');
  if (defender.cover && !defenderIsGuard) return false;
  if (guards.length > 0 && !defenderIsGuard) return false;
  return true;
}

export function resolveAttack(state, attackerId, laneName, attackerUid, targetType, targetUid = null) {
  if (!canAttackTarget(state, attackerId, laneName, attackerUid, targetType, targetUid)) {
    return false;
  }

  const attackerPlayer = state.players[attackerId];
  const enemyId = attackerId === 'player' ? 'bot' : 'player';
  const enemyPlayer = state.players[enemyId];
  const attacker = attackerPlayer.lanes[laneName].find((u) => u.uid === attackerUid);
  const atkPower = getEffectiveAttack(attacker);

  attacker.exhausted = true;
  attacker.cover = false;

  if (targetType === 'site') {
    logEvent(state, `${attacker.name} атакует Зону «${enemyPlayer.name}» на ${atkPower}.`);
    damageSite(state, enemyId, atkPower);
    if (!attacker.silenced && attacker.keywords.includes('drain')) {
      attackerPlayer.hp = Math.min(attackerPlayer.maxHp, attackerPlayer.hp + atkPower);
    }
    if (!state.winner && attackerPlayer.lanes[laneName].includes(attacker)) {
      runUnitTriggers(state, attackerId, laneName, attacker, 'on_attack');
    }
    cleanupDeadUnits(state);
    return true;
  }

  const defender = enemyPlayer.lanes[laneName].find((u) => u.uid === targetUid);
  const defPower = getEffectiveAttack(defender);

  let atkDmg = atkPower;
  let defDmg = defPower;

  if (defender.ward && atkDmg > 0) {
    defender.ward = false;
    atkDmg = 0;
    logEvent(state, `Якорь реальности блокирует урон по ${defender.name}.`);
  }
  if (attacker.ward && defDmg > 0) {
    attacker.ward = false;
    defDmg = 0;
    logEvent(state, `Якорь реальности блокирует ответный урон по ${attacker.name}.`);
  }

  defender.health -= atkDmg;
  attacker.health -= defDmg;

  if (!attacker.silenced && attacker.keywords.includes('lethal') && atkDmg > 0) {
    defender.health = 0;
  }
  if (!defender.silenced && defender.keywords.includes('lethal') && defDmg > 0) {
    attacker.health = 0;
  }

  if (!attacker.silenced && attacker.keywords.includes('drain') && atkDmg > 0) {
    attackerPlayer.hp = Math.min(attackerPlayer.maxHp, attackerPlayer.hp + atkDmg);
  }
  if (!attacker.silenced && attacker.keywords.includes('breakthrough') && defender.health < 0) {
    damageSite(state, enemyId, Math.abs(defender.health));
  }

  logEvent(state, `${attacker.name} сразился с ${defender.name}.`);

  if (defender.health > 0 && atkDmg > 0 && !defender.silenced) {
    runUnitTriggers(state, enemyId, laneName, defender, 'on_damage_taken');
  }
  if (attacker.health > 0 && defDmg > 0 && !attacker.silenced) {
    runUnitTriggers(state, attackerId, laneName, attacker, 'on_damage_taken');
  }

  cleanupDeadUnits(state);

  if (!state.winner && attackerPlayer.lanes[laneName].includes(attacker)) {
    runUnitTriggers(state, attackerId, laneName, attacker, 'on_attack');
  }
  return true;
}
