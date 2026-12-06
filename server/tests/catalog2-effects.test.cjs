'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  CATALOG2_EFFECTS,
  validateCatalog2Config,
  classifyTarget,
  createCatalog2EffectsEngine,
  loadDefaultAlchemyConfig,
} = require('../src/index.cjs');

test('Catálogo 2 cobre exatamente os 42 novos MGEFs (0x0840..0x0869) sem duplicidade', () => {
  assert.equal(CATALOG2_EFFECTS.length, 42);
  const keys = new Set(CATALOG2_EFFECTS.map((e) => e.key));
  const ids = new Set(CATALOG2_EFFECTS.map((e) => e.id));
  assert.equal(keys.size, 42);
  assert.equal(ids.size, 42);
  assert.equal(CATALOG2_EFFECTS[0].key, 'GuildAlchemy.esp|000840');
  assert.equal(CATALOG2_EFFECTS[41].key, 'GuildAlchemy.esp|000869');
});

test('Política de balanceamento: aceita default, aceita override válido e rejeita override inválido', () => {
  const cfg = loadDefaultAlchemyConfig();
  const validated = validateCatalog2Config(cfg.catalog2Effects);
  assert.equal(validated.survival.satietyDecayMultiplier, 0.4);
  assert.equal(validated.combat.abyssalRuinArmorBreakMaxCapPercent, 40);

  const custom = validateCatalog2Config({
    ...cfg.catalog2Effects,
    survival: { ...cfg.catalog2Effects.survival, satietyDecayMultiplier: 0.25 },
  });
  assert.equal(custom.survival.satietyDecayMultiplier, 0.25);

  assert.throws(
    () => validateCatalog2Config({ survival: { satietyDecayMultiplier: 1.5 } }),
    /satietyDecayMultiplier/,
  );
  assert.throws(
    () => validateCatalog2Config({ combat: { abyssalRuinArmorBreakMaxCapPercent: 95 } }),
    /abyssalRuinArmorBreakMaxCapPercent/,
  );
  assert.throws(
    () => validateCatalog2Config({ skydeath: { lastBreathCooldownSeconds: 0 } }),
    /lastBreathCooldownSeconds/,
  );
});

test('Sobrevivência e Campo: Saciedade, Hidratação, Repelente, Brasa Líquida, Calor, Banquete e Unguento fora de combate', () => {
  let clock = 100_000;
  const engine = createCatalog2EffectsEngine({ config: loadDefaultAlchemyConfig(), now: () => clock });

  const res = engine.applyConsumedEffects(1, [
    { effectKey: 'GuildAlchemy.esp|000840', duration: 300 },
    { effectKey: 'GuildAlchemy.esp|000841', duration: 300 },
    { effectKey: 'GuildAlchemy.esp|000842', duration: 300 },
    { effectKey: 'GuildAlchemy.esp|000843', duration: 180 },
    { effectKey: 'GuildAlchemy.esp|000844', duration: 300 },
    { effectKey: 'GuildAlchemy.esp|00084C', duration: 300 },
    { effectKey: 'GuildAlchemy.esp|00084A', duration: 90 },
  ]);
  assert.equal(res.applied.length, 7);

  const surv = engine.getSurvivalModifiers(1);
  assert.equal(surv.hungerDecayMultiplier, 0.4);
  assert.equal(surv.thirstDecayMultiplier, 0.4);
  assert.equal(surv.blockWet, true);
  assert.equal(surv.lockCold, true);
  assert.equal(surv.nearHeatRecoveryMultiplier, 2.0);
  assert.equal(surv.foodBonusPercent, 5);

  assert.ok(engine.getClientEffectsSnapshot(1).active.travelSalve);

  // Entrar em combate cancela imediatamente Unguento Cicatrizante de Viagem
  const combat = engine.notifyCombatEvent(1, { isTarget: true });
  assert.deepEqual(combat.ended, ['travelSalve']);
  assert.equal(engine.hasEffect(1, 'travelSalve'), false);

  // Vampiro não pode usar Unguento Cicatrizante de Viagem
  const vampRes = engine.applyConsumedEffects(2, [{ effectKey: 'GuildAlchemy.esp|00084A', duration: 90 }], { curse: 'vampire' });
  assert.equal(vampRes.applied.length, 0);
  assert.equal(vampRes.rejected[0].reason, 'VAMPIRE_BLOCKED');

  // Expiração após 301s
  clock += 301_000;
  const expiredSurv = engine.getSurvivalModifiers(1);
  assert.equal(expiredSurv.hungerDecayMultiplier, 1);
  assert.equal(expiredSurv.blockWet, false);
});

