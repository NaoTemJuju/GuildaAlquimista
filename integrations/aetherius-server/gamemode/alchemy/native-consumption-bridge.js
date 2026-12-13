'use strict';
// Aetherius (Alquimia — Ponte de Consumo Nativo SkyUI / Northstar UI).
// Conecta:
//   1. `mp.onEatItem(actorId, baseId)` às funções autoritativas de:
//      - Kit Alquímico Portátil (GuildAlchemy.esp|00080F): usado direto no inventário SkyUI,
//        sem consumir o item e respeitando todas as restrições (Alquimista Novato+);
//      - Lua Psicodélica (00081E / 000831): aplica os 12 efeitos reais nos Efeitos Ativos
//        (mantendo o card do inventário apenas com a frase misteriosa) sem duplicar contagem
//        com `lua-psicodelica-service.js`;
//      - Toxicidade, Poções Craftadas (efeitos extras + Mastery -10% tox), Estágio 5 (colapso),
//        Elixir de Purificação e prova de ingredientes (INGR).
//   2. `uiEventRouter` ('alchemy:nativePoisonApplied'): conecta aplicação de venenos pelo
//      inventário SkyUI vanilla ao sistema autoritativo `AetheriusWeaponPoison` (+ efeitos
//      craftados e bônus de cargas do Alquimista).
//   3. Sincronização automática (e reforçada pós-CEF) do HUD de toxicidade assim que o jogador entra online.
//   4. Comando `/manuscritos` (`/manuscrito`, `/ler`) para abrir manuscritos de pesquisa no Book Menu nativo.

const POLL_ONLINE_MS = 2500;
const DEDUP_WINDOW_MS = 1200;
const CHUNK_CHAR_LIMIT = 8000;
const MAX_BOOK_TEXT_CHARS = 256 * 1024;
const HEAL_EFFECT_KEYS = new Set(['skyrim.esm|03eb15', 'skyrim.esm|03eb18']);
const MANUSCRIPT_COMMANDS = ['/manuscritos', '/manuscrito', '/ler'];

// Efeitos reais da Lua Psicodélica (retirados do ALCH para ocultar a descrição no inventário,
// mas aplicados via GuildAlchemy.dll ao beber para aparecerem normalmente em Efeitos Ativos).
function buildPsychedelicMoonEffects(durationSec) {
  return [
    { plugin: 'GuildAlchemy.esp', localFormId: 0x81f, magnitude: 100, duration: durationSec, area: 0 },
    { plugin: 'GuildAlchemy.esp', localFormId: 0x820, magnitude: 100, duration: durationSec, area: 0 },
    { plugin: 'GuildAlchemy.esp', localFormId: 0x821, magnitude: 100, duration: durationSec, area: 0 },
    { plugin: 'GuildAlchemy.esp', localFormId: 0x822, magnitude: 30, duration: durationSec, area: 0 },
    { plugin: 'GuildAlchemy.esp', localFormId: 0x823, magnitude: 200, duration: durationSec, area: 0 },
    { plugin: 'GuildAlchemy.esp', localFormId: 0x824, magnitude: 100, duration: durationSec, area: 0 },
    { plugin: 'GuildAlchemy.esp', localFormId: 0x825, magnitude: 100, duration: durationSec, area: 0 },
    { plugin: 'GuildAlchemy.esp', localFormId: 0x826, magnitude: 100, duration: durationSec, area: 0 },
    { plugin: 'GuildAlchemy.esp', localFormId: 0x827, magnitude: 0, duration: durationSec, area: 500 },
    { plugin: 'GuildAlchemy.esp', localFormId: 0x828, magnitude: 0, duration: durationSec, area: 300 },
    { plugin: 'GuildAlchemy.esp', localFormId: 0x829, magnitude: 0, duration: durationSec, area: 500 },
    { plugin: 'GuildAlchemy.esp', localFormId: 0x82a, magnitude: 0, duration: durationSec, area: 300 },
  ];
}

let bookChunkSeq = 0;

function notifyPlayer(mp, actorId, text, { chat = true, native = true } = {}) {
  const msg = String(text || '').trim();
  if (!msg) return;
  if (chat) {
    try {
      const commands = require('../commands');
      if (typeof commands.sendNotification === 'function') {
        commands.sendNotification(actorId, msg);
      }
    } catch { /* ignore */ }
  }
  if (native) {
    try {
      const userId = mp.getUserByActor?.(actorId);
      if (typeof userId === 'number' && userId >= 0) {
        mp.sendCustomPacket?.(userId, JSON.stringify({
          customPacketType: 'aetheriusNotification',
          text: msg.slice(0, 160),
        }));
      }
    } catch { /* ignore */ }
  }
}

