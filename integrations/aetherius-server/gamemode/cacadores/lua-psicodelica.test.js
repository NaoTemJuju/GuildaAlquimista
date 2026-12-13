'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const core = require('./lua-psicodelica-core');
const service = require('./lua-psicodelica-service');

const H = 3600 * 1000;
const seq = (...values) => { let i = 0; return () => values[i++ % values.length]; };

test('chance da debilidade: 5% no 1º uso, +1% por uso extra', () => {
  assert.strictEqual(core.debilityChance(1), 0.05);
  assert.strictEqual(core.debilityChance(2), 0.06);
  assert.ok(Math.abs(core.debilityChance(10) - 0.14) < 1e-12);
  assert.strictEqual(core.debilityChance(500), 1);
});

test('consumo conta usos, sorteia debilidade e lobisomem só uma vez', () => {
  let { state, events } = core.consume(core.emptyState(), 1000, seq(0.049, 0.5));
  assert.strictEqual(state.uses, 1);
  assert.deepStrictEqual(events, ['debility']);
  assert.strictEqual(state.debilityUntil, 1000 + core.DEBILITY_MS);
  assert.strictEqual(state.effectUntil, 1000 + core.EFFECT_MS);
  ({ state, events } = core.consume(state, 2000, seq(0.06, 0.009)));
  assert.deepStrictEqual(events, ['wolf']); // 0,06 não passa nos 6% do 2º uso
  assert.strictEqual(state.wolf, 'pending');
  state = { ...state, wolf: 'done' };
  ({ events } = core.consume(state, 3000, seq(0.99, 0)));
  assert.deepStrictEqual(events, []);
});

test('ressaca de 10 min no fim dos 300 s, uma só mesmo rebebendo', () => {
  let { state } = core.consume(core.emptyState(), 0, seq(0.9));
  ({ state } = core.consume(state, 100 * 1000, seq(0.9))); // rebebe: efeito vai até 400 s
  assert.strictEqual(core.advance(state, 300 * 1000).state.afterUntil, 0);
  const r = core.advance(state, 400 * 1000);
  assert.deepStrictEqual(r.events, ['after', 'effectEnd']);
  assert.strictEqual(r.state.afterUntil, 400 * 1000 + core.AFTER_MS);
  assert.strictEqual(core.maxMultiplier(r.state, 401 * 1000), 0.5);
  assert.deepStrictEqual(core.advance(r.state, 401 * 1000).events, []); // idempotente
});

test('offline: a ressaca conta do fim real do efeito', () => {
  const { state } = core.consume(core.emptyState(), 0, seq(0.9));
  const r = core.advance(state, 2 * H); // voltou 2 h depois: ressaca já passou
  assert.strictEqual(r.state.afterUntil, 0);
  assert.strictEqual(core.maxMultiplier(r.state, 2 * H), 1);
});

test('empilhamento: vale a mais forte, sem multiplicar', () => {
  const s = { ...core.emptyState(), debilityUntil: 24 * H, afterUntil: H };
  assert.strictEqual(core.maxMultiplier(s, 0), 0.2);
  assert.strictEqual(core.multiplierUntil(s, 0), 24 * H);
  assert.strictEqual(core.maxMultiplier({ ...s, debilityUntil: 0 }, 0), 0.5);
});

test('estágio dos olhos por usos e efeito', () => {
  const at = 10;
  assert.strictEqual(core.eyeStage({ ...core.emptyState(), uses: 4 }, at), 'original');
  assert.strictEqual(core.eyeStage({ ...core.emptyState(), uses: 4, effectUntil: 20 }, at), 'bright');
  assert.strictEqual(core.eyeStage({ ...core.emptyState(), uses: 5 }, at), 'dark');
  assert.strictEqual(core.eyeStage({ ...core.emptyState(), uses: 9 }, at), 'dark');
  assert.strictEqual(core.eyeStage({ ...core.emptyState(), uses: 10 }, at), 'bright');
});

test('raça → olho', () => {
  assert.strictEqual(service.raceGroup('NordRaceVampire'), 'human');
  assert.strictEqual(service.raceGroup('DarkElfRace'), 'dunmer');
  assert.deepStrictEqual(service.eyeFor('bright', 'dunmer', true), ["PAN_LamaesGaze.esp", 0x81c]);
  assert.deepStrictEqual(service.eyeFor('bright', 'khajiit', false), ["Miggyluv's Eyes.esp", 0x384]);
  assert.deepStrictEqual(service.eyeFor('dark', 'human', true), ["Miggyluv's Eyes.esp", 0xd9]);
  assert.strictEqual(service.eyeFor('original', 'human', true), null);
});