test('Campo & Infiltração: Profundezas, Olho da Presa, Peregrino, Reflexos Felinos e Frasco da Neblina', () => {
  let clock = 50_000;
  const engine = createCatalog2EffectsEngine({ config: loadDefaultAlchemyConfig(), now: () => clock });

  const res = engine.applyConsumedEffects(10, [
    { effectKey: 'GuildAlchemy.esp|000845', duration: 180 },
    { effectKey: 'GuildAlchemy.esp|000848', duration: 90 },
    { effectKey: 'GuildAlchemy.esp|000849', duration: 300 },
    { effectKey: 'GuildAlchemy.esp|00084B', duration: 120 },
    { effectKey: 'GuildAlchemy.esp|000860', duration: 20 },
  ]);
  assert.equal(res.applied.length, 5);
  assert.ok(res.immediateActions.some((a) => a.type === 'set_invisibility' && a.durationMs === 20000));

  const snap = engine.getClientEffectsSnapshot(10).active;
  assert.equal(snap.depths.swimSpeedPct, 20);
  assert.equal(snap.preyEye.pulseSec, 6);
  assert.equal(snap.pilgrim.carryWeight, 40);
  assert.equal(snap.feline.fallReductionPct, 50);
  assert.equal(snap.mist.muffle, true);

  // Atacar quebra Frasco da Neblina
  const hit = engine.notifyCombatEvent(10, { isAggressor: true });
  assert.ok(hit.ended.includes('mistFlask'));
  assert.equal(engine.hasEffect(10, 'mistFlask'), false);
});

test('Alquimia, Combate Tático & DamageSystem lifecycle: Quelante, Equilíbrio, Barreira, Mente, Pele de Pedra, Devoradora, Vontade e Lucidez', () => {
  let clock = 10_000;
  const events = [];
  const engine = createCatalog2EffectsEngine({ config: loadDefaultAlchemyConfig(), now: () => clock });
  const unsub = engine.subscribeLifecycle((ev) => events.push(ev));

  engine.applyConsumedEffects(20, [
    { effectKey: 'GuildAlchemy.esp|000851', magnitude: 35, duration: 180 }, // Quelante
    { effectKey: 'GuildAlchemy.esp|000852', magnitude: 30, duration: 60 },  // Equilíbrio Férreo
    { effectKey: 'GuildAlchemy.esp|000854', magnitude: 45, duration: 60 },  // Barreira Arcana
    { effectKey: 'GuildAlchemy.esp|000855', magnitude: 45, duration: 60 },  // Mente Desperta
    { effectKey: 'GuildAlchemy.esp|00085F', magnitude: 30, duration: 60 },  // Pele de Pedra
    { effectKey: 'GuildAlchemy.esp|000866', magnitude: 45, duration: 30 },  // Devoradora Arcana
    { effectKey: 'GuildAlchemy.esp|000865', duration: 20 },                 // Vontade Inabalável
    { effectKey: 'GuildAlchemy.esp|000850', duration: 60 },                 // Lucidez
  ]);

  assert.equal(engine.getToxicityGainMultiplier(20), 0.65);
  const cm = engine.getCombatModifiers(20);
  assert.equal(cm.dodgeStaminaCostReductionPercent, 30);
  assert.equal(cm.wardStrengthBonusPercent, 45);
  assert.equal(cm.magickaDrainReductionPercent, 45);
  assert.equal(cm.powerAttackDamageReductionPercent, 30);
  assert.equal(cm.arrowDamageReductionPercent, 30);
  assert.equal(cm.spellAbsorbPercent, 45);
  assert.equal(cm.ccImmunity, true);
  assert.equal(cm.mentalProtection, true);
  assert.equal(events.filter((e) => e.type === 'enter').length, 8);

  // Elixir de Purificação limpa tudo e emite saída
  const cleared = engine.clearActorEffects(20, 'white_honey');
  assert.equal(cleared, 8);
  assert.ok(events.some((e) => e.type === 'clear' && e.reason === 'white_honey'));
  assert.equal(engine.getToxicityGainMultiplier(20), 1);
  unsub();
});