function sendOpenBookInClient(mp, actorId, baseId, customText) {
  if (!Number.isSafeInteger(baseId) || baseId <= 0) return false;
  const userId = mp.getUserByActor?.(actorId);
  if (typeof userId !== 'number' || userId < 0) return false;

  const text = typeof customText === 'string' && customText.length > 0
    ? customText.slice(0, MAX_BOOK_TEXT_CHARS)
    : undefined;

  if (text && text.length > CHUNK_CHAR_LIMIT) {
    const token = `br-${Date.now().toString(36)}-${(++bookChunkSeq).toString(36)}`;
    const total = Math.ceil(text.length / CHUNK_CHAR_LIMIT);
    for (let index = 0; index < total; index++) {
      const chunk = text.slice(index * CHUNK_CHAR_LIMIT, (index + 1) * CHUNK_CHAR_LIMIT);
      mp.sendCustomPacket?.(userId, JSON.stringify({
        customPacketType: 'aetheriusOpenBookChunk',
        token,
        index,
        total,
        chunk,
      }));
    }
    mp.sendCustomPacket?.(userId, JSON.stringify({
      customPacketType: 'aetheriusOpenBook',
      baseId,
      token,
      total,
    }));
    return true;
  }

  mp.sendCustomPacket?.(userId, JSON.stringify({
    customPacketType: 'aetheriusOpenBook',
    baseId,
    ...(text ? { text } : {}),
  }));
  return true;
}

function restoreOneItemToInventory(mp, actorId, baseId) {
  try {
    const inv = mp.get(actorId, 'inventory');
    const entries = Array.isArray(inv?.entries) ? inv.entries.map(e => ({ ...e })) : [];
    const existing = entries.find(e => Number(e.baseId) === baseId && !e.name);
    if (existing) {
      existing.count = Number(existing.count || 0) + 1;
    } else {
      entries.push({ baseId, count: 1 });
    }
    mp.set(actorId, 'inventory', { entries });
    return true;
  } catch {
    return false;
  }
}

function readConsumableMeta(mp, baseId) {
  let lookup = null;
  try {
    lookup = mp.lookupEspmRecordById?.(baseId) || null;
  } catch {
    lookup = null;
  }
  const rec = lookup?.record || null;
  if (!rec || (rec.type !== 'ALCH' && rec.type !== 'INGR')) return null;

  let flags = 0;
  let value = 0;
  let name = '';
  const effectIds = [];
  const effectDetails = [];
  let pendingEffId = 0;

  for (const field of rec.fields || []) {
    if (!field || !field.data) continue;
    const buf = Buffer.from(field.data);
    if (field.type === 'FULL') {
      name = buf.toString('utf8').replace(/\0+$/, '').trim();
    } else if (field.type === 'ENIT' && buf.length >= 8) {
      value = buf.readInt32LE(0);
      flags = buf.readUInt32LE(4);
    } else if (field.type === 'EFID' && buf.length >= 4) {
      const rawId = buf.readUInt32LE(0);
      const mgefId = typeof lookup.toGlobalRecordId === 'function'
        ? Number(lookup.toGlobalRecordId(rawId)) || rawId
        : rawId;
      pendingEffId = mgefId || 0;
      if (mgefId) effectIds.push(mgefId);
    } else if (field.type === 'EFIT' && buf.length >= 12 && pendingEffId > 0) {
      const effDesc = String(mp.getDescFromId?.(pendingEffId) || '');
      const effLook = mp.lookupEspmRecordById?.(pendingEffId);
      let plugin = String(effLook?.pluginName || '');
      let localFormId = Number(effLook?.localFormId || 0);
      if ((!plugin || !localFormId) && effDesc.includes(':')) {
        const sep = effDesc.indexOf(':');
        const hexPart = effDesc.slice(0, sep).trim();
        const plugPart = effDesc.slice(sep + 1).trim();
        if (!plugin && plugPart) plugin = plugPart;
        if (!localFormId && hexPart) {
          const parsed = parseInt(hexPart, 16);
          if (Number.isFinite(parsed) && parsed > 0) localFormId = parsed;
        }
      }
      if (!localFormId) localFormId = pendingEffId & 0x00ffffff;
      if (plugin && localFormId > 0) {
        effectDetails.push({
          plugin,
          localFormId,
          magnitude: buf.readFloatLE(0),
          area: buf.readUInt32LE(4),
          duration: buf.readUInt32LE(8),
        });
      }
      pendingEffId = 0;
    }
  }

  return {
    type: rec.type,
    name,
    value,
    flags,
    isFood: rec.type === 'ALCH' && (flags & 0x2) !== 0,
    isPoison: rec.type === 'ALCH' && (flags & 0x20000) !== 0,
    effectIds,
    effectDetails,
  };
}

