# Pontos que devem ser mudados até o final da versão

Documento vivo atualizado a cada envio para o Git (`https://github.com/NaoTemJuju/GuildaAlquimista`). Lista todas as pendências técnicas, ajustes de regras dos Cores (`AetheriusGameplayCore`, `AetheriusUI_Core`, `AETHERIUS-ACERVO-DE-INFORMACOES`) e itens de gameplay necessários antes da entrega da versão final.

## 1. Conformidade com `AetheriusGameplayCore`
1. **Substituir Runtime FormID (`baseId`) por `StableFormKey` na persistência de poções e manuscritos**
   - *Onde está:* `world-alchemy-specs.json` (`saveCraftedSpec` / `aetheriusGetCraftedAlchemySpec`) e `world-alchemy-manuscripts.json` em `aetheriusAlchemyUi.ts`.
   - *Pendência:* hoje a chave persistida usa `${baseId}:${name}` (`baseId` numérico). Pela regra `ARCHITECTURE.md` §3.5 (`StableFormKey`), deve migrar para `${stableFormKey}:${name}` para sobreviver a mudanças de load order entre builds.
2. **Integrar `ProfessionGovernorPort` real (Vigor Profissional, XP e PostgreSQL `gc_profession_*`)**
   - *Onde está:* `professionPort` (`authorizeActivity` / `settleActivity`) em `aetheriusAlchemyUi.ts`.
   - *Pendência:* sair do fallback em memória de teste para validar/consumir **Vigor Profissional** (com multiplicador `1.00x–4.00x` para receitas abaixo do rank), gravar XP real e registrar auditoria idempotente nas tabelas `0013_gc_professions_uuid_v2.sql` / `0014_gc_profession_world.sql`.
3. **Expor porta de leitura para o `DamageSystem` (`REQUISITO_ENCANTAMENTOS_E_POCOES.md`)**
   - *Pendência:* expor leitura somente-leitura por instância/efeitos (`effectKey`, `magnitude`, `duration`, `area`) e sinalizar entrada/saída de efeitos no consumo e fim de duração para integração com combate físico.

## 2. Gameplay e Receitas (`GuildAlchemy.esp` + Servidor)
4. **Limpar `COBJ` legados de panela para `Solvente Básico` (`0x0807`) e `Solvente Avançado` (`0x0808`)**
   - *Situação atual:* as receitas `basicSolvent` e `advancedSolvent` já foram implementadas no **Ofício Auxiliar** da Bancada de Alquimia (`server/config/alchemy-defaults.json`). Falta apenas conferir e remover os `COBJ` antigos de `CraftingCookpot` no `GuildAlchemy.esp` para não haver duplicidade quando o bloqueio de panela para não-Cozinheiros entrar em vigor.
5. **Definir receita final de criação do `Elixir de Purificação` (`GuildAlchemy.esp|000811`, anteriormente *Mel Branco*)**
   - *Situação atual:* o item `GA_MelBranco` (exibido como *Elixir de Purificação*) existe no ESP — dissipa efeitos de poções e zera toxicidade a qualquer momento — e é entregue no kit de teste local, mas ainda não possui receita final de combinação/preparo.
6. **Substituir o item `Selo da Lua Psicodélica (Placeholder)` (`GuildAlchemy.esp|000832`)**
   - *Situação atual:* as receitas `Lua Psicodélica (300s)` (`0x081E`) e `Lua Psicodélica — Cristalizada (360s)` (`0x0831`) já validam esse requisito no inventário via `Ofício Auxiliar`. Substituir pelo item/selo definitivo da guilda dos Caçadores antes do release.
7. **Balanceamento final de economia e remoção dos atalhos de teste local**
   - Desativar `ALCHEMY_LOCAL_TEST_RANK`, `ALCHEMY_LOCAL_TEST_QASMOKE` e entrega automática do kit de teste em produção (`iniciar_local.bat` / `.env` de produção).
