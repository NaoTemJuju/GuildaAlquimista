# Guia de Deploy no Servidor Oficial (`aetherius-server` + `AetheriusGameplayCore`)

Este guia descreve exatamente como adicionar o mod completo da **Guilda dos Alquimistas** (motor base, 42 poções/óleos/venenos exclusivos do Catálogo 2 com runtime autoritativo, sistema de Toxicidade em 5 estágios com HUD integrado, Pesquisa Alquímica e conformidade com `AetheriusGameplayCore`) ao servidor oficial do Aetherius.

---

## 1. Pacote Entregue

| Componente | Caminho no Repositório | Destino no Servidor / Cliente Oficial |
| :--- | :--- | :--- |
| **Plugin unificado (`GuildAlchemy.esp`)** | `Data/GuildAlchemy.esp` (`108.728 bytes`, `crc32 = 131875904`) | `aetherius-server/build/dist/server/data/GuildAlchemy.esp` + modpack oficial (`aetherius-loadorder.json`) |
| **Motor autoritativo + Catálogo 2 (42 efeitos)** | `server/src/*.cjs` + `server/config/alchemy-defaults.json` | `aetherius-server/build/dist/server/gameplay/alchemy/` |
| **Runtime de gamemode (Consumo, Toxicidade FX, Catálogo 2)** | `integrations/aetherius-server/gamemode/alchemy/*.js` | `aetherius-server/build/dist/server/gamemode/alchemy/` |
| **UI da Bancada & Pesquisa (Northstar / CEF)** | `Data/MeridianUI/aetheriusui/modules/professions/alchemy/` | `AETHERIUS - NORTHSTAR UI` / `client/ui-core` |
| **HUD & Overlay de Toxicidade** | `Data/Platform/UI/index.html` (+ guia `integrations/aetherius-ui-core/toxicity-hud.md`) | `Platform/UI/index.html` do cliente CEF (ADR-0037 / ADR-0038) |
| **Sistema de Venenos em Armas (independente)** | Repositório `NaoTemJuju/Aetherius_Veneno` | `weapon-poison-module/` + `ENABLE_WEAPON_POISON=true` |

---

## 2. Variáveis de Ambiente de Produção (`.env`)

Em produção, **desative** todos os atalhos de teste local:

```env
# Profissões / GameplayCore (obrigatórios para carreira real em PostgreSQL)
ENABLE_GAMEPLAY_CORE=true
AETHERIUS_PROFESSIONS_UI=true
AETHERIUS_PROFESSIONS_WORLD=true
AETHERIUS_PROFESSIONS_MODE=active

# Alquimia (aponta para o módulo dentro de gameplay/alchemy ou fork Hearthbrew)
AETHERIUS_ALCHEMY_MODULE_PATH=./gameplay/alchemy/src/index.cjs
# Opcional: override de balanceamento sem recompilar (AETHERIUS_BALANCE_CONFIGURATION_POLICY.md)
# AETHERIUS_ALCHEMY_CONFIG_PATH=./gameplay/alchemy/config/alchemy-defaults.json

# Venenos em armas (independente; não ligar junto com aetheriusCombat.fixes.weaponPoison)
ENABLE_WEAPON_POISON=true
AETHERIUS_WEAPON_POISON_MODULE_PATH=./weapon-poison-module/src/index.cjs

# NUNCA ativar em produção:
# ALCHEMY_LOCAL_TEST_RANK=
# ALCHEMY_LOCAL_TEST_ALL_EFFECTS_KNOWN=false
# ALCHEMY_LOCAL_TEST_QASMOKE=false
```

---

## 3. Checklist de Integração no `aetherius-server`

### 3.1. Plugin e Load Order
1. Substitua `GuildAlchemy.esp` em `build/dist/server/data/GuildAlchemy.esp` e no modpack dos jogadores.
2. Atualize `size` (`108728`) e `crc32` (`131875904`) em `build/dist/server/data/aetherius-loadorder.json` (ou rode `npm run sync-client-plugins`).
3. Confirmar no plugin:
   - `42` novos `MGEF`s (`0x0840`–`0x0869`), `42` `ALCH`s (`0x0870`–`0x0899`), `94` `INGR` do Catálogo 2 atualizados, `87` `INGR` do Catálogo 1 intactos.
   - `0x080F` (`GA_KitPortatil`), `0x0833` (`GA_KitPortatil_Desc`) e `0x0834` (`GA_NoEatIngredientLearn`) preservados.
   - `GRUP CELL` de *Arcadia's Cauldron* removido e `COBJ` legados de panela (`0x080A`/`0x080B`) removidos.

