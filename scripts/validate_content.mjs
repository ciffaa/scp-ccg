// scripts/validate_content.mjs
// Автовалидатор /content по стандарту RULES.md (Node.js без зависимостей).

import { readFile } from 'node:fs/promises';
import path from 'node:path';

const STRICT_RELEASE = ['1', 'true', 'yes', 'on'].includes(
  String(process.env.STRICT_RELEASE || '').trim().toLowerCase()
);

const VALID_TYPES = new Set(['creature', 'action', 'item', 'support']);
const VALID_RARITIES = new Set(['common', 'unique']);
const VALID_ATTRIBUTES = new Set(['keter', 'science', 'foundation', 'euclid', 'safe']);
const VALID_KEYWORDS = new Set([
  'guard', 'lethal', 'ward', 'silence', 'breakthrough',
  'drain', 'protocol', 'charge', 'last_gasp', 'cover'
]);

const errors = [];
const warnings = [];

function fail(msg) {
  errors.push(msg);
}

function warn(msg) {
  if (STRICT_RELEASE) {
    errors.push(`[STRICT] ${msg}`);
  } else {
    warnings.push(msg);
  }
}

async function readJson(relPath) {
  const full = path.resolve(relPath);
  const raw = await readFile(full, 'utf8');
  return JSON.parse(raw);
}

async function validateLicenseFile() {
  try {
    const text = await readFile(path.resolve('content/LICENSE-CONTENT.txt'), 'utf8');
    if (!text.includes('CC BY-SA 3.0')) {
      fail('content/LICENSE-CONTENT.txt должен явно упоминать лицензию "CC BY-SA 3.0".');
    }
    if (text.trim().length < 150) {
      warn('content/LICENSE-CONTENT.txt выглядит слишком коротким — проверьте полноту текста.');
    }
  } catch {
    fail('Отсутствует обязательный файл content/LICENSE-CONTENT.txt.');
  }
}

function validateCards(cards) {
  if (!Array.isArray(cards) || cards.length === 0) {
    fail('content/data/cards.json должен быть непустым JSON-массивом.');
    return new Map();
  }

  const byId = new Map();

  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    const tag = `cards[${i}] (${c?.id || 'no-id'})`;

    if (!c || typeof c !== 'object') {
      fail(`${tag}: элемент не является объектом.`);
      continue;
    }

    if (!c.id || typeof c.id !== 'string' || !/^[a-z0-9_]+$/.test(c.id)) {
      fail(`${tag}: некорректный id (разрешены только a-z, 0-9 и _).`);
    } else if (byId.has(c.id)) {
      fail(`${tag}: дубликат id "${c.id}".`);
    } else {
      byId.set(c.id, c);
    }

    if (c.schemaVersion !== 1) {
      fail(`${tag}: schemaVersion должен быть равен 1.`);
    }
    if (!c.name || typeof c.name !== 'string') {
      fail(`${tag}: отсутствует название name.`);
    }
    if (!VALID_TYPES.has(c.type)) {
      fail(`${tag}: недопустимый type "${c.type}".`);
    }
    if (!VALID_RARITIES.has(c.rarity)) {
      fail(`${tag}: недопустимый rarity "${c.rarity}".`);
    }
    if (!Number.isInteger(c.cost) || c.cost < 0 || c.cost > 20) {
      fail(`${tag}: cost должен быть целым числом от 0 до 20.`);
    }

    if (c.type === 'creature') {
      if (!Number.isInteger(c.attack) || c.attack < 0) {
        fail(`${tag}: у существа attack должен быть целым числом >= 0.`);
      }
      if (!Number.isInteger(c.health) || c.health < 1) {
        fail(`${tag}: у существа health должен быть >= 1.`);
      }
    }

    if (!Array.isArray(c.attributes)) {
      fail(`${tag}: attributes должен быть массивом.`);
    } else {
      for (const attr of c.attributes) {
        if (!VALID_ATTRIBUTES.has(attr)) {
          fail(`${tag}: неизвестный атрибут "${attr}".`);
        }
      }
    }

    if (!Array.isArray(c.keywords)) {
      fail(`${tag}: keywords должен быть массивом.`);
    } else {
      for (const kw of c.keywords) {
        if (!VALID_KEYWORDS.has(kw)) {
          fail(`${tag}: неизвестное ключевое слово "${kw}".`);
        }
      }
    }

    // Проверка лицензии и атрибуции (RULES.md п. 1.2)
    const a = c.attribution;
    if (!a || typeof a !== 'object') {
      fail(`${tag}: отсутствует блок attribution.`);
    } else {
      if (!a.scpNumber || typeof a.scpNumber !== 'string') {
        fail(`${tag}: отсутствует attribution.scpNumber.`);
      }
      if (!a.originalAuthor || typeof a.originalAuthor !== 'string' || !a.originalAuthor.trim()) {
        fail(`${tag}: отсутствует attribution.originalAuthor.`);
      } else if (/unknown\s+author/i.test(a.originalAuthor)) {
        fail(`${tag}: автор указан как "Unknown Author" — проверьте лицензионный бокс на вики.`);
      }
      if (!a.sourceUrl || typeof a.sourceUrl !== 'string' || !/^https:\/\/.+/i.test(a.sourceUrl)) {
        fail(`${tag}: attribution.sourceUrl должен быть валидной https:// ссылкой.`);
      }
      if (a.license !== 'CC BY-SA 3.0') {
        fail(`${tag}: attribution.license должен быть "CC BY-SA 3.0".`);
      }
      if (a.verified !== true) {
        warn(`${tag}: attribution.verified не равен true.`);
      }
      if (a.translator && !a.translationUrl) {
        warn(`${tag}: указан translator, но отсутствует translationUrl.`);
      }
    }

    // Проверка арта и ограничения SCP-173 (RULES.md п. 1.4)
    const art = c.art;
    if (!art || typeof art !== 'object') {
      fail(`${tag}: отсутствует блок art.`);
    } else {
      if (art.license !== 'CC BY-SA 3.0') {
        fail(`${tag}: art.license должен быть "CC BY-SA 3.0".`);
      }
      if (c.id === 'scp_173' && art.originalDesignSafe !== true) {
        warn(`${tag}: для SCP-173 стоит originalDesignSafe: false — перед релизом добавьте авторский редизайн (запрещён образ статуи Идзуми Като).`);
      } else if (art.originalDesignSafe !== true) {
        fail(`${tag}: art.originalDesignSafe должен быть true.`);
      }
      if (!art.author || art.author === 'TBD') {
        warn(`${tag}: не указан автор арта (art.author = "TBD").`);
      }
    }
  }

  return byId;
}

