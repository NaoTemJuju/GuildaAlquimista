'use strict';
// Aetherius (21/11, Sistema Caçadores): parte do CLIENTE dos máximos da Lua Psicodélica.
// Mesmo padrão do SkyDeath (skydeath/src/client.js:178-216, aidWeakness): o servidor publica numa propriedade
// só do dono { mult, until, spell: {plugin, local} } e este updateOwner põe/tira a habilidade do plugin.
//   - A habilidade tem 3 MGEF PeakValueModifier (Health/Magicka/Stamina, Detrimental + Recover); a magnitude é
//     ABSOLUTA e calculada aqui por personagem, via setNthEffectMagnitude, como o SkyDeath faz.
//   - Base = getBaseActorValue (já tem classe/atributos, que o servidor grava com Actor.SetActorValue,
//     DevAttributes.cpp:55), NÃO getActorValueMax: este inclui buffs temporários como o +100 do próprio ALCH, e
//     a redução calculada sobre ele zerava os máximos quando o buff acabava (revisão Neon #2, achado 1).
//   - Alvo final = base × mult × (0,5 se o SkyDeath estiver ativo). A magnitude desconta o que o SkyDeath já tira
//     (getNthEffectMagnitude do feitiço dele, como skydeath/src/client.js:203), então os dois não somam demais.
//   - A chave inclui a base arredondada e o SkyDeath: se a base mudar (atributos chegando depois do login,
//     pontos alocados) ou o SkyDeath entrar/sair, o feitiço é tirado e reposto com a magnitude certa.
//   - Antes de reduzir, enche o valor atual (para a redução não matar quem está ferido) e, quando o motor
//     confirmar os máximos novos, devolve a mesma porcentagem que o jogador tinha.
//   - Não mexe enquanto o SkyDeath espera o motor (skyDeathAidLedger.pending), senão o ledger dele não fecha.
// O feitiço é só do dono: vizinhos nunca o recebem. Roda a cada update (types/mp.d.ts, updateOwner).
function luaMax(ctx) {
  const sp = ctx.sp, a = sp.Actor.from(ctx.refr), now = Date.now(), v = ctx.value || null;
  if (!a?.is3DLoaded?.() || !sp.storage) return;
  if (sp.storage.skyDeathAidLedger?.pending) return;
  const want = v && Number.isFinite(v.until) && now < v.until && v.spell && v.mult > 0 && v.mult < 1 ? v : null;
  const spellOf = d => (d ? sp.Spell?.from(sp.Game.getFormFromFile?.(d.local, d.plugin)) : null);
  const avs = ['health', 'magicka', 'stamina'];
  const ratios = () => avs.map(av => Math.max(0, Math.min(1, a.getActorValuePercentage(av))));
  const adjust = fractions => avs.forEach((av, i) => {
    const target = Math.max(av === 'health' ? 1 : 0, a.getActorValueMax(av) * fractions[i]), delta = target - a.getActorValue(av);
    if (delta > 0) a.restoreActorValue(av, delta); else if (delta < 0) a.damageActorValue(av, -delta);
  });
  let ledger = sp.storage.aethLuaMaxLedger;
  if (ledger?.pending) {
    const ready = avs.every((av, i) => Math.abs(a.getActorValueMax(av) - ledger.targets[i]) < 0.1);
    if (ready) adjust(ledger.fractions);
    else if (now - ledger.at <= 5000) return;
    // Pronto, ou o motor não confirmou em 5 s: segue (sem travar para sempre).
    ledger.pending = false;
    sp.storage.aethLuaMaxLedger = ledger.key ? ledger : null;
    return;
  }
  const skyDeath = sp.Spell?.from(sp.Game.getFormFromFile?.(0x80e, 'SkyDeath-Ghosts.esp'));
  const skyDeathOn = !!(skyDeath && a.hasSpell(skyDeath));
  const skyDeathCut = avs.map((_, i) => (skyDeathOn ? Math.max(0, skyDeath.getNthEffectMagnitude(i) || 0) : 0));
  const base = avs.map(av => a.getBaseActorValue(av));
  const key = want ? `${want.spell.plugin}:${want.spell.local}:${want.mult}:${base.map(Math.round)}:${skyDeathOn ? skyDeathCut.map(Math.round) : 0}` : null;
  const current = ledger?.key ? spellOf(ledger.spell) : null;
  if (current && a.hasSpell(current)) {
    if (ledger.key === key) return;
    // Venceu, trocou de penalidade ou a base/SkyDeath mudou: tira e devolve a porcentagem; o próximo update repõe.
    const fractions = ratios(), maxima = avs.map(av => a.getActorValueMax(av));
    sp.storage.aethLuaMaxLedger = { at: now, pending: true, key: null, targets: maxima.map((m, i) => m + ledger.amounts[i]), fractions };
    a.removeSpell(current);
    return;
  }
  if (!want) { sp.storage.aethLuaMaxLedger = null; return; }
  const spell = spellOf(want.spell);
  if (!spell) return;
  const fractions = ratios(), maxima = avs.map(av => a.getActorValueMax(av));
  const amounts = avs.map((av, i) => {
    const floor = av === 'health' ? 1 : 0;
    const target = Math.max(floor, base[i] * want.mult * (skyDeathOn ? 0.5 : 1));
    return Math.max(0, base[i] - skyDeathCut[i] - target);
  });
  amounts.forEach((x, i) => spell.setNthEffectMagnitude(i, x));
  avs.forEach((av, i) => { const delta = maxima[i] - a.getActorValue(av); if (delta > 0) a.restoreActorValue(av, delta); });
  sp.storage.aethLuaMaxLedger = { at: now, pending: true, key, spell: want.spell, amounts, targets: maxima.map((m, i) => m - amounts[i]), fractions };
  a.addSpell(spell, false);
}

module.exports = { luaMax, owner: `(${luaMax.toString()})(ctx);` };