function stableKeyFromFormId(mp, formId) {
  try {
    const desc = mp.getDescFromId?.(formId);
    if (!desc || typeof desc !== 'string') return '';
    const idx = desc.indexOf(':');
    if (idx <= 0) return '';
    const hex = desc.slice(0, idx).toUpperCase().padStart(6, '0');
    const plugin = desc.slice(idx + 1);
    return `${plugin}|${hex}`;
  } catch {
    return '';
  }
}

function estimateFallbackTier(name, value) {
  const n = String(name || '').toLowerCase();
  if (/extreme|suprem|ultimate|definitiv|mestre|master|elixir/.test(n)) return 5;
  if (/vigorous|vigoros|potente|eminent|eminente|extrema/.test(n)) return 4;
  if (/plentiful|abundant|maior|major|forte|strong/.test(n)) return 3;
  if (/minor|menor|fraca|weak|leve/.test(n)) return 1;
  if (value >= 500) return 5;
  if (value >= 250) return 4;
  if (value >= 120) return 3;
  if (value >= 50) return 2;
  return 1;
}

function ingredientTasteMessage(name) {
  const cleanName = String(name || 'o ingrediente').trim();
  const lower = cleanName.toLowerCase();
  if (/raiz|root|tub[eé]rculo|bulbo/.test(lower)) {
    return `Você prova ${cleanName}: tem um gosto terroso.`;
  }
  if (/flor|folha|erva|musgo|lavanda|trigo|l[ií]rio|camp[âa]nula|cardos?/.test(lower)) {
    return `Você prova ${cleanName}: tem um sabor herbáceo e leve.`;
  }
  if (/cogumelo|fungo|amanita|coroa|chap[eé]u|banquinho|orelha|mora/.test(lower)) {
    return `Você prova ${cleanName}: tem um gosto úmido de fungo.`;
  }
  if (/sal|p[oó]|cinza|farinha|pedra|cristal|gema|min[eé]rio/.test(lower)) {
    return `Você prova ${cleanName}: tem um sabor mineral áspero.`;
  }
  if (/carne|cora[çc][aã]o|olho|garra|dente|ovo|asa|bico|cauda|pele|escamas?|peixe|carpa|salm[ãa]o|abelha|borboleta|vagalume|lib[eé]lula/.test(lower)) {
    return `Você prova ${cleanName}: tem um sabor orgânico marcante, sem efeito aparente.`;
  }
  return `Você prova ${cleanName}: o sabor não revela nenhum efeito evidente.`;
}

function findCraftedSpecForActor(mp, actorId, baseId, wantPoison = false) {
  const getSpec = globalThis.aetheriusGetCraftedAlchemySpec;
  if (typeof getSpec !== 'function') return null;
  let entries = [];
  try {
    const inv = mp.get(actorId, 'inventory');
    if (Array.isArray(inv?.entries)) entries = inv.entries;
  } catch {
    return null;
  }
  for (const e of entries) {
    if (!e || Number(e.baseId) !== baseId || Number(e.count || 0) <= 0) continue;
    const itemName = String(e.name || '').trim();
    if (!itemName) continue;
    const spec = getSpec(baseId, itemName);
    if (spec && Array.isArray(spec.effects) && spec.effects.length > 0 && Boolean(spec.poison) === wantPoison) {
      return { name: itemName, spec };
    }
  }
  return null;
}

