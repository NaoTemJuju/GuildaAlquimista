(function () {
  'use strict';

  const RANKS = ['Sem patente', 'Novato', 'Aprendiz', 'Adepto', 'Especialista', 'Mestre'];
  const RANK_ORDER = ['none', 'novice', 'apprentice', 'adept', 'specialist', 'master'];
  const RANK_MAX_TIER = [1, 1, 2, 3, 4, 5];
  const TIER_REQUIRED_RANK = ['', 'Novato', 'Aprendiz', 'Adepto', 'Especialista', 'Mestre'];

  function normalizeSearchText(value) {
    return String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('pt-BR');
  }

  function isEffectLockedByRank(effect, rankIdx) {
    return Boolean(effect && effect.known && Number.isFinite(effect.tier) && effect.tier > (RANK_MAX_TIER[rankIdx] || 1));
  }
  const PROCESS_NAMES = {
    prepare: 'Preparar',
    stabilize: 'Estabilizar',
    purify: 'Purificar',
    concentrate: 'Concentrar'
  };

  function rankToIndex(rank) {
    if (Number.isSafeInteger(rank) && rank >= 0 && rank <= 5) return rank;
    const norm = String(rank || 'none').toLowerCase();
    const alias = norm === 'expert' ? 'specialist' : norm;
    const idx = RANK_ORDER.indexOf(alias);
    return idx >= 0 ? idx : 0;
  }

  function validCount(value) {
    return Number.isSafeInteger(value) && value >= 0;
  }

  function isStandbyError(message) {
    const text = String(message || '');
    return /ACTION_UNAVAILABLE|indispon|n[aã]o est[aá] dispon[ií]vel|Aguardando sessão|não registrado|prazo|timeout|standby|disabled|nao habilitado|não habilitado/i.test(text);
  }

  const BASIC_ODDS_LABEL = {
    none: '75% próprio Tier · 10% Tier+1 · 15% falha (Máx. Tier 3)',
    novice: '75% Tier 1 · 10% Tier 2 · 15% falha',
    apprentice: '78% até Tier 2 · 10% Tier 3 · 12% falha',
    adept: '81% até Tier 3 (T4–T5 exigem Solvente Avançado) · 8% falha',
    specialist: '84% até Tier 3 (T4–T5 exigem Solvente Avançado) · 4% falha',
    expert: '84% até Tier 3 (T4–T5 exigem Solvente Avançado) · 4% falha',
    master: '98% até Tier 3 (T4–T5 exigem Solvente Avançado) · 2% falha'
  };

  const ADV_ODDS_LABEL = {
    none: '100% no próprio Tier (sorteia até Tier 2) · 75% se restar só Tier 2',
    novice: '100% com Tier 1 disponível (pode esbarrar em Tier 2) · 75% só Tier 2',
    apprentice: '100% até Tier 2 (pode esbarrar em Tier 3) · 80% só Tier 3',
    adept: '100% até Tier 3 (pode esbarrar em Tier 4) · 85% só Tier 4',
    specialist: '100% até Tier 4 (pode esbarrar em Tier 5) · 90% só Tier 5',
    expert: '100% até Tier 4 (pode esbarrar em Tier 5) · 90% só Tier 5',
    master: '100% em todos os Tiers'
  };

  function makeDomHelpers(rootEl, dataAttr) {
    const $ = id => rootEl.querySelector('[' + dataAttr + '="' + id + '"]');
    const el = (tag, text, cls) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text !== undefined && text !== null) n.textContent = String(text);
      return n;
    };
    return { $, el };
  }

  function closeWorkshopUi(context) {
    const closeBtn = document.getElementById('close-shell');
    if (closeBtn) {
      closeBtn.click();
      return;
    }
    if (typeof context.close === 'function') context.close();
    else if (window.AetheriusUI && typeof window.AetheriusUI.close === 'function') window.AetheriusUI.close();
    else window.history.back();
  }

  const MYSTERY_ICON_SVG = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 1.2L10.3 6L6 10.8L1.7 6Z"/><circle cx="6" cy="6" r="1.2" fill="currentColor" stroke="none"/></svg>';
  const RANK_LOCK_ICON_SVG = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.3" y="5.4" width="7.4" height="5.1" rx="1.2"/><path d="M3.9 5.4V3.9a2.1 2.1 0 0 1 4.2 0v1.5"/><circle cx="6" cy="7.9" r="0.7" fill="currentColor" stroke="none"/></svg>';

  function makeTagIcon(svgMarkup) {
    const icon = document.createElement('i');
    icon.className = 'ga-inline-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = svgMarkup;
    return icon;
  }

  function makeCodexEmblemSvg(prefix) {
    const em = prefix + 'Em';
    const go = prefix + 'Go';
    return `
      <svg viewBox="0 0 220 220" aria-hidden="true">
        <defs>
          <linearGradient id="${em}" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#78dda1"/>
            <stop offset="50%" stop-color="#4fc787"/>
            <stop offset="100%" stop-color="#2b8b5b"/>
          </linearGradient>
          <linearGradient id="${go}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#e5cf9c"/>
            <stop offset="100%" stop-color="#9e7f47"/>
          </linearGradient>
        </defs>
        <polygon points="110,12 195,61 195,159 110,208 25,159 25,61" fill="none" stroke="url(#${go})" stroke-width="1.2" stroke-dasharray="2 4" opacity="0.6"/>
        <polygon points="110,22 186,66 186,154 110,198 34,154 34,66" fill="#090c0b" fill-opacity="0.72" stroke="url(#${em})" stroke-width="2.4"/>
        <polygon points="110,30 179,70 179,150 110,190 41,150 41,70" fill="none" stroke="#4fc787" stroke-width="1" opacity="0.45"/>
        <path d="M110 14 L115 22 L110 30 L105 22 Z" fill="url(#${go})"/>
        <path d="M110 190 L115 198 L110 206 L105 198 Z" fill="url(#${go})"/>
        <g fill="none" stroke="#f2eee4" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
          <path d="M97 78 H123"/>
          <path d="M101 78 V95 L79 124 A34 34 0 1 0 141 124 L119 95 V78"/>
        </g>
        <path d="M81 134 Q95 127 110 134 T139 134 A31 31 0 0 1 81 134 Z" fill="#4fc787" fill-opacity="0.32" stroke="#4fc787" stroke-width="1.4"/>
        <path d="M110 44 L113.5 56.5 L126 60 L113.5 63.5 L110 76 L106.5 63.5 L94 60 L106.5 56.5 Z" fill="url(#${go})" opacity="0.95"/>
      </svg>`;
  }

  function mountResearchDesk(container, context, requestModuleId, assetBase) {
    let disposed = false;
    const isAborted = () => disposed || Boolean(context.signal && context.signal.aborted);
    const uiShell = document.getElementById('aetherius-shell');
    uiShell?.classList.add('is-alchemy-workspace');

    const shell = document.createElement('div');
    shell.className = 'ga-old-shell ga-v2 ga-research-v2';
    shell.innerHTML = `
      <div class="world" aria-hidden="true"></div>
      <main class="workbench">
        <header class="topbar">
          <div class="brand">
            <div class="brand-mark" aria-hidden="true">${makeCodexEmblemSvg('gaRp')}</div>
            <div>
              <h1>Mesa de Pesquisa Alquímica</h1>
            </div>
          </div>

          <nav class="v2-tabs" role="tablist" aria-label="Aparatos de pesquisa">
            <button type="button" class="v2-tab active" role="tab" aria-selected="true" data-rp-tab="basic">
              <img class="v2-tab-icon" src="${assetBase}/icons/drop.svg" alt="">
              <span>Aparato Básico <b data-rp="tab-basic-sub">(0)</b></span>
            </button>
            <button type="button" class="v2-tab" role="tab" aria-selected="false" data-rp-tab="advanced">
              <img class="v2-tab-icon" src="${assetBase}/icons/flask.svg" alt="">
              <span>Aparato Avançado <b data-rp="tab-adv-sub">(0)</b></span>
            </button>
          </nav>

          <div class="identity">
            <div class="rank"><span class="rank-name" data-rp="rank-name">Novato</span></div>
            <button type="button" class="close" data-rp="close">Fechar <kbd>Esc</kbd></button>
          </div>
        </header>

        <div class="status-row" data-rp="status-row">
          <span class="status-dot" aria-hidden="true"></span>
          <span data-rp="status">Conectando à mesa de pesquisa...</span>
          <div class="test-rank-bar" data-rp="test-bar" hidden>
            <span class="test-rank-label">Teste:</span>
            <button type="button" class="test-rank-btn" data-rp-rank="novice">Novato</button>
            <button type="button" class="test-rank-btn" data-rp-rank="apprentice">Aprendiz</button>
            <button type="button" class="test-rank-btn" data-rp-rank="adept">Adepto</button>
            <button type="button" class="test-rank-btn" data-rp-rank="specialist">Especialista</button>
            <button type="button" class="test-rank-btn" data-rp-rank="master">Mestre</button>
            <button type="button" class="test-rank-btn researcher-toggle" data-rp="toggle-researcher">Pesquisador</button>
          </div>
        </div>

        <div class="v2-workspace v2-rp-workspace">
          <aside class="v2-sidebar v2-rp-focus-pane">
            <div class="v2-sidebar-pane">
              <div class="v2-rp-focus-box">
                <div class="v2-rp-medallion" data-rp="focus-medallion">
                  <img src="${assetBase}/icons/drop.svg" alt="">
                </div>
                <span class="v2-rp-focus-kicker">AMOSTRA EM FOCO</span>
                <h3 class="v2-rp-focus-name" data-rp="focus-name">Selecione uma matéria</h3>
                <p class="v2-rp-focus-sub" data-rp="focus-sub">Clique em um ingrediente do catálogo ao lado</p>

                <div class="v2-rp-focus-slots" data-rp="focus-slots"></div>

                <div class="v2-rp-focus-actions">
                  <button type="button" class="v2-rp-btn-primary" data-rp="focus-analyze" disabled>Analisar Amostra</button>
                  <button type="button" class="v2-rp-btn-secondary" data-rp="focus-transcribe" disabled>Transcrever</button>
                </div>
              </div>

              <div class="research-job-box v2-rp-job-box" data-rp="job-box" hidden>
                <div class="research-job-head">
                  <strong data-rp="job-title">Analisando...</strong>
                  <span data-rp="job-time">30 s</span>
                </div>
                <div class="progress-track"><div data-rp="job-fill" class="progress-fill" style="width:0%"></div></div>
                <div class="v2-rp-job-actions">
                  <button type="button" class="research-action-btn" data-rp="collect-btn" hidden>Coletar resultado</button>
                </div>
              </div>

              <div class="research-odds-box v2-rp-odds" data-rp="odds-box"></div>

              <div class="v2-rp-logs-head">ÚLTIMO REGISTRO</div>
              <div class="research-history-list v2-rp-history" data-rp="history-list"></div>

              <div class="v2-pantry-stats">
                <span>Básico: <strong data-rp="stat-basic">0</strong></span>
                <span>Avançado: <strong data-rp="stat-adv">0</strong></span>
                <span>Papel: <strong data-rp="stat-paper">0</strong></span>
                <span>Carvão: <strong data-rp="stat-charcoal">0</strong></span>
              </div>
            </div>
          </aside>

          <section class="v2-stage v2-rp-catalog-stage">
            <div class="v2-stage-bg" aria-hidden="true">
              <img class="v2-bg-engraving" src="${assetBase}/alchemy-footer.svg" alt="">
              <svg class="v2-bg-botanical" viewBox="0 0 220 300" fill="none">
                <g stroke="#7db58f" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M196 284 C166 238, 152 192, 168 136 C178 100, 170 64, 146 28" opacity="0.52"/>
                  <path d="M162 214 C132 204, 114 186, 108 164 C134 166, 152 184, 162 214 Z" fill="#4fc787" fill-opacity="0.09" opacity="0.62"/>
                  <path d="M162 172 C188 156, 204 134, 204 108 C180 118, 166 142, 162 172 Z" fill="#c2a56c" fill-opacity="0.08" opacity="0.56"/>
                  <path d="M167 124 C136 112, 118 92, 116 68 C142 74, 158 96, 167 124 Z" fill="#4fc787" fill-opacity="0.08" opacity="0.56"/>
                </g>
              </svg>
            </div>

            <div class="v2-rp-catalog-top">
              <div class="v2-rp-catalog-title-row">
                <h2>Catálogo de Matérias</h2>
                <span data-rp="solvent-stock" class="v2-sec-meta"></span>
                <span class="v2-rp-scribe-inline" data-rp="scribe-stock"></span>
              </div>
              <div class="v2-rp-catalog-controls">
                <label class="v2-search v2-rp-search">
                  <span class="v2-search-glyph" aria-hidden="true">⌕</span>
                  <input data-rp="search" type="search" placeholder="Buscar ingrediente ou virtude..." autocomplete="off">
                </label>
                <label class="v2-aux-filter v2-rp-filter">
                  <input data-rp="hide-complete" type="checkbox">
                  <span>Ocultar completos</span>
                </label>
                <button type="button" class="v2-rp-compendium-btn" data-rp="transcribe-all">Compêndio Completo</button>
              </div>
            </div>
            <div class="v2-hairline" aria-hidden="true"><span>✦</span></div>

            <div class="v2-rp-mat-grid" data-rp="ing-list"></div>
          </section>
        </div>
      </main>
    `;
    container.replaceChildren(shell);

    const { $, el } = makeDomHelpers(shell, 'data-rp');
    const state = {
      rank: 'novice',
      alchemy: 20,
      isResearcher: false,
      testRanksEnabled: false,
      mode: 'basic',
      basicSolvents: 0,
      advancedSolvents: 0,
      papers: 0,
      charcoals: 0,
      paperCost: 5,
      charcoalCost: 1,
      durationSeconds: 30,
      ingredients: [],
      discovered: [],
      activeJob: null,
      history: [],
      search: '',
      hideComplete: false,
      pending: false,
      collecting: false,
      timer: null,
      ingSeq: 0,
      discSeq: 0,
      focusedId: null,
      statusMessage: 'Mesa de pesquisa pronta.',
      statusError: false
    };

    const send = (action, payload = {}) => context.request(requestModuleId, action, payload);

    async function fetchRemainingResearchIngredients(initialChunk, nextOffset) {
      let acc = Array.isArray(initialChunk) ? initialChunk.slice() : [];
      let offset = nextOffset;
      const seq = ++state.ingSeq;
      while (offset !== null && offset !== undefined && !isAborted() && seq === state.ingSeq) {
        const page = await send('researchIngredientsPage', { offset });
        if (isAborted() || seq !== state.ingSeq || !page || page.ok === false || !Array.isArray(page.ingredients)) return;
        acc = acc.concat(page.ingredients);
        state.ingredients = acc.slice();
        render();
        offset = page.ingredientsNextOffset;
      }
      if (!isAborted() && seq === state.ingSeq) {
        state.ingredients = acc;
        render();
      }
    }

    async function fetchRemainingResearchDiscovered(initialChunk, nextOffset) {
      let acc = Array.isArray(initialChunk) ? initialChunk.slice() : [];
      let offset = nextOffset;
      const seq = ++state.discSeq;
      while (offset !== null && offset !== undefined && !isAborted() && seq === state.discSeq) {
        const page = await send('researchDiscoveredPage', { offset });
        if (isAborted() || seq !== state.discSeq || !page || page.ok === false || !Array.isArray(page.discovered)) return;
        acc = acc.concat(page.discovered);
        state.discovered = acc.slice();
        render();
        offset = page.discoveredNextOffset;
      }
      if (!isAborted() && seq === state.discSeq) {
        state.discovered = acc;
        render();
      }
    }

    function applyData(res) {
      if (!res || typeof res !== 'object') return;
      if (res.rank !== undefined) state.rank = String(res.rank || 'novice').toLowerCase();
      if (Number.isFinite(res.alchemy)) state.alchemy = res.alchemy;
      if (typeof res.isResearcher === 'boolean') state.isResearcher = res.isResearcher;
      if (typeof res.testRanksEnabled === 'boolean') state.testRanksEnabled = res.testRanksEnabled;
      if (validCount(res.basicSolvents)) state.basicSolvents = res.basicSolvents;
      if (validCount(res.advancedSolvents)) state.advancedSolvents = res.advancedSolvents;
      if (validCount(res.papers)) state.papers = res.papers;
      if (validCount(res.charcoals)) state.charcoals = res.charcoals;
      if (validCount(res.paperCost)) state.paperCost = res.paperCost;
      if (validCount(res.charcoalCost)) state.charcoalCost = res.charcoalCost;
      if (Number.isFinite(res.durationSeconds)) state.durationSeconds = res.durationSeconds;
      if (Array.isArray(res.ingredients)) {
        state.ingredients = res.ingredients;
        if (res.ingredientsNextOffset !== null && res.ingredientsNextOffset !== undefined) {
          void fetchRemainingResearchIngredients(res.ingredients, res.ingredientsNextOffset);
        }
      }
      if (Array.isArray(res.discovered)) {
        state.discovered = res.discovered;
        if (res.discoveredNextOffset !== null && res.discoveredNextOffset !== undefined) {
          void fetchRemainingResearchDiscovered(res.discovered, res.discoveredNextOffset);
        }
      }
      if (Array.isArray(res.history)) state.history = res.history;
      state.activeJob = res.activeJob || null;
      if (res.message) {
        state.statusMessage = res.message;
        state.statusError = res.ok === false || (res.collected && res.collected.outcome !== 'revealed');
      }
      if (!state.isResearcher && state.mode === 'advanced') state.mode = 'basic';
    }

    function updateProgressTick() {
      const box = $('job-box');
      const medallion = $('focus-medallion');
      if (!box) return;
      if (!state.activeJob) {
        box.hidden = true;
        medallion?.classList.remove('is-busy');
        if (state.timer) { clearInterval(state.timer); state.timer = null; }
        return;
      }
      box.hidden = false;
      medallion?.classList.add('is-busy');
      const now = Date.now();
      const totalMs = Math.max(1000, Number(state.activeJob.endsAt) - Number(state.activeJob.startedAt));
      const elapsedMs = Math.max(0, Math.min(totalMs, now - Number(state.activeJob.startedAt)));
      const remainingSec = Math.max(0, Math.ceil((Number(state.activeJob.endsAt) - now) / 1000));
      const pct = Math.min(100, (elapsedMs / totalMs) * 100);
      const modeLabel = state.activeJob.mode === 'advanced' ? 'Aparato Avançado' : 'Aparato Básico';
      $('job-title').textContent = modeLabel + ': ' + state.activeJob.ingredientName;
      $('job-fill').style.width = pct + '%';
      const collectBtn = $('collect-btn');
      if (remainingSec <= 0) {
        $('job-time').textContent = 'Pronto!';
        collectBtn.hidden = false;
        collectBtn.disabled = state.collecting;
        if (!state.collecting && !state.pending) {
          void collectJob();
        }
      } else {
        $('job-time').textContent = remainingSec + ' s';
        collectBtn.hidden = true;
      }
    }

    function ensureTimer() {
      if (state.activeJob && !state.timer) {
        state.timer = setInterval(() => {
          if (isAborted()) { clearInterval(state.timer); state.timer = null; return; }
          updateProgressTick();
        }, 250);
      } else if (!state.activeJob && state.timer) {
        clearInterval(state.timer);
        state.timer = null;
      }
      updateProgressTick();
    }

    function getCatalogItems() {
      const byId = new Map();
      for (const item of state.ingredients || []) {
        byId.set(item.definitionId, { ...item, inInventory: true });
      }
      for (const disc of state.discovered || []) {
        if (!byId.has(disc.definitionId)) {
          byId.set(disc.definitionId, { ...disc, count: 0, inInventory: false });
        }
      }
      return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    }

    function render() {
      if (isAborted()) return;
      const rankIdx = rankToIndex(state.rank);
      $('rank-name').textContent = (RANKS[rankIdx] || RANKS[1]) + (state.isResearcher ? ' • Pesquisador' : '');
      const statusEl = $('status');
      const statusRow = $('status-row');
      statusEl.textContent = state.statusMessage;
      statusEl.className = state.statusError ? 'status-error' : '';
      statusRow?.classList.toggle('error', Boolean(state.statusError));

      const testBar = $('test-bar');
      if (testBar) {
        testBar.hidden = !state.testRanksEnabled;
        if (state.testRanksEnabled) {
          testBar.querySelectorAll('[data-rp-rank]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.rpRank === (RANK_ORDER[rankIdx] || 'novice'));
            btn.disabled = state.pending;
          });
          const resBtn = $('toggle-researcher');
          if (resBtn) {
            resBtn.classList.toggle('active', state.isResearcher);
            resBtn.disabled = state.pending;
          }
        }
      }

      $('solvent-stock').textContent = 'Tempo: ' + state.durationSeconds + 's';
      $('scribe-stock').textContent = 'Papel ' + state.papers + '/' + state.paperCost + ' · Carvão ' + state.charcoals + '/' + state.charcoalCost;
      if ($('stat-basic')) $('stat-basic').textContent = String(state.basicSolvents);
      if ($('stat-adv')) $('stat-adv').textContent = String(state.advancedSolvents);
      if ($('stat-paper')) $('stat-paper').textContent = String(state.papers);
      if ($('stat-charcoal')) $('stat-charcoal').textContent = String(state.charcoals);

      const basicTab = shell.querySelector('[data-rp-tab="basic"]');
      const advTab = shell.querySelector('[data-rp-tab="advanced"]');
      basicTab.classList.toggle('active', state.mode === 'basic');
      basicTab.setAttribute('aria-selected', String(state.mode === 'basic'));
      advTab.classList.toggle('active', state.mode === 'advanced');
      advTab.setAttribute('aria-selected', String(state.mode === 'advanced'));
      advTab.classList.toggle('locked', !state.isResearcher);
      $('tab-basic-sub').textContent = '(' + state.basicSolvents + ')';
      $('tab-adv-sub').textContent = state.isResearcher
        ? ('(' + state.advancedSolvents + ')')
        : '(Pesquisador)';

      const oddsBox = $('odds-box');
      oddsBox.replaceChildren();
      if (state.mode === 'advanced') {
        const line1 = el('div');
        line1.innerHTML = '<b>Aparato Avançado:</b> ' + (ADV_ODDS_LABEL[state.rank] || ADV_ODDS_LABEL.novice);
        oddsBox.append(line1);
      } else {
        const line1 = el('div');
        line1.innerHTML = '<b>Aparato Básico:</b> ' + (BASIC_ODDS_LABEL[state.rank] || BASIC_ODDS_LABEL.novice);
        oddsBox.append(line1);
      }

      ensureTimer();

      const allItems = getCatalogItems();
      const needle = normalizeSearchText(state.search.trim());
      const filtered = allItems.filter(i => {
        if (state.hideComplete && !(i.effects || []).some(e => !e.known)) return false;
        if (!needle) return true;
        return normalizeSearchText(i.name).includes(needle) ||
          (i.effects || []).some(e => e.known && normalizeSearchText(e.name).includes(needle));
      });

      if (state.activeJob?.ingredientDefId && allItems.some(i => i.definitionId === state.activeJob.ingredientDefId)) {
        state.focusedId = state.activeJob.ingredientDefId;
      } else if (!state.focusedId || !allItems.some(i => i.definitionId === state.focusedId)) {
        state.focusedId = (filtered[0] || allItems[0])?.definitionId || null;
      }
      const focused = allItems.find(i => i.definitionId === state.focusedId) || null;

      // Grade do Catalogo de Materias (2 colunas, exibindo efeitos conhecidos vs ????)
      const ingList = $('ing-list');
      ingList.replaceChildren();
      const hasSolvent = state.mode === 'advanced' ? state.advancedSolvents > 0 : state.basicSolvents > 0;
      const modeAllowed = state.mode === 'basic' || state.isResearcher;
      const canPayScribe = state.papers >= state.paperCost && state.charcoals >= state.charcoalCost;

      for (const item of filtered) {
        const effects = item.effects || [];
        const knownCount = effects.filter(e => e.known).length;
        const totalEff = effects.length || 4;
        const hasUnknown = knownCount < totalEff;
        const incomprehensibleOnly = Boolean(item.incomprehensibleOnly) && hasUnknown;
        const requiresAdvanced = state.mode === 'basic' && Boolean(item.requiresAdvancedOnly) && hasUnknown && !incomprehensibleOnly;
        const isFocused = focused && focused.definitionId === item.definitionId;
        const card = el('button', '', 'v2-rp-mat-card' + (isFocused ? ' is-focused' : '') + (!hasUnknown ? ' is-complete' : ''));
        card.type = 'button';

        const head = el('div', '', 'v2-rp-mat-head');
        head.append(el('span', item.name, 'v2-rp-mat-name'));
        const meta = el('span', '', 'v2-rp-mat-meta');
        if (incomprehensibleOnly || requiresAdvanced) {
          meta.append(makeTagIcon(RANK_LOCK_ICON_SVG));
        }
        meta.append(el('em', item.count > 0 ? ('×' + item.count + ' · ') : '', 'v2-rp-mat-qty'));
        meta.append(el('strong', knownCount + '/' + totalEff));
        head.append(meta);

        const tags = el('div', '', 'effect-tags');
        for (let i = 0; i < totalEff; i++) {
          const eff = effects[i];
          const t = document.createElement('span');
          if (eff && eff.known) {
            t.className = 'known-pill';
            t.textContent = eff.name;
          } else {
            t.className = 'unknown-pill';
            t.append(makeTagIcon(MYSTERY_ICON_SVG), document.createTextNode('????'));
          }
          tags.append(t);
        }
        if (incomprehensibleOnly || requiresAdvanced) {
          const lockChip = document.createElement('span');
          lockChip.className = 'tier-locked';
          lockChip.append(
            makeTagIcon(RANK_LOCK_ICON_SVG),
            document.createTextNode(incomprehensibleOnly ? 'Patente superior' : 'Solvente Avançado')
          );
          tags.append(lockChip);
        }

        card.append(head, tags);
        card.addEventListener('click', () => {
          state.focusedId = item.definitionId;
          render();
        });
        card.addEventListener('dblclick', () => {
          state.focusedId = item.definitionId;
          if (!state.pending && !state.activeJob && modeAllowed && hasSolvent && hasUnknown && !incomprehensibleOnly && !requiresAdvanced && item.count > 0) {
            void startResearch(item.definitionId);
          }
        });
        ingList.append(card);
      }
      if (!filtered.length) {
        ingList.append(el('div', state.hideComplete ? 'Nenhum ingrediente incompleto encontrado.' : 'Nenhum ingrediente disponível no inventário.', 'no-results'));
      }

      // Painel Esquerdo: Amostra em Foco
      const focusName = $('focus-name');
      const focusSub = $('focus-sub');
      const focusSlots = $('focus-slots');
      const focusAnalyze = $('focus-analyze');
      const focusTranscribe = $('focus-transcribe');
      focusSlots.replaceChildren();

      if (!focused) {
        focusName.textContent = 'Nenhuma amostra';
        focusSub.textContent = 'Adicione ingredientes ao inventário para pesquisar.';
        focusAnalyze.disabled = true;
        focusTranscribe.disabled = true;
        focusTranscribe.textContent = 'Transcrever (' + state.paperCost + ' Papel)';
      } else {
        const effects = focused.effects || [];
        const knownCount = effects.filter(e => e.known).length;
        const totalEff = effects.length || 4;
        const hasUnknown = knownCount < totalEff;
        const incomprehensibleOnly = Boolean(focused.incomprehensibleOnly) && hasUnknown;
        const requiresAdvanced = state.mode === 'basic' && Boolean(focused.requiresAdvancedOnly) && hasUnknown && !incomprehensibleOnly;
        const hasDiscovered = knownCount > 0;

        focusName.textContent = focused.name;
        focusSub.textContent = knownCount + ' de ' + totalEff + ' virtudes reveladas · Tempo: ' + state.durationSeconds + 's' + (focused.count > 0 ? (' · ×' + focused.count) : ' · Sem unidades na bolsa');

        for (let i = 0; i < totalEff; i++) {
          const eff = effects[i];
          const slot = el('div', '', 'v2-rp-slot' + (eff?.known ? ' known' : ((incomprehensibleOnly || requiresAdvanced) ? ' locked' : '')));
          if (eff?.known) {
            slot.textContent = (i + 1) + '. ' + eff.name;
          } else if (incomprehensibleOnly) {
            slot.append(document.createTextNode((i + 1) + '. '), makeTagIcon(RANK_LOCK_ICON_SVG), document.createTextNode(' Patente superior'));
          } else if (requiresAdvanced) {
            slot.append(document.createTextNode((i + 1) + '. '), makeTagIcon(RANK_LOCK_ICON_SVG), document.createTextNode(' Solvente Avançado'));
          } else {
            slot.append(document.createTextNode((i + 1) + '. '), makeTagIcon(MYSTERY_ICON_SVG), document.createTextNode(' ????'));
          }
          focusSlots.append(slot);
        }

        const canAnalyze = !state.pending && !state.activeJob && modeAllowed && hasSolvent && hasUnknown && !incomprehensibleOnly && !requiresAdvanced && focused.count > 0;
        focusAnalyze.disabled = !canAnalyze;
        focusAnalyze.classList.toggle('is-ready', canAnalyze);
        if (!hasUnknown) {
          focusAnalyze.textContent = 'Pesquisa Completa';
        } else if (incomprehensibleOnly) {
          focusAnalyze.textContent = 'Acima da Patente';
        } else if (requiresAdvanced) {
          focusAnalyze.textContent = 'Requer Solvente Avançado';
        } else if (focused.count < 1) {
          focusAnalyze.textContent = 'Sem Amostra na Bolsa';
        } else if (state.activeJob) {
          focusAnalyze.textContent = 'Análise em Curso…';
        } else {
          focusAnalyze.textContent = 'Analisar Amostra';
        }

        focusTranscribe.disabled = state.pending || !canPayScribe || !hasDiscovered;
        focusTranscribe.textContent = 'Transcrever (' + state.paperCost + ' Papel)';
        focusTranscribe.title = 'Custa ' + state.paperCost + 'x Papel e ' + state.charcoalCost + 'x Carvão';
      }

      const transcribeAllBtn = $('transcribe-all');
      if (transcribeAllBtn) {
        transcribeAllBtn.textContent = 'Compêndio Completo (' + state.paperCost + ' Papel + ' + state.charcoalCost + ' Carvão)';
        transcribeAllBtn.disabled = state.pending || !canPayScribe || !state.discovered.length;
      }

      // Ultimo registro
      const histList = $('history-list');
      histList.replaceChildren();
      for (const h of (state.history || []).slice(0, 1)) {
        const row = el('div', '[' + (h.mode === 'advanced' ? 'Avançado' : 'Básico') + '] ' + h.ingredientName + ': ' + h.message,
          'research-history-item' + (h.outcome === 'revealed' ? '' : ' is-fail'));
        histList.append(row);
      }
    }

    async function load() {
      if (isAborted()) return;
      state.pending = true;
      render();
      try {
        const res = await send('researchSnapshot', {});
        if (!isAborted()) applyData(res);
      } catch (err) {
        if (!isAborted()) { state.statusMessage = err?.message || 'Erro ao carregar pesquisa.'; state.statusError = true; }
      } finally {
        state.pending = false;
        if (!isAborted()) render();
      }
    }

    async function startResearch(ingredientDefId) {
      if (isAborted() || state.pending || state.activeJob) return;
      state.pending = true;
      let closed = false;
      render();
      try {
        const res = await send('researchStart', { mode: state.mode, ingredientDefId });
        if (!isAborted() && res && res.ok && res.closeUi) {
          closed = true;
          closeWorkshopUi(context);
          return;
        }
        if (!isAborted()) applyData(res);
      } catch (err) {
        if (!isAborted()) { state.statusMessage = err?.message || 'Falha ao iniciar análise.'; state.statusError = true; }
      } finally {
        state.pending = false;
        if (!closed && !isAborted()) render();
      }
    }

    async function collectJob() {
      if (isAborted() || state.collecting || !state.activeJob) return;
      state.collecting = true;
      try {
        const res = await send('researchCollect', {});
        if (!isAborted()) applyData(res);
      } catch (err) {
        if (!isAborted()) { state.statusMessage = err?.message || 'Falha ao coletar resultado.'; state.statusError = true; }
      } finally {
        state.collecting = false;
        if (!isAborted()) render();
      }
    }

    async function transcribe(ingredientDefId) {
      if (isAborted() || state.pending) return;
      state.pending = true;
      render();
      try {
        const res = await send('researchTranscribe', { ingredientDefId });
        if (!isAborted()) applyData(res);
      } catch (err) {
        if (!isAborted()) { state.statusMessage = err?.message || 'Falha ao transcrever manuscrito.'; state.statusError = true; }
      } finally {
        state.pending = false;
        if (!isAborted()) render();
      }
    }

    async function transcribeAll() {
      if (isAborted() || state.pending || !state.discovered.length) return;
      state.pending = true;
      render();
      try {
        const res = await send('researchTranscribe', { scope: 'compendium' });
        if (!isAborted()) applyData(res);
      } catch (err) {
        if (!isAborted()) { state.statusMessage = err?.message || 'Falha ao transcrever compêndio.'; state.statusError = true; }
      } finally {
        state.pending = false;
        if (!isAborted()) render();
      }
    }

    shell.querySelector('[data-rp-tab="basic"]').addEventListener('click', () => { state.mode = 'basic'; render(); });
    shell.querySelector('[data-rp-tab="advanced"]').addEventListener('click', () => {
      if (!state.isResearcher) {
        state.statusMessage = 'Aparato Avançado exclusivo do cargo Pesquisador (ative o botão Pesquisador para testar).';
        state.statusError = true;
        render();
        return;
      }
      state.mode = 'advanced';
      render();
    });
    $('search').addEventListener('input', e => { state.search = e.target.value || ''; render(); });
    $('hide-complete')?.addEventListener('change', e => { state.hideComplete = Boolean(e.target.checked); render(); });
    $('collect-btn').addEventListener('click', () => void collectJob());
    $('focus-analyze')?.addEventListener('click', () => {
      if (state.focusedId) void startResearch(state.focusedId);
    });
    $('focus-transcribe')?.addEventListener('click', () => {
      if (state.focusedId) void transcribe(state.focusedId);
    });
    $('transcribe-all')?.addEventListener('click', () => void transcribeAll());
    $('close').addEventListener('click', () => closeWorkshopUi(context));
    shell.querySelectorAll('[data-rp-rank]').forEach(btn => btn.addEventListener('click', async () => {
      if (state.pending) return;
      state.pending = true;
      render();
      try {
        await send('setTestRank', { rank: btn.dataset.rpRank });
        const snap = await send('researchSnapshot', {});
        if (!isAborted()) applyData(snap);
      } finally {
        state.pending = false;
        if (!isAborted()) render();
      }
    }));
    $('toggle-researcher')?.addEventListener('click', async () => {
      if (state.pending) return;
      state.pending = true;
      render();
      try {
        const res = await send('setTestResearcher', { enabled: !state.isResearcher });
        if (!isAborted() && res && res.ok) {
          state.isResearcher = Boolean(res.isResearcher);
          if (state.isResearcher) state.mode = 'advanced';
          else if (state.mode === 'advanced') state.mode = 'basic';
          state.statusMessage = state.isResearcher ? 'Cargo de teste ativado: Pesquisador (Aparato Avançado liberado).' : 'Cargo Pesquisador desativado.';
          state.statusError = false;
        }
      } finally {
        state.pending = false;
        if (!isAborted()) render();
      }
    });

    const cleanup = () => {
      if (disposed) return;
      disposed = true;
      if (state.timer) clearInterval(state.timer);
      uiShell?.classList.remove('is-alchemy-workspace');
      container.replaceChildren();
    };
    context.signal?.addEventListener('abort', cleanup, { once: true });
    void load();
    return cleanup;
  }

  function mountAlchemyWorkshop(container, context, options = {}) {
    if (!container || !context || typeof context.request !== 'function') {
      throw new Error('Contexto AetheriusUI inválido para o módulo de Alquimia.');
    }

    const runtimeConfig = window.AetheriusAlchemyWorkshopConfig || {};
    const requestModuleId = options.requestModuleId || runtimeConfig.requestModuleId || 'alchemy';
    const activeView = options.view || window.__aetheriusAlchemyPendingView || 'craft';
    window.__aetheriusAlchemyPendingView = '';
    const portableMode = Boolean(options.portable || window.__aetheriusAlchemyPortable);
    window.__aetheriusAlchemyPortable = false;
    const actionMap = options.actionMap || runtimeConfig.actionMap || null;
    const assetBase = options.assetBase || 'modules/professions/alchemy/assets';
    if (activeView === 'research') return mountResearchDesk(container, context, requestModuleId, assetBase);
    let disposed = false;

    const isAborted = () => disposed || Boolean(context.signal && context.signal.aborted);

    const uiShell = document.getElementById('aetherius-shell');
    uiShell?.classList.add('is-alchemy-workspace');

    const shell = document.createElement('div');
    shell.className = 'ga-old-shell ga-v2';
    shell.innerHTML = `
      <div class="world" aria-hidden="true"></div>
      <main class="workbench" data-ga="workbench">
        <header class="topbar">
          <div class="brand">
            <div class="brand-mark" aria-hidden="true">${makeCodexEmblemSvg('gaWk')}</div>
            <div>
              <h1>O Ofício da Transformação</h1>
            </div>
          </div>

          <nav class="v2-tabs" role="tablist" aria-label="Modos da bancada">
            <button type="button" class="v2-tab active" role="tab" aria-selected="true" data-ga="tab-craft">
              <img class="v2-tab-icon" src="${assetBase}/icons/flask.svg" alt="">
              <span>Destilação de Poções</span>
            </button>
            <button type="button" class="v2-tab" role="tab" aria-selected="false" data-ga="tab-aux">
              <img class="v2-tab-icon" src="${assetBase}/icons/mortar.svg" alt="">
              <span>Ofício Auxiliar &amp; Fórmulas (<b data-ga="aux-tab-count">0</b>)</span>
            </button>
          </nav>

          <div class="identity">
            <div class="rank"><span class="rank-name" data-ga="rank-name">Sem patente</span></div>
            <button type="button" class="close" data-ga="close">Fechar <kbd>Esc</kbd></button>
          </div>
        </header>

        <div class="status-row" data-ga="status-row">
          <span class="status-dot" aria-hidden="true"></span>
          <span data-ga="status">Conectando à bancada de alquimia...</span>
          <span class="portable-badge" data-ga="portable-badge" hidden>KIT PORTÁTIL · −20% potência · +50% tempo · Máx. 2</span>
          <div class="test-rank-bar" data-ga="test-rank-bar" hidden>
            <span class="test-rank-label">Teste:</span>
            <button type="button" class="test-rank-btn" data-test-rank="novice">Novato</button>
            <button type="button" class="test-rank-btn" data-test-rank="apprentice">Aprendiz</button>
            <button type="button" class="test-rank-btn" data-test-rank="adept">Adepto</button>
            <button type="button" class="test-rank-btn" data-test-rank="specialist">Especialista</button>
            <button type="button" class="test-rank-btn" data-test-rank="master">Mestre</button>
          </div>
        </div>

        <div class="v2-workspace">
          <aside class="v2-sidebar">
            <div class="v2-sidebar-pane" data-ga="matter-craft-panel">
              <div class="v2-sec-head">
                <div class="v2-sec-title"><img class="v2-sec-icon" src="${assetBase}/icons/drop.svg" alt=""><span>01. Matéria-Prima</span></div>
                <span data-ga="selection-count" class="v2-sec-meta">0 / 3 selecionados</span>
              </div>
              <label class="v2-search">
                <span class="v2-search-glyph" aria-hidden="true">⌕</span>
                <input data-ga="search" type="search" placeholder="Buscar ingrediente ou efeito..." autocomplete="off" aria-label="Buscar ingrediente ou efeito conhecido">
                <span data-ga="ingredient-count" class="v2-search-count"></span>
              </label>
              <div data-ga="ingredient-list" class="ingredient-list" aria-label="Ingredientes disponíveis"></div>
              <div class="v2-pantry-stats">
                <span>Garrafas: <strong data-ga="bottle-count">0</strong></span>
                <span>Cristalizados: <strong data-ga="crystallized-count">0</strong></span>
                <span>Borras: <strong data-ga="dregs-count">0</strong></span>
                <span class="v2-known-stat">Conhecidos: <strong data-ga="known-count">0</strong></span>
              </div>
            </div>

            <div class="v2-sidebar-pane" data-ga="matter-aux-panel" hidden>
              <div class="v2-sec-head">
                <div class="v2-sec-title"><img class="v2-sec-icon" src="${assetBase}/icons/mortar.svg" alt=""><span>01. Despensa Auxiliar</span></div>
                <span data-ga="aux-pantry-count" class="v2-sec-meta">0 itens</span>
              </div>
              <label class="v2-aux-filter">
                <input type="checkbox" data-ga="aux-only-available">
                <span>Mostrar apenas disponíveis</span>
              </label>
              <div data-ga="aux-pantry-list" class="v2-pantry-list" aria-label="Materiais para fórmulas auxiliares"></div>
              <div class="v2-pantry-stats">
                <span>Garrafas: <strong data-ga="aux-bottle-stat">0</strong></span>
                <span>Cristalizados: <strong data-ga="aux-crystal-stat">0</strong></span>
                <span>Borras: <strong data-ga="aux-dregs-stat">0</strong></span>
              </div>
            </div>
          </aside>

          <section class="v2-stage" data-ga="craft-stage">
            <div class="v2-stage-bg" aria-hidden="true">
              <img class="v2-bg-engraving" src="${assetBase}/alchemy-footer.svg" alt="">
              <svg class="v2-bg-botanical" viewBox="0 0 220 300" fill="none">
                <g stroke="#7db58f" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M196 284 C166 238, 152 192, 168 136 C178 100, 170 64, 146 28" opacity="0.52"/>
                  <path d="M162 214 C132 204, 114 186, 108 164 C134 166, 152 184, 162 214 Z" fill="#4fc787" fill-opacity="0.09" opacity="0.62"/>
                  <path d="M162 172 C188 156, 204 134, 204 108 C180 118, 166 142, 162 172 Z" fill="#c2a56c" fill-opacity="0.08" opacity="0.56"/>
                  <path d="M167 124 C136 112, 118 92, 116 68 C142 74, 158 96, 167 124 Z" fill="#4fc787" fill-opacity="0.08" opacity="0.56"/>
                  <path d="M158 76 C178 62, 190 44, 190 24 C172 34, 160 54, 158 76 Z" fill="#c2a56c" fill-opacity="0.07" opacity="0.48"/>
                </g>
              </svg>
            </div>
            <div class="v2-stage-top">
              <div class="v2-orbit-col">
                <div class="alchemy-orbit" aria-label="Ingredientes selecionados">
                  <div class="orbit-glow" aria-hidden="true"></div>
                  <div class="orbit-aurora orbit-aurora-a" aria-hidden="true">
                    <svg viewBox="0 0 360 360">
                      <defs>
                        <linearGradient id="gaAuraGrad1" x1="0" y1="0" x2="1" y2="1">
                          <stop offset="0%" stop-color="#78dda1" stop-opacity="0"/>
                          <stop offset="45%" stop-color="#78dda1" stop-opacity="0.48"/>
                          <stop offset="75%" stop-color="#e3c685" stop-opacity="0.34"/>
                          <stop offset="100%" stop-color="#e3c685" stop-opacity="0"/>
                        </linearGradient>
                        <linearGradient id="gaAuraGrad2" x1="1" y1="0" x2="0" y2="1">
                          <stop offset="0%" stop-color="#4fc787" stop-opacity="0"/>
                          <stop offset="50%" stop-color="#78dda1" stop-opacity="0.38"/>
                          <stop offset="100%" stop-color="#4fc787" stop-opacity="0"/>
                        </linearGradient>
                      </defs>
                      <ellipse cx="180" cy="180" rx="160" ry="126" transform="rotate(-18 180 180)" fill="none" stroke="url(#gaAuraGrad1)" stroke-width="2.2"/>
                      <ellipse cx="180" cy="180" rx="148" ry="118" transform="rotate(26 180 180)" fill="none" stroke="url(#gaAuraGrad2)" stroke-width="1.6"/>
                      <ellipse cx="180" cy="180" rx="166" ry="136" transform="rotate(64 180 180)" fill="none" stroke="url(#gaAuraGrad1)" stroke-width="1.1" opacity="0.7"/>
                      <circle cx="58" cy="112" r="1.6" fill="#f3dfb0" opacity="0.75"/>
                      <circle cx="304" cy="128" r="1.3" fill="#b7f0cb" opacity="0.65"/>
                      <circle cx="268" cy="296" r="1.5" fill="#e8cf97" opacity="0.65"/>
                      <circle cx="88" cy="284" r="1.2" fill="#9de5ba" opacity="0.55"/>
                      <circle cx="206" cy="38" r="1.4" fill="#f3dfb0" opacity="0.7"/>
                    </svg>
                  </div>
                  <div class="orbit-aurora orbit-aurora-b" aria-hidden="true"></div>
                  <div class="orbit-line orbit-line-a"></div>
                  <div class="orbit-line orbit-line-b"></div>
                  <div class="orbit-line orbit-line-c"></div>
                  <div class="orbit-ring ring-outer"></div>
                  <div class="orbit-ring ring-mid"></div>
                  <div class="orbit-ring ring-inner"></div>
                  <div class="orbit-core"><img src="${assetBase}/icons/alchemy-star.svg" alt=""></div>
                  <button type="button" class="orbit-slot slot-one" data-slot="0" title="Primeiro ingrediente"><span><img src="${assetBase}/icons/herb.svg" alt=""></span><small>Primeiro ingrediente</small></button>
                  <button type="button" class="orbit-slot slot-two" data-slot="1" title="Segundo ingrediente"><span><img src="${assetBase}/icons/flask.svg" alt=""></span><small>Segundo ingrediente</small></button>
                  <button type="button" class="orbit-slot slot-three" data-slot="2" title="Terceiro ingrediente"><span><img src="${assetBase}/icons/mortar.svg" alt=""></span><small>Terceiro ingrediente</small></button>
                </div>
              </div>

              <div class="v2-resonance-col">
                <div class="v2-resonance-header">
                  <h2>02. RESSONÂNCIA ALQUÍMICA</h2>
                  <span data-ga="resonance-phase" class="v2-phase-tag">PREPARAÇÃO</span>
                </div>
                <div class="v2-hairline" aria-hidden="true"><span>✦</span></div>

                <div class="v2-resonance-body">
                  <div data-ga="predicted" class="predicted" hidden>
                    <div class="v2-predicted-top">
                      <div>
                        <div class="result-name" data-ga="result-name"></div>
                        <div class="result-type" data-ga="result-type"></div>
                      </div>
                      <div class="v2-yield-pill">
                        <span data-ga="summary-kind" class="v2-yield-kicker">PREPARADA</span>
                        <strong data-ga="yield">—</strong>
                      </div>
                    </div>
                  </div>
                  <div data-ga="effects" class="effects" aria-live="polite"><div class="empty-state">Selecione 2 ou 3 ingredientes à esquerda para preencher os 3 círculos do anel e despertar a ressonância.</div></div>
                  <div class="v2-recipe-meta">
                    <p data-ga="yield-note" class="yield-note"></p>
                    <div data-ga="summary-lines" class="summary-lines"></div>
                  </div>
                </div>
              </div>
            </div>

            <div class="v2-refine-band">
              <div class="v2-refine-header">
                <h3>03. PROCESSO DE REFINO</h3>
                <span class="v2-refine-hint" data-ga="refine-hint">Preparação padrão: revela e sintetiza sem custo adicional.</span>
              </div>
              <div class="v2-hairline" aria-hidden="true"><span>✦</span></div>
              <div class="processes" role="group" aria-label="Processo alquímico">
                <button type="button" class="process active" data-process="prepare">
                  <span class="process-icon"><img src="${assetBase}/icons/mortar.svg" alt=""></span>
                  <span class="v2-process-copy"><strong>Preparar</strong><small>Síntese padrão</small></span>
                  <svg class="v2-book-arc" viewBox="0 0 220 24" preserveAspectRatio="none" aria-hidden="true">
                    <defs>
                      <linearGradient id="gaBookStroke1" x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stop-color="#c2a56c" stop-opacity="0"/>
                        <stop offset="28%" stop-color="#dec388" stop-opacity="0.72"/>
                        <stop offset="50%" stop-color="#effce8" stop-opacity="1"/>
                        <stop offset="72%" stop-color="#dec388" stop-opacity="0.72"/>
                        <stop offset="100%" stop-color="#c2a56c" stop-opacity="0"/>
                      </linearGradient>
                    </defs>
                    <path d="M 10 11 Q 64 3 110 18 Q 156 3 210 11" fill="none" stroke="url(#gaBookStroke1)" stroke-width="2" stroke-linecap="round"/>
                  </svg>
                </button>
                <button type="button" class="process" data-process="stabilize">
                  <span class="process-icon"><img src="${assetBase}/icons/herb.svg" alt=""></span>
                  <span class="v2-process-copy"><strong>Estabilizar</strong><small>Aprendiz+</small></span>
                  <svg class="v2-book-arc" viewBox="0 0 220 24" preserveAspectRatio="none" aria-hidden="true">
                    <defs>
                      <linearGradient id="gaBookStroke2" x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stop-color="#c2a56c" stop-opacity="0"/>
                        <stop offset="28%" stop-color="#dec388" stop-opacity="0.72"/>
                        <stop offset="50%" stop-color="#effce8" stop-opacity="1"/>
                        <stop offset="72%" stop-color="#dec388" stop-opacity="0.72"/>
                        <stop offset="100%" stop-color="#c2a56c" stop-opacity="0"/>
                      </linearGradient>
                    </defs>
                    <path d="M 10 11 Q 64 3 110 18 Q 156 3 210 11" fill="none" stroke="url(#gaBookStroke2)" stroke-width="2" stroke-linecap="round"/>
                  </svg>
                </button>
                <button type="button" class="process" data-process="purify">
                  <span class="process-icon"><img src="${assetBase}/icons/drop.svg" alt=""></span>
                  <span class="v2-process-copy"><strong>Purificar</strong><small>Especialista+</small></span>
                  <svg class="v2-book-arc" viewBox="0 0 220 24" preserveAspectRatio="none" aria-hidden="true">
                    <defs>
                      <linearGradient id="gaBookStroke3" x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stop-color="#c2a56c" stop-opacity="0"/>
                        <stop offset="28%" stop-color="#dec388" stop-opacity="0.72"/>
                        <stop offset="50%" stop-color="#effce8" stop-opacity="1"/>
                        <stop offset="72%" stop-color="#dec388" stop-opacity="0.72"/>
                        <stop offset="100%" stop-color="#c2a56c" stop-opacity="0"/>
                      </linearGradient>
                    </defs>
                    <path d="M 10 11 Q 64 3 110 18 Q 156 3 210 11" fill="none" stroke="url(#gaBookStroke3)" stroke-width="2" stroke-linecap="round"/>
                  </svg>
                </button>
                <button type="button" class="process" data-process="concentrate">
                  <span class="process-icon"><img src="${assetBase}/icons/flask.svg" alt=""></span>
                  <span class="v2-process-copy"><strong>Concentrar</strong><small>Especialista+</small></span>
                  <svg class="v2-book-arc" viewBox="0 0 220 24" preserveAspectRatio="none" aria-hidden="true">
                    <defs>
                      <linearGradient id="gaBookStroke4" x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stop-color="#c2a56c" stop-opacity="0"/>
                        <stop offset="28%" stop-color="#dec388" stop-opacity="0.72"/>
                        <stop offset="50%" stop-color="#effce8" stop-opacity="1"/>
                        <stop offset="72%" stop-color="#dec388" stop-opacity="0.72"/>
                        <stop offset="100%" stop-color="#c2a56c" stop-opacity="0"/>
                      </linearGradient>
                    </defs>
                    <path d="M 10 11 Q 64 3 110 18 Q 156 3 210 11" fill="none" stroke="url(#gaBookStroke4)" stroke-width="2" stroke-linecap="round"/>
                  </svg>
                </button>
              </div>
              <div data-ga="process-options" class="process-options"></div>
            </div>

            <div class="v2-craft-dock">
              <div class="craft-modifiers" data-ga="craft-modifiers">
                <div class="bottle-switch" role="group" aria-label="Tipo de frasco">
                  <button type="button" class="bottle-opt active" data-bottle="normal">Frasco Comum (<b data-ga="normal-bottle-chip">0</b>)</button>
                  <button type="button" class="bottle-opt" data-bottle="crystallized" title="Consome Frasco Cristalizado e concede +20% de duração">Cristalizado +20% (<b data-ga="crystal-bottle-chip">0</b>)</button>
                </div>
                <label class="sign-toggle" data-ga="sign-wrap">
                  <input type="checkbox" data-ga="sign-potion">
                  <span>Assinar <small data-ga="signer-hint"></small></span>
                </label>
              </div>

              <div class="stepper" role="group" aria-label="Quantidade de operações">
                <button type="button" data-ga="qty-minus" aria-label="Diminuir operações">−</button>
                <output data-ga="quantity">1</output>
                <button type="button" data-ga="qty-plus" aria-label="Aumentar operações">+</button>
                <button type="button" data-ga="qty-max" class="v2-qty-max">Máx.</button>
              </div>

              <button type="button" data-ga="craft-button" class="craft-button" disabled>
                <span class="button-glyph"><img src="${assetBase}/icons/flask.svg" alt=""></span>
                <span data-ga="craft-label">Aguardando Combinação</span>
              </button>
            </div>
            <div data-ga="progress-wrap" class="progress-wrap" hidden>
              <div class="progress-label"><span data-ga="progress-stage">Produzindo...</span><strong data-ga="progress-time">0 s</strong></div>
              <div class="progress-track"><div data-ga="progress-fill"></div></div>
            </div>
          </section>

          <section class="v2-stage v2-aux-stage" data-ga="aux-craft" hidden>
            <div class="v2-aux-header">
              <div>
                <h2>OFÍCIO AUXILIAR &amp; FÓRMULAS</h2>
                <p>Reciclagem de borras, frascos cristalizados e solventes de pesquisa.</p>
              </div>
              <span class="v2-phase-tag" data-ga="aux-status">RECICLAGEM, FRASCOS &amp; SOLVENTES</span>
            </div>
            <div class="v2-hairline" aria-hidden="true"><span>✦</span></div>
            <div class="aux-list" data-ga="aux-list"></div>
          </section>
        </div>
      </main>
    `;

    container.replaceChildren(shell);

    const $ = key => shell.querySelector(`[data-ga="${key}"]`);
    const node = (tag, text, className) => {
      const element = document.createElement(tag);
      if (text !== undefined && text !== null) element.textContent = String(text);
      if (className) element.className = className;
      return element;
    };

    const state = {
      revision: 0,
      rank: 0,
      alchemy: null,
      bottles: 0,
      ingredients: [],
      selected: [],
      quantity: 1,
      process: null,
      preview: null,
      remove: null,
      stabilize: null,
      target: null,
      reagent: null,
      pending: false,
      connected: false,
      crafting: false,
      craftTimer: null,
      visibleLimit: 24,
      testRanksEnabled: false,
      ingredientsSeq: 0,
      portable: portableMode,
      bottleType: 'normal',
      signPotion: false,
      crystallizedBottles: 0,
      dregsCount: 0,
      auxiliaryRecipes: [],
      characterName: '',
      canSignPotion: false,
      subTab: 'craft',
      auxOnlyAvailable: false
    };

    const effectName = effect => (effect.known ? effect.name : '????');
    const lock = () => !state.connected || state.pending || state.crafting;
    const notify = (message, error = false) => {
      const statusEl = $('status');
      const rowEl = $('status-row');
      if (statusEl) statusEl.textContent = String(message || '');
      if (rowEl) rowEl.classList.toggle('error', Boolean(error));
    };

    function mapAction(action) {
      if (actionMap && typeof actionMap[action] === 'string') return actionMap[action];
      return action;
    }

    async function sendIntent(action, payload = {}) {
      const mapped = mapAction(action);
      const body = runtimeConfig.testKit
        ? Object.assign({ profession: 'alchemist' }, payload || {})
        : (payload || {});
      return context.request(requestModuleId, mapped, body);
    }

    function normalizeIngredients(rawList) {
      if (!Array.isArray(rawList)) return [];
      return rawList.map(item => ({
        ...item,
        id: item.definitionId || item.id
      }));
    }

    function normalizePreview(rawPreview) {
      if (!rawPreview) return null;
      return {
        ...rawPreview,
        effects: Array.isArray(rawPreview.effects)
          ? rawPreview.effects.map(eff => ({
              ...eff,
              id: eff.effectId || eff.id
            }))
          : []
      };
    }

    function applyServerPayload(res) {
      if (!res || typeof res !== 'object') return;
      if (validCount(res.revision)) state.revision = res.revision;
      if (res.rank !== undefined) state.rank = rankToIndex(res.rank);
      if (Number.isFinite(res.alchemy)) state.alchemy = res.alchemy;
      if (typeof res.testRanksEnabled === 'boolean') state.testRanksEnabled = res.testRanksEnabled;
      if (validCount(res.bottles)) state.bottles = res.bottles;
      if (validCount(res.crystallizedBottles)) state.crystallizedBottles = res.crystallizedBottles;
      if (validCount(res.dregsCount)) state.dregsCount = res.dregsCount;
      if (Array.isArray(res.auxiliaryRecipes)) state.auxiliaryRecipes = res.auxiliaryRecipes;
      if (typeof res.characterName === 'string') state.characterName = res.characterName;
      if (typeof res.canSignPotion === 'boolean') state.canSignPotion = res.canSignPotion;
      if (typeof res.portable === 'boolean') state.portable = res.portable;
      if (state.portable) state.subTab = 'craft';
      if (state.portable || (state.bottleType === 'crystallized' && state.crystallizedBottles < 1)) {
        state.bottleType = 'normal';
      }
      if (state.portable && state.quantity > 2) state.quantity = 2;
      if (Array.isArray(res.ingredients)) {
        const hasMorePages = res.ingredientsNextOffset !== null && res.ingredientsNextOffset !== undefined;
        const firstPage = normalizeIngredients(res.ingredients);
        if (!hasMorePages) {
          state.ingredients = firstPage;
          const ownedIds = new Set(state.ingredients.map(i => i.id));
          state.selected = state.selected.filter(id => ownedIds.has(id));
        } else {
          if (state.ingredients.length === 0) {
            state.ingredients = firstPage;
          }
          void fetchRemainingIngredients(firstPage, res.ingredientsNextOffset);
        }
      }
    }

    async function fetchRemainingIngredients(initialChunk, nextOffset) {
      let accumulated = Array.isArray(initialChunk) ? initialChunk.slice() : [];
      let offset = nextOffset;
      const seq = ++state.ingredientsSeq;
      while (offset !== null && offset !== undefined && !isAborted() && seq === state.ingredientsSeq) {
        const page = await sendIntent('ingredientsPage', { offset });
        if (isAborted() || seq !== state.ingredientsSeq || !page || page.ok === false || !Array.isArray(page.ingredients)) return;
        accumulated = accumulated.concat(normalizeIngredients(page.ingredients));
        if (state.ingredients.length < accumulated.length) {
          state.ingredients = accumulated.slice();
          renderIngredients();
        }
        offset = page.ingredientsNextOffset;
      }
      if (!isAborted() && seq === state.ingredientsSeq) {
        state.ingredients = accumulated;
        const ownedIds = new Set(state.ingredients.map(i => i.id));
        state.selected = state.selected.filter(id => ownedIds.has(id));
        render();
      }
    }

    async function switchTestRank(rankKey) {
      if (isAborted() || state.pending || state.crafting) return;
      state.pending = true;
      renderControls();
      try {
        const res = await sendIntent('setTestRank', { rank: rankKey });
        if (isAborted()) return;
        if (!res || res.ok === false) {
          notify(res?.message || 'Não foi possível alterar a patente de teste.', true);
          return;
        }
        applyServerPayload(res);
        state.preview = null;
        state.process = null;
        state.pending = false;
        await loadSnapshot();
        notify('Patente de teste alterada para ' + (RANKS[state.rank] || rankKey) + ' (Alquimia ' + Math.floor(state.alchemy || 0) + ').', false);
      } catch (err) {
        if (!isAborted()) notify(err?.message || 'Falha ao alterar patente de teste.', true);
      } finally {
        state.pending = false;
        if (!isAborted()) render();
      }
    }

    async function loadSnapshot() {
      if (isAborted() || state.pending) return;
      state.pending = true;
      renderControls();
      try {
        const res = await sendIntent('snapshot', { portable: state.portable });
        if (isAborted()) return;
        if (!res || res.ok === false) {
          state.connected = false;
          notify(
            isStandbyError(res?.code || res?.message)
              ? (res?.reason || res?.message || 'Sistema de Alquimia em espera no servidor.')
              : (res?.message || 'Não foi possível carregar a bancada.'),
            true
          );
        } else {
          state.connected = true;
          applyServerPayload(res);
          notify(res.message || 'Bancada pronta. Selecione dois ou três ingredientes.', false);
        }
      } catch (err) {
        if (isAborted()) return;
        state.connected = false;
        notify(err?.message || 'Falha de comunicação com o servidor.', true);
      } finally {
        state.pending = false;
        if (!isAborted()) render();
      }
    }

    async function prepare() {
      if (isAborted() || state.pending || state.crafting || state.selected.length < 2) return;
      state.preview = null;
      state.pending = true;
      notify('Consultando receita no servidor...', false);
      render();
      try {
        const res = await sendIntent('prepare', {
          ingredients: state.selected,
          operations: state.quantity,
          removeEffect: state.remove,
          stabilizeEffect: state.stabilize,
          concentrateEffect: state.target,
          reagent: state.reagent,
          bottleType: state.portable ? 'normal' : state.bottleType,
          signPotion: Boolean(state.signPotion),
          portable: Boolean(state.portable)
        });
        if (isAborted()) return;
        if (!res || res.ok === false) {
          state.preview = null;
          notify(res?.message || 'Não foi possível preparar esta combinação.', true);
        } else {
          applyServerPayload(res);
          state.preview = normalizePreview(res.preview);
          notify(res.message || 'Preparação validada. Nenhum item consumido.', false);
        }
      } catch (err) {
        if (isAborted()) return;
        state.preview = null;
        notify(err?.message || 'Falha ao preparar combinação.', true);
      } finally {
        state.pending = false;
        if (!isAborted()) render();
      }
    }

    async function finalizeCraft(token) {
      if (isAborted() || !token) return;
      state.pending = true;
      notify('Confirmando produção no servidor...', false);
      renderControls();
      try {
        const res = await sendIntent('craft', { token });
        if (isAborted()) return;
        if (!res || res.ok === false) {
          state.preview = null;
          notify(res?.message || 'Produção recusada pelo servidor.', true);
        } else {
          applyServerPayload(res);
          state.preview = null;
          notify(res.message || 'Produção concluída.', Boolean(res.crafted?.failed));
          context.toast?.(res.message || 'Produção concluída.');
        }
      } catch (err) {
        if (isAborted()) return;
        state.preview = null;
        notify(err?.message || 'Tempo esgotado na confirmação.', true);
      } finally {
        state.pending = false;
        if (!isAborted()) render();
      }
    }

    async function craftAuxiliary(recipeId) {
      if (isAborted() || state.pending || state.crafting || state.portable || !recipeId) return;
      state.pending = true;
      notify('Executando ofício auxiliar...', false);
      renderControls();
      try {
        const res = await sendIntent('craftAux', { recipeId });
        if (isAborted()) return;
        if (!res || res.ok === false) {
          notify(res?.message || 'Não foi possível concluir o ofício auxiliar.', true);
        } else {
          applyServerPayload(res);
          state.preview = null;
          notify(res.message || 'Ofício auxiliar concluído.', false);
          context.toast?.(res.message || 'Ofício auxiliar concluído.');
        }
      } catch (err) {
        if (isAborted()) return;
        notify(err?.message || 'Falha no ofício auxiliar.', true);
      } finally {
        state.pending = false;
        if (!isAborted()) render();
      }
    }

    function invalidate() {
      state.preview = null;
      state.remove = null;
      state.stabilize = null;
      state.target = null;
      state.reagent = null;
      state.process = null;
      render();
    }

    function selectIngredient(id) {
      if (state.pending || state.crafting) return;
      if (state.selected.includes(id)) {
        state.selected = state.selected.filter(value => value !== id);
      } else if (state.selected.length < 3) {
        state.selected.push(id);
      } else {
        notify('Selecione no máximo três ingredientes.');
        return;
      }
      invalidate();
    }

    function renderIngredients() {
      const searchInput = $('search');
      const query = normalizeSearchText((searchInput ? searchInput.value : '').trim());
      const filtered = state.ingredients.filter(item =>
        normalizeSearchText(item.name).includes(query) ||
        (item.effects || []).some(effect =>
          effect.known && normalizeSearchText(effect.name).includes(query)));
      const selectedKnown = new Set();
      if (state.selected.length > 0 && state.selected.length < 3) {
        for (const selId of state.selected) {
          const selItem = state.ingredients.find(it => it.id === selId);
          for (const eff of selItem?.effects || []) {
            if (eff.known && (eff.effectId || eff.name)) {
              selectedKnown.add(String(eff.effectId || eff.name));
            }
          }
        }
      }
      const list = $('ingredient-list');
      const scrollTop = list.scrollTop;
      list.replaceChildren();
      const limit = Math.min(state.visibleLimit, filtered.length);
      for (const item of filtered.slice(0, limit)) {
        const isSelected = state.selected.includes(item.id);
        const hasSynergy = !isSelected && selectedKnown.size > 0 && (item.effects || []).some(
          eff => eff.known && selectedKnown.has(String(eff.effectId || eff.name))
        );
        const button = node('button', '', 'ingredient-card');
        button.type = 'button';
        button.disabled = lock() || (state.selected.length >= 3 && !isSelected);
        button.classList.toggle('selected', isSelected);
        button.classList.toggle('synergy', hasSynergy);
        button.setAttribute('aria-pressed', String(isSelected));
        const head = node('div', '', 'ingredient-card-head');
        const titleWrap = node('div', '', 'ingredient-title-wrap');
        titleWrap.append(node('span', item.name, 'ingredient-name'));
        if (hasSynergy) {
          titleWrap.append(node('span', '• RESSONÂNCIA', 'synergy-pill'));
        }
        head.append(titleWrap, node('b', '×' + item.count));
        const tags = node('div', '', 'effect-tags');
        for (const effect of item.effects || []) {
          const lockedByRank = isEffectLockedByRank(effect, state.rank);
          const tag = document.createElement('span');
          if (!effect.known) {
            tag.className = 'unknown-pill';
            tag.append(makeTagIcon(MYSTERY_ICON_SVG), document.createTextNode('????'));
          } else if (lockedByRank) {
            tag.className = 'tier-locked';
            tag.title = 'Conhecido, mas exige patente ' + (TIER_REQUIRED_RANK[effect.tier] || 'superior') + ' (Tier ' + effect.tier + ') para sintetizar.';
            tag.append(makeTagIcon(RANK_LOCK_ICON_SVG), document.createTextNode(effect.name));
          } else {
            tag.className = 'known-pill';
            tag.textContent = effect.name;
          }
          tags.append(tag);
        }
        button.append(head, tags);
        button.addEventListener('click', () => selectIngredient(item.id));
        list.append(button);
      }
      if (!filtered.length) {
        list.append(node('div', state.connected ? 'Nenhum ingrediente encontrado.' : 'Aguardando inventário do jogo.', 'no-results'));
      }
      list.scrollTop = scrollTop;
      $('ingredient-count').textContent = filtered.length + ' disponíveis';
      $('selection-count').textContent = state.selected.length + ' / 3 selecionados';
      $('known-count').textContent = String(state.ingredients.reduce(
        (total, item) => total + (item.effects || []).filter(effect => effect.known).length, 0));
      $('bottle-count').textContent = String(state.bottles);
      $('crystallized-count').textContent = String(state.crystallizedBottles);
      $('dregs-count').textContent = String(state.dregsCount);
      $('normal-bottle-chip').textContent = String(state.bottles);
      $('crystal-bottle-chip').textContent = String(state.crystallizedBottles);
    }

    function renderOrbit() {
      shell.querySelectorAll('.orbit-slot').forEach((button, index) => {
        const id = state.selected[index];
        const ingredient = state.ingredients.find(item => item.id === id);
        button.classList.toggle('filled', !!ingredient);
        button.querySelector('small').textContent = ingredient
          ? ingredient.name
          : ['Primeiro ingrediente', 'Segundo ingrediente', 'Terceiro ingrediente'][index];
        button.title = ingredient ? 'Remover ' + ingredient.name : 'Selecione um ingrediente em Matéria';
        button.disabled = lock() || !ingredient;
      });
    }

    function renderEffects() {
      const box = $('effects');
      box.replaceChildren();
      const effects = (state.preview && Array.isArray(state.preview.effects))
        ? state.preview.effects.filter(effect => !effect.removed)
        : [];
      const knownEffects = effects.filter(effect => effect.known);
      if (!state.preview) {
        box.hidden = false;
        box.append(node('div', state.selected.length < 2
          ? 'Selecione 2 ou 3 ingredientes à esquerda para preencher os 3 círculos do anel e despertar a ressonância.'
          : 'Escolha um processo de refino para revelar as virtudes em ressonância.', 'empty-state'));
      } else if (!knownEffects.length) {
        box.hidden = true;
      } else {
        box.hidden = false;
        for (const effect of knownEffects) {
          const row = node('div', '', 'effect-row');
          const badge = node('span', '', 'effect-badge' + (effect.hostile ? ' harmful' : ''));
          const lockedByRank = isEffectLockedByRank(effect, state.rank);
          const label = node('strong', '');
          if (lockedByRank) {
            label.append(makeTagIcon(RANK_LOCK_ICON_SVG), document.createTextNode(effectName(effect)));
            row.classList.add('tier-locked');
            row.title = 'Exige patente ' + (TIER_REQUIRED_RANK[effect.tier] || 'superior');
          } else {
            label.textContent = effectName(effect);
          }
          const parts = [];
          if (effect.magnitude != null)
            parts.push(Number(effect.magnitude).toLocaleString('pt-BR', { maximumFractionDigits: 2 }));
          if (effect.duration != null) parts.push(effect.duration + ' s');
          if (effect.concentrated) parts.push('Concentrada');
          if (effect.stabilized) parts.push('Estabilizada');
          row.append(badge, label, node('span', parts.join(' · '), 'measure'));
          box.append(row);
        }
      }
      $('predicted').hidden = !state.preview;
      if (state.preview) {
        $('result-name').textContent = state.preview.productName || 'Produto alquímico';
        $('result-type').textContent = 'Resultado previsto: ' + (state.preview.productType || 'desconhecido');
      }
      $('resonance-phase').textContent = state.preview ? 'RESSONÂNCIA ATIVA' : 'PREPARAÇÃO';
    }

    function makeField(labelText, id, choices, current, onChange) {
      const row = node('div', '', 'field-row');
      const label = node('label', labelText);
      label.htmlFor = id;
      const select = document.createElement('select');
      select.id = id;
      for (const [value, text] of choices) {
        const option = node('option', text);
        option.value = value;
        select.append(option);
      }
      select.value = current || '';
      select.disabled = lock() || choices.length < 2;
      select.addEventListener('change', event => onChange(event.target.value));
      row.append(label, select);
      return row;
    }

    function renderProcessOptions() {
      const box = $('process-options');
      box.replaceChildren();
      const preview = state.preview;
      const known = (preview && Array.isArray(preview.effects))
        ? preview.effects.filter(effect => effect.known)
        : [];
      if (state.process === 'prepare' || !state.process) {
        return;
      }
      if (!preview) {
        box.append(node('p', 'Prepare a receita para escolher uma virtude.', 'option-note'));
        return;
      }
      if (state.process === 'stabilize') {
        const choices = [['', 'Não estabilizar']];
        for (const effect of known.filter(value => value.canRefine))
          choices.push([effect.id, effectName(effect)]);
        box.append(makeField('Virtude indesejada a reduzir', 'ga-stabilize-effect', choices, state.stabilize, value => {
          state.stabilize = value || null;
          if (state.stabilize) state.remove = null;
          void prepare();
        }));
      }
      if (state.process === 'purify') {
        const choices = [['', 'Não remover']];
        for (const effect of known.filter(value => value.canRefine))
          choices.push([effect.id, effectName(effect)]);
        box.append(makeField('Qual virtude deseja remover?', 'ga-remove-effect', choices, state.remove, value => {
          state.remove = value || null;
          if (state.remove) state.stabilize = null;
          if (state.remove === state.target) {
            state.target = null;
            state.reagent = null;
          }
          void prepare();
        }));
      }
      if (state.process === 'concentrate') {
        const choices = [['', 'Não concentrar']];
        for (const effect of known.filter(value => !value.removed && value.canConcentrate))
          choices.push([effect.id, effectName(effect)]);
        box.append(makeField('Virtude a concentrar', 'ga-target-effect', choices, state.target, value => {
          state.target = value || null;
          state.reagent = null;
          if (!state.target) void prepare();
          else render();
        }));
        const effect = (Array.isArray(preview.effects) ? preview.effects : [])
          .find(value => String(value.id) === String(state.target));
        const reagents = [['', 'Escolha o reagente']];
        for (const id of effect?.reagents || []) {
          const ingredient = state.ingredients.find(value => value.id === id);
          if (ingredient) reagents.push([id, ingredient.name]);
        }
        box.append(makeField('Reagente adicional', 'ga-reagent', reagents, state.reagent, value => {
          state.reagent = value || null;
          if (state.target && state.reagent) void prepare();
          else render();
        }));
        box.append(node('p', 'Uma unidade extra por operação. Não gera novas virtudes.', 'option-note'));
      }
    }

    function renderSummary() {
      const preview = state.preview;
      const box = $('summary-lines');
      box.replaceChildren();
      if (!preview) {
        $('summary-kind').textContent = 'AGUARDANDO';
        $('yield').textContent = '—';
        $('yield-note').textContent = state.portable
          ? 'Kit Portátil: −20% potência, +50% tempo, máx. 2 operações.'
          : '';
      } else {
        for (const item of preview.costs || []) {
          const row = node('span', item.name + ' (' + item.required + ' / ' + item.available + ')', 'summary-line-chip');
          box.append(row);
        }
        $('summary-kind').textContent = String(preview.productType || 'PREPARADA').toLocaleUpperCase('pt-BR');
        if (preview.dregsOutputCount > 0 && preview.outputCount === 0) {
          $('yield').textContent = preview.dregsOutputCount + '× Borra Alquímica';
          $('yield-note').textContent = 'Mistura falha prevista: gera 1× Borra Alquímica por operação (garrafa consumida).';
        } else {
          $('yield').textContent = preview.outputCount + (preview.outputCount === 1 ? ' unidade' : ' unidades');
          $('yield-note').textContent = preview.doubleToil
            ? 'Double Toil and Trouble incluído uma vez na produção prevista.'
            : 'Ingredientes consumidos ao finalizar a produção.';
        }
      }
      $('quantity').textContent = String(state.quantity);
    }

    function renderControls() {
      const locked = lock();
      const preview = state.preview;
      const requirements = {
        prepare: state.rank >= 1 && state.selected.length >= 2,
        stabilize: !state.portable && state.rank >= 2 && !!preview?.canStabilize,
        purify: !state.portable && state.rank >= 4 && !!preview?.canPurify,
        concentrate: !state.portable && state.rank >= 4 && !!preview?.canConcentrate
      };
      shell.querySelectorAll('.process').forEach(button => {
        const key = button.dataset.process;
        button.disabled = locked || !requirements[key];
        const active = key === state.process;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
      });
      const reasons = {
        prepare: state.rank < 1 ? 'Requer patente Novato.' : 'Preparação padrão: revela e sintetiza sem custo adicional.',
        stabilize: state.portable ? 'Indisponível no Kit Portátil.' : (state.rank < 2 ? 'Requer patente Aprendiz ou superior.' : (preview?.stabilizeReason || 'Reduz o efeito colateral de uma virtude indesejada.')),
        purify: state.portable ? 'Indisponível no Kit Portátil.' : (state.rank < 4 ? 'Requer patente Especialista ou superior.' : (preview?.purifyReason || 'Remove completamente uma virtude conhecida.')),
        concentrate: state.portable ? 'Indisponível no Kit Portátil.' : (state.rank < 4 ? 'Requer patente Especialista ou superior.' : (preview?.concentrateReason || 'Concentra uma virtude consumindo reagente adicional.'))
      };
      const shortLabels = {
        prepare: state.rank < 1 ? 'Novato+' : 'Síntese padrão',
        stabilize: state.portable ? 'Kit Portátil' : (state.rank < 2 ? 'Aprendiz+' : (preview?.canStabilize ? 'Reduz colateral' : 'Aprendiz+')),
        purify: state.portable ? 'Kit Portátil' : (state.rank < 4 ? 'Especialista+' : (preview?.canPurify ? 'Remove colateral' : 'Especialista+')),
        concentrate: state.portable ? 'Kit Portátil' : (state.rank < 4 ? 'Especialista+' : (preview?.canConcentrate ? 'Potencializa efeito' : 'Especialista+'))
      };
      for (const key of Object.keys(reasons)) {
        const procBtn = shell.querySelector('.process[data-process="' + key + '"]');
        const small = procBtn?.querySelector('small');
        if (procBtn) procBtn.title = reasons[key];
        if (small) small.textContent = shortLabels[key];
      }
      const refineHint = $('refine-hint');
      if (refineHint) {
        refineHint.textContent = reasons[state.process || 'prepare'] || reasons.prepare;
      }

      const listAux = Array.isArray(state.auxiliaryRecipes) ? state.auxiliaryRecipes : [];
      if (state.portable) state.subTab = 'craft';
      const tabCraft = $('tab-craft');
      const tabAux = $('tab-aux');
      const auxTabCount = $('aux-tab-count');
      if (auxTabCount) auxTabCount.textContent = String(listAux.length);
      if (tabCraft) {
        const isCraft = state.subTab === 'craft';
        tabCraft.classList.toggle('active', isCraft);
        tabCraft.setAttribute('aria-selected', String(isCraft));
      }
      if (tabAux) {
        const isAux = state.subTab === 'aux' && !state.portable;
        tabAux.classList.toggle('active', isAux);
        tabAux.setAttribute('aria-selected', String(isAux));
        tabAux.disabled = Boolean(state.portable);
        tabAux.title = state.portable ? 'Indisponível no Kit Portátil' : 'Reciclagem, Frascos e Solventes';
      }
      const matterCraft = $('matter-craft-panel');
      const matterAux = $('matter-aux-panel');
      const craftStage = $('craft-stage');
      const auxCraft = $('aux-craft');
      const showingAux = state.subTab === 'aux' && !state.portable;
      if (matterCraft) matterCraft.hidden = showingAux;
      if (matterAux) matterAux.hidden = !showingAux;
      if (craftStage) craftStage.hidden = showingAux;
      if (auxCraft) auxCraft.hidden = !showingAux;

      if (state.portable) {
        state.bottleType = 'normal';
        if (state.quantity > 2) state.quantity = 2;
      }
      shell.querySelectorAll('.bottle-opt').forEach(button => {
        const bType = button.dataset.bottle;
        button.classList.toggle('active', bType === state.bottleType);
        button.disabled = locked || state.portable || (bType === 'crystallized' && state.crystallizedBottles < 1);
      });
      const canSign = Boolean(state.canSignPotion || state.rank >= 4);
      const signInput = $('sign-potion');
      const signerHint = $('signer-hint');
      if (!canSign) state.signPotion = false;
      if (signInput) {
        signInput.checked = Boolean(state.signPotion && canSign);
        signInput.disabled = locked || !canSign;
      }
      if (signerHint) {
        signerHint.textContent = canSign
          ? (state.characterName ? '· ' + state.characterName : '')
          : '(Espec.+)';
      }
      renderAuxiliaryRecipes(locked);
      $('qty-minus').disabled = locked || state.quantity <= 1;
      $('qty-plus').disabled = locked || (state.portable && state.quantity >= 2);
      $('qty-max').disabled = locked || !preview || preview.maxOperations < 1;
      const selectedOption = state.process === 'prepare' ||
        (state.process === 'stabilize' && !!state.stabilize) ||
        (state.process === 'purify' && !!state.remove) ||
        (state.process === 'concentrate' && !!state.target && !!state.reagent);
      const ready = !!preview?.canFinalize && !!preview?.token && selectedOption;
      $('craft-button').disabled = locked || !ready;
      $('craft-button').classList.toggle('is-ready', !locked && ready);
      $('craft-label').textContent = state.pending
        ? 'Aguardando resposta…'
        : (state.crafting ? 'Produção em andamento…' : (ready ? 'Iniciar produção' : 'Aguardando Combinação'));
      renderProcessOptions();
    }

    function renderAuxiliaryRecipes(locked) {
      const box = $('aux-list');
      const statusEl = $('aux-status');
      if (!box) return;
      box.replaceChildren();
      if (statusEl) {
        statusEl.textContent = state.portable ? 'INDISPONÍVEL NO KIT PORTÁTIL' : 'RECICLAGEM, FRASCOS & SOLVENTES';
      }
      const list = Array.isArray(state.auxiliaryRecipes) ? state.auxiliaryRecipes : [];

      // Despensa auxiliar à esquerda: apenas os materiais consumidos/requeridos pelas fórmulas
      const pantryBox = $('aux-pantry-list');
      const pantryCountEl = $('aux-pantry-count');
      const pantryFilter = $('aux-only-available');
      if (pantryFilter) pantryFilter.checked = Boolean(state.auxOnlyAvailable);
      if (pantryBox) {
        pantryBox.replaceChildren();
        const materials = new Map();
        for (const recipe of list) {
          for (const inp of recipe.inputs || []) {
            const key = String(inp.key || inp.name);
            if (!materials.has(key)) {
              materials.set(key, { name: inp.name, count: Number(inp.available || 0), requiredTool: false });
            }
          }
          if (recipe.requiredItem?.key) {
            const rKey = String(recipe.requiredItem.key);
            if (!materials.has(rKey)) {
              materials.set(rKey, {
                name: recipe.requiredItem.name || rKey,
                count: recipe.requiredItem.owned ? 1 : 0,
                requiredTool: true
              });
            }
          }
        }
        const sortedMats = Array.from(materials.values()).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
        const visibleMats = state.auxOnlyAvailable ? sortedMats.filter(m => m.count > 0) : sortedMats;
        if (pantryCountEl) pantryCountEl.textContent = visibleMats.length + ' materiais';
        for (const mat of visibleMats) {
          const item = node('div', '', 'v2-pantry-item' + (mat.count > 0 ? ' is-owned' : ' is-empty'));
          const left = node('span', mat.name + (mat.requiredTool ? ' (Requisito)' : ''));
          const right = node('strong', mat.requiredTool ? (mat.count > 0 ? 'Presente' : 'Ausente') : ('×' + mat.count));
          item.append(left, right);
          pantryBox.append(item);
        }
        if (!visibleMats.length) {
          pantryBox.append(node('div', 'Nenhum material disponível no momento.', 'no-results'));
        }
        if ($('aux-bottle-stat')) $('aux-bottle-stat').textContent = String(state.bottles);
        if ($('aux-crystal-stat')) $('aux-crystal-stat').textContent = String(state.crystallizedBottles);
        if ($('aux-dregs-stat')) $('aux-dregs-stat').textContent = String(state.dregsCount);
      }

      const filteredRecipes = state.auxOnlyAvailable ? list.filter(r => r.canCraft) : list;
      if (!filteredRecipes.length) {
        box.append(node('p', state.auxOnlyAvailable
          ? 'Nenhuma fórmula auxiliar disponível com os materiais atuais.'
          : 'Nenhuma receita auxiliar disponível.', 'option-note'));
        return;
      }
      for (const recipe of filteredRecipes) {
        const row = node('div', '', 'aux-item' + (recipe.canCraft ? ' is-ready' : ' is-locked'));
        const head = node('div', '', 'aux-item-head');
        const title = node('strong', recipe.name);
        const outBadge = node('span', '×' + (recipe.outputCount || 1), 'aux-out-badge');
        head.append(title, outBadge);
        const info = node('div', '', 'aux-info');
        if (recipe.description) info.append(node('p', recipe.description, 'aux-desc'));
        const reqList = node('div', '', 'aux-req-list');
        for (const inp of recipe.inputs || []) {
          const ok = Number(inp.available || 0) >= Number(inp.required || 1);
          const chip = node('span', `${inp.required}× ${inp.name} (${inp.available})`, 'aux-req-chip' + (ok ? ' has-stock' : ' missing-stock'));
          reqList.append(chip);
        }
        if (recipe.requiredItem) {
          const chip = node('span', 'Requer: ' + recipe.requiredItem.name, 'aux-req-chip' + (recipe.requiredItem.owned ? ' has-stock' : ' missing-stock'));
          reqList.append(chip);
        }
        info.append(reqList);
        if (recipe.reason) {
          info.append(node('small', recipe.reason, 'aux-lock-reason'));
        }
        const btn = node('button', 'Criar', 'aux-btn');
        btn.type = 'button';
        btn.disabled = locked || state.portable || !recipe.canCraft;
        btn.title = state.portable ? 'Indisponível no Kit Portátil' : (recipe.reason || recipe.description || '');
        btn.addEventListener('click', () => { void craftAuxiliary(recipe.id); });
        row.append(head, info, btn);
        box.append(row);
      }
    }

    function renderTestRankButtons() {
      const bar = $('test-rank-bar');
      if (!bar) return;
      bar.hidden = !state.testRanksEnabled;
      if (!state.testRanksEnabled) return;
      const activeKey = RANK_ORDER[state.rank] || 'none';
      bar.querySelectorAll('[data-test-rank]').forEach(btn => {
        const key = btn.dataset.testRank;
        btn.classList.toggle('active', key === activeKey);
        btn.disabled = lock();
      });
    }

    function render() {
      if (isAborted()) return;
      shell.classList.toggle('is-portable-kit', Boolean(state.portable));
      const pBadge = $('portable-badge');
      if (pBadge) pBadge.hidden = !state.portable;
      renderIngredients();
      renderOrbit();
      renderEffects();
      renderSummary();
      renderControls();
      renderTestRankButtons();
      $('rank-name').textContent = RANKS[state.rank] || RANKS[0];
    }

    function stopProgress(message) {
      if (state.craftTimer) clearInterval(state.craftTimer);
      state.craftTimer = null;
      state.crafting = false;
      const wrap = $('progress-wrap');
      const fill = $('progress-fill');
      if (wrap) wrap.hidden = true;
      if (fill) fill.style.width = '0%';
      if (message) notify(message);
      if (!isAborted()) renderControls();
    }

    function startProgress() {
      if (!state.preview?.token || state.crafting || state.pending) return;
      const token = state.preview.token;
      const stages = Array.isArray(state.preview.stages) ? state.preview.stages : [];
      const total = Math.max(0.1, Number(state.preview.craftSeconds) || 0.1);
      const started = performance.now();
      state.crafting = true;
      $('progress-wrap').hidden = false;
      renderControls();
      const tick = () => {
        if (isAborted()) {
          stopProgress();
          return;
        }
        const elapsed = Math.min(total, (performance.now() - started) / 1000);
        let cursor = 0;
        let current = stages[stages.length - 1]?.name || 'Preparando';
        for (const stage of stages) {
          cursor += Number(stage.seconds) || 0;
          if (elapsed <= cursor) { current = stage.name; break; }
        }
        $('progress-stage').textContent = current;
        $('progress-time').textContent = Math.max(0, total - elapsed).toFixed(1) + ' s';
        $('progress-fill').style.width = (elapsed / total * 100) + '%';
        if (elapsed < total) return;
        clearInterval(state.craftTimer);
        state.craftTimer = null;
        state.crafting = false;
        $('progress-wrap').hidden = true;
        state.preview = null;
        void finalizeCraft(token);
      };
      tick();
      state.craftTimer = setInterval(tick, 100);
    }

    let portableCleared = false;
    function clearPortableState(token) {
      if (token || (state.portable && !portableCleared)) {
        if (state.portable) portableCleared = true;
        const body = {};
        if (token) body.token = token;
        if (state.portable) body.clearPortable = true;
        void sendIntent('cancel', body).catch(() => {});
      }
    }

    function setQuantity(value) {
      if (state.pending || state.crafting) return;
      const cap = state.portable ? 2 : 100;
      state.quantity = Math.max(1, Math.min(cap, Math.floor(Number(value) || 1)));
      if (state.preview) void prepare();
      else render();
    }

    function requestClose() {
      stopProgress();
      clearPortableState(state.preview?.token);
      const closeBtn = document.getElementById('close-shell');
      if (closeBtn) closeBtn.click();
    }

    $('search').addEventListener('input', () => {
      state.visibleLimit = 24;
      $('ingredient-list').scrollTop = 0;
      renderIngredients();
    });
    $('ingredient-list').addEventListener('scroll', () => {
      const list = $('ingredient-list');
      if (list.scrollTop + list.clientHeight < list.scrollHeight - 200) return;
      if (state.visibleLimit >= state.ingredients.length) return;
      state.visibleLimit += 24;
      renderIngredients();
    }, { passive: true });
    shell.querySelectorAll('.orbit-slot').forEach(button =>
      button.addEventListener('click', () => {
        const id = state.selected[Number(button.dataset.slot)];
        if (id) selectIngredient(id);
      }));
    shell.querySelectorAll('.process').forEach(button =>
      button.addEventListener('click', () => {
        const selected = button.dataset.process;
        if (button.disabled) return;
        state.process = selected;
        state.remove = null;
        state.stabilize = null;
        state.target = null;
        state.reagent = null;
        notify((PROCESS_NAMES[selected] || selected) + ' selecionado.');
        void prepare();
      }));
    $('qty-minus').addEventListener('click', () => setQuantity(state.quantity - 1));
    $('qty-plus').addEventListener('click', () => setQuantity(state.quantity + 1));
    $('qty-max').addEventListener('click', () => setQuantity(state.preview?.maxOperations || 1));
    shell.querySelectorAll('.bottle-opt').forEach(button =>
      button.addEventListener('click', () => {
        if (button.disabled || state.pending || state.crafting) return;
        const bType = button.dataset.bottle === 'crystallized' ? 'crystallized' : 'normal';
        if (state.bottleType === bType) return;
        state.bottleType = bType;
        if (state.preview || (state.selected.length >= 2 && state.process)) void prepare();
        else render();
      }));
    $('sign-potion')?.addEventListener('change', event => {
      if (state.pending || state.crafting) return;
      state.signPotion = Boolean(event.target.checked);
      if (state.preview || (state.selected.length >= 2 && state.process)) void prepare();
      else render();
    });
    shell.querySelectorAll('[data-test-rank]').forEach(button =>
      button.addEventListener('click', () => {
        if (button.disabled) return;
        void switchTestRank(button.dataset.testRank);
      }));
    $('tab-craft')?.addEventListener('click', () => {
      if (state.subTab === 'craft') return;
      state.subTab = 'craft';
      renderControls();
    });
    $('tab-aux')?.addEventListener('click', () => {
      if (state.portable) return;
      if (state.subTab === 'aux') return;
      state.subTab = 'aux';
      renderControls();
    });
    $('aux-only-available')?.addEventListener('change', event => {
      state.auxOnlyAvailable = Boolean(event.target.checked);
      renderAuxiliaryRecipes(lock());
    });
    $('craft-button').addEventListener('click', startProgress);
    $('close').addEventListener('click', requestClose);

    const cleanup = () => {
      if (disposed) return;
      disposed = true;
      stopProgress();
      clearPortableState(state.preview?.token);
      uiShell?.classList.remove('is-alchemy-workspace');
      container.replaceChildren();
    };
    context.signal?.addEventListener('abort', cleanup, { once: true });

    render();
    void loadSnapshot();

    return cleanup;
  }

  window.AetheriusAlchemyWorkshop = Object.freeze({
    id: 'professions',
    route: '/professions/alchemist-workshop',
    requestModuleId: 'alchemy',
    mount: mountAlchemyWorkshop
  });

  const ui = window.AetheriusUI;
  if (ui && typeof ui.registerModule === 'function' && !ui.getRegisteredModuleIds?.().includes('professions')) {
    ui.registerModule({
      id: 'professions',
      label: 'PROFISSÕES',
      version: '0.2.0',
      sdkMin: '1.0.0',
      sdkMaxExclusive: '2.0.0',
      rootRoute: '/professions',
      subroutes: ['/professions/alchemist-workshop'],
      radialSlot: 7,
      assets: ['modules/professions/alchemy/alchemy-module.css'],
      capabilities: ['alchemy.read', 'alchemy.craft'],
      mount: mountAlchemyWorkshop
    });
  }
})();
