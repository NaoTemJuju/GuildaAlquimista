'use strict';
// Aetherius (Alquimia — Runtime Autoritativo dos 42 Efeitos do Catálogo 2 + Porta DamageSystem).
// Conecta o motor puro `catalog2-effects-engine.cjs` ao servidor SkyMP:
//   - Consumo de poções (`native-consumption-bridge.js` e `aetheriusInventoryService.ts`)
//   - Venenos e óleos em armas (`aetheriusWeaponPoison.ts` / `AETHERIUS - VENENO`)
//   - Sobrevivência (`survival-service.js`), Morte (`skydeath`), Magia/Cura (`magic-service.js`)
//   - Sobrenatural (`blood-reserve.js`, `blood-effects.js`, `forced-werewolf.js`, `veil-bond.js`, `veil-terror.js`)
//   - Property replicada `alchemyCatalog2Effects` (efeitos nativos reversíveis no cliente)
//   - Porta somente-leitura + ciclo de vida `globalThis.aetheriusAlchemyDamagePort` (REQUISITO_ENCANTAMENTOS_E_POCOES.md)

const fs = require('node:fs');
const path = require('node:path');

const CLIENT_PROP = 'alchemyCatalog2Effects';
const TICK_MS = 1000;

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
 * Executa efeitos locais reversíveis no cliente do dono (SkyrimPlatform updateOwner).
 * Todo delta aplicado em ActorValues é rastreado em `ctx.state.c2` e revertido com exatidão
 * quando o efeito expira ou é purificado.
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
    muffleApplied: false,
    waterBreathApplied: false,
    ichorMagicka: 0,
    ichorStamina: 0,
    lastTickAt: 0,
    lastPulseAt: 0,
    lastTruthNoticeAt: 0,
    lastStamina: -1,
    wasInAir: false,
    airStartHp: 0,
  });

  const active = ctx.value && ctx.value.v === 1 && ctx.value.active ? ctx.value.active : {};
  const now = Date.now();
  const inCombat = Boolean(p.isInCombat && p.isInCombat());
  const swimming = Boolean(p.isSwimming && p.isSwimming());
  const sprinting = Boolean(p.isSprinting && p.isSprinting());

  // 1) Peregrino: CarryWeight (+40)
  const wantCarry = active.pilgrim ? Number(active.pilgrim.carryWeight) || 40 : 0;
  if (wantCarry !== s.carryBonus) {
    try { p.modActorValue('CarryWeight', wantCarry - s.carryBonus); } catch (e) {}
    s.carryBonus = wantCarry;
  }

  // 2) Devoradora Arcana: AbsorbChance
  const wantAbsorb = active.arcaneDevourer ? Number(active.arcaneDevourer.absorbPct) || 0 : 0;
  if (wantAbsorb !== s.absorbBonus) {
    try { p.modActorValue('AbsorbChance', wantAbsorb - s.absorbBonus); } catch (e) {}
    s.absorbBonus = wantAbsorb;
  }

  // 3) Ícor Carmesim: surto de atributos temporário (Magicka/Stamina)
  const wantIchor = active.crimsonIchor ? Math.round((Number(active.crimsonIchor.powerPct) || 35) * 1.5) : 0;
  if (wantIchor !== s.ichorMagicka) {
    try { p.modActorValue('Magicka', wantIchor - s.ichorMagicka); } catch (e) {}
    try { p.modActorValue('Stamina', wantIchor - s.ichorStamina); } catch (e) {}
    s.ichorMagicka = wantIchor;
    s.ichorStamina = wantIchor;
  }

  // 4) Frasco da Neblina: Muffle + Invisibility local
  const wantMuffle = Boolean(active.mist);
  if (wantMuffle !== s.muffleApplied) {
    try { p.modActorValue('MoveNoiseMult', wantMuffle ? -1 : 1); } catch (e) {}
    try { p.setActorValue('Invisibility', wantMuffle ? 1 : 0); } catch (e) {}
    s.muffleApplied = wantMuffle;
  }

  // 5) Poção das Profundezas: WaterBreathing
  const wantWb = Boolean(active.depths);
  if (wantWb !== s.waterBreathApplied) {
    try { p.setActorValue('WaterBreathing', wantWb ? 1 : 0); } catch (e) {}
    s.waterBreathApplied = wantWb;
  }

  // 6) Velocidade condicional: Profundezas (nado) + Reflexos Felinos (fora de combate)
  let wantSpeed = 0;
  if (active.depths && swimming) wantSpeed += Number(active.depths.swimSpeedPct) || 20;
  if (active.feline && !inCombat) wantSpeed += Number(active.feline.oocSpeedPct) || 8;
  if (wantSpeed !== s.speedBonus) {
    try { p.modActorValue('SpeedMult', wantSpeed - s.speedBonus); } catch (e) {}
    s.speedBonus = wantSpeed;
  }

  // 7) Vontade Inabalável: limpa paralisia local imediatamente
  if (active.unstoppable) {
    try {
      if ((p.getActorValue('Paralysis') || 0) > 0) p.setActorValue('Paralysis', 0);
    } catch (e) {}
  }

  // 8) Reflexos Felinos: amortecimento imediato ao sofrer dano de queda (ao pousar)
  if (active.feline && p.getActorValue) {
    let falling = false;
    try { falling = Boolean(p.isInMidair && p.isInMidair()); } catch (e) { falling = false; }
    if (falling) {
      if (!s.wasInAir) {
        s.wasInAir = true;
        try { s.airStartHp = p.getActorValue('Health') || 0; } catch (e) { s.airStartHp = 0; }
      }
    } else if (s.wasInAir) {
      s.wasInAir = false;
      try {
        const hpNow = p.getActorValue('Health') || 0;
        const lost = s.airStartHp - hpNow;
        if (lost > 5 && !inCombat) {
          const refund = lost * ((Number(active.feline.fallReductionPct) || 50) / 100);
          if (refund > 1) p.restoreActorValue('Health', refund);
        }
      } catch (e) {}
    }
  } else {
    s.wasInAir = false;
  }

  // Tick de 1 segundo para efeitos contínuos suaves
  if (now - s.lastTickAt < 1000) return;
  const dt = s.lastTickAt ? Math.min(2, (now - s.lastTickAt) / 1000) : 1;
  s.lastTickAt = now;

  // Profundezas: reduz gasto de vigor ao nadar
  if (active.depths && swimming) {
    const stam = Number(active.depths.swimStaminaPerSec) || 4;
    try { p.restoreActorValue('Stamina', stam * dt); } catch (e) {}
  }

  // Peregrino: devolve parte do vigor em Sprint fora de combate
  if (active.pilgrim && sprinting && !inCombat) {
    try {
      const curStam = p.getActorValue('Stamina') || 0;
      if (s.lastStamina > curStam) {
        const spent = Math.min(20, s.lastStamina - curStam);
        const refund = spent * ((Number(active.pilgrim.sprintRefundPct) || 40) / 100);
        if (refund > 0.5) p.restoreActorValue('Stamina', refund);
      }
      s.lastStamina = p.getActorValue('Stamina') || curStam;
    } catch (e) {}
  } else if (active.ironBalance) {
    // Equilíbrio Férreo: devolve parte do vigor gasto ao bloquear/esquivar
    try {
      const curStam = p.getActorValue('Stamina') || 0;
      if (s.lastStamina > curStam + 8) {
        const spent = Math.min(35, s.lastStamina - curStam);
        const refund = spent * ((Number(active.ironBalance.reducePct) || 30) / 100);
        if (refund > 1) p.restoreActorValue('Stamina', refund);
      }
      s.lastStamina = p.getActorValue('Stamina') || curStam;
    } catch (e) {}
  } else {
    try { s.lastStamina = p.getActorValue('Stamina') || -1; } catch (e) { s.lastStamina = -1; }
  }

  // Unguento Cicatrizante de Viagem: +2 HP/s e +3 Stamina/s somente fora de combate
  if (active.travelSalve && !inCombat) {
    try {
      const hpPerSec = Number(active.travelSalve.hpPerSec) || 2;
      const stPerSec = Number(active.travelSalve.staminaPerSec) || 3;
      p.restoreActorValue('Health', hpPerSec * dt);
      p.restoreActorValue('Stamina', stPerSec * dt);
    } catch (e) {}
  }

  // Mente Desperta: quebra regen delay ao encostar no piso de Magicka
  if (active.awakeMind) {
    try {
      const mag = p.getActorValue('Magicka') || 0;
      if (mag <= 3) {
        p.restoreActorValue('Magicka', Number(active.awakeMind.zeroFloorPulse) || 5);
      }
    } catch (e) {}
  }

  // Olho da Presa: pulso Detect Life focado em criaturas
  if (active.preyEye) {
    const pulseMs = Math.max(3000, (Number(active.preyEye.pulseSec) || 6) * 1000);
    if (now - s.lastPulseAt >= pulseMs) {
      s.lastPulseAt = now;
      try {
        const detectSpell = sp.Spell && sp.Spell.from(sp.Game.getFormEx(0x000211EB));
        if (detectSpell && detectSpell.cast) detectSpell.cast(p, p);
      } catch (e) {}
    }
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

  // Registra property replicada para o cliente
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

  const lastClientSig = new Map();
  const tempTimers = new Map();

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
      mp.callPapyrusFunction?.('method', 'Actor', method, { type: 'form', desc }, args);
    } catch { /* ator pode ter descarregado */ }
  }

  function syncClientActor(actorId, force = false) {
    try {
      const snap = engine.getClientEffectsSnapshot(actorId);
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
          // Mente Desperta reduz dreno/dano de Magicka no alvo!
          let amount = Number(act.amount) || 0;
          if (act.av === 'Magicka' && amount > 0) {
            const cm = engine.getCombatModifiers(act.targetId);
            if (cm.magickaDrainReductionPercent > 0) {
              amount = Math.max(0.5, amount * (1 - cm.magickaDrainReductionPercent / 100));
            }
          }
          if (amount > 0) {
            callActorMethod(act.targetId, 'DamageActorValue', [act.av, amount]);
            executed++;
          }
          break;
        }
        case 'temp_mod_av': {
          const key = `${act.targetId}:mod:${act.av}`;
          callActorMethod(act.targetId, 'ModActorValue', [act.av, act.delta]);
          executed++;
          setTempTimer(key, act.durationSec * 1000, () => {
            callActorMethod(act.targetId, 'ModActorValue', [act.av, -act.delta]);
          });
          break;
        }
        case 'temp_armor_break_percent': {
          // Aplica redução proporcional com teto rígido (30–40%) e restaura no fim
          const estArmor = 250;
          const delta = -Math.round((estArmor * Math.min(40, act.percent)) / 100);
          const key = `${act.targetId}:armorBreak`;
          if (!tempTimers.has(key)) {
            callActorMethod(act.targetId, 'ModActorValue', ['DamageResist', delta]);
          }
          executed++;
          setTempTimer(key, act.durationSec * 1000, () => {
            callActorMethod(act.targetId, 'ModActorValue', ['DamageResist', -delta]);
          });
          break;
        }
        case 'temp_elemental_resist_penalty': {
          const delta = -Math.abs(Math.round(act.penaltyPercent));
          const key = `${act.targetId}:elemResist`;
          if (!tempTimers.has(key)) {
            callActorMethod(act.targetId, 'ModActorValue', ['FireResist', delta]);
            callActorMethod(act.targetId, 'ModActorValue', ['FrostResist', delta]);
            callActorMethod(act.targetId, 'ModActorValue', ['ElectricResist', delta]);
          }
          executed++;
          setTempTimer(key, act.durationSec * 1000, () => {
            callActorMethod(act.targetId, 'ModActorValue', ['FireResist', -delta]);
            callActorMethod(act.targetId, 'ModActorValue', ['FrostResist', -delta]);
            callActorMethod(act.targetId, 'ModActorValue', ['ElectricResist', -delta]);
          });
          break;
        }
        case 'suppress_regen': {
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
          callActorMethod(act.targetId, 'DamageActorValue', ['Stamina', drainAmt]);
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

  // Hook em mp.onAetheriusHit para:
  //   1) Cancelar Unguento Cicatrizante de Viagem ao entrar em combate / levar dano
  //   2) Quebrar Frasco da Neblina ao atacar
  //   3) Aplicar mitigação da Pele de Pedra (flechas/virotes e golpes pesados)
  //   4) Aplicar penalidade de Fadiga Súbita ao bloquear
  //   5) Aplicar redução de dano causado (Ruína Abissal / Toxina Cega / Veneno Quitinoso)
  const prevOnHit = mp.onAetheriusHit;
  const wrappedOnHit = (aggressorId, targetId, sourceId, blocked, bash, damage, ...rest) => {
    try {
      if (aggressorId) {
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

          // Pele de Pedra: mitiga dano de flechas/virotes ou golpes pesados (damage alto/bash)
          let refundPct = 0;
          const isRanged = readWeaponIsRanged(mp, sourceId);
          if (targetCm.arrowDamageReductionPercent > 0 && isRanged) {
            refundPct = Math.max(refundPct, targetCm.arrowDamageReductionPercent);
          } else if (targetCm.powerAttackDamageReductionPercent > 0 && (bash || dmg >= 35)) {
            refundPct = Math.max(refundPct, targetCm.powerAttackDamageReductionPercent);
          }

          // Debuff no agressor (Ruína Abissal / Toxina Cega / Quitinoso) reduz dano efetivo
          if (aggCm && aggCm.damageDealtPenaltyPercent > 0) {
            refundPct = Math.min(60, refundPct + aggCm.damageDealtPenaltyPercent);
          }

          if (refundPct > 0) {
            const refund = Math.round(dmg * (refundPct / 100) * 10) / 10;
            if (refund >= 1 && mp.get?.(targetId, 'isDead') === false) {
              callActorMethod(targetId, 'RestoreActorValue', ['Health', refund]);
            }
          }

          // Fadiga Súbita: ao bloquear, drena stamina extra proporcional
          if (blocked && targetCm.defenseStaminaCostIncreasePercent > 0) {
            const extraDrain = Math.max(4, Math.round(dmg * (targetCm.defenseStaminaCostIncreasePercent / 100) * 0.4));
            callActorMethod(targetId, 'DamageActorValue', ['Stamina', extraDrain]);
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

  // Tick de 1s: expira buffs e sincroniza snapshot dos jogadores online
  const tickTimer = setInterval(() => {
    try {
      const online = mp.get?.(0, 'onlinePlayers');
      if (!Array.isArray(online)) return;
      const onlineSet = new Set(online);
      for (const id of Array.from(lastClientSig.keys())) {
        if (!onlineSet.has(id)) {
          lastClientSig.delete(id);
          engine.onDisconnect(id);
        }
      }
      const expiredBatches = engine.purgeAllExpired();
      for (const batch of expiredBatches) {
        if (onlineSet.has(batch.actorId)) syncClientActor(batch.actorId, true);
      }
      for (const actorId of online) {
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
      delete mp.__aetheriusAlchemyCatalog2;
      if (globalThis.aetheriusAlchemyCatalog2 === api) delete globalThis.aetheriusAlchemyCatalog2;
      if (globalThis.aetheriusAlchemyDamagePort === damagePort) delete globalThis.aetheriusAlchemyDamagePort;
    },
  };

  mp.__aetheriusAlchemyCatalog2 = api;
  globalThis.aetheriusAlchemyCatalog2 = api;
  globalThis.aetheriusAlchemyDamagePort = damagePort;
  log.info?.(`[alchemy-catalog2] Runtime dos 42 efeitos do Catálogo 2 ativo (config=${engine.balance.configVersion}) + porta DamageSystem exposta.`);
  return api;
}

module.exports = { install, catalog2ClientOwner, CLIENT_PROP };
