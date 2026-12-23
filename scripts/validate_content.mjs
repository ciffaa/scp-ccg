// scripts/validate_content.mjs
// Автоматическая проверка content/data/cards.json и content/data/decks.json.

import { readFile } from 'node:fs/promises';
import path from 'node:path';

const ALLOWED_TYPES = new Set(['creature', 'action', 'item', 'support']);
const ALLOWED_RARITIES = new Set(['common', 'unique']);
const ALLOWED_ATTRIBUTES = new Set(['keter', 'science', 'foundation', 'euclid', 'safe']);
const DECK_MIN_CARDS = 30;
const DECK_MAX_ATTRIBUTES = 2;

const errors = [];
const warnings = [];

function fail(msg) {
  errors.push(msg);
}

function warn(msg) {
  warnings.push(msg);
}

async function readJson(relPath) {
  const full = path.resolve(relPath);
  const raw = await readFile(full, 'utf8');
  return JSON.parse(raw);
}

async function main() {
  let cards;
  let decks;

  try {
    cards = await readJson('content/data/cards.json');
  } catch (err) {
    fail(`Не удалось прочитать/разобрать content/data/cards.json: ${err.message}`);
  }

  try {
    decks = await readJson('content/data/decks.json');
  } catch (err) {
    fail(`Не удалось прочитать/разобрать content/data/decks.json: ${err.message}`);
  }

  const cardsById = new Map();

  if (Array.isArray(cards)) {
    if (cards.length === 0) {
      fail('cards.json пустой.');
    }

    cards.forEach((card, i) => {
      const label = `cards[${i}] (${card?.id || 'без id'})`;

      if (!card || typeof card !== 'object') {
        fail(`${label}: запись должна быть объектом.`);
        return;
      }

      if (!card.id || typeof card.id !== 'string' || !/^[a-z0-9_]+$/.test(card.id)) {
        fail(`${label}: некорректный id (нужны только строчные латинские буквы, цифры и _).`);
      } else if (cardsById.has(card.id)) {
        fail(`${label}: дублирующийся id "${card.id}".`);
      } else {
        cardsById.set(card.id, card);
      }

      if (!card.name || typeof card.name !== 'string') {
        fail(`${label}: отсутствует name.`);
      }

      if (!ALLOWED_TYPES.has(card.type)) {
        fail(`${label}: неизвестный type "${card.type}".`);
      }

      if (!ALLOWED_RARITIES.has(card.rarity)) {
        fail(`${label}: неизвестная rarity "${card.rarity}".`);
      }

      if (!Number.isInteger(card.cost) || card.cost < 0 || card.cost > 20) {
        fail(`${label}: cost должен быть целым числом от 0 до 20.`);
      }

      if (!Array.isArray(card.attributes) || card.attributes.length === 0) {
        fail(`${label}: attributes должен быть непустым массивом.`);
      } else {
        for (const attr of card.attributes) {
          if (!ALLOWED_ATTRIBUTES.has(attr)) {
            fail(`${label}: неизвестный атрибут "${attr}".`);
          }
        }
      }

      if (card.type === 'creature') {
        if (!Number.isInteger(card.attack) || card.attack < 0) {
          fail(`${label}: у существа attack должен быть целым >= 0.`);
        }
        if (!Number.isInteger(card.health) || card.health < 1) {
          fail(`${label}: у существа health должен быть целым >= 1.`);
        }
      }

      // Проверка атрибуции CC BY-SA 3.0
      const attr = card.attribution;
      if (!attr || typeof attr !== 'object') {
        fail(`${label}: отсутствует блок attribution.`);
      } else {
        if (!attr.originalAuthor || typeof attr.originalAuthor !== 'string') {
          fail(`${label}: отсутствует attribution.originalAuthor.`);
        } else if (attr.originalAuthor === 'Unknown Author') {
          warn(`${label}: автор указан как "Unknown Author" — проверь лицензионный бокс перед релизом.`);
        }

        if (!attr.sourceUrl || !/^https?:\/\/.+/.test(attr.sourceUrl)) {
          fail(`${label}: некорректный attribution.sourceUrl.`);
        }

        if (attr.license !== 'CC BY-SA 3.0') {
          fail(`${label}: attribution.license должен быть "CC BY-SA 3.0".`);
        }

        if (attr.verified !== true) {
          warn(`${label}: attribution.verified !== true.`);
        }
      }

      // Проверка безопасности арта (особенно SCP-173)
      const art = card.art;
      if (!art || typeof art !== 'object') {
        fail(`${label}: отсутствует блок art.`);
      } else {
        if (art.license !== 'CC BY-SA 3.0') {
          fail(`${label}: art.license должен быть "CC BY-SA 3.0".`);
        }

        if (card.id === 'scp_173') {
          if (/wikidot|wdfiles|untitled.?2004|kato/i.test(String(art.file || ''))) {
            fail(`${label}: ЗАПРЕЩЕНО ссылаться на оригинальную статую SCP-173.`);
          }
          if (art.originalDesignSafe !== true) {
            if (art.author === 'TBD') {
              warn(`${label}: для SCP-173 пока стоит заглушка (originalDesignSafe: false). Перед релизом добавь собственный редизайн.`);
            } else {
              fail(`${label}: арт SCP-173 заполнен, но originalDesignSafe !== true.`);
            }
          }
        }
      }
    });
  } else if (cards !== undefined) {
    fail('cards.json должен быть массивом.');
  }

  // Проверка decks.json
  if (Array.isArray(decks)) {
    const deckIds = new Set();

    decks.forEach((deck, i) => {
      const label = `decks[${i}] (${deck?.id || 'без id'})`;

      if (!deck?.id || deckIds.has(deck.id)) {
        fail(`${label}: отсутствует или дублируется id колоды.`);
      } else {
        deckIds.add(deck.id);
      }

      if (!Array.isArray(deck.attributes) || deck.attributes.length === 0 || deck.attributes.length > DECK_MAX_ATTRIBUTES) {
        fail(`${label}: колода должна содержать от 1 до ${DECK_MAX_ATTRIBUTES} атрибутов.`);
      }
      const allowedDeckAttrs = new Set(deck.attributes || []);

      let totalCards = 0;
      const seenInDeck = new Set();

      for (const entry of deck.cards || []) {
        const card = cardsById.get(entry.id);
        if (!card) {
          fail(`${label}: карта "${entry.id}" не найдена в cards.json.`);
          continue;
        }
        if (seenInDeck.has(entry.id)) {
          fail(`${label}: карта "${entry.id}" указана в колоде дважды.`);
        }
        seenInDeck.add(entry.id);

        const count = Number(entry.count);
        const maxCopies = card.rarity === 'unique' ? 1 : 3;
        if (!Number.isInteger(count) || count < 1 || count > maxCopies) {
          fail(`${label}: карта "${entry.id}" (${card.rarity}) имеет count=${count}, допустимо 1..${maxCopies}.`);
        }

        const matchesAttr = card.attributes.some((a) => allowedDeckAttrs.has(a));
        if (!matchesAttr) {
          fail(`${label}: карта "${entry.id}" (${card.attributes.join(',')}) не подходит под атрибуты колоды (${deck.attributes.join(',')}).`);
        }

        totalCards += count;
      }

      if (totalCards < DECK_MIN_CARDS) {
        fail(`${label}: в колоде ${totalCards} карт, минимум — ${DECK_MIN_CARDS}.`);
      }
    });
  } else if (decks !== undefined) {
    fail('decks.json должен быть массивом.');
  }

  console.log(`Проверено карт: ${cardsById.size}, колод: ${Array.isArray(decks) ? decks.length : 0}.`);

  if (warnings.length > 0) {
    console.log('\nПредупреждения:');
    warnings.forEach((w) => console.warn(`  [WARN] ${w}`));
  }

  if (errors.length > 0) {
    console.error('\nОшибки валидации:');
    errors.forEach((e) => console.error(`  [ERR] ${e}`));
    process.exit(1);
  }

  console.log('\nВалидация пройдена успешно!');
}

main();
