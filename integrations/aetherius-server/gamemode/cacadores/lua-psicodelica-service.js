'use strict';
// Aetherius (21/11, Sistema Caçadores): colaterais da droga "Lua Psicodélica", todos decididos pelo servidor.
//
// O ALCH 000800 de AETHERIUS - CACADORES.esp já carrega os efeitos bons (300 s) e o C++ os aplica sozinho
// (EatItemEvent). Este serviço só cuida do resto, por personagem e com prazos em tempo REAL:
//   - contador de usos;
//   - debilidade de 24 h (-80% nos máximos de vida/magia/vigor), chance 5% + 1% por uso extra;
//   - ressaca de 10 min (-50%) quando os 300 s acabam;
//   - 1% de virar lobisomem à força, uma vez na vida, pelo werewolf-service (sem maldição/keyword/progressão);
//   - olhos: azul brilhante (Lamae's Gaze) durante o efeito; 5-9 usos azul escuro (Miggyluv) fixo; 10+ brilhante fixo.
// Regras puras em lua-psicodelica-core.js. Estado em data/aetherius-lua-psicodelica.json (tmp + rename), por
// characterId: o SkyMP reaproveita actorId entre sessões (commands.js, removeActiveCharacter).
//
// Os máximos (decisão do dev, 21/11): feitiço do plugin, no padrão do SkyDeath (skydeath/src/index.js:19 +
// client.js:178-216). O servidor publica { mult, until, spell } na propriedade só do dono
// `aetheriusLuaPsicodelicaMax`; o updateOwner de lua-psicodelica-client.js põe/tira a habilidade e calcula a
// magnitude. A propriedade é persistida no ator, então o login reaplica enquanto o prazo real não venceu.
const fs = require('node:fs');
const path = require('node:path');
const core = require('./lua-psicodelica-core');
const client = require('./lua-psicodelica-client');

const PLUGIN = 'AETHERIUS - CACADORES.esp';
const ITEM_LOCAL = 0x800;
// Habilidades do plugin (REGISTROS_PLUGIN_necessarios.md). FormDesc "<id local hex>:<plugin>", trocável por env
// quando o orquestrador criar os registros com outros IDs.
const SPELL_DEBILIDADE = process.env.LUA_PSICODELICA_SPELL_DEBILIDADE || `80f:${PLUGIN}`;
const SPELL_RESSACA = process.env.LUA_PSICODELICA_SPELL_RESSACA || `810:${PLUGIN}`;
const MAX_PROP = 'aetheriusLuaPsicodelicaMax';
const BEAST_RACE = 0xcdd84; // WerewolfBeastRace, igual ao werewolf-service.js
const HDPT_EYES = 2;        // HDPT.PNAM: 0 Misc, 1 Face, 2 Eyes

// Olhos por grupo de raça e sexo: [plugin, ID local]. Raças fora destes grupos ficam sem troca.
const LAMAE = "PAN_LamaesGaze.esp", MIGGY = "Miggyluv's Eyes.esp";
const EYES = {
  // Lamae só tem olho para humanos (HeadPartsHumansandVampires) e elfos (HeadPartsElvesandVampires).
  bright: {
    human: { m: [LAMAE, 0x802], f: [LAMAE, 0x801] },
    elf: { m: [LAMAE, 0x823], f: [LAMAE, 0x81c] },
  },
  dark: {
    human: { m: [MIGGY, 0x07f], f: [MIGGY, 0x0d9] },
    orc: { m: [MIGGY, 0x03b], f: [MIGGY, 0x157] },
    bosmer: { m: [MIGGY, 0x19d], f: [MIGGY, 0x1c5] },
    altmer: { m: [MIGGY, 0x238], f: [MIGGY, 0x27c] },
    dunmer: { m: [MIGGY, 0x254], f: [MIGGY, 0x298] },
    argonian: { m: [MIGGY, 0x32f], f: [MIGGY, 0x32f] }, // o mod só tem o masculino
    khajiit: { m: [MIGGY, 0x384], f: [MIGGY, 0x3b6] },
  },
};
const ELVES = new Set(['altmer', 'bosmer', 'dunmer']);

