// scripts/fetch_scp.mjs
// Выгружает популярные объекты SCP через Crom GraphQL API в content/data/scp_raw.json.
// Внешние зависимости не требуются (Node.js с встроенным fetch).

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ENDPOINT = 'https://api.crom.avn.sh/graphql';

// Настройки из переменных окружения (передаются из GitHub Actions)
const RAW_WIKI_URL = (process.env.WIKI_URL || 'http://scp-wiki.wikidot.com').trim();
const WIKI_URL = normalizeCromWikiUrl(RAW_WIKI_URL);
const TAG = (process.env.TAG || 'scp').trim();
const MIN_RATING = parseIntSafe(process.env.MIN_RATING, 200, -1000, 100000);
const LIMIT = parseIntSafe(process.env.LIMIT, 50, 1, 500);
const EXCLUDE_JOKES = parseBool(process.env.EXCLUDE_JOKES, true);
const ONLY_SCP_NUMBERS = parseBool(process.env.ONLY_SCP_NUMBERS, true);
const OUT_PATH = (process.env.OUT_PATH || 'content/data/scp_raw.json').trim();
const MAX_REQUESTS = 20; // Защита от случайного перерасхода квоты Crom

const EXCLUDED_UTILITY_TAGS = new Set(['hub', 'guide', 'essay', 'component', 'theme']);
const GAMEPLAY_TAGS = new Set([
  'safe', 'euclid', 'keter', 'thaumiel', 'apollyon', 'archon', 'neutralized',
  'memetic', 'cognitohazard', 'infohazard', 'antimemetic',
  'humanoid', 'autonomous', 'sentient', 'sapient', 'biological', 'mechanical',
  'reality-bending', 'extradimensional', 'temporal', 'telepathic', 'contagion',
  'indestructible', 'computer', 'electronic', 'vehicle', 'building', 'location',
  'weapon', 'sculpture', 'acoustic', 'visual', 'meta', 'narrative'
]);

