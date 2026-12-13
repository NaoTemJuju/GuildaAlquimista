import * as path from "path";
import * as fs from "fs";
import * as zlib from "zlib";
import type { UiServerRouter } from "../../vendor/aetherius-ui-core/sdk/server/router";
import type { CharacterRef } from "./aetheriusClassStore";

interface ResearchEffectOutcome {
  ok: boolean;
  code?: string;
  outcome?: "revealed" | "fail" | "incomprehensible";
  revealedEffect?: { effectKey: string; name: string; tier?: number } | null;
  bonusTier?: boolean;
  message?: string;
}

interface AlchemyModuleExports {
  createAlchemyService(deps: Record<string, unknown>): unknown;
  loadDefaultAlchemyConfig(customPath?: string | null): Record<string, any>;
  registerAlchemyUiHandlers(router: unknown, service: unknown, opts?: { moduleId?: string }): unknown;
  composeAlchemyProfessionGrants(rank: string, config: Record<string, unknown>): Array<{ kind: string; definition: { stableFormKey: string }; source: Record<string, unknown> }>;
  normalizeFormKey(key: string): string;
  normalizeRankId(rank: string): string;
  buildEffectTierMap(config: Record<string, unknown>): Map<string, number>;
  getEffectTier(effectKey: string, map: Map<string, number>): number;
  resolveResearchOutcome(input: Record<string, unknown>): ResearchEffectOutcome;
  formatManuscriptText(input: Record<string, unknown>): string;
  formatCompendiumText(input: Record<string, unknown>): string;
}

interface ParsedEffectMeta {
  effectId: string;
  effectKey: string;
  name: string;
  baseCost: number;
  hostile: boolean;
  keywords: string[];
  powerAffectsMagnitude: boolean;
  powerAffectsDuration: boolean;
  noMagnitude: boolean;
  noDuration: boolean;
}

interface ParsedIngredientMeta {
  definitionId: string;
  stableFormKey: string;
  baseId: number;
  name: string;
  effects: Array<ParsedEffectMeta & { magnitude: number; duration: number; area: number; known: boolean }>;
}

const SKILL_BY_RANK: Record<string, number> = {
  none: 15,
  novice: 20,
  apprentice: 40,
  adept: 60,
  specialist: 80,
  expert: 80,
  master: 100,
};

// Mapeamento de efeito principal -> ALCH padrão do Skyrim/Apothecary para entrega física (Awesome Potions).
const POTION_BY_PRIMARY_EFFECT: Record<string, string> = {
  "Skyrim.esm|03EB15": "Skyrim.esm|03EAE3", // Restore Health
  "Skyrim.esm|03EB17": "Skyrim.esm|03EAE4", // Restore Magicka
  "Skyrim.esm|03EB16": "Skyrim.esm|03EAE8", // Restore Stamina
  "Skyrim.esm|03EB18": "Skyrim.esm|0398F4", // Regenerate Health
  "Skyrim.esm|03EB19": "Skyrim.esm|0398FD", // Regenerate Magicka
  "Skyrim.esm|03EB1A": "Skyrim.esm|039903", // Regenerate Stamina
  "Skyrim.esm|03EB42": "Skyrim.esm|065A66", // Damage Health
  "Skyrim.esm|03A2B6": "Skyrim.esm|073F3B", // Damage Magicka
  "Skyrim.esm|03A2C6": "Skyrim.esm|073F43", // Damage Stamina
  "Skyrim.esm|073F30": "Skyrim.esm|073F94", // Paralysis
  "Skyrim.esm|03EB3D": "Skyrim.esm|03EB41", // Invisibility
  "Skyrim.esm|039E51": "Skyrim.esm|039E55", // Resist Magic
  "Skyrim.esm|0AE722": "Skyrim.esm|0AE723", // Cure Disease
  "Skyrim.esm|03AC2D": "Skyrim.esm|03AC31", // Waterbreathing
  // Efeitos Tier 5 sem ALCH direto no Apothecary -> frascos Extreme temáticos
  "Skyrim.esm|0D6947": "Skyrim.esm|039971", // Fortalecer Persuasão -> PotionFortifySkill01
  "ccbgssse037-curios.esl|000803": "Skyrim.esm|03EB41", // Visão Noturna -> PotionInvisibiltyExtreme
  "ccbgssse037-curios.esl|000812": "Skyrim.esm|039E55", // Absorção de Feitiços -> PotionResistMagicka100
  "ccbgssse037-curios.esl|000846": "Skyrim.esm|0FF9FC", // Luz -> PotionFortifyMagickaExtreme
};
const FALLBACK_POTION_KEY = "Skyrim.esm|03EAE3";
const FALLBACK_POISON_KEY = "Skyrim.esm|065A66";

interface CraftedPotionEffectSpec {
  effectKey: string;
  effectId?: string;
  name?: string;
  magnitude: number;
  duration: number;
  area?: number;
  removed?: boolean;
}

interface CraftedAlchemyRecord {
  name: string;
  poison: boolean;
  mastery?: boolean;
  toxicityMultiplier?: number;
  effects: CraftedPotionEffectSpec[];
}

const CRAFTED_SPECS_FILE = path.resolve(process.cwd(), "world-alchemy-specs.json");
const LEARNED_EFFECTS_FILE = path.resolve(process.cwd(), "world-alchemy-learned.json");
const RESEARCH_STATE_FILE = path.resolve(process.cwd(), "world-alchemy-research.json");
const MANUSCRIPTS_FILE = path.resolve(process.cwd(), "world-alchemy-manuscripts.json");
const TOXICITY_STATE_FILE = path.resolve(process.cwd(), "world-alchemy-toxicity.json");

const TOXICITY_BY_TIER: Record<number, number> = { 1: 10, 2: 20, 3: 25, 4: 32, 5: 50 };
const TOXICITY_LEVEL_BY_TIER: Record<number, string> = {
  1: "Leve",
  2: "Moderada",
  3: "Alta",
  4: "Severa",
  5: "Extrema",
};
const TOXICITY_MAX = 100;
const TOXICITY_DECAY_MS = 15_000;

function stageOfToxicity(value: number): number {
  if (value >= 90) return 5;
  if (value >= 66) return 4;
  if (value >= 41) return 3;
  if (value >= 21) return 2;
  return 1;
}

let activeStableKeyResolver: ((baseId: number) => string | null) | null = null;
let activeEffectTierResolver: ((effectKey: string) => number) | null = null;

function resolveStableStoreKey(baseId: number, name: string): { stableKey: string | null; legacyKey: string } {
  const cleanName = String(name || "").slice(0, 120);
  const legacyKey = `${baseId}:${cleanName}`;
  const sk = activeStableKeyResolver ? activeStableKeyResolver(baseId) : null;
  return {
    stableKey: sk ? `${sk}:${cleanName}` : null,
    legacyKey,
  };
}

function getManuscriptsStore(): Map<string, string> {
  const g = globalThis as {
    aetheriusAlchemyManuscripts?: Map<string, string>;
    aetheriusAlchemyManuscriptsLoaded?: boolean;
    aetheriusGetAlchemyManuscriptText?: (baseId: number, name: string) => string | undefined;
    aetheriusGetAlchemyManuscriptDescription?: (baseId: number, name: string) => string | undefined;
  };
  if (!g.aetheriusAlchemyManuscripts) {
    g.aetheriusAlchemyManuscripts = new Map<string, string>();
  }
  if (!g.aetheriusAlchemyManuscriptsLoaded) {
    g.aetheriusAlchemyManuscriptsLoaded = true;
    try {
      if (fs.existsSync(MANUSCRIPTS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(MANUSCRIPTS_FILE, "utf8")) as Record<string, string>;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === "string") g.aetheriusAlchemyManuscripts.set(k, v);
          }
        }
      }
    } catch (err) {
      console.warn("[AetheriusAlchemyUI] Falha ao carregar world-alchemy-manuscripts.json:", (err as Error)?.message || err);
    }
  }
  if (!g.aetheriusGetAlchemyManuscriptText) {
    g.aetheriusGetAlchemyManuscriptText = (baseId: number, name: string) => {
      const { stableKey, legacyKey } = resolveStableStoreKey(baseId, name);
      if (stableKey && g.aetheriusAlchemyManuscripts?.has(stableKey)) {
        return g.aetheriusAlchemyManuscripts.get(stableKey);
      }
      return g.aetheriusAlchemyManuscripts?.get(legacyKey);
    };
  }
  if (!g.aetheriusGetAlchemyManuscriptDescription) {
    g.aetheriusGetAlchemyManuscriptDescription = (baseId: number, name: string) => {
      const text = g.aetheriusGetAlchemyManuscriptText?.(baseId, name);
      if (!text) return undefined;
      const authorMatch = /^(?:Autor|Pesquisador):\s*(.+)$/m.exec(text) || /Compilado por <b>([^<]+)<\/b>/i.exec(text) || /Pesquisador:\s*<b>([^<]+)<\/b>/i.exec(text);
      const author = authorMatch?.[1]?.trim();
      const isCompendium = /^COMPÊNDIO|COMPÊNDIO DE PESQUISA ALQUÍMICA/m.test(text);
      if (author) {
        return isCompendium
          ? `Compêndio de pesquisa alquímica compilado por ${author}.`
          : `Manuscrito alquímico transcrito por ${author}.`;
      }
      return isCompendium
        ? "Compêndio de pesquisa alquímica."
        : "Manuscrito de pesquisa alquímica.";
    };
  }
  return g.aetheriusAlchemyManuscripts;
}

function saveManuscriptText(baseId: number, title: string, text: string): void {
  const store = getManuscriptsStore();
  const { stableKey, legacyKey } = resolveStableStoreKey(baseId, title);
  const targetKey = stableKey || legacyKey;
  store.set(targetKey, text);
  if (stableKey && store.has(legacyKey)) store.delete(legacyKey);
  try {
    const obj: Record<string, string> = {};
    for (const [k, v] of store.entries()) obj[k] = v;
    fs.writeFileSync(MANUSCRIPTS_FILE, JSON.stringify(obj), "utf8");
  } catch (err) {
    console.warn("[AetheriusAlchemyUI] Falha ao salvar world-alchemy-manuscripts.json:", (err as Error)?.message || err);
  }
}

function getCraftedSpecsStore(): Map<string, CraftedAlchemyRecord> {
  const g = globalThis as {
    aetheriusAlchemyCraftedSpecs?: Map<string, CraftedAlchemyRecord>;
    aetheriusAlchemySpecsLoaded?: boolean;
    aetheriusGetCraftedAlchemySpec?: (baseId: number, name: string) => CraftedAlchemyRecord | undefined;
    aetheriusGetCraftedAlchemySpecByKey?: (stableFormKey: string, name: string) => CraftedAlchemyRecord | undefined;
    aetheriusFormatCraftedAlchemyDescription?: (spec: CraftedAlchemyRecord | null | undefined) => string;
  };
  if (!g.aetheriusAlchemyCraftedSpecs) {
    g.aetheriusAlchemyCraftedSpecs = new Map<string, CraftedAlchemyRecord>();
  }
  if (!g.aetheriusAlchemySpecsLoaded) {
    g.aetheriusAlchemySpecsLoaded = true;
    try {
      if (fs.existsSync(CRAFTED_SPECS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(CRAFTED_SPECS_FILE, "utf8")) as Record<string, CraftedAlchemyRecord>;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            if (v && Array.isArray(v.effects)) g.aetheriusAlchemyCraftedSpecs.set(k, v);
          }
        }
      }
    } catch (err) {
      console.warn("[AetheriusAlchemyUI] Falha ao carregar world-alchemy-specs.json:", (err as Error)?.message || err);
    }
  }
  if (!g.aetheriusGetCraftedAlchemySpecByKey) {
    g.aetheriusGetCraftedAlchemySpecByKey = (stableFormKey: string, name: string) => {
      const cleanKey = String(stableFormKey || "").trim();
      const cleanName = String(name || "").slice(0, 120);
      if (!cleanKey) return undefined;
      return g.aetheriusAlchemyCraftedSpecs?.get(`${cleanKey}:${cleanName}`);
    };
  }
  if (!g.aetheriusGetCraftedAlchemySpec) {
    g.aetheriusGetCraftedAlchemySpec = (baseId: number, name: string) => {
      const { stableKey, legacyKey } = resolveStableStoreKey(baseId, name);
      if (stableKey && g.aetheriusAlchemyCraftedSpecs?.has(stableKey)) {
        return g.aetheriusAlchemyCraftedSpecs.get(stableKey);
      }
      return g.aetheriusAlchemyCraftedSpecs?.get(legacyKey);
    };
  }
  if (!g.aetheriusFormatCraftedAlchemyDescription) {
    g.aetheriusFormatCraftedAlchemyDescription = (spec: CraftedAlchemyRecord | null | undefined) => {
      const list = (spec?.effects || []).filter((e) => !e.removed);
      if (list.length === 0) return "";
      const baseDesc = list
        .map((e) => {
          const mag = Number(e.magnitude || 0);
          const magText = mag > 0 ? (Number.isInteger(mag) ? String(mag) : mag.toFixed(1).replace(/\.0$/, "")) : "";
          const dur = Math.round(Number(e.duration || 0));
          const parts = [
            magText ? `${magText} pts` : "",
            dur > 0 ? `durante ${dur} s` : "",
          ].filter(Boolean);
          return `${e.name || "Efeito"}${parts.length ? ` (${parts.join(" ")})` : ""}`;
        })
        .join(" · ");
      const segments = [baseDesc];
      if (!spec?.poison) {
        let maxTier = 1;
        if (activeEffectTierResolver) {
          for (const e of list) {
            if (!e.effectKey) continue;
            const tier = Math.max(1, Math.min(5, Math.round(Number(activeEffectTierResolver(e.effectKey)) || 1)));
            if (tier > maxTier) maxTier = tier;
          }
        }
        segments.push(`Toxicidade: ${TOXICITY_LEVEL_BY_TIER[maxTier] || "Leve"}`);
      }
      if (spec?.mastery) {
        segments.push("Perfeita (-10% toxicidade)");
      }
      return segments.join(" · ");
    };
  }
  return g.aetheriusAlchemyCraftedSpecs;
}

function saveCraftedSpec(baseId: number, productName: string, spec: CraftedAlchemyRecord): void {
  const store = getCraftedSpecsStore();
  const { stableKey, legacyKey } = resolveStableStoreKey(baseId, productName);
  const targetKey = stableKey || legacyKey;
  store.set(targetKey, spec);
  if (stableKey && store.has(legacyKey)) store.delete(legacyKey);
  try {
    const obj: Record<string, CraftedAlchemyRecord> = {};
    for (const [k, v] of store.entries()) obj[k] = v;
    fs.writeFileSync(CRAFTED_SPECS_FILE, JSON.stringify(obj), "utf8");
  } catch (err) {
    console.warn("[AetheriusAlchemyUI] Falha ao salvar world-alchemy-specs.json:", (err as Error)?.message || err);
  }
}