test('SkyDeath: Convalescença e Último Suspiro com cooldown interno', () => {
  let clock = 1_000_000;
  const engine = createCatalog2EffectsEngine({ config: loadDefaultAlchemyConfig(), now: () => clock });

  const conv = engine.applyConsumedEffects(30, [{ effectKey: 'GuildAlchemy.esp|000858', magnitude: 75 }]);
  assert.equal(conv.immediateActions[0].type, 'skydeath_convalescence');
  const red75 = engine.computeConvalescenceReduction(75, 600_000);
  assert.equal(red75.nextRemainingMs, 150_000);
  assert.equal(red75.cleared, false);
  const red100 = engine.computeConvalescenceReduction(96, 600_000);
  assert.equal(red100.cleared, true);

  const lb = engine.applyConsumedEffects(30, [{ effectKey: 'GuildAlchemy.esp|000867', duration: 45 }], { characterKey: 'char-30' });
  assert.equal(lb.applied.length, 1);

  const save1 = engine.tryConsumeLastBreath(30, 'char-30');
  assert.equal(save1.triggered, true);
  assert.equal(save1.restoreHealthFraction, 0.12);

  // Segunda tentativa na mesma janela falha (buff foi consumido)
  assert.equal(engine.tryConsumeLastBreath(30, 'char-30').triggered, false);

  // Beber novamente durante cooldown interno (30 min) é rejeitado
  const lb2 = engine.applyConsumedEffects(30, [{ effectKey: 'GuildAlchemy.esp|000867', duration: 45 }], { characterKey: 'char-30' });
  assert.equal(lb2.applied.length, 0);
  assert.equal(lb2.rejected[0].reason, 'COOLDOWN_ACTIVE');

  // Após 31 min, volta a funcionar
  clock += 1860_000;
  const lb3 = engine.applyConsumedEffects(30, [{ effectKey: 'GuildAlchemy.esp|000867', duration: 45 }], { characterKey: 'char-30' });
  assert.equal(lb3.applied.length, 1);
});

test('Sobrenatural: Sangue Frio (Vampiro), Lua Minguante (Lobisomem), Ícor do Pacto (Bruxa) e Ícor Carmesim (Bruxa/Mortal, vetado p/ Vampiro)', () => {
  const engine = createCatalog2EffectsEngine({ config: loadDefaultAlchemyConfig() });

  // Vampiro: aceita Sangue Frio, rejeita Lua Minguante, Pacto e Ícor Carmesim
  const vamp = engine.applyConsumedEffects(40, [
    { effectKey: 'GuildAlchemy.esp|00085C', duration: 600 },
    { effectKey: 'GuildAlchemy.esp|00085D', duration: 600 },
    { effectKey: 'GuildAlchemy.esp|000863', duration: 300 },
    { effectKey: 'GuildAlchemy.esp|000869', magnitude: 35, duration: 45 },
  ], { curse: 'vampire' });
  assert.equal(vamp.applied.length, 1);
  assert.equal(vamp.rejected.length, 3);
  const vMod = engine.getSupernaturalModifiers(40);
  assert.equal(vMod.coldBloodActive, true);
  assert.equal(vMod.bloodDrainMultiplier, 0.15);
  assert.equal(vMod.hideVampireFeral, true);

  // Lobisomem: aceita Lua Minguante
  const wolf = engine.applyConsumedEffects(41, [{ effectKey: 'GuildAlchemy.esp|00085D', duration: 600 }], { curse: 'werewolf' });
  assert.equal(wolf.applied.length, 1);
  const wMod = engine.getSupernaturalModifiers(41);
  assert.equal(wMod.waningMoonActive, true);
  assert.equal(wMod.blockForcedWerewolf, true);

  // Bruxa: aceita Ícor do Pacto (+15 extra além do T5=50 -> 65) e Ícor Carmesim (+10 extra além do T5=50 -> 60)
  const witch = engine.applyConsumedEffects(42, [
    { effectKey: 'GuildAlchemy.esp|000863', duration: 300 },
    { effectKey: 'GuildAlchemy.esp|000869', magnitude: 35, duration: 45 },
  ], { curse: 'witch' });
  assert.equal(witch.applied.length, 2);
  assert.equal(witch.extraToxicity, 25);
  const wiMod = engine.getSupernaturalModifiers(42);
  assert.equal(wiMod.veilPactActive, true);
  assert.equal(wiMod.suppressVeilTerror, true);
  assert.equal(engine.getCombatModifiers(42).crimsonPowerBonusPercent, 35);
});

