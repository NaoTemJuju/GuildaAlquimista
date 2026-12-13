import { ContainerChangedEvent, EquipEvent, FormType, Game, ObjectReference } from "skyrimPlatform";
import { getInventory } from "../../sync/inventory";
import { NativeMapControl } from "./nativeMapControl";
import { EmoteControl } from "./emoteControl";
import { ContainerControl } from "./containerControl";
import { SpellSchoolProjection } from "./spellSchoolProjection";
import { MsgType } from "../../messages";
import { decodeEnvelope, validateEnvelope, utf8ByteLength, MAX_ENVELOPE_BYTES, type UiEnvelope } from "../../../vendor/aetherius-ui-core/shared/protocol";
import { logTrace } from "../../logging";
import { getScreenResolution } from "../../view/formView";
import { CustomPacketMessage } from "../messages/customPacketMessage";
import { ClientListener, CombinedController, Sp } from "./clientListener";
import { NetworkingService } from "./networkingService";
import * as fs from "node:fs";

const PACKET_SESSION = "aetherius-ui:v1:session";
const PACKET_REQUEST = "aetherius-ui:v1:request";
const PACKET_MESSAGE = "aetherius-ui:v1:message";
const PACKET_REFINE_OPEN = "aetheriusRefineOpen";
const FROM_VIEW = "AetheriusUI.FromView";
const TO_VIEW = "AetheriusUI.ToView";
const FOCUS_STATE = "AetheriusUI.FocusState";

// Teclas 1–9 (DirectInput 0x02–0x0A) dos atalhos de FAVORITOS da UI, e os
// modificadores que indicam atalho de outro mod (Shift/Ctrl/Alt + número).
const PLAYER_FORM_ID = 0x14;
const INVENTORY_NOTIFY_DELAY_MS = 300;
const INVENTORY_OPEN_KEY = "aetheriusInventoryOpen";
const INVENTORY_CLOSE_KEY = "aetheriusInventoryCloseRequest";
const HOTKEY_FIRST_SCANCODE = 0x02;
const MODIFIER_SCANCODES = [0x2a, 0x36, 0x1d, 0x9d, 0x38, 0xb8];
const DEFAULT_ACTIVATE_SCANCODE = 0x12; // E
const RESEARCH_AIMED_STORAGE_KEY = "aetheriusResearchAimedUntil";
const RESEARCH_PROMPT_LABEL = "Mesa de Pesquisa";
const RESEARCH_TARGETS = [
  {
    plugin: "EnemyModsGhostshelfKeep.esp",
    cellLocalId: 0x874ae1,
    refLocalId: 0x93fcdf,
    baseLocalId: 0x7fae33,
    fallbackX: -709.54,
    fallbackY: 54.49,
    fallbackZ: -268.98,
  },
];

// Registros SOUN nativos do Skyrim.esm (Sound.from exige Form tipo SOUN, não SNDR).
const ALCHEMY_TABLE_SOUNDS = [0x0005178a, 0x0005178b, 0x00044bac, 0x00044bad]; // PHYBottleSmallH, PHYBottleSmallL, PHYBottleH, PHYBottleL
const ALCHEMY_TABLE_SOUND_INTERVAL_MS = 4500;
const ALCHEMY_POTION_SOUND = 0x00035227; // ITMPotionUp
const ALCHEMY_POISON_SOUND = 0x00035228; // ITMPotionDown
const ALCHEMY_FAIL_SOUND = 0x00022472;   // MAGFail
const ALCHEMY_LEARN_SOUND = 0x00018538;  // UISkillIncrease
const ALCHEMY_MOVEMENT_CONTROLS = ["Forward", "Back", "Strafe Left", "Strafe Right", "Jump", "Sprint", "Ready Weapon", "Sneak"];

// SkyDeath (server/gamemode/skydeath): ferido ou espírito não usa o TAB (bolsa, feitiços).
const SKYDEATH_MENU_LOCKS: Record<string, string> = {
  DOWNED: "Ferido: o menu fica fechado até você ser erguido.",
  GHOST: "Espírito: o menu fica fechado até você voltar ao corpo.",
};

export class AetheriusUiService extends ClientListener {
  private sessionId: string | null = null;
  private characterName = "";
  private coreFocused = false;
  private readonly hotkeysDown = new Set<number>();
  private hotkeySequence = 0;
  private coreSnapshot: UiEnvelope | null = null;
  private readonly nativeMap: NativeMapControl;
  private readonly emotes: EmoteControl;
  private readonly container: ContainerControl;
  private readonly spellSchools: SpellSchoolProjection;
  private diagnosticsLeft = 64;
  private bridgeQueue: { serialized: string; size: number; projectSchools: boolean; moduleId?: string }[] = [];
  private bridgeQueueBytes = 0;
  private sentMenuLock: string | null | undefined;
  private alchemyGuardUntil = 0;
  private alchemyReopenPending = false;
  private lastAlchemyActivationAt = 0;
  private lastAlchemyWorkbenchRequestAt = 0;
  private alchemyPoseActive = false;
  // Aetherius (23/11): a mesma pose serve à alquimia e às bancadas de ofício (forja/curtume),
  // com os eventos de animação vanilla de cada uma.
  // Aetherius (23/11): pose de coleta pedida pelo servidor (gamemode/professions/world.cjs).
  private gatherPose: { enter: string; exit: string; equip: number; equipPending: boolean; notBefore: number; playing: boolean; stop: boolean } | null = null;
  private workshopPose: { enter: string; exit: string; alchemy: boolean } = { enter: "IdleAlchemyEnter", exit: "IdleAlchemyExit", alchemy: true };
  private alchemyFocusSeen = false;
  private alchemyPoseStartedAt = 0;
  private alchemyPendingAnim = false;
  private alchemyPendingNotBefore = 0;
  private alchemyFocusLostSince = 0;
  private alchemyExiting = false;
  private alchemyExitMenuSeenClosed = false;
  private alchemyExitForceCount = 0;
  private alchemyExitStopAt = 0;
  private alchemyTableSoundInstance = 0;
  private alchemyTableSoundNextAt = 0;
  private alchemyTableSoundIndex = 0;
  private alchemySoundQueue: Array<{ kind: string; learned?: boolean }> = [];
  private alchemyToxicityQueue: string[] = [];
  private notificationQueue: string[] = [];
  private hearthbrewActive = false;
  private pendingMinigameStart: string | null = null;
  private pendingMinigameCancel: string | null = null;
  private forge3dActive = false;
  private forge3dBusyUntil = 0;
  private pendingForgeStart: string | null = null;
  private pendingForgeCancel: string | null = null;
  private minigameReqSeq = 0;
  private researchKeyDown = false;
  private aimedResearchTarget = false;
  private activateKeyCode = DEFAULT_ACTIVATE_SCANCODE;
  private activateKeyCheckedAt = 0;
  private researchBlipTextId = 0;
  private researchBlipText = "";
  private researchPromptDomKey = "";
  private researchSession: { ingredientName: string; startedAt: number; endsAt: number } | null = null;
  private researchSessionPendingAnim = false;
  private researchSessionPendingNotBefore = 0;
  private researchSessionPendingStop = false;
  private researchSessionCancelSent = false;
  private researchSessionCollectSent = false;
  private researchSessionRetryAt = 0;
  private researchSessionUiSeenClosed = false;
  private researchSessionEscHeld = true;
  private researchSessionTextId = 0;
  private researchSessionText = "";
  private researchSessionSoundInstance = 0;
  private researchSessionSoundNextAt = 0;
  private researchSessionSoundIndex = 0;

  private diagnose(status: string): void {
    // Explicit local-test opt-in. Never store sessions, actors or UI payloads.
    const settings = this.sp.settings["skymp5-client"];
    if (settings?.["aetherius-local-test"] !== true || settings?.["server-ip"] !== "127.0.0.1" || this.diagnosticsLeft-- <= 0) return;
    const file = settings["aetherius-ui-diagnostics"];
    if (typeof file !== "string") return;
    try { fs.appendFileSync(file, `${new Date().toISOString()} ${status}\n`); } catch { /* optional test diagnostics */ }
  }

  constructor(private sp: Sp, private controller: CombinedController) {
    super();
    this.nativeMap = new NativeMapControl(this.sp, this.controller, packet => this.sendToView(packet), () => this.sessionId, () => this.controller.lookupListener(NetworkingService).isConnected());
    this.emotes = new EmoteControl(this.sp, this.controller, packet => this.sendToView(packet), () => this.sessionId, () => this.controller.lookupListener(NetworkingService).isConnected());
    this.container = new ContainerControl(this.sp, this.controller, packet => this.sendToView(packet), () => this.sessionId, () => this.controller.lookupListener(NetworkingService).isConnected());
    this.spellSchools = new SpellSchoolProjection(id => {
      const spell = this.sp.Spell.from(Game.getFormEx(id));
      const effect = spell?.getNthEffectMagicEffect(spell.getCostliestEffectIndex());
      return effect?.getAssociatedSkill() ?? '';
    });
    this.controller.on("modEvent", (event) => this.onModEvent(event));
    this.controller.on("update", () => { this.container.update(); this.updateControlHold(); this.updateMenuLock(); this.closeInventoryOnRequest(); this.flushBridge(); this.notifyInventoryChange(); this.updateAlchemyGuard(); this.updateGatherPose(); this.updateResearchBlip(); this.updateResearchSession(); });
    this.controller.on("containerChanged", (e) => this.onContainerChanged(e));
    this.controller.on("equip", (e) => this.onEquipChanged(e));
    this.controller.on("unequip", (e) => this.onEquipChanged(e));
    this.controller.emitter.on("customPacketMessage", (event) => this.onCustomPacket(event.message));
    this.controller.emitter.on("connectionDisconnect", () => this.resetSession());
    this.controller.emitter.on("connectionFailed", () => this.resetSession());
    this.controller.emitter.on("connectionDenied", () => this.resetSession());
    this.controller.emitter.on("queryKeyCodeBindings", (e: any) => this.onKeys(e));
    this.sp.hooks.sendAnimationEvent.add({
      enter: () => {},
      leave: ctx => {
        if ((ctx.animEventName === this.workshopPose.enter || ctx.animEventName === "IdleAlchemyEnter") && !ctx.animationSucceeded) {
          const now = Date.now();
          if (this.alchemyPoseActive && now - this.alchemyPoseStartedAt < 3500) {
            this.alchemyPendingAnim = true;
            this.alchemyPendingNotBefore = Math.max(this.alchemyPendingNotBefore, now + 220);
          }
          if (this.researchSession && now - this.researchSession.startedAt < 3500) {
            this.researchSessionPendingAnim = true;
            this.researchSessionPendingNotBefore = Math.max(this.researchSessionPendingNotBefore, now + 260);
          }
        }
      },
    }, PLAYER_FORM_ID, PLAYER_FORM_ID);
    logTrace(this, "adapter inicializado para eventos locais e customPacket");
    this.diagnose("initialized");
  }

