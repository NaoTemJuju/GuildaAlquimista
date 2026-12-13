import fs from "fs";
import path from "path";

interface PoisonModule {
  createWeaponPoisonService: (port: Record<string, unknown>, config?: Record<string, unknown>) => {
    registerWeaponPoison: (actorId: number, entry: unknown) => boolean;
    getActiveWeaponPoisons: (actorId: number) => Record<number, { name: string; charges: number }>;
    clearActorPoisons: (actorId: number) => void;
    handleWeaponHit: (
      aggressorId: number,
      targetId: number,
      sourceId: number,
      blocked: boolean,
      bash: boolean,
      baseDamage?: number,
    ) => { triggered: boolean };
    dispose: () => void;
  };
}

function resolvePoisonModulePath(): string {
  const candidates = [
    process.env.AETHERIUS_WEAPON_POISON_MODULE_PATH,
    path.resolve(process.cwd(), "weapon-poison-module/src/index.cjs"),
    path.resolve(process.cwd(), "../weapon-poison-module/src/index.cjs"),
  ].filter((p): p is string => Boolean(p && p.trim()));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0] || path.resolve(process.cwd(), "weapon-poison-module/src/index.cjs");
}

function loadPoisonModule(): PoisonModule | null {
  const modulePath = resolvePoisonModulePath();
  if (!fs.existsSync(modulePath)) {
    console.warn(`[AetheriusWeaponPoison] Módulo não encontrado em '${modulePath}'. Sistema de venenos inativo.`);
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(modulePath) as PoisonModule;
  } catch (err) {
    console.error("[AetheriusWeaponPoison] Falha ao carregar módulo:", (err as Error)?.message || err);
    return null;
  }
}

export interface WeaponPoisonSystemHandle {
  attachHitHook(): void;
  onDisconnect(actorId: number): void;
  dispose(): void;
}

/**
 * Registra o sistema autoritativo de venenos em armas de forma independente da Alquimia.
 * Controlado por feature flag (`ENABLE_WEAPON_POISON=true`), seguindo a convenção da frente de dano.
 */