function buildCraftedEffectsPayload(spec, itemName, baseEffectKeys, healMultiplier) {
  const baseSet = new Set((baseEffectKeys || []).map(k => String(k || '').toLowerCase()));
  const effectKeys = [];
  const allEffects = [];
  const missingEffects = [];

  for (const eff of spec.effects || []) {
    if (!eff || eff.removed) continue;
    const [plugin, hex] = String(eff.effectKey || '').split('|');
    const localFormId = parseInt(hex, 16);
    if (!plugin || !Number.isFinite(localFormId) || localFormId <= 0) continue;
    const normKey = `${plugin}|${String(hex || '').toUpperCase().padStart(6, '0')}`;
    effectKeys.push(normKey);

    const rawMag = Number(eff.magnitude || 0);
    const isHeal = !spec.poison && HEAL_EFFECT_KEYS.has(normKey.toLowerCase());
    const magnitude = isHeal && healMultiplier < 1
      ? Math.max(0.1, Math.round(rawMag * healMultiplier * 10) / 10)
      : rawMag;
    const built = {
      plugin,
      localFormId,
      magnitude,
      duration: Math.max(0, Math.round(Number(eff.duration || 0))),
      area: Math.max(0, Math.round(Number(eff.area || 0))),
    };
    allEffects.push(built);
    if (!baseSet.has(normKey.toLowerCase())) {
      missingEffects.push(built);
    }
  }

  const toxicityMultiplier =
    typeof spec.toxicityMultiplier === 'number' &&
    spec.toxicityMultiplier > 0 &&
    spec.toxicityMultiplier < 1
      ? spec.toxicityMultiplier
      : 1;

  const extraPacket = missingEffects.length > 0
    ? JSON.stringify({
        customPacketType: 'aetheriusApplyCraftedPotion',
        name: spec.name || itemName,
        poison: Boolean(spec.poison),
        effects: missingEffects,
      })
    : null;

  return { effectKeys, toxicityMultiplier, allEffects, extraPacket, missingCount: missingEffects.length };
}