  private onModEvent(event: { eventName: string; strArg: string; numArg: number }) {
    if (event.eventName === "AetheriusUI.Ready") {
      // Página da UI recarregada: a bridge zera o foco da view sem mandar FocusState=false.
      this.releaseFocus("native-ready");
      this.sp.storage[INVENTORY_OPEN_KEY] = false;
      this.diagnose("native-ready");
      this.sentMenuLock = undefined;
      if (this.sessionId) {
        this.sendToView(this.sessionPacket());
        if (this.coreSnapshot) this.sendToView({ type: "envelope", envelope: this.coreSnapshot });
      }
      return;
    }
    if (event.eventName === FOCUS_STATE) {
      const focused = event.strArg === "true";
      this.coreFocused = focused;
      if (!focused) this.sp.storage[INVENTORY_OPEN_KEY] = false;
      this.diagnose(focused ? "native-focus-acquired" : "native-focus-released");
      this.nativeMap.onFocusChanged(focused);
      this.emotes.onFocusChanged(focused);
      this.controller.emitter.emit("aetheriusUiFocusChanged", focused);
      if (this.alchemyPoseActive && focused) {
        this.alchemyFocusSeen = true;
        this.alchemyFocusLostSince = 0;
      }
      return;
    }
    if (event.eventName === "AetheriusAlchemy.MinigameResult") {
      this.hearthbrewActive = false;
      this.stopAlchemyPose();
      if (!this.sessionId || typeof event.strArg !== "string") return;
      if (!this.controller.lookupListener(NetworkingService).isConnected()) return;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(event.strArg);
      } catch {
        return;
      }
      this.minigameReqSeq += 1;
      const reqId = `hb-${Date.now()}-${this.minigameReqSeq}`;
      const envelope: UiEnvelope = {
        protocolVersion: 1,
        kind: "request",
        messageId: reqId,
        correlationId: reqId,
        sessionId: this.sessionId,
        moduleId: "alchemy",
        action: "completeMinigame",
        payload: parsed,
      };
      const message: CustomPacketMessage = {
        t: MsgType.CustomPacket,
        contentJsonDump: JSON.stringify({ customPacketType: PACKET_REQUEST, envelope }),
      };
      this.controller.emitter.emit("sendMessage", { message, reliability: "reliable" });
      logTrace(this, "AetheriusAlchemy.MinigameResult encaminhado ao servidor", reqId);
      return;
    }
    if (event.eventName === "AetheriusForge.MinigameResult") {
      this.forge3dActive = false;
      this.forge3dBusyUntil = Date.now() + 450;
      if (!this.sessionId || typeof event.strArg !== "string") return;
      if (!this.controller.lookupListener(NetworkingService).isConnected()) return;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(event.strArg);
      } catch {
        return;
      }
      this.minigameReqSeq += 1;
      const reqId = `fg-${Date.now()}-${this.minigameReqSeq}`;
      const envelope: UiEnvelope = {
        protocolVersion: 1,
        kind: "request",
        messageId: reqId,
        correlationId: reqId,
        sessionId: this.sessionId,
        moduleId: "forge",
        action: "completeMinigame",
        payload: parsed,
      };
      const message: CustomPacketMessage = {
        t: MsgType.CustomPacket,
        contentJsonDump: JSON.stringify({ customPacketType: PACKET_REQUEST, envelope }),
      };
      this.controller.emitter.emit("sendMessage", { message, reliability: "reliable" });
      logTrace(this, "AetheriusForge.MinigameResult encaminhado ao servidor", reqId);
      return;
    }
    if (event.eventName === "AetheriusAlchemy.WorkbenchActivated") {
      if (!this.sessionId) return;
      const now = Date.now();
      if (now - this.lastAlchemyWorkbenchRequestAt < 400 || now - this.lastAlchemyActivationAt < 400) return;
      this.lastAlchemyWorkbenchRequestAt = now;
      // O evento local da mesa não autoriza profissão. A abertura e a animação só
      // acontecem ao receber aetheriusProfessionOpen do servidor.
      this.sendResearchAction("openWorkbench");
      return;
    }
    if (event.eventName === "AetheriusAlchemy.PortableKitActivated") {
      if (!this.sessionId) return;
      const now = Date.now();
      if (now - this.lastAlchemyWorkbenchRequestAt < 400 || now - this.lastAlchemyActivationAt < 400) return;
      this.lastAlchemyWorkbenchRequestAt = now;
      this.sendResearchAction("openPortableKit");
      return;
    }
    if (event.eventName !== FROM_VIEW || !this.sessionId) return;
    if (typeof event.strArg !== "string" || utf8ByteLength(event.strArg) > MAX_ENVELOPE_BYTES) return;

    let envelope: UiEnvelope;
    try {
      envelope = decodeEnvelope(event.strArg, { requireSession: true });
    } catch {
      return;
    }
    if (envelope.kind !== "request" || envelope.sessionId !== this.sessionId) return;
    if (!this.controller.lookupListener(NetworkingService).isConnected()) return;
    if (this.nativeMap.handle(envelope)) return;
    if (this.emotes.handle(envelope)) return;
    if (this.container.handle(envelope)) return;
    if (this.handlePresentation(envelope)) return;

    const message: CustomPacketMessage = {
      t: MsgType.CustomPacket,
      contentJsonDump: JSON.stringify({ customPacketType: PACKET_REQUEST, envelope }),
    };
    this.controller.emitter.emit("sendMessage", { message, reliability: "reliable" });
    logTrace(this, "request encaminhado", envelope.moduleId, envelope.action, envelope.correlationId);
  }

  private onCustomPacket(message: CustomPacketMessage) {
    this.diagnose("custom-packet-received");
    if (typeof message.contentJsonDump !== "string" || utf8ByteLength(message.contentJsonDump) > MAX_ENVELOPE_BYTES + 1024) return;
    let content: Record<string, unknown>;
    try {
      content = JSON.parse(message.contentJsonDump);
    } catch {
      return;
    }
    if (!content || typeof content !== "object" || Array.isArray(content)) return;
    if (content.customPacketType === PACKET_MESSAGE && content.uiDisconnect === true) { this.resetSession(); return; }
    // Aetherius (06/11): poção usada pelo inventário da UI. O servidor já tirou 1 do inventário; o bridge
    // aplica os efeitos na hora (sem EquipItem: sem animação, sem "equipada", inventário e bolsa abertos).
    if (content.customPacketType === "aetheriusApplyPotion") {
      if (typeof content.desc === "string" && /^[0-9a-fA-F]{1,8}(:[^:]{1,260})?$/.test(content.desc) && this.potionQueue.length < 16)
        this.potionQueue.push(content.desc);
      return;
    }
    // Aetherius (13/11): equipar uma cópia específica (refino). O bridge acha a lista de extras certa.
    if (content.customPacketType === "aetheriusEquipInstance") {
      const health: unknown = content.health, slot: unknown = content.slot;
      if (typeof content.desc === "string" && /^[0-9a-fA-F]{1,8}(:[^:|]{1,260})?$/.test(content.desc) &&
          (health === null || (typeof health === "number" && Number.isFinite(health) && health > 0 && health < 10)) &&
          (slot === 0 || slot === 1 || slot === 2) && this.equipQueue.length < 16)
        this.equipQueue.push({ text: `${content.desc}|${health === null ? "" : health}`, slot });
      return;
    }
    if (content.customPacketType === "aetheriusApplyCraftedPotion") {
      if (Array.isArray(content.effects) && content.effects.length > 0 && this.craftedPotionQueue.length < 16) {
        this.craftedPotionQueue.push({
          payload: message.contentJsonDump,
          poison: Boolean(content.poison),
          weaponBaseId: typeof content.weaponBaseId === "number" && content.weaponBaseId > 0 ? content.weaponBaseId : undefined,
          readyAt: 0,
          retries: 0,
        });
        if (content.poison) {
          this.serverAppliedPoisonUntil = Date.now() + 3000;
        }
      }
      return;
    }
    // Aetherius (06/11): dono do baú que vai abrir (gamemode/container-ownership-service.js).
    if (content.customPacketType === "aetheriusContainerInfo") { this.container.onInfo(content); return; }
    if (content.customPacketType === "aetheriusAlchemySyncGrants") {
      this.pendingAlchemyGrants = {
        ensure: Array.isArray(content.ensure) ? content.ensure as Array<{ plugin: string; localFormId: number }> : [],
        remove: Array.isArray(content.remove) ? content.remove as Array<{ plugin: string; localFormId: number }> : [],
        alchemySkill: typeof content.alchemySkill === "number" ? content.alchemySkill : undefined,
      };
      return;
    }
    if (content.customPacketType === "aetheriusAlchemySyncToxicity") {
      if (Array.isArray(content.items) && this.alchemyToxicityQueue.length < 32) {
        this.alchemyToxicityQueue.push(JSON.stringify({
          ...(content.reset === true ? { reset: true } : {}),
          items: content.items,
        }));
      }
      return;
    }
    if (content.customPacketType === "aetheriusAlchemyStartMinigame") {
      if (typeof content.sessionId === "string" && Array.isArray(content.ingredients)) {
        this.hearthbrewActive = true;
        this.alchemyFocusLostSince = 0;
        this.releaseFocus("hearthbrew-start");
        this.pendingMinigameStart = JSON.stringify(content);
      }
      return;
    }
    if (content.customPacketType === "aetheriusForgeStartMinigame") {
      if (typeof content.sessionId === "string" && typeof content.recipeId === "string") {
        this.forge3dActive = true;
        this.releaseFocus("forge3d-start");
        this.pendingForgeStart = JSON.stringify(content);
      }
      return;
    }
    if (content.customPacketType === "aetheriusAlchemySound") {
      if (typeof content.kind === "string" && this.alchemySoundQueue.length < 16) {
        this.alchemySoundQueue.push({ kind: content.kind, learned: Boolean(content.learned) });
      }
      return;
    }
    if (content.customPacketType === "aetheriusNotification") {
      if (typeof content.text === "string" && content.text.trim() && this.notificationQueue.length < 16) {
        this.notificationQueue.push(content.text.trim().slice(0, 160));
      }
      return;
    }
    if (content.customPacketType === "aetheriusDispelAllSpells") {
      this.dispelSpellsPending = true;
      return;
    }
    if (content.customPacketType === "aetheriusResearchState") {
      if (content.active === true && typeof content.ingredientName === "string") {
        const now = Date.now();
        const startedAt = typeof content.startedAt === "number" ? content.startedAt : now;
        const endsAt = typeof content.endsAt === "number" ? content.endsAt : startedAt + 30000;
        this.stopResearchSessionSounds();
        this.stopAlchemyTableSound();
        this.alchemyPoseActive = false;
        this.alchemyPendingAnim = false;
        this.researchSession = { ingredientName: content.ingredientName, startedAt, endsAt };
        this.researchSessionPendingStop = false;
        this.researchSessionPendingAnim = true;
        this.researchSessionPendingNotBefore = now + 260;
        this.researchSessionCancelSent = false;
        this.researchSessionCollectSent = false;
        this.researchSessionRetryAt = 0;
        this.researchSessionUiSeenClosed = false;
        this.researchSessionEscHeld = true;
        this.alchemyExiting = false;
        this.alchemyExitStopAt = 0;
      } else if (this.researchSession) {
        this.researchSessionPendingStop = true;
      }
      return;
    }
    if (content.customPacketType === "aetheriusProfessionOpen") {
      if (this.sessionId && typeof content.profession === "string" && ["blacksmith", "cook", "tanner", "tailor", "artificer", "alchemist"].includes(content.profession)) {
        const view = typeof content.view === "string" ? content.view : undefined;
        if (content.profession === "alchemist") {
          if (view === "research") {
            this.sendToView({ type: "professionWorkshop", profession: content.profession, view });
            return;
          }
          const portable = content.portable === true;
          const now = Date.now();
          if (now - this.lastAlchemyActivationAt >= 400) {
            this.lastAlchemyActivationAt = now;
            this.alchemyGuardUntil = now + 5000;
            this.alchemyReopenPending = false;
            if (!portable) {
              this.startAlchemyPose();
            }
            this.sendToView({ type: "professionWorkshop", profession: content.profession, portable });
          }
          return;
        }
        // Forja e curtume tocam a animação vanilla da bancada enquanto a oficina estiver aberta.
        if (content.pose === "forge" || content.pose === "tanning") this.startAlchemyPose(content.pose);
        // Northstar: recipeId vem do menu de criação nativo (ProfessionNativeService).
        const recipeId = typeof content.recipeId === "string" && content.recipeId.length <= 160 ? content.recipeId : undefined;
        this.sendToView({ type: "professionWorkshop", profession: content.profession, ...(recipeId ? { recipeId } : {}) });
      }
      return;
    }
    // Aetherius: amolador/bancada abrem a tela de refino (gamemode/refinement-service.js).
    if (content.customPacketType === PACKET_REFINE_OPEN) {
      if (this.sessionId && (content.station === "weapon" || content.station === "armor")) this.sendToView({ type: "refine", station: content.station });
      return;
    }
    if (content.customPacketType === "aetheriusGatherPose") {
      this.setGatherPose(typeof content.pose === "string" ? content.pose : null, Number(content.equip) || 0);
      return;
    }
    // Aetherius (23/11): a fundição do Minerador (gamemode/smelter-service.js) usa o mesmo painel.
    if (content.customPacketType === "aetheriusSmelterOpen") {
      if (this.sessionId) this.sendToView({ type: "refine", station: "smelter" });
      return;
    }
    if (content.customPacketType === PACKET_SESSION) {
      if (content.protocolVersion !== 1 || typeof content.sessionId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(content.sessionId)) return;
      this.nativeMap.reset();
      this.emotes.reset();
      this.sessionId = content.sessionId;
      this.sp.storage[INVENTORY_OPEN_KEY] = false;
      this.characterName = typeof content.characterName === "string" ? content.characterName.slice(0, 80) : "";
      this.coreSnapshot = null;
      logTrace(this, "sessão de UI recebida do servidor");
      this.diagnose("server-session-accepted");
      this.sendToView(this.sessionPacket());
      this.sentMenuLock = undefined;
      return;
    }
    if (content.customPacketType !== PACKET_MESSAGE || !this.sessionId || typeof content.envelope !== "object" || content.envelope === null) return;

    let envelope: UiEnvelope;
    try {
      envelope = validateEnvelope(content.envelope, { requireSession: true });
    } catch {
      return;
    }
    if (envelope.sessionId !== this.sessionId) return;
    if (envelope.kind === "snapshot" && envelope.moduleId === "core") this.coreSnapshot = envelope;
    this.sendToView({ type: "envelope", envelope });
    if (envelope.kind === "response" || envelope.kind === "error") {
      logTrace(this, "resposta de UI recebida", envelope.moduleId, envelope.correlationId, envelope.kind);
    }
  }

  // Aetherius: a UI avisa quando o inventário (I, não os favoritos) está na tela. O SkyInventory
  // (server/gamemode/skyinventory) lê esta flag no lugar do InventoryMenu do jogo, que o
  // bridge esconde. Fica só no cliente: a pose vai ao servidor pelo evento do SkyInventory.
  private handlePresentation(envelope: UiEnvelope): boolean {
    if (envelope.moduleId !== "presentation") return false;
    const payload = envelope.payload as { open?: unknown } | null;
    if (envelope.action === "inventory" && payload && typeof payload === "object" && typeof payload.open === "boolean")
      this.sp.storage[INVENTORY_OPEN_KEY] = payload.open;
    return true;
  }

  // Aetherius: o SkyInventory pede para fechar o inventário quando outra animação (comer,
  // beber poção) assume o personagem. A página fecha como se tivesse perdido o foco.
  private closeInventoryOnRequest() {
    if (this.sp.storage[INVENTORY_CLOSE_KEY] === undefined) return;
    this.sp.storage[INVENTORY_CLOSE_KEY] = undefined;
    this.sp.storage[INVENTORY_OPEN_KEY] = false;
    if (this.sessionId) this.sendToView({ type: "focus", focused: false });
  }

  // Aetherius (06/11): OpenContainer do servidor (remoteServer). true = a tela de baú da UI assumiu;
  // false = abre o menu do jogo (sem UI, trancado).
  openContainer(refr: ObjectReference, remoteId: number, isActor: boolean): boolean {
    return this.container.open(refr, remoteId, isActor);
  }

  isForge3dRunning(): boolean {
    return this.forge3dActive || Boolean(this.pendingForgeStart);
  }

  isForge3dBusy(): boolean {
    return this.forge3dActive || Boolean(this.pendingForgeStart) || Date.now() < this.forge3dBusyUntil;
  }

  // AETHERIUS - FORJA: disparado pelo CraftService quando o jogador escolhe uma receita no menu nativo de forja.
  requestForgeMinigameFromNative(
    workbench: number,
    resultObjectId: number,
    outputCount: number,
    craftInputObjects: { entries: Array<{ baseId: number; count: number }> },
    stationKey: string,
  ): boolean {
    if (!this.sessionId || !this.controller.lookupListener(NetworkingService).isConnected()) return false;
    if (this.isForge3dRunning()) return true;
    this.forge3dBusyUntil = Date.now() + 1800;
    this.minigameReqSeq += 1;
    const reqId = `fg-start-${Date.now()}-${this.minigameReqSeq}`;
    const envelope: UiEnvelope = {
      protocolVersion: 1,
      kind: "request",
      messageId: reqId,
      correlationId: reqId,
      sessionId: this.sessionId,
      moduleId: "forge",
      action: "startFromNative",
      payload: { workbench, resultObjectId, outputCount, craftInputObjects, stationKey },
    };
    const message: CustomPacketMessage = {
      t: MsgType.CustomPacket,
      contentJsonDump: JSON.stringify({ customPacketType: PACKET_REQUEST, envelope }),
    };
    this.controller.emitter.emit("sendMessage", { message, reliability: "reliable" });
    return true;
  }

  // Aetherius: characterName vai para o bridge, que mostra o nome do site na tela de criação.
  private sessionPacket() {
    return { type: "session", sessionId: this.sessionId, ...(this.characterName ? { characterName: this.characterName } : {}) };
  }

  // Aetherius: atalhos 1–9 de FAVORITOS fora do menu. Só no jogo livre: sem menu, sem a
  // UI ou o chat com foco e sem Shift/Ctrl/Alt (combinação de atalho de outro mod).
  private getActivateKeyScancode(): number {
    const now = Date.now();
    if (!this.activateKeyCheckedAt || now - this.activateKeyCheckedAt > 2000) {
      this.activateKeyCheckedAt = now;
      try {
        const mapped = this.sp.Input.getMappedKey("Activate", 0);
        if (Number.isInteger(mapped) && mapped > 0 && mapped < 255) {
          this.activateKeyCode = mapped;
        }
      } catch { /* mantém padrão 0x12 (E) */ }
    }
    return this.activateKeyCode;
  }

  private onKeys(e: { isDown: (keys: number[]) => boolean }) {
    for (let slot = 1; slot <= 9; slot++) {
      const down = e.isDown([HOTKEY_FIRST_SCANCODE + slot - 1]);
      if (!down) { this.hotkeysDown.delete(slot); continue; }
      if (this.hotkeysDown.has(slot)) continue;
      this.hotkeysDown.add(slot);
      if (!MODIFIER_SCANCODES.some(code => e.isDown([code]))) this.activateHotkey(slot);
    }
    const activateCode = this.getActivateKeyScancode();
    const researchDown = e.isDown([activateCode]) || (activateCode !== DEFAULT_ACTIVATE_SCANCODE && e.isDown([DEFAULT_ACTIVATE_SCANCODE]));
    if (!researchDown) {
      this.researchKeyDown = false;
    } else if (!this.researchKeyDown) {
      this.researchKeyDown = true;
      if (this.aimedResearchTarget && !MODIFIER_SCANCODES.some(code => e.isDown([code]))) {
        this.openResearchStation();
      }
    }
  }

  private openResearchStation() {
    if (!this.sessionId || this.coreFocused || this.researchSession || !this.controller.lookupListener(NetworkingService).isConnected()) return;
    try {
      if (this.sp.browser.isFocused() || this.sp.Utility.isInMenuMode()) return;
    } catch {
      return;
    }
    this.sendResearchAction("openResearch");
  }

  private sendResearchAction(action: "openResearch" | "researchCancel" | "researchCollect" | "openWorkbench" | "openPortableKit") {
    if (!this.sessionId || !this.controller.lookupListener(NetworkingService).isConnected()) return;
    const id = `res-${Date.now().toString(36)}-${(++this.hotkeySequence).toString(36)}`;
    const envelope: UiEnvelope = {
      protocolVersion: 1, kind: "request", messageId: id, correlationId: id, sessionId: this.sessionId,
      moduleId: "alchemy", action, payload: {},
    };
    const message: CustomPacketMessage = {
      t: MsgType.CustomPacket,
      contentJsonDump: JSON.stringify({ customPacketType: PACKET_REQUEST, envelope }),
    };
    this.controller.emitter.emit("sendMessage", { message, reliability: "reliable" });
  }

  private toAsciiLabel(text: string): string {
    return String(text || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
  }

  private destroyResearchSessionText() {
    if (this.researchSessionTextId > 0) {
      try { this.sp.destroyText(this.researchSessionTextId); } catch { /* ignore */ }
      this.researchSessionTextId = 0;
      this.researchSessionText = "";
    }
  }

  private advanceAlchemySoundCycle(target: "table" | "research", now: number): void {
    const isResearch = target === "research";
    const nextAt = isResearch ? this.researchSessionSoundNextAt : this.alchemyTableSoundNextAt;
    if (nextAt > 0 && now < nextAt) return;
    if (isResearch) {
      this.stopResearchSessionSounds();
      this.researchSessionSoundIndex = nextAt === 0 ? 0 : (this.researchSessionSoundIndex + 1) % ALCHEMY_TABLE_SOUNDS.length;
      this.researchSessionSoundInstance = this.playSkyrimSound(ALCHEMY_TABLE_SOUNDS[this.researchSessionSoundIndex]);
      this.researchSessionSoundNextAt = now + ALCHEMY_TABLE_SOUND_INTERVAL_MS;
    } else {
      this.stopAlchemyTableSound();
      this.alchemyTableSoundIndex = nextAt === 0 ? 0 : (this.alchemyTableSoundIndex + 1) % ALCHEMY_TABLE_SOUNDS.length;
      this.alchemyTableSoundInstance = this.playSkyrimSound(ALCHEMY_TABLE_SOUNDS[this.alchemyTableSoundIndex]);
      this.alchemyTableSoundNextAt = now + ALCHEMY_TABLE_SOUND_INTERVAL_MS;
    }
  }

  private stopResearchSessionSounds() {
    if (this.researchSessionSoundInstance > 0) {
      try { this.sp.Sound.stopInstance(this.researchSessionSoundInstance); } catch { /* ignore */ }
      this.researchSessionSoundInstance = 0;
    }
    this.researchSessionSoundNextAt = 0;
  }

  private updateResearchSession() {
    const now = Date.now();
    if (this.researchSessionPendingStop) {
      this.researchSessionPendingStop = false;
      this.researchSession = null;
      this.researchSessionPendingAnim = false;
      this.researchSessionPendingNotBefore = 0;
      this.researchSessionCancelSent = false;
      this.researchSessionCollectSent = false;
      this.researchSessionRetryAt = 0;
      this.researchSessionUiSeenClosed = false;
      this.destroyResearchSessionText();
      this.stopResearchSessionSounds();
      this.beginAlchemyPoseExit(now);
      try {
        this.sp.Game.enablePlayerControls(true, true, true, true, true, true, true, true, 0);
      } catch { /* ignore */ }
      return;
    }

    const session = this.researchSession;
    if (!session) return;

    try {
      const player = this.sp.Game.getPlayer();
      if (!player || player.isDead() || !this.sessionId || !this.controller.lookupListener(NetworkingService).isConnected()) {
        if (!this.researchSessionCancelSent && this.sessionId && this.controller.lookupListener(NetworkingService).isConnected()) {
          this.researchSessionCancelSent = true;
          this.sendResearchAction("researchCancel");
        }
        this.researchSessionPendingStop = true;
        return;
      }

      if (this.sp.Game.isMovementControlsEnabled() || this.sp.Game.isMenuControlsEnabled() ||
          this.sp.Game.isActivateControlsEnabled() || this.sp.Game.isFightingControlsEnabled()) {
        this.sp.Game.disablePlayerControls(true, true, false, false, false, true, true, false, 0);
      }

      const uiOpen = this.coreFocused || (this.sp.storage.aetheriusUiFocused === true);
      if (!uiOpen) {
        this.researchSessionUiSeenClosed = true;
      }

      if (this.researchSessionPendingAnim && now >= this.researchSessionPendingNotBefore && !uiOpen) {
        if (player.isWeaponDrawn()) {
          try { player.sheatheWeapon(); } catch { /* ignore */ }
        } else if (!player.getAnimationVariableBool("IsUnequipping") && !player.getAnimationVariableBool("IsEquipping")) {
          this.researchSessionPendingAnim = false;
          try { this.sp.Debug.sendAnimationEvent(player, "IdleAlchemyEnter"); } catch { /* ignore */ }
          if (!this.researchSessionSoundNextAt) {
            this.advanceAlchemySoundCycle("research", now);
          }
        }
      } else if ((!this.researchSessionPendingAnim || this.researchSessionSoundNextAt > 0) && !this.researchSessionCancelSent && !this.researchSessionCollectSent) {
        this.advanceAlchemySoundCycle("research", now);
      }

      const escDown = this.sp.Input.isKeyPressed(0x01);
      if (!escDown) {
        if (this.researchSessionUiSeenClosed) {
          this.researchSessionEscHeld = false;
        }
      } else if (this.researchSessionUiSeenClosed && !this.researchSessionEscHeld && !this.researchSessionCancelSent && !this.researchSessionCollectSent) {
        this.researchSessionCancelSent = true;
        this.researchSessionRetryAt = now + 3500;
        this.sendResearchAction("researchCancel");
      }

      const safeName = this.toAsciiLabel(session.ingredientName);
      const hudText = this.researchSessionCancelSent
        ? `Cancelando pesquisa de ${safeName}...`
        : `Pesquisando ${safeName}...`;
      const res = getScreenResolution();
      const hx = Math.round(res.width * 0.5);
      const hy = Math.round(res.height * 0.82);
      if (!this.researchSessionTextId) {
        this.researchSessionTextId = this.sp.createText(hx, hy, hudText, [0.92, 0.85, 0.62, 0.98]);
        this.sp.setTextSize(this.researchSessionTextId, 0.72);
        this.researchSessionText = hudText;
      } else {
        this.sp.setTextPos(this.researchSessionTextId, hx, hy);
        if (this.researchSessionText !== hudText) {
          this.sp.setTextString(this.researchSessionTextId, hudText);
          this.researchSessionText = hudText;
        }
      }

      if (now >= session.endsAt && !this.researchSessionCollectSent && !this.researchSessionCancelSent) {
        this.researchSessionCollectSent = true;
        this.researchSessionRetryAt = now + 3500;
        this.sendResearchAction("researchCollect");
      } else if ((this.researchSessionCollectSent || this.researchSessionCancelSent) && this.researchSessionRetryAt > 0 && now >= this.researchSessionRetryAt) {
        this.researchSessionRetryAt = now + 3500;
        this.sendResearchAction(this.researchSessionCancelSent ? "researchCancel" : "researchCollect");
      }
    } catch { /* tente novamente no próximo update */ }
  }

  private clearResearchNativeText() {
    if (this.researchBlipTextId > 0) {
      try { this.sp.destroyText(this.researchBlipTextId); } catch { /* ignore */ }
      this.researchBlipTextId = 0;
      this.researchBlipText = "";
    }
  }

  private clearResearchDomPrompt() {
    if (!this.researchPromptDomKey) return;
    this.researchPromptDomKey = "";
    try {
      this.sp.browser?.executeJavaScript?.("document.getElementById('aetherius-research-prompt')?.remove();");
    } catch { /* ignore */ }
  }

  private destroyResearchBlip() {
    this.clearResearchNativeText();
    this.clearResearchDomPrompt();
    this.aimedResearchTarget = false;
    try { this.sp.storage[RESEARCH_AIMED_STORAGE_KEY] = 0; } catch { /* ignore */ }
  }

  private updateResearchBlip() {
    try {
      if (!this.sessionId || this.coreFocused || this.researchSession || (this.sp.storage.aetheriusUiFocused === true) || this.sp.Utility.isInMenuMode() || !this.controller.lookupListener(NetworkingService).isConnected()) {
        this.destroyResearchBlip();
        return;
      }
      const player = Game.getPlayer();
      const cell = player?.getParentCell();
      if (!player || !cell) {
        this.destroyResearchBlip();
        return;
      }
      const cellId = cell.getFormID();
      const px = player.getPositionX();
      const py = player.getPositionY();
      const pz = player.getPositionZ();

      const crosshairRef = Game.getCurrentCrosshairRef();
      const crosshairId = crosshairRef?.getFormID() ?? 0;
      let blockingCrosshair = false;
      let crosshairIsFurniture = false;
      if (crosshairRef && crosshairId) {
        try {
          const chBase = crosshairRef.getBaseObject();
          const chType = chBase ? chBase.getType() : 0;
          if (chType === FormType.Furniture) {
            crosshairIsFurniture = true;
          } else {
            blockingCrosshair = true;
          }
        } catch {
          blockingCrosshair = true;
        }
      }

      let aimedTarget = false;
      let bestScore = Infinity;

      for (const target of RESEARCH_TARGETS) {
        const targetCellId = Game.getFormFromFile(target.cellLocalId, target.plugin)?.getFormID() ?? 0;
        if (!targetCellId || targetCellId !== cellId) continue;

        const targetForm = Game.getFormFromFile(target.refLocalId, target.plugin);
        const targetRef = targetForm ? ObjectReference.from(targetForm) : null;
        const targetRefId = targetRef?.getFormID() ?? 0;

        let tx = target.fallbackX;
        let ty = target.fallbackY;
        let tz = target.fallbackZ;
        if (targetRef && targetRefId) {
          if (targetRef.isDisabled()) continue;
          const rx = targetRef.getPositionX();
          const ry = targetRef.getPositionY();
          const rz = targetRef.getPositionZ();
          if (Number.isFinite(rx) && Number.isFinite(ry) && Number.isFinite(rz) && (rx !== 0 || ry !== 0 || rz !== 0)) {
            tx = rx;
            ty = ry;
            tz = rz;
          }
        }

        const dist = Math.hypot(px - tx, py - ty, pz - tz);
        if (dist > 195) continue;

        const screen = this.sp.worldPointToScreenPoint([tx, ty, tz + 4])[0];
        if (targetRefId && crosshairId === targetRefId) {
          aimedTarget = true;
          bestScore = 0;
          break;
        }

        if (blockingCrosshair) continue;

        if (!screen || screen[2] <= 0) continue;
        const aimDist = Math.hypot(screen[0] - 0.5, screen[1] - 0.5);
        if (aimDist <= 0.085 && aimDist < bestScore) {
          bestScore = aimDist;
          aimedTarget = true;
        }
      }

      if (!aimedTarget) {
        this.destroyResearchBlip();
        return;
      }

      this.aimedResearchTarget = true;
      this.sp.storage[RESEARCH_AIMED_STORAGE_KEY] = Date.now() + 250;

      const topPct = crosshairIsFurniture ? "46.50%" : "53.20%";
      const transformVal = crosshairIsFurniture ? "translate(-50%,-100%)" : "translate(-50%,0)";
      const browser = this.sp.browser as (typeof this.sp.browser & { executeJavaScript?: (src: string) => void }) | undefined;

      if (browser && typeof browser.executeJavaScript === "function") {
        this.clearResearchNativeText();
        const domKey = `${topPct}|${RESEARCH_PROMPT_LABEL}`;
        if (this.researchPromptDomKey !== domKey) {
          this.researchPromptDomKey = domKey;
          browser.executeJavaScript(
            `(()=>{let el=document.getElementById('aetherius-research-prompt');` +
            `if(!el){el=document.createElement('div');el.id='aetherius-research-prompt';` +
            `el.style.cssText='position:fixed;left:50%;pointer-events:none;white-space:nowrap;z-index:6;font-family:Sovngarde,Georgia,serif;font-weight:400;font-size:clamp(19px,2.4vh,27px);line-height:1.15;color:#f4f1ea;letter-spacing:0.015em;text-shadow:0 1px 2px rgba(0,0,0,0.96),0 0 4px rgba(0,0,0,0.88)';` +
            `document.body.appendChild(el);}` +
            `el.style.top=${JSON.stringify(topPct)};` +
            `el.style.transform=${JSON.stringify(transformVal)};` +
            `if(el.textContent!==${JSON.stringify(RESEARCH_PROMPT_LABEL)})el.textContent=${JSON.stringify(RESEARCH_PROMPT_LABEL)};})();`
          );
        }
      } else {
        this.clearResearchDomPrompt();
        const res = getScreenResolution();
        const sx = Math.round(res.width * 0.5);
        const sy = Math.round(res.height * (crosshairIsFurniture ? 0.46 : 0.535));
        if (!this.researchBlipTextId) {
          this.researchBlipTextId = this.sp.createText(sx, sy, RESEARCH_PROMPT_LABEL, [0.95, 0.96, 0.92, 0.96]);
          this.sp.setTextSize(this.researchBlipTextId, 0.55);
          this.researchBlipText = RESEARCH_PROMPT_LABEL;
        } else {
          this.sp.setTextPos(this.researchBlipTextId, sx, sy);
          if (this.researchBlipText !== RESEARCH_PROMPT_LABEL) {
            this.sp.setTextString(this.researchBlipTextId, RESEARCH_PROMPT_LABEL);
            this.researchBlipText = RESEARCH_PROMPT_LABEL;
          }
        }
      }
    } catch {
      this.destroyResearchBlip();
    }
  }

  private activateHotkey(slot: number) {
    if (!this.sessionId || this.coreFocused || !this.controller.lookupListener(NetworkingService).isConnected()) return;
    try {
      if (this.sp.browser.isFocused() || this.sp.Utility.isInMenuMode()) return;
    } catch {
      return;
    }
    const id = `hk-${Date.now().toString(36)}-${(++this.hotkeySequence).toString(36)}`;
    const envelope: UiEnvelope = {
      protocolVersion: 1, kind: "request", messageId: id, correlationId: id, sessionId: this.sessionId,
      moduleId: "inventory", action: "activateHotkey", payload: { operationId: id, expectedRevision: 0, slot },
    };
    const message: CustomPacketMessage = {
      t: MsgType.CustomPacket,
      contentJsonDump: JSON.stringify({ customPacketType: PACKET_REQUEST, envelope }),
    };
    this.controller.emitter.emit("sendMessage", { message, reliability: "reliable" });
    logTrace(this, "atalho de favorito", slot);
  }

  // Aetherius (05/11): ao fechar a criação de personagem (nova ou reset de aparência) o cliente reconecta
  // para recarregar o personagem (sendInputsService.reconnectAfterRaceMenu). Nesse intervalo não há sessão
  // da UI e o TAB/inventário caíam nos menus do jogo. Agora o jogador fica sem controle até a sessão NOVA
  // chegar e o personagem terminar de carregar. Destrava sozinho se a criação reabrir ou em 90 s.
  // Aetherius (14/11): "dá e tira o controle" (bússola piscando) depois de trocar a aparência pelo painel
  // de adm. O hold desligava os controles de novo a CADA quadro em que algo os religava, e brigava com
  // quem religa (fim do carregamento, câmera) por até 90 s quando a sessão nova da UI demorava.
  // Agora desliga uma vez, de novo só depois de cada tela de carregamento, e solta 8 s depois de o
  // personagem recarregado aparecer, mesmo sem a sessão nova.
  private controlHold: { since: number; oldSession: string | null; announced: boolean; applied: boolean; loadingSeen: boolean; loadedAt: number } | null = null;
  holdControlsUntilSession() {
    const hold = { since: Date.now(), oldSession: this.sessionId, announced: false, applied: true, loadingSeen: false, loadedAt: 0 };
    this.controlHold = hold;
    this.applyControlHold();
    return hold;
  }

  cancelControlHold(hold: object, reason: string) {
    if (this.controlHold === hold) this.releaseControlHold(reason);
  }

  private applyControlHold() {
    try {
      if (this.sp.Game.isMovementControlsEnabled() || this.sp.Game.isMenuControlsEnabled()) {
        this.sp.Game.disablePlayerControls(true, true, true, true, true, true, true, true, 0);
      }
    } catch (e) {
      logTrace(this, "disablePlayerControls falhou", `${e}`);
    }
  }

  private releaseControlHold(reason: string) {
    if (!this.controlHold) return;
    this.controlHold = null;
    try {
      this.sp.Game.enablePlayerControls(true, true, true, true, true, true, true, true, 0);
    } catch (e) {
      logTrace(this, "enablePlayerControls falhou", `${e}`);
    }
    logTrace(this, "controles liberados após recarregar o personagem", reason);
  }

  private updateControlHold() {
    const hold = this.controlHold;
    if (!hold) return;
    if (this.sp.Ui.isMenuOpen("RaceSex Menu")) { this.releaseControlHold("criação reaberta"); return; }
    if (Date.now() - hold.since > 90000) { this.releaseControlHold("tempo esgotado"); return; }
    const player = this.sp.Game.getPlayer();
    const loading = this.sp.Ui.isMenuOpen("Loading Menu");
    if (loading) { hold.loadingSeen = true; hold.loadedAt = 0; hold.applied = false; }
    const loaded = !loading && !!player && player.is3DLoaded();
    if (this.sessionId && this.sessionId !== hold.oldSession && loaded) { this.releaseControlHold("sessão nova"); return; }
    if (loaded && hold.loadingSeen) {
      const now = Date.now();
      if (!hold.loadedAt) hold.loadedAt = now;
      else if (now - hold.loadedAt > 8000) { this.releaseControlHold("personagem recarregado sem sessão nova da UI"); return; }
    }
    if (!hold.applied && loaded) { hold.applied = true; this.applyControlHold(); }
  }

  // Público para a reconexão iniciada pelo próprio cliente (depois da criação de
  // personagem), que não gera connectionDisconnect.
  // Aetherius (09/11): HUD de sobrevivência sumindo. O BrowserService esconde o navegador enquanto a UI
  // tem foco e só volta com aetheriusUiFocusChanged(false). Reconexão (resetSession) e página recarregada
  // (AetheriusUI.Ready) zeravam o foco sem esse aviso, e o HUD ficava escondido até reiniciar o jogo.
  // O pacote chega no tick (render thread): aqui só guarda o pedido. Equipar, ler o jogador e tocar a
  // animação (Papyrus) acontecem em updateGatherPose, no update.
  private setGatherPose(pose: string | null, equip: number) {
    if (!pose) {
      if (this.gatherPose) this.gatherPose = { ...this.gatherPose, stop: true };
      return;
    }
    const events: Record<string, [string, string]> = {
      mining: ["IdlePickaxeEnter", "IdleChairExitStart"],
      herb: ["IdleKneelingEnter", "IdleChairExitStart"],
      farm: ["IdleHoe", "IdleForceDefaultState"],
    };
    const pair = events[pose];
    if (!pair) return;
    this.gatherPose = { enter: pair[0], exit: pair[1], equip, equipPending: pose === "mining" && equip > 0, notBefore: 0, playing: false, stop: false };
  }

  private updateGatherPose() {
    const pose = this.gatherPose;
    if (!pose) return;
    const player = this.sp.Game.getPlayer();
    if (!player || player.isDead()) { this.gatherPose = null; return; }
    if (pose.stop) {
      this.gatherPose = null;
      if (pose.playing) { try { this.sp.Debug.sendAnimationEvent(player, pose.exit); } catch { /* ignore */ } }
      return;
    }
    if (pose.playing || Date.now() < pose.notBefore) return;
    if (pose.equipPending) {
      pose.equipPending = false;
      try {
        const pickaxe = Game.getFormEx(pose.equip);
        if (pickaxe) player.equipItem(pickaxe, false, true);
      } catch { /* ignore */ }
      // A picareta precisa terminar de equipar antes da animação.
      pose.notBefore = Date.now() + 700;
      return;
    }
    if (pose.equip === 0 && player.isWeaponDrawn()) { try { player.sheatheWeapon(); } catch { /* ignore */ } pose.notBefore = Date.now() + 400; return; }
    if (player.getAnimationVariableBool("IsEquipping") || player.getAnimationVariableBool("IsUnequipping")) return;
    pose.playing = true;
    try { this.sp.Debug.sendAnimationEvent(player, pose.enter); } catch { /* ignore */ }
  }

  private startAlchemyPose(pose: "alchemy" | "forge" | "tanning" = "alchemy") {
    if (this.alchemyPoseActive) return;
    this.workshopPose = pose === "forge" ? { enter: "IdleBlackSmithForgeEnter", exit: "IdleChairExitStart", alchemy: false }
      : pose === "tanning" ? { enter: "IdleTanningEnter", exit: "IdleChairExitStart", alchemy: false }
      : { enter: "IdleAlchemyEnter", exit: "IdleAlchemyExit", alchemy: true };
    const now = Date.now();
    this.alchemyPoseActive = true;
    this.alchemyFocusSeen = false;
    this.alchemyFocusLostSince = 0;
    this.alchemyPoseStartedAt = now;
    this.alchemyExiting = false;
    this.alchemyExitStopAt = 0;
    this.alchemyPendingAnim = true;
    this.alchemyPendingNotBefore = now + 260;
  }

  private isAnyMovementControlPressed(): boolean {
    try {
      return ALCHEMY_MOVEMENT_CONTROLS.some(control => {
        const key = this.sp.Input.getMappedKey(control, 0);
        return Number.isInteger(key) && key > 0 && key < 255 && this.sp.Input.isKeyPressed(key);
      });
    } catch {
      return false;
    }
  }

  private beginAlchemyPoseExit(now = Date.now()): void {
    const player = this.sp.Game.getPlayer();
    if (player && !player.isDead()) {
      try { this.sp.Debug.sendAnimationEvent(player, this.workshopPose.exit); } catch { /* ignore */ }
      try { this.sp.Debug.sendAnimationEvent(player, "IdleStop"); } catch { /* ignore */ }
      this.alchemyExiting = true;
      this.alchemyExitStopAt = now + 700;
      this.alchemyExitMenuSeenClosed = false;
      this.alchemyExitForceCount = 0;
    } else {
      this.alchemyExiting = false;
      this.alchemyExitStopAt = 0;
    }
  }

  private playSkyrimSound(formId: number): number {
    try {
      const player = Game.getPlayer();
      if (!player) return 0;
      const snd = this.sp.Sound.from(Game.getFormEx(formId));
      if (!snd) return 0;
      return snd.play(player) || 0;
    } catch {
      return 0;
    }
  }

  private stopAlchemyTableSound(): void {
    if (this.alchemyTableSoundInstance > 0) {
      try { this.sp.Sound.stopInstance(this.alchemyTableSoundInstance); } catch { /* ignore */ }
      this.alchemyTableSoundInstance = 0;
    }
    this.alchemyTableSoundNextAt = 0;
  }

  private stopAlchemyPose() {
    if (!this.alchemyPoseActive && !this.alchemyPendingAnim) return;
    this.alchemyPoseActive = false;
    this.alchemyFocusSeen = false;
    this.alchemyFocusLostSince = 0;
    this.alchemyPendingAnim = false;
    this.alchemyPendingNotBefore = 0;
    this.alchemyGuardUntil = 0;
    this.alchemyReopenPending = false;
    this.stopAlchemyTableSound();
    this.beginAlchemyPoseExit(Date.now());
    try {
      this.sp.Game.enablePlayerControls(true, true, true, true, true, true, true, true, 0);
    } catch { /* ignore */ }
  }

  private updateAlchemyGuard() {
    const now = Date.now();
    if (this.alchemyExiting && !this.alchemyPoseActive && !this.researchSession) {
      const player = this.sp.Game.getPlayer();
      if (!player || player.isDead() || player.isInCombat() || player.isOnMount()) {
        this.alchemyExiting = false;
        this.alchemyExitStopAt = 0;
      } else {
        const uiOpen = this.coreFocused || (this.sp.storage.aetheriusUiFocused === true);
        if (uiOpen) {
          this.alchemyExitStopAt = Math.max(this.alchemyExitStopAt, now + 450);
        } else {
          this.alchemyExitMenuSeenClosed = true;
          const moving = this.isAnyMovementControlPressed();
          if ((this.alchemyExitForceCount === 0 && (moving || now >= this.alchemyExitStopAt)) ||
              (this.alchemyExitForceCount > 0 && now >= this.alchemyExitStopAt)) {
            try { this.sp.Debug.sendAnimationEvent(player, "IdleStop"); } catch { /* ignore */ }
            try { this.sp.Debug.sendAnimationEvent(player, "IdleForceDefaultState"); } catch { /* ignore */ }
            this.alchemyExitForceCount++;
            if (this.alchemyExitForceCount < 2 && player.getSitState() !== 0) {
              this.alchemyExitStopAt = now + 150;
            } else {
              this.alchemyExiting = false;
              this.alchemyExitStopAt = 0;
            }
          }
        }
      }
    }
    if (this.alchemyPoseActive) {
      const player = this.sp.Game.getPlayer();
      if (!player || !player.is3DLoaded() || player.isDead()) {
        this.stopAlchemyPose();
        return;
      }
      if (!this.researchSession) {
        if (this.sp.Game.isMovementControlsEnabled() || this.sp.Game.isFightingControlsEnabled() || this.sp.Game.isActivateControlsEnabled()) {
          try {
            this.sp.Game.disablePlayerControls(true, true, false, false, false, false, true, false, 0);
          } catch { /* ignore */ }
        }
      }
      const craftingOpenNow = this.sp.Ui.isMenuOpen("Crafting Menu");
      if (this.alchemyPendingAnim && now >= this.alchemyPendingNotBefore && !craftingOpenNow) {
        if (player.isWeaponDrawn()) {
          try { player.sheatheWeapon(); } catch { /* ignore */ }
        } else if (!player.getAnimationVariableBool("IsUnequipping") && !player.getAnimationVariableBool("IsEquipping")) {
          this.alchemyPendingAnim = false;
          try { this.sp.Debug.sendAnimationEvent(player, this.workshopPose.enter); } catch { /* ignore */ }
          if (this.workshopPose.alchemy && !this.alchemyTableSoundNextAt) {
            this.advanceAlchemySoundCycle("table", now);
          }
        }
      } else if (this.workshopPose.alchemy && (!this.alchemyPendingAnim || this.alchemyTableSoundNextAt > 0)) {
        this.advanceAlchemySoundCycle("table", now);
      }
      const focusMenu = (this.sp.storage.aetheriusUiFocused === true);
      if (this.coreFocused || focusMenu) {
        this.alchemyFocusSeen = true;
        this.alchemyFocusLostSince = 0;
      } else if (this.alchemyFocusSeen && !this.hearthbrewActive) {
        if (!this.alchemyFocusLostSince) {
          this.alchemyFocusLostSince = now;
        } else if (now - this.alchemyFocusLostSince >= 250) {
          this.stopAlchemyPose();
          return;
        }
      } else if (!this.hearthbrewActive && now - this.alchemyPoseStartedAt > 5000) {
        this.stopAlchemyPose();
        return;
      }
    }
    if (now > this.alchemyGuardUntil && !this.alchemyReopenPending) return;
    const craftingOpen = this.sp.Ui.isMenuOpen("Crafting Menu");
    if (craftingOpen && now <= this.alchemyGuardUntil) {
      this.alchemyReopenPending = true;
      return;
    }
    if (!craftingOpen && this.alchemyReopenPending) {
      this.alchemyReopenPending = false;
      this.alchemyGuardUntil = 0;
      if (this.sessionId) this.sendToView({ type: "professionWorkshop", profession: "alchemist" });
    }
  }

  private releaseFocus(reason: string) {
    if (!this.coreFocused) return;
    this.coreFocused = false;
    this.sp.storage[INVENTORY_OPEN_KEY] = false;
    this.diagnose(`focus-released-${reason}`);
    this.nativeMap.onFocusChanged(false);
    this.emotes.onFocusChanged(false);
    this.controller.emitter.emit("aetheriusUiFocusChanged", false);
  }

  resetSession() {
    this.gatherPose = null;
    this.nativePoisonBaselineReady = false;
    this.lastNativeWeaponPoisons.clear();
    this.lastNativePotionCounts.clear();
    this.serverAppliedPoisonUntil = 0;
    this.stopAlchemyPose();
    this.alchemyExiting = false;
    this.alchemyExitStopAt = 0;
    this.alchemyExitMenuSeenClosed = false;
    this.alchemyExitForceCount = 0;
    this.destroyResearchBlip();
    if (this.researchSession) {
      this.researchSession = null;
      try { this.sp.Game.enablePlayerControls(true, true, true, true, true, true, true, true, 0); } catch { /* ignore */ }
    }
    this.researchSessionPendingAnim = false;
    this.researchSessionPendingNotBefore = 0;
    this.researchSessionPendingStop = false;
    this.researchSessionCancelSent = false;
    this.researchSessionCollectSent = false;
    this.researchSessionRetryAt = 0;
    this.researchSessionUiSeenClosed = false;
    this.destroyResearchSessionText();
    this.stopResearchSessionSounds();
    this.pendingAlchemyGrants = null;
    this.alchemySoundQueue = [];
    if (this.hearthbrewActive) {
      this.pendingMinigameCancel = "session-reset";
    }
    this.hearthbrewActive = false;
    this.pendingMinigameStart = null;
    if (this.forge3dActive) {
      this.pendingForgeCancel = "session-reset";
    }
    this.forge3dActive = false;
    this.forge3dBusyUntil = 0;
    this.pendingForgeStart = null;
    this.releaseFocus("session-reset");
    this.nativeMap.reset();
    this.emotes.reset();
    this.container.reset();
    this.sessionId = null;
    this.characterName = "";
    this.coreFocused = false;
    this.coreSnapshot = null;
    this.sentMenuLock = undefined;
    this.sp.storage[INVENTORY_OPEN_KEY] = false;
    this.sendToView({ type: "disconnect" });
  }

  // Aetherius: o inventário/feitiços da UI só pedem o snapshot quando o inventário do
  // jogador muda de verdade (antes era a cada 6 s com a tela aberta). Rajadas de
  // mudanças (pegar vários itens, trocar o equipamento) viram um aviso só.
  private inventoryChangedAt = 0;

  private onContainerChanged(e: ContainerChangedEvent) {
    if (e.oldContainer?.getFormID() === PLAYER_FORM_ID || e.newContainer?.getFormID() === PLAYER_FORM_ID)
      this.inventoryChangedAt = Date.now();
  }

  private onEquipChanged(e: EquipEvent) {
    if (e.actor?.getFormID() === PLAYER_FORM_ID) this.inventoryChangedAt = Date.now();
  }

  private notifyInventoryChange() {
    if (!this.inventoryChangedAt || Date.now() - this.inventoryChangedAt < INVENTORY_NOTIFY_DELAY_MS) return;
    this.inventoryChangedAt = 0;
    if (!this.sessionId) return;
    for (const moduleId of ["inventory", "spells"]) {
      const id = `local-${moduleId}-${Date.now().toString(36)}`;
      this.sendToView({ type: "envelope", envelope: {
        protocolVersion: 1, kind: "event", messageId: id, correlationId: id, sessionId: this.sessionId,
        moduleId, action: "changed", payload: {},
      } });
    }
  }

  // O pacote de sessão limpa a fila, então a trava é reenviada depois dele.
  private updateMenuLock() {
    const phase = (this.sp.storage["skyDeathInputState"] as { phase?: string } | undefined)?.phase;
    const reason = (phase && SKYDEATH_MENU_LOCKS[phase]) || null;
    if (reason === this.sentMenuLock) return;
    this.sentMenuLock = reason;
    this.sendToView({ type: "lock", reason });
    if (reason && this.hearthbrewActive) {
      this.pendingMinigameCancel = "skydeath";
    }
    if (reason && this.forge3dActive) {
      this.pendingForgeCancel = "skydeath";
    }
  }

  // Reset de aparência (17/11): diz à tela de criação se dá para cancelar (o bridge mostra o botão Cancelar).
  setChargenCancelable(cancelable: boolean) {
    this.sendToView({ type: "chargenCancelable", cancelable });
  }

  private sendToView(packet: unknown) {
    try {
      const serialized = JSON.stringify(packet);
      const size = utf8ByteLength(serialized);
      if (size > MAX_ENVELOPE_BYTES + 1024) return;
      const { type, envelope } = packet as { type?: string; envelope?: UiEnvelope };
      if (type === "session" || type === "disconnect") { this.bridgeQueue = []; this.bridgeQueueBytes = 0; this.spellSchools.reset(); }
      if (this.bridgeQueue.length >= 128 || this.bridgeQueueBytes + size > 512 * 1024) { this.diagnose("bridge-queue-limit"); return; }
      const payload = envelope?.payload as { items?: Array<{ category?: string }>; item?: { category?: string } } | undefined;
      const projectSchools = envelope?.kind === "response" &&
        (envelope.moduleId === "spells" || envelope.moduleId === "inventory") &&
        (payload && Array.isArray(payload.items) ? payload.items.some(row => row?.category === "spells") : payload?.item?.category === "spells");
      this.bridgeQueue.push({ serialized, size, projectSchools, moduleId: envelope?.moduleId });
      this.bridgeQueueBytes += size;
    } catch { /* malformed local packet */ }
  }

  private potionQueue: string[] = [];
  private equipQueue: { text: string; slot: number }[] = [];
  private craftedPotionQueue: Array<{
    payload: string;
    poison: boolean;
    weaponBaseId?: number;
    readyAt: number;
    retries: number;
  }> = [];
  private serverAppliedPoisonUntil = 0;
  private nativePoisonPollAt = 0;
  private nativePoisonBaselineReady = false;
  private lastNativeWeaponPoisons = new Map<string, { poisonId: number; poisonCount: number }>();
  private lastNativePotionCounts = new Map<string, number>();
  private dispelSpellsPending = false;
  private pendingAlchemyGrants: {
    ensure: Array<{ plugin: string; localFormId: number }>;
    remove: Array<{ plugin: string; localFormId: number }>;
    alchemySkill?: number;
  } | null = null;

  private pollNativeWeaponPoison(): void {
    if (!this.sessionId) return;
    const now = Date.now();
    if (now < this.nativePoisonPollAt) return;
    this.nativePoisonPollAt = now + 250;

    try {
      if (!this.controller.lookupListener(NetworkingService).isConnected()) return;
      const player = Game.getPlayer();
      if (!player) return;

      const inv = getInventory(player);
      const curPotionCounts = new Map<string, number>();
      const curWeaponPoisons = new Map<string, { baseId: number; hand: "left" | "right"; poisonId: number; poisonCount: number }>();

      for (const e of inv.entries) {
        if (!e || e.count <= 0) continue;
        const form = Game.getFormEx(e.baseId);
        if (!form) continue;
        const fType = form.getType();
        if (fType === FormType.Potion) {
          const itemName = (e.name && e.name.length > 0) ? e.name : (form.getName() || "");
          const pk = `${e.baseId}|${itemName}`;
          curPotionCounts.set(pk, (curPotionCounts.get(pk) || 0) + e.count);
        } else if (fType === FormType.Weapon && e.poisonId && e.poisonCount && e.poisonCount > 0) {
          const hand: "left" | "right" = (e.wornLeft && !e.worn) ? "left" : "right";
          const wk = `${e.baseId}:${hand}`;
          curWeaponPoisons.set(wk, {
            baseId: e.baseId,
            hand,
            poisonId: e.poisonId,
            poisonCount: e.poisonCount,
          });
        }
      }

      if (!this.nativePoisonBaselineReady) {
        this.nativePoisonBaselineReady = true;
        this.lastNativePotionCounts = curPotionCounts;
        this.lastNativeWeaponPoisons.clear();
        curWeaponPoisons.forEach((v, k) => {
          this.lastNativeWeaponPoisons.set(k, { poisonId: v.poisonId, poisonCount: v.poisonCount });
        });
        return;
      }

      curWeaponPoisons.forEach((cur, wk) => {
        const prev = this.lastNativeWeaponPoisons.get(wk);
        const changed = !prev || prev.poisonId !== cur.poisonId || cur.poisonCount > prev.poisonCount;
        if (!changed) return;
        // Ignora venenos dinâmicos (0xFF...) ou recém-aplicados pelo servidor via aetheriusApplyCraftedPotion
        if (((cur.poisonId >>> 24) & 0xff) === 0xff || now < this.serverAppliedPoisonUntil) return;

        let consumedName = "";
        this.lastNativePotionCounts.forEach((prevCnt, pk) => {
          if (consumedName) return;
          const sep = pk.indexOf("|");
          if (sep <= 0) return;
          const pid = Number(pk.slice(0, sep));
          if (pid !== cur.poisonId) return;
          const nowCnt = curPotionCounts.get(pk) || 0;
          if (nowCnt < prevCnt) {
            consumedName = pk.slice(sep + 1);
          }
        });
        if (!consumedName) {
          const pForm = Game.getFormEx(cur.poisonId);
          consumedName = pForm ? (pForm.getName() || "") : "";
        }

        const message: CustomPacketMessage = {
          t: MsgType.CustomPacket,
          contentJsonDump: JSON.stringify({
            type: "alchemy:nativePoisonApplied",
            weaponBaseId: cur.baseId,
            poisonBaseId: cur.poisonId,
            poisonName: consumedName,
            hand: cur.hand,
            count: cur.poisonCount,
          }),
        };
        this.controller.emitter.emit("sendMessage", { message, reliability: "reliable" });
      });

      this.lastNativePotionCounts = curPotionCounts;
      this.lastNativeWeaponPoisons.clear();
      curWeaponPoisons.forEach((v, k) => {
        this.lastNativeWeaponPoisons.set(k, { poisonId: v.poisonId, poisonCount: v.poisonCount });
      });
    } catch { /* ignora erro transitório */ }
  }

  private nextIndependentBridgePacket(): number {
    const blocked = new Set<string>();
    return this.bridgeQueue.findIndex(packet => {
      if (packet.projectSchools && packet.moduleId) blocked.add(packet.moduleId);
      return packet.moduleId !== undefined && !blocked.has(packet.moduleId);
    });
  }

  private flushBridge(): void {
    if (this.pendingAlchemyGrants) {
      try {
        const player = Game.getPlayer();
        if (player) {
          const sync = this.pendingAlchemyGrants;
          this.pendingAlchemyGrants = null;
          for (const item of sync.remove) {
            const perk = this.sp.Perk.from(this.sp.Game.getFormFromFile(item.localFormId, item.plugin));
            if (perk && player.hasPerk(perk)) player.removePerk(perk);
          }
          for (const item of sync.ensure) {
            const perk = this.sp.Perk.from(this.sp.Game.getFormFromFile(item.localFormId, item.plugin));
            if (perk && !player.hasPerk(perk)) player.addPerk(perk);
          }
          if (typeof sync.alchemySkill === "number" && Number.isFinite(sync.alchemySkill)) {
            if (player.getBaseActorValue("Alchemy") !== sync.alchemySkill) {
              player.setActorValue("Alchemy", sync.alchemySkill);
            }
          }
        }
      } catch { /* tenta novamente no próximo update */ }
    }
    if (this.equipQueue.length) {
      try {
        const player = Game.getPlayer();
        if (player) for (const e of this.equipQueue.splice(0)) player.sendModEvent("AetheriusUI.EquipInstance", e.text, e.slot);
      } catch { /* tenta no próximo update */ }
    }
    if (this.potionQueue.length) {
      try {
        const player = Game.getPlayer();
        if (player) for (const desc of this.potionQueue.splice(0)) player.sendModEvent("AetheriusUI.ApplyPotion", desc, 0);
      } catch { /* tenta no próximo update */ }
    }
    if (this.dispelSpellsPending) {
      try {
        const player = Game.getPlayer();
        if (player && typeof player.dispelAllSpells === "function") {
          player.dispelAllSpells();
        }
        this.dispelSpellsPending = false;
      } catch { /* tenta novamente no próximo update */ }
    }
    if (this.craftedPotionQueue.length) {
      try {
        const player = Game.getPlayer();
        if (player) {
          const now = Date.now();
          const pending = this.craftedPotionQueue.splice(0);
          const deferred: typeof pending = [];
          for (const entry of pending) {
            if (entry.readyAt > now) {
              deferred.push(entry);
              continue;
            }
            if (entry.poison) {
              this.serverAppliedPoisonUntil = Math.max(this.serverAppliedPoisonUntil, now + 3000);
              const hasRight = Boolean(player.getEquippedWeapon(false));
              const hasLeft = Boolean(player.getEquippedWeapon(true));
              if (!hasRight && !hasLeft && entry.weaponBaseId && entry.retries < 6) {
                if (entry.retries === 0 || entry.retries === 2) {
                  const weapForm = this.sp.Game.getFormEx(entry.weaponBaseId);
                  if (weapForm && player.getItemCount(weapForm) > 0) {
                    player.equipItem(weapForm, false, true);
                  }
                }
                deferred.push({
                  ...entry,
                  readyAt: now + 180,
                  retries: entry.retries + 1,
                });
                continue;
              }
            }
            player.sendModEvent("AetheriusAlchemy.ApplyCrafted", entry.payload, 0);
          }
          if (deferred.length) {
            this.craftedPotionQueue.unshift(...deferred);
          }
        }
      } catch { /* tenta no próximo update */ }
    }
    this.pollNativeWeaponPoison();
    if (this.alchemyToxicityQueue.length) {
      try {
        const player = Game.getPlayer();
        if (player) {
          for (const jsonPayload of this.alchemyToxicityQueue.splice(0)) {
            player.sendModEvent("AetheriusAlchemy.SyncToxicityMap", jsonPayload, 0);
          }
        }
      } catch { /* tenta no próximo update */ }
    }
    if (this.pendingMinigameStart) {
      try {
        const player = Game.getPlayer();
        if (player) {
          const payload = this.pendingMinigameStart;
          this.pendingMinigameStart = null;
          player.sendModEvent("AetheriusAlchemy.StartMinigame", payload, 0);
        }
      } catch { /* tenta no próximo update */ }
    }
    if (this.pendingMinigameCancel) {
      try {
        const player = Game.getPlayer();
        if (player) {
          const reason = this.pendingMinigameCancel;
          this.pendingMinigameCancel = null;
          this.hearthbrewActive = false;
          player.sendModEvent("AetheriusAlchemy.CancelMinigame", reason, 0);
        }
      } catch { /* tenta no próximo update */ }
    }
    if (this.pendingForgeStart) {
      try {
        const player = Game.getPlayer();
        if (player) {
          const payload = this.pendingForgeStart;
          this.pendingForgeStart = null;
          player.sendModEvent("AetheriusForge.StartMinigame", payload, 0);
        }
      } catch { /* tenta no próximo update */ }
    }
    if (this.pendingForgeCancel) {
      try {
        const player = Game.getPlayer();
        if (player) {
          const reason = this.pendingForgeCancel;
          this.pendingForgeCancel = null;
          this.forge3dActive = false;
          player.sendModEvent("AetheriusForge.CancelMinigame", reason, 0);
        }
      } catch { /* tenta no próximo update */ }
    }
    if (this.alchemySoundQueue.length) {
      for (const item of this.alchemySoundQueue.splice(0)) {
        if (item.kind === "fail") {
          this.playSkyrimSound(ALCHEMY_FAIL_SOUND);
        } else if (item.kind === "poison") {
          this.playSkyrimSound(ALCHEMY_POISON_SOUND);
        } else {
          this.playSkyrimSound(ALCHEMY_POTION_SOUND);
        }
        if (item.learned && item.kind !== "fail") {
          this.playSkyrimSound(ALCHEMY_LEARN_SOUND);
        }
      }
    }
    if (this.notificationQueue.length) {
      try {
        for (const text of this.notificationQueue.splice(0)) {
          this.sp.Debug.notification(text);
        }
      } catch { /* tenta no próximo update se necessário */ }
    }
    if (!this.bridgeQueue.length) return;
    // Network customPacket is emitted from tick (render thread). Papyrus/native
    // calls are legal in update only. Retain packets until a player is available.
    try {
      const player = Game.getPlayer();
      if (!player) { this.diagnose("bridge-player-unavailable"); return; }
      let waitingForSchool = false;
      for (let count = 0; count < 16 && this.bridgeQueue.length;) {
        const index = waitingForSchool ? this.nextIndependentBridgePacket() : 0;
        if (index < 0) break;
        const packet = this.bridgeQueue[index];
        const projected = packet.projectSchools ? this.spellSchools.prepare(packet.serialized) : packet.serialized;
        if (projected === null) {
          // Other modules can continue while Papyrus reads schools.
          waitingForSchool = true;
          continue;
        }
        player.sendModEvent(TO_VIEW, projected, 0);
        this.bridgeQueue.splice(index, 1);
        this.bridgeQueueBytes -= packet.size;
        count++;
        this.diagnose("bridge-event-sent");
      }
    } catch (error) {
      this.diagnose(`bridge-event-failed:${error instanceof Error ? error.message.slice(0, 240).replace(/[\r\n]/g, " ") : "unknown"}`);
      // O carregamento da página/personagem pode ainda não ter terminado.
    }
  }
}

