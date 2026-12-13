# Guia de Deploy no Servidor Oficial (`aetherius-server` + `AetheriusGameplayCore`)

Este guia descreve como integrar o sistema completo da **Guilda dos Alquimistas** (motor base, 42 poções/óleos/venenos exclusivos do Catálogo 2 com runtime autoritativo, sistema de Toxicidade qualitativa em 5 faixas no SkyUI/HUD, Pesquisa Alquímica, Kit Alquímico Portátil, minigame 3D Hearthbrew e receitas seladas *Lua Psicodélica* e *Poção de Sangue*) ao servidor oficial do Aetherius.

> **Versão sanitizada para produção (13/12/2026):** os controles de teste local (`Teste: Novato..Mestre`, botão `Pesquisador`, `setTestRank`, `setTestResearcher`, `ALCHEMY_LOCAL_TEST_*`, `QASmoke` e caminhos locais) foram removidos da UI e de `aetheriusAlchemyUi.ts`.

---

## 1. Pacote Entregue

| Componente | Caminho no Repositório | Destino no Servidor / Cliente Oficial |
| :--- | :--- | :--- |
| **Plugin unificado (`GuildAlchemy.esp`)** | `Data/GuildAlchemy.esp` (`109.904 bytes`, `crc32 = -1646361441`, ESL) | `server/data/GuildAlchemy.esp` + modpack oficial (`aetherius-loadorder.json` / `manifest.json`) |
| **Configs SKSE (`GuildAlchemy.json` / `GuildAlchemy_Tiers.json`)** | `Data/SKSE/Plugins/` | `SKSE/Plugins/` do mod cliente (`GuildAlchemy.dll` compilada de `src/`) |
| **Minigame 3D Hearthbrew (Fork Aetherius · GPL v3)** | `hearthbrew-fork/` | Compilar `Hearthbrew.dll` + distribuir `Hearthbrew.ini` e `Hearthbrew_Ingredients.ini` mantendo `LICENSE.txt` e `CREDITOS.md` |
| **Motor autoritativo + Catálogo 2 + Poção de Sangue** | `server/src/*.cjs` + `server/config/alchemy-defaults.json` | `server/gameplay/alchemy/` |
| **Runtime de gamemode (Consumo, Toxicidade FX, Catálogo 2, Lua Psicodélica)** | `integrations/aetherius-server/gamemode/` | `server/gamemode/alchemy/` e `server/gamemode/cacadores/` (mesclar `phase0-basic.alchemy-snippet.js` em `phase0-basic.js`) |
| **Sistemas TypeScript do servidor (limpos para produção)** | `integrations/aetherius-server/ts/systems/` | Mesclar em `server/ts/systems/` (`aetheriusAlchemyUi.ts`, `aetheriusInventoryReadModel.ts`, `aetheriusInventoryService.ts`, `aetheriusWeaponPoison.ts`) |
| **Alterações do cliente (`skymp5-client.js`)** | `integrations/aetherius-server/client/src/` | Mesclar em `client/src/` (`aetheriusUiService.ts` e `sync/inventory.ts` com correção de stacks normal vs `(P)`) |
| **UI da Bancada & Pesquisa (sem controles de teste)** | `Data/MeridianUI/aetheriusui/modules/professions/alchemy/` | `server/gameplay/professions/integration/ui/modules/professions/alchemy/` e `client/ui-core/modules/professions/alchemy/` |
| **HUD & Overlay de Toxicidade** | `Data/Platform/UI/index.html` (+ guia `integrations/aetherius-ui-core/toxicity-hud.md`) | `Platform/UI/index.html` do cliente CEF (ADR-0037 / ADR-0038) |
| **Hashes para `security-manifest.json`** | `integrations/aetherius-server/SECURITY_MANIFEST_HASHES.json` | `config/security-manifest.json` (`tools/build-security-manifest.js`) |

---

## 2. Variáveis de Ambiente de Produção (`.env`)

