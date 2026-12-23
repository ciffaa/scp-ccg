// deckbuilder.js — конструктор пользовательских колод с сохранением в localStorage.

const STORAGE_KEY = 'scp_ccg_custom_decks_v1';
const MAIN_ATTRIBUTES = ['foundation', 'science', 'keter', 'euclid'];
const MIN_CARDS = 30;
const MAX_CARDS = 50;

const TYPE_FILTERS = [
  { code: 'all', label: 'Все' },
  { code: 'creature', label: 'Существа' },
  { code: 'action', label: 'Действия' },
  { code: 'item', label: 'Снаряжение' },
  { code: 'support', label: 'Поддержки' }
];

export function loadCustomDecks() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((d) => d && typeof d.id === 'string' && Array.isArray(d.cards))
      .map((d) => ({ ...d, custom: true }));
  } catch {
    return [];
  }
}

export function saveCustomDecks(list) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

export function deleteCustomDeck(deckId) {
  const next = loadCustomDecks().filter((d) => d.id !== deckId);
  saveCustomDecks(next);
  return next;
}

export function createDeckBuilder({
  getCatalog,
  attributeMeta,
  formatCardStatLine,
  openInspector,
  esc,
  onSave
}) {
  let editingId = null;
  let deckName = '';
  let selectedAttrs = new Set(['foundation', 'science']);
  let counts = new Map();
  let typeFilter = 'all';

  const dialog = document.getElementById('builderDialog');
  const titleEl = document.getElementById('builderTitle');
  const nameInput = document.getElementById('builderNameInput');
  const attrRow = document.getElementById('builderAttrRow');
  const filterRow = document.getElementById('builderFilterRow');
  const statsEl = document.getElementById('builderStats');
  const listEl = document.getElementById('builderCardList');
  const autoFillBtn = document.getElementById('builderAutoFillBtn');
  const clearBtn = document.getElementById('builderClearBtn');
  const saveBtn = document.getElementById('builderSaveBtn');
  const savePlayBtn = document.getElementById('builderSavePlayBtn');
  const closeBtn = document.getElementById('builderCloseBtn');

  function isCardAllowed(card) {
    const attrs = Array.isArray(card.attributes) ? card.attributes : [];
    if (attrs.includes('safe')) return true;
    return attrs.some((a) => selectedAttrs.has(a));
  }

  function getTotalCards() {
    let sum = 0;
    for (const c of counts.values()) sum += c;
    return sum;
  }

  function pruneDisallowed() {
    const byId = new Map(getCatalog().map((c) => [c.id, c]));
    for (const id of [...counts.keys()]) {
      const card = byId.get(id);
      if (!card || !isCardAllowed(card)) {
        counts.delete(id);
      }
    }
  }

  function getCurveCounts() {
    const byId = new Map(getCatalog().map((c) => [c.id, c]));
    const buckets = { 1: 0, 2: 0, 3: 0, 4: 0, '5+': 0 };
    for (const [id, qty] of counts.entries()) {
      const card = byId.get(id);
      if (!card) continue;
      const cost = Number(card.cost || 0);
      if (cost <= 1) buckets[1] += qty;
      else if (cost === 2) buckets[2] += qty;
      else if (cost === 3) buckets[3] += qty;
      else if (cost === 4) buckets[4] += qty;
      else buckets['5+'] += qty;
    }
    return buckets;
  }

  function autoFill() {
    if (selectedAttrs.size === 0) {
      selectedAttrs.add('foundation');
      selectedAttrs.add('science');
    }

    const pool = getCatalog()
      .filter((c) => isCardAllowed(c))
      .sort((a, b) => Number(a.cost || 0) - Number(b.cost || 0));

    // Сначала добираем недорогие карты (1–3 энергии), потом остальные
    const orderedPasses = [
      pool.filter((c) => Number(c.cost || 0) <= 3),
      pool.filter((c) => Number(c.cost || 0) > 3),
      pool
    ];

    for (const pass of orderedPasses) {
      for (const card of pass) {
        if (getTotalCards() >= MIN_CARDS) break;
        const maxCopies = card.rarity === 'unique' ? 1 : 3;
        const current = counts.get(card.id) || 0;
        const target = card.rarity === 'unique' ? 1 : Math.min(maxCopies, Number(card.cost || 0) <= 3 ? 3 : 2);
        const canAdd = Math.min(target - current, MIN_CARDS - getTotalCards());
        if (canAdd > 0) {
          counts.set(card.id, current + canAdd);
        }
      }
    }

    // Если всё ещё меньше 30, добиваем любые разрешённые до лимита копий
    if (getTotalCards() < MIN_CARDS) {
      for (const card of pool) {
        if (getTotalCards() >= MIN_CARDS) break;
        const maxCopies = card.rarity === 'unique' ? 1 : 3;
        const current = counts.get(card.id) || 0;
        const canAdd = Math.min(maxCopies - current, MIN_CARDS - getTotalCards());
        if (canAdd > 0) {
          counts.set(card.id, current + canAdd);
        }
      }
    }

    render();
  }

  function buildDeckObject() {
    const cleanName = (nameInput.value || '').trim() || 'Моя колода';
    const attrs = [...selectedAttrs];
    const cards = [...counts.entries()]
      .filter(([, count]) => count > 0)
      .map(([id, count]) => ({ id, count }));

    const attrLabels = attrs.map((a) => attributeMeta[a]?.label || a).join(' + ');
    return {
      id: editingId || `custom_${Date.now()}`,
      name: cleanName,
      attributes: attrs,
      description: `Собранная колода (${attrLabels}).`,
      custom: true,
      cards
    };
  }

  function persist(startImmediately) {
    const total = getTotalCards();
    if (total < MIN_CARDS || total > MAX_CARDS || selectedAttrs.size === 0) return;

    const deckObj = buildDeckObject();
    const list = loadCustomDecks();
    const idx = list.findIndex((d) => d.id === deckObj.id);
    if (idx !== -1) list[idx] = deckObj;
    else list.push(deckObj);

    saveCustomDecks(list);
    if (dialog.open) dialog.close();
    onSave(deckObj, startImmediately);
  }

  function render() {
    const total = getTotalCards();
    const valid = total >= MIN_CARDS && total <= MAX_CARDS && selectedAttrs.size >= 1;

    // 1. Атрибуты (до 2 основных + Сдерживание нейтральное)
    attrRow.innerHTML = '';
    MAIN_ATTRIBUTES.forEach((code) => {
      const meta = attributeMeta[code] || { label: code, color: '#7f8c9a' };
      const active = selectedAttrs.has(code);
      const disabled = !active && selectedAttrs.size >= 2;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `chip-btn ${active ? 'active' : ''}`;
      btn.style.setProperty('--attr', meta.color);
      btn.disabled = disabled;
      btn.textContent = meta.label;
      btn.onclick = () => {
        if (active) {
          selectedAttrs.delete(code);
          pruneDisallowed();
        } else if (selectedAttrs.size < 2) {
          selectedAttrs.add(code);
        }
        render();
      };
      attrRow.appendChild(btn);
    });

    // 2. Фильтр типов
    filterRow.innerHTML = '';
    TYPE_FILTERS.forEach((f) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `chip-btn small ${typeFilter === f.code ? 'active' : ''}`;
      btn.textContent = f.label;
      btn.onclick = () => {
        typeFilter = f.code;
        render();
      };
      filterRow.appendChild(btn);
    });

    // 3. Счётчик и кривая энергии
    const curve = getCurveCounts();
    const statusColor = valid ? 'var(--ok)' : 'var(--accent)';
    statsEl.innerHTML = `
      <div class="row">
        <strong style="color:${statusColor};">Карт: ${total} / ${MIN_CARDS}${total > MIN_CARDS ? ` (макс. ${MAX_CARDS})` : ''}</strong>
        <span class="pill">Атрибуты: ${selectedAttrs.size}/2 (+Сдерживание)</span>
      </div>
      <div class="curve-row">
        ${Object.entries(curve).map(([k, v]) => `<span>⚡${k}: <strong>${v}</strong></span>`).join('')}
      </div>
    `;

    // 4. Список карт
    const eligible = getCatalog()
      .filter((c) => isCardAllowed(c))
      .filter((c) => typeFilter === 'all' || c.type === typeFilter)
      .sort((a, b) => Number(a.cost || 0) - Number(b.cost || 0) || a.name.localeCompare(b.name, 'ru'));

    listEl.innerHTML = '';
    if (selectedAttrs.size === 0) {
      listEl.innerHTML = '<div class="pill" style="padding:10px 0;">Выберите 1 или 2 атрибута выше, чтобы увидеть карты.</div>';
    } else if (eligible.length === 0) {
      listEl.innerHTML = '<div class="pill" style="padding:10px 0;">Нет карт выбранного типа.</div>';
    } else {
      eligible.forEach((card) => {
        const attrCode = Array.isArray(card.attributes) ? card.attributes[0] : null;
        const meta = attributeMeta[attrCode] || { label: 'Нейтральный', color: '#7f8c9a' };
        const qty = counts.get(card.id) || 0;
        const maxCopies = card.rarity === 'unique' ? 1 : 3;

        const row = document.createElement('div');
        row.className = `builder-card ${qty > 0 ? 'picked' : ''}`;
        row.style.setProperty('--attr', meta.color);
        row.innerHTML = `
          <div class="builder-card-main">
            <div class="row" style="justify-content:flex-start;gap:6px;">
              <span class="nowrap" style="color:var(--accent);font-weight:700;">⚡${card.cost}</span>
              <strong style="font-size:12px;">${esc(card.name)}</strong>
            </div>
            <div class="pill">${esc(formatCardStatLine(card))}${card.rarity === 'unique' ? ' · Уник.' : ''}</div>
          </div>
          <div class="stepper">
            <button type="button" class="info-btn" aria-label="Досье карты">i</button>
            <button type="button" class="step-btn minus" ${qty <= 0 ? 'disabled' : ''}>−</button>
            <span class="step-val">${qty}/${maxCopies}</span>
            <button type="button" class="step-btn plus" ${qty >= maxCopies || total >= MAX_CARDS ? 'disabled' : ''}>+</button>
          </div>
        `;

        row.querySelector('.info-btn').onclick = (e) => {
          e.stopPropagation();
          openInspector(card, false);
        };
        row.querySelector('.minus').onclick = () => {
          if (qty > 1) counts.set(card.id, qty - 1);
          else counts.delete(card.id);
          render();
        };
        row.querySelector('.plus').onclick = () => {
          if (qty < maxCopies && getTotalCards() < MAX_CARDS) {
            counts.set(card.id, qty + 1);
            render();
          }
        };

        listEl.appendChild(row);
      });
    }

    saveBtn.disabled = !valid;
    savePlayBtn.disabled = !valid;
  }

  autoFillBtn.onclick = () => autoFill();
  clearBtn.onclick = () => {
    counts.clear();
    render();
  };
  saveBtn.onclick = () => persist(false);
  savePlayBtn.onclick = () => persist(true);
  closeBtn.onclick = () => dialog.close();

  function open(existingDeck = null) {
    typeFilter = 'all';
    counts = new Map();

    if (existingDeck) {
      editingId = existingDeck.id;
      deckName = existingDeck.name || 'Моя колода';
      titleEl.textContent = 'Редактирование колоды';
      selectedAttrs = new Set(
        (existingDeck.attributes || []).filter((a) => MAIN_ATTRIBUTES.includes(a)).slice(0, 2)
      );
      if (selectedAttrs.size === 0) selectedAttrs.add('foundation');
      for (const entry of existingDeck.cards || []) {
        if (Number(entry.count) > 0) counts.set(entry.id, Number(entry.count));
      }
      pruneDisallowed();
    } else {
      editingId = null;
      const existingCount = loadCustomDecks().length;
      deckName = `Моя колода #${existingCount + 1}`;
      titleEl.textContent = 'Новая колода (30 карт)';
      selectedAttrs = new Set(['foundation', 'science']);
    }

    nameInput.value = deckName;
    render();
    if (!dialog.open) dialog.showModal();
  }

  return { open };
}
