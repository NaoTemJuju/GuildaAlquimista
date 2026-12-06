'use strict';
// Aetherius (Alquimia — Efeitos de câmera da Toxicidade por estágio 1..5).
// Observa a property `alchemyToxicity` publicada por aetheriusAlchemyUi.ts e envia
// a property `alchemyToxicityFx` ao dono para aplicar tremores progressivos de câmera
// via `sp.Game.shakeCamera` (pausando automaticamente em menus/UI/Hearthbrew).

const SOURCE_PROP = 'alchemyToxicity';
const FX_PROP = 'alchemyToxicityFx';
const POLL_MS = 1200;

function toxicityFxOwner(ctx) {
  const v = ctx.value;
  const sp = ctx.sp;
  if (!v || v.v !== 1 || !sp || !sp.Game) return;
  const s = ctx.state;
  const now = Date.now();
  const stage = Math.max(1, Math.min(5, Number(v.stage) || 1));
  const value = Math.max(0, Math.min(100, Number(v.value) || 0));
  const prevStage = typeof s.toxFxStage === 'number' ? s.toxFxStage : stage;
  s.toxFxStage = stage;

  if (stage < 2) {
    s.toxFxNextShakeAt = 0;
    return;
  }

  const p = sp.Game.getPlayer();
  if (!p || (p.isDead && p.isDead()) || (p.is3DLoaded && !p.is3DLoaded())) return;

  try {
    if (sp.Utility && sp.Utility.isInMenuMode && sp.Utility.isInMenuMode()) return;
    if (sp.browser && sp.browser.isFocused && sp.browser.isFocused()) return;
    if (sp.storage && sp.storage.aetheriusUiFocused === true) return;
    if (sp.storage && sp.storage.aetheriusInventoryOpen) return;
  } catch { /* ignore */ }

  if (stage > prevStage) {
    const surgeStrength = stage >= 5 ? 0.16 : (stage === 4 ? 0.10 : (stage === 3 ? 0.06 : 0.04));
    const surgeDur = stage >= 5 ? 0.36 : (stage === 4 ? 0.28 : 0.22);
    try { sp.Game.shakeCamera(p, surgeStrength, surgeDur); } catch { /* ignore */ }
    s.toxFxNextShakeAt = now + (stage >= 5 ? 4500 : (stage === 4 ? 10000 : 19000));
    return;
  }

  if (stage < 3) return;
  const intervalMs = stage >= 5 ? (value >= 96 ? 3800 : 4800) : (stage === 4 ? 10500 : 20000);
  if (!s.toxFxNextShakeAt) {
    s.toxFxNextShakeAt = now + Math.round(intervalMs * 0.6);
    return;
  }
  if (now < s.toxFxNextShakeAt) return;

  const jitter = 0.85 + Math.random() * 0.30;
  s.toxFxNextShakeAt = now + Math.round(intervalMs * jitter);
  const strength = stage >= 5 ? (value >= 96 ? 0.17 : 0.13) : (stage === 4 ? 0.08 : 0.045);
  const dur = stage >= 5 ? 0.34 : (stage === 4 ? 0.26 : 0.20);
  try { sp.Game.shakeCamera(p, strength, dur); } catch { /* ignore */ }
}

const UPDATE_OWNER = `(${toxicityFxOwner.toString()})(ctx);`;

function install(mp, { log = console } = {}) {
  if (!mp || typeof mp.makeProperty !== 'function') return null;
  if (mp.__aetheriusToxicityFx) return mp.__aetheriusToxicityFx;

  try {
    mp.makeProperty(FX_PROP, {
      isVisibleByOwner: true,
      isVisibleByNeighbors: false,
      updateNeighbor: '',
      updateOwner: UPDATE_OWNER,
    });
  } catch (err) {
    const msg = err?.message || String(err);
    if (!/already|exist/i.test(msg)) {
      log.warn?.('[toxicity-fx] Falha ao registrar alchemyToxicityFx:', msg);
      return null;
    }
  }

  let rev = 0;
  const lastSigByActor = new Map();

  function tick() {
    let online = [];
    try {
      const list = mp.get(0, 'onlinePlayers');
      if (Array.isArray(list)) online = list;
    } catch { return; }

    const onlineSet = new Set(online);
    for (const actorId of lastSigByActor.keys()) {
      if (!onlineSet.has(actorId)) lastSigByActor.delete(actorId);
    }

    for (const actorId of online) {
      let tox = null;
      try { tox = mp.get(actorId, SOURCE_PROP); } catch { continue; }
      const value = Math.max(0, Math.min(100, Math.round(Number(tox?.value) || 0)));
      const stage = Math.max(1, Math.min(5, Number(tox?.stage) || 1));
      const sig = `${stage}:${value}`;
      if (lastSigByActor.get(actorId) === sig) continue;
      lastSigByActor.set(actorId, sig);
      try {
        mp.set(actorId, FX_PROP, { v: 1, rev: ++rev, stage, value });
      } catch { /* ator desconectou no meio do tick */ }
    }
  }

  const timer = setInterval(tick, POLL_MS);
  if (typeof timer.unref === 'function') timer.unref();

  const handle = {
    stop() {
      clearInterval(timer);
      lastSigByActor.clear();
      delete mp.__aetheriusToxicityFx;
    },
  };
  mp.__aetheriusToxicityFx = handle;
  log.info?.('[toxicity-fx] Efeitos nativos de câmera por toxicidade ativos (alchemyToxicityFx).');
  return handle;
}

module.exports = { install, toxicityFxOwner, UPDATE_OWNER };