// Grupo pelo EditorID da raça (vampiros incluídos: NordRaceVampire etc.).
function raceGroup(editorId) {
  const id = String(editorId || '').replace(/Vampire$/i, '');
  if (/^(Nord|Imperial|Breton|Redguard)Race$/i.test(id)) return 'human';
  if (/^HighElfRace$/i.test(id)) return 'altmer';
  if (/^WoodElfRace$/i.test(id)) return 'bosmer';
  if (/^DarkElfRace$/i.test(id)) return 'dunmer';
  if (/^OrcRace$/i.test(id)) return 'orc';
  if (/^ArgonianRace$/i.test(id)) return 'argonian';
  if (/^KhajiitRace$/i.test(id)) return 'khajiit';
  return null;
}

// [plugin, local] do olho de um estágio. Orc/argoniano/khajiit não têm Lamae: no estágio brilhante ficam com o
// azul escuro da raça (decisão provisória, ver IMPLEMENTACAO §Decisões).
function eyeFor(stage, group, isFemale) {
  if (!group || stage === 'original') return null;
  const sex = isFemale ? 'f' : 'm';
  if (stage === 'bright') {
    const bright = EYES.bright[group === 'human' ? 'human' : ELVES.has(group) ? 'elf' : ''];
    if (bright) return bright[sex];
  }
  return EYES.dark[group]?.[sex] || null;
}

function defaultCharacterId(actorId) {
  // Colocado em server/gamemode/cacadores/ (patch 01): commands.js fica uma pasta acima.
  const character = require('../commands').getActiveCharacterData(actorId);
  return character?.characterId || null;
}

