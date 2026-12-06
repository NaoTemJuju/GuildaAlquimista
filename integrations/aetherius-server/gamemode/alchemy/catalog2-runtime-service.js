'use strict';
// Aetherius (Alquimia — Runtime Autoritativo dos 42 Efeitos do Catálogo 2 + Porta DamageSystem).
// Regras críticas de autoridade do SkyMP (verificadas no C++ MpActor.cpp / CropRegeneration.cpp / PapyrusActor.cpp):
//   1. Health, Magicka e Stamina são autoritativos no servidor (`CropRegeneration` reverte qualquer
//      `restoreActorValue` chamado apenas no cliente). Portanto, TODA cura, regeneração, amortecimento
//      de queda, devolução de stamina ou pulso de magicka executa NO SERVIDOR via `RestoreActorValue`
//      ou `mp.set(actorId, 'percentages', ...)`!
//   2. `PapyrusActor` no servidor C++ NÃO implementa `ModActorValue` (apenas `RestoreActorValue`,
//      `DamageActorValue` e `SetActorValue`). Quebra de armadura e penalidade elemental atuam
//      autoritativamente no cálculo de dano do servidor (`onAetheriusHit` / `onSkySocialSpellHit`)
//      + visual/AV reversível no cliente (`catalog2ClientOwner`) quando o alvo é jogador.
//   3. `mp.onSkyDeathHealth` é disparado pelo C++ para TODA mudança de vida (inclusive quedas com
//      aggressor === 0 e mortes vanilla quando SkyDeath está desligado). Encadear este hook garante
//      funcionamento de `Tônico de Reflexos Felinos` (-50% dano de queda), `Elixir do Último Suspiro`
//      (salva de golpe/queda mortal com ou sem SkyDeath), `Veneno Necrótico` (-45% cura recebida) e
//      bloqueio de regeneração (`Soro de Prata` / `Toxina do Colosso`).

const fs = require('node:fs');
const path = require('node:path');

const CLIENT_PROP = 'alchemyCatalog2Effects';
const FLAGS_EVENT = '_alchemyCatalog2Flags';
const TICK_MS = 1000;
const HOSTILE_HIT_WINDOW_MS = 3500;

function resolveAlchemyModule() {
  const candidates = [
    process.env.AETHERIUS_ALCHEMY_MODULE_PATH,
    'E:/Aetherius/Alquimia/ModAlquimia/GuildaAlquimista-Hearthbrew/server/src/index.cjs',
    path.resolve(__dirname, '../../gameplay/alchemy/src/index.cjs'),
    'E:/Aetherius/Alquimia/ModAlquimia/GuildaAlquimista/server/src/index.cjs',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const mod = require(candidate);
    if (typeof mod.createCatalog2EffectsEngine === 'function') {
      return { mod, root: path.resolve(path.dirname(candidate), '..') };
    }
  }
  return null;
}

/**
 * EventSource leve no cliente (mesmo padrão de SWIM_SNIPPET em survival-service.js):
 * informa ao servidor { inCombat, swimming, sprinting } apenas quando muda ou a cada 5s enquanto ativo.
 */
const FLAGS_SNIPPET = `
  var lastKey = '';
  var sentAt = 0;
  var checkedAt = 0;
  ctx.sp.on('update', function () {
    try {
      var now = Date.now();
      if (now - checkedAt < 500) return;
      checkedAt = now;
      var p = ctx.sp.Game.getPlayer();
      if (!p) return;
      var c = Boolean(p.isInCombat && p.isInCombat());
      var w = Boolean(p.isSwimming && p.isSwimming());
      var s = Boolean(p.isSprinting && p.isSprinting());
      var key = (c ? '1' : '0') + (w ? '1' : '0') + (s ? '1' : '0');
      if (key !== lastKey || ((c || w || s) && now - sentAt >= 5000)) {
        lastKey = key;
        sentAt = now;
        ctx.sendEvent(c, w, s);
      }
    } catch (e) {}
  });
`;

/**
 * Executa SOMENTE efeitos locais do Skyrim que NÃO entram em conflito com o CropRegeneration
 * do servidor (CarryWeight, SpeedMult, WaterBreathing, AbsorbChance, Invisibility/Muffle,
 * VoiceAuraWhisper1 pulse, Paralysis=0, câmera do Narcótico, aviso RP do Soro da Verdade,
 * debuffs visuais de DamageResist/ElementalResist em jogadores).
 * NUNCA chama restoreActorValue em Health/Magicka/Stamina aqui — isso é 100% feito no servidor!
 */
