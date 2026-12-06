'use strict';

const { normalizeFormKey } = require('./rules.cjs');

/**
 * Tabela canônica dos 42 MGEFs exclusivos do Catálogo 2 (GuildAlchemy.esp|000840..000869).
 * Cada entrada define a regra estrutural (família, alvo, tipo e eixo);
 * todos os parâmetros numéricos de balanceamento vêm da configuração (`config.catalog2Effects`),
 * conforme AETHERIUS_BALANCE_CONFIGURATION_POLICY.md.
 */
const CATALOG2_EFFECTS = Object.freeze([
  // Aprendiz — Tier 2 (12)
  { key: 'GuildAlchemy.esp|000840', id: 'satiety', name: 'Poção da Saciedade', tier: 2, kind: 'potion', category: 'survival', axis: 'duration' },
  { key: 'GuildAlchemy.esp|000841', id: 'hydration', name: 'Elixir da Hidratação', tier: 2, kind: 'potion', category: 'survival', axis: 'duration' },
  { key: 'GuildAlchemy.esp|000842', id: 'waterRepellent', name: 'Óleo Repelente de Umidade', tier: 2, kind: 'potion', category: 'survival', axis: 'duration' },
  { key: 'GuildAlchemy.esp|000843', id: 'liquidEmber', name: 'Brasa Líquida', tier: 2, kind: 'potion', category: 'survival', axis: 'duration' },
  { key: 'GuildAlchemy.esp|000844', id: 'warmth', name: 'Poção do Calor', tier: 2, kind: 'potion', category: 'survival', axis: 'duration' },
  { key: 'GuildAlchemy.esp|000845', id: 'depths', name: 'Poção das Profundezas', tier: 2, kind: 'potion', category: 'field', axis: 'duration' },
  { key: 'GuildAlchemy.esp|000846', id: 'hunterPoison', name: 'Veneno do Caçador', tier: 2, kind: 'poison', category: 'creature', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000847', id: 'chitinPoison', name: 'Veneno Quitinoso', tier: 2, kind: 'poison', category: 'creature', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000848', id: 'preyEye', name: 'Olho da Presa', tier: 2, kind: 'potion', category: 'field', axis: 'duration' },
  { key: 'GuildAlchemy.esp|000849', id: 'pilgrim', name: 'Elixir do Peregrino', tier: 2, kind: 'potion', category: 'field', axis: 'duration' },
  { key: 'GuildAlchemy.esp|00084A', id: 'travelSalve', name: 'Unguento Cicatrizante de Viagem', tier: 2, kind: 'potion', category: 'field', axis: 'duration' },
  { key: 'GuildAlchemy.esp|00084B', id: 'felineReflexes', name: 'Tônico de Reflexos Felinos', tier: 2, kind: 'potion', category: 'field', axis: 'duration' },

  // Adepto — Tier 3 (10)
  { key: 'GuildAlchemy.esp|00084C', id: 'banquet', name: 'Poção do Banquete', tier: 3, kind: 'potion', category: 'survival', axis: 'duration' },
  { key: 'GuildAlchemy.esp|00084D', id: 'blindToxin', name: 'Toxina Cega', tier: 3, kind: 'poison', category: 'creature', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|00084E', id: 'dwemerCorrosion', name: 'Solvente Corrosivo Dwemer', tier: 3, kind: 'poison', category: 'creature', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|00084F', id: 'consecratedOil', name: 'Óleo Consagrado', tier: 3, kind: 'poison', category: 'supernatural_oil', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000850', id: 'lucidity', name: 'Extrato da Lucidez', tier: 3, kind: 'potion', category: 'tactical', axis: 'duration' },
  { key: 'GuildAlchemy.esp|000851', id: 'chelator', name: 'Quelante Alquímico', tier: 3, kind: 'potion', category: 'alchemy', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000852', id: 'ironBalance', name: 'Elixir do Equilíbrio Férreo', tier: 3, kind: 'potion', category: 'combat', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000853', id: 'suddenFatigue', name: 'Veneno da Fadiga Súbita', tier: 3, kind: 'poison', category: 'combat', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000854', id: 'arcaneBarrier', name: 'Elixir da Barreira Arcana', tier: 3, kind: 'potion', category: 'combat', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000855', id: 'awakeMind', name: 'Elixir da Mente Desperta', tier: 3, kind: 'potion', category: 'combat', axis: 'magnitude' },

  // Especialista — Tier 4 (12)
  { key: 'GuildAlchemy.esp|000856', id: 'winterPoison', name: 'Veneno Invernal', tier: 4, kind: 'poison', category: 'survival_poison', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000857', id: 'thirstHungerPoison', name: 'Veneno da Sede Ardente e Inanição', tier: 4, kind: 'poison', category: 'survival_poison', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000858', id: 'convalescence', name: 'Elixir de Convalescença', tier: 4, kind: 'potion', category: 'skydeath', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000859', id: 'silverSerum', name: 'Soro de Prata', tier: 4, kind: 'poison', category: 'creature', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|00085A', id: 'colossusToxin', name: 'Toxina do Colosso', tier: 4, kind: 'poison', category: 'creature', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|00085B', id: 'banishmentEssence', name: 'Essência de Banimento', tier: 4, kind: 'poison', category: 'creature', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|00085C', id: 'coldBlood', name: 'Tônico de Sangue Frio', tier: 4, kind: 'potion', category: 'supernatural', axis: 'duration' },
  { key: 'GuildAlchemy.esp|00085D', id: 'waningMoon', name: 'Elixir da Lua Minguante', tier: 4, kind: 'potion', category: 'supernatural', axis: 'duration' },
  { key: 'GuildAlchemy.esp|00085E', id: 'pocketNarcotic', name: 'Narcótico de Bolso', tier: 4, kind: 'poison', category: 'rp', axis: 'duration' },
  { key: 'GuildAlchemy.esp|00085F', id: 'stoneSkin', name: 'Elixir da Pele de Pedra', tier: 4, kind: 'potion', category: 'combat', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000860', id: 'mistFlask', name: 'Frasco da Neblina', tier: 4, kind: 'potion', category: 'stealth', axis: 'duration' },
  { key: 'GuildAlchemy.esp|000861', id: 'necroticPoison', name: 'Veneno Necrótico', tier: 4, kind: 'poison', category: 'combat', axis: 'magnitude' },

  // Mestre — Tier 5 (8)
  { key: 'GuildAlchemy.esp|000862', id: 'draconicOil', name: 'Óleo Dracônico', tier: 5, kind: 'poison', category: 'creature', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000863', id: 'veilPact', name: 'Ícor do Pacto', tier: 5, kind: 'potion', category: 'supernatural', axis: 'duration' },
  { key: 'GuildAlchemy.esp|000864', id: 'truthSerum', name: 'Soro da Verdade', tier: 5, kind: 'poison', category: 'rp', axis: 'duration', allowDrink: true },
  { key: 'GuildAlchemy.esp|000865', id: 'unstoppableWill', name: 'Elixir da Vontade Inabalável', tier: 5, kind: 'potion', category: 'combat', axis: 'duration' },
  { key: 'GuildAlchemy.esp|000866', id: 'arcaneDevourer', name: 'Soro da Devoradora Arcana', tier: 5, kind: 'potion', category: 'combat', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000867', id: 'lastBreath', name: 'Elixir do Último Suspiro', tier: 5, kind: 'potion', category: 'skydeath', axis: 'duration' },
  { key: 'GuildAlchemy.esp|000868', id: 'abyssalRuin', name: 'Veneno da Ruína Abissal', tier: 5, kind: 'poison', category: 'combat', axis: 'magnitude' },
  { key: 'GuildAlchemy.esp|000869', id: 'crimsonIchor', name: 'Ícor Carmesim', tier: 5, kind: 'potion', category: 'supernatural', axis: 'magnitude' },
]);

const CATALOG2_EFFECT_BY_KEY = new Map(
  CATALOG2_EFFECTS.map((entry) => [normalizeFormKey(entry.key).toLowerCase(), entry]),
);

const CATALOG2_EFFECT_BY_ID = new Map(
  CATALOG2_EFFECTS.map((entry) => [entry.id, entry]),
);

const DEFAULT_CATALOG2_BALANCE = Object.freeze({
  configVersion: 'catalog2-effects-1',
  survival: {
    satietyDecayMultiplier: 0.4,
    hydrationDecayMultiplier: 0.4,
    liquidEmberHeatRecoveryMultiplier: 2.0,
    liquidEmberStaminaPerSecond: 2.0,
    banquetFoodBonusPercent: 5,
    winterPoisonMaxColdDrain: 55,
    winterPoisonNpcFallbackDamage: 18,
    thirstHungerPoisonMaxDrain: 55,
    thirstHungerPoisonNpcStaminaDrain: 30,
    thirstHungerPoisonNpcMagickaDrain: 20,
  },
  field: {
    depthsSwimSpeedBonusPercent: 20,
    depthsSwimStaminaRestorePerSecond: 4,
    pilgrimCarryWeightBonus: 40,
    pilgrimSprintStaminaRefundPercent: 40,
    travelSalveHealthPerSecond: 2,
    travelSalveStaminaPerSecond: 3,
    travelSalveCombatLockoutSeconds: 6,
    felineFallDamageReductionPercent: 50,
    felineOutOfCombatSpeedBonusPercent: 8,
    preyEyePulseIntervalSeconds: 6,
  },
  alchemy: {
    chelatorMaxReductionPercent: 45,
    veilPactExtraToxicity: 40,
    crimsonIchorExtraToxicity: 50,
  },
  combat: {
    ironBalanceMaxReductionPercent: 38,
    suddenFatigueMaxDefenseCostPercent: 55,
    suddenFatigueImmediateStaminaDrainFactor: 0.6,
    suddenFatigueDurationSeconds: 20,
    arcaneBarrierMaxWardBonusPercent: 55,
    awakeMindMaxMagickaDrainReductionPercent: 55,
    awakeMindZeroFloorPulse: 5,
    stoneSkinMaxReductionPercent: 38,
    necroticDurationSeconds: 60,
    necroticMinPercent: 5,
    necroticMaxPercent: 50,
    arcaneDevourerMaxAbsorbPercent: 55,
    arcaneDevourerMagickaSiphonRatio: 0.5,
    abyssalRuinDurationSeconds: 15,
    abyssalRuinArmorBreakMinCapPercent: 30,
    abyssalRuinArmorBreakMaxCapPercent: 40,
    abyssalRuinElementalResistPenaltyPercent: 25,
    abyssalRuinDamageDealtPenaltyPercent: 20,
    crimsonIchorMaxPowerBonusPercent: 42,
    crimsonIchorDurationSeconds: 45,
    unstoppableStaggerResistPercent: 85,
  },
  skydeath: {
    convalescenceInstantClearThresholdPercent: 95,
    lastBreathRestoreHealthPercent: 12,
    lastBreathGraceSeconds: 3,
    lastBreathCooldownSeconds: 1800,
  },
  supernatural: {
    coldBloodDrainMultiplier: 0.15,
    coldBloodHideFeral: true,
    waningMoonPauseOnlineClock: true,
    waningMoonBlockForcedTransform: true,
    waningMoonHideEyeGlow: true,
    veilPactDrainMultiplier: 0.3,
    veilPactSuppressTerror: true,
    veilPactOverloadDrainMultiplier: 0.35,
  },
  creatures: {
    baseFallbackHitDamage: 28,
    hunterMaxBonusPercent: 45,
    hunterStaminaDrainFactor: 0.7,
    chitinMaxBonusPercent: 45,
    chitinTargetPoisonPenaltyPercent: 35,
    chitinDebuffDurationSeconds: 20,
    blindToxinMaxBonusPercent: 50,
    blindToxinAccuracyPenaltyPercent: 25,
    blindToxinDurationSeconds: 15,
    dwemerMaxBonusPercent: 50,
    dwemerArmorCorrosionPercent: 25,
    dwemerDebuffDurationSeconds: 20,
    consecratedMaxBonusPercent: 45,
    consecratedSilenceSeconds: 6,
    consecratedSummonShortenFraction: 0.5,
    silverMaxBonusPercent: 55,
    silverAntiRegenSeconds: 20,
    colossusMaxBonusPercent: 55,
    colossusAntiRegenSeconds: 30,
    banishmentMaxBonusPercent: 55,
    banishmentSummonShortenFraction: 0.6,
    draconicMaxBonusPercent: 60,
    draconicElementalResistPenaltyPercent: 25,
    draconicDebuffDurationSeconds: 30,
  },
  rp: {
    pocketNarcoticStaminaDrainPercent: 70,
    pocketNarcoticSpeedMult: 55,
    pocketNarcoticDefaultDurationSeconds: 15,
    truthSerumDefaultDurationSeconds: 300,
  },
});

function isFinitePositive(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isFiniteNonNegative(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isPercent(v, min = 0, max = 100) {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

function isRatio(v, min = 0, max = 1) {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

function mergeSection(base, override) {
  if (override === undefined) return { ...base };
  if (!override || typeof override !== 'object' || Array.isArray(override)) {
    throw new Error('catalog2Effects: seção inválida (esperado objeto).');
  }
  return { ...base, ...override };
}

/**
 * Valida explicitamente a configuração do Catálogo 2 (AETHERIUS_BALANCE_CONFIGURATION_POLICY.md §10).
 * Lança erro com todos os problemas encontrados; nunca faz fallback silencioso em valores inválidos.
 */
function validateCatalog2Config(raw) {
  const input = raw === undefined || raw === null ? {} : raw;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('catalog2Effects: raiz deve ser um objeto.');
  }

  const merged = {
    configVersion: input.configVersion !== undefined ? input.configVersion : DEFAULT_CATALOG2_BALANCE.configVersion,
    survival: mergeSection(DEFAULT_CATALOG2_BALANCE.survival, input.survival),
    field: mergeSection(DEFAULT_CATALOG2_BALANCE.field, input.field),
    alchemy: mergeSection(DEFAULT_CATALOG2_BALANCE.alchemy, input.alchemy),
    combat: mergeSection(DEFAULT_CATALOG2_BALANCE.combat, input.combat),
    skydeath: mergeSection(DEFAULT_CATALOG2_BALANCE.skydeath, input.skydeath),
    supernatural: mergeSection(DEFAULT_CATALOG2_BALANCE.supernatural, input.supernatural),
    creatures: mergeSection(DEFAULT_CATALOG2_BALANCE.creatures, input.creatures),
    rp: mergeSection(DEFAULT_CATALOG2_BALANCE.rp, input.rp),
  };

  const errors = [];
  if (typeof merged.configVersion !== 'string' || !merged.configVersion.trim()) {
    errors.push('catalog2Effects.configVersion deve ser string não vazia.');
  }

  // survival
  if (!isRatio(merged.survival.satietyDecayMultiplier, 0, 1)) errors.push('survival.satietyDecayMultiplier deve estar em [0, 1].');
  if (!isRatio(merged.survival.hydrationDecayMultiplier, 0, 1)) errors.push('survival.hydrationDecayMultiplier deve estar em [0, 1].');
  if (!isFinitePositive(merged.survival.liquidEmberHeatRecoveryMultiplier)) errors.push('survival.liquidEmberHeatRecoveryMultiplier deve ser > 0.');
  if (!isFiniteNonNegative(merged.survival.liquidEmberStaminaPerSecond)) errors.push('survival.liquidEmberStaminaPerSecond deve ser >= 0.');
  if (!isPercent(merged.survival.banquetFoodBonusPercent, 0, 100)) errors.push('survival.banquetFoodBonusPercent deve estar em [0, 100].');
  if (!isFinitePositive(merged.survival.winterPoisonMaxColdDrain)) errors.push('survival.winterPoisonMaxColdDrain deve ser > 0.');
  if (!isFinitePositive(merged.survival.thirstHungerPoisonMaxDrain)) errors.push('survival.thirstHungerPoisonMaxDrain deve ser > 0.');

  // field
  if (!isPercent(merged.field.depthsSwimSpeedBonusPercent, 0, 100)) errors.push('field.depthsSwimSpeedBonusPercent deve estar em [0, 100].');
  if (!isFiniteNonNegative(merged.field.pilgrimCarryWeightBonus)) errors.push('field.pilgrimCarryWeightBonus deve ser >= 0.');
  if (!isPercent(merged.field.pilgrimSprintStaminaRefundPercent, 0, 100)) errors.push('field.pilgrimSprintStaminaRefundPercent deve estar em [0, 100].');
  if (!isFinitePositive(merged.field.travelSalveHealthPerSecond)) errors.push('field.travelSalveHealthPerSecond deve ser > 0.');
  if (!isFinitePositive(merged.field.travelSalveStaminaPerSecond)) errors.push('field.travelSalveStaminaPerSecond deve ser > 0.');
  if (!isFinitePositive(merged.field.travelSalveCombatLockoutSeconds)) errors.push('field.travelSalveCombatLockoutSeconds deve ser > 0.');
  if (!isPercent(merged.field.felineFallDamageReductionPercent, 0, 95)) errors.push('field.felineFallDamageReductionPercent deve estar em [0, 95].');
  if (!isPercent(merged.field.felineOutOfCombatSpeedBonusPercent, 0, 50)) errors.push('field.felineOutOfCombatSpeedBonusPercent deve estar em [0, 50].');

  // alchemy
  if (!isPercent(merged.alchemy.chelatorMaxReductionPercent, 1, 90)) errors.push('alchemy.chelatorMaxReductionPercent deve estar em [1, 90].');
  if (!isFiniteNonNegative(merged.alchemy.veilPactExtraToxicity) || merged.alchemy.veilPactExtraToxicity > 100) errors.push('alchemy.veilPactExtraToxicity deve estar em [0, 100].');
  if (!isFiniteNonNegative(merged.alchemy.crimsonIchorExtraToxicity) || merged.alchemy.crimsonIchorExtraToxicity > 100) errors.push('alchemy.crimsonIchorExtraToxicity deve estar em [0, 100].');

  // combat
  if (!isPercent(merged.combat.ironBalanceMaxReductionPercent, 1, 90)) errors.push('combat.ironBalanceMaxReductionPercent deve estar em [1, 90].');
  if (!isFinitePositive(merged.combat.suddenFatigueDurationSeconds)) errors.push('combat.suddenFatigueDurationSeconds deve ser > 0.');
  if (!isPercent(merged.combat.arcaneBarrierMaxWardBonusPercent, 1, 100)) errors.push('combat.arcaneBarrierMaxWardBonusPercent deve estar em [1, 100].');
  if (!isPercent(merged.combat.awakeMindMaxMagickaDrainReductionPercent, 1, 100)) errors.push('combat.awakeMindMaxMagickaDrainReductionPercent deve estar em [1, 100].');
  if (!isPercent(merged.combat.stoneSkinMaxReductionPercent, 1, 80)) errors.push('combat.stoneSkinMaxReductionPercent deve estar em [1, 80].');
  if (!isFinitePositive(merged.combat.necroticDurationSeconds)) errors.push('combat.necroticDurationSeconds deve ser > 0.');
  if (!isPercent(merged.combat.necroticMaxPercent, 1, 90)) errors.push('combat.necroticMaxPercent deve estar em [1, 90].');
  if (!isPercent(merged.combat.arcaneDevourerMaxAbsorbPercent, 1, 90)) errors.push('combat.arcaneDevourerMaxAbsorbPercent deve estar em [1, 90].');
  if (!isRatio(merged.combat.arcaneDevourerMagickaSiphonRatio, 0, 1)) errors.push('combat.arcaneDevourerMagickaSiphonRatio deve estar em [0, 1].');
  if (!isFinitePositive(merged.combat.abyssalRuinDurationSeconds)) errors.push('combat.abyssalRuinDurationSeconds deve ser > 0.');
  if (!isPercent(merged.combat.abyssalRuinArmorBreakMaxCapPercent, 1, 50)) errors.push('combat.abyssalRuinArmorBreakMaxCapPercent deve estar em [1, 50].');
  if (!isPercent(merged.combat.abyssalRuinArmorBreakMinCapPercent, 1, merged.combat.abyssalRuinArmorBreakMaxCapPercent)) {
    errors.push('combat.abyssalRuinArmorBreakMinCapPercent deve estar em [1, abyssalRuinArmorBreakMaxCapPercent].');
  }
  if (!isPercent(merged.combat.crimsonIchorMaxPowerBonusPercent, 1, 100)) errors.push('combat.crimsonIchorMaxPowerBonusPercent deve estar em [1, 100].');

  // skydeath
  if (!isPercent(merged.skydeath.convalescenceInstantClearThresholdPercent, 50, 100)) errors.push('skydeath.convalescenceInstantClearThresholdPercent deve estar em [50, 100].');
  if (!isPercent(merged.skydeath.lastBreathRestoreHealthPercent, 5, 50)) errors.push('skydeath.lastBreathRestoreHealthPercent deve estar em [5, 50].');
  if (!isFinitePositive(merged.skydeath.lastBreathCooldownSeconds)) errors.push('skydeath.lastBreathCooldownSeconds deve ser > 0.');

  // supernatural
  if (!isRatio(merged.supernatural.coldBloodDrainMultiplier, 0, 1)) errors.push('supernatural.coldBloodDrainMultiplier deve estar em [0, 1].');
  if (!isRatio(merged.supernatural.veilPactDrainMultiplier, 0, 1)) errors.push('supernatural.veilPactDrainMultiplier deve estar em [0, 1].');
  if (!isRatio(merged.supernatural.veilPactOverloadDrainMultiplier, 0, 1)) errors.push('supernatural.veilPactOverloadDrainMultiplier deve estar em [0, 1].');

  // creatures
  if (!isFinitePositive(merged.creatures.baseFallbackHitDamage)) errors.push('creatures.baseFallbackHitDamage deve ser > 0.');
  if (!isFinitePositive(merged.creatures.consecratedSilenceSeconds)) errors.push('creatures.consecratedSilenceSeconds deve ser > 0.');
  if (!isRatio(merged.creatures.consecratedSummonShortenFraction, 0, 1)) errors.push('creatures.consecratedSummonShortenFraction deve estar em [0, 1].');
  if (!isRatio(merged.creatures.banishmentSummonShortenFraction, 0, 1)) errors.push('creatures.banishmentSummonShortenFraction deve estar em [0, 1].');

  // rp
  if (!isPercent(merged.rp.pocketNarcoticStaminaDrainPercent, 1, 100)) errors.push('rp.pocketNarcoticStaminaDrainPercent deve estar em [1, 100].');
  if (!isPercent(merged.rp.pocketNarcoticSpeedMult, 15, 95)) errors.push('rp.pocketNarcoticSpeedMult deve estar em [15, 95].');
  if (!isFinitePositive(merged.rp.pocketNarcoticDefaultDurationSeconds)) errors.push('rp.pocketNarcoticDefaultDurationSeconds deve ser > 0.');
  if (!isFinitePositive(merged.rp.truthSerumDefaultDurationSeconds)) errors.push('rp.truthSerumDefaultDurationSeconds deve ser > 0.');

  if (errors.length > 0) {
    throw new Error(`Configuração catalog2Effects inválida:\n  - ${errors.join('\n  - ')}`);
  }

  return Object.freeze({
    configVersion: merged.configVersion,
    survival: Object.freeze(merged.survival),
    field: Object.freeze(merged.field),
    alchemy: Object.freeze(merged.alchemy),
    combat: Object.freeze(merged.combat),
    skydeath: Object.freeze(merged.skydeath),
    supernatural: Object.freeze(merged.supernatural),
    creatures: Object.freeze(merged.creatures),
    rp: Object.freeze(merged.rp),
  });
}

/**
 * Classifica o alvo a partir de metadados autoritativos lidos no servidor (keywords ESPM, raceEditorId,
 * npcEditorId, curse sobrenatural, isSummon).
 */
function classifyTarget(meta = {}) {
  const keywords = new Set(
    (Array.isArray(meta.keywords) ? meta.keywords : [])
      .map((k) => String(k || '').toLowerCase())
      .filter(Boolean),
  );
  const text = `${meta.raceEditorId || ''} ${meta.npcEditorId || ''} ${meta.name || ''}`.toLowerCase();
  const curse = String(meta.curse || '').toLowerCase();

  const isArachnid = /spider|chaurus|arachn/.test(text);
  const isFalmer = /falmer/.test(text);
  const isDwemer = keywords.has('actortypedwarven') || /dwarven|dwemer|centurion|automaton|ballista/.test(text);
  const isUndead = keywords.has('actortypeundead') || /undead|draugr|skeleton|lich|dragonpriest|wisp|ghost|vampire/.test(text) || curse === 'vampire';
  const isDaedra = keywords.has('actortypedaedra') || /daedra|dremora|atronach|gargoyle|lurker|seeker|xivilai/.test(text);
  const isDragon = keywords.has('actortypedragon') || (!/dragonpriest/.test(text) && /dragon|alduin|paarthurnax|odahviing|durnehviir|wyrm/.test(text));
  const isTroll = /troll/.test(text);
  const isGiant = /giant/.test(text);
  const isWerewolf = curse === 'werewolf' || /werewolf|werebear|lycan/.test(text);
  const isVampire = curse === 'vampire' || /vampire/.test(text);
  const isWitch = curse === 'witch';
  const isSummon = Boolean(meta.isSummon);
  const isAnimal = !isArachnid && !isDwemer && !isUndead && !isDaedra && !isDragon && (
    keywords.has('actortypeanimal') ||
    /wolf|bear|sabrecat|mammoth|horker|boar|skeever|deer|elk|fox|goat|mudcrab|slaughterfish|icewraith|spriggan|netch|bristleback|nixhound/.test(text)
  );

  return {
    isPlayer: Boolean(meta.isPlayer),
    isAnimal,
    isArachnid,
    isFalmer,
    isDwemer,
    isUndead,
    isDaedra,
    isDragon,
    isTroll,
    isGiant,
    isWerewolf,
    isVampire,
    isWitch,
    isSummon,
  };
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function lookupCatalog2Effect(effectKey) {
  if (!effectKey) return null;
  const norm = normalizeFormKey(String(effectKey)).toLowerCase();
  return CATALOG2_EFFECT_BY_KEY.get(norm) || null;
}

function createCatalog2EffectsEngine({ config = {}, now = Date.now } = {}) {
  const balance = validateCatalog2Config(config?.catalog2Effects);

  // actorId -> Map<effectId, ActiveEffectRecord>
  const activeByActor = new Map();
  // actorId -> timestamp ms (último golpe recebido / combate para cancelar travelSalve)
  const combatLockoutUntil = new Map();
  // characterKeyOrActor -> timestamp ms (cooldown interno do Último Suspiro)
  const lastBreathCooldownUntil = new Map();
  // Listeners de ciclo de vida para o DamageSystem (REQUISITO_ENCANTAMENTOS_E_POCOES.md)
  const lifecycleListeners = new Set();

  function emitLifecycle(event) {
    for (const fn of lifecycleListeners) {
      try {
        fn(event);
      } catch {
        // listener externo nunca quebra o motor
      }
    }
  }

  function getActorMap(actorId, create = false) {
    let map = activeByActor.get(actorId);
    if (!map && create) {
      map = new Map();
      activeByActor.set(actorId, map);
    }
    return map || null;
  }

  function purgeExpired(actorId, at = now()) {
    const map = activeByActor.get(actorId);
    if (!map || map.size === 0) return [];
    const expired = [];
    for (const [id, rec] of map.entries()) {
      if (rec.expiresAt <= at) {
        map.delete(id);
        expired.push(rec);
      }
    }
    if (map.size === 0) activeByActor.delete(actorId);
    for (const rec of expired) {
      emitLifecycle({
        type: 'exit',
        reason: 'expired',
        actorId,
        effect: rec,
        combatModifiers: getCombatModifiers(actorId, at),
      });
    }
    return expired;
  }

  function purgeAllExpired(at = now()) {
    const out = [];
    for (const actorId of Array.from(activeByActor.keys())) {
      const removed = purgeExpired(actorId, at);
      if (removed.length) out.push({ actorId, removed });
    }
    return out;
  }

  function setBuff(actorId, def, { magnitude, durationSec, sourceName = '', stableItemKey = '', kind = def.kind, meta = null, at = now() }) {
    const durSec = Math.max(1, Math.round(Number(durationSec) || 1));
    const mag = Math.max(0, Number(magnitude) || 0);
    const map = getActorMap(actorId, true);
    const prev = map.get(def.id);
    const rec = {
      id: def.id,
      effectKey: def.key,
      name: def.name,
      category: def.category,
      kind,
      magnitude: prev && prev.expiresAt > at ? Math.max(prev.magnitude, mag) : mag,
      durationSec: durSec,
      startedAt: at,
      expiresAt: Math.max(prev && prev.expiresAt > at ? prev.expiresAt : 0, at + durSec * 1000),
      sourceName: String(sourceName || def.name),
      stableItemKey: String(stableItemKey || ''),
      meta: meta || undefined,
    };
    map.set(def.id, rec);
    emitLifecycle({
      type: 'enter',
      actorId,
      effect: rec,
      combatModifiers: getCombatModifiers(actorId, at),
    });
    return rec;
  }

  function removeBuff(actorId, effectId, reason = 'removed', at = now()) {
    const map = activeByActor.get(actorId);
    if (!map || !map.has(effectId)) return false;
    const rec = map.get(effectId);
    map.delete(effectId);
    if (map.size === 0) activeByActor.delete(actorId);
    emitLifecycle({
      type: 'exit',
      reason,
      actorId,
      effect: rec,
      combatModifiers: getCombatModifiers(actorId, at),
    });
    return true;
  }

  function clearActorEffects(actorId, reason = 'purified', at = now()) {
    const map = activeByActor.get(actorId);
    if (!map || map.size === 0) return 0;
    const removed = Array.from(map.values());
    activeByActor.delete(actorId);
    for (const rec of removed) {
      emitLifecycle({
        type: 'exit',
        reason,
        actorId,
        effect: rec,
        combatModifiers: getCombatModifiers(actorId, at),
      });
    }
    emitLifecycle({
      type: 'clear',
      reason,
      actorId,
      count: removed.length,
      combatModifiers: getCombatModifiers(actorId, at),
    });
    return removed.length;
  }

  function hasEffect(actorId, effectId, at = now()) {
    purgeExpired(actorId, at);
    return Boolean(activeByActor.get(actorId)?.has(effectId));
  }

  function getEffect(actorId, effectId, at = now()) {
    purgeExpired(actorId, at);
    return activeByActor.get(actorId)?.get(effectId) || null;
  }

  /**
   * Processa o consumo de uma poção (ou bebida RP como Soro da Verdade) pelo jogador.
   * Retorna ações imediatas a executar pelo runtime do servidor (ex.: limpeza de fraqueza SkyDeath,
   * dispel mental, invisibilidade, avisos e toxicidade extra).
   */
  function applyConsumedEffects(actorId, effects, context = {}) {
    const at = context.at || now();
    purgeExpired(actorId, at);

    const curse = String(context.curse || '').toLowerCase();
    const isVampire = curse === 'vampire';
    const isWerewolf = curse === 'werewolf';
    const isWitch = curse === 'witch';
    const sourceName = String(context.sourceName || '');
    const stableItemKey = String(context.stableItemKey || '');

    const applied = [];
    const rejected = [];
    const immediateActions = [];
    let extraToxicity = 0;

    for (const eff of effects || []) {
      if (!eff || eff.removed) continue;
      const def = lookupCatalog2Effect(eff.effectKey || `${eff.plugin}|${Number(eff.localFormId || 0).toString(16).padStart(6, '0')}`);
      if (!def) continue;

      // Venenos comuns não ativam buff ao serem bebidos (exceto Soro da Verdade, que é bebida RP/veneno)
      if (def.kind === 'poison' && !def.allowDrink) continue;

      const rawMag = Number(eff.magnitude || 0);
      const rawDur = Number(eff.duration || 0);

      // Regras de restrição por maldição / identidade
      if (def.id === 'travelSalve' && isVampire) {
        rejected.push({ id: def.id, reason: 'VAMPIRE_BLOCKED', message: 'Unguento Cicatrizante de Viagem não tem efeito em vampiros.' });
        continue;
      }
      if (def.id === 'coldBlood' && !isVampire) {
        rejected.push({ id: def.id, reason: 'REQUIRES_VAMPIRE', message: 'Tônico de Sangue Frio só atua na fisiologia de vampiros.' });
        continue;
      }
      if (def.id === 'waningMoon' && !isWerewolf) {
        rejected.push({ id: def.id, reason: 'REQUIRES_WEREWOLF', message: 'Elixir da Lua Minguante só atua em lobisomens.' });
        continue;
      }
      if (def.id === 'veilPact' && !isWitch) {
        rejected.push({ id: def.id, reason: 'REQUIRES_WITCH', message: 'Ícor do Pacto só ressoa com bruxas ligadas ao Véu.' });
        continue;
      }
      if (def.id === 'crimsonIchor' && isVampire) {
        rejected.push({ id: def.id, reason: 'VAMPIRE_BLOCKED', message: 'Ícor Carmesim é exclusivo de bruxas e mortais e não afeta vampiros.' });
        continue;
      }

      // Efeitos com ação imediata +/ou buff contínuo
      if (def.id === 'convalescence') {
        const reductionPct = clamp(rawMag > 0 ? rawMag : 75, 5, 100);
        immediateActions.push({
          type: 'skydeath_convalescence',
          reductionPercent: reductionPct,
          instantClear: reductionPct >= balance.skydeath.convalescenceInstantClearThresholdPercent,
        });
        applied.push({ id: def.id, effectKey: def.key, name: def.name, magnitude: reductionPct, durationSec: 0, instant: true });
        continue;
      }

      if (def.id === 'lucidity') {
        // Remove debuffs mentais/narcóticos ativos imediatamente
        removeBuff(actorId, 'pocketNarcotic', 'dispelled_by_lucidity', at);
        removeBuff(actorId, 'blindToxin', 'dispelled_by_lucidity', at);
        immediateActions.push({ type: 'dispel_mental_effects' });
        const rec = setBuff(actorId, def, { magnitude: 100, durationSec: Math.max(10, rawDur || 60), sourceName, stableItemKey, at });
        applied.push(rec);
        continue;
      }

      if (def.id === 'unstoppableWill') {
        removeBuff(actorId, 'pocketNarcotic', 'dispelled_by_unstoppable', at);
        removeBuff(actorId, 'suddenFatigue', 'dispelled_by_unstoppable', at);
        removeBuff(actorId, 'consecratedSilence', 'dispelled_by_unstoppable', at);
        immediateActions.push({ type: 'clear_crowd_control' });
        const rec = setBuff(actorId, def, {
          magnitude: balance.combat.unstoppableStaggerResistPercent,
          durationSec: Math.max(5, rawDur || 20),
          sourceName,
          stableItemKey,
          at,
        });
        applied.push(rec);
        continue;
      }

      if (def.id === 'mistFlask') {
        const durSec = Math.max(5, rawDur || 20);
        immediateActions.push({ type: 'set_invisibility', durationMs: durSec * 1000 });
        const rec = setBuff(actorId, def, { magnitude: 1, durationSec: durSec, sourceName, stableItemKey, at });
        applied.push(rec);
        continue;
      }

      if (def.id === 'chelator') {
        const pct = clamp(rawMag > 0 ? rawMag : 35, 1, balance.alchemy.chelatorMaxReductionPercent);
        const rec = setBuff(actorId, def, { magnitude: pct, durationSec: Math.max(30, rawDur || 180), sourceName, stableItemKey, at });
        applied.push(rec);
        continue;
      }

      if (def.id === 'veilPact') {
        extraToxicity += balance.alchemy.veilPactExtraToxicity;
        const rec = setBuff(actorId, def, { magnitude: 100, durationSec: Math.max(30, rawDur || 300), sourceName, stableItemKey, at });
        applied.push(rec);
        continue;
      }

      if (def.id === 'crimsonIchor') {
        extraToxicity += balance.alchemy.crimsonIchorExtraToxicity;
        const pct = clamp(rawMag > 0 ? rawMag : 35, 5, balance.combat.crimsonIchorMaxPowerBonusPercent);
        const rec = setBuff(actorId, def, {
          magnitude: pct,
          durationSec: Math.max(15, rawDur || balance.combat.crimsonIchorDurationSeconds),
          sourceName,
          stableItemKey,
          at,
        });
        applied.push(rec);
        continue;
      }

      if (def.id === 'truthSerum') {
        const durSec = Math.max(30, rawDur || balance.rp.truthSerumDefaultDurationSeconds);
        const rec = setBuff(actorId, def, { magnitude: 1, durationSec: durSec, sourceName, stableItemKey, kind: 'rp', at });
        immediateActions.push({
          type: 'truth_serum_notice',
          durationSec: durSec,
          message: `Soro da Verdade ativo (${durSec}s): sua língua está solta — você não consegue mentir em RP.`,
        });
        applied.push(rec);
        continue;
      }

      if (def.id === 'lastBreath') {
        const cdKey = String(context.characterKey || `actor:${actorId}`);
        const cdUntil = lastBreathCooldownUntil.get(cdKey) || 0;
        if (at < cdUntil) {
          const leftMin = Math.max(1, Math.ceil((cdUntil - at) / 60000));
          rejected.push({
            id: def.id,
            reason: 'COOLDOWN_ACTIVE',
            message: `Último Suspiro ainda está em recarga interna (${leftMin} min restante(s)).`,
          });
          continue;
        }
        const rec = setBuff(actorId, def, {
          magnitude: balance.skydeath.lastBreathRestoreHealthPercent,
          durationSec: Math.max(10, rawDur || 45),
          sourceName,
          stableItemKey,
          meta: { characterKey: cdKey },
          at,
        });
        applied.push(rec);
        continue;
      }

      // Demais poções com duração ou magnitude configurável
      const cappedMag = capMagnitudeForEffect(def.id, rawMag, balance);
      const durSec = defaultDurationForEffect(def.id, rawDur, balance);
      const rec = setBuff(actorId, def, {
        magnitude: cappedMag,
        durationSec: durSec,
        sourceName,
        stableItemKey,
        at,
      });
      applied.push(rec);
    }

    return { applied, rejected, immediateActions, extraToxicity };
  }

  /**
   * Avalia e aplica efeitos de Venenos/Óleos do Catálogo 2 em um golpe de arma autorizado no servidor.
   */
  function evaluateWeaponPoisonHit({ aggressorId, targetId, effects, targetMeta = {}, baseDamage = 0, at = now() }) {
    purgeExpired(targetId, at);
    const targetClass = classifyTarget(targetMeta);
    const hitBase = Number.isFinite(Number(baseDamage)) && Number(baseDamage) > 0
      ? Number(baseDamage)
      : balance.creatures.baseFallbackHitDamage;

    const unstoppable = hasEffect(targetId, 'unstoppableWill', at);
    const lucid = hasEffect(targetId, 'lucidity', at);

    const actions = [];
    const applied = [];
    const notices = [];

    for (const eff of effects || []) {
      if (!eff) continue;
      const effKey = eff.effectKey || `${eff.plugin}|${Number(eff.localFormId || 0).toString(16).padStart(6, '0')}`;
      const def = lookupCatalog2Effect(effKey);
      if (!def || def.kind !== 'poison') continue;

      const rawMag = Number(eff.magnitude || 0);
      const rawDur = Number(eff.duration || 0);

      switch (def.id) {
        case 'hunterPoison': {
          if (!targetClass.isAnimal) break;
          const pct = clamp(rawMag || 35, 5, balance.creatures.hunterMaxBonusPercent);
          const bonusDamage = Math.max(1, Math.round(hitBase * (pct / 100) * 10) / 10);
          const staminaDrain = Math.max(1, Math.round(bonusDamage * balance.creatures.hunterStaminaDrainFactor * 10) / 10);
          actions.push({ type: 'damage_av', targetId, av: 'Health', amount: bonusDamage, reason: 'hunterPoison' });
          actions.push({ type: 'damage_av', targetId, av: 'Stamina', amount: staminaDrain, reason: 'hunterPoison' });
          applied.push({ id: def.id, bonusDamage, staminaDrain, pct });
          break;
        }
        case 'chitinPoison': {
          if (!targetClass.isArachnid) break;
          const pct = clamp(rawMag || 35, 5, balance.creatures.chitinMaxBonusPercent);
          const bonusDamage = Math.max(1, Math.round(hitBase * (pct / 100) * 10) / 10);
          actions.push({ type: 'damage_av', targetId, av: 'Health', amount: bonusDamage, reason: 'chitinPoison' });
          setBuff(targetId, def, {
            magnitude: balance.creatures.chitinTargetPoisonPenaltyPercent,
            durationSec: balance.creatures.chitinDebuffDurationSeconds,
            at,
          });
          applied.push({ id: def.id, bonusDamage, pct });
          break;
        }
        case 'blindToxin': {
          if (!targetClass.isFalmer && !targetClass.isPlayer) break;
          const pct = clamp(rawMag || 40, 5, balance.creatures.blindToxinMaxBonusPercent);
          if (targetClass.isFalmer) {
            const bonusDamage = Math.max(1, Math.round(hitBase * (pct / 100) * 10) / 10);
            actions.push({ type: 'damage_av', targetId, av: 'Health', amount: bonusDamage, reason: 'blindToxin' });
          }
          if (!lucid && !unstoppable) {
            setBuff(targetId, def, {
              magnitude: balance.creatures.blindToxinAccuracyPenaltyPercent,
              durationSec: balance.creatures.blindToxinDurationSeconds,
              at,
            });
          }
          applied.push({ id: def.id, pct });
          break;
        }
        case 'dwemerCorrosion': {
          if (!targetClass.isDwemer) break;
          const pct = clamp(rawMag || 40, 5, balance.creatures.dwemerMaxBonusPercent);
          const bonusDamage = Math.max(1, Math.round(hitBase * (pct / 100) * 10) / 10);
          actions.push({ type: 'damage_av', targetId, av: 'Health', amount: bonusDamage, reason: 'dwemerCorrosion' });
          actions.push({
            type: 'temp_mod_av',
            targetId,
            av: 'DamageResist',
            delta: -Math.round(balance.creatures.dwemerArmorCorrosionPercent * 3),
            durationSec: balance.creatures.dwemerDebuffDurationSeconds,
          });
          setBuff(targetId, def, {
            magnitude: balance.creatures.dwemerArmorCorrosionPercent,
            durationSec: balance.creatures.dwemerDebuffDurationSeconds,
            at,
          });
          applied.push({ id: def.id, bonusDamage, pct });
          break;
        }
        case 'consecratedOil': {
          if (!targetClass.isWitch && !targetClass.isVampire && !targetClass.isUndead && !targetClass.isSummon) break;
          const pct = clamp(rawMag || 35, 5, balance.creatures.consecratedMaxBonusPercent);
          const bonusDamage = Math.max(1, Math.round(hitBase * (pct / 100) * 10) / 10);
          actions.push({ type: 'damage_av', targetId, av: 'Health', amount: bonusDamage, reason: 'consecratedOil' });
          if (!unstoppable) {
            const silenceSec = balance.creatures.consecratedSilenceSeconds;
            setBuff(targetId, { ...def, id: 'consecratedSilence', name: 'Silêncio Consagrado' }, {
              magnitude: 1,
              durationSec: silenceSec,
              at,
            });
            notices.push({ targetId, text: `Óleo Consagrado silenciou suas conjurações por ${silenceSec}s!` });
          }
          if (targetClass.isSummon) {
            actions.push({
              type: 'shorten_summon',
              targetId,
              fraction: balance.creatures.consecratedSummonShortenFraction,
            });
          }
          applied.push({ id: def.id, bonusDamage, pct, silenced: !unstoppable });
          break;
        }
        case 'suddenFatigue': {
          if (unstoppable) {
            notices.push({ targetId, text: 'Vontade Inabalável resistiu à Fadiga Súbita!' });
            break;
          }
          const pct = clamp(rawMag || 45, 5, balance.combat.suddenFatigueMaxDefenseCostPercent);
          const immediateDrain = Math.max(5, Math.round(pct * balance.combat.suddenFatigueImmediateStaminaDrainFactor));
          actions.push({ type: 'damage_av', targetId, av: 'Stamina', amount: immediateDrain, reason: 'suddenFatigue' });
          setBuff(targetId, def, {
            magnitude: pct,
            durationSec: Math.max(5, rawDur || balance.combat.suddenFatigueDurationSeconds),
            at,
          });
          applied.push({ id: def.id, pct, immediateDrain });
          break;
        }
        case 'winterPoison': {
          const drain = clamp(rawMag || 45, 5, balance.survival.winterPoisonMaxColdDrain);
          if (targetClass.isPlayer) {
            actions.push({ type: 'survival_drain', targetId, need: 'cold', amount: drain, cause: 'veneno_invernal' });
            notices.push({ targetId, text: `Veneno Invernal gelou seu sangue (-${Math.round(drain)} calor)!` });
          } else {
            actions.push({ type: 'damage_av', targetId, av: 'Health', amount: balance.survival.winterPoisonNpcFallbackDamage, reason: 'winterPoison' });
          }
          applied.push({ id: def.id, coldDrain: drain });
          break;
        }
        case 'thirstHungerPoison': {
          const drain = clamp(rawMag || 45, 5, balance.survival.thirstHungerPoisonMaxDrain);
          if (targetClass.isPlayer) {
            actions.push({ type: 'survival_drain', targetId, need: 'thirst', amount: drain, cause: 'veneno_sede_inanicao' });
            actions.push({ type: 'survival_drain', targetId, need: 'hunger', amount: drain, cause: 'veneno_sede_inanicao' });
            notices.push({ targetId, text: `Veneno da Sede Ardente drenou sua sede e fome (-${Math.round(drain)})!` });
          } else {
            actions.push({ type: 'damage_av', targetId, av: 'Stamina', amount: balance.survival.thirstHungerPoisonNpcStaminaDrain, reason: 'thirstHungerPoison' });
            actions.push({ type: 'damage_av', targetId, av: 'Magicka', amount: balance.survival.thirstHungerPoisonNpcMagickaDrain, reason: 'thirstHungerPoison' });
          }
          applied.push({ id: def.id, thirstDrain: drain, hungerDrain: drain });
          break;
        }
        case 'silverSerum': {
          if (!targetClass.isWerewolf && !targetClass.isVampire && !targetClass.isUndead) break;
          const pct = clamp(rawMag || 45, 5, balance.creatures.silverMaxBonusPercent);
          const bonusDamage = Math.max(1, Math.round(hitBase * (pct / 100) * 10) / 10);
          actions.push({ type: 'damage_av', targetId, av: 'Health', amount: bonusDamage, reason: 'silverSerum' });
          actions.push({
            type: 'suppress_regen',
            targetId,
            durationSec: balance.creatures.silverAntiRegenSeconds,
          });
          setBuff(targetId, def, { magnitude: pct, durationSec: balance.creatures.silverAntiRegenSeconds, at });
          applied.push({ id: def.id, bonusDamage, pct });
          break;
        }
        case 'colossusToxin': {
          if (!targetClass.isTroll && !targetClass.isGiant) break;
          const pct = clamp(rawMag || 45, 5, balance.creatures.colossusMaxBonusPercent);
          const bonusDamage = Math.max(1, Math.round(hitBase * (pct / 100) * 10) / 10);
          const durSec = Math.max(10, rawDur || balance.creatures.colossusAntiRegenSeconds);
          actions.push({ type: 'damage_av', targetId, av: 'Health', amount: bonusDamage, reason: 'colossusToxin' });
          actions.push({ type: 'suppress_regen', targetId, durationSec: durSec });
          setBuff(targetId, def, { magnitude: pct, durationSec: durSec, at });
          applied.push({ id: def.id, bonusDamage, pct, durSec });
          break;
        }
        case 'banishmentEssence': {
          if (!targetClass.isDaedra && !targetClass.isSummon) break;
          const pct = clamp(rawMag || 45, 5, balance.creatures.banishmentMaxBonusPercent);
          const bonusDamage = Math.max(1, Math.round(hitBase * (pct / 100) * 10) / 10);
          actions.push({ type: 'damage_av', targetId, av: 'Health', amount: bonusDamage, reason: 'banishmentEssence' });
          if (targetClass.isSummon) {
            actions.push({
              type: 'shorten_summon',
              targetId,
              fraction: balance.creatures.banishmentSummonShortenFraction,
            });
          }
          applied.push({ id: def.id, bonusDamage, pct });
          break;
        }
        case 'pocketNarcotic': {
          if (unstoppable || lucid) {
            notices.push({ targetId, text: 'Sua lucidez resistiu ao Narcótico de Bolso!' });
            break;
          }
          const durSec = Math.max(5, rawDur || balance.rp.pocketNarcoticDefaultDurationSeconds);
          actions.push({
            type: 'drain_stamina_percent',
            targetId,
            percent: balance.rp.pocketNarcoticStaminaDrainPercent,
          });
          actions.push({
            type: 'temp_speed_mult',
            targetId,
            speedMult: balance.rp.pocketNarcoticSpeedMult,
            durationSec: durSec,
          });
          setBuff(targetId, def, { magnitude: balance.rp.pocketNarcoticSpeedMult, durationSec: durSec, at });
          notices.push({ targetId, text: `Narcótico de Bolso atingiu você (${durSec}s): visão turva e corpo entorpecido (não-letal).` });
          applied.push({ id: def.id, durSec });
          break;
        }
        case 'necroticPoison': {
          const pct = clamp(rawMag || 45, balance.combat.necroticMinPercent, balance.combat.necroticMaxPercent);
          const durSec = Math.max(10, rawDur || balance.combat.necroticDurationSeconds);
          setBuff(targetId, def, { magnitude: pct, durationSec: durSec, at });
          notices.push({ targetId, text: `Veneno Necrótico: toda cura recebida reduzida em ${Math.round(pct)}% por ${durSec}s!` });
          applied.push({ id: def.id, healReductionPct: pct, durSec });
          break;
        }
        case 'draconicOil': {
          if (!targetClass.isDragon) break;
          const pct = clamp(rawMag || 50, 5, balance.creatures.draconicMaxBonusPercent);
          const bonusDamage = Math.max(1, Math.round(hitBase * (pct / 100) * 10) / 10);
          const durSec = balance.creatures.draconicDebuffDurationSeconds;
          actions.push({ type: 'damage_av', targetId, av: 'Health', amount: bonusDamage, reason: 'draconicOil' });
          actions.push({
            type: 'temp_elemental_resist_penalty',
            targetId,
            penaltyPercent: balance.creatures.draconicElementalResistPenaltyPercent,
            durationSec: durSec,
          });
          setBuff(targetId, def, { magnitude: pct, durationSec: durSec, at });
          applied.push({ id: def.id, bonusDamage, pct });
          break;
        }
        case 'truthSerum': {
          const durSec = Math.max(30, rawDur || balance.rp.truthSerumDefaultDurationSeconds);
          setBuff(targetId, def, { magnitude: 1, durationSec: durSec, kind: 'rp', at });
          notices.push({ targetId, text: `Soro da Verdade ativo (${durSec}s): sua língua está solta — você não consegue mentir em RP.` });
          applied.push({ id: def.id, durSec });
          break;
        }
        case 'abyssalRuin': {
          // Teto rígido de quebra de armadura: 30%–40% (nunca zera 100% da armadura!)
          const rawPct = rawMag > 0 ? rawMag : 35;
          const armorBreakPct = clamp(rawPct, 10, balance.combat.abyssalRuinArmorBreakMaxCapPercent);
          const durSec = Math.max(5, rawDur || balance.combat.abyssalRuinDurationSeconds);
          setBuff(targetId, def, {
            magnitude: armorBreakPct,
            durationSec: durSec,
            meta: {
              armorBreakPct,
              elementalResistPenaltyPct: balance.combat.abyssalRuinElementalResistPenaltyPercent,
              damageDealtPenaltyPct: balance.combat.abyssalRuinDamageDealtPenaltyPercent,
            },
            at,
          });
          actions.push({
            type: 'temp_armor_break_percent',
            targetId,
            percent: armorBreakPct,
            durationSec: durSec,
          });
          actions.push({
            type: 'temp_elemental_resist_penalty',
            targetId,
            penaltyPercent: balance.combat.abyssalRuinElementalResistPenaltyPercent,
            durationSec: durSec,
          });
          notices.push({
            targetId,
            text: `Ruína Abissal (${durSec}s): -${Math.round(armorBreakPct)}% armadura, -${balance.combat.abyssalRuinElementalResistPenaltyPercent}% res. elemental e -${balance.combat.abyssalRuinDamageDealtPenaltyPercent}% dano!`,
          });
          applied.push({ id: def.id, armorBreakPct, durSec });
          break;
        }
        default:
          break;
      }
    }

    return {
      aggressorId,
      targetId,
      targetClass,
      applied,
      actions,
      notices,
    };
  }

  /**
   * Notifica que um ator entrou em combate ou sofreu golpe:
   * - Cancela imediatamente `travelSalve` (Unguento Cicatrizante de Viagem)
   * - Encerra `mistFlask` (Frasco da Neblina) quando o ator ataca
   */
  function notifyCombatEvent(actorId, { isAggressor = false, isTarget = false, at = now() } = {}) {
    purgeExpired(actorId, at);
    combatLockoutUntil.set(actorId, at + balance.field.travelSalveCombatLockoutSeconds * 1000);
    const ended = [];
    if (removeBuff(actorId, 'travelSalve', 'entered_combat', at)) {
      ended.push('travelSalve');
    }
    if (isAggressor && removeBuff(actorId, 'mistFlask', 'attacked', at)) {
      ended.push('mistFlask');
    }
    return { ended, isAggressor, isTarget };
  }

  function isInCombatLockout(actorId, at = now()) {
    return (combatLockoutUntil.get(actorId) || 0) > at;
  }

  function getSurvivalModifiers(actorId, at = now()) {
    purgeExpired(actorId, at);
    return {
      hungerDecayMultiplier: hasEffect(actorId, 'satiety', at) ? balance.survival.satietyDecayMultiplier : 1,
      thirstDecayMultiplier: hasEffect(actorId, 'hydration', at) ? balance.survival.hydrationDecayMultiplier : 1,
      blockWet: hasEffect(actorId, 'waterRepellent', at),
      lockCold: hasEffect(actorId, 'warmth', at),
      nearHeatRecoveryMultiplier: hasEffect(actorId, 'liquidEmber', at) ? balance.survival.liquidEmberHeatRecoveryMultiplier : 1,
      nearHeatStaminaPerSecond: hasEffect(actorId, 'liquidEmber', at) ? balance.survival.liquidEmberStaminaPerSecond : 0,
      foodBonusPercent: hasEffect(actorId, 'banquet', at) ? balance.survival.banquetFoodBonusPercent : 0,
    };
  }

  function getHealingReceivedMultiplier(actorId, at = now()) {
    const nec = getEffect(actorId, 'necroticPoison', at);
    if (!nec) return 1;
    const pct = clamp(nec.magnitude, 0, balance.combat.necroticMaxPercent);
    return Math.max(0.1, Math.round((1 - pct / 100) * 1000) / 1000);
  }

  function getToxicityGainMultiplier(actorId, at = now()) {
    const chel = getEffect(actorId, 'chelator', at);
    if (!chel) return 1;
    const pct = clamp(chel.magnitude, 0, balance.alchemy.chelatorMaxReductionPercent);
    return Math.max(0.1, Math.round((1 - pct / 100) * 1000) / 1000);
  }

  function getSupernaturalModifiers(actorId, at = now()) {
    purgeExpired(actorId, at);
    const coldBlood = hasEffect(actorId, 'coldBlood', at);
    const waningMoon = hasEffect(actorId, 'waningMoon', at);
    const veilPact = hasEffect(actorId, 'veilPact', at);
    return {
      coldBloodActive: coldBlood,
      bloodDrainMultiplier: coldBlood ? balance.supernatural.coldBloodDrainMultiplier : 1,
      hideVampireFeral: coldBlood && balance.supernatural.coldBloodHideFeral,
      waningMoonActive: waningMoon,
      pauseWerewolfClock: waningMoon && balance.supernatural.waningMoonPauseOnlineClock,
      blockForcedWerewolf: waningMoon && balance.supernatural.waningMoonBlockForcedTransform,
      hideWerewolfEyeGlow: waningMoon && balance.supernatural.waningMoonHideEyeGlow,
      veilPactActive: veilPact,
      veilDrainMultiplier: veilPact ? balance.supernatural.veilPactDrainMultiplier : 1,
      veilOverloadDrainMultiplier: veilPact ? balance.supernatural.veilPactOverloadDrainMultiplier : 1,
      suppressVeilTerror: veilPact && balance.supernatural.veilPactSuppressTerror,
    };
  }

  function isSilenced(actorId, at = now()) {
    return hasEffect(actorId, 'consecratedSilence', at);
  }

  function isUnderTruthSerum(actorId, at = now()) {
    return hasEffect(actorId, 'truthSerum', at);
  }

  /**
   * Tenta consumir a janela do Elixir do Último Suspiro ao sofrer golpe letal no SkyDeath.
   */
  function tryConsumeLastBreath(actorId, characterKey = null, at = now()) {
    const rec = getEffect(actorId, 'lastBreath', at);
    if (!rec) return { triggered: false };
    const cdKey = String(characterKey || rec.meta?.characterKey || `actor:${actorId}`);
    if ((lastBreathCooldownUntil.get(cdKey) || 0) > at) {
      return { triggered: false, reason: 'COOLDOWN_ACTIVE' };
    }
    removeBuff(actorId, 'lastBreath', 'consumed_lethal_save', at);
    lastBreathCooldownUntil.set(cdKey, at + balance.skydeath.lastBreathCooldownSeconds * 1000);
    return {
      triggered: true,
      restoreHealthFraction: balance.skydeath.lastBreathRestoreHealthPercent / 100,
      graceMs: balance.skydeath.lastBreathGraceSeconds * 1000,
      cooldownSeconds: balance.skydeath.lastBreathCooldownSeconds,
    };
  }

  function computeConvalescenceReduction(magnitude, remainingMs) {
    const rem = Math.max(0, Number(remainingMs) || 0);
    if (rem <= 0) return { nextRemainingMs: 0, cleared: true, reductionPercent: 100 };
    const pct = clamp(Number(magnitude) || 75, 5, 100);
    if (pct >= balance.skydeath.convalescenceInstantClearThresholdPercent) {
      return { nextRemainingMs: 0, cleared: true, reductionPercent: 100 };
    }
    const nextRemainingMs = Math.max(0, Math.round(rem * (1 - pct / 100)));
    return {
      nextRemainingMs,
      cleared: nextRemainingMs <= 1000,
      reductionPercent: pct,
    };
  }

  /**
   * Porta somente-leitura para o DamageSystem (REQUISITO_ENCANTAMENTOS_E_POCOES.md).
   */
  function getCombatModifiers(actorId, at = now()) {
    purgeExpired(actorId, at);
    const iron = getEffect(actorId, 'ironBalance', at);
    const fatigue = getEffect(actorId, 'suddenFatigue', at);
    const barrier = getEffect(actorId, 'arcaneBarrier', at);
    const awake = getEffect(actorId, 'awakeMind', at);
    const stone = getEffect(actorId, 'stoneSkin', at);
    const necrotic = getEffect(actorId, 'necroticPoison', at);
    const unstoppable = getEffect(actorId, 'unstoppableWill', at);
    const devourer = getEffect(actorId, 'arcaneDevourer', at);
    const ruin = getEffect(actorId, 'abyssalRuin', at);
    const ichor = getEffect(actorId, 'crimsonIchor', at);
    const blind = getEffect(actorId, 'blindToxin', at);
    const chitin = getEffect(actorId, 'chitinPoison', at);
    const dwemer = getEffect(actorId, 'dwemerCorrosion', at);
    const draconic = getEffect(actorId, 'draconicOil', at);
    const feline = getEffect(actorId, 'felineReflexes', at);

    const armorBreakPct = clamp(
      (ruin ? ruin.magnitude : 0) + (dwemer ? dwemer.magnitude : 0),
      0,
      balance.combat.abyssalRuinArmorBreakMaxCapPercent,
    );

    const elementalResistPenaltyPct = Math.max(
      ruin ? balance.combat.abyssalRuinElementalResistPenaltyPercent : 0,
      draconic ? balance.creatures.draconicElementalResistPenaltyPercent : 0,
    );

    const damageDealtPenaltyPct = Math.max(
      ruin ? balance.combat.abyssalRuinDamageDealtPenaltyPercent : 0,
      blind ? balance.creatures.blindToxinAccuracyPenaltyPercent : 0,
      chitin ? balance.creatures.chitinTargetPoisonPenaltyPercent : 0,
    );

    return Object.freeze({
      staggerResistPercent: Math.max(
        iron ? iron.magnitude : 0,
        unstoppable ? balance.combat.unstoppableStaggerResistPercent : 0,
      ),
      dodgeStaminaCostReductionPercent: iron ? iron.magnitude : 0,
      defenseStaminaCostIncreasePercent: fatigue ? fatigue.magnitude : 0,
      wardStrengthBonusPercent: barrier ? barrier.magnitude : 0,
      magickaDrainReductionPercent: awake ? awake.magnitude : 0,
      powerAttackDamageReductionPercent: stone ? stone.magnitude : 0,
      arrowDamageReductionPercent: stone ? stone.magnitude : 0,
      fallDamageReductionPercent: feline ? balance.field.felineFallDamageReductionPercent : 0,
      healReceivedReductionPercent: necrotic ? clamp(necrotic.magnitude, 0, balance.combat.necroticMaxPercent) : 0,
      spellAbsorbPercent: devourer ? devourer.magnitude : 0,
      spellAbsorbMagickaSiphonRatio: devourer ? balance.combat.arcaneDevourerMagickaSiphonRatio : 0,
      ccImmunity: Boolean(unstoppable),
      mentalProtection: Boolean(unstoppable || hasEffect(actorId, 'lucidity', at)),
      silenced: isSilenced(actorId, at),
      armorBreakPercent: armorBreakPct,
      elementalResistPenaltyPercent: elementalResistPenaltyPct,
      damageDealtPenaltyPercent: damageDealtPenaltyPct,
      crimsonPowerBonusPercent: ichor ? ichor.magnitude : 0,
      antiRegenActive: hasEffect(actorId, 'silverSerum', at) || hasEffect(actorId, 'colossusToxin', at),
    });
  }

  function getActiveEffects(actorId, at = now()) {
    purgeExpired(actorId, at);
    const map = activeByActor.get(actorId);
    if (!map) return [];
    const out = [];
    for (const rec of map.values()) {
      out.push({
        id: rec.id,
        effectKey: rec.effectKey,
        name: rec.name,
        category: rec.category,
        kind: rec.kind,
        magnitude: rec.magnitude,
        durationSec: rec.durationSec,
        remainingSec: Math.max(0, Math.ceil((rec.expiresAt - at) / 1000)),
        expiresAt: rec.expiresAt,
        sourceName: rec.sourceName,
        stableItemKey: rec.stableItemKey,
      });
    }
    return out;
  }

  /**
   * Snapshot compacto enviado ao cliente via property `alchemyCatalog2Effects`.
   */
  function getClientEffectsSnapshot(actorId, at = now()) {
    purgeExpired(actorId, at);
    const combat = getCombatModifiers(actorId, at);
    const truth = getEffect(actorId, 'truthSerum', at);
    const narcotic = getEffect(actorId, 'pocketNarcotic', at);
    const depths = getEffect(actorId, 'depths', at);
    const pilgrim = getEffect(actorId, 'pilgrim', at);
    const travel = getEffect(actorId, 'travelSalve', at);
    const feline = getEffect(actorId, 'felineReflexes', at);
    const prey = getEffect(actorId, 'preyEye', at);
    const mist = getEffect(actorId, 'mistFlask', at);
    const awake = getEffect(actorId, 'awakeMind', at);
    const ichor = getEffect(actorId, 'crimsonIchor', at);

    const active = {};
    if (depths) active.depths = { swimSpeedPct: balance.field.depthsSwimSpeedBonusPercent, swimStaminaPerSec: balance.field.depthsSwimStaminaRestorePerSecond };
    if (prey) active.preyEye = { pulseSec: balance.field.preyEyePulseIntervalSeconds };
    if (pilgrim) active.pilgrim = { carryWeight: balance.field.pilgrimCarryWeightBonus, sprintRefundPct: balance.field.pilgrimSprintStaminaRefundPercent };
    if (travel && !isInCombatLockout(actorId, at)) {
      active.travelSalve = { hpPerSec: balance.field.travelSalveHealthPerSecond, staminaPerSec: balance.field.travelSalveStaminaPerSecond };
    }
    if (feline) active.feline = { fallReductionPct: balance.field.felineFallDamageReductionPercent, oocSpeedPct: balance.field.felineOutOfCombatSpeedBonusPercent };
    if (mist) active.mist = { muffle: true };
    if (awake) active.awakeMind = { zeroFloorPulse: balance.combat.awakeMindZeroFloorPulse };
    if (combat.spellAbsorbPercent > 0) active.arcaneDevourer = { absorbPct: combat.spellAbsorbPercent };
    if (combat.wardStrengthBonusPercent > 0) active.arcaneBarrier = { wardBonusPct: combat.wardStrengthBonusPercent };
    if (combat.dodgeStaminaCostReductionPercent > 0) active.ironBalance = { reducePct: combat.dodgeStaminaCostReductionPercent };
    if (combat.ccImmunity) active.unstoppable = { ccImmune: true };
    if (ichor) active.crimsonIchor = { powerPct: ichor.magnitude };
    if (narcotic) active.pocketNarcotic = { speedMult: balance.rp.pocketNarcoticSpeedMult, blur: true };
    if (truth) active.truthSerum = { remainingSec: Math.max(1, Math.ceil((truth.expiresAt - at) / 1000)) };

    return Object.keys(active).length > 0 ? { v: 1, active } : null;
  }

  function subscribeLifecycle(listener) {
    if (typeof listener !== 'function') throw new TypeError('listener deve ser função.');
    lifecycleListeners.add(listener);
    return () => lifecycleListeners.delete(listener);
  }

  function onDisconnect(actorId) {
    activeByActor.delete(actorId);
    combatLockoutUntil.delete(actorId);
  }

  return {
    balance,
    lookupCatalog2Effect,
    applyConsumedEffects,
    evaluateWeaponPoisonHit,
    notifyCombatEvent,
    isInCombatLockout,
    purgeExpired,
    purgeAllExpired,
    clearActorEffects,
    removeBuff,
    hasEffect,
    getEffect,
    getActiveEffects,
    getSurvivalModifiers,
    getHealingReceivedMultiplier,
    getToxicityGainMultiplier,
    getSupernaturalModifiers,
    isSilenced,
    isUnderTruthSerum,
    tryConsumeLastBreath,
    computeConvalescenceReduction,
    getCombatModifiers,
    getClientEffectsSnapshot,
    subscribeLifecycle,
    onDisconnect,
  };
}

function capMagnitudeForEffect(id, rawMag, balance) {
  switch (id) {
    case 'ironBalance': return clamp(rawMag || 30, 5, balance.combat.ironBalanceMaxReductionPercent);
    case 'arcaneBarrier': return clamp(rawMag || 45, 5, balance.combat.arcaneBarrierMaxWardBonusPercent);
    case 'awakeMind': return clamp(rawMag || 45, 5, balance.combat.awakeMindMaxMagickaDrainReductionPercent);
    case 'stoneSkin': return clamp(rawMag || 30, 5, balance.combat.stoneSkinMaxReductionPercent);
    case 'arcaneDevourer': return clamp(rawMag || 45, 5, balance.combat.arcaneDevourerMaxAbsorbPercent);
    case 'crimsonIchor': return clamp(rawMag || 35, 5, balance.combat.crimsonIchorMaxPowerBonusPercent);
    default: return Math.max(0, Number(rawMag) || 0);
  }
}

function defaultDurationForEffect(id, rawDur, balance) {
  if (Number.isFinite(rawDur) && rawDur > 0) return Math.round(rawDur);
  switch (id) {
    case 'satiety':
    case 'hydration':
    case 'waterRepellent':
    case 'warmth':
    case 'pilgrim':
    case 'banquet':
    case 'veilPact':
      return 300;
    case 'liquidEmber':
    case 'depths':
    case 'chelator':
      return 180;
    case 'felineReflexes':
      return 120;
    case 'preyEye':
    case 'travelSalve':
      return 90;
    case 'lucidity':
    case 'ironBalance':
    case 'arcaneBarrier':
    case 'awakeMind':
    case 'stoneSkin':
      return 60;
    case 'lastBreath':
    case 'crimsonIchor':
      return 45;
    case 'arcaneDevourer':
      return 30;
    case 'mistFlask':
    case 'unstoppableWill':
      return 20;
    case 'coldBlood':
    case 'waningMoon':
      return 600;
    case 'truthSerum':
      return balance.rp.truthSerumDefaultDurationSeconds;
    default:
      return 60;
  }
}

module.exports = {
  CATALOG2_EFFECTS,
  CATALOG2_EFFECT_BY_KEY,
  CATALOG2_EFFECT_BY_ID,
  DEFAULT_CATALOG2_BALANCE,
  validateCatalog2Config,
  classifyTarget,
  lookupCatalog2Effect,
  createCatalog2EffectsEngine,
};
