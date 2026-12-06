'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const runtimeMod = require('../../integrations/aetherius-server/gamemode/alchemy/catalog2-runtime-service.js');

function makeMockMp() {
  const props = new Map(); // `${id}:${prop}` -> val
  const papyrusCalls = [];
  const packets = [];
  const mp = {
    get(id, prop) {
      if (id === 0 && prop === 'onlinePlayers') return [100];
      if (prop === 'isOnline') return id === 100;
      if (prop === 'isDead') return false;
      if (prop === 'percentages') return props.get(`${id}:percentages`) || { health: 1, magicka: 1, stamina: 1 };
      return props.get(`${id}:${prop}`);
    },
    set(id, prop, val) {
      props.set(`${id}:${prop}`, val);
    },
    makeProperty() {},
    makeEventSource() {},
    getDescFromId(id) { return `${id.toString(16)}:Skyrim.esm`; },
    getUserByActor(id) { return id === 100 ? 1 : -1; },
    sendCustomPacket(userId, json) { packets.push({ userId, data: JSON.parse(json) }); },
    callPapyrusFunction(kind, cls, method, self, args) {
      papyrusCalls.push({ kind, cls, method, self, args });
      assert.notEqual(method, 'ModActorValue', 'Servidor C++ não implementa Actor.ModActorValue!');
    },
    lookupEspmRecordById() { return null; },
  };
  return { mp, props, papyrusCalls, packets };
}

test('Runtime autoritativo: Reflexos Felinos reduz queda em 50% no servidor via onSkyDeathHealth', () => {
  const { mp, props } = makeMockMp();
  const api = runtimeMod.install(mp, { log: {} });
  try {
    props.set('100:percentages', { health: 1.0, magicka: 1, stamina: 1 });
    api.onPotionConsumed(100, [{ effectKey: 'GuildAlchemy.esp|00084B', duration: 120 }]);

    // Simula queda tirando 87 de 100 HP (previous=1.0 -> next=0.13, aggressor=0)
    const allow = mp.onSkyDeathHealth(100, 0.13, 1.0, 100, 0, 0);
    assert.equal(allow, false, 'onSkyDeathHealth deve interceptar e devolver vida amortecida');
    const updated = props.get('100:percentages');
    assert.ok(Math.abs(updated.health - 0.565) < 0.001, `Esperado 0.565, obtido ${updated.health}`);
  } finally {
    api.dispose();
  }
});

test('Runtime autoritativo: Último Suspiro salva de queda/golpe mortal mesmo com SkyDeath desligado', () => {
  const { mp, props, packets } = makeMockMp();
  const api = runtimeMod.install(mp, { log: {} });
  try {
    props.set('100:percentages', { health: 1.0, magicka: 1, stamina: 1 });
    api.onPotionConsumed(100, [{ effectKey: 'GuildAlchemy.esp|000867', duration: 45 }]);

    // Simula queda mortal (previous=1.0 -> next=0.0, aggressor=0)
    const allow = mp.onSkyDeathHealth(100, 0.0, 1.0, 100, 0, 0);
    assert.equal(allow, false, 'Último Suspiro deve cancelar morte e segurar 12% HP');
    assert.equal(props.get('100:percentages').health, 0.12);
    assert.ok(packets.some((p) => /Último Suspiro ativado/i.test(p.data.text || '')));

    // Segundo golpe dentro dos 3s de graça também é segurado
    const allowGrace = mp.onSkyDeathHealth(100, 0.0, 0.12, 100, 0, 0);
    assert.equal(allowGrace, false);
  } finally {
    api.dispose();
  }
});

test('Runtime autoritativo: Unguento Cicatrizante de Viagem cura no servidor (sem restore no cliente) e cancela em combate', () => {
  const { mp, props, papyrusCalls } = makeMockMp();
  const api = runtimeMod.install(mp, { log: {} });
  try {
    props.set('100:percentages', { health: 0.5, magicka: 1, stamina: 0.5 });
    api.onPotionConsumed(100, [{ effectKey: 'GuildAlchemy.esp|00084A', duration: 90 }]);

    // Client snapshot NÃO deve conter travelSalve (cura é 100% no servidor para não sofrer rollback do CropRegeneration)
    const clientSnap = props.get('100:alchemyCatalog2Effects');
    assert.equal(clientSnap?.active?.travelSalve, undefined);

    // Entrar em combate via flags do cliente cancela imediatamente
    mp._alchemyCatalog2Flags(100, true, false, false);
    assert.equal(api.engine.hasEffect(100, 'travelSalve'), false);
    assert.ok(papyrusCalls.every((c) => c.method !== 'ModActorValue'));
  } finally {
    api.dispose();
  }
});

test('Runtime autoritativo: Veneno Necrótico reduz cura em onSkyDeathHealth e Ruína Abissal não chama ModActorValue no servidor', () => {
  const { mp, props, papyrusCalls } = makeMockMp();
  const api = runtimeMod.install(mp, { log: {} });
  try {
    api.onWeaponPoisonHit(200, 100, [
      { effectKey: 'GuildAlchemy.esp|000861', magnitude: 45, duration: 60 },
      { effectKey: 'GuildAlchemy.esp|000868', magnitude: 50, duration: 15 },
    ], 40);

    // Zero chamadas a Actor.ModActorValue no servidor
    assert.ok(papyrusCalls.every((c) => c.method !== 'ModActorValue'));

    // Cura de 40 HP (0.5 -> 0.9) deve ser cortada em 45% -> 0.5 + 0.4 * 0.55 = 0.72
    props.set('100:percentages', { health: 0.5, magicka: 1, stamina: 1 });
    const allow = mp.onSkyDeathHealth(100, 0.9, 0.5, 100, 0, 0);
    assert.equal(allow, false);
    assert.ok(Math.abs(props.get('100:percentages').health - 0.72) < 0.001);

    // Golpe físico em alvo sob Ruína Abissal gera dano extra autoritativo via DamageActorValue
    const beforeCalls = papyrusCalls.length;
    mp.onAetheriusHit(200, 100, 0, false, false, 40);
    assert.ok(papyrusCalls.slice(beforeCalls).some((c) => c.method === 'DamageActorValue' && c.args[0] === 'health'));
  } finally {
    api.dispose();
  }
});