function collectActorManuscripts(mp, actorId) {
  const getText = globalThis.aetheriusGetAlchemyManuscriptText;
  if (typeof getText !== 'function') return [];
  let entries = [];
  try {
    const inv = mp.get(actorId, 'inventory');
    if (Array.isArray(inv?.entries)) entries = inv.entries;
  } catch {
    return [];
  }

  const list = [];
  const seen = new Set();
  for (const e of entries) {
    if (!e || Number(e.count || 0) <= 0) continue;
    const baseId = Number(e.baseId);
    const name = String(e.name || '').trim();
    if (!Number.isSafeInteger(baseId) || baseId <= 0 || !name) continue;
    const text = getText(baseId, name);
    if (!text) continue;
    const dedup = `${baseId}:${name}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    list.push({ baseId, name, count: Number(e.count || 1), text });
  }
  return list;
}

function install(mp, { log = console } = {}) {
  if (!mp || mp.__aetheriusAlchemyNativeBridge) return mp?.__aetheriusAlchemyNativeBridge || null;

  const recentConsumables = new Map(); // `${actorId}:${baseId}` -> timestamp
  const syncedActors = new Set();
  const resyncTimers = new Set();

  function resolveFormId(desc) {
    try { return Number(mp.getIdFromDesc?.(desc)) || 0; } catch { return 0; }
  }

  function scheduleToxResync(actorId, delayMs) {
    const t = setTimeout(() => {
      resyncTimers.delete(t);
      if (!syncedActors.has(actorId)) return;
      try { globalThis.aetheriusSyncToxicityHud?.(actorId); } catch { /* ignore */ }
    }, delayMs);
    if (typeof t.unref === 'function') t.unref();
    resyncTimers.add(t);
  }

  function syncOnlineActors() {
    let online = [];
    try {
      const list = mp.get(0, 'onlinePlayers');
      if (Array.isArray(list)) online = list;
    } catch {
      return;
    }
    const onlineSet = new Set(online);
    for (const id of Array.from(syncedActors)) {
      if (!onlineSet.has(id)) syncedActors.delete(id);
    }
    for (const actorId of online) {
      if (syncedActors.has(actorId)) continue;
      syncedActors.add(actorId);
      try {
        globalThis.aetheriusSyncToxicityHud?.(actorId);
      } catch { /* ignore */ }
      // Reforça o sync após o CEF principal da Northstar UI terminar de carregar
      scheduleToxResync(actorId, 4000);
      scheduleToxResync(actorId, 9000);
    }
  }

  const syncTimer = setInterval(syncOnlineActors, POLL_ONLINE_MS);
  if (typeof syncTimer.unref === 'function') syncTimer.unref();

  // Handler de veneno aplicado pelo inventário SkyUI vanilla -> AetheriusWeaponPoison
  let uiEventRouter = null;
  try {
    uiEventRouter = require('../core/ui-event-router');
    uiEventRouter.register('alchemy', (actorId, uiEvent) => {
      if (!uiEvent || uiEvent.type !== 'alchemy:nativePoisonApplied') return false;
      const weaponBaseId = Number(uiEvent.weaponBaseId) || 0;
      const poisonBaseId = Number(uiEvent.poisonBaseId) || 0;
      const hand = uiEvent.hand === 'left' ? 'left' : 'right';
      const rawName = String(uiEvent.poisonName || '').trim();
      if (!weaponBaseId || !poisonBaseId) return true;

      const now = Date.now();
      const dedupKey = `${actorId}:poison:${weaponBaseId}:${poisonBaseId}`;
      const prevAt = recentConsumables.get(dedupKey) || 0;
      if (now - prevAt < DEDUP_WINDOW_MS) return true;
      recentConsumables.set(dedupKey, now);

      const meta = readConsumableMeta(mp, poisonBaseId);
      const craftedByName = rawName ? globalThis.aetheriusGetCraftedAlchemySpec?.(poisonBaseId, rawName) : null;
      const craftedMatch = (craftedByName && craftedByName.poison)
        ? { name: rawName, spec: craftedByName }
        : findCraftedSpecForActor(mp, actorId, poisonBaseId, true);

      let effects = [];
      let poisonName = rawName || meta?.name || 'Veneno';
      let isCrafted = false;

      if (craftedMatch) {
        const built = buildCraftedEffectsPayload(craftedMatch.spec, craftedMatch.name, [], 1);
        effects = built.allEffects;
        poisonName = craftedMatch.spec.name || craftedMatch.name || poisonName;
        isCrafted = true;
      } else if (meta && meta.effectDetails.length > 0) {
        effects = meta.effectDetails;
      }

      if (effects.length === 0) {
        log.warn?.(`[alchemy-native] Veneno sem efeitos resolvidos: actor=0x${actorId.toString(16)} poisonBaseId=0x${poisonBaseId.toString(16)}`);
        return true;
      }

      // Consome 1 unidade do frasco de veneno no inventário autoritativo do servidor
      // para impedir que o próximo SetInventory devolva o veneno ao inventário do jogador.
      let consumedOnServer = false;
      try {
        const inv = mp.get(actorId, 'inventory');
        const entries = Array.isArray(inv?.entries) ? inv.entries.map(e => ({ ...e })) : [];
        let idx = -1;
        if (rawName) {
          idx = entries.findIndex(e => e && Number(e.baseId) === poisonBaseId && Number(e.count || 0) > 0 && String(e.name || '').trim() === rawName);
        }
        if (idx < 0 && craftedMatch?.name) {
          idx = entries.findIndex(e => e && Number(e.baseId) === poisonBaseId && Number(e.count || 0) > 0 && String(e.name || '').trim() === craftedMatch.name);
        }
        if (idx < 0) {
          idx = entries.findIndex(e => e && Number(e.baseId) === poisonBaseId && Number(e.count || 0) > 0);
        }
        if (idx >= 0) {
          entries[idx].count = Number(entries[idx].count || 1) - 1;
          const nextEntries = entries.filter(e => e && Number(e.count || 0) > 0);
          mp.set(actorId, 'inventory', { entries: nextEntries });
          consumedOnServer = true;
        }
      } catch (invErr) {
        log.warn?.('[alchemy-native] Falha ao consumir veneno no inventario do servidor:', invErr?.message || invErr);
      }

      if (!consumedOnServer) {
        log.warn?.(`[alchemy-native] Veneno 0x${poisonBaseId.toString(16)} não encontrado no inventário do servidor para actor=0x${actorId.toString(16)}; ignorando aplicação.`);
        return true;
      }

      let doseBonus = 0;
      try { doseBonus = Math.max(0, Number(mp.get(actorId, 'aetheriusPoisonDoseBonus')) || 0); } catch { doseBonus = 0; }
      const totalCharges = Math.max(Number(uiEvent.count) || 1, 1 + doseBonus);

      const registered = globalThis.aetheriusRegisterWeaponPoison?.(actorId, {
        weaponBaseId,
        name: poisonName,
        charges: totalCharges,
        effects,
      });

      // Se o veneno for craftado (efeitos customizados da Guilda), aplica também via GuildAlchemy.dll
      if (isCrafted) {
        try {
          const userId = mp.getUserByActor?.(actorId);
          if (typeof userId === 'number' && userId >= 0) {
            mp.sendCustomPacket?.(userId, JSON.stringify({
              customPacketType: 'aetheriusApplyCraftedPotion',
              name: poisonName,
              poison: true,
              hand,
              weaponBaseId,
              effects,
            }));
          }
        } catch { /* ignore */ }
      }

      notifyPlayer(mp, actorId, `Veneno aplicado: ${poisonName} (${totalCharges} ${totalCharges === 1 ? 'golpe' : 'golpes'}).`, { chat: false, native: true });

      log.info?.(
        `[alchemy-native] Veneno aplicado (SkyUI): actor=0x${actorId.toString(16)} arma=0x${weaponBaseId.toString(16)} veneno="${poisonName}" cargas=${totalCharges} efeitos=${effects.length} registrado=${Boolean(registered)} consumido=true`,
      );
      return true;
    });
  } catch (err) {
    log.warn?.('[alchemy-native] Falha ao registrar handler de veneno no ui-event-router:', err?.message || err);
  }

  let commandRegistry = null;
  try {
    commandRegistry = require('../core/command-registry');
    commandRegistry.register(
      MANUSCRIPT_COMMANDS,
      (actorId, args) => {
        const manuscripts = collectActorManuscripts(mp, actorId);
        if (manuscripts.length === 0) {
          notifyPlayer(mp, actorId, 'Você não possui manuscritos de pesquisa alquímica no inventário.');
          return;
        }

        const query = String(args || '').trim();
        let chosen = null;

        if (!query) {
          if (manuscripts.length === 1) {
            chosen = manuscripts[0];
          } else {
            const lines = manuscripts.map((m, idx) => `${idx + 1}. ${m.name}`).join(' | ');
            notifyPlayer(mp, actorId, `Manuscritos alquímicos (use /manuscrito <número>): ${lines}`, { chat: true, native: false });
            notifyPlayer(mp, actorId, `Você tem ${manuscripts.length} manuscritos. Veja a lista no chat e use /manuscrito <número>.`, { chat: false, native: true });
            return;
          }
        } else if (/^\d+$/.test(query)) {
          const idx = parseInt(query, 10) - 1;
          if (idx >= 0 && idx < manuscripts.length) {
            chosen = manuscripts[idx];
          } else {
            notifyPlayer(mp, actorId, `Número inválido. Escolha entre 1 e ${manuscripts.length} (/manuscritos para listar).`);
            return;
          }
        } else {
          const lower = query.toLowerCase();
          chosen = manuscripts.find(m => m.name.toLowerCase().includes(lower)) || null;
          if (!chosen) {
            notifyPlayer(mp, actorId, `Nenhum manuscrito encontrado com "${query}". Use /manuscritos para listar.`);
            return;
          }
        }

        if (sendOpenBookInClient(mp, actorId, chosen.baseId, chosen.text)) {
          log.info?.(`[alchemy-native] Manuscrito aberto via comando: actor=0x${actorId.toString(16)} "${chosen.name}" (${chosen.text.length} chars)`);
        } else {
          notifyPlayer(mp, actorId, 'Não foi possível abrir o manuscrito no leitor nativo.');
        }
      },
      {
        module: 'alchemy',
        phase: 'core',
        description: 'Lista ou lê seus manuscritos de pesquisa alquímica',
        usage: '/manuscritos [número ou nome]',
      },
    );
  } catch (err) {
    log.warn?.('[alchemy-native] Falha ao registrar comando /manuscritos:', err?.message || err);
  }

  const previousOnEatItem = mp.onEatItem;
  mp.onEatItem = (actorId, baseId) => {
    try {
      // 1) Kit Alquímico Portátil (GuildAlchemy.esp|00080F): usado direto no inventário SkyUI.
      if (globalThis.aetheriusIsPortableAlchemyKit?.(baseId)) {
        const now = Date.now();
        const dedupKey = `${actorId}:kit:${baseId}`;
        const prevAt = recentConsumables.get(dedupKey) || 0;
        const restoreTimer = setTimeout(() => {
          restoreOneItemToInventory(mp, actorId, baseId);
        }, 40);
        if (typeof restoreTimer.unref === 'function') restoreTimer.unref();

        if (now - prevAt >= DEDUP_WINDOW_MS) {
          recentConsumables.set(dedupKey, now);
          const openFn = globalThis.aetheriusOpenPortableAlchemy;
          if (typeof openFn === 'function') {
            Promise.resolve(openFn(actorId))
              .then((res) => {
                if (!res || !res.ok) {
                  notifyPlayer(mp, actorId, res?.message || res?.error || 'Não foi possível abrir o Kit Alquímico Portátil.');
                } else {
                  log.info?.(`[alchemy-native] Kit Alquimico Portatil aberto pelo inventario: actor=0x${actorId.toString(16)}`);
                }
              })
              .catch((err) => {
                log.warn?.('[alchemy-native] Erro ao abrir Kit Portatil:', err?.message || err);
                notifyPlayer(mp, actorId, 'Erro ao abrir o Kit Alquímico Portátil.');
              });
          } else {
            notifyPlayer(mp, actorId, 'Sistema de alquimia portátil indisponível no momento.');
          }
        }
        return typeof previousOnEatItem === 'function' ? previousOnEatItem(actorId, baseId) : undefined;
      }

      const meta = readConsumableMeta(mp, baseId);
      if (meta) {
        const now = Date.now();
        const dedupKey = `${actorId}:${baseId}`;
        const prevAt = recentConsumables.get(dedupKey) || 0;
        if (now - prevAt >= DEDUP_WINDOW_MS) {
          recentConsumables.set(dedupKey, now);
          if (recentConsumables.size > 512) {
            for (const [k, ts] of recentConsumables.entries()) {
              if (now - ts > 10_000) recentConsumables.delete(k);
            }
          }

          if (meta.type === 'INGR') {
            notifyPlayer(mp, actorId, ingredientTasteMessage(meta.name), { chat: false, native: true });
          } else if (meta.type === 'ALCH' && !meta.isFood && (!meta.isPoison || meta.effectIds.some(id => stableKeyFromFormId(mp, id).toLowerCase() === 'guildalchemy.esp|000864'))) {
            if (globalThis.aetheriusIsWhiteHoney?.(baseId)) {
              globalThis.aetheriusConsumeWhiteHoney?.(actorId);
              globalThis.aetheriusAlchemyCatalog2?.onWhiteHoneyPurify?.(actorId);
              try {
                const userId = mp.getUserByActor?.(actorId);
                if (typeof userId === 'number' && userId >= 0) {
                  mp.sendCustomPacket?.(userId, JSON.stringify({ customPacketType: 'aetheriusDispelAllSpells' }));
                  mp.sendCustomPacket?.(userId, JSON.stringify({ customPacketType: 'aetheriusAlchemySound', kind: 'potion', learned: false }));
                }
              } catch { /* ignore */ }
              log.info?.(`[alchemy-native] Elixir de Purificacao consumido (SkyUI): actor=0x${actorId.toString(16)} baseId=0x${baseId.toString(16)}`);
            } else {
              const luaNormalId = resolveFormId('81e:GuildAlchemy.esp');
              const luaCrystalId = resolveFormId('831:GuildAlchemy.esp');
              const isLuaNormal = Boolean(luaNormalId && baseId === luaNormalId);
              const isLuaCrystal = Boolean(luaCrystalId && baseId === luaCrystalId);

              const toxState = globalThis.aetheriusGetActorToxicityState?.(actorId) || null;
              const isCollapsed = Boolean(toxState?.blocked);
              const baseHealMult = typeof toxState?.healMultiplier === 'number' ? toxState.healMultiplier : 1;
              const necroticHealMult = Number(globalThis.aetheriusAlchemyCatalog2?.getHealingReceivedMultiplier?.(actorId) ?? 1);
              const healMult = Math.max(0.1, Math.round(baseHealMult * necroticHealMult * 1000) / 1000);

              const baseEffectKeys = meta.effectIds.map(id => stableKeyFromFormId(mp, id)).filter(Boolean);
              const stableItemKey = stableKeyFromFormId(mp, baseId);
              const fallbackTier = estimateFallbackTier(meta.name, meta.value);

              if (isLuaNormal || isLuaCrystal) {
                const durationSec = isLuaCrystal ? 360 : 300;
                const res = globalThis.aetheriusApplyPotionToxicity?.(actorId, baseEffectKeys, 5, baseId, 1);
                try {
                  const userId = mp.getUserByActor?.(actorId);
                  if (typeof userId === 'number' && userId >= 0) {
                    mp.sendCustomPacket?.(userId, JSON.stringify({
                      customPacketType: 'aetheriusApplyCraftedPotion',
                      name: meta.name || (isLuaCrystal ? 'Lua Psicodélica (Cristalizada)' : 'Lua Psicodélica'),
                      poison: false,
                      effects: buildPsychedelicMoonEffects(durationSec),
                    }));
                  }
                } catch { /* ignore */ }
                if (res) {
                  log.info?.(`[alchemy-native] Lua Psicodelica consumida (SkyUI): actor=0x${actorId.toString(16)} dur=${durationSec}s +${res.added} tox => ${res.value}/100 (estagio ${res.stage})`);
                }
              } else {
                const craftedMatch = findCraftedSpecForActor(mp, actorId, baseId, Boolean(meta.isPoison));
                if (isCollapsed) {
                  notifyPlayer(
                    mp,
                    actorId,
                    'Toxicidade em colapso! Beba um Elixir de Purificação ou aguarde desintoxicar.',
                    { chat: false, native: true },
                  );
                }

                if (craftedMatch) {
                  const crafted = buildCraftedEffectsPayload(
                    craftedMatch.spec,
                    craftedMatch.name,
                    baseEffectKeys,
                    healMult,
                  );
                  const res = globalThis.aetheriusApplyPotionToxicity?.(
                    actorId,
                    crafted.effectKeys.length > 0 ? crafted.effectKeys : baseEffectKeys,
                    crafted.effectKeys.length > 0 ? 1 : fallbackTier,
                    0,
                    crafted.toxicityMultiplier,
                  );
                  if (!isCollapsed) {
                    const c2Res = globalThis.aetheriusAlchemyCatalog2?.onPotionConsumed?.(
                      actorId,
                      craftedMatch.spec.effects || [],
                      { sourceName: craftedMatch.name, stableItemKey },
                    );
                    if (c2Res?.extraToxicity > 0 && typeof globalThis.aetheriusAddRawToxicity === 'function') {
                      globalThis.aetheriusAddRawToxicity(actorId, c2Res.extraToxicity);
                    }
                    if (crafted.extraPacket) {
                      try {
                        const userId = mp.getUserByActor?.(actorId);
                        if (typeof userId === 'number' && userId >= 0) {
                          mp.sendCustomPacket?.(userId, crafted.extraPacket);
                        }
                      } catch { /* ignore */ }
                    }
                  }
                  if (res) {
                    log.info?.(
                      `[alchemy-native] Pocao craftada consumida (SkyUI): actor=0x${actorId.toString(16)} item="${craftedMatch.name}" extras=${crafted.missingCount} toxMult=${crafted.toxicityMultiplier} +${res.added} tox => ${res.value}/100 (estagio ${res.stage})`,
                    );
                  }
                } else {
                  const res = globalThis.aetheriusApplyPotionToxicity?.(actorId, baseEffectKeys, fallbackTier, baseId, 1);
                  if (!isCollapsed && meta.effectDetails.length > 0) {
                    const c2Res = globalThis.aetheriusAlchemyCatalog2?.onPotionConsumed?.(
                      actorId,
                      meta.effectDetails,
                      { sourceName: meta.name || '', stableItemKey },
                    );
                    if (c2Res?.extraToxicity > 0 && typeof globalThis.aetheriusAddRawToxicity === 'function') {
                      globalThis.aetheriusAddRawToxicity(actorId, c2Res.extraToxicity);
                    }
                  }
                  if (res) {
                    log.info?.(`[alchemy-native] Pocao consumida (SkyUI): actor=0x${actorId.toString(16)} item="${meta.name || baseId.toString(16)}" +${res.added} tox => ${res.value}/100 (estagio ${res.stage})`);
                  }
                }
              }
            }
          }
        }
      }
    } catch (err) {
      log.warn?.('[alchemy-native] Erro ao processar onEatItem:', err?.message || err);
    }

    if (typeof previousOnEatItem === 'function') {
      return previousOnEatItem(actorId, baseId);
    }
  };

  const handle = {
    stop() {
      clearInterval(syncTimer);
      for (const t of resyncTimers) clearTimeout(t);
      resyncTimers.clear();
      syncedActors.clear();
      recentConsumables.clear();
      if (uiEventRouter) {
        try { uiEventRouter.unregister('alchemy'); } catch { /* ignore */ }
      }
      if (commandRegistry) {
        try { commandRegistry.unregister(MANUSCRIPT_COMMANDS); } catch { /* ignore */ }
      }
      if (mp.onEatItem !== previousOnEatItem) mp.onEatItem = previousOnEatItem;
      delete mp.__aetheriusAlchemyNativeBridge;
    },
  };
  mp.__aetheriusAlchemyNativeBridge = handle;
  log.info?.('[alchemy-native] Ponte de consumo nativo (SkyUI/Northstar) ativa: Kit Portatil, Lua Psicodelica, Veneno, Toxicidade + /manuscritos.');
  return handle;
}

module.exports = { install };
