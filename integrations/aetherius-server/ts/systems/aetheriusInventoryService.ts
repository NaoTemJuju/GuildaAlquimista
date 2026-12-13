/**
 * aetheriusInventoryService.ts — INVENTÁRIO e FEITIÇOS do UI Core com ações
 *
 * O read model do UI Core (aetheriusInventoryReadModel.ts, do Mercurius) só
 * projeta o estado nativo. Este serviço mantém o mesmo contrato da tela
 * (ui-inventory/docs/CONTRACT.md: snapshot, itemDetails, favoritesSnapshot,
 * operationStatus e as mutações com operationId + expectedRevision) e executa
 * as ações no estado NATIVO do servidor SkyMP — o inventário que o servidor já
 * guarda e sincroniza — em vez do inventário SQL paralelo do ui-inventory.
 *
 * O servidor decide tudo: o item tem que estar no inventário do ator, a magia
 * tem que ser conhecida, a quantidade tem que existir. Só então chama o Papyrus
 * do servidor (EquipItem, EquipSpell, AddSpell...), que aplica no cliente do
 * próprio jogador; equipar poção é como o jogo consome (MpActor::OnEquip).
 *
 * Destruir item passa pelo ledger do gamemode (inventory-service.js,
 * removeFromActor): item concedido pelo banco que some sem o ledger voltaria
 * no próximo login.
 *
 * Banco (PostgreSQL do jogo):
 *   gameplay_inventory_favorites  favoritos e atalhos 1–9 por personagem
 *   gameplay_ui_operations        uma linha por operationId (idempotência,
 *                                 operationStatus e auditoria)
 *
 * Ler livro, aplicar veneno e equipar tocha passam pelo próprio jogo (EquipItem
 * no cliente abre o livro / a pergunta do veneno, como no inventário vanilla).
 * Largar usa mp.dropItem (o mesmo MpActor::DropItem do drop nativo).
 *
 * Não implementado (a ação nem aparece no item): recarregar, transferir e
 * desequipar magia (o servidor não tem UnequipSpell). Atalho 1–9 fora do menu é
 * do cliente (aetheriusUiService manda activateHotkey).
 */
import { projectEntry } from "./aetheriusInventoryValidation";
import { redundantVampireVision } from "./aetheriusVampireVisionReadModel";
import { createHash } from "crypto";
import { readArmorInventory, readArmorType } from "./aetheriusArmorReadModel";
import { enchantmentPresentation } from "./aetheriusEnchantmentReadModel";
import { Pool } from "pg";
import { UiServerRouter } from "../../vendor/aetherius-ui-core/sdk/server/router";
import type { CharacterRef } from "./aetheriusClassStore";
import { openBookInClient } from "./aetheriusBookReader";

// Aetherius (23/11): FULL de plugin não localizado vem em UTF-8 ou em windows-1252 (padrão do Creation
// Kit). Decodificar só como UTF-8 troca acentos por "?" (ex.: "Picareta N?rdica"); tenta UTF-8 estrito
// e cai para windows-1252.
function decodeGameText(buf: Buffer): string {
  const end = buf.indexOf(0);
  const slice = end >= 0 ? buf.subarray(0, end) : buf;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(slice); }
  catch { return new TextDecoder("windows-1252").decode(slice); }
}

const DDL = `
CREATE TABLE IF NOT EXISTS gameplay_inventory_favorites (
  character_id uuid NOT NULL REFERENCES characters (id) ON DELETE CASCADE,
  favorite_id  varchar(32) NOT NULL,            -- item:<baseId hex> ou ability:<spellId hex>
  hotkey       smallint CHECK (hotkey BETWEEN 1 AND 9),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (character_id, favorite_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_gameplay_inventory_hotkey
  ON gameplay_inventory_favorites (character_id, hotkey) WHERE hotkey IS NOT NULL;

CREATE TABLE IF NOT EXISTS gameplay_ui_operations (
  character_id uuid NOT NULL REFERENCES characters (id) ON DELETE CASCADE,
  operation_id varchar(100) NOT NULL,
  action       varchar(32) NOT NULL,
  fingerprint  char(64) NOT NULL,                -- SHA-256 do comando: mesmo id com outro payload é recusado
  status       varchar(16) NOT NULL,             -- pending, applied, rejected
  result       jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (character_id, operation_id)
);
CREATE INDEX IF NOT EXISTS idx_gameplay_ui_operations_created ON gameplay_ui_operations (created_at);
`;

const GOLD = 0xf;
const PAGE_ITEMS = 120;
const PAGE_BYTES = 13000;
// Aetherius (perf): páginas de um snapshot ficam guardadas por alguns segundos. A 1ª página
// reconstrói o modelo (verdade nativa); as seguintes, com a mesma revisão, saem do cache sem
// refazer model() (banco de Diademas, residências, sha256). pageOffsets na 1ª página deixa o
// cliente pedir as demais em paralelo; a 1ª página reserva espaço para ele dentro dos mesmos
// PAGE_BYTES (o cliente ainda acrescenta `school` às magias antes do limite de 16 KiB da view).
const PAGE_CACHE_MS = 10_000;
const PAGE_OFFSETS_MAX_BYTES = 600;
// Quanto o servidor espera o jogo aplicar equipar/consumir antes de responder.
const SETTLE_MS = 1500;
const SETTLE_POLL_MS = 100;
const MUTATIONS: Record<string, string[]> = {
  equip: ["itemId", "hand"],
  unequip: ["itemId", "hand"],
  equipScroll: ["itemId", "hand"],
  consume: ["itemId"],
  learnTome: ["itemId"],
  destroy: ["itemId", "quantity", "confirmed"],
  drop: ["itemId", "quantity"],
  read: ["itemId"],
  applyPoison: ["itemId", "targetItemId"],
  openAlchemyKit: ["itemId"],
  setFavorite: ["itemId", "favorite"],
  setHotkey: ["favoriteId", "slot"],
  activateHotkey: ["slot"],
  equipAbility: ["abilityId", "hand"],
  unequipAbility: ["abilityId", "hand"],
  setAbilityFavorite: ["abilityId", "favorite"],
};
const SPELL_MUTATIONS = ["equipAbility", "unequipAbility", "setAbilityFavorite"];

class InventoryError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
const fail = (code: string, message: string): never => { throw new InventoryError(code, message); };

export interface InventoryLedger {
  removeFromActor(actorId: number, characterId: string, baseId: number, count: number, reason: string, module: string, idempotencyKey?: string): Promise<{ ledger: number; native: number }>;
}

interface Meta {
  name: string;
  type: string;
  fields: Map<string, Buffer>;
  weight?: number;
  value?: number;
  damage?: number;
  armorType?: "light" | "heavy" | "clothing";
  toGlobal?: (localId: number) => number;
}

interface Row {
  [key: string]: unknown;
  id: string;
  key: string;
  baseId: number;
  name: string;
  category: string;
  count: number;
  equipped: string[];
  favorite: boolean;
  favoriteId: string;
  actions: string[];
  equip: { kind: string; twoHanded?: boolean; weapon?: string; slots?: string[] };
  refineTier?: number;
  poison?: { key: string; name: string; remaining: number };
}

// Tier do refino guardado no extra health da entrada: 1.1/1.2/1.3 = I/II/III
// (gamemode/refinement/config.json, aetherius_combat/Refinement.h).
function refineTierOf(health: unknown): number {
  if (typeof health !== "number") return 0;
  const tenths = Math.round(health * 10);
  return tenths >= 11 && tenths <= 13 ? tenths - 10 : 0;
}

// Skyrim.esm WeapTypeWarhammer.
const WEAP_TYPE_WARHAMMER = 0x06d930;
// Bits do BOD2 (slot 30 = 0x1). Ordem = prioridade da peça principal: o escudo vence o resto,
// o corpo vence o capuz de um manto.
const ARMOR_SLOTS: [string, number][] = [
  ["shield", 0x200], ["body", 0x4], ["head", 0x1 | 0x2], ["circlet", 0x1000], ["hands", 0x8 | 0x10],
  ["feet", 0x80 | 0x100], ["amulet", 0x20], ["ring", 0x40],
];

interface Model {
  revision: number;
  items: Row[];
  abilities: Row[];
  hotkeys: Record<string, string>;
  summary: Record<string, unknown>;
  summaryMagic: Record<string, unknown>;
  characterId: string | null;
}