export function registerWeaponPoisonSystem(host: Record<string, any>): WeaponPoisonSystemHandle {
  const enabled = process.env.ENABLE_WEAPON_POISON === "true";
  const serverSettings = typeof host?.getServerSettings === "function" ? host.getServerSettings() : null;
  const nativeWeaponPoisonEnabled = Boolean(
    serverSettings?.aetheriusCombat?.fixes?.weaponPoison || serverSettings?.aetheriusCombat?.weaponPoison,
  );
  if (enabled && nativeWeaponPoisonEnabled) {
    console.warn(
      "[AetheriusWeaponPoison] Chave C++ aetheriusCombat.fixes.weaponPoison já está ativa; módulo TS mantido desligado para evitar duplicidade.",
    );
    return {
      attachHitHook() {},
      onDisconnect() {},
      dispose() {},
    };
  }
  const mod = enabled ? loadPoisonModule() : null;

  if (!enabled || !mod) {
    if (!enabled) {
      console.log("[AetheriusWeaponPoison] Desativado (ENABLE_WEAPON_POISON != true).");
    }
    return {
      attachHitHook() {},
      onDisconnect() {},
      dispose() {},
    };
  }

  function resolveMgefBinaryMeta(plugin: string, localFormId: number): { flags: number; effectType: number; primaryAV: number } | null {
    const hex = localFormId.toString(16).toLowerCase();
    const desc = `${hex}:${plugin}`;
    const mgefId = Number(host?.getIdFromDesc?.(desc)) || 0;
    if (!mgefId) return null;
    const rec = host?.lookupEspmRecordById?.(mgefId)?.record;
    if (!rec) return null;
    for (const f of rec.fields || []) {
      if (f.type === "DATA") {
        const buf = Buffer.from(f.data);
        if (buf.length >= 0x4c) {
          return {
            flags: buf.readUInt32LE(0),
            effectType: buf.readUInt32LE(0x40),
            primaryAV: buf.readInt32LE(0x44),
          };
        }
      }
    }
    return null;
  }

  const service = mod.createWeaponPoisonService({
    resolveMgefBinaryMeta,
    isActorDead(actorId: number): boolean {
      return Boolean(host?.get?.(actorId, "isDead"));
    },
    damageActorValue(actorId: number, avName: string, magnitude: number): void {
      const desc = host?.getDescFromId?.(actorId);
      if (!desc) return;
      host.callPapyrusFunction?.("method", "Actor", "DamageActorValue", { type: "form", desc }, [avName, Math.abs(magnitude)]);
    },
    restoreActorValue(actorId: number, avName: string, magnitude: number): void {
      const desc = host?.getDescFromId?.(actorId);
      if (!desc) return;
      host.callPapyrusFunction?.("method", "Actor", "RestoreActorValue", { type: "form", desc }, [avName, Math.abs(magnitude)]);
    },
    setActorValue(actorId: number, avName: string, value: number): void {
      const desc = host?.getDescFromId?.(actorId);
      if (!desc) return;
      host.callPapyrusFunction?.("method", "Actor", "SetActorValue", { type: "form", desc }, [avName, value]);
    },
    notifyActor(actorId: number, text: string): void {
      const userId = host?.getUserByActor?.(actorId);
      if (typeof userId === "number" && userId >= 0) {
        host.sendCustomPacket?.(userId, JSON.stringify({ customPacketType: "aetheriusNotification", text }));
      }
    },
    applyCatalog2PoisonEffects(aggressorId: number, targetId: number, effects: unknown[], baseDamage: number): unknown {
      const cat2 = (globalThis as any).aetheriusAlchemyCatalog2;
      if (cat2 && typeof cat2.onWeaponPoisonHit === "function") {
        return cat2.onWeaponPoisonHit(aggressorId, targetId, effects, baseDamage);
      }
      return { applied: [], executed: 0 };
    },
    isTargetCcImmune(targetId: number): boolean {
      const cm = (globalThis as any).aetheriusAlchemyCatalog2?.getCombatModifiers?.(targetId);
      return Boolean(cm?.ccImmunity);
    },
    getMagickaDrainMultiplier(targetId: number): number {
      const pct = Number((globalThis as any).aetheriusAlchemyCatalog2?.getCombatModifiers?.(targetId)?.magickaDrainReductionPercent || 0);
      return pct > 0 ? Math.max(0.1, 1 - pct / 100) : 1;
    },
    log(message: string): void {
      console.log(message);
    },
  });

  function attachHitHook(): void {
    const prevHit = host.onAetheriusHit;
    if (prevHit?.__aetheriusWeaponPoisonWrapped) return;
    const wrappedHit = (
      aggressorId: number,
      targetId: number,
      sourceId: number,
      blocked: boolean,
      bash: boolean,
      damage: number,
    ) => {
      try {
        service.handleWeaponHit(aggressorId, targetId, sourceId, blocked, bash, damage);
      } catch (err) {
        console.warn("[AetheriusWeaponPoison] Erro em onAetheriusHit:", (err as Error)?.message || err);
      }
      if (typeof prevHit === "function") {
        return prevHit(aggressorId, targetId, sourceId, blocked, bash, damage);
      }
      return true;
    };
    (wrappedHit as { __aetheriusWeaponPoisonWrapped?: boolean }).__aetheriusWeaponPoisonWrapped = true;
    host.onAetheriusHit = wrappedHit;
    console.log("[AetheriusWeaponPoison] Hook onAetheriusHit instalado.");
  }

  const g = globalThis as Record<string, unknown>;
  g.aetheriusRegisterWeaponPoison = (actorId: number, entry: unknown) => service.registerWeaponPoison(actorId, entry);
  g.aetheriusGetActiveWeaponPoisons = (actorId: number) => service.getActiveWeaponPoisons(actorId);
  g.aetheriusWeaponPoisonHook = attachHitHook;

  console.log("[AetheriusWeaponPoison] Sistema registrado (ENABLE_WEAPON_POISON=true).");

  return {
    attachHitHook,
    onDisconnect(actorId: number): void {
      service.clearActorPoisons(actorId);
    },
    dispose(): void {
      service.dispose();
    },
  };
}
