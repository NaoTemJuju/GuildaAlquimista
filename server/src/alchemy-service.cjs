'use strict';

const { randomUUID } = require('node:crypto');
const { buildUiPreview, calculateRecipe } = require('./recipe-engine.cjs');
const { composeAlchemyProfessionGrants } = require('./perk-grants.cjs');
const { buildEffectTierMap, getEffectTier } = require('./research-engine.cjs');
const { fail, normalizeFormKey, normalizeRankId, rankIndex } = require('./rules.cjs');

function createAlchemyService({
  config,
  professionPort,
  inventoryPort,
  perkDeliveryPort = null,
  standby = false,
  now = Date.now,
  tokenTtlMs = 120_000
}) {
  if (!config) fail('INVALID_CONFIG', 'Configuração de Alquimia obrigatória.');
  const effectTierMap = buildEffectTierMap(config);
  const preparations = new Map();
  const minigameSessions = new Map();

  function parseStableKeyParts(rawKey) {
    try {
      const norm = normalizeFormKey(String(rawKey || ''));
      const [plugin, hex] = norm.split('|');
      const localFormId = parseInt(hex, 16);
      return { plugin, localFormId: Number.isFinite(localFormId) ? localFormId : 0 };
    } catch {
      return { plugin: '', localFormId: 0 };
    }
  }

  function purgeExpired() {
    const t = now();
    for (const [token, entry] of preparations.entries()) {
      if (entry.expiresAt <= t) preparations.delete(token);
    }
    for (const [sid, entry] of minigameSessions.entries()) {
      if (entry.expiresAt <= t) minigameSessions.delete(sid);
    }
  }

  function standbyResponse() {
    return {
      ok: false,
      standby: true,
      code: 'ACTION_UNAVAILABLE',
      reason: 'Sistema de Alquimia em espera: aguardando ativação autoritativa no servidor.'
    };
  }

  function buildIngredientView(catalog, inventoryByDefId) {
    const list = [];
    for (const [defId, count] of inventoryByDefId.entries()) {
      if (count <= 0) continue;
      const item = catalog.get(defId);
      if (!item) continue;
      list.push({
        definitionId: defId,
        name: item.name,
        count,
        effects: (item.effects || []).map(eff => {
          const isKnown = Boolean(eff.known);
          if (!isKnown) {
            return { effectId: eff.effectId, known: false, name: null };
          }
          return {
            effectId: eff.effectId,
            known: true,
            name: eff.name,
            tier: getEffectTier(eff.effectKey, effectTierMap)
          };
        })
      });
    }
    list.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    return list;
  }

  function getAuxRecipeList() {
    const raw = config.research?.auxiliaryRecipes || {};
    return Object.values(raw).filter(r => r && typeof r.id === 'string' && Array.isArray(r.inputs));
  }

  function buildAuxView(inv, rank) {
    const idx = rankIndex(rank);
    const auxCounts = inv.auxCountsByKey instanceof Map ? inv.auxCountsByKey : new Map();
    return getAuxRecipeList()
      .filter(recipe => {
        const reqItemKey = recipe.requiredItem?.key ? normalizeFormKey(recipe.requiredItem.key) : '';
        if (!reqItemKey) return true;
        const reqItemCount = Number(auxCounts.get(reqItemKey) ?? inv.inventoryByDefId?.get(reqItemKey) ?? 0);
        return reqItemCount >= 1;
      })
      .map(recipe => {
      let maxOps = config.maxOperations ?? 100;
      const inputs = recipe.inputs.map(inp => {
        const req = Number(inp.count || 1);
        if (Array.isArray(inp.anyOf) && inp.anyOf.length > 0) {
          let totalAvailable = 0;
          const options = inp.anyOf.map(opt => {
            const oKey = normalizeFormKey(opt.key);
            const oAvail = Number(auxCounts.get(oKey) ?? inv.inventoryByDefId?.get(oKey) ?? 0);
            totalAvailable += Math.max(0, oAvail);
            return { key: oKey, name: opt.name || oKey, available: oAvail };
          });
          maxOps = Math.min(maxOps, Math.floor(Math.max(0, totalAvailable) / Math.max(1, req)));
          return {
            key: String(inp.key || 'any'),
            name: inp.name,
            required: req,
            available: totalAvailable,
            anyOf: options
          };
        }
        const key = normalizeFormKey(inp.key);
        const available = Number(auxCounts.get(key) ?? inv.inventoryByDefId?.get(key) ?? 0);
        maxOps = Math.min(maxOps, Math.floor(Math.max(0, available) / Math.max(1, req)));
        return {
          key,
          name: inp.name,
          required: req,
          available
        };
      });
      const minRankIdx = rankIndex(recipe.minRank || 'novice');
      const rankBlocked = idx < minRankIdx;
      const researcherBlocked = Boolean(recipe.requiresResearcher && !inv.isResearcher);
      const reqItemKey = recipe.requiredItem?.key ? normalizeFormKey(recipe.requiredItem.key) : '';
      const reqItemCount = reqItemKey ? Number(auxCounts.get(reqItemKey) ?? inv.inventoryByDefId?.get(reqItemKey) ?? 0) : 1;
      const missingReqItem = Boolean(reqItemKey && reqItemCount < 1);
      const blocked = rankBlocked || researcherBlocked || missingReqItem;
      let reason = '';
      if (researcherBlocked) reason = 'Exclusivo do cargo Pesquisador.';
      else if (rankBlocked) reason = recipe.minRank === 'specialist' ? 'Exclusivo do cargo Especialista ou superior.' : 'Sua patente não permite esse preparo.';
      else if (missingReqItem) reason = `Requer no inventário: ${recipe.requiredItem?.name || reqItemKey}.`;
      return {
        id: recipe.id,
        name: recipe.name,
        description: recipe.description || '',
        outputKey: normalizeFormKey(recipe.output),
        outputName: recipe.outputName || recipe.name,
        outputCount: Number(recipe.outputCount || 1),
        seconds: Number(recipe.seconds || 4),
        minRank: recipe.minRank || 'novice',
        requiresResearcher: Boolean(recipe.requiresResearcher),
        requiredItem: reqItemKey ? { key: reqItemKey, name: recipe.requiredItem?.name || reqItemKey, owned: reqItemCount >= 1 } : null,
        reason,
        canCraft: !blocked && maxOps >= 1,
        maxOperations: blocked ? 0 : Math.max(0, maxOps),
        inputs
      };
    });
  }

  async function syncGrants(ctx, rank) {
    if (!perkDeliveryPort || typeof perkDeliveryPort.projectProfessionGrants !== 'function') return;
    const grants = composeAlchemyProfessionGrants(rank, config);
    await perkDeliveryPort.projectProfessionGrants(ctx, grants);
  }

  async function getSnapshot(ctx) {
    if (standby || !professionPort || !inventoryPort) return standbyResponse();
    const career = await professionPort.getCareer(ctx);
    const inv = await inventoryPort.getAlchemyInventory(ctx);
    const rank = career.professionId === 'alchemist' ? normalizeRankId(career.rank) : 'none';
    await syncGrants(ctx, rank);

    return {
      ok: true,
      revision: Number(career.revision || 0),
      rank,
      characterName: ctx.characterName || '',
      portable: Boolean(inv.portableSession),
      hasPortableKit: Boolean(inv.hasPortableKit),
      vigor: career.vigor || null,
      bottles: Number(inv.bottles || 0),
      crystallizedBottles: Number(inv.crystallizedBottles || 0),
      dregsCount: Number(inv.dregsCount || 0),
      auxiliaryRecipes: buildAuxView(inv, rank),
      ingredients: buildIngredientView(inv.catalogByDefId, inv.inventoryByDefId),
      message: inv.portableSession
        ? 'Kit Portátil pronto. Selecione dois ou três ingredientes (Preparar simples, máx. 2).'
        : (rankIndex(rank) >= 1
          ? 'Bancada pronta. Selecione dois ou três ingredientes.'
          : 'Requer profissão Alquimista no rank Novato ou superior.')
    };
  }

  async function prepare(ctx, payload) {
    if (standby || !professionPort || !inventoryPort) return standbyResponse();
    purgeExpired();
    const career = await professionPort.getCareer(ctx);
    const rank = career.professionId === 'alchemist' ? normalizeRankId(career.rank) : 'none';
    const inv = await inventoryPort.getAlchemyInventory(ctx);
    const forcePortable = Boolean(inv.portableSession || (payload && payload.portable));
    if (forcePortable && !inv.hasPortableKit && !inv.portableSession) {
      fail('MISSING_PORTABLE_KIT', 'Você precisa de um Kit Alquímico Portátil no inventário.');
    }
    const normalizedPayload = payload && typeof payload === 'object'
      ? { ...payload, portable: forcePortable }
      : payload;

    const grants = composeAlchemyProfessionGrants(rank, config);
    const activePerks = new Set(grants.map(g => g.definition.stableFormKey));
    for (const extra of inv.activePerks || []) activePerks.add(normalizeFormKey(extra));

    const recipe = calculateRecipe({
      request: normalizedPayload,
      rank,
      alchemySkill: Number(inv.alchemySkill ?? 20),
      fortifyPercent: Number(inv.fortifyPercent ?? 0),
      bottles: Number(inv.bottles ?? 0),
      crystallizedBottles: Number(inv.crystallizedBottles ?? 0),
      signerName: ctx.characterName || '',
      inventoryByDefId: inv.inventoryByDefId,
      ingredientCatalogByDefId: inv.catalogByDefId,
      activePerks,
      config
    });

    const token = randomUUID();
    preparations.set(token, {
      sessionId: ctx.sessionId,
      characterId: ctx.characterId,
      signerName: ctx.characterName || '',
      request: recipe.request,
      fingerprint: recipe.fingerprint,
      expiresAt: now() + tokenTtlMs
    });

    return {
      ok: true,
      revision: Number(career.revision || 0),
      rank,
      characterName: ctx.characterName || '',
      portable: Boolean(recipe.portable),
      hasPortableKit: Boolean(inv.hasPortableKit),
      vigor: career.vigor || null,
      bottles: Number(inv.bottles || 0),
      crystallizedBottles: Number(inv.crystallizedBottles || 0),
      dregsCount: Number(inv.dregsCount || 0),
      auxiliaryRecipes: buildAuxView(inv, rank),
      ingredients: buildIngredientView(inv.catalogByDefId, inv.inventoryByDefId),
      preview: buildUiPreview(
        recipe,
        token,
        inv.inventoryByDefId,
        inv.catalogByDefId,
        Number(inv.bottles || 0),
        Number(inv.crystallizedBottles || 0)
      ),
      message: 'Preparação validada pelo servidor. Nenhum ingrediente foi consumido.'
    };
  }

  async function craft(ctx, payload) {
    if (standby || !professionPort || !inventoryPort) return standbyResponse();
    purgeExpired();
    const token = payload && typeof payload.token === 'string' ? payload.token : '';
    const saved = preparations.get(token);
    if (!saved || saved.sessionId !== ctx.sessionId || saved.characterId !== ctx.characterId) {
      fail('INVALID_TOKEN', 'Token de produção inválido, expirado ou já utilizado.');
    }
    preparations.delete(token);

    const career = await professionPort.getCareer(ctx);
    const rank = career.professionId === 'alchemist' ? normalizeRankId(career.rank) : 'none';
    const inv = await inventoryPort.getAlchemyInventory(ctx);
    if (saved.request.portable && !inv.hasPortableKit && !inv.portableSession) {
      fail('MISSING_PORTABLE_KIT', 'Você precisa de um Kit Alquímico Portátil no inventário.');
    }
    const grants = composeAlchemyProfessionGrants(rank, config);
    const activePerks = new Set(grants.map(g => g.definition.stableFormKey));
    for (const extra of inv.activePerks || []) activePerks.add(normalizeFormKey(extra));

    const current = calculateRecipe({
      request: saved.request,
      rank,
      alchemySkill: Number(inv.alchemySkill ?? 20),
      fortifyPercent: Number(inv.fortifyPercent ?? 0),
      bottles: Number(inv.bottles ?? 0),
      crystallizedBottles: Number(inv.crystallizedBottles ?? 0),
      signerName: saved.signerName || ctx.characterName || '',
      inventoryByDefId: inv.inventoryByDefId,
      ingredientCatalogByDefId: inv.catalogByDefId,
      activePerks,
      config
    });

    if (current.fingerprint !== saved.fingerprint) {
      fail('RECIPE_STALE', 'A receita ou o estado do personagem mudou; prepare novamente.');
    }

    const vigorCost = (config.vigorCostPerOperation ?? 1) * current.request.operations;
    const expectedXp = current.failed ? 0 : (config.xpByRank?.[current.rank] ?? 10) * current.request.operations;

    const operationId = randomUUID();
    const reservation = await professionPort.authorizeActivity(ctx, {
      operationId,
      professionId: 'alchemist',
      sourceSystem: 'alchemy-system',
      requiredRank: current.rank,
      vigorCost,
      expectedXp
    });
    if (!reservation || reservation.allowed !== true) {
      fail(reservation?.reason || 'PROFESSION_DENIED', 'Autorização profissional recusada pelo servidor.');
    }

    let commitResult;
    try {
      commitResult = await inventoryPort.commitAlchemy(ctx, {
        operationId,
        costs: Object.fromEntries(current.costs.entries()),
        bottleCost: current.bottleCost,
        bottleType: current.bottleType,
        dregsOutputCount: current.dregsOutputCount || 0,
        product: {
          failed: Boolean(current.failed),
          name: current.productName,
          poison: current.poison,
          outputCount: current.outputCount,
          effects: current.effects.filter(e => !e.removed).map(e => ({
            effectKey: e.effectKey,
            effectId: e.effectId,
            name: e.name,
            magnitude: e.magnitude,
            duration: e.duration,
            area: e.area
          }))
        }
      });
      await professionPort.settleActivity(ctx, {
        operationId,
        terminal: 'committed',
        resultRef: commitResult?.resultRef || `alchemy:${operationId}`
      });
    } catch (err) {
      await professionPort.settleActivity(ctx, {
        operationId,
        terminal: 'cancelled',
        resultRef: null
      }).catch(() => {});
      throw err;
    }

    const nextCareer = await professionPort.getCareer(ctx);
    const nextRank = nextCareer.professionId === 'alchemist' ? normalizeRankId(nextCareer.rank) : 'none';
    await syncGrants(ctx, nextRank);
    const nextInv = await inventoryPort.getAlchemyInventory(ctx);

    const discoveredEffects = !current.failed && Array.isArray(commitResult?.discoveredEffects)
      ? commitResult.discoveredEffects
      : [];
    const discoveredSummary = discoveredEffects
      .map(d => `${d.ingredientName} (${d.effectName})`)
      .filter(Boolean)
      .join(', ');

    let craftMessage = current.failed
      ? (current.dregsOutputCount > 0
        ? `A mistura falhou: você recuperou ${current.dregsOutputCount}× Borra Alquímica nos frascos.`
        : 'A mistura falhou: os ingredientes não reagiram e foram consumidos.')
      : `Produção concluída: ${current.outputCount}× ${current.productName}.`;
    if (!current.failed && discoveredSummary) {
      craftMessage += ` Novo efeito descoberto: ${discoveredSummary}!`;
    }

    return {
      ok: true,
      revision: Number(nextCareer.revision ?? Number(career.revision || 0) + 1),
      rank: nextRank,
      characterName: ctx.characterName || '',
      portable: Boolean(nextInv.portableSession),
      hasPortableKit: Boolean(nextInv.hasPortableKit),
      vigor: nextCareer.vigor || null,
      bottles: Number(nextInv.bottles || 0),
      crystallizedBottles: Number(nextInv.crystallizedBottles || 0),
      dregsCount: Number(nextInv.dregsCount || 0),
      auxiliaryRecipes: buildAuxView(nextInv, nextRank),
      ingredients: buildIngredientView(nextInv.catalogByDefId, nextInv.inventoryByDefId),
      crafted: {
        operationId,
        failed: Boolean(current.failed),
        dregsOutputCount: current.dregsOutputCount || 0,
        productName: current.productName,
        outputCount: current.outputCount,
        poison: current.poison,
        discoveredEffects
      },
      message: craftMessage
    };
  }

  async function craftAuxiliary(ctx, payload) {
    if (standby || !professionPort || !inventoryPort) return standbyResponse();
    if (typeof inventoryPort.commitAuxiliary !== 'function') {
      fail('AUX_UNAVAILABLE', 'Preparos auxiliares não disponíveis neste servidor.');
    }
    const career = await professionPort.getCareer(ctx);
    const rank = career.professionId === 'alchemist' ? normalizeRankId(career.rank) : 'none';
    const inv = await inventoryPort.getAlchemyInventory(ctx);
    if (inv.portableSession) {
      fail('PORTABLE_NO_AUX', 'O Kit Portátil permite apenas produzir poções simples.');
    }
    const recipeId = String(payload?.recipeId || '').trim();
    const recipe = getAuxRecipeList().find(r => r.id === recipeId);
    if (!recipe) fail('AUX_RECIPE_NOT_FOUND', 'Receita auxiliar desconhecida.');
    const minIdx = rankIndex(recipe.minRank || 'novice');
    if (rankIndex(rank) < minIdx) {
      fail('RANK_TOO_LOW', 'Sua patente não permite esse preparo.');
    }
    if (recipe.requiresResearcher && !inv.isResearcher) {
      fail('RESEARCHER_ONLY', 'Este solvente é exclusivo do cargo Pesquisador.');
    }
    const auxCounts = inv.auxCountsByKey instanceof Map ? inv.auxCountsByKey : new Map();
    if (recipe.requiredItem?.key) {
      const reqKey = normalizeFormKey(recipe.requiredItem.key);
      const reqOwned = Number(auxCounts.get(reqKey) ?? inv.inventoryByDefId?.get(reqKey) ?? 0);
      if (reqOwned < 1) {
        fail('MISSING_REQUIRED_ITEM', `Requer ${recipe.requiredItem.name || reqKey} no inventário.`);
      }
    }
    const operations = Math.floor(Number(payload?.operations ?? 1));
    let maxOps = config.maxOperations ?? 100;
    const anyOfPlans = [];
    const costs = {};
    for (const inp of recipe.inputs) {
      const req = Number(inp.count || 1);
      if (Array.isArray(inp.anyOf) && inp.anyOf.length > 0) {
        let totalAvail = 0;
        const opts = [];
        for (const opt of inp.anyOf) {
          const oKey = normalizeFormKey(opt.key);
          const oAvail = Math.max(0, Math.floor(Number(auxCounts.get(oKey) ?? inv.inventoryByDefId?.get(oKey) ?? 0)));
          totalAvail += oAvail;
          if (oAvail > 0) opts.push({ key: oKey, avail: oAvail });
        }
        maxOps = Math.min(maxOps, Math.floor(totalAvail / Math.max(1, req)));
        anyOfPlans.push({ req, opts });
        continue;
      }
      const key = normalizeFormKey(inp.key);
      const avail = Number(auxCounts.get(key) ?? inv.inventoryByDefId?.get(key) ?? 0);
      maxOps = Math.min(maxOps, Math.floor(Math.max(0, avail) / Math.max(1, req)));
      costs[key] = (costs[key] || 0) + req * operations;
    }
    if (!Number.isSafeInteger(operations) || operations < 1 || operations > maxOps) {
      fail('INSUFFICIENT_MATERIALS', 'Materiais insuficientes para esse preparo auxiliar.');
    }
    for (const plan of anyOfPlans) {
      let need = plan.req * operations;
      for (const opt of plan.opts) {
        if (need <= 0) break;
        const take = Math.min(need, opt.avail);
        if (take > 0) {
          costs[opt.key] = (costs[opt.key] || 0) + take;
          need -= take;
        }
      }
      if (need > 0) {
        fail('INSUFFICIENT_MATERIALS', 'Materiais insuficientes para esse preparo auxiliar.');
      }
    }

    // Fórmula Restrita Lua Psicodélica: abre a Câmara de Sublimação Lunar 3D (ritual a seco + 3 prismas + efeito psicodélico)
    if (recipe.id === 'psychedelic_moon_crystallized' && !inv.portableSession) {
      const bottleKey = normalizeFormKey(config.forms?.crystallizedBottle || 'GuildAlchemy.esp|00080E');
      const dryInputs = recipe.inputs.filter(inp => normalizeFormKey(inp.key) !== bottleKey);
      const ingredientsPayload = dryInputs.map((inp) => {
        const key = normalizeFormKey(inp.key);
        const { plugin, localFormId } = parseStableKeyParts(key);
        return {
          definitionId: key,
          plugin,
          localFormId,
          name: inp.name || key
        };
      });
      const minigameSessionId = randomUUID();
      const minigamePayload = {
        sessionId: minigameSessionId,
        token: `aux:${minigameSessionId}`,
        productName: recipe.outputName || recipe.name,
        formulaMode: 'psychedelic_moon',
        incompatible: false,
        poison: false,
        tier: 5,
        operations,
        bottleType: 'crystallized',
        processes: { stabilize: false, purify: false, concentrate: false },
        reagent: null,
        ingredients: ingredientsPayload
      };
      const sessionTtlMs = Number(config.minigame?.sessionTtlMs ?? 600000);
      minigameSessions.set(minigameSessionId, {
        kind: 'psychedelic_moon',
        minigameSessionId,
        characterId: ctx.characterId,
        actorSessionId: ctx.sessionId,
        rank,
        recipe,
        costs,
        operations,
        startedAt: now(),
        expiresAt: now() + sessionTtlMs
      });
      return {
        ok: true,
        minigameStarted: true,
        sessionId: minigameSessionId,
        minigame: minigamePayload,
        message: 'Câmara de Sublimação Lunar aberta. Conclua o ritual a seco na bancada 3D.'
      };
    }

    const operationId = randomUUID();
    const reservation = await professionPort.authorizeActivity(ctx, {
      operationId,
      professionId: 'alchemist',
      sourceSystem: 'alchemy-aux',
      requiredRank: rank,
      vigorCost: 0,
      expectedXp: 0
    });
    if (!reservation || reservation.allowed !== true) {
      fail(reservation?.reason || 'PROFESSION_DENIED', 'Autorização profissional recusada.');
    }

    try {
      await inventoryPort.commitAuxiliary(ctx, {
        operationId,
        recipeId: recipe.id,
        costs,
        outputKey: normalizeFormKey(recipe.output),
        outputCount: Number(recipe.outputCount || 1) * operations,
        outputName: recipe.outputName || recipe.name
      });
      await professionPort.settleActivity(ctx, {
        operationId,
        terminal: 'committed',
        resultRef: `alchemy-aux:${operationId}`
      });
    } catch (err) {
      await professionPort.settleActivity(ctx, {
        operationId,
        terminal: 'cancelled',
        resultRef: null
      }).catch(() => {});
      throw err;
    }

    const nextCareer = await professionPort.getCareer(ctx);
    const nextRank = nextCareer.professionId === 'alchemist' ? normalizeRankId(nextCareer.rank) : 'none';
    const nextInv = await inventoryPort.getAlchemyInventory(ctx);
    const totalOut = Number(recipe.outputCount || 1) * operations;

    return {
      ok: true,
      revision: Number(nextCareer.revision ?? Number(career.revision || 0) + 1),
      rank: nextRank,
      characterName: ctx.characterName || '',
      portable: Boolean(nextInv.portableSession),
      hasPortableKit: Boolean(nextInv.hasPortableKit),
      vigor: nextCareer.vigor || null,
      bottles: Number(nextInv.bottles || 0),
      crystallizedBottles: Number(nextInv.crystallizedBottles || 0),
      dregsCount: Number(nextInv.dregsCount || 0),
      auxiliaryRecipes: buildAuxView(nextInv, nextRank),
      ingredients: buildIngredientView(nextInv.catalogByDefId, nextInv.inventoryByDefId),
      message: `${totalOut}× ${recipe.outputName || recipe.name} preparado.`
    };
  }

  async function startMinigame(ctx, payload) {
    if (standby || !professionPort || !inventoryPort) return standbyResponse();
    purgeExpired();
    const token = payload && typeof payload.token === 'string' ? payload.token : '';
    const saved = preparations.get(token);
    if (!saved || saved.sessionId !== ctx.sessionId || saved.characterId !== ctx.characterId) {
      fail('INVALID_TOKEN', 'Token de produção inválido, expirado ou já utilizado.');
    }
    if (saved.request.portable) {
      fail('PORTABLE_NO_MINIGAME', 'O Kit Portátil não utiliza a bancada 3D do Hearthbrew.');
    }
    preparations.delete(token);

    const career = await professionPort.getCareer(ctx);
    const rank = career.professionId === 'alchemist' ? normalizeRankId(career.rank) : 'none';
    const inv = await inventoryPort.getAlchemyInventory(ctx);
    const grants = composeAlchemyProfessionGrants(rank, config);
    const activePerks = new Set(grants.map(g => g.definition.stableFormKey));
    for (const extra of inv.activePerks || []) activePerks.add(normalizeFormKey(extra));

    const current = calculateRecipe({
      request: saved.request,
      rank,
      alchemySkill: Number(inv.alchemySkill ?? 20),
      fortifyPercent: Number(inv.fortifyPercent ?? 0),
      bottles: Number(inv.bottles ?? 0),
      crystallizedBottles: Number(inv.crystallizedBottles ?? 0),
      signerName: saved.signerName || ctx.characterName || '',
      inventoryByDefId: inv.inventoryByDefId,
      ingredientCatalogByDefId: inv.catalogByDefId,
      activePerks,
      config
    });

    if (current.fingerprint !== saved.fingerprint) {
      fail('RECIPE_STALE', 'A receita ou o estado do personagem mudou; prepare novamente.');
    }

    const minigameSessionId = randomUUID();
    const ttlMs = Number(config.minigame?.sessionTtlMs ?? 600_000);
    const ingredientsPayload = current.request.ingredients.map(defId => {
      const ing = inv.catalogByDefId.get(defId);
      const key = ing?.stableFormKey || defId;
      const { plugin, localFormId } = parseStableKeyParts(key);
      return {
        definitionId: defId,
        plugin,
        localFormId,
        name: ing?.name || defId
      };
    });

    let reagentPayload = null;
    if (current.request.concentrateEffect) {
      const reagentDefId = current.request.reagent || current.request.ingredients[0];
      const rIng = inv.catalogByDefId.get(reagentDefId);
      const rKey = rIng?.stableFormKey || reagentDefId;
      const { plugin, localFormId } = parseStableKeyParts(rKey);
      reagentPayload = {
        definitionId: reagentDefId,
        plugin,
        localFormId,
        name: rIng?.name || reagentDefId
      };
    }

    const minigamePayload = {
      sessionId: minigameSessionId,
      token,
      productName: current.failed ? 'Mistura Desconhecida' : current.productName,
      incompatible: Boolean(current.failed),
      poison: Boolean(current.poison),
      tier: Number(current.maxTier || 1),
      operations: Number(current.request.operations || 1),
      bottleType: current.bottleType,
      processes: {
        stabilize: Boolean(current.request.stabilizeEffect),
        purify: Boolean(current.request.removeEffect),
        concentrate: Boolean(current.request.concentrateEffect)
      },
      reagent: reagentPayload,
      ingredients: ingredientsPayload
    };

    minigameSessions.set(minigameSessionId, {
      minigameSessionId,
      token,
      actorSessionId: ctx.sessionId,
      characterId: ctx.characterId,
      signerName: saved.signerName || ctx.characterName || '',
      request: saved.request,
      fingerprint: saved.fingerprint,
      startedAt: now(),
      expiresAt: now() + ttlMs
    });

    return {
      ok: true,
      minigameStarted: true,
      sessionId: minigameSessionId,
      minigame: minigamePayload,
      message: 'Bancada 3D aberta. Conclua o preparo no Hearthbrew.'
    };
  }

  async function completeMinigame(ctx, payload) {
    if (standby || !professionPort || !inventoryPort) return standbyResponse();
    purgeExpired();
    const sid = payload && typeof payload.sessionId === 'string' ? payload.sessionId : '';
    const session = minigameSessions.get(sid);
    if (!session || session.characterId !== ctx.characterId) {
      fail('INVALID_MINIGAME_SESSION', 'Sessão de preparo inválida, expirada ou já finalizada.');
    }
    minigameSessions.delete(sid);

    if (payload?.cancelled === true || payload?.completed !== true) {
      return {
        ok: true,
        cancelled: true,
        message: 'Preparo cancelado na bancada. Nenhum material foi consumido.'
      };
    }

    const minElapsedMs = Number(config.minigame?.minElapsedMs ?? 4000);
    const serverElapsed = Math.max(0, now() - session.startedAt);
    const clientElapsed = Number(payload?.elapsedMs ?? serverElapsed);
    const tooFast = serverElapsed < minElapsedMs || (Number.isFinite(clientElapsed) && clientElapsed < minElapsedMs);

    // Finalização exclusiva da Câmara de Sublimação Lunar (Lua Psicodélica)
    if (session.kind === 'psychedelic_moon') {
      const rawRank = String(payload?.rank || 'Failed');
      const normRank = ['Failed', 'Apprentice', 'Adept', 'Expert', 'Master'].includes(rawRank) ? rawRank : 'Failed';
      const failed = tooFast || normRank === 'Failed';
      const mastery = !failed && normRank === 'Master';
      const operationId = randomUUID();
      const reservation = await professionPort.authorizeActivity(ctx, {
        operationId,
        professionId: 'alchemist',
        sourceSystem: 'alchemy-psychedelic-moon',
        requiredRank: session.rank || 'specialist',
        vigorCost: 0,
        expectedXp: 0
      });
      if (!reservation || reservation.allowed !== true) {
        fail(reservation?.reason || 'PROFESSION_DENIED', 'Autorização profissional recusada.');
      }
      const dregsKey = normalizeFormKey(config.forms?.dregs || 'GuildAlchemy.esp|00080D');
      const totalOut = failed ? session.operations : Number(session.recipe.outputCount || 1) * session.operations;
      try {
        await inventoryPort.commitAuxiliary(ctx, {
          operationId,
          recipeId: session.recipe.id,
          costs: session.costs,
          outputKey: failed ? dregsKey : normalizeFormKey(session.recipe.output),
          outputCount: totalOut,
          outputName: failed ? 'Borra Alquímica' : (session.recipe.outputName || session.recipe.name)
        });
        await professionPort.settleActivity(ctx, {
          operationId,
          terminal: 'committed',
          resultRef: `alchemy-psychedelic:${operationId}`
        });
      } catch (err) {
        await professionPort.settleActivity(ctx, {
          operationId,
          terminal: 'cancelled',
          resultRef: null
        }).catch(() => {});
        throw err;
      }
      const nextCareer = await professionPort.getCareer(ctx);
      const nextRank = nextCareer.professionId === 'alchemist' ? normalizeRankId(nextCareer.rank) : 'none';
      const nextInv = await inventoryPort.getAlchemyInventory(ctx);
      return {
        ok: true,
        failed,
        mastery,
        minigameRank: failed ? 'Failed' : normRank,
        revision: Number(nextCareer.revision ?? 0),
        rank: nextRank,
        characterName: ctx.characterName || '',
        portable: Boolean(nextInv.portableSession),
        hasPortableKit: Boolean(nextInv.hasPortableKit),
        vigor: nextCareer.vigor || null,
        bottles: Number(nextInv.bottles || 0),
        crystallizedBottles: Number(nextInv.crystallizedBottles || 0),
        dregsCount: Number(nextInv.dregsCount || 0),
        auxiliaryRecipes: buildAuxView(nextInv, nextRank),
        ingredients: buildIngredientView(nextInv.catalogByDefId, nextInv.inventoryByDefId),
        message: failed
          ? `Sublimação da Lua Psicodélica falhou! Os pós viraram ${totalOut}× Borra Alquímica.`
          : (mastery
              ? `Sublimação Lunar Perfeita! ${totalOut}× ${session.recipe.outputName || session.recipe.name} cristalizada.`
              : `Sublimação concluída: ${totalOut}× ${session.recipe.outputName || session.recipe.name} preparada.`)
      };
    }

    const career = await professionPort.getCareer(ctx);
    const rank = career.professionId === 'alchemist' ? normalizeRankId(career.rank) : 'none';
    const inv = await inventoryPort.getAlchemyInventory(ctx);
    const grants = composeAlchemyProfessionGrants(rank, config);
    const activePerks = new Set(grants.map(g => g.definition.stableFormKey));
    for (const extra of inv.activePerks || []) activePerks.add(normalizeFormKey(extra));

    const current = calculateRecipe({
      request: session.request,
      rank,
      alchemySkill: Number(inv.alchemySkill ?? 20),
      fortifyPercent: Number(inv.fortifyPercent ?? 0),
      bottles: Number(inv.bottles ?? 0),
      crystallizedBottles: Number(inv.crystallizedBottles ?? 0),
      signerName: session.signerName || ctx.characterName || '',
      inventoryByDefId: inv.inventoryByDefId,
      ingredientCatalogByDefId: inv.catalogByDefId,
      activePerks,
      config
    });

    if (current.fingerprint !== session.fingerprint) {
      fail('RECIPE_STALE', 'Os materiais ou o estado do personagem mudaram durante o preparo.');
    }

    const rawRank = String(payload?.rank || 'Failed');
    const normalizedMinigameRank = ['Failed', 'Apprentice', 'Adept', 'Expert', 'Master'].includes(rawRank)
      ? rawRank
      : 'Failed';
    const minigameFailed = Boolean(current.failed) || tooFast || normalizedMinigameRank === 'Failed';
    const mastery = !minigameFailed && normalizedMinigameRank === 'Master';
    const toxReduction = Math.max(0, Math.min(0.9, Number(config.minigame?.masteryToxicityReduction ?? 0.10)));
    const toxicityMultiplier = mastery ? Math.round((1.0 - toxReduction) * 1000) / 1000 : 1.0;

    const finalFailed = minigameFailed;
    const finalOutputCount = finalFailed ? 0 : current.outputCount;
    const finalDregsCount = finalFailed ? current.request.operations : 0;

    let finalProductName = current.productName;
    if (mastery && !finalProductName.includes('(P)')) {
      const signIdx = finalProductName.indexOf(' — ');
      if (signIdx >= 0) {
        finalProductName = `${finalProductName.slice(0, signIdx)} (P)${finalProductName.slice(signIdx)}`.slice(0, 120);
      } else {
        finalProductName = `${finalProductName} (P)`.slice(0, 120);
      }
    }

    const vigorCost = (config.vigorCostPerOperation ?? 1) * current.request.operations;
    const expectedXp = finalFailed ? 0 : (config.xpByRank?.[current.rank] ?? 10) * current.request.operations;

    const operationId = randomUUID();
    const reservation = await professionPort.authorizeActivity(ctx, {
      operationId,
      professionId: 'alchemist',
      sourceSystem: 'alchemy-hearthbrew',
      requiredRank: current.rank,
      vigorCost,
      expectedXp
    });
    if (!reservation || reservation.allowed !== true) {
      fail(reservation?.reason || 'PROFESSION_DENIED', 'Autorização profissional recusada pelo servidor.');
    }

    let commitResult;
    try {
      commitResult = await inventoryPort.commitAlchemy(ctx, {
        operationId,
        costs: Object.fromEntries(current.costs.entries()),
        bottleCost: current.bottleCost,
        bottleType: current.bottleType,
        dregsOutputCount: finalDregsCount,
        product: {
          failed: finalFailed,
          name: finalProductName,
          poison: current.poison,
          outputCount: finalOutputCount,
          mastery,
          toxicityMultiplier,
          minigameRank: tooFast ? 'Failed' : normalizedMinigameRank,
          effects: current.effects.filter(e => !e.removed).map(e => ({
            effectKey: e.effectKey,
            effectId: e.effectId,
            name: e.name,
            magnitude: e.magnitude,
            duration: e.duration,
            area: e.area
          }))
        }
      });
      await professionPort.settleActivity(ctx, {
        operationId,
        terminal: 'committed',
        resultRef: commitResult?.resultRef || `alchemy:${operationId}`
      });
    } catch (err) {
      await professionPort.settleActivity(ctx, {
        operationId,
        terminal: 'cancelled',
        resultRef: null
      }).catch(() => {});
      throw err;
    }

    const nextCareer = await professionPort.getCareer(ctx);
    const nextRank = nextCareer.professionId === 'alchemist' ? normalizeRankId(nextCareer.rank) : 'none';
    await syncGrants(ctx, nextRank);
    const nextInv = await inventoryPort.getAlchemyInventory(ctx);

    const discoveredEffects = !finalFailed && Array.isArray(commitResult?.discoveredEffects)
      ? commitResult.discoveredEffects
      : [];
    const discoveredSummary = discoveredEffects
      .map(d => `${d.ingredientName} (${d.effectName})`)
      .filter(Boolean)
      .join(', ');

    let craftMessage;
    if (finalFailed) {
      craftMessage = `O preparo falhou: os materiais foram consumidos e você obteve ${finalDregsCount}× Borra Alquímica.`;
    } else if (mastery) {
      craftMessage = `Preparo Perfeito! ${finalOutputCount}× ${finalProductName} (-${Math.round(toxReduction * 100)}% de toxicidade).`;
    } else {
      craftMessage = `Produção concluída: ${finalOutputCount}× ${finalProductName}.`;
    }
    if (!finalFailed && discoveredSummary) {
      craftMessage += ` Novo efeito descoberto: ${discoveredSummary}!`;
    }

    return {
      ok: true,
      revision: Number(nextCareer.revision ?? Number(career.revision || 0) + 1),
      rank: nextRank,
      characterName: ctx.characterName || '',
      portable: Boolean(nextInv.portableSession),
      hasPortableKit: Boolean(nextInv.hasPortableKit),
      vigor: nextCareer.vigor || null,
      bottles: Number(nextInv.bottles || 0),
      crystallizedBottles: Number(nextInv.crystallizedBottles || 0),
      dregsCount: Number(nextInv.dregsCount || 0),
      auxiliaryRecipes: buildAuxView(nextInv, nextRank),
      ingredients: buildIngredientView(nextInv.catalogByDefId, nextInv.inventoryByDefId),
      crafted: {
        operationId,
        failed: finalFailed,
        mastery,
        toxicityMultiplier,
        minigameRank: tooFast ? 'Failed' : normalizedMinigameRank,
        dregsOutputCount: finalDregsCount,
        productName: finalFailed ? 'Borra Alquímica' : finalProductName,
        outputCount: finalOutputCount,
        poison: current.poison,
        discoveredEffects
      },
      message: craftMessage
    };
  }

  function cancel(ctx, payload) {
    const token = payload && typeof payload.token === 'string' ? payload.token : '';
    if (token) {
      const saved = preparations.get(token);
      if (saved && saved.sessionId === ctx.sessionId) preparations.delete(token);
    }
    return { ok: true, message: 'Preparação cancelada; nenhum item consumido.' };
  }

  return Object.freeze({
    getSnapshot,
    prepare,
    craft,
    startMinigame,
    completeMinigame,
    craftAuxiliary,
    cancel
  });
}

module.exports = { createAlchemyService };
