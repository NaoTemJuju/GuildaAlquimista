# Pontos que devem ser mudados até o final da versão

Documento vivo atualizado a cada envio para o Git (`https://github.com/NaoTemJuju/GuildaAlquimista`). Lista todas as pendências técnicas, ajustes de regras dos Cores (`AetheriusGameplayCore`, `AetheriusUI_Core`, `AETHERIUS-ACERVO-DE-INFORMACOES`) e itens de gameplay antes da entrega final em produção.

---

## 1. Conformidade com `AetheriusGameplayCore`
1. **Persistência por `StableFormKey` (poções craftadas e manuscritos) — CONCLUÍDO**
   - `world-alchemy-specs.json` e `world-alchemy-manuscripts.json` em `aetheriusAlchemyUi.ts` agora gravam `${stableFormKey}:${name}` com leitura retrocompatível para chaves legadas `${baseId}:${name}` e lookup exposto via `aetheriusGetCraftedAlchemySpecByKey(stableFormKey, name)`.
2. **Integração `ProfessionGovernorPort` real (Vigor Profissional, XP e PostgreSQL `gc_profession_*`) — CONCLUÍDO**
   - `professionPort` em `aetheriusAlchemyUi.ts` integrado ao `aetheriusProfessionsBridge` (`getServerSnapshot`, validação de carreira e Vigor Profissional em `authorizeActivity`, e `settleExternalCraft` em `settleActivity` gravando no PostgreSQL `gc_profession_*`), mantendo fallback limpo somente quando `ALCHEMY_LOCAL_TEST_RANK` está ligado localmente.
3. **Porta somente-leitura + ciclo de vida para o `DamageSystem` (`REQUISITO_ENCANTAMENTOS_E_POCOES.md`) — CONCLUÍDO**
   - Exposto `globalThis.aetheriusAlchemyDamagePort` (`apiVersion: 1`, `getCraftedSpec`, `getActiveEffects`, `getCombatModifiers`, `getHealingReceivedMultiplier`, `subscribe`) com notificação de entrada (`enter`), expiração/remoção (`exit`) e purificação (`clear`).
4. **Política de Configuração e Balanceamento (`AETHERIUS_BALANCE_CONFIGURATION_POLICY.md`) — CONCLUÍDO**
   - Todos os parâmetros numéricos dos 42 efeitos do Catálogo 2 externalizados e versionados em `server/config/alchemy-defaults.json` (`catalog2Effects`), com validação estrita em `validateCatalog2Config` (rejeita overrides inválidos explicitamente, sem fallback silencioso).

---

## 2. Gameplay e Receitas (`GuildAlchemy.esp` + Servidor)
5. **Limpeza dos `COBJ` legados de panela (`0x080A` e `0x080B`) — CONCLUÍDO**
   - `GRUP COBJ` removido de `Data/GuildAlchemy.esp` (`GA_RecipeSolventeBasico` e `GA_RecipeSolventeAvancado` agora existem exclusivamente no Ofício Auxiliar da Bancada de Alquimia).
6. **Remoção da bancada legada no Caldeirão de Arcadia (*Arcadia's Cauldron*) — CONCLUÍDO**
   - `GRUP CELL` (`WhiterunArcadiasCauldron` / `GuildAlchemy_Workbench_Arcadia_REF`) removido de `Data/GuildAlchemy.esp`.
7. **42 novos efeitos exclusivos do Catálogo 2 (`GuildAlchemy.esp|000840`–`000869`) — CONCLUÍDO (ESP + Motor + Runtime)**
   - **ESP:** `42` novos `MGEF`s (`0x0840`–`0x0869`), `42` `ALCH`s dedicados (`0x0870`–`0x0899`), `94` `INGR` atualizados sem colisões de pares, `87` `INGR` do Catálogo 1 e `0x080F`/`0x0833`/`0x0834` preservados (`108.728 bytes`, `crc32 = 131875904`).
   - **Runtime funcional:** motor puro `server/src/catalog2-effects-engine.cjs` + serviço de servidor `integrations/aetherius-server/gamemode/alchemy/catalog2-runtime-service.js` conectados a `survival-service.js`, `skydeath`, `magic-service.js`, `magic/healing.js`, `combat-sync-service.js`, `supernatural/*`, `aetheriusAlchemyUi.ts`, `native-consumption-bridge.js`, `aetheriusInventoryService.ts` e `AETHERIUS - VENENO` (`aetheriusWeaponPoison.ts`).
8. **Itens de decisão de design da Staff (pendentes fora da camada técnica):**
   - Definir receita final de criação do **Elixir de Purificação** (`GuildAlchemy.esp|000811`).
   - Substituir o item **Selo da Lua Psicodélica (Placeholder)** (`GuildAlchemy.esp|000832`) pelo item definitivo da guilda dos Caçadores antes do release.
   - Definir a **Poção de Sangue do Vampiro** (etapa separada do *Ícor Carmesim*, sem `Restore Health` puro para não ser vetada por `vampire-healing.js`).
   - Desativar variáveis de teste local (`ALCHEMY_LOCAL_TEST_RANK`, `ALCHEMY_LOCAL_TEST_QASMOKE`) no `.env` de produção (detalhado em `integrations/aetherius-server/DEPLOY_SERVIDOR_OFICIAL.md`).

---

## 3. UI e HUD (`AetheriusUI_Core` / Northstar UI)
9. **Redesign da bancada (`alchemy-module.js` / `alchemy-module.css`) e ponte Hearthbrew 3D — CONCLUÍDO LOCALMENTE**
   - Integrado em cima da Northstar UI (ADR-0037 / ADR-0038), incluindo fix do cliente para nomes customizados em lotes (`inventory.ts`).
10. **Selo visual (HUD) + Overlay + Áudio de Toxicidade embutido no mod — CONCLUÍDO**
    - Embutido em `Data/Platform/UI/index.html` e documentado em `integrations/aetherius-ui-core/toxicity-hud.md`. Pendente apenas merge no `Platform/UI/index.html` oficial do cliente no deploy.
11. **Alinhar tokens CSS de `alchemy-module.css` ao `AetheriusUI_Core` — PENDENTE OPCIONAL (estético)**
    - Substituir tokens próprios (`--ink`, `--emerald`, `--gold`, `--line`) pelos tokens oficiais do `AetheriusUI_Core` (`--accent`, `--text`, `--muted`, `--line`) durante o merge final na Northstar UI.

> **Nota sobre Venenos em Armas:** mantido no repositório independente [`NaoTemJuju/Aetherius_Veneno`](https://github.com/NaoTemJuju/Aetherius_Veneno) (atualizado com suporte aos 16 venenos/óleos do Catálogo 2, imunidade a CC da *Vontade Inabalável* e redução de dreno de Magicka da *Mente Desperta*).

---

## 4. Documentação e Acervo (`AETHERIUS-ACERVO-DE-INFORMACOES`)
12. **PR no Acervo oficial (`pablo-rodrigues1/AETHERIUS-ACERVO-DE-INFORMACOES`)**
    - Atualizar `02-sistemas/profissoes/README.md` e `catalogo-e-progressao.md` para marcar **Alquimista** como implementado, vinculando `integrations/aetherius-server/DEPLOY_SERVIDOR_OFICIAL.md` e `docs/novas-pocoes-nao-looteaveis.md` no próximo PR do Acervo.