interface AlchCatalogEntry {
  baseId: number;
  desc: string;
  isPoison: boolean;
  effects: Array<{ effectKey: string; magnitude: number; duration: number; area: number }>;
}

function stableKeyToParts(stableKey: string): { plugin: string; localFormId: number } | null {
  const [plugin, hex] = String(stableKey || "").split("|");
  const localFormId = parseInt(hex, 16);
  if (!plugin || !Number.isFinite(localFormId) || localFormId <= 0) return null;
  return { plugin, localFormId };
}

function resolveAlchemyPackage(): { mod: AlchemyModuleExports; root: string } | null {
  const candidates = [
    process.env.AETHERIUS_ALCHEMY_MODULE_PATH,
    path.resolve(__dirname, "../gameplay/alchemy/src/index.cjs"),
    path.resolve(process.cwd(), "gameplay/alchemy/src/index.cjs"),
    path.resolve(__dirname, "../../gameplay/alchemy/src/index.cjs"),
  ].filter((p): p is string => Boolean(p));

  for (const entry of candidates) {
    if (!fs.existsSync(entry)) continue;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require(entry) as AlchemyModuleExports;
    return { mod, root: path.resolve(path.dirname(entry), "..") };
  }
  return null;
}

function stableKeyToSkyMpDesc(stableKey: string): string {
  const [plugin, hex] = stableKey.split("|");
  const num = parseInt(hex, 16);
  if (!plugin || !Number.isFinite(num)) return stableKey;
  return `${num.toString(16)}:${plugin}`;
}

function readUtf8Field(buf: Buffer | undefined, fallback: string): string {
  if (buf && buf.length > 0) {
    const nul = buf.indexOf(0);
    const slice = nul >= 0 ? buf.subarray(0, nul) : buf;
    if (slice.length > 0) {
      let text = "";
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(slice);
      } catch {
        text = new TextDecoder("windows-1252").decode(slice);
      }
      const trimmed = text.trim().slice(0, 180);
      if (trimmed) return trimmed;
    }
  }
  return fallback;
}