### 3.2. Servidor TypeScript (`server/ts/systems/`)
1. **`aetheriusAlchemyUi.ts`**:
   - Persistência de `world-alchemy-specs.json` e `world-alchemy-manuscripts.json` usa `StableFormKey` (`${stableFormKey}:${name}`) com leitura retrocompatível para chaves antigas `${baseId}:${name}`.
   - `professionPort` integrado ao `aetheriusProfessionsBridge` real (`getServerSnapshot`, verificação de Vigor Profissional em `authorizeActivity`, e `settleExternalCraft` em `settleActivity` gravando XP/Vigor/auditoria em `gc_profession_*`).
   - `aetheriusApplyPotionToxicity` aplica a redução do **Quelante Alquímico** (`0x0851`) e expõe `aetheriusAddRawToxicity` para **Ícor do Pacto** (`+40`) e **Ícor Carmesim** (`+50`).
   - Expõe `aetheriusGetCraftedAlchemySpecByKey(stableFormKey, name)` para leitura pelo `DamageSystem`.
2. **`aetheriusWeaponPoison.ts`**:
   - Passa `damage` em `onAetheriusHit` para `handleWeaponHit`.
   - Conecta `applyCatalog2PoisonEffects`, `isTargetCcImmune` (*Vontade Inabalável*) e `getMagickaDrainMultiplier` (*Mente Desperta*) ao `globalThis.aetheriusAlchemyCatalog2`.
3. **`aetheriusInventoryService.ts`**:
   - Aciona `onWhiteHoneyPurify`, `onPotionConsumed` e `getHealingReceivedMultiplier` (*Veneno Necrótico*) no consumo via UI.
4. Compile com `cd server && npm run build-ts`.

### 3.3. Gamemode (`build/dist/server/gamemode/`)
1. Copie `integrations/aetherius-server/gamemode/alchemy/*.js` para `gamemode/alchemy/`.
2. Em `gamemode/phase0-basic.js`, garanta a ordem de inicialização:
   - `toxicity-fx-service.install(mp)`
   - `catalog2-runtime-service.install(mp)`
   - `native-consumption-bridge.install(mp)`
3. Ganchos opcionais e defensivos (`globalThis.aetheriusAlchemyCatalog2?.`) nos subsistemas:
   - `survival-service.js`: `getSurvivalModifiers` (`Saciedade`, `Hidratação`, `Repelente de Umidade`, `Brasa Líquida`, `Calor`, `Banquete`) + `drainNeed` (`Veneno Invernal`, `Sede Ardente/Inanição`).
   - `skydeath/src/death-system.js`: `tryConsumeLastBreath` em `down()` (`Último Suspiro`) + suporte a `skyDeathAidWeakness` (`Elixir de Convalescença`).
   - `magic/healing.js` e `magic-service.js`: `getHealingReceivedMultiplier` (`Necrose` 60s), `isSilenced` (`Óleo Consagrado` 6s), sifão de Magicka (`Devoradora Arcana`), `setInvisible` (`Frasco da Neblina`) e `shortenSummon` (`Óleo Consagrado`/`Essência de Banimento`).
   - `combat-sync-service.js`: `wardStrengthBonusPercent` (`Barreira Arcana`) e `crimsonPowerBonusPercent` (`Ícor Carmesim`).
   - `supernatural/blood-reserve.js` + `blood-effects.js` + `forced-werewolf.js` + `veil-terror.js`: `getSupernaturalModifiers` (`Sangue Frio`, `Lua Minguante`, `Ícor do Pacto`).

### 3.4. Porta Somente-Leitura para o `DamageSystem` (`REQUISITO_ENCANTAMENTOS_E_POCOES.md`)
Ao inicializar `catalog2-runtime-service.js`, o servidor expõe `globalThis.aetheriusAlchemyDamagePort`:

```js
// Leitura por instância/chave estável (nunca confia no cliente)
const spec = globalThis.aetheriusAlchemyDamagePort.getCraftedSpec('GuildAlchemy.esp|000898', 'Veneno de Ruína Abissal');

// Estado ativo autoritativo do ator
const effects = globalThis.aetheriusAlchemyDamagePort.getActiveEffects(actorId);
const mods = globalThis.aetheriusAlchemyDamagePort.getCombatModifiers(actorId);

// Assinatura de entrada/saída/purificação de efeitos
const unsubscribe = globalThis.aetheriusAlchemyDamagePort.subscribe((ev) => {
  // ev.type: 'enter' | 'exit' | 'clear'
  // ev.actorId, ev.effect, ev.combatModifiers
});
```

---

## 4. Validação Pré-Deploy

Execute todos os testes automatizados antes de subir para o servidor oficial:

```powershell
# Módulo base (22 testes: regras, ranks, pesquisa, kit portátil, frasco cristalizado, 42 efeitos Catálogo 2, política de balanceamento)
node --test server/tests/alchemy.test.cjs server/tests/catalog2-effects.test.cjs

# Módulo Venenos em Armas
node --test "<caminho>/AETHERIUS - VENENO/server-module/tests/*.test.cjs"

# Build TypeScript do servidor
cd <caminho>/aetherius-server/server
npm run build-ts
```