// ── Serviço com `mp` falso ─────────────────────────────────────────────────────
const LUA = 0x12000800, ORIG_EYE = 0x0001aaaa, HAIR = 0x0001bbbb, NORD = 0x13746;
function fakeMp() {
  const props = new Map(), sets = [];
  const ids = { '800:AETHERIUS - CACADORES.esp': LUA };
  const eyes = new Set([ORIG_EYE]);
  const ld = { 'PAN_LamaesGaze.esp': 0xfe139000, "Miggyluv's Eyes.esp": 0xfe138000 };
  const mp = {
    onEatItem: undefined,
    makeProperty() {},
    getIdFromDesc(desc) {
      if (ids[desc]) return ids[desc];
      const [hex, plugin] = desc.split(/:(.*)/s);
      if (!ld[plugin]) throw new Error(`${plugin} not found in loaded files`);
      const id = (ld[plugin] | parseInt(hex, 16)) >>> 0; eyes.add(id); return id;
    },
    lookupEspmRecordById(id) {
      if (id === NORD) return { record: { type: 'RACE', editorId: 'NordRace', fields: [] } };
      if (eyes.has(id)) return { record: { type: 'HDPT', fields: [{ type: 'PNAM', data: [2, 0, 0, 0] }] } };
      if (id === HAIR) return { record: { type: 'HDPT', fields: [{ type: 'PNAM', data: [3, 0, 0, 0] }] } };
      return {};
    },
    get(id, prop) { return props.get(`${id}/${prop}`) ?? null; },
    set(id, prop, value) { props.set(`${id}/${prop}`, value); sets.push([id, prop, value]); },
  };
  props.set('0/onlinePlayers', [0xff000001]);
  props.set(`${0xff000001}/appearance`, { raceId: NORD, isFemale: false, headpartIds: [HAIR, ORIG_EYE], name: 'X' });
  return { mp, props, sets };
}
function setup(opts = {}) {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lua-')), 'lua.json');
  const f = fakeMp();
  let clock = 0;
  const api = service.install(f.mp, { interval: false, log: {}, dataFile, now: () => clock, getCharacterId: () => 'char-1', ...opts });
  return { ...f, api, dataFile, tick: ms => { clock = ms; api.tick(); }, eat: ms => { clock = ms; f.mp.onEatItem(0xff000001, LUA); } };
}
const eyeOf = f => f.props.get(`${0xff000001}/appearance`).headpartIds[1];

test('serviço: olho brilhante durante o efeito e volta ao original', () => {
  const f = setup({ random: seq(0.9) });
  f.eat(0);
  assert.strictEqual(eyeOf(f), 0xfe139802); // Lamae humano M
  f.tick(299 * 1000);
  assert.strictEqual(eyeOf(f), 0xfe139802);
  f.tick(300 * 1000);
  assert.strictEqual(eyeOf(f), ORIG_EYE);
  assert.deepStrictEqual(f.props.get(`${0xff000001}/${service.MAX_PROP}`), { mult: 0.5, until: 900 * 1000, spell: { local: 0x810, plugin: 'AETHERIUS - CACADORES.esp' } });
  f.tick(900 * 1000);
  assert.strictEqual(f.props.get(`${0xff000001}/${service.MAX_PROP}`), null);
  f.api.dispose();
});

test('serviço: 5 usos = azul escuro fixo; 10 = brilhante fixo; persiste em disco', () => {
  const f = setup({ random: seq(0.9) });
  for (let i = 0; i < 5; i++) f.eat(i * 1000);
  f.tick(3 * H);
  assert.strictEqual(eyeOf(f), 0xfe13807f);
  for (let i = 0; i < 5; i++) f.eat(4 * H + i);
  f.tick(5 * H);
  assert.strictEqual(eyeOf(f), 0xfe139802);
  const saved = JSON.parse(fs.readFileSync(f.dataFile, 'utf8')).characters['char-1'];
  assert.strictEqual(saved.uses, 10);
  assert.strictEqual(saved.originalEye, ORIG_EYE);
  f.api.dispose();
});