function install(mp, {
  now = Date.now, random = Math.random, interval = true, log = console,
  dataFile = path.resolve('data/aetherius-lua-psicodelica.json'),
  getCharacterId = defaultCharacterId,
  // Duração da fera forçada (ms). null = a padrão do werewolf-service (WEREWOLF_DURATION_SECONDS).
  spells = { debility: SPELL_DEBILIDADE, after: SPELL_RESSACA },
  wolfDurationMs = Number(process.env.LUA_PSICODELICA_LOBO_MINUTOS) > 0 ? Number(process.env.LUA_PSICODELICA_LOBO_MINUTOS) * 60000 : null,
} = {}) {
  if (mp.__aetheriusLuaPsicodelica) return mp.__aetheriusLuaPsicodelica;
  let disposed = false;
  const get = (id, prop) => { try { return mp.get(id, prop); } catch { return null; } };
  const idOf = desc => { try { return mp.getIdFromDesc(desc) || 0; } catch { return 0; } };
  const descOf = ([plugin, local]) => `${local.toString(16)}:${plugin}`;

  // ── Estado em disco ──────────────────────────────────────────────────────────
  const characters = new Map();
  function load() {
    if (!dataFile || !fs.existsSync(dataFile)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
      for (const [key, value] of Object.entries(raw?.characters || {})) characters.set(key, core.normalize(value));
    } catch (e) { log.warn?.('[lua-psicodelica] Arquivo ilegível, começando vazio:', String(e)); }
  }
  function save() {
    if (!dataFile) return;
    try {
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      fs.writeFileSync(dataFile + '.tmp', JSON.stringify({ version: 1, characters: Object.fromEntries(characters) }));
      fs.renameSync(dataFile + '.tmp', dataFile);
    } catch (e) { log.warn?.('[lua-psicodelica] Falha ao salvar:', String(e)); }
  }
  const stateOf = characterId => characters.get(characterId) || core.emptyState();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // ── Olhos ────────────────────────────────────────────────────────────────────
  const hdptType = new Map();
  function headpartType(id) {
    if (hdptType.has(id)) return hdptType.get(id);
    let type = -1;
    try {
      const rec = mp.lookupEspmRecordById(id)?.record;
      const pnam = rec?.type === 'HDPT' ? rec.fields?.find(f => f.type === 'PNAM')?.data : null;
      const raw = pnam ? Buffer.from(pnam) : null;
      if (raw && raw.length >= 4) type = raw.readUInt32LE(0);
    } catch { /* desconhecido */ }
    hdptType.set(id, type);
    return type;
  }
  let managed = null; // IDs de execução de todos os olhos que este serviço põe
  function managedEyes() {
    if (managed) return managed;
    managed = new Set();
    for (const stage of Object.values(EYES)) for (const group of Object.values(stage)) for (const pair of Object.values(group)) {
      const id = idOf(descOf(pair)); if (id) managed.add(id);
    }
    return managed;
  }
  // Cache por raceId: a load order não muda com o servidor no ar (core/espm.js avisa do lixo que cada
  // lookupEspmRecordById gera). Trocar de raça só muda a chave; o cache some no restart/reload do gamemode.
  const raceCache = new Map();
  function raceEditorId(raceId) {
    if (raceCache.has(raceId)) return raceCache.get(raceId);
    let editorId = null;
    try { editorId = mp.lookupEspmRecordById(raceId)?.record?.editorId || null; } catch { /* desconhecido */ }
    raceCache.set(raceId, editorId);
    return editorId;
  }

  // Devolve o estado com originalEye/appliedEye atualizados; escreve a aparência só quando o olho muda.
  function reconcileEyes(actorId, s, at) {
    // Quem nunca bebeu não é tocado; o olho original é guardado no primeiro consumo (onEat → refresh).
    if (!s.uses && !s.appliedEye) return s;
    const appearance = get(actorId, 'appearance');
    if (!appearance || !Array.isArray(appearance.headpartIds)) return s;
    // Em forma de fera não há rosto; o werewolf-service devolve a aparência guardada e o próximo tick corrige.
    if (appearance.raceId === BEAST_RACE || mp.__aetheriusWerewolf?.sessions?.has(actorId)) return s;
    const index = appearance.headpartIds.findIndex(id => headpartType(id) === HDPT_EYES);
    if (index < 0) return s;
    const current = appearance.headpartIds[index];
    const next = { ...s };
    // Olho que não é nosso: é o do personagem (primeira vez, ou ele trocou no editor). Vira o original.
    if (!managedEyes().has(current)) { next.originalEye = current; next.appliedEye = 0; }
    const stage = core.eyeStage(s, at);
    const pair = stage === 'original' ? null : eyeFor(stage, raceGroup(raceEditorId(appearance.raceId)), appearance.isFemale);
    const target = stage === 'original' ? next.originalEye : (pair ? idOf(descOf(pair)) : 0);
    if (!target || target === current) return next;
    const headpartIds = appearance.headpartIds.slice();
    headpartIds[index] = target;
    try {
      // AppearanceBinding::Set grava no ator e manda UpdateAppearance aos vizinhos.
      mp.set(actorId, 'appearance', { ...appearance, headpartIds });
      next.appliedEye = stage === 'original' ? 0 : target;
      log.info?.(`[lua-psicodelica] ${actorId.toString(16)}: olho ${stage} (0x${target.toString(16)}).`);
    } catch (e) { log.warn?.(`[lua-psicodelica] Falha ao trocar o olho de ${actorId.toString(16)}:`, String(e)); }
    return next;
  }

  function parseDesc(desc) {
    const m = /^([0-9a-f]{1,6}):(.+)$/i.exec(String(desc || ''));
    return m ? { local: parseInt(m[1], 16), plugin: m[2] } : null;
  }
  // ── Máximos ──────────────────────────────────────────────────────────────────
  const published = new Map(); // actorId -> JSON do último valor publicado
  function publishMax(actorId, s, at) {
    const mult = core.maxMultiplier(s, at);
    // O cliente resolve o feitiço por Game.getFormFromFile(local, plugin): manda o descritor, não o ID do servidor.
    const desc = mult === 1 ? null : parseDesc(mult === core.DEBILITY_MULT ? spells.debility : spells.after);
    const value = mult === 1 || !desc ? null : { mult, until: core.multiplierUntil(s, at), spell: desc };
    const key = JSON.stringify(value);
    if (published.get(actorId) === key) return;
    try { mp.set(actorId, MAX_PROP, value); published.set(actorId, key); }
    catch (e) { log.warn?.(`[lua-psicodelica] Falha ao publicar máximos de ${actorId.toString(16)}:`, String(e)); }
  }

  // ── Lobisomem forçado ────────────────────────────────────────────────────────
  let warnedNoForce = false;
  function tryWolf(actorId) {
    const werewolf = mp.__aetheriusWerewolf;
    // O start() original exige conhecer o poder WerewolfChange (werewolf-service.js:151). O patch 03 acrescenta
    // `force`, que pula só essa conferência. Sem ele o sorteio fica guardado ('pending') até o patch entrar.
    if (!werewolf?.supportsForce) {
      if (!warnedNoForce) { warnedNoForce = true; log.warn?.('[lua-psicodelica] werewolf-service sem `force` (patch 03): transformação sorteada fica pendente.'); }
      return false;
    }
    return werewolf.start(actorId, { animate: true, spell: null, force: true, durationMs: wolfDurationMs }) === true;
  }

  // ── Consumo ──────────────────────────────────────────────────────────────────
  let itemId = 0;
  function luaId() { return itemId || (itemId = idOf(descOf([PLUGIN, ITEM_LOCAL]))); }

  function onEat(actorId, baseId) {
    if (disposed || !baseId || baseId !== luaId()) return null;
    const characterId = getCharacterId(actorId);
    if (!characterId) return null;
    const at = now();
    const { state, events } = core.consume(core.advance(stateOf(characterId), at).state, at, random);
    characters.set(characterId, state);
    save();
    log.info?.(`[lua-psicodelica] char=${characterId} uso ${state.uses}${events.length ? ` (${events.join(', ')})` : ''}.`);
    refresh(actorId, characterId);
    return { uses: state.uses, events };
  }

  // Aplica tudo que o estado pede para um ator online.
  function refresh(actorId, characterId) {
    const at = now();
    const before = stateOf(characterId);
    let { state } = core.advance(before, at);
    state = reconcileEyes(actorId, state, at);
    publishMax(actorId, state, at);
    if (state.wolf === 'pending' && tryWolf(actorId)) {
      state = { ...state, wolf: 'done' };
      log.info?.(`[lua-psicodelica] char=${characterId}: transformação forçada em lobisomem.`);
    }
    if (!same(before, state)) { characters.set(characterId, state); save(); }
  }

  const bound = new Map(); // actorId -> characterId visto no último tick
  function tick() {
    // Sem o plugin no load order o serviço não age (nem lê aparência, nem grava disco).
    if (disposed || !luaId()) return;
    const players = get(0, 'onlinePlayers') || [];
    for (const actorId of players) {
      try {
        const characterId = getCharacterId(actorId);
        if (!characterId) continue;
        // Ator reaproveitado por outro personagem: esquece o que foi publicado para ele.
        const rebound = bound.get(actorId) !== characterId;
        if (rebound) { bound.set(actorId, characterId); published.delete(actorId); }
        if (characters.has(characterId)) refresh(actorId, characterId);
        // Quem nunca bebeu: só limpa a penalidade que o personagem anterior deste actorId possa ter deixado.
        else if (rebound) publishMax(actorId, core.emptyState(), now());
      } catch (e) { log.warn?.('[lua-psicodelica] tick:', String(e)); }
    }
    for (const actorId of [...bound.keys()]) if (!players.includes(actorId)) { bound.delete(actorId); published.delete(actorId); }
  }

  load();
  mp.makeProperty(MAX_PROP, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: client.owner, updateNeighbor: '' });
  // Encadeado como o survival-service.js (_installEatHook): nunca devolve false, para não cortar os efeitos do item.
  const previousEat = mp.onEatItem;
  mp.onEatItem = (actorId, baseId) => {
    try { onEat(actorId, baseId); } catch (e) { log.error?.('[lua-psicodelica] Falha ao processar consumo:', String(e)); }
    return typeof previousEat === 'function' ? previousEat(actorId, baseId) : undefined;
  };
  const timer = interval ? setInterval(tick, 1000) : null; timer?.unref?.();

  const api = { characters, tick, onEat, refresh, luaId, dispose() {
    if (disposed) return;
    disposed = true; if (timer) clearInterval(timer);
    mp.onEatItem = previousEat;
    if (mp.__aetheriusLuaPsicodelica === api) delete mp.__aetheriusLuaPsicodelica;
  } };
  mp.__aetheriusLuaPsicodelica = api;
  log.info?.(`[lua-psicodelica] Ativo: item ${luaId() ? '0x' + luaId().toString(16) : `(${PLUGIN} não carregado)`}.`);
  return api;
}

module.exports = { install, raceGroup, eyeFor, EYES, MAX_PROP, PLUGIN, ITEM_LOCAL };
