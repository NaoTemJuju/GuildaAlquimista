'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAlchemyService, loadDefaultAlchemyConfig } = require('../src/index.cjs');

function makeFixture({ rank = 'master', bottles = 20, nowFn = null } = {}) {
  const config = loadDefaultAlchemyConfig();
  const commits = [];
  const settlements = [];

  const catalogByDefId = new Map([
    ['Skyrim.esm|04B0BA', {
      definitionId: 'Skyrim.esm|04B0BA',
      stableFormKey: 'Skyrim.esm|04B0BA',
      name: 'Trigo',
      effects: [
        { effectId: 'restore_health', effectKey: 'Skyrim.esm|03EB15', name: 'Restaurar Saúde', baseCost: 2.0, hostile: false, magnitude: 25, duration: 0, area: 0, powerAffectsMagnitude: true, powerAffectsDuration: false, noMagnitude: false, noDuration: true, known: true, keywords: [] },
        { effectId: 'damage_stamina_regen', effectKey: 'Skyrim.esm|073F2D', name: 'Dano à Regeneração de Vigor', baseCost: 0.2, hostile: true, magnitude: 5, duration: 5, area: 0, powerAffectsMagnitude: false, powerAffectsDuration: true, noMagnitude: false, noDuration: false, known: true, keywords: [] }
      ]
    }],
    ['Skyrim.esm|077E1C', {
      definitionId: 'Skyrim.esm|077E1C',
      stableFormKey: 'Skyrim.esm|077E1C',
      name: 'Flor da Montanha Azul',
      effects: [
        { effectId: 'restore_health', effectKey: 'Skyrim.esm|03EB15', name: 'Restaurar Saúde', baseCost: 2.0, hostile: false, magnitude: 25, duration: 0, area: 0, powerAffectsMagnitude: true, powerAffectsDuration: false, noMagnitude: false, noDuration: true, known: true, keywords: [] },
        { effectId: 'damage_stamina_regen', effectKey: 'Skyrim.esm|073F2D', name: 'Dano à Regeneração de Vigor', baseCost: 0.2, hostile: true, magnitude: 5, duration: 5, area: 0, powerAffectsMagnitude: false, powerAffectsDuration: true, noMagnitude: false, noDuration: false, known: true, keywords: [] }
      ]
    }]
  ]);

  const inventoryByDefId = new Map([
    ['Skyrim.esm|04B0BA', 30],
    ['Skyrim.esm|077E1C', 30]
  ]);

  let currentBottles = bottles;
  let currentDregs = 0;

  const service = createAlchemyService({
    config,
    now: nowFn || (() => 1_000_000),
    professionPort: {
      async getCareer() {
        return { professionId: 'alchemist', rank, revision: 1, vigor: { current: 50, max: 50 } };
      },
      async authorizeActivity(_ctx, req) {
        return { allowed: true, operationId: req.operationId };
      },
      async settleActivity(_ctx, req) {
        settlements.push(req);
      }
    },
    inventoryPort: {
      async getAlchemyInventory() {
        return {
          alchemySkill: 80,
          fortifyPercent: 0,
          bottles: currentBottles,
          crystallizedBottles: 5,
          dregsCount: currentDregs,
          hasPortableKit: true,
          portableSession: false,
          activePerks: [],
          catalogByDefId,
          inventoryByDefId: new Map(inventoryByDefId)
        };
      },
      async commitAlchemy(_ctx, op) {
        commits.push(op);
        for (const [k, v] of Object.entries(op.costs)) {
          inventoryByDefId.set(k, (inventoryByDefId.get(k) || 0) - v);
        }
        currentBottles -= op.bottleCost;
        if (op.product.failed) currentDregs += op.dregsOutputCount;
        return { resultRef: `test:${op.operationId}`, discoveredEffects: [] };
      }
    }
  });

  const ctx = { sessionId: 'sess-1', characterId: 'char-1', characterName: 'Akaston' };
  return { service, ctx, commits, settlements, getDregs: () => currentDregs, getBottles: () => currentBottles };
}

test('Lotes: aceita 1-5 sem refino e rejeita 6; com refino aceita 1-3 e rejeita 4', async () => {
  const { service, ctx } = makeFixture();

  const ok5 = await service.prepare(ctx, {
    ingredients: ['Skyrim.esm|04B0BA', 'Skyrim.esm|077E1C'],
    operations: 5
  });
  assert.equal(ok5.ok, true);
  assert.equal(ok5.preview.maxOperations, 5);
  assert.equal(ok5.preview.minigameRequired, true);

  await assert.rejects(
    () => service.prepare(ctx, { ingredients: ['Skyrim.esm|04B0BA', 'Skyrim.esm|077E1C'], operations: 6 }),
    err => err.code === 'INSUFFICIENT_MATERIALS'
  );

  const ok3 = await service.prepare(ctx, {
    ingredients: ['Skyrim.esm|04B0BA', 'Skyrim.esm|077E1C'],
    operations: 3,
    concentrateEffect: 'restore_health',
    reagent: 'Skyrim.esm|04B0BA'
  });
  assert.equal(ok3.ok, true);
  assert.equal(ok3.preview.maxOperations, 3);
  assert.equal(ok3.preview.hasRefinement, true);

  await assert.rejects(
    () => service.prepare(ctx, {
      ingredients: ['Skyrim.esm|04B0BA', 'Skyrim.esm|077E1C'],
      operations: 4,
      concentrateEffect: 'restore_health',
      reagent: 'Skyrim.esm|04B0BA'
    }),
    err => err.code === 'INSUFFICIENT_MATERIALS'
  );
});