function validateDecks(decks, cardsById) {
  if (!Array.isArray(decks) || decks.length === 0) {
    fail('content/data/decks.json должен быть непустым JSON-массивом.');
    return;
  }

  const deckIds = new Set();

  for (let i = 0; i < decks.length; i++) {
    const d = decks[i];
    const tag = `decks[${i}] (${d?.id || 'no-id'})`;

    if (!d?.id || typeof d.id !== 'string') {
      fail(`${tag}: отсутствует id колоды.`);
    } else if (deckIds.has(d.id)) {
      fail(`${tag}: дубликат id колоды "${d.id}".`);
    } else {
      deckIds.add(d.id);
    }

    if (!Array.isArray(d.attributes) || d.attributes.length < 1 || d.attributes.length > 2) {
      fail(`${tag}: колода должна содержать 1 или 2 атрибута (по RULES.md п. 3.4).`);
    } else {
      for (const attr of d.attributes) {
        if (!VALID_ATTRIBUTES.has(attr)) {
          fail(`${tag}: неизвестный атрибут колоды "${attr}".`);
        }
      }
    }

    const allowedAttrs = new Set(d.attributes || []);
    const seenInDeck = new Map();
    let totalCards = 0;

    if (!Array.isArray(d.cards) || d.cards.length === 0) {
      fail(`${tag}: список карт пуст.`);
      continue;
    }

    for (const entry of d.cards) {
      const card = cardsById.get(entry?.id);
      if (!card) {
        fail(`${tag}: карта "${entry?.id}" не найдена в cards.json.`);
        continue;
      }

      const count = Number(entry.count);
      if (!Number.isInteger(count) || count < 1) {
        fail(`${tag}: некорректное количество копий для "${entry.id}".`);
        continue;
      }

      const prev = seenInDeck.get(card.id) || 0;
      const sum = prev + count;
      seenInDeck.set(card.id, sum);
      totalCards += count;

      const maxCopies = card.rarity === 'unique' ? 1 : 3;
      if (sum > maxCopies) {
        fail(`${tag}: превышен лимит копий для "${card.id}" (${sum} при максимуме ${maxCopies}).`);
      }

      const cardAttrs = Array.isArray(card.attributes) ? card.attributes : [];
      if (cardAttrs.length > 0 && !cardAttrs.every((a) => allowedAttrs.has(a))) {
        fail(`${tag}: карта "${card.id}" (${cardAttrs.join(',')}) не подходит по цвету колоде (${[...allowedAttrs].join(',')}).`);
      }
    }

    if (totalCards !== 30 && totalCards !== 50) {
      fail(`${tag}: в колоде ${totalCards} карт (по стандарту RULES.md нужно ровно 30 для MVP или 50 для полной версии).`);
    }
  }
}

async function main() {
  console.log(`Проверка /content (режим STRICT_RELEASE=${STRICT_RELEASE})...`);
  await validateLicenseFile();

  let cards = [];
  let decks = [];
  try {
    cards = await readJson('content/data/cards.json');
  } catch (err) {
    fail(`Ошибка чтения content/data/cards.json: ${err.message}`);
  }
  try {
    decks = await readJson('content/data/decks.json');
  } catch (err) {
    fail(`Ошибка чтения content/data/decks.json: ${err.message}`);
  }

  const cardsById = validateCards(cards);
  validateDecks(decks, cardsById);

  console.log(`Проверено карт: ${cardsById.size}, колод: ${Array.isArray(decks) ? decks.length : 0}.`);

  if (warnings.length > 0) {
    console.log(`\nПредупреждения (${warnings.length}):`);
    for (const w of warnings) console.log(`  ⚠ ${w}`);
  }

  if (errors.length > 0) {
    console.error(`\nКритические ошибки (${errors.length}):`);
    for (const e of errors) console.error(`  ✖ ${e}`);
    process.exit(1);
  }

  console.log('\n✔ Валидация /content пройдена успешно!');
}

main().catch((err) => {
  console.error('Сбой валидатора:', err);
  process.exit(1);
});