function catalog2ClientOwner(ctx) {
  const sp = ctx.sp;
  if (!sp || !sp.Game) return;
  const p = sp.Game.getPlayer();
  if (!p || (p.isDead && p.isDead())) return;

  const s = ctx.state.c2 || (ctx.state.c2 = {
    carryBonus: 0,
    speedBonus: 0,
    absorbBonus: 0,
    armorPenalty: 0,
    elemPenalty: 0,
    muffleApplied: false,
    waterBreathApplied: false,
    lastTickAt: 0,
    lastPulseAt: 0,
    lastTruthNoticeAt: 0,
  });

  const active = ctx.value && ctx.value.v === 1 && ctx.value.active ? ctx.value.active : {};
  const now = Date.now();
  const inCombat = Boolean(p.isInCombat && p.isInCombat());
  const swimming = Boolean(p.isSwimming && p.isSwimming());

  // 1) Peregrino: CarryWeight (+40) — reversível com exatidão
  const wantCarry = active.pilgrim ? Number(active.pilgrim.carryWeight) || 40 : 0;
  if (wantCarry !== s.carryBonus) {
    try { p.modActorValue('CarryWeight', wantCarry - s.carryBonus); } catch (e) {}
    s.carryBonus = wantCarry;
  }

  // 2) Devoradora Arcana: AbsorbChance — reversível com exatidão
  const wantAbsorb = active.arcaneDevourer ? Number(active.arcaneDevourer.absorbPct) || 0 : 0;
  if (wantAbsorb !== s.absorbBonus) {
    try { p.modActorValue('AbsorbChance', wantAbsorb - s.absorbBonus); } catch (e) {}
    s.absorbBonus = wantAbsorb;
  }

  // 3) Frasco da Neblina: Muffle + Invisibility local (vizinhos sincronizados via magic-service)
  const wantMuffle = Boolean(active.mist);
  if (wantMuffle !== s.muffleApplied) {
    try { p.modActorValue('MoveNoiseMult', wantMuffle ? -1 : 1); } catch (e) {}
    try { p.setActorValue('Invisibility', wantMuffle ? 1 : 0); } catch (e) {}
    s.muffleApplied = wantMuffle;
  }

  // 4) Poção das Profundezas: WaterBreathing
  const wantWb = Boolean(active.depths);
  if (wantWb !== s.waterBreathApplied) {
    try { p.setActorValue('WaterBreathing', wantWb ? 1 : 0); } catch (e) {}
    s.waterBreathApplied = wantWb;
  }

  // 5) Velocidade condicional: Profundezas (nado) + Reflexos Felinos (fora de combate)
  // Inclui micro-refresh em CarryWeight para a engine do Skyrim recalcular SpeedMult na hora!
  let wantSpeed = 0;
  if (active.depths && swimming) wantSpeed += Number(active.depths.swimSpeedPct) || 20;
  if (active.feline && !inCombat) wantSpeed += Number(active.feline.oocSpeedPct) || 8;
  if (wantSpeed !== s.speedBonus) {
    try {
      p.modActorValue('SpeedMult', wantSpeed - s.speedBonus);
      p.modActorValue('CarryWeight', 0.01);
      p.modActorValue('CarryWeight', -0.01);
    } catch (e) {}
    s.speedBonus = wantSpeed;
  }

  // 6) Debuffs de Armadura e Resistência Elemental no jogador (Ruína Abissal / Dwemer / Dracônico)
  const wantArmorPen = active.armorBreak ? Number(active.armorBreak.delta) || 0 : 0;
  if (wantArmorPen !== s.armorPenalty) {
    try { p.modActorValue('DamageResist', wantArmorPen - s.armorPenalty); } catch (e) {}
    s.armorPenalty = wantArmorPen;
  }
  const wantElemPen = active.elemPenalty ? Number(active.elemPenalty.delta) || 0 : 0;
  if (wantElemPen !== s.elemPenalty) {
    const diff = wantElemPen - s.elemPenalty;
    try {
      p.modActorValue('FireResist', diff);
      p.modActorValue('FrostResist', diff);
      p.modActorValue('ElectricResist', diff);
    } catch (e) {}
    s.elemPenalty = wantElemPen;
  }

  // 7) Vontade Inabalável: limpa paralisia local imediatamente
  if (active.unstoppable) {
    try {
      if ((p.getActorValue('Paralysis') || 0) > 0) p.setActorValue('Paralysis', 0);
    } catch (e) {}
  }

  // Tick local de 1s apenas para efeitos sensoriais/visuais (Detect Life, câmera, aviso RP)
  if (now - s.lastTickAt < 1000) return;
  s.lastTickAt = now;

  // Olho da Presa: pulso Fire-and-Forget (VoiceAuraWhisper1 = Skyrim.esm|08AFCC, detecta criaturas/animais)
  if (active.preyEye) {
    const pulseMs = Math.max(4000, (Number(active.preyEye.pulseSec) || 6) * 1000);
    if (now - s.lastPulseAt >= pulseMs) {
      s.lastPulseAt = now;
      try {
        const auraSpell = sp.Spell && sp.Spell.from(sp.Game.getFormEx(0x0008AFCC));
        if (auraSpell && auraSpell.cast) auraSpell.cast(p, p);
      } catch (e) {}
    }
  } else {
    s.lastPulseAt = 0;
  }

  // Narcótico de Bolso: tontura visual (não-letal)
  if (active.pocketNarcotic) {
    try {
      if (sp.Utility && !(sp.Utility.isInMenuMode && sp.Utility.isInMenuMode())) {
        sp.Game.shakeCamera(p, 0.08, 0.35);
      }
    } catch (e) {}
  }

  // Soro da Verdade: lembrete visual RP a cada 30s
  if (active.truthSerum) {
    if (now - s.lastTruthNoticeAt >= 30000) {
      s.lastTruthNoticeAt = now;
      try {
        const rem = Number(active.truthSerum.remainingSec) || 0;
        if (sp.Debug && sp.Debug.notification) {
          sp.Debug.notification('Soro da Verdade ativo (' + rem + 's): você não consegue mentir em RP.');
        }
      } catch (e) {}
    }
  }
}

const CLIENT_OWNER_SCRIPT = `(${catalog2ClientOwner.toString()})(ctx);`;