test('Minigame Failed: consome materiais e gera Borra Alquimica', async () => {
  let clock = 10_000;
  const { service, ctx, commits, getDregs, getBottles } = makeFixture({ nowFn: () => clock });

  const prep = await service.prepare(ctx, {
    ingredients: ['Skyrim.esm|04B0BA', 'Skyrim.esm|077E1C'],
    operations: 2,
    concentrateEffect: 'restore_health',
    reagent: 'Skyrim.esm|04B0BA'
  });
  const started = await service.startMinigame(ctx, { token: prep.preview.token });
  assert.equal(started.minigameStarted, true);
  assert.equal(started.minigame.processes.concentrate, true);
  assert.equal(started.minigame.operations, 2);
  assert.ok(started.minigame.reagent);
  assert.equal(started.minigame.reagent.definitionId, 'Skyrim.esm|04B0BA');
  assert.equal(started.minigame.reagent.name, 'Trigo');

  clock += 20_000;
  const done = await service.completeMinigame(ctx, {
    sessionId: started.sessionId,
    completed: true,
    cancelled: false,
    rank: 'Failed',
    quality: 0.15,
    elapsedMs: 20_000
  });
  assert.equal(done.ok, true);
  assert.equal(done.crafted.failed, true);
  assert.equal(done.crafted.outputCount, 0);
  assert.equal(done.crafted.dregsOutputCount, 2);
  assert.equal(getDregs(), 2);
  assert.equal(getBottles(), 18);
  assert.equal(commits.length, 1);
  assert.equal(commits[0].product.failed, true);
});

test('Minigame Normal (Adept): sem bonus nem onus (toxicityMultiplier = 1.0)', async () => {
  let clock = 10_000;
  const { service, ctx, commits } = makeFixture({ nowFn: () => clock });

  const prep = await service.prepare(ctx, {
    ingredients: ['Skyrim.esm|04B0BA', 'Skyrim.esm|077E1C'],
    operations: 2
  });
  const started = await service.startMinigame(ctx, { token: prep.preview.token });

  clock += 25_000;
  const done = await service.completeMinigame(ctx, {
    sessionId: started.sessionId,
    completed: true,
    cancelled: false,
    rank: 'Adept',
    quality: 0.72,
    elapsedMs: 25_000
  });
  assert.equal(done.crafted.failed, false);
  assert.equal(done.crafted.mastery, false);
  assert.equal(done.crafted.toxicityMultiplier, 1.0);
  assert.equal(commits[0].product.toxicityMultiplier, 1.0);
});

test('Minigame Master: aplica -10% de toxicidade (toxicityMultiplier = 0.9) e impede replay', async () => {
  let clock = 10_000;
  const { service, ctx, commits } = makeFixture({ nowFn: () => clock });

  const prep = await service.prepare(ctx, {
    ingredients: ['Skyrim.esm|04B0BA', 'Skyrim.esm|077E1C'],
    operations: 1,
    removeEffect: 'damage_stamina_regen'
  });
  const started = await service.startMinigame(ctx, { token: prep.preview.token });
  assert.equal(started.minigame.processes.purify, true);

  clock += 35_000;
  const done = await service.completeMinigame(ctx, {
    sessionId: started.sessionId,
    completed: true,
    cancelled: false,
    rank: 'Master',
    quality: 0.96,
    elapsedMs: 35_000
  });
  assert.equal(done.crafted.failed, false);
  assert.equal(done.crafted.mastery, true);
  assert.equal(done.crafted.toxicityMultiplier, 0.9);
  assert.ok(done.crafted.productName.endsWith('(P)'));
  assert.equal(commits[0].product.mastery, true);
  assert.equal(commits[0].product.toxicityMultiplier, 0.9);
  assert.ok(commits[0].product.name.endsWith('(P)'));

  await assert.rejects(
    () => service.completeMinigame(ctx, {
      sessionId: started.sessionId,
      completed: true,
      cancelled: false,
      rank: 'Master',
      quality: 0.96,
      elapsedMs: 35_000
    }),
    err => err.code === 'INVALID_MINIGAME_SESSION'
  );
});

test('Minigame Cancelado: nao consome materiais nem gera borra', async () => {
  let clock = 10_000;
  const { service, ctx, commits, getBottles } = makeFixture({ nowFn: () => clock });

  const prep = await service.prepare(ctx, {
    ingredients: ['Skyrim.esm|04B0BA', 'Skyrim.esm|077E1C'],
    operations: 2
  });
  const started = await service.startMinigame(ctx, { token: prep.preview.token });
  clock += 5_000;
  const res = await service.completeMinigame(ctx, {
    sessionId: started.sessionId,
    completed: false,
    cancelled: true,
    elapsedMs: 5_000
  });
  assert.equal(res.ok, true);
  assert.equal(res.cancelled, true);
  assert.equal(commits.length, 0);
  assert.equal(getBottles(), 20);
});