function parseIntSafe(value, fallback, min, max) {
  const num = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function parseBool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function normalizeCromWikiUrl(input) {
  // Crom хранит URL статей с префиксом http://
  const withoutTrailingSlash = input.replace(/\/+$/, '');
  return withoutTrailingSlash.replace(/^https:\/\//i, 'http://');
}

function toHttpsUrl(url) {
  return String(url || '').replace(/^http:\/\//i, 'https://');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function cromRequest(query, variables = {}, attempt = 1) {
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'accept': 'application/json',
      'user-agent': 'scp-ccg-raw-fetcher/1.0 (CC BY-SA 3.0)'
    },
    body: JSON.stringify({ query, variables })
  });

  const remaining = response.headers.get('x-ratelimit-remaining');
  if (remaining !== null) {
    console.log(`[Crom] Остаток квоты (x-ratelimit-remaining): ${remaining}`);
  }

  if ((response.status === 429 || response.status >= 500) && attempt <= 4) {
    const retryAfterSec = Number(response.headers.get('retry-after'));
    const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
      ? retryAfterSec * 1000
      : 1000 * (2 ** (attempt - 1));
    console.warn(`[Crom] HTTP ${response.status}, повтор #${attempt} через ${waitMs} мс...`);
    await sleep(waitMs);
    return cromRequest(query, variables, attempt + 1);
  }

  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Crom вернул не-JSON (HTTP ${response.status}): ${text.slice(0, 300)}`);
  }

  if (!response.ok) {
    throw new Error(`Ошибка HTTP ${response.status} от Crom: ${JSON.stringify(json).slice(0, 500)}`);
  }

  if (Array.isArray(json.errors) && json.errors.length > 0) {
    const err = new Error(`GraphQL ошибка Crom: ${json.errors.map((e) => e.message).join(' | ')}`);
    err.graphqlErrors = json.errors;
    throw err;
  }

  return json.data;
}

// --- Утилиты GraphQL-интроспекции ---

const TYPE_REF_FRAGMENT = `
  kind
  name
  ofType {
    kind
    name
    ofType {
      kind
      name
      ofType {
        kind
        name
      }
    }
  }
`;

function unwrapTypeName(typeObj) {
  let cur = typeObj;
  while (cur && !cur.name) {
    cur = cur.ofType;
  }
  return cur?.name || null;
}

function isListType(typeObj) {
  let cur = typeObj;
  while (cur) {
    if (cur.kind === 'LIST') return true;
    cur = cur.ofType;
  }
  return false;
}

function formatTypeRef(typeObj) {
  if (!typeObj) return 'String';
  if (typeObj.kind === 'NON_NULL') return `${formatTypeRef(typeObj.ofType)}!`;
  if (typeObj.kind === 'LIST') return `[${formatTypeRef(typeObj.ofType)}]`;
  return typeObj.name;
}

async function getTypeInfo(typeName) {
  if (!typeName) return null;
  const query = `
    query InspectType($name: String!) {
      __type(name: $name) {
        name
        kind
        fields {
          name
          args {
            name
            type { ${TYPE_REF_FRAGMENT} }
          }
          type { ${TYPE_REF_FRAGMENT} }
        }
        inputFields {
          name
          type { ${TYPE_REF_FRAGMENT} }
        }
        enumValues {
          name
        }
      }
    }
  `;
  const data = await cromRequest(query, { name: typeName });
  return data?.__type || null;
}

async function buildDynamicPlan() {
  const queryTypeData = await cromRequest(`
    query InspectQueryPages {
      __schema {
        queryType {
          fields {
            name
            args {
              name
              type { ${TYPE_REF_FRAGMENT} }
            }
            type { ${TYPE_REF_FRAGMENT} }
          }
        }
      }
    }
  `);

  const pagesField = queryTypeData?.__schema?.queryType?.fields?.find((f) => f.name === 'pages');
  if (!pagesField) {
    throw new Error('Поле Query.pages не найдено в схеме Crom.');
  }

  const argMap = new Map(pagesField.args.map((a) => [a.name, a]));
  const filterArg = argMap.get('filter');
  const sortArg = argMap.get('sort');
  const firstArg = argMap.get('first');
  const afterArg = argMap.get('after');

  // 1. Строим фильтр по доступным полям живой схемы
  const filter = {};
  let serverFilteredRating = false;
  if (filterArg) {
    const filterType = await getTypeInfo(unwrapTypeName(filterArg.type));
    const filterFields = new Map((filterType?.inputFields || []).map((f) => [f.name, f]));

    if (filterFields.has('url')) {
      const urlFilterType = await getTypeInfo(unwrapTypeName(filterFields.get('url').type));
      const urlOps = new Set((urlFilterType?.inputFields || []).map((f) => f.name));
      if (urlOps.has('startsWith')) {
        filter.url = { startsWith: WIKI_URL };
      }
    }

    // В разных версиях/клиентах встречается либо onWikidotPage, либо wikidotInfo
    const pageFilterKey = filterFields.has('onWikidotPage')
      ? 'onWikidotPage'
      : filterFields.has('wikidotInfo')
        ? 'wikidotInfo'
        : null;

    if (pageFilterKey) {
      const subType = await getTypeInfo(unwrapTypeName(filterFields.get(pageFilterKey).type));
      const subFields = new Map((subType?.inputFields || []).map((f) => [f.name, f]));
      const subFilter = {};

      if (TAG && subFields.has('tags')) {
        const tagFilterType = await getTypeInfo(unwrapTypeName(subFields.get('tags').type));
        const tagOps = new Map((tagFilterType?.inputFields || []).map((f) => [f.name, f]));
        if (tagOps.has('eq')) {
          subFilter.tags = { eq: isListType(tagOps.get('eq').type) ? [TAG] : TAG };
        } else if (tagOps.has('anyOf')) {
          subFilter.tags = { anyOf: [TAG] };
        }
      }

      if (subFields.has('category')) {
        const catFilterType = await getTypeInfo(unwrapTypeName(subFields.get('category').type));
        const catOps = new Map((catFilterType?.inputFields || []).map((f) => [f.name, f]));
        if (catOps.has('eq')) {
          subFilter.category = { eq: '_default' };
        }
      }

      if (subFields.has('rating')) {
        const ratingFilterType = await getTypeInfo(unwrapTypeName(subFields.get('rating').type));
        const ratingOps = new Map((ratingFilterType?.inputFields || []).map((f) => [f.name, f]));
        if (ratingOps.has('gte')) {
          subFilter.rating = { gte: MIN_RATING };
          serverFilteredRating = true;
        }
      }

      if (subFields.has('isPrivate')) {
        const privField = subFields.get('isPrivate');
        if (privField.type?.kind === 'SCALAR' || privField.type?.ofType?.kind === 'SCALAR') {
          subFilter.isPrivate = false;
        } else {
          const privType = await getTypeInfo(unwrapTypeName(privField.type));
          const privOps = new Set((privType?.inputFields || []).map((f) => f.name));
          if (privOps.has('eq')) subFilter.isPrivate = { eq: false };
        }
      }

      if (Object.keys(subFilter).length > 0) {
        filter[pageFilterKey] = subFilter;
      }
    }
  }

  // 2. Строим сортировку по рейтингу (если поле sort есть в схеме)
  let sortValue = undefined;
  let sortMode = 'client_only';
  if (sortArg) {
    const sortType = await getTypeInfo(unwrapTypeName(sortArg.type));
    const sortFields = new Map((sortType?.inputFields || []).map((f) => [f.name, f]));
    if (sortFields.has('key')) {
      const keyEnum = await getTypeInfo(unwrapTypeName(sortFields.get('key').type));
      const enumNames = (keyEnum?.enumValues || []).map((e) => e.name);
      const ratingKey = enumNames.find((n) => n === 'RATING')
        || enumNames.find((n) => n.toUpperCase().includes('RATING'));

      if (ratingKey) {
        const sortObj = { key: ratingKey };
        if (sortFields.has('order')) {
          const orderEnum = await getTypeInfo(unwrapTypeName(sortFields.get('order').type));
          const orderNames = (orderEnum?.enumValues || []).map((e) => e.name);
          const descOrder = orderNames.find((n) => n === 'DESC')
            || orderNames.find((n) => n.toUpperCase().includes('DESC'));
          if (descOrder) sortObj.order = descOrder;
        }
        sortValue = isListType(sortArg.type) ? [sortObj] : sortObj;
        sortMode = `server:${ratingKey}`;
      }
    }
  }

  // 3. Строим выборку полей node (без source — экономим квоту)
  const connType = await getTypeInfo(unwrapTypeName(pagesField.type));
  const edgesField = connType?.fields?.find((f) => f.name === 'edges');
  const edgeType = await getTypeInfo(unwrapTypeName(edgesField?.type));
  const nodeField = edgeType?.fields?.find((f) => f.name === 'node');
  const nodeType = await getTypeInfo(unwrapTypeName(nodeField?.type));
  const nodeFields = new Map((nodeType?.fields || []).map((f) => [f.name, f]));

  const selectionParts = [];
  if (nodeFields.has('url')) selectionParts.push('url');

  if (nodeFields.has('wikidotInfo')) {
    const infoType = await getTypeInfo(unwrapTypeName(nodeFields.get('wikidotInfo').type));
    const infoFieldMap = new Map((infoType?.fields || []).map((f) => [f.name, f]));
    const wanted = ['title', 'rating', 'category', 'createdAt', 'tags', 'thumbnailUrl'];
    const infoSel = wanted.filter((name) => infoFieldMap.has(name));

    if (infoFieldMap.has('createdBy')) {
      const userType = await getTypeInfo(unwrapTypeName(infoFieldMap.get('createdBy').type));
      const userFields = (userType?.fields || []).map((f) => f.name);
      const userSel = ['name', 'displayName'].filter((n) => userFields.includes(n));
      if (userSel.length > 0) infoSel.push(`createdBy { ${userSel.join(' ')} }`);
    }

    if (infoSel.length > 0) {
      selectionParts.push(`wikidotInfo { ${infoSel.join(' ')} }`);
    }
  }

  if (nodeFields.has('alternateTitles')) {
    const altType = await getTypeInfo(unwrapTypeName(nodeFields.get('alternateTitles').type));
    const altFields = (altType?.fields || []).map((f) => f.name);
    if (altFields.includes('title')) {
      selectionParts.push('alternateTitles { title }');
    }
  }

  if (nodeFields.has('attributions')) {
    const attrType = await getTypeInfo(unwrapTypeName(nodeFields.get('attributions').type));
    const attrFieldMap = new Map((attrType?.fields || []).map((f) => [f.name, f]));
    const attrSel = [];
    if (attrFieldMap.has('type')) attrSel.push('type');
    if (attrFieldMap.has('user')) {
      const userType = await getTypeInfo(unwrapTypeName(attrFieldMap.get('user').type));
      const userFields = (userType?.fields || []).map((f) => f.name);
      const userSel = ['name', 'displayName'].filter((n) => userFields.includes(n));
      if (userSel.length > 0) attrSel.push(`user { ${userSel.join(' ')} }`);
    }
    if (attrSel.length > 0) {
      selectionParts.push(`attributions { ${attrSel.join(' ')} }`);
    }
  }

  const varDefs = [];
  const callArgs = [];
  const baseVariables = {};

  if (filterArg && Object.keys(filter).length > 0) {
    varDefs.push(`$filter: ${formatTypeRef(filterArg.type)}`);
    callArgs.push('filter: $filter');
    baseVariables.filter = filter;
  }
  if (sortArg && sortValue !== undefined) {
    varDefs.push(`$sort: ${formatTypeRef(sortArg.type)}`);
    callArgs.push('sort: $sort');
    baseVariables.sort = sortValue;
  }
  if (firstArg) {
    varDefs.push(`$first: ${formatTypeRef(firstArg.type)}`);
    callArgs.push('first: $first');
  }
  if (afterArg) {
    varDefs.push(`$after: ${formatTypeRef(afterArg.type)}`);
    callArgs.push('after: $after');
  }

  const query = `
    query FetchScpPages(${varDefs.join(', ')}) {
      pages(${callArgs.join(', ')}) {
        edges {
          node {
            ${selectionParts.join('\n            ')}
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  `;

  return {
    query,
    baseVariables,
    hasFirst: Boolean(firstArg),
    hasAfter: Boolean(afterArg),
    sortMode,
    serverFilteredRating
  };
}

function buildFallbackPlan(includeAttributions = true) {
  const attrBlock = includeAttributions
    ? `attributions {
              type
              user { name }
            }`
    : '';

  const query = `
    query FetchScpPagesFallback($site: String!, $tag: String!, $first: Int, $after: ID) {
      pages(
        filter: {
          url: { startsWith: $site }
          wikidotInfo: { tags: { eq: $tag }, category: { eq: "_default" } }
        }
        first: $first
        after: $after
      ) {
        edges {
          node {
            url
            wikidotInfo {
              title
              rating
              category
              createdAt
              tags
              thumbnailUrl
              createdBy { name }
            }
            alternateTitles { title }
            ${attrBlock}
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  `;

  return {
    query,
    baseVariables: { site: WIKI_URL, tag: TAG },
    hasFirst: true,
    hasAfter: true,
    sortMode: 'client_only_fallback',
    serverFilteredRating: false
  };
}

// --- Преобразование данных под формат ККИ (RULES.md) ---

function extractSlug(url) {
  const clean = String(url || '').split('#')[0].split('?')[0];
  const parts = clean.split('/').filter(Boolean);
  return (parts[parts.length - 1] || '').toLowerCase();
}

function extractScpNumber(slug) {
  const match = slug.match(/^scp-(\d+(?:-[a-z0-9]+)*)$/i);
  return match ? `SCP-${match[1].toUpperCase()}` : null;
}

function suggestAttribute(tags) {
  const set = new Set(tags);
  if (set.has('keter')) return 'keter';
  if (set.has('thaumiel')) return 'science';
  if (set.has('euclid')) return 'euclid';
  if (set.has('safe')) return 'safe';
  return null;
}

function extractAuthors(node) {
  const attributions = Array.isArray(node?.attributions) ? node.attributions : [];
  const authors = [];
  const translators = [];

  for (const attr of attributions) {
    const name = attr?.user?.displayName || attr?.user?.name;
    if (!name) continue;
    const type = String(attr?.type || '').toLowerCase();

    if (type.includes('translator')) {
      translators.push(name);
    } else if (!type || type.includes('author') || type.includes('rewrite') || type.includes('creator')) {
      authors.push(name);
    }
  }

  const uniqueAuthors = [...new Set(authors)];
  const uniqueTranslators = [...new Set(translators)];

  if (uniqueAuthors.length > 0) {
    return {
      authors: uniqueAuthors,
      translators: uniqueTranslators,
      authorSource: 'attributions'
    };
  }

  const fallbackName = node?.wikidotInfo?.createdBy?.name || null;
  return {
    authors: fallbackName ? [fallbackName] : [],
    translators: uniqueTranslators,
    authorSource: fallbackName ? 'createdBy_fallback' : 'unknown'
  };
}

function transformNode(node) {
  const info = node?.wikidotInfo || {};
  const httpsUrl = toHttpsUrl(node?.url);
  const slug = extractSlug(httpsUrl);
  const scpNumber = extractScpNumber(slug);
  const tags = Array.isArray(info.tags) ? info.tags.map((t) => String(t).toLowerCase()) : [];
  const rating = Number(info.rating ?? 0);
  const alternateTitle = node?.alternateTitles?.[0]?.title || null;
  const { authors, translators, authorSource } = extractAuthors(node);
  const isScp173 = slug === 'scp-173';

  return {
    slug,
    scpNumber,
    title: info.title || scpNumber || slug,
    alternateTitle,
    rating,
    createdAt: info.createdAt || null,
    tags,
    gameplayTags: tags.filter((t) => GAMEPLAY_TAGS.has(t)),
    suggestedAttribute: suggestAttribute(tags),
    referenceThumbnailUrl: info.thumbnailUrl || null,
    artSafetyNote: isScp173
      ? 'ЗАПРЕЩЕНО использовать фото/образ оригинальной статуи Untitled 2004 (Идзуми Като). Нужен собственный редизайн!'
      : 'Используй только собственную иллюстрацию или проверенный CC BY-SA источник.',
    attribution: {
      scpNumber: scpNumber || info.title || slug,
      originalTitle: info.title || slug,
      originalAuthor: authors[0] || null,
      allAuthors: authors,
      authorSource,
      sourceUrl: httpsUrl,
      translator: translators[0] || null,
      translationUrl: null,
      license: 'CC BY-SA 3.0',
      verified: false
    }
  };
}

function shouldKeepItem(item) {
  if (item.rating < MIN_RATING) return false;
  const tagSet = new Set(item.tags);

  if (EXCLUDE_JOKES && (tagSet.has('joke') || /-j$/i.test(item.slug))) {
    return false;
  }
  for (const utilTag of EXCLUDED_UTILITY_TAGS) {
    if (tagSet.has(utilTag)) return false;
  }
  if (ONLY_SCP_NUMBERS && !item.scpNumber) {
    return false;
  }
  return true;
}

async function fetchPagesWithPlan(plan) {
  const collected = [];
  const seenUrls = new Set();
  let cursor = null;
  const batchSize = Math.min(Math.max(LIMIT * 2, 50), 100);

  for (let req = 1; req <= MAX_REQUESTS; req++) {
    const variables = { ...plan.baseVariables };
    if (plan.hasFirst) variables.first = batchSize;
    if (plan.hasAfter) variables.after = cursor;

    console.log(`[Fetch] Запрос #${req}, уже собрано подходящих: ${collected.length}/${LIMIT}`);
    const data = await cromRequest(plan.query, variables);
    const conn = data?.pages;
    const edges = Array.isArray(conn?.edges) ? conn.edges : [];

    if (edges.length === 0) break;

    for (const edge of edges) {
      const node = edge?.node;
      if (!node?.url) continue;
      if (seenUrls.has(node.url)) continue;
      seenUrls.add(node.url);

      const item = transformNode(node);
      if (shouldKeepItem(item)) {
        collected.push(item);
      }
    }

    const pageInfo = conn?.pageInfo;
    if (!pageInfo?.hasNextPage || !pageInfo?.endCursor) break;
    cursor = pageInfo.endCursor;

    // Если сервер уже сортирует по рейтингу и нужный объём набран — выходим раньше
    if (plan.sortMode.startsWith('server:') && collected.length >= LIMIT) {
      break;
    }

    // Небольшая пауза между страницами
    await sleep(350);
  }

  collected.sort((a, b) => b.rating - a.rating);
  return collected.slice(0, LIMIT);
}

async function main() {
  console.log(`Старт выгрузки: wiki=${WIKI_URL}, tag=${TAG}, minRating=${MIN_RATING}, limit=${LIMIT}`);

  let plan;
  try {
    plan = await buildDynamicPlan();
    console.log(`Схема Crom определена (sortMode=${plan.sortMode}, serverFilteredRating=${plan.serverFilteredRating}).`);
  } catch (err) {
    console.warn(`Интроспекция не удалась (${err.message}). Переключаюсь на запасной запрос.`);
    plan = buildFallbackPlan(true);
  }

  let items;
  try {
    items = await fetchPagesWithPlan(plan);
  } catch (err) {
    if (plan.sortMode === 'client_only_fallback') {
      console.warn(`Запасной запрос с attributions не прошёл (${err.message}). Пробую без attributions...`);
      plan = buildFallbackPlan(false);
      items = await fetchPagesWithPlan(plan);
    } else {
      throw err;
    }
  }

  if (plan.sortMode.startsWith('client_only')) {
    console.warn('Внимание: сортировка по рейтингу выполнена на стороне клиента в пределах лимита запросов.');
  }

  const payload = {
    meta: {
      generatedAt: new Date().toISOString(),
      sourceApi: ENDPOINT,
      wikiUrl: toHttpsUrl(WIKI_URL),
      tag: TAG,
      minRating: MIN_RATING,
      requestedLimit: LIMIT,
      savedCount: items.length,
      sortMode: plan.sortMode,
      excludeJokes: EXCLUDE_JOKES,
      onlyScpNumbers: ONLY_SCP_NUMBERS,
      license: 'CC BY-SA 3.0',
      note: 'Черновая заготовка. Перед переносом в content/data/cards.json проверьте авторов, переводы (если используете русские названия/тексты) и safety-ограничения для артов.'
    },
    items
  };

  const fullPath = path.resolve(OUT_PATH);
  await mkdir(path.dirname(fullPath), { recursive: true });
  await writeFile(fullPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  console.log(`Готово! Сохранено объектов: ${items.length} → ${OUT_PATH}`);
  if (items.length > 0) {
    const preview = items.slice(0, 5).map((i) => `${i.scpNumber || i.slug} (${i.rating})`).join(', ');
    console.log(`Топ выборки: ${preview}`);
  }
}

main().catch((err) => {
  console.error('Критическая ошибка:', err);
  process.exit(1);
});