export class AetheriusInventoryService {
  private readonly records = new Map<number, Meta>();
  private readonly revisions = new Map<number, { digest: string; revision: number }>();
  private readonly favorites = new Map<string, Map<string, number | null>>();
  private readonly queues = new Map<number, Promise<unknown>>();
  private readonly pages = new Map<string, { revision: number; at: number; header: Record<string, unknown>; pages: Array<{ offset: number; items: Record<string, unknown>[] }>; total: number }>();
  private schema: Promise<void> | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly host: Record<string, any>,
    private readonly directory: (actorId: number) => CharacterRef | null,
    private readonly ledger: () => InventoryLedger | null,
  ) {}

  register(router: UiServerRouter): () => void {
    const disposers: Array<() => void> = [];
    const wrap = (fn: (actorId: number, payload: any) => Promise<unknown>) => async (context: { actorId: number }, payload: unknown) => {
      try {
        return await fn(context.actorId, payload);
      } catch (error) {
        if (error instanceof InventoryError) return { ok: false, error: { code: error.code, message: error.message } };
        throw error;
      }
    };
    try {
      for (const moduleId of ["inventory", "spells"]) {
        const magic = moduleId === "spells";
        disposers.push(router.register(moduleId, "snapshot", wrap((actorId, p) => this.snapshot(actorId, p, magic ? "spells" : "items"))));
        disposers.push(router.register(moduleId, "itemDetails", wrap((actorId, p) => this.details(actorId, p))));
        disposers.push(router.register(moduleId, "operationStatus", wrap((actorId, p) => this.status(actorId, p))));
        for (const action of Object.keys(MUTATIONS)) {
          // FAVORITOS (módulo inventory) mistura itens e magias; FEITIÇOS só magias.
          if (magic && !SPELL_MUTATIONS.includes(action)) continue;
          disposers.push(router.register(moduleId, action, wrap((actorId, p) => this.mutate(actorId, action, p))));
        }
      }
      disposers.push(router.register("inventory", "favoritesSnapshot", wrap((actorId, p) => this.snapshot(actorId, p, "favorites"))));
    } catch (error) {
      disposers.reverse().forEach(dispose => dispose());
      throw error;
    }
    return () => { disposers.splice(0).reverse().forEach(dispose => dispose()); this.revisions.clear(); this.records.clear(); this.favorites.clear(); this.pages.clear(); };
  }

  /** Personagem saiu: some o cache de favoritos dele. */
  forget(actorId: number): void {
    const ref = this.directory(actorId);
    if (ref) this.favorites.delete(ref.characterId);
    this.revisions.delete(actorId);
    for (const view of ["items", "spells", "favorites"]) this.pages.delete(`${actorId}:${view}`);
  }

  private ensureSchema(): Promise<void> {
    if (!this.schema) {
      this.schema = (async () => {
        const client = await this.pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT pg_advisory_xact_lock(hashtext('aetherius:gameplay_inventory_schema'))");
          await client.query(DDL);
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw err;
        } finally {
          client.release();
        }
      })().catch(err => { this.schema = null; throw err; });
    }
    return this.schema;
  }

  // ── Leitura ──────────────────────────────────────────────────────────────

  private async snapshot(actorId: number, input: unknown, view: "items" | "spells" | "favorites") {
    const payload = this.object(input, ["offset", "expectedRevision", "asOf", "knownRevision"]);
    const offset = payload.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0) fail("REVISION_CONFLICT", "Página desatualizada; atualize o menu.");
    const cacheKey = `${actorId}:${view}`;
    // Página seguinte do mesmo snapshot: sai do cache, sem reconstruir o modelo.
    // Continuação (offset > 0) só sai do cache: um pedido sem a revisão do snapshot, expirado ou com
    // offset fora das fronteiras recebe REVISION_CONFLICT sem reconstruir o modelo. Assim a cota própria
    // de páginas (aetheriusUiSystem) nunca vira um atalho para model() repetido.
    if (offset > 0) {
      const cached = this.pages.get(cacheKey);
      const fresh = cached && Date.now() - cached.at < PAGE_CACHE_MS ? cached : undefined;
      if (cached && !fresh) this.pages.delete(cacheKey);
      const page = fresh && payload.expectedRevision === fresh.revision ? fresh.pages.find(p => p.offset === offset) : undefined;
      if (!fresh || !page) return fail("REVISION_CONFLICT", "Página desatualizada; atualize o menu.");
      return this.pageOut(fresh, page, view === "spells" ? payload.asOf ?? Date.now() : undefined);
    }
    const model = await this.model(actorId, view !== "spells");
    if (payload.expectedRevision !== undefined && payload.expectedRevision !== model.revision) fail("REVISION_CONFLICT", "Página desatualizada; atualize o menu.");
    const rows = view === "items" ? model.items : view === "spells" ? model.abilities : [...model.items, ...model.abilities].filter(row => row.favorite);
    if (offset > rows.length) fail("REVISION_CONFLICT", "Página desatualizada; atualize o menu.");
    const header: Record<string, unknown> = {
      schemaVersion: 1, revision: model.revision, catalogPin: "native-server-v1", hotkeys: model.hotkeys,
      ...(model.characterId ? {} : { readOnlyReason: "Personagem ainda carregando. Tente novamente em instantes." }),
      summary: view === "spells" ? model.summaryMagic : model.summary,
      // O cliente com cache manda knownRevision; mesma revisão volta sem itens (notModified).
      conditional: true,
    };
    const asOf = view === "spells" ? payload.asOf ?? Date.now() : undefined;
    if (offset === 0 && payload.knownRevision !== undefined && payload.knownRevision === model.revision)
      return { ...header, offset: 0, items: [], nextOffset: null, notModified: true, ...(asOf === undefined ? {} : { asOf }) };
    const now = Date.now();
    const entry = { revision: model.revision, at: now, header, pages: this.paginate(header, rows, asOf), total: rows.length };
    // Só vale guardar quando há continuação; entradas vencidas saem aqui (sem isso ficavam até o ator sair).
    for (const [key, old] of this.pages) if (now - old.at >= PAGE_CACHE_MS) this.pages.delete(key);
    if (entry.pages.length > 1) {
      if (this.pages.size >= 4096 && !this.pages.has(cacheKey)) this.pages.delete(this.pages.keys().next().value!);
      this.pages.set(cacheKey, entry);
    } else this.pages.delete(cacheKey);
    return this.pageOut(entry, entry.pages[0], asOf);
  }

  /**
   * Fronteiras das páginas em O(n): o tamanho de cada item é medido uma vez. Equivale ao
   * teste antigo (JSON.stringify da página inteira a cada item, O(n²)): JSON de um array é
   * "[" + itens.join(",") + "]", então página = cabeçalho com items:[] + itens + vírgulas.
   */
  private paginate(header: Record<string, unknown>, rows: Row[], asOf: number | undefined) {
    const pages: Array<{ offset: number; items: Record<string, unknown>[] }> = [];
    let offset = 0;
    while (offset < rows.length || pages.length === 0) {
      const base = Buffer.byteLength(JSON.stringify({ ...header, offset, items: [], nextOffset: null, ...(asOf === undefined ? {} : { asOf }) }));
      const items: Record<string, unknown>[] = [];
      let bytes = base + (offset === 0 ? PAGE_OFFSETS_MAX_BYTES + 16 : 0);
      for (const row of rows.slice(offset, offset + PAGE_ITEMS)) {
        const item = this.publicRow(row);
        const size = Buffer.byteLength(JSON.stringify(item)) + (items.length ? 1 : 0);
        if (bytes + size > PAGE_BYTES) break;
        bytes += size;
        items.push(item);
      }
      pages.push({ offset, items });
      if (!items.length) break; // item maior que a página: igual ao antigo, a lista para aqui
      offset += items.length;
    }
    return pages;
  }

  private pageOut(entry: { revision: number; header: Record<string, unknown>; pages: Array<{ offset: number; items: Record<string, unknown>[] }>; total: number },
    page: { offset: number; items: Record<string, unknown>[] }, asOf: unknown, total = entry.total) {
    const out: any = { ...entry.header, offset: page.offset, items: page.items, nextOffset: null, ...(asOf === undefined ? {} : { asOf }) };
    if (page.offset + page.items.length < total) out.nextOffset = page.offset + page.items.length;
    if (page.offset === 0 && out.nextOffset !== null) {
      const offsets = entry.pages.slice(1).map(p => p.offset);
      if (Buffer.byteLength(JSON.stringify(offsets)) <= PAGE_OFFSETS_MAX_BYTES) out.pageOffsets = offsets;
    }
    return out;
  }

  private manuscriptTextFor(row: Row): string {
    return (globalThis as { aetheriusGetAlchemyManuscriptText?: (baseId: number, name: string) => string | undefined })
      .aetheriusGetAlchemyManuscriptText?.(row.baseId, row.name) || "";
  }

  private async details(actorId: number, input: unknown) {
    const payload = this.object(input, ["itemId", "expectedRevision", "textOffset"]);
    const model = await this.model(actorId);
    if (payload.expectedRevision !== model.revision) fail("REVISION_CONFLICT", "Seleção desatualizada; atualize o menu.");
    const row = [...model.items, ...model.abilities].find(r => r.id === payload.itemId);
    if (!row) fail("ITEM_NOT_OWNED", "Item não pertence ao personagem da sessão.");
    const magic = row!.id.startsWith("ability:");
    const manuscriptText = !magic ? this.manuscriptTextFor(row!) : "";
    return { schemaVersion: 1, revision: model.revision, item: this.publicRow(row!), description: row!.description || "", previewToken: magic || row!.bound === true ? null : `native-preview:${row!.key}`, text: manuscriptText, textOffset: 0, nextTextOffset: null as number | null };
  }

  private async status(actorId: number, input: unknown) {
    const payload = this.object(input, ["operationId"]);
    this.identifier(payload.operationId);
    const ref = this.requireCharacter(actorId);
    await this.ensureSchema();
    const res = await this.pool.query("SELECT status, result FROM gameplay_ui_operations WHERE character_id = $1 AND operation_id = $2", [ref.characterId, payload.operationId]);
    if (!res.rows.length) return { ok: false, status: "unknown", operationId: payload.operationId };
    return res.rows[0].result ?? { ok: false, status: res.rows[0].status, operationId: payload.operationId };
  }

  // ── Projeção do estado nativo ────────────────────────────────────────────

  private record(baseId: number): Meta {
    const cached = this.records.get(baseId);
    if (cached) return cached;
    const lookup = this.host.lookupEspmRecordById(baseId);
    const source = lookup?.record;
    if (!source) fail("ITEM_UNKNOWN", "Registro do item ausente na load order do servidor.");
    const fields = new Map<string, Buffer>((source.fields || []).map((field: any) => [field.type, Buffer.from(field.data)]));
    const full = fields.get("FULL");
    // FULL localizado é chave de string table, não texto: nesse caso usa o EDID.
    const name = full && full.length > 4 ? decodeGameText(full).slice(0, 180) : source.editorId;
    const data = fields.get("DATA");
    const meta: Meta = { name: name || source.editorId || `Form ${baseId.toString(16)}`, type: source.type, fields, toGlobal: typeof lookup.toGlobalRecordId === "function" ? (id: number) => lookup.toGlobalRecordId(id) : undefined };
    if (source.type === "ARMO") meta.armorType = readArmorType(fields);
    if (data) {
      if (source.type === "WEAP" && data.length >= 10) { meta.value = data.readUInt32LE(0); meta.weight = data.readFloatLE(4); meta.damage = data.readUInt16LE(8); }
      else if (["ARMO", "MISC", "INGR", "KEYM", "SLGM", "AMMO"].includes(source.type) && data.length >= 8) { meta.value = data.readUInt32LE(0); meta.weight = data.readFloatLE(4); }
      else if (source.type === "ALCH" && data.length >= 4) meta.weight = data.readFloatLE(0);
      else if (source.type === "BOOK" && data.length >= 16) { meta.value = data.readUInt32LE(8); meta.weight = data.readFloatLE(12); }
      else if (source.type === "LIGH" && data.length >= 48) { meta.value = data.readUInt32LE(40); meta.weight = data.readFloatLE(44); }
    }
    for (const key of ["weight", "value", "damage"] as const) if (!Number.isFinite(meta[key]) || (meta[key] as number) < 0) delete meta[key];
    if (this.records.size >= 1024) this.records.delete(this.records.keys().next().value!);
    this.records.set(baseId, meta);
    return meta;
  }

  // Arma: tipo de animação no DNAM (5/6 duas mãos, 7 arco, 8 cajado, 9 besta). `weapon` é o tipo
  // exato, só para o ícone e o nome do tipo na tela (machado de batalha e martelo de guerra têm a
  // mesma animação; o martelo tem a keyword WeapTypeWarhammer).
  private weaponKind(meta: Meta): { kind: string; twoHanded?: boolean; weapon?: string } {
    const anim = meta.fields.get("DNAM")?.readUInt8(0);
    if (anim === 8) return { kind: "staff" };
    if (anim === 5) return { kind: "twoHand", twoHanded: true, weapon: "greatsword" };
    if (anim === 6) return { kind: "twoHand", twoHanded: true, weapon: this.hasKeyword(meta, WEAP_TYPE_WARHAMMER) ? "warhammer" : "battleaxe" };
    if (anim === 7) return { kind: "bow", twoHanded: true };
    if (anim === 9) return { kind: "crossbow", twoHanded: true };
    const weapon = ({ 0: "fist", 1: "sword", 2: "dagger", 3: "axe", 4: "mace" } as Record<number, string>)[anim ?? 1];
    return weapon ? { kind: "oneHand", weapon } : { kind: "oneHand" };
  }

  // KWDA: lista de FormIDs locais do plugin do registro.
  private hasKeyword(meta: Meta, globalId: number): boolean {
    const kwda = meta.fields.get("KWDA");
    if (!kwda) return false;
    for (let offset = 0; offset + 4 <= kwda.length; offset += 4) {
      const local = kwda.readUInt32LE(offset);
      if ((meta.toGlobal ? meta.toGlobal(local) : local) === globalId) return true;
    }
    return false;
  }

  // Armadura: peças pelo BOD2 (BODT nos plugins antigos), a principal primeiro. Escudo vira o
  // tipo "shield"; as peças dão o ícone e o nome do tipo (Elmo, Botas…) na tela.
  private armorEquip(meta: Meta): Row["equip"] {
    const body = meta.fields.get("BOD2") || meta.fields.get("BODT");
    const mask = body && body.length >= 4 ? body.readUInt32LE(0) : 0;
    const slots = ARMOR_SLOTS.filter(([, bits]) => mask & bits).map(([slot]) => slot);
    return slots[0] === "shield" ? { kind: "shield", slots } : { kind: "item", slots };
  }

  // ALCH: ENIT.flags (0x2 comida, 0x20000 veneno).
  private potionFlags(meta: Meta): number {
    const enit = meta.fields.get("ENIT");
    return enit && enit.length >= 8 ? enit.readUInt32LE(4) : 0;
  }

  // LIGH: DATA.flags 0x2 = pode ser carregada (tocha).
  private carriableLight(meta: Meta): boolean {
    const data = meta.fields.get("DATA");
    return meta.type === "LIGH" && !!data && data.length >= 16 && !!(data.readUInt32LE(12) & 0x2);
  }

  // BOOK: DATA.flags 0x4 = ensina magia; a magia vem no offset 4 (FormID local do plugin).
  private tomeSpell(meta: Meta): number | null {
    const data = meta.fields.get("DATA");
    if (meta.type !== "BOOK" || !data || data.length < 8 || !(data.readUInt8(0) & 0x4)) return null;
    const local = data.readUInt32LE(4);
    const spell = meta.toGlobal ? meta.toGlobal(local) : local;
    return Number.isSafeInteger(spell) && spell > 0 ? spell : null;
  }

  private async favoritesOf(characterId: string): Promise<Map<string, number | null>> {
    const cached = this.favorites.get(characterId);
    if (cached) return cached;
    await this.ensureSchema();
    const res = await this.pool.query("SELECT favorite_id, hotkey FROM gameplay_inventory_favorites WHERE character_id = $1", [characterId]);
    const map = new Map<string, number | null>(res.rows.map(row => [row.favorite_id, row.hotkey === null ? null : Number(row.hotkey)]));
    if (this.favorites.size >= 1024) this.favorites.delete(this.favorites.keys().next().value!);
    this.favorites.set(characterId, map);
    return map;
  }

  /** includeWallet: só o snapshot de itens/favoritos mostra Diademas; o resto não paga a consulta. */
  private async model(actorId: number, includeWallet = false): Promise<Model> {
    const ref = this.directory(actorId);
    const residences = (globalThis as any).aetheriusResidencesBridge;
    // Aetherius (perf): favoritos, chaves de residência e carteira são E/S independentes; vão juntos.
    // residências indisponíveis por um instante (banco, sessão carregando) só escondem as chaves até
    // a próxima abertura; sem o catch o inventário inteiro deixava de abrir.
    const [favorites, boundKeys, diademas] = await Promise.all([
      ref ? this.favoritesOf(ref.characterId) : new Map<string, number | null>(),
      residences ? residences.inventoryKeys(actorId, "personal").catch((): Row[] => []) as Promise<Row[]> : [] as Row[],
      ref && includeWallet ? this.diademasBalance(ref.characterId) : null,
    ]);
    const writable = !!ref;
    const armorInventory = readArmorInventory(this.host, actorId);
    const inventory = armorInventory?.entries ?? this.host.get(actorId, "inventory")?.entries;
    const spells = this.host.get(actorId, "knownSpells");
    if (!Array.isArray(inventory) || inventory.length > 10000 || !Array.isArray(spells) || spells.length > 10000) fail("NATIVE_STATE", "Estado nativo de inventário inválido.");
    // RESIDENCES_BOUND_KEYS_V3
    for (let i = inventory.length - 1; i >= 0; i--) if (residences?.isLegacyKey(inventory[i])) inventory.splice(i, 1);
    const equipment = this.host.get(actorId, "equipment") || {};
    const hiddenVision = redundantVampireVision(this.host, actorId, spells);
    const known = new Set<number>(spells.filter((id: number) => id !== hiddenVision));
    // O que está vestido fica na property `equipment` (inv.entries com worn/wornLeft),
    // não em `inventory` — é de lá que o survival lê a roupa também.
    const wornBy = this.wornMap(equipment);
    const equipmentKnown = Array.isArray(equipment?.inv?.entries);

    // Id estável: native:<baseId> (e :2, :3… só para entradas repetidas do mesmo item,
    // ex.: arma encantada e comum). Com o índice da lista, qualquer item que entrava ou
    // saía mudava o id dos outros e a ação ia para o item errado ou era recusada.
    const seen = new Map<number, number>();
    const seenTier = new Set<string>();
    const wornByTier = new Map<string, { right: boolean; left: boolean }>();
    for (const e of Array.isArray(equipment?.inv?.entries) ? equipment.inv.entries : []) {
      if (!e || !Number.isSafeInteger(e.baseId) || !(e.worn || e.wornLeft)) continue;
      const k = `${e.baseId}:${refineTierOf(e.health)}`;
      const slot = wornByTier.get(k) || { right: false, left: false };
      if (e.worn) slot.right = true;
      if (e.wornLeft) slot.left = true;
      wornByTier.set(k, slot);
    }
    const activePoisons = ((globalThis as any).aetheriusGetActiveWeaponPoisons?.(actorId) || {}) as Record<number, { name: string; charges: number }>;
    const poisonAssigned = new Set<number>();
    // Entrada sem record (ou inválida) sai só da projeção: aetheriusInventoryValidation.ts.
    const items: Row[] = inventory.flatMap((entry: any) => {
      const built = projectEntry(this.host, actorId, "item", entry?.baseId, () => {
      const baseId = entry?.baseId;
      if (!Number.isSafeInteger(baseId) || baseId <= 0 || baseId > 0xffffffff || !Number.isSafeInteger(entry.count) || entry.count < 1) fail("NATIVE_STATE", "Item nativo inválido.");
      const meta = this.record(baseId);
      const key = baseId.toString(16);
      const nth = (seen.get(baseId) || 0) + 1;
      seen.set(baseId, nth);
      let category = ({ WEAP: "weapons", ARMO: "apparel", AMMO: "weapons", ALCH: "potions", SCRL: "scrolls", INGR: "ingredients", BOOK: "books", KEYM: "keys" } as Record<string, string>)[meta.type] || "misc";
      let equip: Row["equip"] = { kind: "item" };
      if (meta.type === "WEAP") equip = this.weaponKind(meta);
      else if (meta.type === "ARMO") equip = this.armorEquip(meta);
      else if (meta.type === "SCRL") equip = { kind: "scroll" };
      else if (meta.type === "AMMO") equip = { kind: "ammo" };
      else if (this.carriableLight(meta)) { equip = { kind: "torch" }; category = "misc"; }
      const flags = meta.type === "ALCH" ? this.potionFlags(meta) : 0;
      if (flags & 0x2) category = "food";
      // Entradas repetidas do mesmo item: a marca vai só na primeira. Só arma de uma mão,
      // cajado e pergaminho ficam numa mão (right/left); armadura, escudo, flecha e arma
      // de duas mãos são só "worn" — a tela não mostra R/L para eles.
      // Aetherius (13/11): com cópias de refino diferente, a marca vai na linha cujo refino bate com a
      // cópia vestida (equipment traz o health). Antes ia sempre na primeira (a comum).
      const tierKey = `${baseId}:${["WEAP", "ARMO"].includes(meta.type) ? refineTierOf(entry.health) : 0}`;
      const firstOfTier = !seenTier.has(tierKey);
      seenTier.add(tierKey);
      const wornHere = equipmentKnown ? (firstOfTier ? wornByTier.get(tierKey) : undefined) : nth === 1 ? wornBy.get(baseId) : undefined;
      // Aetherius (10/11): `equipment` (o que o jogo informa) manda. A marca worn das entradas de
      // `inventory` ficava velha (Iron Armor "equipada" sem estar no corpo, e desequipar não fazia
      // nada: o jogo não vestia a peça e o settle via equipment já dava certo). Só sem equipment.
      const isRight = equipmentKnown ? !!wornHere?.right : !!(entry.worn || wornHere?.right);
      const isLeft = equipmentKnown ? !!wornHere?.left : !!(entry.wornLeft || wornHere?.left);
      const handed = (meta.type === "WEAP" && !this.weaponKind(meta).twoHanded) || meta.type === "SCRL";
      const equipped = handed ? [isRight ? "right" : null, isLeft ? "left" : null].filter(Boolean) as string[] : isRight || isLeft ? ["worn"] : [];
      const craftedSpec = meta.type === "ALCH"
        ? (globalThis as {
            aetheriusGetCraftedAlchemySpec?: (b: number, n: string) => {
              name?: string;
              poison?: boolean;
              effects?: Array<{ effectKey?: string; name?: string; magnitude?: number; duration?: number; area?: number; removed?: boolean }>;
            };
          }).aetheriusGetCraftedAlchemySpec?.(baseId, String(entry.name || meta.name).slice(0, 180))
        : undefined;
      const isPoisonAlch = craftedSpec ? Boolean(craftedSpec.poison) : Boolean(flags & 0x20000);
      const favoriteId = `item:${key}`;
      const actions: string[] = [];
      if (writable && baseId !== GOLD) {
        actions.push("setFavorite");
        const torch = this.carriableLight(meta);
        if (["WEAP", "ARMO", "AMMO"].includes(meta.type) || torch) actions.push("equip");
        if (meta.type === "SCRL") actions.push("equipScroll");
        if (equipped.length && (["WEAP", "ARMO", "AMMO", "SCRL"].includes(meta.type) || torch)) actions.push("unequip");
        if ((meta.type === "ALCH" && !isPoisonAlch) || meta.type === "INGR") actions.push("consume");
        if (meta.type === "ALCH" && isPoisonAlch) actions.push("applyPoison");
        const spell = this.tomeSpell(meta);
        if (spell !== null && !known.has(spell)) actions.push("learnTome");
        else if (meta.type === "BOOK") actions.push("read");
        if ((globalThis as any).aetheriusIsPortableAlchemyKit?.(baseId)) actions.push("openAlchemyKit");
        if (meta.type !== "KEYM") actions.push("drop");
        if (meta.type !== "KEYM") actions.push("destroy");
      }
      const craftedDesc = craftedSpec
        ? (globalThis as { aetheriusFormatCraftedAlchemyDescription?: (spec: unknown) => string }).aetheriusFormatCraftedAlchemyDescription?.(craftedSpec)
        : undefined;
      const displayName = String(entry.name || meta.name).slice(0, 180);
      const manuscriptDesc = !craftedDesc && meta.type === "BOOK"
        ? (globalThis as { aetheriusGetAlchemyManuscriptDescription?: (baseId: number, name: string) => string | undefined })
            .aetheriusGetAlchemyManuscriptDescription?.(baseId, displayName)
        : undefined;
      const fixedPotionDesc = !craftedDesc && meta.type === "ALCH"
        ? (globalThis as { aetheriusGetFixedPotionDescription?: (baseId: number) => string | undefined })
            .aetheriusGetFixedPotionDescription?.(baseId)
        : undefined;
      const itemDesc = craftedDesc || fixedPotionDesc || manuscriptDesc;
      const row: Row = {
        id: nth === 1 ? `native:${key}` : `native:${key}:${nth}`, key, baseId, name: displayName, category, count: entry.count,
        equipped, favorite: favorites.has(favoriteId), favoriteId, effects: [], actions, equip, previewToken: `native-preview:${key}`,
        weight: meta.weight, value: meta.value, damage: meta.damage,
        armor: meta.type === "ARMO" ? entry.armor : undefined,
        armorType: meta.armorType,
        ...(itemDesc ? { description: itemDesc, customAlchemy: true, customName: craftedSpec?.name || displayName } : {}),
        ...enchantmentPresentation(meta.type, meta.fields, entry),
      };
      if (meta.type === "WEAP") {
        const activeP = activePoisons[baseId];
        if (activeP && activeP.charges > 0 && !poisonAssigned.has(baseId) && (equipped.length > 0 || !wornBy.has(baseId))) {
          row.poison = { key: activeP.name, name: activeP.name, remaining: activeP.charges };
          poisonAssigned.add(baseId);
        } else if (typeof entry.poisonId === "number" && entry.poisonId > 0 && typeof entry.poisonCount === "number" && entry.poisonCount > 0) {
          let pName = "Veneno";
          try { pName = this.record(entry.poisonId).name || pName; } catch { /* transient form */ }
          row.poison = { key: pName, name: pName, remaining: entry.poisonCount };
        }
      }
      // Aetherius: tier do refino no extra health (gamemode/refinement); o dano mostrado já inclui o
      // bônus de 25% por tier que a fórmula do servidor aplica.
      const refineTier = ["WEAP", "ARMO"].includes(meta.type) ? refineTierOf(entry.health) : 0;
      if (refineTier) {
        row.refineTier = refineTier;
        if (typeof meta.damage === "number") row.damage = Math.round(meta.damage * (1 + 0.25 * refineTier) * 10) / 10;
      }
      // Aetherius (17/11): fome/sede/frio que o item devolve no NOSSO sobrevivência (survival-service.js,
      // mesma regra do consumo). A tela mostra isso no lugar da etiqueta [SURV=...] do Survival Mode.
      if (meta.type === "ALCH" || meta.type === "INGR") {
        try {
          const values = (globalThis as any).aetheriusSurvivalFood?.(baseId);
          if (values && typeof values === "object") {
            const survival: Record<string, number> = {};
            for (const need of ["hunger", "thirst", "cold"]) {
              const v = values[need];
              if (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 1000) survival[need] = Math.round(v * 10) / 10;
            }
            if (Object.keys(survival).length) row.survival = survival;
          }
        } catch { /* sobrevivência desligada: sem valores */ }
      }
      return row;
      });
      return built ? [built] : [];
    });

    // Form favorites are computed per snapshot. Persistent favorites and hotkeys
    // retain their original ownership and are never rewritten on a race change.
    const lordFavorites = new Set<number>((globalThis as any).aetheriusSupernaturalBridge?.lordFavorites?.(actorId) ?? []);
    const equippedSpell = (spellId: number) => (["left", "right", "voice"] as const).filter(slot => equipment[`${slot}Spell`] === spellId);
    const abilities: Row[] = (spells as unknown[]).flatMap(value => projectEntry(this.host, actorId, "spell", value, (): Row[] => {
      const baseId = value as number;
      if (!Number.isSafeInteger(baseId) || baseId <= 0 || baseId > 0xffffffff) fail("NATIVE_STATE", "Magia nativa inválida.");
      if (baseId === hiddenVision) return [];
      const meta = this.record(baseId);
      // SPIT tipo: 0 magia, 2 poder maior, 3 poder menor. Habilidade passiva (4),
      // doença, veneno, encantamento etc. não se equipam e ficam fora de FEITIÇOS.
      const spellType = meta.type === "SPEL" ? meta.fields.get("SPIT")?.readUInt32LE(8) : undefined;
      if (meta.type === "SPEL" && spellType !== undefined && ![0, 2, 3].includes(spellType)) return [];
      const key = baseId.toString(16);
      const id = `ability:${key}`;
      const row: Row = {
        id, abilityId: id, key, baseId, name: meta.name, category: "spells", count: 1, equipped: equippedSpell(baseId),
        favorite: favorites.has(id) || lordFavorites.has(baseId), favoriteId: id, effects: [],
        actions: writable ? lordFavorites.has(baseId) ? ["equipAbility"] : ["equipAbility", "setAbilityFavorite"] : [],
        equip: { kind: "spell" },
      };
      // Aetherius (14/11): magia equipada também desequipa pela UI (antes só trocando por arma).
      if (writable && row.equipped.length) row.actions.push("unequipAbility");
      const spit = meta.fields.get("SPIT");
      if (spit && spit.length >= 12) {
        const type = spit.readUInt32LE(8);
        if (type === 2 || type === 3) { row.category = "powers"; row.equip = { kind: "power" }; }
        // Custo automático depende do estado do jogo: só expõe custo manual (flag 0x1).
        if (spit.readUInt32LE(4) & 1) row.magickaCost = spit.readUInt32LE(0);
      }
      return [row];
    }) ?? []);

    items.push(...boundKeys);
    const hotkeys: Record<string, string> = {};
    for (const [favoriteId, slot] of favorites) if (slot !== null && !(hiddenVision && favoriteId === `ability:${hiddenVision.toString(16)}`)) hotkeys[String(slot)] = favoriteId;

    for (const row of [...items, ...abilities]) for (const key of Object.keys(row)) if (row[key] === undefined) delete row[key];
    const digest = createHash("sha256").update(JSON.stringify([items, abilities, hotkeys, writable, armorInventory?.armorTotal ?? null])).digest("hex");
    const old = this.revisions.get(actorId);
    const revision = old ? old.revision + Number(old.digest !== digest) : 0;
    if (this.revisions.size >= 4096 && !old) this.revisions.delete(this.revisions.keys().next().value!);
    this.revisions.set(actorId, { digest, revision });
    // Aetherius (12/11): um item sem peso (ex.: chave de residência, montada à parte) zerava o total e o
    // rodapé mostrava "—/300". Itens sem peso contam 0; só sem nenhum peso conhecido o total fica vazio.
    const weights = items.some(row => Number.isFinite(row.weight));
    // Aetherius: Diademas (cash) ficam na carteira da conta (gamemode/diademas), não no inventário (lidos acima).
    return {
      revision, items, abilities, hotkeys, characterId: ref?.characterId ?? null,
      summary: { total: items.length, armorTotal: armorInventory?.armorTotal ?? null, gold: inventory.filter((e: any) => e.baseId === GOLD).reduce((sum: number, e: any) => sum + e.count, 0), weight: weights ? items.reduce((sum, row) => sum + (Number.isFinite(row.weight) ? (row.weight as number) * row.count : 0), 0) : null, carryWeight: null, ...(diademas === null ? {} : { diademas }) },
      summaryMagic: { known: abilities.length, total: abilities.length, activeEffects: null },
    };
  }

  private async diademasBalance(characterId: string): Promise<number | null> {
    try {
      const res = await this.pool.query("SELECT COALESCE(w.balance, 0) AS balance FROM characters c LEFT JOIN diademas_wallets w ON w.account_id = c.user_id WHERE c.id = $1", [characterId]);
      return res.rows.length ? Number(res.rows[0].balance) : null;
    } catch { return null; }
  }

  private publicRow(row: Row): Record<string, unknown> {
    const { baseId: _baseId, ...rest } = row;
    return rest;
  }

  // ── Mutações ─────────────────────────────────────────────────────────────

  private mutate(actorId: number, action: string, input: unknown): Promise<unknown> {
    // Uma ação por ator de cada vez: a segunda vê o estado (e a revisão) da primeira.
    const previous = this.queues.get(actorId) ?? Promise.resolve();
    const run = previous.then(() => this.mutateNow(actorId, action, input), () => this.mutateNow(actorId, action, input));
    const tail = run.catch(() => undefined);
    this.queues.set(actorId, tail);
    void tail.then(() => { if (this.queues.get(actorId) === tail) this.queues.delete(actorId); });
    return run;
  }

  private async mutateNow(actorId: number, action: string, input: unknown): Promise<unknown> {
    if ((globalThis as any).aetheriusProfessionWorld?.locked(actorId)) fail("INVENTORY_RECOVERING", "Inventário em recuperação. Aguarde.");
    const payload = this.object(input, ["operationId", "expectedRevision", ...MUTATIONS[action]]);
    this.identifier(payload.operationId);
    if (!Number.isSafeInteger(payload.expectedRevision) || payload.expectedRevision < 0) fail("INVALID_PAYLOAD", "Revisão inválida.");
    if ([payload.itemId, payload.favoriteId].some(value => typeof value === "string" && value.startsWith("residence-key:"))) fail("BOUND_KEY", "Chave residencial não pode ser alterada ou transferida.");
    const ref = this.requireCharacter(actorId);
    await this.ensureSchema();
    const fingerprint = createHash("sha256").update(JSON.stringify([action, Object.keys(payload).sort().map(key => [key, payload[key]])])).digest("hex");

    const inserted = await this.pool.query(
      `INSERT INTO gameplay_ui_operations (character_id, operation_id, action, fingerprint, status)
       VALUES ($1, $2, $3, $4, 'pending') ON CONFLICT (character_id, operation_id) DO NOTHING`,
      [ref.characterId, payload.operationId, action, fingerprint]);
    if (inserted.rowCount !== 1) {
      // Repetição da mesma operação (timeout na UI): devolve o resultado gravado, nunca executa de novo.
      const res = await this.pool.query("SELECT fingerprint, status, result FROM gameplay_ui_operations WHERE character_id = $1 AND operation_id = $2", [ref.characterId, payload.operationId]);
      const row = res.rows[0];
      if (!row || row.fingerprint !== fingerprint) fail("IDEMPOTENCY_CONFLICT", "Operação repetida com outro conteúdo.");
      return row.result ?? { ok: false, status: row.status, operationId: payload.operationId };
    }

    let result: Record<string, unknown>;
    try {
      const model = await this.model(actorId);
      if (model.characterId !== ref.characterId) fail("SESSION_MISMATCH", "Personagem ativo mudou.");
      // expectedRevision continua obrigatório (contrato), mas não precisa bater: o item é
      // conferido pelo id estável e pela posse atual. Exigir a revisão exata recusava o
      // segundo clique (equipar e logo desequipar) com "o inventário mudou".
      const extra = await this.execute(actorId, ref.characterId, action, payload, model);
      result = { ok: true, status: "applied", schemaVersion: 1, operationId: payload.operationId, ...extra };
    } catch (error) {
      if (!(error instanceof InventoryError)) {
        console.error(`[AetheriusInventory] ${action} falhou para ${actorId.toString(16)}:`, (error as Error)?.message || error);
        error = new InventoryError("ACTION_FAILED", "O servidor não conseguiu concluir a ação.");
      }
      const e = error as InventoryError;
      result = { ok: false, status: "rejected", schemaVersion: 1, operationId: payload.operationId, error: { code: e.code, message: e.message } };
      // Aetherius (12/11): relato de itens "bloqueados" (favoritos destruídos/largados) sem mensagem.
      // Toda recusa fica no log com as entradas cruas do item, para a próxima ocorrência dizer onde travou.
      try {
        const itemId = typeof payload.itemId === "string" ? payload.itemId : "";
        const baseId = /^native:([0-9a-f]+)/.exec(itemId)?.[1];
        const raw = baseId ? (this.host.get(actorId, "inventory")?.entries || []).filter((x: any) => x?.baseId === parseInt(baseId, 16)) : [];
        const worn = baseId ? (this.host.get(actorId, "equipment")?.inv?.entries || []).filter((x: any) => x?.baseId === parseInt(baseId, 16)) : [];
        console.warn(`[AetheriusInventory] ${action} recusado (${e.code}: ${e.message}) char=${ref.characterId} actor=${actorId.toString(16)} item=${itemId || payload.favoriteId || payload.abilityId || "-"}`
          + ` inventario=${JSON.stringify(raw).slice(0, 600)} equipamento=${JSON.stringify(worn).slice(0, 300)}`);
      } catch { /* log é só diagnóstico */ }
    }
    await this.pool.query(
      "UPDATE gameplay_ui_operations SET status = $3, result = $4, completed_at = now() WHERE character_id = $1 AND operation_id = $2",
      [ref.characterId, payload.operationId, result.status, JSON.stringify(result)]);
    return result;
  }

  private async execute(actorId: number, characterId: string, action: string, p: any, model: Model): Promise<Record<string, unknown>> {
    if ((globalThis as any).aetheriusProfessionWorld?.locked(actorId)) fail("INVENTORY_RECOVERING", "Inventário em recuperação. Aguarde.");
    const item = () => {
      const row = model.items.find(r => r.id === p.itemId);
      if (!row) fail("ITEM_NOT_OWNED", "Item não pertence ao personagem da sessão.");
      if (!row!.actions.includes(action)) fail("ACTION_UNAVAILABLE", "Ação indisponível para este item.");
      return row!;
    };
    const hand = (value: unknown) => {
      if (value !== "left" && value !== "right" && value !== "auto") fail("INVALID_PAYLOAD", "Mão inválida.");
      return value as "left" | "right" | "auto";
    };
    switch (action) {
      case "equip":
      case "equipScroll": {
        const row = item();
        const h = hand(p.hand);
        await this.equipItem(actorId, row, h);
        const worn = await this.settle(() => this.wornIn(actorId, row.baseId, this.usesHand(row) ? h : "auto"));
        // Aetherius (14/11, teste da YuYu): pergaminho pelo EquipItemEx não aparecia na mão (o servidor
        // esperava o tempo todo sem o jogo confirmar). Sem confirmação, tenta o EquipItem do jogo.
        if (!worn && action === "equipScroll") {
          this.papyrus("Actor", "EquipItem", actorId, [this.espm(row.baseId), false, true]);
          await this.settle(() => this.wornIn(actorId, row.baseId, "auto"));
        }
        return { itemId: row.id };
      }
      case "unequip": {
        const row = item();
        hand(p.hand);
        this.papyrus("Actor", "UnequipItem", actorId, [this.espm(row.baseId), false, true]);
        await this.settle(() => !this.worn(actorId, row.baseId));
        return { itemId: row.id };
      }
      case "consume": {
        const row = item();
        const before = this.countOf(actorId, row.baseId);
        const message = await this.consume(actorId, characterId, row, p.operationId, true);
        await this.settle(() => this.countOf(actorId, row.baseId) < before);
        return message ? { message } : {};
      }
      case "learnTome": {
        const row = item();
        const spell = this.tomeSpell(this.record(row.baseId));
        if (spell === null || model.abilities.some(a => a.baseId === spell)) fail("ACTION_UNAVAILABLE", "Você já conhece esta magia.");
        this.papyrus("Actor", "AddSpell", actorId, [this.espm(spell!), true]);
        await this.removeItems(actorId, characterId, row.baseId, 1, "ui_learn_tome", p.operationId);
        return {};
      }
      case "destroy": {
        const row = item();
        if (p.confirmed !== true) fail("INVALID_PAYLOAD", "Confirme a destruição.");
        if (!Number.isSafeInteger(p.quantity) || p.quantity < 1 || p.quantity > row.count) fail("INSUFFICIENT_ITEMS", "Quantidade inválida.");
        await this.removeItems(actorId, characterId, row.baseId, p.quantity, "ui_destroy", p.operationId);
        return {};
      }
      case "drop": {
        const row = item();
        if (!Number.isSafeInteger(p.quantity) || p.quantity < 1 || p.quantity > row.count) fail("INSUFFICIENT_ITEMS", "Quantidade inválida.");
        if (row.equipped.length) fail("ACTION_UNAVAILABLE", "Desequipe o item antes de largar.");
        const before = this.countOf(actorId, row.baseId);
        if (typeof this.host.dropItem !== "function") fail("ACTION_UNAVAILABLE", "Servidor sem suporte a largar itens.");
        try {
          this.host.dropItem(actorId, row.baseId, p.quantity);
        } catch (e) {
          if (String((e as Error)?.message ?? e).includes("extra data")) {
            fail("ACTION_UNAVAILABLE", "Item encantado, envenenado, refinado ou desgastado não pode ser largado no chão. Guarde num baú ou destrua.");
          }
          fail("ACTION_UNAVAILABLE", "Este item não pode ser largado.");
        }
        await this.settle(() => this.countOf(actorId, row.baseId) < before);
        return {};
      }
      case "read": {
        // Abre o livro do jogo (BookMenu) no cliente (inclusive manuscritos via texto customizado).
        const row = item();
        const manuscriptText = this.manuscriptTextFor(row);
        if (openBookInClient(this.host, actorId, row.baseId, manuscriptText || undefined)) {
          return { itemId: row.id };
        }
        if (manuscriptText) {
          const text = manuscriptText.slice(0, 12000);
          return {
            itemId: row.id,
            text,
            nextTextOffset: manuscriptText.length > text.length ? text.length : null,
          };
        }
        this.papyrus("Actor", "EquipItem", actorId, [this.espm(row.baseId), false, true]);
        return { itemId: row.id };
      }
      case "applyPoison": {
        const row = item();
        const message = await this.applyPoisonItem(actorId, characterId, row, model, p.operationId, p.targetItemId);
        return { itemId: row.id, message };
      }
      case "openAlchemyKit": {
        item();
        const openFn = (globalThis as any).aetheriusOpenPortableAlchemy;
        if (typeof openFn !== "function") fail("ACTION_UNAVAILABLE", "Sistema de alquimia portatil indisponivel.");
        const res = await openFn(actorId);
        if (!res || !res.ok) fail("ACTION_UNAVAILABLE", res?.error || "Nao foi possivel abrir o Kit Alquimico Portatil.");
        return { openedAlchemyKit: true };
      }
      // favoriteChange: a bridge do cliente marca/desmarca o favorito no próprio jogo na hora
      // (a lista de FAVORITOS que a tela recarrega não traz mais o item desfavoritado).
      case "setFavorite": {
        const row = item();
        const favorite = this.bool(p.favorite);
        await this.setFavorite(characterId, row.favoriteId, favorite);
        return { itemId: row.id, favoriteChange: { id: row.id, favorite } };
      }
      case "setAbilityFavorite": {
        const row = this.ability(model, p.abilityId, action);
        const favorite = this.bool(p.favorite);
        await this.setFavorite(characterId, row.favoriteId, favorite);
        return { itemId: row.id, favoriteChange: { id: row.id, favorite } };
      }
      case "equipAbility": {
        const row = this.ability(model, p.abilityId, action);
        const h = hand(p.hand);
        // EquipSpell do servidor ensina a magia se ela não for conhecida: só chega aqui magia conhecida.
        const meta = this.record(row.baseId);
        const equipmentType = meta.fields.get("ETYP");
        // Skyrim.esm LeftHand. This also covers Q's auto/right on the five Lord hand spells.
        const leftOnly = equipmentType?.length === 4 &&
          (meta.toGlobal?.(equipmentType.readUInt32LE(0)) ?? equipmentType.readUInt32LE(0)) === 0x13f43;
        const source = row.equip.kind === "power" ? 2 : leftOnly || h === "left" ? 0 : 1;
        this.papyrus("Actor", "EquipSpell", actorId, [this.espm(row.baseId), source]);
        const slot = (["leftSpell", "rightSpell", "voiceSpell"] as const)[source];
        await this.settle(() => this.host.get(actorId, "equipment")?.[slot] === row.baseId);
        return { itemId: row.id };
      }
      case "unequipAbility": {
        const row = this.ability(model, p.abilityId, action);
        const h = hand(p.hand);
        // UnequipSpell: 0 mão esquerda, 1 mão direita, 2 voz (poder/grito). "auto" tira de todas as mãos.
        const slots = (row.equip.kind === "spell" ? (h === "auto" ? ["left", "right"] : [h]) : ["voice"]) as ("left" | "right" | "voice")[];
        const occupied = slots.filter(slot => this.host.get(actorId, "equipment")?.[`${slot}Spell`] === row.baseId);
        if (!occupied.length) fail("NOT_EQUIPPED", "Magia ou poder não está equipado nesta mão.");
        for (const slot of occupied) this.papyrus("Actor", "UnequipSpell", actorId, [this.espm(row.baseId), { left: 0, right: 1, voice: 2 }[slot]]);
        await this.settle(() => occupied.every(slot => this.host.get(actorId, "equipment")?.[`${slot}Spell`] !== row.baseId));
        return { itemId: row.id };
      }
      case "setHotkey": {
        const slot = this.slot(p.slot);
        if (typeof p.favoriteId !== "string" || !(await this.favoritesOf(characterId)).has(p.favoriteId)) fail("ITEM_NOT_OWNED", "Favorito inexistente.");
        await this.setHotkey(characterId, p.favoriteId, slot);
        return {};
      }
      case "activateHotkey": {
        const slot = this.slot(p.slot);
        const favoriteId = model.hotkeys[String(slot)];
        if (!favoriteId) fail("ACTION_UNAVAILABLE", "Nenhum favorito neste atalho.");
        const row = [...model.items, ...model.abilities].find(r => r.favoriteId === favoriteId);
        if (!row) fail("ITEM_NOT_OWNED", "O favorito deste atalho não está mais com você.");
        let message: string | void;
        if (row!.id.startsWith("ability:")) {
          this.papyrus("Actor", "EquipSpell", actorId, [this.espm(row!.baseId), row!.equip.kind === "power" ? 2 : 1]);
        } else if (row!.actions.includes("consume")) {
          message = await this.consume(actorId, characterId, row!, p.operationId);
        } else if (row!.actions.includes("applyPoison")) {
          message = await this.applyPoisonItem(actorId, characterId, row!, model, p.operationId);
        } else if (row!.actions.includes("equip") || row!.actions.includes("equipScroll")) {
          await this.equipItem(actorId, row!, "auto");
        } else {
          fail("ACTION_UNAVAILABLE", "Este favorito não pode ser usado por atalho.");
        }
        return message ? { itemId: row!.id, message } : { itemId: row!.id };
      }
    }
    return fail("ACTION_UNAVAILABLE", "Ação desconhecida.");
  }

  /**
   * Equipar e consumir rodam no cliente do jogador (snippet do Papyrus do servidor) e
   * voltam como atualização de equipamento/inventário. Espera isso chegar (até
   * SETTLE_MS) para a resposta já refletir o estado novo: sem isso a tela atualizava
   * antes do jogo, mostrava o item como antes e o próximo clique fazia a coisa errada.
   */
  private async settle(done: () => boolean): Promise<boolean> {
    for (let waited = 0; waited < SETTLE_MS; waited += SETTLE_POLL_MS) {
      try { if (done()) return true; } catch { /* estado nativo momentaneamente ilegível */ }
      await new Promise(resolve => setTimeout(resolve, SETTLE_POLL_MS));
    }
    return false;
  }

  private entries(actorId: number): any[] {
    const entries = this.host.get(actorId, "inventory")?.entries;
    return Array.isArray(entries) ? entries : [];
  }

  private wornMap(equipment: any): Map<number, { right: boolean; left: boolean }> {
    const map = new Map<number, { right: boolean; left: boolean }>();
    const entries = equipment?.inv?.entries;
    if (!Array.isArray(entries)) return map;
    for (const e of entries) {
      if (!e || !Number.isSafeInteger(e.baseId) || !(e.worn || e.wornLeft)) continue;
      const slot = map.get(e.baseId) || { right: false, left: false };
      if (e.worn) slot.right = true;
      if (e.wornLeft) slot.left = true;
      map.set(e.baseId, slot);
    }
    return map;
  }

  private worn(actorId: number, baseId: number): boolean {
    return this.wornMap(this.host.get(actorId, "equipment")).has(baseId);
  }

  /** Vestido na mão pedida (auto = em qualquer lugar). */
  private wornIn(actorId: number, baseId: number, hand: "left" | "right" | "auto"): boolean {
    const slot = this.wornMap(this.host.get(actorId, "equipment")).get(baseId);
    return !!slot && (hand === "auto" ? slot.right || slot.left : slot[hand]);
  }

  private countOf(actorId: number, baseId: number): number {
    return this.entries(actorId).filter(e => e?.baseId === baseId).reduce((sum, e) => sum + (Number(e.count) || 0), 0);
  }

  private ability(model: Model, abilityId: unknown, action: string): Row {
    const row = model.abilities.find(r => r.id === abilityId);
    if (!row) fail("ITEM_NOT_OWNED", "Você não conhece esta magia.");
    if (!row!.actions.includes(action)) fail("ACTION_UNAVAILABLE", "Ação indisponível para esta magia.");
    return row!;
  }

  private usesHand(row: Row): boolean {
    return !row.equip.twoHanded && ["oneHand", "staff", "scroll"].includes(row.equip.kind);
  }

  private async equipItem(actorId: number, row: Row, hand: "left" | "right" | "auto"): Promise<void> {
    // EquipItemEx: slot 0 = padrão do jogo, 1 = mão direita, 2 = mão esquerda.
    const usesHand = this.usesHand(row);
    const slot = usesHand ? ({ auto: 0, right: 1, left: 2 } as const)[hand] : 0;
    // Trocar de mão a única cópia: tira da mão em que está, ESPERA o jogo confirmar e só
    // então põe na outra. EquipItemEx direto na outra mão não movia a arma, e mandar os
    // dois juntos só desequipava (o jogo descartava o segundo no meio da troca).
    // Aetherius (13/11): conta todas as cópias do item, não só a da linha. Refino separa as
    // entradas (adaga comum e adaga I são linhas de 1); com row.count a segunda adaga tirava a
    // primeira da outra mão em vez de empunhar as duas.
    if (usesHand && hand !== "auto" && this.countOf(actorId, row.baseId) === 1) {
      const other = hand === "left" ? "right" : "left";
      if (this.wornIn(actorId, row.baseId, other)) {
        this.papyrus("Actor", "UnequipItem", actorId, [this.espm(row.baseId), false, true]);
        await this.settle(() => !this.wornIn(actorId, row.baseId, other));
      }
    }
    // Aetherius (13/11): cópias diferentes do mesmo item (refino no extra health). O EquipItemEx só
    // leva o baseId e o jogo pega a cópia sem extras: clicar na adaga I equipava a comum, e com a I
    // na mão a comum não entrava. Aí o bridge do cliente equipa a cópia exata (aetheriusEquipInstance).
    const copies = this.entries(actorId).filter((e: any) => e?.baseId === row.baseId);
    const tiers = new Set(copies.map((e: any) => refineTierOf(e.health)));
    const wanted = copies.find((e: any) => refineTierOf(e.health) === (row.refineTier || 0));
    const userId = this.host.getUserByActor?.(actorId);
    if (tiers.size > 1 && wanted && typeof userId === "number" && userId >= 0 && typeof this.host.sendCustomPacket === "function") {
      this.host.sendCustomPacket(userId, JSON.stringify({ customPacketType: "aetheriusEquipInstance",
        desc: String(this.host.getDescFromId(row.baseId)), health: typeof wanted.health === "number" ? wanted.health : null, slot }));
      return;
    }
    this.papyrus("Actor", "EquipItemEx", actorId, [this.espm(row.baseId), slot, false, true]);
  }

  // Equipar poção/ingrediente é como o Skyrim consome: o cliente come, e o
  // servidor tira o item e aplica o efeito (MpActor::OnEquip). O ledger não é
  // tocado aqui: comida o survival já baixa (mp.onEatItem), e o resto o login
  // acerta (inventory-service.syncInventoryToClient baixa o que foi gasto).
  private static readonly HEAL_EFFECT_KEYS = new Set(["skyrim.esm|03eb15", "skyrim.esm|03eb18"]);

  private craftedPotionData(row: Row, healMultiplier = 1, targetHand?: "left" | "right", weaponBaseId?: number): {
    packet: string;
    effectKeys: string[];
    toxicityMultiplier: number;
    effects: Array<{ plugin: string; localFormId: number; magnitude: number; duration: number; area: number }>;
  } | null {
    const spec = (globalThis as {
      aetheriusGetCraftedAlchemySpec?: (b: number, n: string) => {
        name?: string;
        poison?: boolean;
        mastery?: boolean;
        toxicityMultiplier?: number;
        effects?: Array<{ effectKey?: string; magnitude?: number; duration?: number; area?: number; removed?: boolean }>;
      };
    }).aetheriusGetCraftedAlchemySpec?.(row.baseId, row.name);
    if (!spec || !Array.isArray(spec.effects)) return null;
    const effectKeys: string[] = [];
    const effects = spec.effects
      .filter(e => !e.removed)
      .map(e => {
        const [plugin, hex] = String(e.effectKey || "").split("|");
        const localFormId = parseInt(hex, 16);
        const normKey = `${plugin}|${String(hex || "").toUpperCase().padStart(6, "0")}`;
        if (plugin && Number.isFinite(localFormId) && localFormId > 0) effectKeys.push(normKey);
        const rawMag = Number(e.magnitude || 0);
        const isHeal = !spec.poison && AetheriusInventoryService.HEAL_EFFECT_KEYS.has(normKey.toLowerCase());
        const magnitude = isHeal && healMultiplier < 1 ? Math.max(0.1, Math.round(rawMag * healMultiplier * 10) / 10) : rawMag;
        return {
          plugin,
          localFormId,
          magnitude,
          duration: Math.max(0, Math.round(Number(e.duration || 0))),
          area: Math.max(0, Math.round(Number(e.area || 0))),
        };
      })
      .filter(e => e.plugin && Number.isFinite(e.localFormId) && e.localFormId > 0);
    if (effects.length === 0) return null;
    return {
      packet: JSON.stringify({
        customPacketType: "aetheriusApplyCraftedPotion",
        name: spec.name || row.name,
        poison: Boolean(spec.poison),
        ...(targetHand ? { hand: targetHand } : {}),
        ...(weaponBaseId && weaponBaseId > 0 ? { weaponBaseId } : {}),
        effects,
      }),
      effectKeys,
      toxicityMultiplier: typeof spec.toxicityMultiplier === "number" && spec.toxicityMultiplier > 0 && spec.toxicityMultiplier < 1
        ? spec.toxicityMultiplier
        : 1,
      effects,
    };
  }

  private craftedPotionPacket(row: Row): string | null {
    return this.craftedPotionData(row, 1)?.packet || null;
  }

  private vanillaPotionDetails(baseId: number, healMultiplier = 1, isPoison = false, targetHand?: "left" | "right", weaponBaseId?: number): {
    effectKeys: string[];
    fallbackTier: number;
    scaledPacket: string | null;
    name: string;
    serverEffects: Array<{ effectId: number; magnitude: number; duration: number; area: number }>;
    effects: Array<{ plugin: string; localFormId: number; magnitude: number; duration: number; area: number }>;
  } {
    const out: {
      effectKeys: string[];
      fallbackTier: number;
      scaledPacket: string | null;
      name: string;
      serverEffects: Array<{ effectId: number; magnitude: number; duration: number; area: number }>;
      effects: Array<{ plugin: string; localFormId: number; magnitude: number; duration: number; area: number }>;
    } = { effectKeys: [], fallbackTier: 1, scaledPacket: null, name: "", serverEffects: [], effects: [] };
    try {
      const lookup = this.host.lookupEspmRecordById?.(baseId);
      const rec = lookup?.record;
      if (!rec) return out;
      let goldValue = 0;
      const fields: Array<{ type: string; data: Uint8Array }> = rec.fields || [];
      const effects: Array<{ plugin: string; localFormId: number; magnitude: number; duration: number; area: number }> = [];
      let pendingEffId = 0;
      for (const f of fields) {
        const b = Buffer.from(f.data);
        if (f.type === "FULL" && b.length > 0) {
          out.name = decodeGameText(b);
        } else if (f.type === "ENIT" && b.length >= 4) {
          goldValue = b.readInt32LE(0);
        } else if (f.type === "EFID" && b.length >= 4) {
          const rawId = b.readUInt32LE(0);
          pendingEffId = typeof lookup.toGlobalRecordId === "function" ? Number(lookup.toGlobalRecordId(rawId)) || rawId : rawId;
        } else if (f.type === "EFIT" && b.length >= 12 && pendingEffId > 0) {
          const effDesc = String(this.host.getDescFromId?.(pendingEffId) || "");
          const effLook = this.host.lookupEspmRecordById?.(pendingEffId);
          let plugin = String(effLook?.pluginName || "");
          let localFormId = Number(effLook?.localFormId || 0);
          if ((!plugin || !localFormId) && effDesc.includes(":")) {
            const sep = effDesc.indexOf(":");
            const hexPart = effDesc.slice(0, sep).trim();
            const plugPart = effDesc.slice(sep + 1).trim();
            if (!plugin && plugPart) plugin = plugPart;
            if (!localFormId && hexPart) {
              const parsed = parseInt(hexPart, 16);
              if (Number.isFinite(parsed) && parsed > 0) localFormId = parsed;
            }
          }
          if (!localFormId) localFormId = pendingEffId & 0x00ffffff;
          if (plugin && localFormId > 0) {
            const hex = localFormId.toString(16).toUpperCase().padStart(6, "0");
            const normKey = `${plugin}|${hex}`;
            out.effectKeys.push(normKey);
            const rawMag = b.readFloatLE(0);
            const area = b.readUInt32LE(4);
            const dur = b.readUInt32LE(8);
            const isHeal = !isPoison && AetheriusInventoryService.HEAL_EFFECT_KEYS.has(normKey.toLowerCase());
            const magnitude = isHeal && healMultiplier < 1 ? Math.max(0.1, Math.round(rawMag * healMultiplier * 10) / 10) : rawMag;
            effects.push({ plugin, localFormId, magnitude, duration: dur, area });
            out.serverEffects.push({ effectId: pendingEffId, magnitude, duration: dur, area });
          } else if (effDesc) {
            out.effectKeys.push(effDesc);
          }
          pendingEffId = 0;
        }
      }
      out.effects = effects;
      out.fallbackTier = goldValue >= 600 ? 5 : goldValue >= 300 ? 4 : goldValue >= 150 ? 3 : goldValue >= 60 ? 2 : 1;
      if ((isPoison || healMultiplier < 1) && effects.length > 0) {
        out.scaledPacket = JSON.stringify({
          customPacketType: "aetheriusApplyCraftedPotion",
          name: out.name || (isPoison ? "Veneno" : "Poção"),
          poison: isPoison,
          ...(targetHand ? { hand: targetHand } : {}),
          ...(weaponBaseId && weaponBaseId > 0 ? { weaponBaseId } : {}),
          effects,
        });
      }
    } catch {
      // Fallback para tier 1 se registro não puder ser inspecionado.
    }
    return out;
  }

  private async applyPoisonItem(
    actorId: number,
    characterId: string,
    row: Row,
    model: Model,
    operationId: string,
    targetItemId?: unknown,
  ): Promise<string> {
    const equippedWeapons = model.items.filter(r => r.equipped.length && r.category === "weapons" && ["oneHand", "twoHand", "bow", "crossbow"].includes(r.equip.kind));
    if (!equippedWeapons.length) fail("ACTION_UNAVAILABLE", "Empunhe uma arma para aplicar o veneno.");
    let targetWeapon: Row | undefined;
    if (typeof targetItemId === "string" && targetItemId.trim()) {
      targetWeapon = equippedWeapons.find(r => r.id === targetItemId);
      if (!targetWeapon) fail("ACTION_UNAVAILABLE", "A arma selecionada não está mais equipada.");
    } else {
      targetWeapon = equippedWeapons.find(r => r.equipped.includes("right")) || equippedWeapons[0];
    }
    const targetHand: "left" | "right" = targetWeapon.equipped.includes("left") && !targetWeapon.equipped.includes("right") ? "left" : "right";
    const doseBonus = Math.max(0, Number(this.host.get?.(actorId, "aetheriusPoisonDoseBonus")) || 0);
    const totalCharges = 1 + doseBonus;

    const craftedData = this.craftedPotionData(row, 1, targetHand, targetWeapon.baseId);
    if (craftedData) {
      if (!this.removeNamedItemFromHost(actorId, row.baseId, row.name, 1, false)) {
        await this.removeItems(actorId, characterId, row.baseId, 1, "Veneno alquímico aplicado pela UI", `poison:${operationId}`);
      }
      (globalThis as any).aetheriusRegisterWeaponPoison?.(actorId, {
        weaponBaseId: targetWeapon.baseId,
        name: row.name,
        charges: totalCharges,
        effects: craftedData.effects,
      });
      const userId = this.host.getUserByActor(actorId);
      if (typeof userId === "number" && userId >= 0) {
        this.host.sendCustomPacket(userId, craftedData.packet);
        this.host.sendCustomPacket(userId, JSON.stringify({ customPacketType: "aetheriusAlchemySound", kind: "poison", learned: false }));
      }
      console.log(`[AetheriusInventory] applyPoison mode=crafted actor=0x${actorId.toString(16)} item=${row.baseId}("${row.name}") weapon=${targetWeapon.baseId}("${targetWeapon.name}") effects=${craftedData.effects.length}`);
      return `Veneno aplicado em ${targetWeapon.name}.`;
    }

    const vanillaPoison = this.vanillaPotionDetails(row.baseId, 1, true, targetHand, targetWeapon.baseId);
    if (vanillaPoison.scaledPacket) {
      try {
        await this.removeItems(actorId, characterId, row.baseId, 1, "Veneno aplicado pela UI", `poison:${operationId}`);
      } catch (err) {
        if (!this.removeNamedItemFromHost(actorId, row.baseId, row.name, 1, true)) throw err;
      }
      (globalThis as any).aetheriusRegisterWeaponPoison?.(actorId, {
        weaponBaseId: targetWeapon.baseId,
        name: row.name || vanillaPoison.name || "Veneno",
        charges: totalCharges,
        effects: vanillaPoison.effects,
      });
      const userId = this.host.getUserByActor(actorId);
      if (typeof userId === "number" && userId >= 0) {
        this.host.sendCustomPacket(userId, vanillaPoison.scaledPacket);
        this.host.sendCustomPacket(userId, JSON.stringify({ customPacketType: "aetheriusAlchemySound", kind: "poison", learned: false }));
      }
      console.log(`[AetheriusInventory] applyPoison mode=vanilla actor=0x${actorId.toString(16)} item=${row.baseId}("${row.name}") weapon=${targetWeapon.baseId}("${targetWeapon.name}") effects=${vanillaPoison.effects.length}`);
      return `Veneno aplicado em ${targetWeapon.name}.`;
    }

    console.log(`[AetheriusInventory] applyPoison mode=fallbackEquip actor=0x${actorId.toString(16)} item=${row.baseId}("${row.name}") weapon=${targetWeapon.baseId}("${targetWeapon.name}")`);
    this.papyrus("Actor", "EquipItem", actorId, [this.espm(row.baseId), false, false]);
    return `Aplicando veneno em ${targetWeapon.name}...`;
  }

  // Aetherius (23/11): a poção bebida pela tela também precisa valer no servidor. Só o efeito no jogo
  // do jogador fazia a vida/magicka subir lá e o servidor desfazia (CropRegeneration). Aplica o mesmo
  // efeito do atalho (binding nativo aetheriusApplyPotion): baseId do ALCH ou a lista de efeitos.
  private applyPotionOnServer(actorId: number, value: number | { effects: Array<{ effectId: number; magnitude: number; duration: number; area: number }> }): void {
    try {
      this.host.set(actorId, "aetheriusApplyPotion", value);
    } catch (error) {
      console.error("[AetheriusUI] efeito da poção não aplicado no servidor", actorId.toString(16), (error as Error)?.message || error);
    }
  }

  private craftedServerEffects(row: Row, healMultiplier: number): Array<{ effectId: number; magnitude: number; duration: number; area: number }> {
    const parsed = this.craftedPotionData(row, healMultiplier);
    if (!parsed) return [];
    const out: Array<{ effectId: number; magnitude: number; duration: number; area: number }> = [];
    try {
      const packet = JSON.parse(parsed.packet) as { effects?: Array<{ plugin: string; localFormId: number; magnitude: number; duration: number; area: number }> };
      for (const e of packet.effects || []) {
        const effectId = Number(this.host.getIdFromDesc?.(`${e.localFormId.toString(16)}:${e.plugin}`));
        if (Number.isSafeInteger(effectId) && effectId > 0) out.push({ effectId, magnitude: e.magnitude, duration: e.duration, area: e.area });
      }
    } catch { /* sem efeitos para o servidor */ }
    return out;
  }

  private removeNamedItemFromHost(actorId: number, baseId: number, name: string, count: number, allowUnnamedFallback = false): boolean {
    const inv = this.host.get(actorId, "inventory");
    const entries: Array<Record<string, unknown>> = Array.isArray(inv?.entries) ? inv.entries.map((e: any) => ({ ...e })) : [];
    const targetName = String(name || "").slice(0, 120);
    let idx = entries.findIndex(e =>
      Number(e.baseId) === baseId &&
      String(e.name || "").slice(0, 120) === targetName &&
      Number(e.count || 0) >= count &&
      !e.worn && !e.wornLeft
    );
    if (idx < 0 && allowUnnamedFallback) {
      idx = entries.findIndex(e =>
        Number(e.baseId) === baseId &&
        !String(e.name || "").trim() &&
        Number(e.count || 0) >= count &&
        !e.worn && !e.wornLeft
      );
    }
    if (idx < 0) return false;
    const next = Number(entries[idx].count || 0) - count;
    if (next > 0) entries[idx].count = next;
    else entries.splice(idx, 1);
    this.host.set(actorId, "inventory", { entries });
    return true;
  }

  private ingredientTasteMessage(name: string): string {
    const cleanName = String(name || "o ingrediente").trim();
    const lower = cleanName.toLowerCase();
    if (/raiz|root|tub[eé]rculo|bulbo/.test(lower)) {
      return `Você prova ${cleanName}: tem um gosto terroso.`;
    }
    if (/flor|folha|erva|musgo|lavanda|trigo|l[ií]rio|camp[âa]nula|cardos?/.test(lower)) {
      return `Você prova ${cleanName}: tem um sabor herbáceo e leve.`;
    }
    if (/cogumelo|fungo|amanita|coroa|chap[eé]u|banquinho|orelha|mora/.test(lower)) {
      return `Você prova ${cleanName}: tem um gosto úmido de fungo.`;
    }
    if (/sal|p[oó]|cinza|farinha|pedra|cristal|gema|min[eé]rio/.test(lower)) {
      return `Você prova ${cleanName}: tem um sabor mineral áspero.`;
    }
    if (/carne|cora[çc][aã]o|olho|garra|dente|ovo|asa|asa de|bico|cauda|pele|escamas?|peixe|carpa|salm[ãa]o|abelha|borboleta|vagalume|lib[eé]lula/.test(lower)) {
      return `Você prova ${cleanName}: tem um sabor orgânico marcante, sem efeito aparente.`;
    }
    return `Você prova ${cleanName}: o sabor não revela nenhum efeito evidente.`;
  }

  private async consume(actorId: number, characterId: string, row: Row, operationId: string, fromInventory = false): Promise<string | void> {
    // Aetherius (05/11): poção (ALCH sem a flag de comida 0x2) com abSilent=true não era bebida pelo jogo
    // (comida e ingrediente funcionavam; `player.equipitem` no console também). Poção vai sem o silencioso.
    const meta = this.record(row.baseId);
    const flags = meta.type === "ALCH" ? this.potionFlags(meta) : 0;
    const potion = meta.type === "ALCH" && !(flags & 0x2);
    // A UI e os atalhos precisam consultar a mesma política de EatItem ANTES
    // de consumir/aplicar no cliente, evitando cura local desfeita pelo host.
    const vampireHealing = (globalThis as any).mp?.__aetheriusVampireHealing;
    if (potion && vampireHealing?.canConsume(actorId, row.baseId) === false) {
      fail("ACTION_UNAVAILABLE", "Poções de cura não restauram a vida de vampiros. Beba sangue.");
    }
    // Aetherius: provar ingrediente (sem efeito) só com a Alquimia das profissões ligada.
    if (meta.type === "INGR" && typeof (globalThis as any).aetheriusApplyPotionToxicity === "function") {
      await this.removeItems(actorId, characterId, row.baseId, 1, "Ingrediente provado", `consume:${operationId}`);
      const tasteMessage = this.ingredientTasteMessage(row.name || meta.name);
      try {
        const userId = this.host.getUserByActor(actorId);
        if (typeof userId === "number" && userId >= 0) {
          this.host.sendCustomPacket(userId, JSON.stringify({ customPacketType: "aetheriusNotification", text: tasteMessage }));
        }
      } catch {
        // Notificação nativa é best-effort; a UI do inventário também recebe tasteMessage.
      }
      return tasteMessage;
    }
    // Aetherius (06/11): pelo inventário da UI a poção é bebida como comida, sem animação, sem a mensagem
    // de "equipada" e com o inventário (e a pose da bolsa) aberto: o servidor tira 1 do inventário e o
    // bridge do client aplica os efeitos na hora (CastSpellImmediate). Venenos (0x20000) não chegam aqui.
    // Atalhos 1–9 continuam no EquipItem, com a animação de beber.
    if (potion && (globalThis as any).aetheriusIsWhiteHoney?.(row.baseId)) {
      if (!this.removeNamedItemFromHost(actorId, row.baseId, row.name, 1)) {
        await this.removeItems(actorId, characterId, row.baseId, 1, "Elixir de Purificação bebido pela UI", `consume:${operationId}`);
      }
      (globalThis as any).aetheriusConsumeWhiteHoney?.(actorId);
      (globalThis as any).aetheriusAlchemyCatalog2?.onWhiteHoneyPurify?.(actorId);
      (globalThis as any).aetheriusPurifyPsychedelicMoon?.(actorId);
      try {
        const userId = this.host.getUserByActor(actorId);
        if (typeof userId === "number" && userId >= 0) {
          this.host.sendCustomPacket(userId, JSON.stringify({
            customPacketType: "aetheriusDispelAllSpells",
          }));
          this.host.sendCustomPacket(userId, JSON.stringify({
            customPacketType: "aetheriusApplyCraftedPotion",
            name: row.name || "Elixir de Purificação",
            poison: false,
            effects: [
              { plugin: "GuildAlchemy.esp", localFormId: 0x810, magnitude: 9999, duration: 0, area: 0 },
              { plugin: "Skyrim.esm", localFormId: 0x109ADD, magnitude: 0, duration: 0, area: 0 },
            ],
          }));
          this.host.sendCustomPacket(userId, JSON.stringify({
            customPacketType: "aetheriusAlchemySound",
            kind: "potion",
            learned: false,
          }));
        }
      } catch (error) {
        console.error("[AetheriusUI] Elixir de Purificação consumido mas pacote de limpeza falhou", actorId.toString(16), error);
      }
      return;
    }

    const toxState = potion ? (globalThis as any).aetheriusGetActorToxicityState?.(actorId) : null;
    if (potion && toxState?.blocked) {
      fail("ACTION_UNAVAILABLE", "Toxicidade em colapso! Beba um Elixir de Purificação ou aguarde desintoxicar.");
    }
    const baseHealMult = typeof toxState?.healMultiplier === "number" ? toxState.healMultiplier : 1;
    const necroticHealMult = Number((globalThis as any).aetheriusAlchemyCatalog2?.getHealingReceivedMultiplier?.(actorId) ?? 1);
    const healMult = Math.max(0.1, Math.round(baseHealMult * necroticHealMult * 1000) / 1000);

    const craftedData = potion ? this.craftedPotionData(row, healMult) : null;
    if (potion && craftedData) {
      if (!this.removeNamedItemFromHost(actorId, row.baseId, row.name, 1)) {
        await this.removeItems(actorId, characterId, row.baseId, 1, "Poção alquímica bebida pela UI", `consume:${operationId}`);
      }
      (globalThis as any).aetheriusApplyPotionToxicity?.(actorId, craftedData.effectKeys, 1, 0, craftedData.toxicityMultiplier);
      const specForCat2 = (globalThis as any).aetheriusGetCraftedAlchemySpec?.(row.baseId, row.name);
      if (specForCat2?.effects?.length) {
        const c2Res = (globalThis as any).aetheriusAlchemyCatalog2?.onPotionConsumed?.(actorId, specForCat2.effects, {
          sourceName: row.name,
          characterKey: characterId,
        });
        if (c2Res?.extraToxicity > 0 && typeof (globalThis as any).aetheriusAddRawToxicity === "function") {
          (globalThis as any).aetheriusAddRawToxicity(actorId, c2Res.extraToxicity);
        }
      }
      const craftedEffects = this.craftedServerEffects(row, healMult);
      if (craftedEffects.length) this.applyPotionOnServer(actorId, { effects: craftedEffects });
      try {
        const userId = this.host.getUserByActor(actorId);
        if (typeof userId === "number" && userId >= 0) this.host.sendCustomPacket(userId, craftedData.packet);
      } catch (error) {
        console.error("[AetheriusUI] poção alquímica removida mas efeito não enviado", actorId.toString(16), row.baseId.toString(16), error);
      }
      return;
    }
    if (potion && fromInventory) {
      const vanillaInfo = this.vanillaPotionDetails(row.baseId, healMult);
      const blood = (globalThis as any).mp?.__aetheriusBloodReserve;
      const receipt = blood?.beginUiPotion(actorId, row.baseId, operationId, characterId);
      let consumed = false;
      try {
        await this.removeItems(actorId, characterId, row.baseId, 1, "Poção bebida pela UI", `consume:${operationId}`);
        consumed = true;
      } finally {
        // O recibo confere a baixa nativa, a sessão e a concessão e só pode ser
        // encerrado uma vez. Este caminho NÃO dispara onEatItem artificialmente.
        if (receipt && receipt.finish(consumed) !== true && consumed) {
          console.warn("[AetheriusUI] Poção de sangue consumida sem crédito confirmado.");
        }
      }
      (globalThis as any).aetheriusApplyPotionToxicity?.(actorId, vanillaInfo.effectKeys, vanillaInfo.fallbackTier, row.baseId);
      (globalThis as any).aetheriusConsumePsychedelicMoon?.(actorId, row.baseId);
      // Com toxicidade a cura vem reduzida (scaledPacket): o servidor aplica os mesmos valores reduzidos.
      if (vanillaInfo.scaledPacket && vanillaInfo.serverEffects.length) this.applyPotionOnServer(actorId, { effects: vanillaInfo.serverEffects });
      else this.applyPotionOnServer(actorId, row.baseId);
      // A VM do servidor não tem Form.SendModEvent: vai por customPacket e o client repassa ao bridge.
      try {
        const userId = this.host.getUserByActor(actorId);
        if (typeof userId === "number" && userId >= 0) {
          if (vanillaInfo.scaledPacket) {
            this.host.sendCustomPacket(userId, vanillaInfo.scaledPacket);
          } else {
            this.host.sendCustomPacket(userId, JSON.stringify({ customPacketType: "aetheriusApplyPotion", desc: String(this.host.getDescFromId(row.baseId)) }));
          }
        }
      } catch (error) {
        console.error("[AetheriusUI] poção removida mas efeito não enviado", actorId.toString(16), row.baseId.toString(16), error);
      }
      return;
    }
    if (potion) {
      const vanillaInfo = this.vanillaPotionDetails(row.baseId, 1);
      (globalThis as any).aetheriusApplyPotionToxicity?.(actorId, vanillaInfo.effectKeys, vanillaInfo.fallbackTier, row.baseId);
    }
    this.papyrus("Actor", "EquipItem", actorId, [this.espm(row.baseId), false, !potion]);
  }

  private async removeItems(actorId: number, characterId: string, baseId: number, count: number, reason: string, operationId: string): Promise<void> {
    const ledger = this.ledger();
    if (!ledger) fail("ACTION_UNAVAILABLE", "Ledger de inventário indisponível (gamemode carregando).");
    await ledger!.removeFromActor(actorId, characterId, baseId, count, reason, "ui-core", `ui-core:${characterId}:${operationId}`);
  }

  private async setFavorite(characterId: string, favoriteId: string, favorite: boolean): Promise<void> {
    if (favorite) {
      await this.pool.query("INSERT INTO gameplay_inventory_favorites (character_id, favorite_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [characterId, favoriteId]);
    } else {
      await this.pool.query("DELETE FROM gameplay_inventory_favorites WHERE character_id = $1 AND favorite_id = $2", [characterId, favoriteId]);
    }
    this.favorites.delete(characterId);
  }

  private async setHotkey(characterId: string, favoriteId: string, slot: number): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("UPDATE gameplay_inventory_favorites SET hotkey = NULL WHERE character_id = $1 AND (hotkey = $2 OR favorite_id = $3)", [characterId, slot, favoriteId]);
      const res = await client.query("UPDATE gameplay_inventory_favorites SET hotkey = $2 WHERE character_id = $1 AND favorite_id = $3", [characterId, slot, favoriteId]);
      if (res.rowCount !== 1) fail("ITEM_NOT_OWNED", "Favorito inexistente.");
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
      this.favorites.delete(characterId);
    }
  }

  // ── Utilidades ───────────────────────────────────────────────────────────

  private papyrus(className: string, method: string, actorId: number, args: unknown[]): void {
    this.host.callPapyrusFunction("method", className, method, { type: "form", desc: this.host.getDescFromId(actorId) }, args);
  }

  private espm(baseId: number) {
    return { type: "espm", desc: this.host.getDescFromId(baseId) };
  }

  private requireCharacter(actorId: number): CharacterRef {
    const ref = this.directory(actorId);
    if (!ref) fail("NOT_READY", "Personagem ainda carregando. Tente novamente em instantes.");
    return ref!;
  }

  private object(payload: unknown, allowed: string[]): any {
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).some(key => !allowed.includes(key))) fail("INVALID_PAYLOAD", "Solicitação inválida.");
    return payload;
  }

  private identifier(value: unknown): void {
    if (typeof value !== "string" || !/^[A-Za-z0-9._:-]{1,100}$/.test(value)) fail("INVALID_PAYLOAD", "Identificador inválido.");
  }

  private bool(value: unknown): boolean {
    if (typeof value !== "boolean") fail("INVALID_PAYLOAD", "Valor inválido.");
    return value as boolean;
  }

  private slot(value: unknown): number {
    if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 9) fail("INVALID_PAYLOAD", "Atalho inválido.");
    return value as number;
  }
}