test('serviço: outro item não conta; encadeia o onEatItem anterior', () => {
  const f = fakeMp();
  let previous = 0;
  f.mp.onEatItem = () => { previous++; return undefined; };
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lua-')), 'lua.json');
  const api = service.install(f.mp, { interval: false, log: {}, dataFile, getCharacterId: () => 'c' });
  assert.strictEqual(f.mp.onEatItem(0xff000001, 0x1234), undefined);
  f.mp.onEatItem(0xff000001, LUA);
  assert.strictEqual(previous, 2);
  assert.strictEqual(api.characters.get('c').uses, 1);
  api.dispose();
});

test('serviço: lobisomem fica pendente sem o patch e acontece uma vez com ele', () => {
  const f = setup({ random: seq(0.9, 0.0) });
  f.eat(0);
  assert.strictEqual(f.api.characters.get('char-1').wolf, 'pending');
  const calls = [];
  f.mp.__aetheriusWerewolf = { supportsForce: true, sessions: new Map(), start: (id, o) => { calls.push(o); return true; } };
  f.tick(1000);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].force, true);
  assert.strictEqual(f.api.characters.get('char-1').wolf, 'done');
  f.tick(2000);
  assert.strictEqual(calls.length, 1);
  f.api.dispose();
});

test('serviço: plugin ausente desliga sem quebrar', () => {
  const f = fakeMp();
  f.mp.getIdFromDesc = () => { throw new Error('not found in loaded files'); };
  const api = service.install(f.mp, { interval: false, log: {}, dataFile: null, getCharacterId: () => 'c' });
  f.mp.onEatItem(0xff000001, LUA);
  assert.strictEqual(api.characters.size, 0);
  api.dispose();
});

test('revisão Neon: quem nunca bebeu não vai ao disco; raça consultada uma vez', () => {
  const f = setup();
  let raceLookups = 0;
  const original = f.mp.lookupEspmRecordById;
  f.mp.lookupEspmRecordById = id => { if (id === NORD) raceLookups++; return original(id); };
  f.tick(1000); f.tick(2000); f.tick(3000);
  assert.strictEqual(fs.existsSync(f.dataFile), false);
  assert.strictEqual(f.api.characters.size, 0);
  f.eat(4000); f.tick(5000); f.tick(6000);
  assert.strictEqual(raceLookups, 1);
  assert.strictEqual(f.api.characters.get('char-1').originalEye, ORIG_EYE);
  f.api.dispose();
});

test('revisão Neon: plugin ausente, tick não lê aparência nem grava', () => {
  const f = fakeMp();
  f.mp.getIdFromDesc = () => { throw new Error('not found in loaded files'); };
  let reads = 0; const get = f.mp.get; f.mp.get = (id, p) => { if (p === 'appearance') reads++; return get(id, p); };
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lua-')), 'lua.json');
  const api = service.install(f.mp, { interval: false, log: {}, dataFile, getCharacterId: () => 'c' });
  api.tick(); api.tick();
  assert.strictEqual(reads, 0);
  assert.strictEqual(fs.existsSync(dataFile), false);
  api.dispose();
});

test('reinício: novo install lê o mesmo arquivo', () => {
  const f = setup({ random: seq(0.9) });
  f.eat(0); f.api.dispose();
  const g = fakeMp();
  const api = service.install(g.mp, { interval: false, log: {}, dataFile: f.dataFile, now: () => 1000, getCharacterId: () => 'char-1' });
  assert.strictEqual(api.characters.get('char-1').uses, 1);
  api.tick();
  assert.strictEqual(g.props.get(`${0xff000001}/appearance`).headpartIds[1], 0xfe139802);
  api.dispose();
});

test('máximos: debilidade publica o feitiço -80% (FormDesc configurável)', () => {
  const f = setup({ random: seq(0.0, 0.9), spells: { debility: '9ab:Outro.esp', after: '810:AETHERIUS - CACADORES.esp' } });
  f.eat(0);
  assert.deepStrictEqual(f.props.get(`${0xff000001}/${service.MAX_PROP}`), { mult: 0.2, until: core.DEBILITY_MS, spell: { local: 0x9ab, plugin: 'Outro.esp' } });
  f.api.dispose();
});