```env
# Profissões / GameplayCore (obrigatórios para carreira real em PostgreSQL)
ENABLE_GAMEPLAY_CORE=true
AETHERIUS_PROFESSIONS_UI=true
AETHERIUS_PROFESSIONS_WORLD=true
AETHERIUS_PROFESSIONS_MODE=active

# Opcional: tempo de análise na Mesa de Pesquisa (padrão: 30s)
ALCHEMY_RESEARCH_DURATION_SECONDS=30

# Venenos em armas (independente; não ligar junto com aetheriusCombat.fixes.weaponPoison)
ENABLE_WEAPON_POISON=true
```

> Não defina variáveis `ALCHEMY_LOCAL_TEST_*` nem caminhos locais de desenvolvedor no `.env` de produção.

---

## 3. Checklist de Integração no `aetherius-server` e `aetherius-client`

### 3.1. Plugin (`GuildAlchemy.esp`) e Load Order
1. Copie `Data/GuildAlchemy.esp` (`size = 109904`, `crc32 = -1646361441`, `isLight = true`, `isMaster = false`) para `server/data/` e para o modpack dos jogadores na **mesma ordem de plugins**.
2. Registros incluídos:
   - `42` `MGEF`s (`0x0840`–`0x0869`), `42` `ALCH`s (`0x0870`–`0x0899`), `94` `INGR` do Catálogo 2 e `87` `INGR` do Catálogo 1.
   - `0x0816` (`GA_KitPortatil` em `MISC`, malha `meshes/BBD/PortableAlchMortarPestle.nif` — créditos a *Portable Alchemy 1.0*).
   - `0x0832` (*Fórmula Selada: Lua Psicodélica*) e `0x089A` (`GA_Sangue_ItemRequisito` — *Fórmula Selada: Poção de Sangue*, receita `blood_potion` para `Novato` aceitando quaisquer `2× Carne Crua` via `anyOf` -> `Dawnguard.esm|018EF3`, toxicidade `0`).

### 3.2. Servidor TypeScript e Cargo Pesquisador
1. Mescle os arquivos de `integrations/aetherius-server/ts/systems/` na base oficial (`server/ts/systems/`).
2. **`Pesquisador`:** em `aetheriusAlchemyUi.ts`, `isResearcher(ctx)` consulta exclusivamente `globalThis.aetheriusProfessionsBridge?.isResearcher?.(ctx)`. Conecte essa função ao SkyGuilds/banco oficial para liberar o Aparato Avançado aos personagens com cargo Pesquisador.
3. Compile com `cd server && npm run build-ts`.

### 3.3. Gamemode (`server/gamemode/`)
1. Copie `integrations/aetherius-server/gamemode/alchemy/*.js` e `cacadores/*.js`.
2. **Mescle** (não sobrescreva) `integrations/aetherius-server/gamemode/phase0-basic.alchemy-snippet.js` em `server/gamemode/phase0-basic.js`, preservando os demais serviços e o `host.patch` das Bancadas V3.

### 3.4. Cliente (`skymp5-client.js`) e Manifesto de Segurança
1. Mescle `integrations/aetherius-server/client/src/services/services/aetheriusUiService.ts` e `client/src/sync/inventory.ts` (preservando `cliente.patch` das Bancadas V3) e recompile `skymp5-client.js` via `webpack`.
2. Registre os hashes SHA-256 de `GuildAlchemy.dll` (`10869a34cfc779875d4107fda6bc6e29b0e2dbb505bfade411531b9016a3f8c4`) e `Hearthbrew.dll` (`4c680123b15f2438c1462c6be041df572f2f7c854e0855ea1d0052997f6485d7`) de `SECURITY_MANIFEST_HASHES.json` no `config/security-manifest.json`.

---

## 4. Validação Pré-Deploy

```powershell
# Testes unitários completos (32 testes: regras, lotes 5/3, kit portátil 6x/-50%, Hearthbrew, Poção de Sangue, Catálogo 2 e runtime)
node --test server/tests/alchemy.test.cjs server/tests/alchemy-hearthbrew.test.cjs server/tests/catalog2-effects.test.cjs server/tests/catalog2-runtime.test.cjs

# Lua Psicodélica
node integrations/aetherius-server/gamemode/cacadores/lua-psicodelica.test.js

# Testes C++ da ponte SKSE
./build_local_kit/Release/GuildAlchemyBridgeTests.exe
```