test('Todos os 16 Venenos/Óleos do Catálogo 2: criaturas, sobrevivência, Necrose 60s, Narcótico RP, Soro da Verdade e Ruína Abissal (cap 40%)', () => {
  const engine = createCatalog2EffectsEngine({ config: loadDefaultAlchemyConfig() });

  // 1) Caçador vs Animal
  const h = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 101, baseDamage: 40,
    effects: [{ effectKey: 'GuildAlchemy.esp|000846', magnitude: 35 }],
    targetMeta: { keywords: ['ActorTypeAnimal'], raceEditorId: 'WolfRace' },
  });
  assert.equal(h.applied[0].id, 'hunterPoison');
  assert.equal(h.applied[0].bonusDamage, 14);

  // 2) Quitinoso vs Aranha
  const ch = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 102, baseDamage: 40,
    effects: [{ effectKey: 'GuildAlchemy.esp|000847', magnitude: 35 }],
    targetMeta: { raceEditorId: 'FrostbiteSpiderRace' },
  });
  assert.equal(ch.applied[0].id, 'chitinPoison');
  assert.equal(engine.getCombatModifiers(102).damageDealtPenaltyPercent, 35);

  // 3) Toxina Cega vs Falmer
  const fl = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 103, baseDamage: 40,
    effects: [{ effectKey: 'GuildAlchemy.esp|00084D', magnitude: 40 }],
    targetMeta: { raceEditorId: 'FalmerRace' },
  });
  assert.equal(fl.applied[0].id, 'blindToxin');
  assert.equal(engine.getCombatModifiers(103).damageDealtPenaltyPercent, 25);

  // 4) Solvente Dwemer vs Autômato
  const dw = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 104, baseDamage: 40,
    effects: [{ effectKey: 'GuildAlchemy.esp|00084E', magnitude: 40 }],
    targetMeta: { keywords: ['ActorTypeDwarven'], raceEditorId: 'DwarvenCenturionRace' },
  });
  assert.equal(dw.applied[0].id, 'dwemerCorrosion');
  assert.ok(dw.actions.some((a) => a.type === 'temp_mod_av' && a.av === 'DamageResist'));

  // 5) Óleo Consagrado vs Invocação / Bruxa (dano + silêncio + encurta invocação)
  const co = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 105, baseDamage: 40,
    effects: [{ effectKey: 'GuildAlchemy.esp|00084F', magnitude: 35 }],
    targetMeta: { curse: 'witch', isSummon: true },
  });
  assert.equal(co.applied[0].id, 'consecratedOil');
  assert.equal(engine.isSilenced(105), true);
  assert.ok(co.actions.some((a) => a.type === 'shorten_summon'));

  // 6) Fadiga Súbita
  const sf = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 106, baseDamage: 30,
    effects: [{ effectKey: 'GuildAlchemy.esp|000853', magnitude: 45, duration: 20 }],
    targetMeta: { isPlayer: true },
  });
  assert.equal(sf.applied[0].id, 'suddenFatigue');
  assert.equal(engine.getCombatModifiers(106).defenseStaminaCostIncreasePercent, 45);

  // 7 & 8) Invernal + Sede Ardente em jogador -> dreno survival
  const survP = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 107, baseDamage: 30,
    effects: [
      { effectKey: 'GuildAlchemy.esp|000856', magnitude: 45 },
      { effectKey: 'GuildAlchemy.esp|000857', magnitude: 45 },
    ],
    targetMeta: { isPlayer: true },
  });
  assert.equal(survP.actions.filter((a) => a.type === 'survival_drain').length, 3);

  // 9) Soro de Prata vs Lobisomem
  const ag = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 108, baseDamage: 40,
    effects: [{ effectKey: 'GuildAlchemy.esp|000859', magnitude: 45 }],
    targetMeta: { curse: 'werewolf' },
  });
  assert.equal(ag.applied[0].id, 'silverSerum');
  assert.equal(engine.getCombatModifiers(108).antiRegenActive, true);

  // 10) Toxina do Colosso vs Troll
  const ct = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 109, baseDamage: 40,
    effects: [{ effectKey: 'GuildAlchemy.esp|00085A', magnitude: 45, duration: 30 }],
    targetMeta: { raceEditorId: 'TrollFrostRace' },
  });
  assert.equal(ct.applied[0].id, 'colossusToxin');
  assert.ok(ct.actions.some((a) => a.type === 'suppress_regen' && a.durationSec === 30));

  // 11) Essência de Banimento vs Daedra
  const ba = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 110, baseDamage: 40,
    effects: [{ effectKey: 'GuildAlchemy.esp|00085B', magnitude: 45 }],
    targetMeta: { keywords: ['ActorTypeDaedra'], raceEditorId: 'DremoraRace', isSummon: true },
  });
  assert.equal(ba.applied[0].id, 'banishmentEssence');
  assert.ok(ba.actions.some((a) => a.type === 'shorten_summon'));

  // 12) Narcótico de Bolso (não-letal)
  const na = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 111, baseDamage: 20,
    effects: [{ effectKey: 'GuildAlchemy.esp|00085E', duration: 15 }],
    targetMeta: { isPlayer: true },
  });
  assert.equal(na.applied[0].id, 'pocketNarcotic');
  assert.ok(na.actions.every((a) => a.type !== 'damage_av' || a.av !== 'Health'));

  // 13) Veneno Necrótico (-45% cura por 60s)
  const ne = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 112, baseDamage: 20,
    effects: [{ effectKey: 'GuildAlchemy.esp|000861', magnitude: 45, duration: 60 }],
    targetMeta: { isPlayer: true },
  });
  assert.equal(ne.applied[0].id, 'necroticPoison');
  assert.equal(engine.getHealingReceivedMultiplier(112), 0.55);

  // 14) Óleo Dracônico vs Dragão
  const dr = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 113, baseDamage: 50,
    effects: [{ effectKey: 'GuildAlchemy.esp|000862', magnitude: 50 }],
    targetMeta: { keywords: ['ActorTypeDragon'], raceEditorId: 'DragonRace' },
  });
  assert.equal(dr.applied[0].id, 'draconicOil');
  assert.equal(dr.applied[0].bonusDamage, 25);

  // 15) Soro da Verdade (via veneno e via bebida)
  engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 114, baseDamage: 10,
    effects: [{ effectKey: 'GuildAlchemy.esp|000864', duration: 300 }],
    targetMeta: { isPlayer: true },
  });
  assert.equal(engine.isUnderTruthSerum(114), true);

  const drinkTruth = engine.applyConsumedEffects(115, [{ effectKey: 'GuildAlchemy.esp|000864', duration: 300 }]);
  assert.equal(drinkTruth.applied[0].id, 'truthSerum');
  assert.equal(engine.isUnderTruthSerum(115), true);

  // 16) Ruína Abissal: teto de quebra de armadura limitado a 40% mesmo se magnitude passar de 40
  const ab = engine.evaluateWeaponPoisonHit({
    aggressorId: 1, targetId: 116, baseDamage: 30,
    effects: [{ effectKey: 'GuildAlchemy.esp|000868', magnitude: 80, duration: 15 }],
    targetMeta: { isPlayer: true },
  });
  assert.equal(ab.applied[0].armorBreakPct, 40);
  const cmAb = engine.getCombatModifiers(116);
  assert.equal(cmAb.armorBreakPercent, 40);
  assert.equal(cmAb.elementalResistPenaltyPercent, 25);
  assert.equal(cmAb.damageDealtPenaltyPercent, 20);
});

test('Classificador de criaturas distingue corretamente animais, aranhas, dwemer, mortos-vivos, dragões e daedra', () => {
  assert.equal(classifyTarget({ keywords: ['ActorTypeAnimal'], raceEditorId: 'BearRace' }).isAnimal, true);
  assert.equal(classifyTarget({ raceEditorId: 'FrostbiteSpiderRace' }).isArachnid, true);
  assert.equal(classifyTarget({ raceEditorId: 'FrostbiteSpiderRace' }).isAnimal, false);
  assert.equal(classifyTarget({ keywords: ['ActorTypeDwarven'] }).isDwemer, true);
  assert.equal(classifyTarget({ keywords: ['ActorTypeDragon'] }).isDragon, true);
  assert.equal(classifyTarget({ keywords: ['ActorTypeDaedra'] }).isDaedra, true);
});