function readActorTargetMeta(mp, targetId) {
  const isPlayer = Boolean(mp.get?.(targetId, 'isOnline') === true);
  const curse = mp.__aetheriusSupernatural?.stateOf?.(targetId)?.curse || '';
  const isSummon = Boolean(mp.__aetheriusMagic?.companions?.has?.(targetId));
  const keywords = [];
  let raceEditorId = '';
  let npcEditorId = '';
  let name = '';

  try {
    const baseDesc = mp.get?.(targetId, 'baseDesc');
    const baseId = typeof baseDesc === 'string' ? Number(mp.getIdFromDesc?.(baseDesc)) || 0 : 0;
    const npc = baseId ? mp.lookupEspmRecordById?.(baseId) : null;
    if (npc?.record) {
      npcEditorId = String(npc.record.editorId || '');
      const fullField = npc.record.fields?.find((f) => f.type === 'FULL');
      if (fullField?.data) name = Buffer.from(fullField.data).toString('utf8').replace(/\0+$/, '').trim();

      const collectKw = (entry) => {
        const kwField = entry?.record?.fields?.find((f) => f.type === 'KWDA');
        if (!kwField?.data) return;
        const buf = Buffer.from(kwField.data);
        for (let i = 0; i + 4 <= buf.length; i += 4) {
          const raw = buf.readUInt32LE(i);
          const gid = typeof entry.toGlobalRecordId === 'function' ? entry.toGlobalRecordId(raw) : raw;
          const kwRec = mp.lookupEspmRecordById?.(gid)?.record;
          if (kwRec?.editorId) keywords.push(String(kwRec.editorId));
        }
      };

      collectKw(npc);
      const rnamField = npc.record.fields?.find((f) => f.type === 'RNAM');
      if (rnamField?.data && rnamField.data.length >= 4) {
        const rawRace = Buffer.from(rnamField.data).readUInt32LE(0);
        const raceId = typeof npc.toGlobalRecordId === 'function' ? npc.toGlobalRecordId(rawRace) : rawRace;
        const race = mp.lookupEspmRecordById?.(raceId);
        if (race?.record) {
          raceEditorId = String(race.record.editorId || '');
          collectKw(race);
        }
      }
    }
  } catch {
    // fallback seguro
  }

  return { isPlayer, curse, isSummon, keywords, raceEditorId, npcEditorId, name };
}

function readWeaponIsRanged(mp, sourceId) {
  if (!sourceId) return false;
  try {
    const rec = mp.lookupEspmRecordById?.(sourceId)?.record;
    if (!rec) return false;
    if (rec.type === 'AMMO' || rec.type === 'PROJ') return true;
    if (rec.type === 'WEAP') {
      const dnam = rec.fields?.find((f) => f.type === 'DNAM');
      if (dnam?.data && dnam.data.length >= 1) {
        const animType = Buffer.from(dnam.data).readUInt8(0);
        return animType === 7 || animType === 9; // Bow (7) or Crossbow (9)
      }
    }
  } catch {
    return false;
  }
  return false;
}

function notifyActor(mp, actorId, text) {
  const msg = String(text || '').trim();
  if (!msg) return;
  try {
    const userId = mp.getUserByActor?.(actorId);
    if (typeof userId === 'number' && userId >= 0) {
      mp.sendCustomPacket?.(userId, JSON.stringify({
        customPacketType: 'aetheriusNotification',
        text: msg.slice(0, 180),
      }));
    }
  } catch { /* ignore */ }
}