8. **Remover bancada de alquimia legada no Caldeirão de Arcadia (*Arcadia's Cauldron*) — concluído em `Data/GuildAlchemy.esp`**
   - *Situação atual:* o `GRUP CELL` com o override de `WhiterunArcadiasCauldron` (`0x000165B6`) e a referência `GuildAlchemy_Workbench_Arcadia_REF` (`0x0E000801`) já foi removido de `Data/GuildAlchemy.esp` (`HEDR.numRecords`: `277` → `270`). Pendente apenas substituir a cópia do ESP no servidor/modpack oficial no próximo deploy.
9. **Implementar os 42 novos efeitos exclusivos do Catálogo 2 (94 ingredientes não-looteáveis) — ESP e `rankEffectLimits` concluídos**
   - *Especificação fechada:* [`docs/novas-pocoes-nao-looteaveis.md`](docs/novas-pocoes-nao-looteaveis.md) + catálogo base [`docs/planejamento-alquimia-v4-completo-com-tiers.md`](docs/planejamento-alquimia-v4-completo-com-tiers.md).
   - *Concluído:* criados os `42` novos `MGEF`s (`GuildAlchemy.esp|000840` a `000869`) e os `42` `ALCH`s dedicados (`GuildAlchemy.esp|000870` a `000899`) em `Data/GuildAlchemy.esp` (preservando intactos `0x080F` `GA_KitPortatil`, `0x0833` `GA_KitPortatil_Desc` e `0x0834` `GA_NoEatIngredientLearn`), calibrados para o teto Mestre (`15.00×` / `17.25×` concentrado, `1` eixo escalável por efeito), substituídos os efeitos antigos dos `94` `INGR` do Catálogo 2 (`0` colisões de pares, descartando `Fortalecer Persuasão` e `Visão Noturna` T5) e registrados em `server/config/alchemy-defaults.json` (`rankEffectLimits`).
   - *Pendência restante:* conectar os ganchos de execução runtime de cada novo `MGEF` (`0x0840`–`0x0869`) nos módulos do servidor (`survival-service.js`, `skydeath`, `aetheriusWeaponPoison.ts`, `supernatural-service.js`, `magic-service.js`).
10. **Definir a Poção de Sangue do Vampiro (etapa separada do *Ícor Carmesim*)**
    - *Pendência:* especificar e implementar receita dedicada para reposição emergencial da Reserva de Sangue (`mp.__aetheriusBloodReserve`) sem `Restore Health` puro (para não ser vetada por `vampire-healing.js`).

## 3. UI e HUD (`AetheriusUI_Core`)
11. **Redesign visual da bancada (`alchemy-module.js` e `alchemy-module.css`) — implementado localmente**
    - *Situação atual:* layout com paleta oficial do jogo (`rgba(0,0,0,0.75)`), botões clássicos, abas separadas (`Síntese & Refino` / `Ofício Auxiliar`), remoção do bloco `Fardo Tóxico`, `02 · Ressonância` com círculo equilátero `120°`, barra inferior em linha única e **Despensa Auxiliar** exclusiva na aba `Ofício Auxiliar` já aplicado em `Data/MeridianUI/aetheriusui/modules/professions/alchemy/`. Pendente apenas validação final no cliente oficial.
12. **Selo visual (HUD) de Tolerância à Toxicidade — implementado localmente (`toxicity-hud.md`)**
    - *Situação atual:* implementado no `#survival-hud` imediatamente à esquerda de Fome (`order: 0`), começando 100% cheio em verde (`#6fd957`), esvaziando conforme a toxicidade sobe, mudando para âmbar (`#e0b241`) em `66%–89%` e pulsando em vermelho (`#d0574a`, `step-end`) em `≥ 90%` (Estágio 5), conectado à property `alchemyToxicity` via `window.setAlchemyToxicityHud`. Guia cirúrgico de integração em `integrations/aetherius-ui-core/toxicity-hud.md`; pendente apenas merge no `index.html` oficial do cliente.
13. **Alinhar tokens CSS de `alchemy-module.css` ao `AetheriusUI_Core`**
    - *Onde está:* `Data/MeridianUI/aetheriusui/modules/professions/alchemy/alchemy-module.css` (`.ga-old-shell`).
    - *Pendência:* substituir tokens próprios (`--ink`, `--emerald`, `--gold`, `--line`) diretamente pelos tokens oficiais do `AetheriusUI_Core` (`--accent`, `--text`, `--muted`, `--line` definidos em `styles.css`).

> **Nota sobre Venenos em Armas:** o sistema de venenos em armas foi separado para o repositório independente [`NaoTemJuju/Aetherius_Veneno`](https://github.com/NaoTemJuju/Aetherius_Veneno) (com chave `ENABLE_WEAPON_POISON`, testes unitários e documentação no padrão do Acervo).

## 4. Documentação e Acervo (`AETHERIUS-ACERVO-DE-INFORMACOES`)
14. **Atualizar documentação oficial de `Alquimista` no Acervo**
   - Atualizar `02-sistemas/profissoes/README.md` e `catalogo-e-progressao.md` (onde `Alquimista` ainda consta como pendente), criar o documento/diário de Alquimia e registrar ADRs finais (concentração, borra, pesquisa, kit portátil, frasco cristalizado, assinatura, toxicidade/Elixir de Purificação e Lua Psicodélica).