export function registerAlchemyUiSystem(
  router: UiServerRouter,
  host: Record<string, any> | null,
  characterOf: (actorId: number) => CharacterRef | null,
): { onDisconnect(actorId: number): void; onGamemodeLoaded(): void } {
  const pkg = resolveAlchemyPackage();
  if (!pkg) {
    console.warn("[AetheriusAlchemyUI] Módulo GuildaAlquimista/server/src/index.cjs não encontrado; handlers de alquimia não registrados.");
    return { onDisconnect: () => {}, onGamemodeLoaded: () => {} };
  }
  getCraftedSpecsStore();
  getManuscriptsStore();

  const { mod, root } = pkg;
  const configPath = process.env.AETHERIUS_ALCHEMY_CONFIG_PATH
    ? path.resolve(process.env.AETHERIUS_ALCHEMY_CONFIG_PATH)
    : path.join(root, "config", "alchemy-defaults.json");
  const config = mod.loadDefaultAlchemyConfig(configPath);
  const effectTierMap = mod.buildEffectTierMap(config);
  activeEffectTierResolver = (effectKey: string) => {
    const norm = mod.normalizeFormKey(String(effectKey || ""));
    return norm ? mod.getEffectTier(norm, effectTierMap) : 1;
  };

  const fallbackPotionByKey = new Map<string, string>(
    Object.entries(POTION_BY_PRIMARY_EFFECT).map(([k, v]) => [mod.normalizeFormKey(k), v])
  );

  const mgefCache = new Map<number, ParsedEffectMeta | null>();
  const ingrCache = new Map<number, ParsedIngredientMeta | null>();
  const localStates = new Map<string, { revision: number; crafts: number; xp: number }>();
  const learnedEffectsByChar = new Map<string, Set<string>>();

  interface ResearchJobState {
    ingredientDefId: string;
    ingredientName: string;
    ingBaseId: number;
    solventId: number;
    mode: "basic" | "advanced";
    startedAt: number;
    endsAt: number;
  }
  interface ResearchHistoryEntry {
    at: number;
    mode: "basic" | "advanced";
    ingredientDefId: string;
    ingredientName: string;
    outcome: "revealed" | "fail" | "incomprehensible";
    effectName?: string;
    bonusTier?: boolean;
    xpAwarded?: number;
    message: string;
  }
  interface PendingResearchRefund {
    ingBaseId: number;
    solventId: number;
    ingredientName: string;
  }
  interface CharResearchState {
    activeJob: ResearchJobState | null;
    pendingRefund?: PendingResearchRefund | null;
    history: ResearchHistoryEntry[];
  }
  const researchStateByChar = new Map<string, CharResearchState>();
  try {
    if (fs.existsSync(RESEARCH_STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(RESEARCH_STATE_FILE, "utf8")) as Record<string, CharResearchState>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [charId, st] of Object.entries(parsed)) {
          if (st && typeof st === "object") {
            researchStateByChar.set(charId, {
              activeJob: st.activeJob || null,
              pendingRefund: st.pendingRefund || null,
              history: Array.isArray(st.history) ? st.history.slice(0, 20) : [],
            });
          }
        }
      }
    }
  } catch (err) {
    console.warn("[AetheriusAlchemyUI] Falha ao carregar world-alchemy-research.json:", (err as Error)?.message || err);
  }
  function saveResearchStates(): void {
    try {
      const obj: Record<string, CharResearchState> = {};
      for (const [charId, st] of researchStateByChar.entries()) obj[charId] = st;
      fs.writeFileSync(RESEARCH_STATE_FILE, JSON.stringify(obj), "utf8");
    } catch (err) {
      console.warn("[AetheriusAlchemyUI] Falha ao salvar world-alchemy-research.json:", (err as Error)?.message || err);
    }
  }
  function getCharResearch(characterId: string): CharResearchState {
    let st = researchStateByChar.get(characterId);
    if (!st) {
      st = { activeJob: null, pendingRefund: null, history: [] };
      researchStateByChar.set(characterId, st);
    }
    return st;
  }
  try {
    if (fs.existsSync(LEARNED_EFFECTS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LEARNED_EFFECTS_FILE, "utf8")) as Record<string, string[]>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [charId, items] of Object.entries(parsed)) {
          if (Array.isArray(items)) {
            learnedEffectsByChar.set(charId, new Set(items.filter((x): x is string => typeof x === "string")));
          }
        }
      }
    }
  } catch (err) {
    console.warn("[AetheriusAlchemyUI] Falha ao carregar world-alchemy-learned.json:", (err as Error)?.message || err);
  }
  function saveLearnedEffects(): void {
    try {
      const obj: Record<string, string[]> = {};
      for (const [charId, set] of learnedEffectsByChar.entries()) {
        obj[charId] = [...set];
      }
      fs.writeFileSync(LEARNED_EFFECTS_FILE, JSON.stringify(obj), "utf8");
    } catch (err) {
      console.warn("[AetheriusAlchemyUI] Falha ao salvar world-alchemy-learned.json:", (err as Error)?.message || err);
    }
  }
  const ingredientPagesCache = new Map<string, unknown[]>();
  const INGREDIENTS_PAGE_BYTES = 9 * 1024;
  const apothecaryPerkKey = mod.normalizeFormKey(config.forms?.apothecaryScaling?.perk || "Apothecary.esp|0CB06C");

  function keyFromId(formId: number): string | null {
    if (!host || !Number.isSafeInteger(formId) || formId <= 0) return null;
    try {
      const desc = host.getDescFromId(formId);
      return desc ? mod.normalizeFormKey(String(desc)) : null;
    } catch {
      return null;
    }
  }
  activeStableKeyResolver = keyFromId;

  function idFromStableKey(stableKey: string): number {
    if (!host) return 0;
    try {
      const normalized = mod.normalizeFormKey(stableKey);
      return Number(host.getIdFromDesc(stableKeyToSkyMpDesc(normalized))) || 0;
    } catch {
      return 0;
    }
  }

  function readMgef(mgefId: number): ParsedEffectMeta | null {
    if (mgefCache.has(mgefId)) return mgefCache.get(mgefId) ?? null;
    const lookup = host?.lookupEspmRecordById?.(mgefId);
    const rec = lookup?.record;
    if (!rec || rec.type !== "MGEF") {
      mgefCache.set(mgefId, null);
      return null;
    }
    const toGlobal = typeof lookup.toGlobalRecordId === "function" ? (id: number) => lookup.toGlobalRecordId(id) : (id: number) => id;
    let fullBuf: Buffer | undefined;
    let dataBuf: Buffer | undefined;
    const keywords: string[] = [];

    for (const f of rec.fields || []) {
      const buf = Buffer.from(f.data);
      if (f.type === "FULL" && !fullBuf) fullBuf = buf;
      else if (f.type === "DATA" && !dataBuf) dataBuf = buf;
      else if (f.type === "KWDA") {
        for (let off = 0; off + 4 <= buf.length; off += 4) {
          const gid = toGlobal(buf.readUInt32LE(off));
          const kKey = keyFromId(gid);
          if (kKey) keywords.push(kKey);
        }
      }
    }

    const flags = dataBuf && dataBuf.length >= 4 ? dataBuf.readUInt32LE(0) : 0;
    const baseCost = dataBuf && dataBuf.length >= 8 ? dataBuf.readFloatLE(4) : 0;
    const effectKey = keyFromId(mgefId);
    if (!effectKey) {
      mgefCache.set(mgefId, null);
      return null;
    }

    const meta: ParsedEffectMeta = {
      effectId: `eff:${effectKey}`,
      effectKey,
      name: readUtf8Field(fullBuf, rec.editorId || effectKey),
      baseCost: Number.isFinite(baseCost) ? baseCost : 0,
      hostile: Boolean((flags & 0x00000001) || (flags & 0x00000004)),
      noDuration: Boolean(flags & 0x00000200),
      noMagnitude: Boolean(flags & 0x00000400),
      powerAffectsMagnitude: Boolean(flags & 0x00200000),
      powerAffectsDuration: Boolean(flags & 0x00400000),
      keywords,
    };
    mgefCache.set(mgefId, meta);
    return meta;
  }

  function readIngredient(baseId: number, characterId?: string): ParsedIngredientMeta | null {
    let baseMeta = ingrCache.get(baseId);
    if (baseMeta === undefined) {
      const lookup = host?.lookupEspmRecordById?.(baseId);
      const rec = lookup?.record;
      if (!rec || rec.type !== "INGR") {
        ingrCache.set(baseId, null);
        return null;
      }
      const toGlobal = typeof lookup.toGlobalRecordId === "function" ? (id: number) => lookup.toGlobalRecordId(id) : (id: number) => id;
      const stableFormKey = keyFromId(baseId);
      if (!stableFormKey) {
        ingrCache.set(baseId, null);
        return null;
      }

      let fullBuf: Buffer | undefined;
      const effects: ParsedIngredientMeta["effects"] = [];
      let pendingEffect: ParsedEffectMeta | null = null;

      for (const f of rec.fields || []) {
        const buf = Buffer.from(f.data);
        if (f.type === "FULL" && !fullBuf) {
          fullBuf = buf;
        } else if (f.type === "EFID" && buf.length >= 4) {
          const mgefGlobalId = toGlobal(buf.readUInt32LE(0));
          pendingEffect = readMgef(mgefGlobalId);
        } else if (f.type === "EFIT" && buf.length >= 12 && pendingEffect) {
          const magnitude = buf.readFloatLE(0);
          const area = buf.readUInt32LE(4);
          const duration = buf.readUInt32LE(8);
          effects.push({
            ...pendingEffect,
            magnitude: Number.isFinite(magnitude) ? magnitude : 0,
            area,
            duration,
            known: true,
          });
          pendingEffect = null;
        }
      }

      baseMeta = {
        definitionId: stableFormKey,
        stableFormKey,
        baseId,
        name: readUtf8Field(fullBuf, rec.editorId || stableFormKey),
        effects,
      };
      ingrCache.set(baseId, baseMeta);
    }
    if (!baseMeta) return null;
    const learned = characterId ? learnedEffectsByChar.get(characterId) : undefined;
    return {
      ...baseMeta,
      effects: baseMeta.effects.map((eff) => ({
        ...eff,
        known: Boolean(learned?.has(`${baseMeta!.stableFormKey}|${eff.effectKey}`)),
      })),
    };
  }

  function scanLoadOrderRecords(sigFilter: string, onOwnRecord: (plugin: string, desc: string, baseId: number) => void): void {
    const settings = host?.getServerSettings?.() || {};
    const loadOrder: string[] = Array.isArray(settings.loadOrder) ? settings.loadOrder : [];
    const dataDir = path.resolve(process.cwd(), typeof settings.dataDir === "string" ? settings.dataDir : "./data");

    for (const plugin of loadOrder) {
      if (typeof plugin !== "string" || !plugin) continue;
      const pluginPath = path.join(dataDir, plugin);
      if (!fs.existsSync(pluginPath)) continue;

      let buf: Buffer;
      try {
        buf = fs.readFileSync(pluginPath);
      } catch {
        continue;
      }

      let isLight = plugin.toLowerCase().endsWith(".esl");
      let masterCount = 0;

      const scanRange = (start: number, end: number) => {
        let off = start;
        while (off + 24 <= end) {
          const sig = buf.toString("ascii", off, off + 4);
          const size = buf.readUInt32LE(off + 4);
          if (sig === "GRUP") {
            const grupEnd = Math.min(end, off + Math.max(24, size));
            scanRange(off + 24, grupEnd);
            off = grupEnd;
            continue;
          }
          const flags = buf.readUInt32LE(off + 8);
          const rawFormId = buf.readUInt32LE(off + 12);
          const nextOff = Math.min(end, off + 24 + size);

          if (sig === "TES4") {
            if ((flags & 0x0200) !== 0) isLight = true;
            let payload = buf.subarray(off + 24, nextOff);
            if ((flags & 0x00040000) !== 0 && payload.length > 4) {
              try {
                payload = zlib.inflateSync(payload.subarray(4));
              } catch {
                payload = Buffer.alloc(0);
              }
            }
            let sOff = 0;
            while (sOff + 6 <= payload.length) {
              const sType = payload.toString("ascii", sOff, sOff + 4);
              let sLen = payload.readUInt16LE(sOff + 4);
              sOff += 6;
              if (sType === "XXXX" && sLen === 4 && sOff + 4 <= payload.length) {
                sLen = payload.readUInt32LE(sOff);
                sOff += 4;
                continue;
              }
              if (sType === "MAST") masterCount += 1;
              sOff += sLen;
            }
          } else if (sig === sigFilter) {
            const modIdx = (rawFormId >>> 24) & 0xff;
            if (modIdx >= masterCount) {
              const localId = isLight ? (rawFormId & 0xfff) : (rawFormId & 0xffffff);
              const desc = `${localId.toString(16)}:${plugin}`;
              const baseId = Number(host?.getIdFromDesc?.(desc)) || 0;
              if (baseId > 0) onOwnRecord(plugin, desc, baseId);
            }
          }
          off = nextOff;
        }
      };

      try {
        scanRange(0, buf.length);
      } catch (err) {
        console.warn(`[AetheriusAlchemyUI] Falha ao escanear ${plugin}:`, (err as Error)?.message || err);
      }
    }
  }

  function stateFor(characterId: string) {
    let st = localStates.get(characterId);
    if (!st) {
      st = { revision: 0, crafts: 0, xp: 0 };
      localStates.set(characterId, st);
    }
    return st;
  }

  let cachedAlchCatalog: AlchCatalogEntry[] | null = null;

  function getAlchCatalog(): AlchCatalogEntry[] {
    if (cachedAlchCatalog) return cachedAlchCatalog;
    const byId = new Map<number, AlchCatalogEntry>();
    scanLoadOrderRecords("ALCH", (_plugin, desc, baseId) => {
      const lookup = host?.lookupEspmRecordById?.(baseId);
      const rec = lookup?.record;
      if (!rec || rec.type !== "ALCH") return;
      const toGlobal = typeof lookup.toGlobalRecordId === "function" ? (id: number) => lookup.toGlobalRecordId(id) : (id: number) => id;
      let isFood = false;
      let isPoison = false;
      const effects: AlchCatalogEntry["effects"] = [];
      let pendingEffectKey: string | null = null;

      for (const f of rec.fields || []) {
        const buf = Buffer.from(f.data);
        if (f.type === "ENIT" && buf.length >= 8) {
          const flags = buf.readUInt32LE(4);
          isFood = (flags & 0x00000002) !== 0;
          isPoison = (flags & 0x00020000) !== 0;
        } else if (f.type === "EFID" && buf.length >= 4) {
          pendingEffectKey = keyFromId(toGlobal(buf.readUInt32LE(0)));
        } else if (f.type === "EFIT" && buf.length >= 12 && pendingEffectKey) {
          effects.push({
            effectKey: pendingEffectKey,
            magnitude: buf.readFloatLE(0),
            area: buf.readUInt32LE(4),
            duration: buf.readUInt32LE(8),
          });
          pendingEffectKey = null;
        }
      }

      if (!isFood && effects.length > 0) {
        byId.set(baseId, { baseId, desc: host.getDescFromId(baseId) || desc, isPoison, effects });
      }
    });
    cachedAlchCatalog = [...byId.values()];
    return cachedAlchCatalog;
  }

  function resolveBestOutputAlch(product: {
    poison?: boolean;
    effects?: CraftedPotionEffectSpec[];
  }): { baseId: number; desc: string } | null {
    const poison = Boolean(product?.poison);
    const prodEffects = Array.isArray(product?.effects) ? product.effects : [];
    const primary = prodEffects.reduce<CraftedPotionEffectSpec | null>((best, curr) => {
      if (!best) return curr;
      const bestScore = Math.max(1, Number(best.magnitude) || 0) * Math.max(1, (Number(best.duration) || 0) / 10);
      const currScore = Math.max(1, Number(curr.magnitude) || 0) * Math.max(1, (Number(curr.duration) || 0) / 10);
      return currScore > bestScore ? curr : best;
    }, null);

    const primaryKey = primary?.effectKey ? mod.normalizeFormKey(primary.effectKey) : null;
    const prodKeys = new Set(prodEffects.map(e => mod.normalizeFormKey(e.effectKey)));
    const catalog = getAlchCatalog().filter(entry => entry.isPoison === poison);

    let bestEntry: AlchCatalogEntry | null = null;
    let bestScore = Infinity;

    for (const candidate of catalog) {
      const hasPrimary = primaryKey ? candidate.effects.some(e => e.effectKey === primaryKey) : false;
      const overlap = candidate.effects.filter(e => prodKeys.has(e.effectKey)).length;
      if (!hasPrimary && overlap === 0) continue;

      let penalty = hasPrimary ? 0 : 50;
      penalty += Math.abs(candidate.effects.length - prodEffects.length) * 2.5;
      penalty -= overlap * 1.5;

      for (const pe of prodEffects) {
        const key = mod.normalizeFormKey(pe.effectKey);
        const ce = candidate.effects.find(x => x.effectKey === key);
        if (!ce) continue;
        const magDiff = Math.abs(ce.magnitude - Number(pe.magnitude || 0)) / Math.max(1, Number(pe.magnitude || 0));
        const durDiff = Math.abs(ce.duration - Number(pe.duration || 0)) / Math.max(1, Number(pe.duration || 0));
        penalty += magDiff * 3 + durDiff * 1.5;
      }

      if (penalty < bestScore) {
        bestScore = penalty;
        bestEntry = candidate;
      }
    }

    if (bestEntry) return { baseId: bestEntry.baseId, desc: bestEntry.desc };

    const candidates = [
      primaryKey ? (fallbackPotionByKey.get(primaryKey) || POTION_BY_PRIMARY_EFFECT[primaryKey]) : undefined,
      poison ? FALLBACK_POISON_KEY : FALLBACK_POTION_KEY,
    ].filter((k): k is string => Boolean(k));

    for (const stableKey of candidates) {
      const id = idFromStableKey(stableKey);
      if (id && host?.lookupEspmRecordById?.(id)?.record?.type === "ALCH") {
        return { baseId: id, desc: stableKeyToSkyMpDesc(stableKey) };
      }
    }
    return null;
  }

  function addNamedItemToActorInventory(actorId: number, baseId: number, count: number, customName: string): void {
    const inv = host?.get?.(actorId, "inventory");
    const entries: Array<Record<string, unknown>> = Array.isArray(inv?.entries)
      ? inv.entries.map((e: Record<string, unknown>) => ({ ...e }))
      : [];
    const normalizedName = customName ? customName.slice(0, 120) : undefined;
    const existing = entries.find((e) =>
      Number(e.baseId) === baseId &&
      (normalizedName ? e.name === normalizedName : !e.name) &&
      !e.worn && !e.wornLeft && !e.enchantmentId && !e.poisonId
    );
    if (existing) {
      existing.count = Number(existing.count || 0) + count;
    } else {
      entries.push(normalizedName ? { baseId, count, name: normalizedName } : { baseId, count });
    }
    host?.set?.(actorId, "inventory", { entries });
  }

  async function removeFromActor(actorId: number, characterId: string, baseId: number, count: number, reason: string, opId: string) {
    if (!host || count <= 0) return;
    const ledger = (globalThis as {
      aetheriusInventoryLedger?: {
        removeFromActor(a: number, c: string, b: number, n: number, r: string, m: string, k?: string): Promise<unknown>;
      };
    }).aetheriusInventoryLedger;
    if (ledger && characterId) {
      await ledger.removeFromActor(actorId, characterId, baseId, count, reason, "alchemy", opId);
      return;
    }
    host.callPapyrusFunction(
      "method",
      "ObjectReference",
      "RemoveItem",
      { type: "form", desc: host.getDescFromId(actorId) },
      [{ type: "espm", desc: host.getDescFromId(baseId) }, count, true, null],
    );
  }

  function enrichContext(ctx: any) {
    const ref = characterOf(ctx.actorId);
    return {
      ...ctx,
      characterId: ref?.characterId || `actor:${ctx.actorId}`,
      characterName: ref?.name || "",
    };
  }

  const professionPort = {
    async getCareer(ctx: any) {
      const bridge = (globalThis as any).aetheriusProfessionsBridge;
      if (bridge && typeof bridge.getServerSnapshot === "function") {
        try {
          const snap = await bridge.getServerSnapshot(ctx);
          if (snap?.ok && snap.snapshot?.selectedProfession === "alchemist") {
            return {
              professionId: "alchemist",
              rank: snap.snapshot.rank || "novice",
              revision: Number(snap.snapshot.revision || 0),
              vigor: snap.snapshot.vigor || null,
            };
          }
          if (snap?.ok) {
            return {
              professionId: snap.snapshot?.selectedProfession || null,
              rank: snap.snapshot?.rank || "none",
              revision: Number(snap.snapshot?.revision || 0),
              vigor: snap.snapshot?.vigor || null,
            };
          }
        } catch {
          /* ponte de profissões temporariamente indisponível */
        }
      }
      const st = stateFor(ctx.characterId);
      return {
        professionId: null,
        rank: "none",
        revision: st.revision,
        vigor: { current: 100, max: 100 },
      };
    },
    async authorizeActivity(ctx: any, req?: { vigorCost?: number; requiredRank?: string }) {
      const bridge = (globalThis as any).aetheriusProfessionsBridge;
      if (!bridge || typeof bridge.getServerSnapshot !== "function") {
        return { allowed: false, reason: "PROFESSIONS_NOT_READY" };
      }
      try {
        const snap = await bridge.getServerSnapshot(ctx);
        if (!snap?.ok || !snap.snapshot) {
          return { allowed: false, reason: "PROFESSIONS_NOT_READY" };
        }
        if (snap.snapshot.selectedProfession !== "alchemist") {
          return { allowed: false, reason: "CAREER_REQUIRED" };
        }
        if (snap.snapshot.careerStatus && snap.snapshot.careerStatus !== "active") {
          return { allowed: false, reason: "CAREER_NOT_ACTIVE" };
        }
        const curVigor = Number(snap.snapshot.vigor?.current ?? 100);
        const needVigor = Math.max(0, Number(req?.vigorCost ?? 0));
        if (needVigor > 0 && curVigor < needVigor) {
          return { allowed: false, reason: "INSUFFICIENT_VIGOR" };
        }
      } catch {
        return { allowed: false, reason: "PROFESSIONS_NOT_READY" };
      }
      return { allowed: true, reason: null as string | null };
    },
    async settleActivity(ctx: any, { terminal, expectedXp, requiredRank, operationId }: { terminal: string; expectedXp?: number; requiredRank?: string; operationId?: string }) {
      if (terminal === "committed") {
        const st = stateFor(ctx.characterId);
        st.revision += 1;
        st.crafts += 1;
        if (Number.isFinite(Number(expectedXp)) && Number(expectedXp) > 0) {
          st.xp = Math.round(((st.xp || 0) + Number(expectedXp)) * 10) / 10;
        }
        if (ctx?.actorId) {
          const bridge = (globalThis as any).aetheriusProfessionsBridge;
          if (bridge && typeof bridge.settleExternalCraft === "function") {
            const govRank = requiredRank === "specialist" ? "expert" : (requiredRank || "novice");
            try {
              await bridge.settleExternalCraft(ctx.actorId, {
                professionId: "alchemist",
                requiredRank: govRank,
                operationId: operationId || `alch:${ctx.characterId}:${Date.now()}`,
              });
            } catch (err) {
              console.warn("[AetheriusAlchemyUI] Falha ao registrar settleExternalCraft no governador:", (err as Error)?.message || err);
            }
          }
        }
      }
    },
  };

  const emptyBottleKey = mod.normalizeFormKey(config.forms?.emptyBottle || "Alchemy Requires Bottles Redux.esp|000800");
  const dregsKey = mod.normalizeFormKey(config.forms?.dregsItem || "GuildAlchemy.esp|00080D");
  const crystallizedBottleKey = mod.normalizeFormKey(config.forms?.crystallizedBottle || "GuildAlchemy.esp|00080E");
  const portableKitKey = mod.normalizeFormKey(config.forms?.portableKit || "GuildAlchemy.esp|00080F");
  const whiteHoneyKey = mod.normalizeFormKey(config.forms?.whiteHoney || "GuildAlchemy.esp|000811");
  const psychedelicMoonKey = mod.normalizeFormKey(config.forms?.psychedelicMoon || "GuildAlchemy.esp|00081E");
  const psychedelicMoonCrystalKey = mod.normalizeFormKey(config.forms?.psychedelicMoonCrystallized || "GuildAlchemy.esp|000831");
  const psychedelicMoonReqKey = mod.normalizeFormKey(config.forms?.psychedelicMoonRequirement || "GuildAlchemy.esp|000832");
  const bloodPotionKey = mod.normalizeFormKey(config.forms?.bloodPotion || "Dawnguard.esm|018EF3");
  const TOXICITY_SPELL_KEYS = [
    "GuildAlchemy.esp|000818",
    "GuildAlchemy.esp|000819",
    "GuildAlchemy.esp|00081A",
    "GuildAlchemy.esp|00081B",
  ];
  const portableSessionByChar = new Map<string, boolean>();

  function specsMatch(
    a: CraftedAlchemyRecord,
    bPoison: boolean,
    bEffects: CraftedPotionEffectSpec[],
    bMastery = false,
    bToxMult = 1.0,
  ): boolean {
    if (Boolean(a.poison) !== Boolean(bPoison)) return false;
    if (Boolean(a.mastery) !== Boolean(bMastery)) return false;
    const toxA = Math.round(((typeof a.toxicityMultiplier === "number" && a.toxicityMultiplier > 0) ? a.toxicityMultiplier : 1.0) * 1000);
    const toxB = Math.round(((Number.isFinite(bToxMult) && bToxMult > 0) ? bToxMult : 1.0) * 1000);
    if (toxA !== toxB) return false;
    const listA = (a.effects || []).filter(e => !e.removed);
    const listB = (bEffects || []).filter(e => !e.removed);
    if (listA.length !== listB.length) return false;
    const norm = (list: CraftedPotionEffectSpec[]) =>
      list
        .map(e => `${mod.normalizeFormKey(e.effectKey || "")}:${Math.round((Number(e.magnitude) || 0) * 100)}:${Math.round(Number(e.duration) || 0)}:${Math.round(Number(e.area) || 0)}`)
        .sort();
    const sa = norm(listA);
    const sb = norm(listB);
    return sa.every((v, i) => v === sb[i]);
  }

  function resolveNonCollidingProductName(
    baseId: number,
    desiredName: string,
    poison: boolean,
    effects: CraftedPotionEffectSpec[],
    mastery = false,
    toxMult = 1.0,
  ): string {
    const getSpec = (globalThis as { aetheriusGetCraftedAlchemySpec?: (b: number, n: string) => CraftedAlchemyRecord | undefined }).aetheriusGetCraftedAlchemySpec;
    const baseName = String(desiredName || "Poção Alquímica").slice(0, 120);
    const existing = getSpec?.(baseId, baseName);
    if (!existing || specsMatch(existing, poison, effects, mastery, toxMult)) {
      return baseName;
    }

    const activeEffects = (effects || []).filter(e => !e.removed);
    const primary = activeEffects.find(e => Boolean((e as { hostile?: boolean }).hostile) === poison) || activeEffects[0];
    const mag = primary ? Math.round(Number(primary.magnitude || 0)) : 0;
    const dur = primary ? Math.round(Number(primary.duration || 0)) : 0;
    const statTag = mag > 0 && dur > 0 ? `${mag}/${dur}s` : (mag > 0 ? `${mag}pts` : (dur > 0 ? `${dur}s` : ""));
    if (statTag) {
      const candidate = `${baseName.slice(0, Math.max(20, 118 - statTag.length - 3))} (${statTag})`;
      const hit = getSpec?.(baseId, candidate);
      if (!hit || specsMatch(hit, poison, effects, mastery, toxMult)) {
        return candidate;
      }
    }

    for (let i = 2; i <= 999; i++) {
      const suffix = ` #${i}`;
      const candidate = `${baseName.slice(0, 120 - suffix.length)}${suffix}`;
      const hit = getSpec?.(baseId, candidate);
      if (!hit || specsMatch(hit, poison, effects, mastery, toxMult)) {
        return candidate;
      }
    }
    return baseName;
  }

  const inventoryPort = {
    async getAlchemyInventory(ctx: any) {
      const entries = (host?.get?.(ctx.actorId, "inventory")?.entries || []) as Array<{ baseId: number; count: number }>;
      const countsById = new Map<number, number>();
      for (const entry of entries) {
        if (!entry || !Number.isSafeInteger(entry.baseId) || !Number.isSafeInteger(entry.count) || entry.count <= 0) continue;
        countsById.set(entry.baseId, (countsById.get(entry.baseId) || 0) + entry.count);
      }

      const emptyBottleId = idFromStableKey(emptyBottleKey);
      const bottles = emptyBottleId ? (countsById.get(emptyBottleId) || 0) : 0;
      const crystId = idFromStableKey(crystallizedBottleKey);
      const crystallizedBottles = crystId ? (countsById.get(crystId) || 0) : 0;
      const dregsId = idFromStableKey(dregsKey);
      const dregsCount = dregsId ? (countsById.get(dregsId) || 0) : 0;
      const kitId = idFromStableKey(portableKitKey);
      const hasPortableKit = kitId ? (countsById.get(kitId) || 0) > 0 : false;

      const auxCountsByKey = new Map<string, number>();
      const auxRecipesRaw = Object.values((config.research?.auxiliaryRecipes || {}) as Record<string, { inputs?: Array<{ key?: string; anyOf?: Array<{ key: string }> }>; requiredItem?: { key?: string } }>);
      for (const r of auxRecipesRaw) {
        for (const inp of r?.inputs || []) {
          if (Array.isArray(inp?.anyOf) && inp.anyOf.length > 0) {
            for (const opt of inp.anyOf) {
              if (!opt?.key) continue;
              const nk = mod.normalizeFormKey(opt.key);
              const itemId = idFromStableKey(nk);
              auxCountsByKey.set(nk, itemId ? (countsById.get(itemId) || 0) : 0);
            }
            continue;
          }
          if (!inp?.key) continue;
          const nk = mod.normalizeFormKey(inp.key);
          const itemId = idFromStableKey(nk);
          auxCountsByKey.set(nk, itemId ? (countsById.get(itemId) || 0) : 0);
        }
        if (r?.requiredItem?.key) {
          const nk = mod.normalizeFormKey(r.requiredItem.key);
          const itemId = idFromStableKey(nk);
          auxCountsByKey.set(nk, itemId ? (countsById.get(itemId) || 0) : 0);
        }
      }

      const catalogByDefId = new Map<string, ParsedIngredientMeta>();
      const inventoryByDefId = new Map<string, number>();

      for (const [baseId, count] of countsById.entries()) {
        const ing = readIngredient(baseId, ctx.characterId);
        if (!ing) continue;
        catalogByDefId.set(ing.definitionId, ing);
        inventoryByDefId.set(ing.definitionId, (inventoryByDefId.get(ing.definitionId) || 0) + count);
      }

      const career = await professionPort.getCareer(ctx);
      const alchemySkill = await resolveSkillForCareer(ctx.characterId, career.rank);
      const activePerks: string[] = [];
      if (idFromStableKey(apothecaryPerkKey)) activePerks.push(apothecaryPerkKey);

      const researcherFlag = await isResearcher(ctx);
      return {
        bottles,
        crystallizedBottles,
        dregsCount,
        hasPortableKit,
        isResearcher: researcherFlag,
        portableSession: Boolean(ctx.characterId && portableSessionByChar.get(ctx.characterId)),
        auxCountsByKey,
        alchemySkill,
        fortifyPercent: 0,
        activePerks,
        catalogByDefId,
        inventoryByDefId,
      };
    },

    async commitAlchemy(ctx: any, op: {
      operationId: string;
      costs: Record<string, number>;
      bottleCost: number;
      bottleType?: string;
      dregsOutputCount?: number;
      product: { failed?: boolean; name: string; poison: boolean; outputCount: number; mastery?: boolean; toxicityMultiplier?: number; effects: CraftedPotionEffectSpec[] };
    }) {
      if (!host) throw new Error("Host SkyMP indisponível.");
      const ref = characterOf(ctx.actorId);
      const charId = ref?.characterId || "";

      for (const [defId, count] of Object.entries(op.costs || {})) {
        const baseId = idFromStableKey(defId);
        if (!baseId) throw new Error(`Ingrediente não encontrado na load order: ${defId}`);
        await removeFromActor(ctx.actorId, charId, baseId, Number(count), "alchemy_ingredient", `${op.operationId}:${defId}`);
      }

      if (op.bottleCost > 0) {
        const targetBottleKey = op.bottleType === "crystallized" ? crystallizedBottleKey : emptyBottleKey;
        const bottleId = idFromStableKey(targetBottleKey);
        if (!bottleId) throw new Error(`Frasco ausente na load order: ${targetBottleKey}`);
        await removeFromActor(ctx.actorId, charId, bottleId, Number(op.bottleCost), "alchemy_bottle", `${op.operationId}:bottle`);
      }

      if (op.product?.failed && Number(op.dregsOutputCount || 0) > 0) {
        const dregsId = idFromStableKey(dregsKey);
        if (dregsId) {
          addNamedItemToActorInventory(ctx.actorId, dregsId, Number(op.dregsOutputCount), "");
        }
      }

      let learnedNew = false;
      const discoveredEffects: Array<{ ingredientName: string; effectName: string }> = [];
      if (!op.product?.failed && op.product.outputCount > 0 && ctx.characterId) {
        let learned = learnedEffectsByChar.get(ctx.characterId);
        if (!learned) {
          learned = new Set<string>();
          learnedEffectsByChar.set(ctx.characterId, learned);
        }
        for (const defId of Object.keys(op.costs || {})) {
          const baseId = idFromStableKey(defId);
          const ing = baseId ? readIngredient(baseId, ctx.characterId) : null;
          if (!ing) continue;
          const craftedKeys = new Set((op.product.effects || []).map(e => mod.normalizeFormKey(e.effectKey)));
          for (const eff of ing.effects) {
            if (craftedKeys.has(mod.normalizeFormKey(eff.effectKey))) {
              const pairKey = `${ing.stableFormKey}|${eff.effectKey}`;
              if (!learned.has(pairKey)) {
                learned.add(pairKey);
                learnedNew = true;
                discoveredEffects.push({ ingredientName: ing.name, effectName: eff.name });
              }
            }
          }
        }
        if (learnedNew) saveLearnedEffects();
      }

      const resolved = !op.product?.failed ? resolveBestOutputAlch(op.product) : null;
      if (resolved && op.product.outputCount > 0) {
        const cleanEffects = (op.product.effects || []).filter((e) => !e.removed);
        const finalProductName = resolveNonCollidingProductName(
          resolved.baseId,
          op.product.name,
          Boolean(op.product.poison),
          cleanEffects,
          Boolean(op.product.mastery),
          typeof op.product.toxicityMultiplier === "number" ? op.product.toxicityMultiplier : 1.0,
        );
        op.product.name = finalProductName;
        addNamedItemToActorInventory(ctx.actorId, resolved.baseId, op.product.outputCount, finalProductName);
        saveCraftedSpec(resolved.baseId, finalProductName, {
          name: finalProductName,
          poison: Boolean(op.product.poison),
          ...(op.product.mastery ? { mastery: true } : {}),
          ...(typeof op.product.toxicityMultiplier === "number" && op.product.toxicityMultiplier > 0 && op.product.toxicityMultiplier < 1
            ? { toxicityMultiplier: op.product.toxicityMultiplier }
            : {}),
          effects: cleanEffects,
        });
        if (!op.product.poison) {
          const userIdCraft = host.getUserByActor?.(ctx.actorId);
          const craftStableKey = activeStableKeyResolver?.(resolved.baseId);
          const craftTier = resolveCraftedSpecToxicityTier(craftStableKey || "", {
            poison: false,
            effects: cleanEffects,
          });
          if (typeof userIdCraft === "number" && userIdCraft >= 0 && craftStableKey && craftTier !== null) {
            sendCraftedToxicityChunks(userIdCraft, [{ k: craftStableKey, n: finalProductName, t: craftTier }], false);
          }
        }
      }

      const userId = host.getUserByActor?.(ctx.actorId);
      if (typeof userId === "number" && userId >= 0) {
        const soundKind = op.product.outputCount <= 0 ? "fail" : (op.product.poison ? "poison" : "potion");
        host.sendCustomPacket?.(userId, JSON.stringify({
          customPacketType: "aetheriusAlchemySound",
          kind: soundKind,
          learned: op.product.outputCount > 0 && learnedNew,
        }));
        if (op.product.outputCount > 0 && discoveredEffects.length > 0) {
          const summary = discoveredEffects.map(d => `${d.ingredientName} (${d.effectName})`).join(", ");
          host.sendCustomPacket?.(userId, JSON.stringify({
            customPacketType: "aetheriusNotification",
            text: `Novo efeito descoberto: ${summary}`,
          }));
        }
      }

      return { resultRef: `alchemy:${op.operationId}`, discoveredEffects };
    },

    async commitAuxiliary(ctx: any, op: {
      operationId: string;
      recipeId: string;
      costs: Record<string, number>;
      outputKey: string;
      outputCount: number;
      outputName: string;
    }) {
      if (!host) throw new Error("Host SkyMP indisponível.");
      const ref = characterOf(ctx.actorId);
      const charId = ref?.characterId || "";

      for (const [defKey, count] of Object.entries(op.costs || {})) {
        const baseId = idFromStableKey(defKey);
        if (!baseId) throw new Error(`Item ausente na load order: ${defKey}`);
        await removeFromActor(ctx.actorId, charId, baseId, Number(count), "alchemy_aux_input", `${op.operationId}:${defKey}`);
      }

      const outId = idFromStableKey(op.outputKey);
      if (!outId) throw new Error(`Produto auxiliar ausente na load order: ${op.outputKey}`);
      if (op.outputCount > 0) {
        addNamedItemToActorInventory(ctx.actorId, outId, Number(op.outputCount), "");
      }

      const userId = host.getUserByActor?.(ctx.actorId);
      if (typeof userId === "number" && userId >= 0) {
        host.sendCustomPacket?.(userId, JSON.stringify({
          customPacketType: "aetheriusAlchemySound",
          kind: "potion",
          learned: false,
        }));
      }

      return { resultRef: `alchemy-aux:${op.operationId}` };
    },
  };

  async function resolveSkillForCareer(_characterId: string, rank: string): Promise<number> {
    return SKILL_BY_RANK[rank] ?? 20;
  }

  const allRankPerkKeys: string[] = Array.from(new Set(
    (config.forms?.rankGrants || []).flatMap((tier: { perks?: string[] }) =>
      (tier.perks || []).map((k: string) => mod.normalizeFormKey(k))
    )
  ));

  const researcherPerkKey = mod.normalizeFormKey(config.research?.researcherPerk || "GuildAlchemy.esp|00080C");

  function syncResearcherPerkToClient(actorId: number, researcher: boolean): void {
    if (!host || !actorId) return;
    const part = stableKeyToParts(researcherPerkKey);
    if (!part) return;
    const userId = host.getUserByActor?.(actorId);
    if (typeof userId !== "number" || userId < 0) return;
    host.sendCustomPacket?.(userId, JSON.stringify({
      customPacketType: "aetheriusAlchemySyncGrants",
      ensure: researcher ? [part] : [],
      remove: researcher ? [] : [part],
    }));
  }

  const perkDeliveryPort = {
    async projectProfessionGrants(ctx: any, grants: ReadonlyArray<{ definition: { stableFormKey: string } }>) {
      if (!host || !ctx?.actorId) return;
      const career = await professionPort.getCareer(ctx);
      const skill = await resolveSkillForCareer(ctx.characterId, career.rank);
      const ensureSet = new Set(grants.map(g => mod.normalizeFormKey(g.definition.stableFormKey)));
      if (idFromStableKey(apothecaryPerkKey) && ensureSet.size > 0) ensureSet.add(apothecaryPerkKey);
      const researcher = await isResearcher({ actorId: ctx.actorId, characterId: ctx.characterId });
      if (researcher) ensureSet.add(researcherPerkKey);

      const ensure = [...ensureSet].map(stableKeyToParts).filter((p): p is { plugin: string; localFormId: number } => Boolean(p));
      const remove = [...allRankPerkKeys, researcherPerkKey]
        .filter(k => !ensureSet.has(k))
        .map(stableKeyToParts)
        .filter((p): p is { plugin: string; localFormId: number } => Boolean(p));

      const userId = host.getUserByActor?.(ctx.actorId);
      if (typeof userId === "number" && userId >= 0) {
        host.sendCustomPacket?.(userId, JSON.stringify({
          customPacketType: "aetheriusAlchemySyncGrants",
          ensure,
          remove,
          alchemySkill: skill,
        }));
      }
    },
  };

  const service = mod.createAlchemyService({
    config,
    professionPort,
    inventoryPort,
    perkDeliveryPort,
    standby: false,
  }) as {
    getSnapshot(ctx: unknown, payload?: unknown): Promise<Record<string, unknown>>;
    prepare(ctx: unknown, payload: unknown): Promise<Record<string, unknown>>;
    craft(ctx: unknown, payload: unknown): Promise<Record<string, unknown>>;
    startMinigame?(ctx: unknown, payload: unknown): Promise<Record<string, unknown>>;
    completeMinigame?(ctx: unknown, payload: unknown): Promise<Record<string, unknown>>;
    craftAuxiliary(ctx: unknown, payload: unknown): Promise<Record<string, unknown>>;
    cancel(ctx: unknown, payload: unknown): unknown;
  };

  async function currentAlchemySkill(ctx: any): Promise<number> {
    const career = await professionPort.getCareer(ctx);
    return resolveSkillForCareer(ctx.characterId, career.rank);
  }

  function sliceIngredientsByBytes(list: unknown[], offset: number): { chunk: unknown[]; nextOffset: number | null } {
    const chunk: unknown[] = [];
    let bytes = 0;
    let idx = offset;
    while (idx < list.length) {
      const itemBytes = Buffer.byteLength(JSON.stringify(list[idx]), "utf8") + 1;
      if (chunk.length > 0 && bytes + itemBytes > INGREDIENTS_PAGE_BYTES) break;
      chunk.push(list[idx]);
      bytes += itemBytes;
      idx += 1;
    }
    return {
      chunk,
      nextOffset: idx < list.length ? idx : null,
    };
  }

  function formatAlchemyPayload(
    characterId: string,
    skill: number,
    res: Record<string, unknown>,
    opts: { includeIngredients?: boolean } = {},
  ): Record<string, unknown> {
    if (!res || res.ok === false) return res;
    const includeIngredients = opts.includeIngredients !== false;
    const out: Record<string, unknown> = {
      ...res,
      alchemy: skill,
    };
    if (!includeIngredients) {
      delete out.ingredients;
      return out;
    }
    if (Array.isArray(res.ingredients)) {
      const all = res.ingredients;
      ingredientPagesCache.set(characterId, all);
      const { chunk, nextOffset } = sliceIngredientsByBytes(all, 0);
      out.ingredients = chunk;
      out.ingredientsTotal = all.length;
      out.ingredientsNextOffset = nextOffset;
    }
    return out;
  }

  const wrappedService = {
    getSnapshot: async (ctx: unknown, payload?: unknown) => {
      const enriched = enrichContext(ctx);
      if (payload && typeof payload === "object" && "portable" in payload) {
        if ((payload as { portable?: unknown }).portable === false) {
          portableSessionByChar.delete(enriched.characterId);
        } else if ((payload as { portable?: unknown }).portable === true) {
          portableSessionByChar.set(enriched.characterId, true);
        }
      }
      const res = await service.getSnapshot(enriched, payload);
      return res && res.ok !== false ? formatAlchemyPayload(enriched.characterId, await currentAlchemySkill(enriched), res) : res;
    },
    prepare: async (ctx: unknown, payload: unknown) => {
      const enriched = enrichContext(ctx);
      const res = await service.prepare(enriched, payload);
      return res && res.ok !== false
        ? formatAlchemyPayload(enriched.characterId, await currentAlchemySkill(enriched), res, { includeIngredients: false })
        : res;
    },
    craft: async (ctx: unknown, payload: unknown) => {
      const enriched = enrichContext(ctx);
      const res = await service.craft(enriched, payload);
      return res && res.ok !== false ? formatAlchemyPayload(enriched.characterId, await currentAlchemySkill(enriched), res) : res;
    },
    startMinigame: async (ctx: unknown, payload: unknown) => {
      const enriched = enrichContext(ctx);
      if (typeof service.startMinigame !== "function") {
        return { ok: false, code: "MINIGAME_UNAVAILABLE", message: "Minigame Hearthbrew não disponível neste módulo." };
      }
      const res = await service.startMinigame(enriched, payload);
      if (res && res.ok !== false && res.minigameStarted && res.minigame && host) {
        const userId = host.getUserByActor?.(enriched.actorId);
        if (typeof userId === "number" && userId >= 0) {
          host.sendCustomPacket?.(userId, JSON.stringify({
            customPacketType: "aetheriusAlchemyStartMinigame",
            ...(res.minigame as Record<string, unknown>),
          }));
        }
      }
      return res;
    },
    completeMinigame: async (ctx: unknown, payload: unknown) => {
      const enriched = enrichContext(ctx);
      if (typeof service.completeMinigame !== "function") {
        return { ok: false, code: "MINIGAME_UNAVAILABLE", message: "Minigame Hearthbrew não disponível neste módulo." };
      }
      const res = await service.completeMinigame(enriched, payload);
      if (res && host && typeof res.message === "string" && res.message) {
        const userId = host.getUserByActor?.(enriched.actorId);
        if (typeof userId === "number" && userId >= 0) {
          host.sendCustomPacket?.(userId, JSON.stringify({
            customPacketType: "aetheriusNotification",
            text: res.message,
          }));
        }
      }
      return res && res.ok !== false ? formatAlchemyPayload(enriched.characterId, await currentAlchemySkill(enriched), res) : res;
    },
    craftAuxiliary: async (ctx: unknown, payload: unknown) => {
      const enriched = enrichContext(ctx);
      const res = await service.craftAuxiliary(enriched, payload);
      if (res && res.ok !== false && res.minigameStarted && res.minigame && host) {
        const userId = host.getUserByActor?.(enriched.actorId);
        if (typeof userId === "number" && userId >= 0) {
          host.sendCustomPacket?.(userId, JSON.stringify({
            customPacketType: "aetheriusAlchemyStartMinigame",
            ...(res.minigame as Record<string, unknown>),
          }));
        }
        return res;
      }
      return res && res.ok !== false ? formatAlchemyPayload(enriched.characterId, await currentAlchemySkill(enriched), res) : res;
    },
    cancel: (ctx: unknown, payload: unknown) => {
      const enriched = enrichContext(ctx);
      if (!payload || (payload as { clearPortable?: unknown }).clearPortable !== false) {
        portableSessionByChar.delete(enriched.characterId);
      }
      return service.cancel(enriched, payload);
    },
  };

  const adapter = mod.registerAlchemyUiHandlers(
    {
      register(moduleId: string, action: string, handler: (ctx: any, payload: any) => any) {
        if (router.has(moduleId, action)) return () => {};
        return router.register(moduleId, action, (ctx, payload) => handler(ctx, payload));
      },
    },
    wrappedService,
    { moduleId: "alchemy" },
  );

  if (!router.has("alchemy", "ingredientsPage")) {
    router.register("alchemy", "ingredientsPage", (ctx, payload) => {
      const enriched = enrichContext(ctx);
      const list = ingredientPagesCache.get(enriched.characterId) || [];
      const rawOffset = Number((payload as Record<string, unknown> | undefined)?.offset);
      const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;
      const { chunk, nextOffset } = sliceIngredientsByBytes(list, offset);
      return {
        ok: true,
        offset,
        ingredients: chunk,
        ingredientsTotal: list.length,
        ingredientsNextOffset: nextOffset,
      };
    });
  }

  // Verificação autoritativa do cargo Pesquisador via aetheriusProfessionsBridge (SkyGuilds / banco oficial).
  async function isResearcher(ctx: { actorId: number; characterId: string }): Promise<boolean> {
    const bridge = (globalThis as any).aetheriusProfessionsBridge;
    if (bridge && typeof bridge.isResearcher === "function") {
      try {
        return Boolean(await bridge.isResearcher(ctx));
      } catch {
        return false;
      }
    }
    return false;
  }

  const researchConfig = (config.research || {}) as Record<string, any>;
  const researchDurationSeconds = (() => {
    const envDur = Number(process.env.ALCHEMY_RESEARCH_DURATION_SECONDS);
    if (Number.isFinite(envDur) && envDur >= 5) return Math.round(envDur);
    const cfgDur = Number(researchConfig.durationSeconds);
    return Number.isFinite(cfgDur) && cfgDur >= 5 ? Math.round(cfgDur) : 30;
  })();
  const basicSolventKey = mod.normalizeFormKey(researchConfig.basicSolvent || "GuildAlchemy.esp|000807");
  const advancedSolventKey = mod.normalizeFormKey(researchConfig.advancedSolvent || "GuildAlchemy.esp|000808");
  const manuscriptBookKey = mod.normalizeFormKey(researchConfig.manuscriptBook || "GuildAlchemy.esp|000809");
  const paperKey = mod.normalizeFormKey(researchConfig.paperItem || "Skyrim.esm|033761");
  const paperCost = Number.isFinite(Number(researchConfig.paperCost)) ? Number(researchConfig.paperCost) : 5;
  const charcoalKey = mod.normalizeFormKey(researchConfig.charcoalItem || "Skyrim.esm|033760");
  const charcoalCost = Number.isFinite(Number(researchConfig.charcoalCost)) ? Number(researchConfig.charcoalCost) : 1;
  const researchStations: Array<{ id: string; label: string; cellOrWorldDesc: string; pos: [number, number, number]; radius: number }> =
    Array.isArray(researchConfig.stations) && researchConfig.stations.length
      ? researchConfig.stations
      : [{
          id: "ghostshelf-basement",
          label: "Mesa de Pesquisa Alquímica",
          cellOrWorldDesc: "874ae1:EnemyModsGhostshelfKeep.esp",
          pos: [-709.54, 54.49, -268.98],
          radius: 280,
        }];
  const researchIngPagesCache = new Map<string, unknown[]>();
  const researchDiscPagesCache = new Map<string, unknown[]>();

  function sliceListByBytes(list: unknown[], offset: number, maxBytes: number): { chunk: unknown[]; nextOffset: number | null } {
    const chunk: unknown[] = [];
    let bytes = 0;
    let idx = offset;
    while (idx < list.length) {
      const itemBytes = Buffer.byteLength(JSON.stringify(list[idx]), "utf8") + 1;
      if (chunk.length > 0 && bytes + itemBytes > maxBytes) break;
      chunk.push(list[idx]);
      bytes += itemBytes;
      idx += 1;
    }
    return {
      chunk,
      nextOffset: idx < list.length ? idx : null,
    };
  }

  function getActorItemCount(actorId: number, stableKey: string): number {
    const id = idFromStableKey(stableKey);
    if (!id || !host) return 0;
    const entries = (host.get?.(actorId, "inventory")?.entries || []) as Array<{ baseId: number; count: number }>;
    let total = 0;
    for (const e of entries) {
      if (e && Number(e.baseId) === id && Number(e.count) > 0) total += Number(e.count);
    }
    return total;
  }

  function isSameCellOrWorld(a: string | undefined, b: string | undefined): boolean {
    if (!a || !b) return false;
    if (a.toLowerCase() === b.toLowerCase()) return true;
    try {
      const idA = Number(host?.getIdFromDesc?.(a)) || 0;
      const idB = Number(host?.getIdFromDesc?.(b)) || 0;
      return idA > 0 && idA === idB;
    } catch {
      return false;
    }
  }

  function isNearResearchStation(actorId: number): boolean {
    if (!host) return false;
    const loc = host.get?.(actorId, "locationalData") as { cellOrWorldDesc?: string; pos?: number[] } | undefined;
    if (!loc || !Array.isArray(loc.pos) || loc.pos.length < 3) return false;
    for (const st of researchStations) {
      if (!isSameCellOrWorld(loc.cellOrWorldDesc, st.cellOrWorldDesc)) continue;
      const dx = Number(loc.pos[0]) - Number(st.pos[0]);
      const dy = Number(loc.pos[1]) - Number(st.pos[1]);
      const dz = Number(loc.pos[2]) - Number(st.pos[2]);
      const dist = Math.hypot(dx, dy, dz);
      if (Number.isFinite(dist) && dist <= Number(st.radius || 220)) return true;
    }
    return false;
  }

  const RANK_MAX_TIER_MAP: Record<string, number> = {
    none: 1,
    novice: 1,
    apprentice: 2,
    adept: 3,
    specialist: 4,
    expert: 4,
    master: 5,
  };

  function getMaxResearchTier(rank: string): number {
    const rankMax = RANK_MAX_TIER_MAP[mod.normalizeRankId(rank || "novice")] ?? 1;
    return Math.min(5, rankMax + 1);
  }

  function countReachableUnknown(ing: ParsedIngredientMeta, rank: string): { unknownCount: number; reachableUnknownCount: number; reachableBasicCount: number } {
    const maxTier = getMaxResearchTier(rank);
    const basicMaxTier = Math.min(3, maxTier);
    let unknownCount = 0;
    let reachableUnknownCount = 0;
    let reachableBasicCount = 0;
    for (const eff of ing.effects) {
      if (!eff.known) {
        unknownCount += 1;
        const tier = mod.getEffectTier(eff.effectKey, effectTierMap);
        if (tier <= maxTier) {
          reachableUnknownCount += 1;
        }
        if (tier <= basicMaxTier) {
          reachableBasicCount += 1;
        }
      }
    }
    return { unknownCount, reachableUnknownCount, reachableBasicCount };
  }

  async function buildResearchSnapshotPayload(enriched: { actorId: number; characterId: string; name?: string }) {
    refundPendingResearchIfAny(enriched.actorId);
    const career = await professionPort.getCareer(enriched);
    const skill = await currentAlchemySkill(enriched);
    const researcher = await isResearcher(enriched);
    syncResearcherPerkToClient(enriched.actorId, researcher);
    const st = getCharResearch(enriched.characterId);
    const now = Date.now();
    const currentRank = String(career.rank || "novice");

    const entries = (host?.get?.(enriched.actorId, "inventory")?.entries || []) as Array<{ baseId: number; count: number }>;
    const countsById = new Map<number, number>();
    for (const entry of entries) {
      if (!entry || !Number.isSafeInteger(entry.baseId) || !Number.isSafeInteger(entry.count) || entry.count <= 0) continue;
      countsById.set(entry.baseId, (countsById.get(entry.baseId) || 0) + entry.count);
    }

    const inventoryIngredients: Array<Record<string, unknown>> = [];
    const mapEffect = (eff: ParsedEffectMeta & { known: boolean }) => ({
      name: eff.known ? eff.name : "????",
      known: Boolean(eff.known),
    });

    for (const [baseId, count] of countsById.entries()) {
      const ing = readIngredient(baseId, enriched.characterId);
      if (!ing) continue;
      const { unknownCount, reachableUnknownCount, reachableBasicCount } = countReachableUnknown(ing, currentRank);
      inventoryIngredients.push({
        definitionId: ing.definitionId,
        name: ing.name,
        count,
        effects: ing.effects.map(mapEffect),
        incomprehensibleOnly: unknownCount > 0 && reachableUnknownCount === 0,
        requiresAdvancedOnly: unknownCount > 0 && reachableUnknownCount > 0 && reachableBasicCount === 0,
      });
    }

    const discoveredIngredients: Array<Record<string, unknown>> = [];
    const learnedSet = learnedEffectsByChar.get(enriched.characterId);
    if (learnedSet && learnedSet.size > 0) {
      const learnedIngKeys = new Set<string>();
      for (const pairKey of learnedSet) {
        const parts = pairKey.split("|");
        if (parts.length >= 2) learnedIngKeys.add(`${parts[0]}|${parts[1]}`);
      }
      for (const ingKey of learnedIngKeys) {
        const baseId = idFromStableKey(ingKey);
        const ing = baseId ? readIngredient(baseId, enriched.characterId) : null;
        if (!ing) continue;
        discoveredIngredients.push({
          definitionId: ing.definitionId,
          name: ing.name,
          effects: ing.effects.map(mapEffect),
        });
      }
    }
    discoveredIngredients.sort((a, b) => String(a.name).localeCompare(String(b.name), "pt-BR"));
    inventoryIngredients.sort((a, b) => String(a.name).localeCompare(String(b.name), "pt-BR"));

    researchIngPagesCache.set(enriched.characterId, inventoryIngredients);
    researchDiscPagesCache.set(enriched.characterId, discoveredIngredients);
    const ingPage = sliceListByBytes(inventoryIngredients, 0, 6 * 1024);
    const discPage = sliceListByBytes(discoveredIngredients, 0, 3 * 1024);

    const job = st.activeJob
      ? {
          ingredientDefId: st.activeJob.ingredientDefId,
          ingredientName: st.activeJob.ingredientName,
          mode: st.activeJob.mode,
          startedAt: st.activeJob.startedAt,
          endsAt: st.activeJob.endsAt,
          readyToCollect: now >= st.activeJob.endsAt,
        }
      : null;

    return {
      ok: true,
      rank: career.rank || "none",
      alchemy: skill,
      isResearcher: researcher,
      durationSeconds: researchDurationSeconds,
      nearStation: isNearResearchStation(enriched.actorId),
      basicSolvents: getActorItemCount(enriched.actorId, basicSolventKey),
      advancedSolvents: getActorItemCount(enriched.actorId, advancedSolventKey),
      papers: getActorItemCount(enriched.actorId, paperKey),
      charcoals: getActorItemCount(enriched.actorId, charcoalKey),
      paperCost,
      charcoalCost,
      ingredients: ingPage.chunk,
      ingredientsTotal: inventoryIngredients.length,
      ingredientsNextOffset: ingPage.nextOffset,
      discovered: discPage.chunk,
      discoveredTotal: discoveredIngredients.length,
      discoveredNextOffset: discPage.nextOffset,
      activeJob: job,
      history: st.history.slice(0, 10),
    };
  }

  if (!router.has("alchemy", "researchIngredientsPage")) {
    router.register("alchemy", "researchIngredientsPage", (ctx, payload) => {
      const enriched = enrichContext(ctx);
      const list = researchIngPagesCache.get(enriched.characterId) || [];
      const rawOffset = Number((payload as Record<string, unknown> | undefined)?.offset);
      const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;
      const { chunk, nextOffset } = sliceListByBytes(list, offset, 8 * 1024);
      return {
        ok: true,
        offset,
        ingredients: chunk,
        ingredientsTotal: list.length,
        ingredientsNextOffset: nextOffset,
      };
    });
  }

  if (!router.has("alchemy", "researchDiscoveredPage")) {
    router.register("alchemy", "researchDiscoveredPage", (ctx, payload) => {
      const enriched = enrichContext(ctx);
      const list = researchDiscPagesCache.get(enriched.characterId) || [];
      const rawOffset = Number((payload as Record<string, unknown> | undefined)?.offset);
      const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;
      const { chunk, nextOffset } = sliceListByBytes(list, offset, 8 * 1024);
      return {
        ok: true,
        offset,
        discovered: chunk,
        discoveredTotal: list.length,
        discoveredNextOffset: nextOffset,
      };
    });
  }

  if (!router.has("alchemy", "openResearch")) {
    router.register("alchemy", "openResearch", (ctx) => {
      if (!host) return { ok: false, message: "Host indisponível." };
      refundPendingResearchIfAny(ctx.actorId);
      if (!isNearResearchStation(ctx.actorId)) {
        return { ok: false, code: "TOO_FAR", message: "Aproxime-se da Mesa de Pesquisa Alquímica no subsolo do Ghostshelf Keep." };
      }
      const userId = host.getUserByActor?.(ctx.actorId);
      if (typeof userId === "number" && userId >= 0) {
        host.sendCustomPacket?.(userId, JSON.stringify({
          customPacketType: "aetheriusProfessionOpen",
          profession: "alchemist",
          view: "research",
        }));
      }
      return { ok: true };
    });
  }

  if (!router.has("alchemy", "researchSnapshot")) {
    router.register("alchemy", "researchSnapshot", async (ctx) => {
      const enriched = enrichContext(ctx);
      return buildResearchSnapshotPayload(enriched);
    });
  }

  function returnActorItem(actorId: number, baseId: number, count: number): void {
    if (!host || !baseId || count <= 0) return;
    addNamedItemToActorInventory(actorId, baseId, count, "");
  }

  function refundPendingResearchIfAny(actorId: number): boolean {
    if (!host || !actorId) return false;
    const enriched = enrichContext({ actorId });
    const st = getCharResearch(enriched.characterId);
    const pending = st.pendingRefund;
    if (!pending) return false;
    const hasInv = Array.isArray(host.get?.(actorId, "inventory")?.entries);
    if (!hasInv) return false;
    st.pendingRefund = null;
    saveResearchStates();
    if (pending.ingBaseId) returnActorItem(actorId, pending.ingBaseId, 1);
    if (pending.solventId) returnActorItem(actorId, pending.solventId, 1);
    const userId = host.getUserByActor?.(actorId);
    if (typeof userId === "number" && userId >= 0) {
      host.sendCustomPacket?.(userId, JSON.stringify({
        customPacketType: "aetheriusNotification",
        text: "Pesquisa anterior cancelada na desconexão. Amostra e solvente devolvidos.",
      }));
    }
    return true;
  }

  function cancelActiveResearchForActor(actorId: number, opts: { fromDisconnect?: boolean } = {}): boolean {
    if (!actorId) return false;
    const enriched = enrichContext({ actorId });
    const st = getCharResearch(enriched.characterId);
    const job = st.activeJob;
    if (!job) {
      if (!opts.fromDisconnect) emitResearchState(actorId, null);
      return false;
    }
    st.activeJob = null;
    const hasInv = Boolean(host && Array.isArray(host.get?.(actorId, "inventory")?.entries));
    if (hasInv) {
      if (job.ingBaseId) returnActorItem(actorId, job.ingBaseId, 1);
      if (job.solventId) returnActorItem(actorId, job.solventId, 1);
    } else if (opts.fromDisconnect) {
      st.pendingRefund = {
        ingBaseId: job.ingBaseId,
        solventId: job.solventId,
        ingredientName: job.ingredientName,
      };
    }
    saveResearchStates();
    if (!opts.fromDisconnect) {
      emitResearchState(actorId, null);
      const userId = host?.getUserByActor?.(actorId);
      if (typeof userId === "number" && userId >= 0) {
        host?.sendCustomPacket?.(userId, JSON.stringify({
          customPacketType: "aetheriusNotification",
          text: "Pesquisa cancelada. Amostra e solvente devolvidos.",
        }));
      }
    }
    return true;
  }

  function emitResearchState(actorId: number, job: ResearchJobState | null): void {
    const userId = host?.getUserByActor?.(actorId);
    if (typeof userId !== "number" || userId < 0) return;
    host?.sendCustomPacket?.(userId, JSON.stringify({
      customPacketType: "aetheriusResearchState",
      active: Boolean(job),
      ...(job ? {
        ingredientName: job.ingredientName,
        mode: job.mode,
        startedAt: job.startedAt,
        endsAt: job.endsAt,
      } : {}),
    }));
  }

  if (!router.has("alchemy", "researchStart")) {
    router.register("alchemy", "researchStart", async (ctx, payload) => {
      const enriched = enrichContext(ctx);
      if (!host) return { ok: false, message: "Host SkyMP indisponível." };
      if (!isNearResearchStation(enriched.actorId)) {
        return { ok: false, code: "TOO_FAR", message: "Aproxime-se do aparato de pesquisa no Ghostshelf Keep." };
      }
      const st = getCharResearch(enriched.characterId);
      if (st.activeJob) {
        return { ok: false, code: "RESEARCH_IN_PROGRESS", message: "Já existe uma análise em andamento." };
      }
      const body = (payload || {}) as { mode?: string; ingredientDefId?: string };
      const mode = body.mode === "advanced" ? "advanced" : "basic";
      const researcher = await isResearcher(enriched);
      if (mode === "advanced" && !researcher) {
        return { ok: false, code: "RESEARCHER_REQUIRED", message: "Aparato avançado exclusivo do cargo Pesquisador." };
      }
      const ingKey = mod.normalizeFormKey(String(body.ingredientDefId || ""));
      const ingBaseId = idFromStableKey(ingKey);
      const ing = ingBaseId ? readIngredient(ingBaseId, enriched.characterId) : null;
      if (!ing) {
        return { ok: false, code: "INVALID_INGREDIENT", message: "Ingrediente inválido." };
      }
      if (!ing.effects.some(e => !e.known)) {
        return { ok: false, code: "ALL_EFFECTS_KNOWN", message: "Todos os efeitos deste ingrediente já são conhecidos." };
      }
      const careerForStart = await professionPort.getCareer(enriched);
      const { reachableUnknownCount, reachableBasicCount } = countReachableUnknown(ing, String(careerForStart.rank || "novice"));
      if (reachableUnknownCount === 0) {
        return {
          ok: false,
          code: "INCOMPREHENSIBLE_RANK",
          message: "Todos os efeitos ocultos restantes deste ingrediente exigem uma patente maior para compreender.",
        };
      }
      if (mode === "basic" && reachableBasicCount === 0) {
        return {
          ok: false,
          code: "ADVANCED_SOLVENT_REQUIRED",
          message: "O Solvente Básico só desbloqueia até o Tier 3. Use o Aparato Avançado com Solvente Avançado para liberar Tier 4 e Tier 5.",
        };
      }
      if (getActorItemCount(enriched.actorId, ing.definitionId) < 1) {
        return { ok: false, code: "MISSING_INGREDIENT", message: `Você precisa de pelo menos 1x ${ing.name}.` };
      }
      const solventKey = mode === "advanced" ? advancedSolventKey : basicSolventKey;
      const solventLabel = mode === "advanced" ? "Solvente Avançado" : "Solvente Básico";
      const solventId = idFromStableKey(solventKey);
      if (!solventId || getActorItemCount(enriched.actorId, solventKey) < 1) {
        return { ok: false, code: "MISSING_SOLVENT", message: `Você precisa de 1x ${solventLabel}.` };
      }

      const ref = characterOf(enriched.actorId);
      const charId = ref?.characterId || "";
      const opId = `research:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
      await removeFromActor(enriched.actorId, charId, ingBaseId, 1, "alchemy_research_sample", `${opId}:ing`);
      await removeFromActor(enriched.actorId, charId, solventId, 1, "alchemy_research_solvent", `${opId}:solv`);

      const now = Date.now();
      st.activeJob = {
        ingredientDefId: ing.definitionId,
        ingredientName: ing.name,
        ingBaseId,
        solventId,
        mode,
        startedAt: now,
        endsAt: now + researchDurationSeconds * 1000,
      };
      saveResearchStates();
      emitResearchState(enriched.actorId, st.activeJob);

      return {
        ok: true,
        closeUi: true,
        activeJob: st.activeJob,
        message: `Análise de ${ing.name} iniciada (${researchDurationSeconds}s).`,
      };
    });
  }

  if (!router.has("alchemy", "researchCancel")) {
    router.register("alchemy", "researchCancel", async (ctx) => {
      const enriched = enrichContext(ctx);
      const cancelled = cancelActiveResearchForActor(enriched.actorId, { fromDisconnect: false });
      return cancelled
        ? { ok: true, cancelled: true, message: "Pesquisa cancelada. Amostra e solvente devolvidos." }
        : { ok: true, cancelled: false };
    });
  }

  if (!router.has("alchemy", "researchCollect")) {
    router.register("alchemy", "researchCollect", async (ctx) => {
      const enriched = enrichContext(ctx);
      const st = getCharResearch(enriched.characterId);
      if (!st.activeJob) {
        emitResearchState(enriched.actorId, null);
        return { ok: false, code: "NO_ACTIVE_RESEARCH", message: "Nenhuma análise ativa para coletar." };
      }
      const now = Date.now();
      if (now + 250 < st.activeJob.endsAt) {
        return { ok: false, code: "RESEARCH_NOT_READY", message: "A análise ainda está em andamento." };
      }

      const job = st.activeJob;
      st.activeJob = null;

      const career = await professionPort.getCareer(enriched);
      const ing = job.ingBaseId ? readIngredient(job.ingBaseId, enriched.characterId) : null;
      const out: ResearchEffectOutcome = ing
        ? mod.resolveResearchOutcome({
            rank: career.rank || "novice",
            mode: job.mode,
            effects: ing.effects,
            effectTierMap,
          })
        : { ok: true, outcome: "fail", revealedEffect: null, message: "Ingrediente indisponível para conclusão." };

      let learnedNew = false;
      if (out.ok && out.outcome === "revealed" && out.revealedEffect?.effectKey) {
        let learned = learnedEffectsByChar.get(enriched.characterId);
        if (!learned) {
          learned = new Set<string>();
          learnedEffectsByChar.set(enriched.characterId, learned);
        }
        const pairKey = `${job.ingredientDefId}|${mod.normalizeFormKey(out.revealedEffect.effectKey)}`;
        if (!learned.has(pairKey)) {
          learned.add(pairKey);
          learnedNew = true;
          saveLearnedEffects();
        }
      }

      let xpAwarded = 0;
      if (learnedNew) {
        const normRank = mod.normalizeRankId(career.rank || "novice");
        const craftXp = Number(config.xpByRank?.[normRank] ?? 10);
        xpAwarded = Math.round((craftXp / 10) * 10) / 10;
        if (xpAwarded > 0) {
          await professionPort.settleActivity(enriched, { terminal: "committed", expectedXp: xpAwarded });
        }
      }

      const xpLabel = xpAwarded > 0
        ? ` (+${Number.isInteger(xpAwarded) ? String(xpAwarded) : xpAwarded.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} XP)`
        : "";
      const finalMessage = (out.message || "Análise concluída.") + xpLabel;

      const historyEntry: ResearchHistoryEntry = {
        at: now,
        mode: job.mode,
        ingredientDefId: job.ingredientDefId,
        ingredientName: job.ingredientName,
        outcome: out.outcome || "fail",
        effectName: out.revealedEffect?.name,
        bonusTier: Boolean(out.bonusTier),
        xpAwarded,
        message: finalMessage,
      };
      st.history = [historyEntry, ...st.history].slice(0, 20);
      saveResearchStates();
      emitResearchState(enriched.actorId, null);

      const userId = host?.getUserByActor?.(enriched.actorId);
      if (typeof userId === "number" && userId >= 0) {
        host?.sendCustomPacket?.(userId, JSON.stringify({
          customPacketType: "aetheriusAlchemySound",
          kind: out.outcome === "revealed" ? "potion" : "fail",
          learned: learnedNew,
        }));
        host?.sendCustomPacket?.(userId, JSON.stringify({
          customPacketType: "aetheriusNotification",
          text: historyEntry.message,
        }));
        if (isNearResearchStation(enriched.actorId)) {
          host?.sendCustomPacket?.(userId, JSON.stringify({
            customPacketType: "aetheriusProfessionOpen",
            profession: "alchemist",
            view: "research",
          }));
        }
      }

      return {
        ...(await buildResearchSnapshotPayload(enriched)),
        collected: historyEntry,
        message: historyEntry.message,
      };
    });
  }

  if (!router.has("alchemy", "researchTranscribe")) {
    router.register("alchemy", "researchTranscribe", async (ctx, payload) => {
      const enriched = enrichContext(ctx);
      if (!host) return { ok: false, message: "Host SkyMP indisponível." };
      if (!isNearResearchStation(enriched.actorId)) {
        return { ok: false, code: "TOO_FAR", message: "Use a Mesa de Pesquisa para transcrever o manuscrito." };
      }
      const body = (payload || {}) as { ingredientDefId?: string; scope?: string };
      const isCompendium = body.scope === "compendium";

      const paperId = idFromStableKey(paperKey);
      const charcoalId = idFromStableKey(charcoalKey);
      const bookId = idFromStableKey(manuscriptBookKey);
      if (!paperId || !charcoalId || !bookId) {
        return { ok: false, code: "CONFIG_ERROR", message: "Itens de transcrição não encontrados na load order." };
      }
      if (getActorItemCount(enriched.actorId, paperKey) < paperCost) {
        return { ok: false, code: "MISSING_PAPER", message: `Você precisa de ${paperCost}x Papel para transcrever.` };
      }
      if (getActorItemCount(enriched.actorId, charcoalKey) < charcoalCost) {
        return { ok: false, code: "MISSING_CHARCOAL", message: `Você precisa de ${charcoalCost}x Carvão para transcrever.` };
      }

      const authorName = String(enriched.characterName || "Pesquisador da Guilda").trim() || "Pesquisador da Guilda";
      let title = "";
      let text = "";

      if (isCompendium) {
        const learnedSet = learnedEffectsByChar.get(enriched.characterId);
        const discoveredList: ParsedIngredientMeta[] = [];
        if (learnedSet && learnedSet.size > 0) {
          const keys = new Set<string>();
          for (const pairKey of learnedSet) {
            const parts = pairKey.split("|");
            if (parts.length >= 2) keys.add(`${parts[0]}|${parts[1]}`);
          }
          for (const ingKey of keys) {
            const baseId = idFromStableKey(ingKey);
            const ing = baseId ? readIngredient(baseId, enriched.characterId) : null;
            if (ing && ing.effects.some(e => e.known)) discoveredList.push(ing);
          }
        }
        discoveredList.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
        if (discoveredList.length === 0) {
          return { ok: false, code: "NO_KNOWN_EFFECTS", message: "Você ainda não identificou nenhum ingrediente para transcrever." };
        }
        title = `Compêndio Alquímico (${authorName})`.slice(0, 120);
        text = mod.formatCompendiumText({
          authorName,
          discoveredIngredients: discoveredList,
          effectTierMap,
        });
      } else {
        const ingKey = mod.normalizeFormKey(String(body.ingredientDefId || ""));
        const ingBaseId = idFromStableKey(ingKey);
        const ing = ingBaseId ? readIngredient(ingBaseId, enriched.characterId) : null;
        if (!ing) {
          return { ok: false, code: "INVALID_INGREDIENT", message: "Ingrediente inválido." };
        }
        if (!ing.effects.some(e => e.known)) {
          return { ok: false, code: "NO_KNOWN_EFFECTS", message: "Você ainda não identificou nenhum efeito deste ingrediente." };
        }
        title = `Manuscrito de ${ing.name} (${authorName})`.slice(0, 120);
        text = mod.formatManuscriptText({
          ingredientName: ing.name,
          ingredientKey: ing.stableFormKey,
          authorName,
          effects: ing.effects,
          effectTierMap,
        });
      }

      const ref = characterOf(enriched.actorId);
      const charId = ref?.characterId || "";
      const opId = `transcribe:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
      await removeFromActor(enriched.actorId, charId, paperId, paperCost, "alchemy_manuscript_paper", `${opId}:paper`);
      await removeFromActor(enriched.actorId, charId, charcoalId, charcoalCost, "alchemy_manuscript_charcoal", `${opId}:charcoal`);

      saveManuscriptText(bookId, title, text);
      addNamedItemToActorInventory(enriched.actorId, bookId, 1, title);

      const userId = host.getUserByActor?.(enriched.actorId);
      if (typeof userId === "number" && userId >= 0) {
        host.sendCustomPacket?.(userId, JSON.stringify({
          customPacketType: "aetheriusAlchemySound",
          kind: "potion",
          learned: true,
        }));
      }

      return {
        ...(await buildResearchSnapshotPayload(enriched)),
        message: `"${title}" criado e guardado no inventário!`,
      };
    });
  }

  getManuscriptsStore();
  console.log(`[AetheriusAlchemyUI] Handlers de Alquimia/Pesquisa registrados (garrafa=${emptyBottleKey}, pesquisa=${researchDurationSeconds}s).`);

  const optionalBenchId = idFromStableKey(config.forms?.workbench || "GuildAlchemy.esp|000800");
  const benchCache = new Map<number, boolean>();

  function isAlchemyBenchBase(baseId: number): boolean {
    if (!host || !Number.isSafeInteger(baseId) || baseId <= 0) return false;
    if (benchCache.has(baseId)) return benchCache.get(baseId)!;
    if (optionalBenchId && baseId === optionalBenchId) {
      benchCache.set(baseId, true);
      return true;
    }
    const lookup = host.lookupEspmRecordById?.(baseId);
    const rec = lookup?.record;
    if (!rec || rec.type !== "FURN") {
      benchCache.set(baseId, false);
      return false;
    }
    let isBench = false;
    for (const f of rec.fields || []) {
      const buf = Buffer.from(f.data);
      if (f.type === "WBDT" && buf.length >= 1) {
        const benchType = buf.readUInt8(0);
        if (benchType === 5 || benchType === 6) {
          isBench = true;
          break;
        }
      }
    }
    benchCache.set(baseId, isBench);
    return isBench;
  }

  // WBDT 3/4 = encantamento (Arcane Enchanter e variações de mods).
  const enchantCache = new Map<number, boolean>();
  function isEnchantingBenchBase(baseId: number): boolean {
    if (!host || !Number.isSafeInteger(baseId) || baseId <= 0) return false;
    if (enchantCache.has(baseId)) return enchantCache.get(baseId)!;
    let isBench = false;
    const rec = host.lookupEspmRecordById?.(baseId)?.record;
    if (rec?.type === "FURN") {
      for (const f of rec.fields || []) {
        const buf = Buffer.from(f.data);
        if (f.type === "WBDT" && buf.length >= 1 && (buf.readUInt8(0) === 3 || buf.readUInt8(0) === 4)) { isBench = true; break; }
      }
    }
    enchantCache.set(baseId, isBench);
    return isBench;
  }

  function notifyActor(actorId: number, message: string) {
    try { host?.set?.(actorId, "nativeNotice", { message, sentAt: Date.now() }); } catch { /* saiu */ }
  }

  async function requireProfession(actorId: number, profession: string, deniedMessage: string): Promise<boolean> {
    const professionOf = (globalThis as { aetheriusProfessionOf?: (actorId: number) => Promise<string | null> }).aetheriusProfessionOf;
    if (typeof professionOf !== "function") { notifyActor(actorId, "O sistema de profissões ainda não está pronto."); return false; }
    try {
      if ((await professionOf(actorId)) === profession) return true;
      notifyActor(actorId, deniedMessage);
    } catch {
      notifyActor(actorId, "Não foi possível confirmar sua profissão.");
    }
    return false;
  }

  // Algumas mesas emitem um ModEvent local em vez de passar pelo onActivate.
  // A ponte também consulta a profissão no servidor antes de autorizar a UI.
  if (!router.has("alchemy", "openWorkbench")) {
    router.register("alchemy", "openWorkbench", async ctx => {
      const userId = host?.getUserByActor?.(ctx.actorId);
      if (userId !== ctx.userId || !await requireProfession(ctx.actorId, "alchemist", "Apenas Alquimista pode usar esta mesa.")) {
        return { ok: false, code: "CAREER_REQUIRED", message: "Apenas Alquimista pode usar esta mesa." };
      }
      if (host?.getUserByActor?.(ctx.actorId) !== userId) return { ok: false, code: "SESSION_MISMATCH" };
      portableSessionByChar.delete(enrichContext(ctx).characterId);
      host.sendCustomPacket?.(userId, JSON.stringify({ customPacketType: "aetheriusProfessionOpen", profession: "alchemist", portable: false }));
      return { ok: true };
    });
  }

  if (!router.has("alchemy", "openPortableKit")) {
    router.register("alchemy", "openPortableKit", async ctx => {
      const userId = host?.getUserByActor?.(ctx.actorId);
      if (userId !== ctx.userId) {
        return { ok: false, code: "SESSION_MISMATCH" };
      }
      const openFn = (globalThis as { aetheriusOpenPortableAlchemy?: (actorId: number) => Promise<{ ok: boolean; message?: string }> }).aetheriusOpenPortableAlchemy;
      if (typeof openFn !== "function") {
        notifyActor(ctx.actorId, "Sistema de alquimia portátil indisponível.");
        return { ok: false, code: "UNAVAILABLE", message: "Sistema de alquimia portátil indisponível." };
      }
      const res = await openFn(ctx.actorId);
      if (!res || !res.ok) {
        const msg = res?.message || "Não foi possível abrir o Kit Alquímico Portátil.";
        notifyActor(ctx.actorId, msg);
        return { ok: false, code: "PORTABLE_KIT_DENIED", message: msg };
      }
      return { ok: true, message: res.message };
    });
  }

  function attachAlchemyActivateHook() {
    if (!host) return;
    const prev = host.onActivate;
    if ((prev as { __aetheriusAlchemyWrapped?: boolean } | undefined)?.__aetheriusAlchemyWrapped) return;
    const researchBookRefId = idFromStableKey("EnemyModsGhostshelfKeep.esp|93fcdf");
    const researchBookBaseId = idFromStableKey("EnemyModsGhostshelfKeep.esp|7fae33");
    const wrapped = (targetId: number, casterId: number, ...rest: unknown[]) => {
      const allowed = typeof prev === "function" ? prev(targetId, casterId, ...rest) : true;
      if (allowed === false) return false;
      try {
        const baseDesc = host.get?.(targetId, "baseDesc");
        const baseId = typeof baseDesc === "string" ? Number(host.getIdFromDesc?.(baseDesc)) || 0 : 0;
        if ((researchBookRefId && targetId === researchBookRefId) || (researchBookBaseId && baseId === researchBookBaseId)) {
          refundPendingResearchIfAny(casterId);
          const userId = host.getUserByActor?.(casterId);
          if (typeof userId === "number" && userId >= 0) {
            host.sendCustomPacket?.(userId, JSON.stringify({
              customPacketType: "aetheriusProfessionOpen",
              profession: "alchemist",
              view: "research",
            }));
          }
          return false;
        }
        if (baseId && isAlchemyBenchBase(baseId)) {
          const ref = characterOf(casterId);
          if (ref?.characterId) portableSessionByChar.delete(ref.characterId);
          const userId = host.getUserByActor?.(casterId);
          if (typeof userId === "number" && userId >= 0) {
            void requireProfession(casterId, "alchemist", "Apenas Alquimista pode usar esta mesa.").then(ok => {
              if (!ok || host.getUserByActor?.(casterId) !== userId) return;
              host.sendCustomPacket?.(userId, JSON.stringify({
                customPacketType: "aetheriusProfessionOpen",
                profession: "alchemist",
                portable: false,
              }));
            });
          }
          return false;
        }
        if (baseId && isEnchantingBenchBase(baseId)) {
          const cached = (globalThis as { aetheriusProfessionCached?: (actorId: number) => string | null | undefined }).aetheriusProfessionCached?.(casterId);
          if (cached === "enchanter") return allowed;
          if (cached === undefined) {
            void requireProfession(casterId, "enchanter", "Apenas Encantador pode usar esta mesa.").then(ok => {
              if (ok) notifyActor(casterId, "Profissão confirmada. Interaja novamente com a mesa.");
            });
          } else {
            notifyActor(casterId, "Apenas Encantador pode usar esta mesa.");
          }
          return false;
        }
      } catch (err) {
        console.error("[AetheriusAlchemyUI] Erro no onActivate da bancada:", err);
      }
      return allowed;
    };
    (wrapped as { __aetheriusAlchemyWrapped?: boolean }).__aetheriusAlchemyWrapped = true;
    host.onActivate = wrapped;
    console.log("[AetheriusAlchemyUI] Hook onActivate instalado para bancadas de alquimia.");
  }

  (globalThis as {
    aetheriusAlchemyActivateHook?: () => void;
    aetheriusIsPortableAlchemyKit?: (baseId: number) => boolean;
    aetheriusOpenPortableAlchemy?: (actorId: number) => Promise<{ ok: boolean; message?: string }>;
    aetheriusIsWhiteHoney?: (baseId: number) => boolean;
    aetheriusGetActorToxicityState?: (actorId: number) => { value: number; max: number; stage: number; healMultiplier: number; blocked: boolean };
    aetheriusConsumeWhiteHoney?: (actorId: number) => void;
    aetheriusApplyPotionToxicity?: (actorId: number, effectKeys: string[], fallbackTier?: number) => { value: number; stage: number; added: number };
    aetheriusSyncToxicityHud?: (actorId: number) => void;
  }).aetheriusAlchemyActivateHook = attachAlchemyActivateHook;

  // === Sistema de Toxicidade Alquímica (5 estágios, decaimento 1pt / 15s, Mel Branco) ===
  const toxicityByChar = new Map<string, { value: number; updatedAt: number }>();
  const activeToxicityActors = new Map<number, string>();
  const lastSyncedToxSnapshot = new Map<number, string>();
  let toxRev = 0;

  try {
    if (fs.existsSync(TOXICITY_STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(TOXICITY_STATE_FILE, "utf8")) as Record<string, { value?: number; updatedAt?: number }>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [charKey, st] of Object.entries(parsed)) {
          if (st && typeof st === "object") {
            toxicityByChar.set(charKey, {
              value: Math.max(0, Math.min(TOXICITY_MAX, Math.round(Number(st.value) || 0))),
              updatedAt: Number(st.updatedAt) || Date.now(),
            });
          }
        }
      }
    }
  } catch (err) {
    console.warn("[AetheriusAlchemyUI] Falha ao carregar world-alchemy-toxicity.json:", (err as Error)?.message || err);
  }

  function saveToxicityState(): void {
    try {
      const obj: Record<string, { value: number; updatedAt: number }> = {};
      for (const [k, v] of toxicityByChar.entries()) {
        if (v.value > 0) obj[k] = v;
      }
      fs.writeFileSync(TOXICITY_STATE_FILE, JSON.stringify(obj), "utf8");
    } catch (err) {
      console.warn("[AetheriusAlchemyUI] Falha ao salvar world-alchemy-toxicity.json:", (err as Error)?.message || err);
    }
  }

  function charKeyForActor(actorId: number): string {
    const ref = characterOf(actorId);
    return ref?.characterId || `actor:${actorId}`;
  }

  function getOrDecayToxicity(charKey: string, now = Date.now()): { entry: { value: number; updatedAt: number }; changed: boolean } {
    let entry = toxicityByChar.get(charKey);
    if (!entry) {
      entry = { value: 0, updatedAt: now };
      toxicityByChar.set(charKey, entry);
      return { entry, changed: false };
    }
    let changed = false;
    if (entry.value > 0 && now > entry.updatedAt) {
      const steps = Math.floor((now - entry.updatedAt) / TOXICITY_DECAY_MS);
      if (steps > 0) {
        entry.value = Math.max(0, entry.value - steps);
        entry.updatedAt = entry.value === 0 ? now : entry.updatedAt + steps * TOXICITY_DECAY_MS;
        changed = true;
      }
    } else if (entry.value === 0) {
      entry.updatedAt = now;
    }
    return { entry, changed };
  }

  const TOX_PROPERTY = "alchemyToxicity";
  const TOX_UPDATE_OWNER = `
          const v = ctx.value;
          if (!v || !ctx.sp) return;
          const sp = ctx.sp;
          const now = Date.now();
          const s = ctx.state;
          const sv = v.spells;
          if (sv && Array.isArray(sv.all) && Array.isArray(sv.want) && sp.Game && sp.Spell &&
              now - (s.toxSpellsAt || 0) >= 1000) {
            s.toxSpellsAt = now;
            const p = sp.Game.getPlayer();
            if (p) {
              for (const id of sv.all) {
                const spell = sp.Spell.from(sp.Game.getFormEx(id));
                if (!spell) continue;
                const want = sv.want.indexOf(id) !== -1;
                const has = p.hasSpell(spell);
                if (want && !has) p.addSpell(spell, false);
                else if (!want && has) p.removeSpell(spell);
              }
            }
          }
          const drain = Number(v.drainHealthPerSec) || 0;
          if (drain <= 0) {
            s.toxDrainAt = 0;
          } else if (sp.Game && now - (s.toxDrainAt || 0) >= 1000) {
            const dt = s.toxDrainAt ? Math.min(2, (now - s.toxDrainAt) / 1000) : 1;
            s.toxDrainAt = now;
            const p = sp.Game.getPlayer();
            if (p && !p.isDead()) {
              const hp = p.getActorValue('Health');
              if (hp > 5) p.damageActorValue('Health', Math.min(drain * dt, hp - 5));
            }
          }
          if (sp.browser && sp.browser.executeJavaScript) {
            if (s.toxHudRev !== v.rev || now - (s.toxHudAt || 0) >= 3000) {
              s.toxHudRev = v.rev;
              s.toxHudAt = now;
              sp.browser.executeJavaScript('window.setAlchemyToxicityHud && window.setAlchemyToxicityHud(' + JSON.stringify({ v: 1, rev: v.rev, value: v.value, max: v.max, stage: v.stage }) + ')');
            }
          }
        `;

  function registerToxicityHudProperty(): void {
    if (!host || typeof (host as any).makeProperty !== "function") return;
    try {
      (host as any).makeProperty(TOX_PROPERTY, {
        isVisibleByOwner: true,
        isVisibleByNeighbors: false,
        updateNeighbor: "",
        updateOwner: TOX_UPDATE_OWNER,
      });
      console.info("[AetheriusAlchemyUI] Property alchemyToxicity registrada.");
    } catch (err) {
      const msg = (err as Error)?.message || String(err);
      if (!/already|exist/i.test(msg)) {
        console.warn("[AetheriusAlchemyUI] Falha ao registrar alchemyToxicity:", msg);
      }
    }
  }
  registerToxicityHudProperty();

  let warnedMissingToxSpells = false;
  function pushToxicityHud(actorId: number, onlyIfChanged = false): void {
    if (!host || !actorId) return;
    const charKey = charKeyForActor(actorId);
    activeToxicityActors.set(actorId, charKey);
    const { entry, changed } = getOrDecayToxicity(charKey);
    if (changed) saveToxicityState();
    const stage = stageOfToxicity(entry.value);
    const sig = `${entry.value}:${stage}`;
    if (onlyIfChanged && lastSyncedToxSnapshot.get(actorId) === sig) return;
    lastSyncedToxSnapshot.set(actorId, sig);

    const allSpells = TOXICITY_SPELL_KEYS.map(k => idFromStableKey(k)).filter(id => id > 0);
    if (!warnedMissingToxSpells && allSpells.length < TOXICITY_SPELL_KEYS.length) {
      warnedMissingToxSpells = true;
      console.warn(`[AetheriusAlchemyUI] Aviso: apenas ${allSpells.length}/${TOXICITY_SPELL_KEYS.length} spells de toxicidade resolvidas no ESP.`);
    }
    const wantSpell = stage >= 2 ? idFromStableKey(TOXICITY_SPELL_KEYS[stage - 2]) : 0;
    try {
      host.set?.(actorId, TOX_PROPERTY, {
        v: 1,
        rev: ++toxRev,
        value: entry.value,
        max: TOXICITY_MAX,
        stage,
        spells: {
          all: allSpells,
          want: wantSpell > 0 ? [wantSpell] : [],
        },
        drainHealthPerSec: stage >= 5 ? 1.5 : 0,
      });
    } catch (err) {
      console.warn("[AetheriusAlchemyUI] Falha ao atualizar alchemyToxicity:", (err as Error)?.message || err);
    }
  }

  const toxDecayTimer = setInterval(() => {
    for (const actorId of Array.from(activeToxicityActors.keys())) {
      pushToxicityHud(actorId, true);
    }
  }, 5000);
  toxDecayTimer.unref?.();

  function resolveCraftedSpecToxicityTier(
    stableBaseKey: string,
    spec: Pick<CraftedAlchemyRecord, "poison" | "effects">,
  ): number | null {
    if (spec?.poison) return null;
    const normKey = stableBaseKey ? mod.normalizeFormKey(stableBaseKey) : "";
    if (normKey && (normKey === whiteHoneyKey || normKey === bloodPotionKey)) return null;
    if (normKey && (normKey === psychedelicMoonKey || normKey === psychedelicMoonCrystalKey)) return 5;
    let maxTier = 1;
    for (const e of (spec?.effects || [])) {
      if (!e || e.removed || !e.effectKey) continue;
      const t = activeEffectTierResolver
        ? Math.max(1, Math.min(5, Math.round(Number(activeEffectTierResolver(e.effectKey)) || 1)))
        : 1;
      if (t > maxTier) maxTier = t;
    }
    return maxTier;
  }

  function sendCraftedToxicityChunks(
    userId: number,
    entries: Array<{ k: string; n: string; t: number }>,
    resetFirst: boolean,
  ): void {
    if (!host?.sendCustomPacket || typeof userId !== "number" || userId < 0 || !entries.length) return;
    const CHUNK_SIZE = 40;
    for (let i = 0; i < entries.length; i += CHUNK_SIZE) {
      const slice = entries.slice(i, i + CHUNK_SIZE);
      host.sendCustomPacket(userId, JSON.stringify({
        customPacketType: "aetheriusAlchemySyncToxicity",
        ...(resetFirst && i === 0 ? { reset: true } : {}),
        items: slice,
      }));
    }
  }

  function syncAllCraftedToxicityToActor(actorId: number): void {
    const userId = host.getUserByActor?.(actorId);
    if (typeof userId !== "number" || userId < 0) return;
    const store = getCraftedSpecsStore();
    const out: Array<{ k: string; n: string; t: number }> = [];
    for (const [rawKey, spec] of store.entries()) {
      const colonIdx = rawKey.indexOf(":");
      const rawBase = colonIdx >= 0 ? rawKey.slice(0, colonIdx) : rawKey;
      const rawName = colonIdx >= 0 ? rawKey.slice(colonIdx + 1) : "";
      const name = String(spec?.name || rawName || "").trim().slice(0, 120);
      if (!name) continue;
      let stableBaseKey = "";
      if (rawBase.includes("|")) {
        stableBaseKey = mod.normalizeFormKey(rawBase);
      } else if (/^\d+$/.test(rawBase) && activeStableKeyResolver) {
        stableBaseKey = activeStableKeyResolver(Number(rawBase)) || "";
      }
      if (!stableBaseKey) continue;
      const tier = resolveCraftedSpecToxicityTier(stableBaseKey, spec);
      if (tier === null) continue;
      out.push({ k: stableBaseKey, n: name, t: tier });
    }
    if (out.length > 0) {
      sendCraftedToxicityChunks(userId, out, true);
    }
  }

  (globalThis as any).aetheriusSyncToxicityHud = (actorId: number) => {
    pushToxicityHud(actorId, false);
    syncAllCraftedToxicityToActor(actorId);
  };

  (globalThis as any).aetheriusIsWhiteHoney = (baseId: number) => {
    const id = idFromStableKey(whiteHoneyKey);
    return Boolean(id && Number(baseId) === id);
  };

  (globalThis as any).aetheriusGetFixedPotionDescription = (baseId: number): string | undefined => {
    const id = idFromStableKey(psychedelicMoonKey);
    const cId = idFromStableKey(psychedelicMoonCrystalKey);
    const target = Number(baseId || 0);
    if ((id && target === id) || (cId && target === cId)) {
      return "Para caçar monstros, precisamos nos tornar nossos próprios monstros. · Toxicidade: Extrema";
    }
    return undefined;
  };

  (globalThis as any).aetheriusGetActorToxicityState = (actorId: number) => {
    const charKey = charKeyForActor(actorId);
    const { entry, changed } = getOrDecayToxicity(charKey);
    if (changed) saveToxicityState();
    const stage = stageOfToxicity(entry.value);
    return {
      value: entry.value,
      max: TOXICITY_MAX,
      stage,
      healMultiplier: stage === 3 ? 0.75 : (stage >= 4 ? 0.50 : 1),
      blocked: stage >= 5,
    };
  };

  (globalThis as any).aetheriusConsumeWhiteHoney = (actorId: number) => {
    const charKey = charKeyForActor(actorId);
    toxicityByChar.set(charKey, { value: 0, updatedAt: Date.now() });
    saveToxicityState();
    pushToxicityHud(actorId, false);
  };

  (globalThis as any).aetheriusAddRawToxicity = (actorId: number, rawAmount: number) => {
    const add = Math.max(0, Math.round(Number(rawAmount) || 0));
    if (add <= 0) return { value: 0, stage: 1, added: 0 };
    const now = Date.now();
    const charKey = charKeyForActor(actorId);
    const { entry } = getOrDecayToxicity(charKey, now);
    const chelatorMult = Number((globalThis as any).aetheriusAlchemyCatalog2?.getToxicityGainMultiplier?.(actorId) ?? 1);
    const effectiveAdd = Number.isFinite(chelatorMult) && chelatorMult > 0 && chelatorMult < 1
      ? Math.max(1, Math.round(add * chelatorMult))
      : add;
    const prevValue = entry.value;
    entry.value = Math.min(TOXICITY_MAX, entry.value + effectiveAdd);
    if (prevValue === 0) entry.updatedAt = now;
    saveToxicityState();
    pushToxicityHud(actorId, false);
    return { value: entry.value, stage: stageOfToxicity(entry.value), added: effectiveAdd };
  };

  (globalThis as any).aetheriusApplyPotionToxicity = (actorId: number, effectKeys: string[], fallbackTier = 1, potionBaseId = 0, toxicityMultiplier = 1) => {
    const now = Date.now();
    const charKey = charKeyForActor(actorId);
    const { entry } = getOrDecayToxicity(charKey, now);
    const psychedelicId = idFromStableKey(psychedelicMoonKey);
    const psychedelicCrystalId = idFromStableKey(psychedelicMoonCrystalKey);
    const bloodPotionId = idFromStableKey(bloodPotionKey);
    const targetBase = Number(potionBaseId || 0);
    if (bloodPotionId && targetBase === bloodPotionId) {
      return { value: entry.value, stage: stageOfToxicity(entry.value), added: 0 };
    }
    let added = 0;
    const normalizedKeys = Array.isArray(effectKeys)
      ? effectKeys.map(k => mod.normalizeFormKey(String(k || "")))
      : [];
    const isChelatorSelf = normalizedKeys.some(k => k.toLowerCase() === "guildalchemy.esp|000851");
    if ((psychedelicId && targetBase === psychedelicId) || (psychedelicCrystalId && targetBase === psychedelicCrystalId)) {
      added = 95;
    } else {
      let maxTier = targetBase === 0 && normalizedKeys.length > 0
        ? 0
        : Math.max(1, Math.min(5, Math.round(Number(fallbackTier) || 1)));
      for (const key of normalizedKeys) {
        const tier = mod.getEffectTier(key, effectTierMap);
        if (tier > maxTier) maxTier = tier;
      }
      if (maxTier <= 0) {
        maxTier = Math.max(1, Math.min(5, Math.round(Number(fallbackTier) || 1)));
      }
      added = TOXICITY_BY_TIER[maxTier] ?? 10;
    }
    const mult = Number(toxicityMultiplier);
    if (Number.isFinite(mult) && mult > 0 && mult < 1) {
      added = Math.max(1, Math.round(added * mult));
    }
    if (!isChelatorSelf) {
      const chelatorMult = Number((globalThis as any).aetheriusAlchemyCatalog2?.getToxicityGainMultiplier?.(actorId) ?? 1);
      if (Number.isFinite(chelatorMult) && chelatorMult > 0 && chelatorMult < 1) {
        added = Math.max(1, Math.round(added * chelatorMult));
      }
    }
    const prevValue = entry.value;
    entry.value = Math.min(TOXICITY_MAX, entry.value + added);
    if (prevValue === 0) entry.updatedAt = now;
    saveToxicityState();
    pushToxicityHud(actorId, false);
    return { value: entry.value, stage: stageOfToxicity(entry.value), added };
  };

  (globalThis as any).aetheriusIsPortableAlchemyKit = (baseId: number) => {
    const kitId = idFromStableKey(portableKitKey);
    return Boolean(kitId && Number(baseId) === kitId);
  };

  (globalThis as any).aetheriusOpenPortableAlchemy = async (actorId: number) => {
    if (!host || !actorId) return { ok: false, message: "Sessão indisponível." };
    const enriched = enrichContext({ actorId });
    const count = getActorItemCount(actorId, portableKitKey);
    if (count <= 0) {
      return { ok: false, message: "Você não possui um Kit Alquímico Portátil na bolsa." };
    }
    const career = await professionPort.getCareer(enriched);
    const rankIdx = ["none", "novice", "apprentice", "adept", "specialist", "master"].indexOf(
      mod.normalizeRankId(career?.rank || "none"),
    );
    if (career?.professionId !== "alchemist" || rankIdx < 1) {
      return { ok: false, message: "Requer profissão Alquimista (Novato ou superior) para usar o Kit Portátil." };
    }
    portableSessionByChar.set(enriched.characterId, true);
    const userId = host.getUserByActor?.(actorId);
    if (typeof userId === "number" && userId >= 0) {
      host.sendCustomPacket?.(userId, JSON.stringify({
        customPacketType: "aetheriusProfessionOpen",
        profession: "alchemist",
        portable: true,
      }));
    }
    return { ok: true, message: "Abrindo Kit Alquímico Portátil..." };
  };

  void adapter;
  return {
    onGamemodeLoaded(): void {
      registerToxicityHudProperty();
      for (const actorId of Array.from(activeToxicityActors.keys())) {
        pushToxicityHud(actorId, false);
      }
    },
    onDisconnect(actorId: number): void {
      activeToxicityActors.delete(actorId);
      lastSyncedToxSnapshot.delete(actorId);
      const ref = characterOf(actorId);
      if (ref?.characterId) portableSessionByChar.delete(ref.characterId);
      cancelActiveResearchForActor(actorId, { fromDisconnect: true });
    },
  };
}