// Cliente: simula o Skyrim Platform o suficiente para ver pôr/tirar habilidades (a nossa e a do SkyDeath).
const AVS = ['health', 'magicka', 'stamina'];
function fakeClient(base) {
  const spells = new Map(); // spell -> magnitudes
  const buffs = { health: 0, magicka: 0, stamina: 0 };
  const mkSpell = () => { const m = [0, 0, 0]; return { m, setNthEffectMagnitude: (i, x) => { m[i] = x; }, getNthEffectMagnitude: i => m[i] }; };
  const lua = mkSpell(), sd = mkSpell();
  const cut = av => [...spells.keys()].reduce((sum, s) => sum + s.m[AVS.indexOf(av)], 0);
  const max = av => base[av] + buffs[av] - cut(av);
  const cur = { ...base };
  const clamp = () => { for (const av of AVS) cur[av] = Math.min(cur[av], Math.max(0, max(av))); };
  const actor = {
    is3DLoaded: () => true, hasSpell: s => spells.has(s),
    addSpell: s => { spells.set(s, s.m); clamp(); }, removeSpell: s => { spells.delete(s); },
    getBaseActorValue: av => base[av], getActorValueMax: max, getActorValue: av => cur[av],
    getActorValuePercentage: av => cur[av] / max(av),
    restoreActorValue: (av, d) => { cur[av] += d; }, damageActorValue: (av, d) => { cur[av] -= d; },
  };
  const sp = { storage: {}, Actor: { from: () => actor }, Spell: { from: x => x },
    Game: { getFormFromFile: (id, p) => (id === 0x810 && p === 'X.esp' ? lua : id === 0x80e && p === 'SkyDeath-Ghosts.esp' ? sd : null) } };
  const run = value => require('./lua-psicodelica-client').luaMax({ sp, refr: 1, value });
  const settle = value => { for (let i = 0; i < 6; i++) run(value); };
  return { sp, lua, sd, spells, buffs, cur, base, actor, run, settle, maxima: () => AVS.map(max) };
}
const val = mult => ({ mult, until: Date.now() + 60000, spell: { local: 0x810, plugin: 'X.esp' } });

test('cliente: põe a habilidade com magnitude absoluta e tira ao vencer', () => {
  assert.doesNotThrow(() => new Function('ctx', require('./lua-psicodelica-client').owner));
  const c = fakeClient({ health: 300, magicka: 200, stamina: 100 });
  c.cur.health = 150;
  c.settle(val(0.5));
  assert.deepStrictEqual(c.lua.m, [150, 100, 50]);
  assert.deepStrictEqual(c.maxima(), [150, 100, 50]);
  assert.strictEqual(c.cur.health, 75); // mesma porcentagem (50%)
  c.settle(null);
  assert.strictEqual(c.spells.has(c.lua), false);
  assert.strictEqual(c.cur.health, 150);
  assert.strictEqual(c.sp.storage.aethLuaMaxLedger, null);
});

test('regressão Neon #2: base 100 com o +100 do ALCH ativo não zera ao fim do buff', () => {
  const c = fakeClient({ health: 100, magicka: 100, stamina: 100 });
  for (const av of AVS) c.buffs[av] = 100; // Fortify +100 do próprio ALCH
  c.settle(val(0.2));
  assert.deepStrictEqual(c.lua.m, [80, 80, 80]); // sobre a base, não sobre 200
  for (const av of AVS) c.buffs[av] = 0; // 300 s depois
  c.settle(val(0.2));
  assert.deepStrictEqual(c.maxima(), [20, 20, 20]);
});

test('regressão Neon #2: atributos chegando depois do login recalculam', () => {
  const c = fakeClient({ health: 100, magicka: 100, stamina: 100 });
  c.settle(val(0.2));
  assert.deepStrictEqual(c.maxima(), [20, 20, 20]);
  c.base.health = 300; // SetActorValue de SendAttributeMaximumValues chega atrasado
  c.settle(val(0.2));
  assert.deepStrictEqual(c.maxima(), [60, 20, 20]);
});

test('regressão Neon #2: junto com o SkyDeath não passa do alvo e espera o ledger dele', () => {
  const c = fakeClient({ health: 300, magicka: 200, stamina: 100 });
  c.sd.m.splice(0, 3, 150, 100, 50); c.spells.set(c.sd, c.sd.m); // SkyDeath -50% já ativo
  c.sp.storage.skyDeathAidLedger = { pending: true };
  c.settle(val(0.2));
  assert.strictEqual(c.spells.has(c.lua), false); // esperou
  c.sp.storage.skyDeathAidLedger = { pending: false };
  c.settle(val(0.2));
  assert.deepStrictEqual(c.maxima(), [30, 20, 10]); // 0,2 × 0,5 = 10% da base, não negativo
  c.spells.delete(c.sd); // SkyDeath venceu
  c.settle(val(0.2));
  assert.deepStrictEqual(c.maxima(), [60, 40, 20]); // volta a -80%
});