function install(mp, { log = console } = {}) {
  if (!mp) return null;
  if (mp.__aetheriusAlchemyCatalog2) return mp.__aetheriusAlchemyCatalog2;

  const pkg = resolveAlchemyModule();
  if (!pkg) {
    log.warn?.('[alchemy-catalog2] Módulo de Alquimia não encontrado; runtime do Catálogo 2 inativo.');
    return null;
  }

  const configPath = process.env.AETHERIUS_ALCHEMY_CONFIG_PATH
    ? path.resolve(process.env.AETHERIUS_ALCHEMY_CONFIG_PATH)
    : path.join(pkg.root, 'config', 'alchemy-defaults.json');
  const config = pkg.mod.loadDefaultAlchemyConfig(configPath);
  const engine = pkg.mod.createCatalog2EffectsEngine({ config });

  // Registra property replicada para efeitos locais do cliente
  try {
    mp.makeProperty(CLIENT_PROP, {
      isVisibleByOwner: true,
      isVisibleByNeighbors: false,
      updateOwner: CLIENT_OWNER_SCRIPT,
      updateNeighbor: '',
    });
  } catch (err) {
    const msg = err?.message || String(err);
    if (!/already|exist/i.test(msg)) {
      log.warn?.('[alchemy-catalog2] Falha ao registrar property alchemyCatalog2Effects:', msg);
    }
  }

  // EventSource de flags leves do cliente ({ inCombat, swimming, sprinting })
  const actorFlags = new Map(); // actorId -> { inCombat, swimming, sprinting, at }
  try {
    if (typeof mp.makeEventSource === 'function') {
      mp.makeEventSource(FLAGS_EVENT, FLAGS_SNIPPET);
      mp[FLAGS_EVENT] = (actorId, inCombat, swimming, sprinting) => {
        if (!Number.isSafeInteger(actorId) || actorId <= 0) return false;
        const c = Boolean(inCombat);
        actorFlags.set(actorId, { inCombat: c, swimming: Boolean(swimming), sprinting: Boolean(sprinting), at: Date.now() });
        // Se entrou em combate, cancela Unguento Cicatrizante de Viagem na hora!
        if (c && engine.hasEffect(actorId, 'travelSalve')) {
          engine.notifyCombatEvent(actorId, { isTarget: false });
          notifyActor(mp, actorId, 'Unguento Cicatrizante de Viagem encerrado ao entrar em combate.');
          syncClientActor(actorId, true);
        }
        return true;
      };
    }
  } catch (err) {
    log.warn?.('[alchemy-catalog2] EventSource de flags indisponível:', err?.message || err);
  }

  const lastClientSig = new Map();
  const tempTimers = new Map();
  const lastHostileHitAt = new Map();      // actorId -> timestamp ms
  const lastBreathGraceUntil = new Map();  // actorId -> timestamp ms
  const lastFallNoticeAt = new Map();      // actorId -> timestamp ms
  const lastStaminaPct = new Map();        // actorId -> number (0..1)
  let insideCatalog2Restore = false;

  function setTempTimer(key, ms, fn) {
    const prev = tempTimers.get(key);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      tempTimers.delete(key);
      try { fn(); } catch { /* ignore */ }
    }, ms);
    if (typeof t.unref === 'function') t.unref();
    tempTimers.set(key, t);
  }

  function callActorMethod(actorId, method, args) {
    try {
      const desc = mp.getDescFromId?.(actorId);
      if (!desc) return;
      if (method === 'RestoreActorValue') insideCatalog2Restore = true;
      try {
        mp.callPapyrusFunction?.('method', 'Actor', method, { type: 'form', desc }, args);
      } finally {
        if (method === 'RestoreActorValue') insideCatalog2Restore = false;
      }
    } catch { /* ator pode ter descarregado */ }
  }

  function buildClientSnapshot(actorId) {
    const base = engine.getClientEffectsSnapshot(actorId);
    const cm = engine.getCombatModifiers(actorId);
    const active = base?.active ? { ...base.active } : {};
    // Remove efeitos que agora executam 100% no servidor (evita qualquer escrita de HP/Mag/Stam no cliente!)
    delete active.travelSalve;
    delete active.awakeMind;
    delete active.ironBalance;
    delete active.crimsonIchor;
    if (cm.armorBreakPercent > 0) {
      active.armorBreak = { delta: -Math.round(cm.armorBreakPercent * 2.5) };
    }
    if (cm.elementalResistPenaltyPercent > 0) {
      active.elemPenalty = { delta: -Math.round(cm.elementalResistPenaltyPercent) };
    }
    return Object.keys(active).length > 0 ? { v: 1, active } : null;
  }

  function syncClientActor(actorId, force = false) {
    try {
      const snap = buildClientSnapshot(actorId);
      const sig = JSON.stringify(snap);
      if (!force && lastClientSig.get(actorId) === sig) return;
      lastClientSig.set(actorId, sig);
      mp.set?.(actorId, CLIENT_PROP, snap);
    } catch { /* ator saiu */ }
  }

  function executePoisonActions(aggressorId, targetId, res) {
    let executed = 0;
    for (const act of res.actions || []) {
      switch (act.type) {
        case 'damage_av': {
          let amount = Number(act.amount) || 0;
          if (act.av === 'Magicka' && amount > 0) {
            const cm = engine.getCombatModifiers(act.targetId);
            if (cm.magickaDrainReductionPercent > 0) {
              amount = Math.max(0.5, amount * (1 - cm.magickaDrainReductionPercent / 100));
            }
          }
          if (amount > 0) {
            callActorMethod(act.targetId, 'DamageActorValue', [String(act.av).toLowerCase(), amount]);
            executed++;
          }
          break;
        }
        case 'temp_mod_av':
        case 'temp_armor_break_percent':
        case 'temp_elemental_resist_penalty': {
          // Estado autoritativo já registrado no engine (`getCombatModifiers`):
          // - Jogadores recebem o debuff visual/AV via `alchemyCatalog2Effects` (syncClientActor)
          // - Tanto jogadores quanto NPCs sofrem o amplificador de dano real em `onAetheriusHit` / `onSkySocialSpellHit`!
          executed++;
          break;
        }
        case 'suppress_regen': {
          // Bloqueio real no servidor em `onSkyDeathHealth` + SpSnippet `HealRateMult = 0` para o hoster/cliente!
          const key = `${act.targetId}:antiRegen`;
          callActorMethod(act.targetId, 'SetActorValue', ['HealRateMult', 0]);
          executed++;
          setTempTimer(key, act.durationSec * 1000, () => {
            callActorMethod(act.targetId, 'SetActorValue', ['HealRateMult', 100]);
          });
          break;
        }
        case 'shorten_summon': {
          try {
            const magic = mp.__aetheriusMagic;
            if (magic && typeof magic.shortenSummon === 'function') {
              if (magic.shortenSummon(act.targetId, act.fraction)) executed++;
            } else if (magic?.companions?.has?.(act.targetId)) {
              const info = magic.companions.get(act.targetId);
              if (info && info.expires > 0) {
                const rem = Math.max(0, info.expires - Date.now());
                info.expires = Date.now() + Math.round(rem * (1 - act.fraction));
                executed++;
              }
            }
          } catch { /* ignore */ }
          break;
        }
        case 'survival_drain': {
          try {
            const surv = mp.__aetheriusSurvival;
            if (surv && typeof surv.drainNeed === 'function') {
              void surv.drainNeed(act.targetId, act.need, act.amount, act.cause);
              executed++;
            }
          } catch { /* ignore */ }
          break;
        }
        case 'drain_stamina_percent': {
          const drainAmt = Math.max(40, Math.round(act.percent * 1.5));
          callActorMethod(act.targetId, 'DamageActorValue', ['stamina', drainAmt]);
          executed++;
          break;
        }
        case 'temp_speed_mult': {
          const key = `${act.targetId}:narcoticSpeed`;
          callActorMethod(act.targetId, 'SetActorValue', ['SpeedMult', act.speedMult]);
          executed++;
          setTempTimer(key, act.durationSec * 1000, () => {
            callActorMethod(act.targetId, 'SetActorValue', ['SpeedMult', 100]);
          });
          break;
        }
        default:
          break;
      }
    }

    for (const notice of res.notices || []) {
      notifyActor(mp, notice.targetId, notice.text);
    }
    if (res.applied.length > 0) {
      syncClientActor(targetId, true);
    }
    return executed;
  }

  function applySkyDeathConvalescence(actorId, reductionPercent) {
    try {
      const weakness = mp.get?.(actorId, 'skyDeathAidWeakness');
      if (!weakness || !weakness.until) {
        notifyActor(mp, actorId, 'Elixir de Convalescença: você não está sob fraqueza pós-resgate.');
        return false;
      }
      const now = Date.now();
      const remaining = Math.max(0, weakness.until - now);
      const calc = engine.computeConvalescenceReduction(reductionPercent, remaining);
      if (calc.cleared) {
        mp.set?.(actorId, 'skyDeathAidWeakness', null);
        const death = mp.get?.(actorId, 'skyDeath');
        if (!death || death.phase === 'ALIVE') {
          mp.set?.(actorId, 'private.indexed.skyDeathActive', false);
        }
        notifyActor(mp, actorId, 'Elixir de Convalescença removeu completamente a fraqueza pós-resgate!');
      } else {
        mp.set?.(actorId, 'skyDeathAidWeakness', { ...weakness, until: now + calc.nextRemainingMs });
        const leftSec = Math.ceil(calc.nextRemainingMs / 1000);
        notifyActor(mp, actorId, `Elixir de Convalescença reduziu a fraqueza pós-resgate (-${Math.round(calc.reductionPercent)}%, restam ${leftSec}s).`);
      }
      return true;
    } catch {
      return false;
    }
  }

  function onPotionConsumed(actorId, effects, context = {}) {
    if (!actorId || !Array.isArray(effects) || effects.length === 0) {
      return { applied: [], rejected: [], immediateActions: [], extraToxicity: 0 };
    }
    const curse = context.curse || mp.__aetheriusSupernatural?.stateOf?.(actorId)?.curse || '';
    const charKey = context.characterKey || (() => {
      try {
        const commands = require('../commands');
        return commands.getActiveCharacterData?.(actorId)?.characterId || `actor:${actorId}`;
      } catch {
        return `actor:${actorId}`;
      }
    })();

    const res = engine.applyConsumedEffects(actorId, effects, {
      ...context,
      curse,
      characterKey: charKey,
    });

    for (const rej of res.rejected) {
      if (rej.message) notifyActor(mp, actorId, rej.message);
    }

    for (const act of res.immediateActions) {
      if (act.type === 'skydeath_convalescence') {
        applySkyDeathConvalescence(actorId, act.reductionPercent);
      } else if (act.type === 'set_invisibility') {
        try { mp.__aetheriusMagic?.setInvisible?.(actorId, act.durationMs); } catch { /* ignore */ }
      } else if (act.type === 'dispel_mental_effects') {
        notifyActor(mp, actorId, 'Extrato da Lucidez purificou efeitos mentais e protege sua mente.');
      } else if (act.type === 'clear_crowd_control') {
        callActorMethod(actorId, 'SetActorValue', ['Paralysis', 0]);
        notifyActor(mp, actorId, 'Vontade Inabalável ativa: imunidade temporária a controle de grupo!');
      } else if (act.type === 'truth_serum_notice') {
        notifyActor(mp, actorId, act.message);
      }
    }

    // Pulso imediato autoritativo para Ícor Carmesim (+Magicka/+Stamina sem dessincronizar máximos!)
    if (res.applied.some((a) => a.id === 'crimsonIchor')) {
      const pct = engine.getCombatModifiers(actorId).crimsonPowerBonusPercent || 35;
      callActorMethod(actorId, 'RestoreActorValue', ['magicka', Math.round(pct * 1.2)]);
      callActorMethod(actorId, 'RestoreActorValue', ['stamina', Math.round(pct * 1.2)]);
      notifyActor(mp, actorId, `Ícor Carmesim ativo (+${Math.round(pct)}% poder mágico e de combate por 45s)!`);
    }

    if (res.applied.length > 0) {
      syncClientActor(actorId, true);
      log.info?.(
        `[alchemy-catalog2] Efeitos ativados em 0x${actorId.toString(16)}: ${res.applied.map((a) => a.id).join(', ')}`,
      );
    }

    return res;
  }

  function onWeaponPoisonHit(aggressorId, targetId, effects, baseDamage = 0) {
    if (!aggressorId || !targetId || !Array.isArray(effects) || effects.length === 0) {
      return { applied: [], executed: 0 };
    }
    const targetMeta = readActorTargetMeta(mp, targetId);
    const res = engine.evaluateWeaponPoisonHit({
      aggressorId,
      targetId,
      effects,
      targetMeta,
      baseDamage,
    });
    const executed = executePoisonActions(aggressorId, targetId, res);
    if (res.applied.length > 0) {
      log.info?.(
        `[alchemy-catalog2] Veneno/Oleo aplicado por 0x${aggressorId.toString(16)} em 0x${targetId.toString(16)}: ${res.applied.map((a) => a.id).join(', ')}`,
      );
    }
    return { ...res, executed };
  }

  // === Hook autoritativo em mp.onSkyDeathHealth ===
  // Cobre TODA mudança de vida no C++ (quedas com aggressor===0, dano letal com ou sem SkyDeath,
  // regeneração bloqueada por Soro de Prata/Toxina do Colosso e cura reduzida por Veneno Necrótico).
  const prevOnHealth = mp.onSkyDeathHealth;
  const wrappedOnHealth = (id, next, previous, maximum, aggressor, source = 0) => {
    try {
      const now = Date.now();
      if ([next, previous, maximum].every(Number.isFinite) && maximum >= 1) {
        const cm = engine.getCombatModifiers(id);

        // 1) Janela de graça pós-Último Suspiro (3s): impede morte imediata no tick seguinte
        if (next < previous && (lastBreathGraceUntil.get(id) || 0) > now) {
          if (next * maximum <= 1 || next < 0.12) {
            const pct = mp.get?.(id, 'percentages') || {};
            mp.set?.(id, 'percentages', { ...pct, health: Math.max(previous, 0.12) });
            return false;
          }
        }

        // 2) Tônico de Reflexos Felinos (-50% dano de queda):
        //    Queda no Skyrim chega no servidor com aggressor === 0 e sem golpe hostil recente!
        if (next < previous && !aggressor && cm.fallDamageReductionPercent > 0) {
          const recentHit = (lastHostileHitAt.get(id) || 0) > now - HOSTILE_HIT_WINDOW_MS;
          const flags = actorFlags.get(id);
          const hpDrop = (previous - next) * maximum;
          if (!recentHit && !flags?.swimming && hpDrop >= 2) {
            const reducedPct = Math.max(0, previous - (previous - next) * (1 - cm.fallDamageReductionPercent / 100));
            if (reducedPct * maximum > 1) {
              const pct = mp.get?.(id, 'percentages') || {};
              mp.set?.(id, 'percentages', { ...pct, health: Math.min(1, reducedPct) });
              if ((lastFallNoticeAt.get(id) || 0) < now - 2000) {
                lastFallNoticeAt.set(id, now);
                notifyActor(mp, id, `Reflexos Felinos amorteceu a queda (-${Math.round(cm.fallDamageReductionPercent)}% dano)!`);
              }
              return false;
            }
            // Se mesmo amortecido pela metade ainda seria letal, segue para o Último Suspiro abaixo!
          }
        }

        // 3) Elixir do Último Suspiro (salva 1x de golpe/queda mortal — funciona COM ou SEM SkyDeath!)
        if (next < previous && next * maximum <= 1 && mp.get?.(id, 'isOnline') === true) {
          const lb = engine.tryConsumeLastBreath(id);
          if (lb?.triggered) {
            lastBreathGraceUntil.set(id, now + lb.graceMs);
            const pct = mp.get?.(id, 'percentages') || {};
            mp.set?.(id, 'percentages', { ...pct, health: lb.restoreHealthFraction });
            notifyActor(mp, id, 'Último Suspiro ativado! Você resistiu ao golpe mortal!');
            syncClientActor(id, true);
            return false;
          }
        }

        // 4) Bloqueio de regeneração (Soro de Prata / Toxina do Colosso) e Anti-Cura (Veneno Necrótico)
        if (next > previous && !insideCatalog2Restore && !globalThis.__aetheriusInsideMagicHeal) {
          const hpGain = (next - previous) * maximum;
          if (cm.antiRegenActive && hpGain <= 15) {
            return false;
          }
          const healMult = engine.getHealingReceivedMultiplier(id);
          if (healMult < 1 && hpGain >= 1) {
            const reducedNext = Math.min(1, previous + (next - previous) * healMult);
            const pct = mp.get?.(id, 'percentages') || {};
            mp.set?.(id, 'percentages', { ...pct, health: reducedNext });
            return false;
          }
        }
      }
    } catch (err) {
      log.warn?.('[alchemy-catalog2] Erro em onSkyDeathHealth:', err?.message || err);
    }

    if (typeof prevOnHealth === 'function') {
      return prevOnHealth(id, next, previous, maximum, aggressor, source);
    }
    return true;
  };
  mp.onSkyDeathHealth = wrappedOnHealth;

  // === Hook autoritativo em mp.onAetheriusHit ===
  const prevOnHit = mp.onAetheriusHit;
  const wrappedOnHit = (aggressorId, targetId, sourceId, blocked, bash, damage, ...rest) => {
    try {
      const now = Date.now();
      if (aggressorId && aggressorId !== targetId) {
        if (targetId) lastHostileHitAt.set(targetId, now);
        const aggEv = engine.notifyCombatEvent(aggressorId, { isAggressor: true });
        if (aggEv.ended.includes('mistFlask')) {
          try { mp.__aetheriusMagic?.setInvisible?.(aggressorId, 0); } catch { /* ignore */ }
        }
        if (aggEv.ended.length > 0) syncClientActor(aggressorId, true);
      }
      if (targetId) {
        const tgtEv = engine.notifyCombatEvent(targetId, { isTarget: true });
        if (tgtEv.ended.length > 0) syncClientActor(targetId, true);

        const dmg = Number(damage) || 0;
        if (dmg > 0) {
          const targetCm = engine.getCombatModifiers(targetId);
          const aggCm = aggressorId ? engine.getCombatModifiers(aggressorId) : null;

          // Mitigação: Pele de Pedra (flechas/virotes e golpes pesados) + debuff no agressor
          let refundPct = 0;
          const isRanged = readWeaponIsRanged(mp, sourceId);
          if (targetCm.arrowDamageReductionPercent > 0 && isRanged) {
            refundPct = Math.max(refundPct, targetCm.arrowDamageReductionPercent);
          } else if (targetCm.powerAttackDamageReductionPercent > 0 && (bash || dmg >= 35)) {
            refundPct = Math.max(refundPct, targetCm.powerAttackDamageReductionPercent);
          }
          if (aggCm && aggCm.damageDealtPenaltyPercent > 0) {
            refundPct = Math.min(60, refundPct + aggCm.damageDealtPenaltyPercent);
          }
          if (refundPct > 0) {
            const refund = Math.round(dmg * (refundPct / 100) * 10) / 10;
            if (refund >= 1 && mp.get?.(targetId, 'isDead') === false) {
              callActorMethod(targetId, 'RestoreActorValue', ['health', refund]);
            }
          }

          // Amplificação autoritativa: Ruína Abissal / Dwemer (quebra de armadura cap 40%) + Ícor Carmesim
          let bonusDmgPct = 0;
          if (targetCm.armorBreakPercent > 0) {
            bonusDmgPct += targetCm.armorBreakPercent * 0.5;
          }
          if (aggCm && aggCm.crimsonPowerBonusPercent > 0) {
            bonusDmgPct += aggCm.crimsonPowerBonusPercent * 0.5;
          }
          if (bonusDmgPct > 0 && mp.get?.(targetId, 'isDead') === false) {
            const extraDmg = Math.round(dmg * (bonusDmgPct / 100) * 10) / 10;
            if (extraDmg >= 1) {
              callActorMethod(targetId, 'DamageActorValue', ['health', extraDmg]);
            }
          }

          // Bloqueio: Equilíbrio Férreo devolve stamina; Fadiga Súbita drena stamina extra
          if (blocked) {
            if (targetCm.dodgeStaminaCostReductionPercent > 0) {
              const refundStam = Math.max(3, Math.round(dmg * (targetCm.dodgeStaminaCostReductionPercent / 100) * 0.35));
              callActorMethod(targetId, 'RestoreActorValue', ['stamina', refundStam]);
            }
            if (targetCm.defenseStaminaCostIncreasePercent > 0) {
              const extraDrain = Math.max(4, Math.round(dmg * (targetCm.defenseStaminaCostIncreasePercent / 100) * 0.4));
              callActorMethod(targetId, 'DamageActorValue', ['stamina', extraDrain]);
            }
          }
        }
      }
    } catch (err) {
      log.warn?.('[alchemy-catalog2] Erro em onAetheriusHit:', err?.message || err);
    }

    if (typeof prevOnHit === 'function') {
      return prevOnHit(aggressorId, targetId, sourceId, blocked, bash, damage, ...rest);
    }
    return true;
  };
  mp.onAetheriusHit = wrappedOnHit;

  // === Tick de 1s NO SERVIDOR (100% autoritativo — zero rollback do CropRegeneration!) ===
  const tickTimer = setInterval(() => {
    try {
      const online = mp.get?.(0, 'onlinePlayers');
      if (!Array.isArray(online)) return;
      const now = Date.now();
      const onlineSet = new Set(online);

      for (const id of Array.from(lastClientSig.keys())) {
        if (!onlineSet.has(id)) {
          lastClientSig.delete(id);
          actorFlags.delete(id);
          lastHostileHitAt.delete(id);
          lastBreathGraceUntil.delete(id);
          lastFallNoticeAt.delete(id);
          lastStaminaPct.delete(id);
          engine.onDisconnect(id);
        }
      }

      const expiredBatches = engine.purgeAllExpired(now);
      for (const batch of expiredBatches) {
        if (onlineSet.has(batch.actorId)) syncClientActor(batch.actorId, true);
      }

      for (const actorId of online) {
        if (mp.get?.(actorId, 'isDead') === true) continue;
        const pct = mp.get?.(actorId, 'percentages') || null;
        const flags = actorFlags.get(actorId) || { inCombat: false, swimming: false, sprinting: false };
        const inCombat = flags.inCombat || engine.isInCombatLockout(actorId, now);

        // 1) Unguento Cicatrizante de Viagem: +2 HP/s e +3 Stamina/s NO SERVIDOR (somente fora de combate!)
        if (engine.hasEffect(actorId, 'travelSalve', now)) {
          if (inCombat) {
            engine.removeBuff(actorId, 'travelSalve', 'entered_combat', now);
            syncClientActor(actorId, true);
          } else if (pct) {
            if (Number(pct.health) < 0.999) {
              callActorMethod(actorId, 'RestoreActorValue', ['health', engine.balance.field.travelSalveHealthPerSecond]);
            }
            if (Number(pct.stamina) < 0.999) {
              callActorMethod(actorId, 'RestoreActorValue', ['stamina', engine.balance.field.travelSalveStaminaPerSecond]);
            }
          }
        }

        // 2) Poção das Profundezas: recupera Stamina ao nadar NO SERVIDOR
        if (engine.hasEffect(actorId, 'depths', now) && flags.swimming && pct && Number(pct.stamina) < 0.999) {
          callActorMethod(actorId, 'RestoreActorValue', ['stamina', engine.balance.field.depthsSwimStaminaRestorePerSecond]);
        }

        // 3) Elixir do Peregrino: reduz gasto de Stamina em Sprint fora de combate NO SERVIDOR
        if (engine.hasEffect(actorId, 'pilgrim', now) && flags.sprinting && !inCombat && pct && Number(pct.stamina) < 0.999) {
          const refund = Math.max(2, Math.round((engine.balance.field.pilgrimSprintStaminaRefundPercent / 100) * 12));
          callActorMethod(actorId, 'RestoreActorValue', ['stamina', refund]);
        }

        // 4) Elixir da Mente Desperta: quebra regen delay ao encostar no piso de Magicka NO SERVIDOR
        if (engine.hasEffect(actorId, 'awakeMind', now) && pct && Number(pct.magicka) <= 0.05) {
          callActorMethod(actorId, 'RestoreActorValue', ['magicka', engine.balance.combat.awakeMindZeroFloorPulse]);
        }

        // 5) Elixir do Equilíbrio Férreo: devolve parte de quedas bruscas de Stamina (esquiva TK Dodge) NO SERVIDOR
        if (pct && Number.isFinite(Number(pct.stamina))) {
          const curStam = Number(pct.stamina);
          const prevStam = lastStaminaPct.get(actorId);
          lastStaminaPct.set(actorId, curStam);
          if (typeof prevStam === 'number' && prevStam - curStam >= 0.12) {
            const ironPct = engine.getCombatModifiers(actorId, now).dodgeStaminaCostReductionPercent;
            if (ironPct > 0) {
              const estSpent = (prevStam - curStam) * 100;
              const refund = Math.max(3, Math.round(estSpent * (ironPct / 100)));
              callActorMethod(actorId, 'RestoreActorValue', ['stamina', refund]);
            }
          }
        }

        syncClientActor(actorId, false);
      }
    } catch { /* ignore */ }
  }, TICK_MS);
  if (typeof tickTimer.unref === 'function') tickTimer.unref();

  // Porta somente-leitura + ciclo de vida para o DamageSystem (REQUISITO_ENCANTAMENTOS_E_POCOES.md)
  const damagePort = Object.freeze({
    apiVersion: 1,
    getCraftedSpec(stableFormKeyOrBaseId, name) {
      if (typeof stableFormKeyOrBaseId === 'string' && typeof globalThis.aetheriusGetCraftedAlchemySpecByKey === 'function') {
        return globalThis.aetheriusGetCraftedAlchemySpecByKey(stableFormKeyOrBaseId, name) || null;
      }
      if (typeof stableFormKeyOrBaseId === 'number' && typeof globalThis.aetheriusGetCraftedAlchemySpec === 'function') {
        return globalThis.aetheriusGetCraftedAlchemySpec(stableFormKeyOrBaseId, name) || null;
      }
      return null;
    },
    getActiveEffects: (actorId) => engine.getActiveEffects(actorId),
    getCombatModifiers: (actorId) => engine.getCombatModifiers(actorId),
    getHealingReceivedMultiplier: (actorId) => engine.getHealingReceivedMultiplier(actorId),
    subscribe: (listener) => engine.subscribeLifecycle(listener),
  });

  const api = {
    engine,
    damagePort,
    onPotionConsumed,
    onWeaponPoisonHit,
    onWhiteHoneyPurify(actorId) {
      const cleared = engine.clearActorEffects(actorId, 'white_honey');
      if (cleared > 0) syncClientActor(actorId, true);
      return cleared;
    },
    getSurvivalModifiers: (actorId) => engine.getSurvivalModifiers(actorId),
    getHealingReceivedMultiplier: (actorId) => engine.getHealingReceivedMultiplier(actorId),
    getToxicityGainMultiplier: (actorId) => engine.getToxicityGainMultiplier(actorId),
    getSupernaturalModifiers: (actorId) => engine.getSupernaturalModifiers(actorId),
    isSilenced: (actorId) => engine.isSilenced(actorId),
    isUnderTruthSerum: (actorId) => engine.isUnderTruthSerum(actorId),
    tryConsumeLastBreath: (actorId, characterKey) => engine.tryConsumeLastBreath(actorId, characterKey),
    getCombatModifiers: (actorId) => engine.getCombatModifiers(actorId),
    getActiveEffects: (actorId) => engine.getActiveEffects(actorId),
    dispose() {
      clearInterval(tickTimer);
      for (const t of tempTimers.values()) clearTimeout(t);
      tempTimers.clear();
      if (mp.onAetheriusHit === wrappedOnHit) mp.onAetheriusHit = prevOnHit;
      if (mp.onSkyDeathHealth === wrappedOnHealth) mp.onSkyDeathHealth = prevOnHealth;
      delete mp.__aetheriusAlchemyCatalog2;
      if (globalThis.aetheriusAlchemyCatalog2 === api) delete globalThis.aetheriusAlchemyCatalog2;
      if (globalThis.aetheriusAlchemyDamagePort === damagePort) delete globalThis.aetheriusAlchemyDamagePort;
    },
  };

  mp.__aetheriusAlchemyCatalog2 = api;
  globalThis.aetheriusAlchemyCatalog2 = api;
  globalThis.aetheriusAlchemyDamagePort = damagePort;
  log.info?.(`[alchemy-catalog2] Runtime autoritativo dos 42 efeitos do Catálogo 2 ativo (config=${engine.balance.configVersion}) + hook onSkyDeathHealth + porta DamageSystem.`);
  return api;
}

module.exports = { install, catalog2ClientOwner, CLIENT_PROP, FLAGS_EVENT };
