# Novas Poções, Soros, Óleos e Venenos Exclusivos (Catálogo 2 — 94 Ingredientes Não-Looteáveis)

Documento oficial de especificação e balanceamento das **42 novas poções, soros, óleos e venenos exclusivos do Aetherius**, desenhados para dar utilidade real, progressiva e sem colisões a **todos os 94 ingredientes do Catálogo 2** (criaturas, humanoides, Dawnguard, Solstheim, Saints & Seducers e Rare Curios), preservando intactas as receitas clássicas dos **87 ingredientes coletáveis do Catálogo 1**.

> [!IMPORTANT]
> **Decisões fechadas desta especificação:**
> 1. **Substituição limpa de efeitos no Catálogo 2:** os 94 ingredientes não-looteáveis terão seus efeitos antigos removidos no `GuildAlchemy.esp` e substituídos pelos novos `MGEF`s listados abaixo.
> 2. **Descarte oficial de 2 efeitos T5 clássicos:** `Fortalecer Persuasão` (`Skyrim.esm|0D6947`) e `Visão Noturna` (`ccBGSSSE037-Curios.esl|000803`) **não serão preservados** porque não possuem funcionamento útil no servidor.
> 3. **Zero colisões de pares:** cada uma das **42 receitas** usa exatamente **3 ingredientes do Catálogo 2** (3 combinações válidas por poção) e **nenhum par de ingredientes se repete em duas poções diferentes** — garantindo receitas puras ao combinar quaisquer 2 reagentes da mesma poção.
> 4. **Poção de Sangue do Vampiro (Reserva de Sangue):** reservada para definição em etapa dedicada (separada do *Ícor Carmesim*).
> 5. **Limpeza concluída em `GuildAlchemy.esp`:** a bancada de alquimia antiga colocada dentro do **Caldeirão de Arcadia (*Arcadia's Cauldron*)** (`WhiterunArcadiasCauldron` / `GuildAlchemy_Workbench_Arcadia_REF`, `0x0E000801`) foi removida do plugin (`GRUP CELL` excluído; `HEDR.numRecords` atualizado de `277` para `270`).

---

## 1. Escala de Potência e Calibração por Patente (`recipe-engine.cjs`)

No motor autoritativo da Guilda dos Alquimistas (`server/src/recipe-engine.cjs` + `server/config/alchemy-defaults.json`), toda poção escala automaticamente conforme o rank do alquimista (sem equipamento *Fortify Alchemy*):

| Patente | Skill base | Multiplicador padrão* | Com Concentrar |
| :--- | :---: | :---: | :---: |
| **Novato** | `20` | `5.28×` | — |
| **Aprendiz** | `40` | `6.72×` | — |
| **Adepto** | `60` | `10.40×` *(com `Benefactor` / `Poisoner` `1.25×`)* | — |
| **Especialista** | `80` | `12.60×` | `13.86×` (`+10%`) |
| **Mestre** | `100` | **`15.00×`** *(teto base de referência)* | **`17.25×`** (`+15%`) |

*\*Se um `MGEF` não possuir keyword `MagicAlchBeneficial` (`Skyrim.esm|0F8A4E`) ou `MagicAlchHarmful` (`Skyrim.esm|042509`), o bônus `1.25×` de `Benefactor`/`Poisoner` não entra (Adepto `8.32×`, Especialista `10.08×`, Mestre `12.00×`). `Frasco Cristalizado` (`0x080E`) aplica `+20%` adicional sobre a duração.*

### Regras de ouro para criar os novos `MGEF`s
1. **Todos os percentuais e valores abaixo representam o TETO no rank Mestre (`15.00×`)** (com pequena margem acima se usar *Concentrar* `17.25×`).
2. **Exatamente 1 eixo escalável por `MGEF`** (obrigatório para o processo **Concentrar** funcionar em `rules.cjs`):
   - **Eixo `Magnitude` (`PowerAffectsMagnitude = true`, `PowerAffectsDuration = false`):** a duração fica fixa (ex.: `60s`) e o `%` ou valor cresce do Aprendiz ao Mestre. Valor base no ingrediente/MGEF = `Teto_Mestre ÷ 15`.
   - **Eixo `Duração` (`PowerAffectsDuration = true`, `PowerAffectsMagnitude = false`):** usado em efeitos binários (ex.: *Óleo Repelente*, *Último Suspiro*, *Respiração Aquática* + bônus fixo). A duração base no ingrediente/MGEF = `Duracao_Mestre ÷ 15`.
3. **Regra de não-empilhamento de regeneração:** *Unguento Cicatrizante de Viagem* e *Elixir da Mente Desperta* **não** usam `HealRateMult` / `StaminaRateMult` / `MagickaRateMult`, portanto **não somam multiplicação de `% regen`** em combate quando bebidas junto com poções clássicas de *Regenerar Saúde/Vigor/Magicka*.
4. **Cadastro em `rankEffectLimits`:** todos os novos `MGEF`s de Aprendiz, Adepto e Especialista devem ser registrados em `server/config/alchemy-defaults.json` → `forms.rankEffectLimits`; os 8 `MGEF`s de **Mestre** ficam fora dessas listas (liberados automaticamente pelo `master: { all: true }`).

---

## 2. Catálogo Completo das 42 Novas Poções, Soros, Óleos e Venenos

### 2.1. Aprendiz — Tier 2 (`12` receitas · cobre os `8` itens T1 + `18` itens T2)

| # | Nome | Tipo | Categoria | Eixo | Teto Mestre (Ref. `15×`) | Efeito e Integração no Servidor | 3 Ingredientes do Catálogo 2 |
| :---: | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| 1 | **Poção da Saciedade** | Poção | Sobrevivência | Duração | `300s` (base `20s`) | Reduz em `-60%` a velocidade de perda de fome (`hunger`) em `survival-service.js`. | `Arroz de Sal` *(T1)*, `Scrib Fatiado` *(T2)*, `Raiz de Bulbo de Cortiça` *(T2)* |
| 2 | **Elixir da Hidratação** | Poção | Sobrevivência | Duração | `300s` (base `20s`) | Reduz em `-60%` a velocidade de perda de sede (`thirst`) em `survival-service.js`. | `Fruta Alocasia` *(T1)*, `Airela` *(T1)*, `Broto do Pântano` *(T1)* |
| 3 | **Óleo Repelente de Umidade** | Poção | Sobrevivência | Duração | `300s` (base `20s`) | Bloqueia o acúmulo de `wet` (`survival-cold.js` / `R.A.S.S.`) na chuva ou água, evitando perda acelerada de calor. | `Geléia de Scrib` *(T2)*, `Fibra de Kresh` *(T1)*, `Hypha Facia` *(T2)* |
| 4 | **Brasa Líquida** *(Tônico de Acampamento)* | Poção | Campo | Duração | `180s` (base `12s`) | Perto de fogueiras/tendas (`nearHeat` / `SkyTents`), acelera em `+100%` a recuperação de temperatura (`cold`) e fadiga. | `Vagem de Grama de Cinzas` *(T1)*, `Canete Dourado` *(T2)*, `Restolho` *(T2)* |
| 5 | **Poção do Calor** | Poção | Sobrevivência | Duração | `300s` (base `20s`) | Mantém/trava a perda térmica (`cold`) em nevascas e rios gelados (`survival-cold.js`). | `Vagem de Grama de Cinzas` *(T1)*, `Raiz de Trama` *(T2)*, `Airela` *(T1)* |
| 6 | **Poção das Profundezas** | Poção | Aquática | Duração | `180s` (base `12s`) | Concede Respiração Aquática + aumento de velocidade de nado + menor gasto de Vigor ao nadar/mergulhar (`Svimex`). | `Russula Luminosa` *(T2)*, `Asa de Borboleta Roxa` *(T2)*, `Arranha-papo` *(T2)* |
| 7 | **Veneno do Caçador** *(Flagelo das Feras)* | Veneno | Criaturas | Magnitude | `+35%` dano (base `2.3`, `60s` / cargas) | Dano bônus e dreno de vigor contra **Animais e Feras** (`ActorTypeAnimal`: lobos, ursos, tigres-sabre, javalis, mamutes). | `Pétalas de Verde Amargo` *(T2)*, `Raiz de Trama` *(T2)*, `Pó de Osso` *(T2)* |
| 8 | **Veneno Quitinoso** *(Flagelo dos Aracnídeos)* | Veneno | Criaturas | Magnitude | `+35%` dano (base `2.3`, cargas) | Dano extra contra **Aranhas e Chaurus** e reduz potência do veneno natural deles ao acertar. | `Arranha-papo` *(T2)*, `Geléia de Scrib` *(T2)*, `Canete Dourado` *(T2)* |
| 9 | **Olho da Presa** *(Óleo de Rastreio)* | Poção | Caça | Duração | `90s` (base `6s`) | Pulso estilo *Detect Life* focado em animais e criaturas em florestas ou cavernas escuras. | `Farol do Pântano` *(T2)*, `Asa de Mariposa Ancestral` *(T2)*, `Russula Luminosa` *(T2)* |
| 10 | **Elixir do Peregrino** | Poção | Campo | Duração | `300s` (base `20s`) | Reduz gasto de Vigor em `Sprint` fora de combate e concede `+40` de capacidade de carga temporária. | `Folha de Hackle-Lo` *(T1)*, `Restolho` *(T2)*, `Raiz de Bulbo de Cortiça` *(T2)* |
| 11 | **Unguento Cicatrizante de Viagem** | Poção | Campo | Duração | `90s` (base `6s`) | Recuperação fixa leve (`+2 HP/s` e `+3 Vigor/s`) **apenas fora de combate** (cancela ao entrar em combate ou levar golpe; bloqueado para vampiros). Não usa `% regen` — não acumula multiplicador em combate. | `Flor Amarela da Montanha` *(T1)*, `Folha de Hackle-Lo` *(T1)*, `Musgo Parasol Imperador` *(T2)* |
| 12 | **Tônico de Reflexos Felinos** | Poção | Campo | Duração | `120s` (base `8s`) | Reduz dano de queda (`-50%`, útil em `SkyParkour` e montanhas) + leve bônus de mobilidade (`+8%`) fora de combate. | `Asa de Borboleta Verde` *(T2)*, `Asa de Mariposa Ancestral` *(T2)*, `Flor Coda` *(T2)* |

---

### 2.2. Adepto — Tier 3 (`10` receitas · cobre todos os `28` itens T3 + ponte de `2` itens T2)

| # | Nome | Tipo | Categoria | Eixo | Teto Mestre (Ref. `15×`) | Efeito e Integração no Servidor | 3 Ingredientes do Catálogo 2 |
| :---: | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| 13 | **Poção do Banquete** | Poção | Gastronomia | Duração | `300s` (base `20s`) | Aumenta a duração e em `+5%` a potência dos buffs de comidas (`Mealtime` / Cozinheiro). | `Geleia de Saltador das Cinzas` *(T3)*, `Cabeça de Morchella` *(T3)*, `Miolo de Flora Áster` *(T3)* |
| 14 | **Toxina Cega** *(Flagelo dos Falmer)* | Veneno | Criaturas | Magnitude | `+40%` dano (base `2.7`, cargas) | Dano bônus e desorientação/perda de precisão contra **Falmer** em cavernas e ruínas Dwemer. | `Orelha de Falmer` *(T3)*, `Cabeça de Talo Frágil` *(T3)*, `Erva Daninha Sufocante` *(T3)* |
| 15 | **Solvente Corrosivo Dwemer** | Óleo / Veneno | Criaturas | Magnitude | `+40%` dano (base `2.7`, cargas) | Óleo ácido que ignora imunidade a venenos de **Autômatos Dwemer** (aranhas, esferas, centuriões), corroendo armadura/engrenagens. | `Cera de Dreugh` *(T3)*, `Sabão de Lesma` *(T3)*, `Bexiga de Gás de Algas Vermelhas` *(T3)* |
| 16 | **Óleo Consagrado** *(Água Purificadora)* | Óleo / Veneno | Sobrenatural | Magnitude | `+35%` dano / `6s` silêncio (base `2.3`) | Contra **Bruxas** (`Mortui`/`Daemones`/`Tenebrae`), **Mortos-Vivos** e **Vampiros**: causa dano bônus solar/purificador, aplica silêncio curto e encurta/dissipa invocações (`magic-service.js` → `isSummon`). | `Ectoplasma` *(T3)*, `Flor Brilhante` *(T3)*, `Seiva de Spriggan` *(T3)* |
| 17 | **Extrato da Lucidez** *(Antídoto Mental)* | Poção | Heavy RP / Tático | Duração | `60s` proteção (base `4s`) | Limpa instantaneamente `Medo`, `Frenesi`, `Calmaria`, visão turva e desorientação psicológica, concedendo resistência breve contra reaplicação. | `Penas de Felsaad Tern` *(T3)*, `Torax de Inseto Alegre` *(T3)*, `Pétalas de Amargor Verde` *(T3)* |
| 18 | **Quelante Alquímico** *(Resistência Tóxica)* | Poção | Alquimia Avançada | Magnitude | `-35%` ganho tox. (base `2.3`, `180s` fixo) | Preparo preventivo: reduz o ganho de `alchemyToxicity` das próximas poções durante `180s` *(diferente do Elixir de Purificação, que zera depois)*. | `Orelha de Pau` *(T3)*, `Raiz Nodosa` *(T3)*, `Caule de Fungo` *(T3)* |
| 19 | **Elixir do Equilíbrio Férreo** | Poção | Combate Tático | Magnitude | `-30%` custo/stagger (base `2.0`, `60s` fixo) | Reduz *stagger* recebido ao bloquear golpes pesados (`Dynamic Block Hit`) e reduz gasto de Vigor nas esquivas (`TK Dodge`). | `Pele de Kagouti` *(T3)*, `Presa de Javali` *(T3)*, `Casca de Gnarl` *(T3)* |
| 20 | **Veneno da Fadiga Súbita** *(Quebra-Guarda)* | Veneno | Combate Tático | Magnitude | `+45%` gasto defesa (base `3.0`, `20s` fixo) | Drena Vigor e aumenta temporariamente o gasto de estamina do alvo ao defender ou esquivar, abrindo guarda de tanques. | `Garra de Bruxa-harpia` *(T3)*, `Raiz de Trepadeira Cinerária` *(T3)*, `Gordura de Troll` *(T3)* |
| 21 | **Elixir da Barreira Arcana** | Poção | Combate Tático | Magnitude | `+45%` força Ward (base `3.0`, `60s` fixo) | Fortalece *Wards* (`360 Ward`) contra quebra por dano mágico ou físico em duelos de magos. | `Penas de Bruxa-harpia` *(T3)*, `Barbatana de Scalon` *(T3)*, `Caule de Chama` *(T3)* |
| 22 | **Elixir da Mente Desperta** | Poção | Combate Tático | Magnitude | `-45%` dano/dreno Magicka (base `3.0`, `60s` fixo) | Reduz dano/dreno inimigo de Magicka (choque, venenos, espectros) e corta o atraso (*regen delay*) ao zerar a barra. **Não** reduz custo de feitiços e **não** soma `% regen` com *Regenerar Mágicka*. | `Pétala de Fogo` *(T3)*, `Flor de Vermosto` *(T2)*, `Flor Coda` *(T2)* |

---

### 2.3. Especialista — Tier 4 (`12` receitas · cobre todos os `25` itens T4)

| # | Nome | Tipo | Categoria | Eixo | Teto Mestre (Ref. `15×`) | Efeito e Integração no Servidor | 3 Ingredientes do Catálogo 2 |
| :---: | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| 23 | **Veneno Invernal** | Veneno | Sobrevivência | Magnitude | `-45` pts `cold` (base `3.0`, cargas) | Drena temperatura corporal (`cold`) do alvo em `survival-service.js`, empurrando para estágios severos de frio/hipotermia. | `Sais de Gelo` *(T4)*, `Dentes de Espectro de Gelo` *(T4)*, `Putrescência Congelada` *(T4)* |
| 24 | **Veneno da Sede Ardente / Inanição** | Veneno | Sobrevivência | Magnitude | `-45` pts `thirst`/`hunger` (base `3.0`) | Acelera drasticamente a perda de sede e fome do alvo atingido em combates prolongados (`survival-service.js`). | `Sais de Fogo` *(T4)*, `Caule de Chamas` *(T4)*, `Madeira de Spriggan Queimada` *(T4)* |
| 25 | **Elixir de Convalescença** *(Bálsamo de Lázaro)* | Poção | Morte (`SkyDeath`) | Magnitude | `-75%` a `-100%` tempo (base `5.0`) | Encurta ou remove a penalidade pós-resgate do `SkyDeath` (`skyDeathAidWeakness`: `25%` vida e metade dos atributos por `10 min`). | `Arônia` *(T4)*, `Esporo Gigante de Azura Hydnum` *(T4)*, `Pó Brilhante` *(T4)* |
| 26 | **Soro de Prata** *(Acônito Concentrado)* | Óleo / Veneno | Criaturas | Magnitude | `+45%` dano prata (base `3.0`, cargas) | Aplica dano bônus de prata alquímica (alinhado ao `WEREWOLF_SILVER_MULT`) e corta regeneração contra **Lobisomens, Vampiros e Mortos-Vivos**. | `Pó de Vampiro` *(T4)*, `Cinzas Vivas` *(T4)*, `Gancho Espinhoso` *(T4)* |
| 27 | **Toxina do Colosso** *(Corta-Regeneração)* | Veneno | Criaturas | Magnitude | `+45%` dano / `0%` regen (base `3.0`, `30s`) | Bloqueia a regeneração natural acelerada de **Trolls** e causa dano bônus contra **Trolls e Gigantes**. | `Dedão de Gigante` *(T4)*, `Antena de Chaurus Caçador` *(T4)*, `Bílis de Imp` *(T4)* |
| 28 | **Essência de Banimento** *(Flagelo Daédrico)* | Óleo / Veneno | Criaturas | Magnitude | `+45%` dano (base `3.0`, cargas) | Dano bônus e desestabilização contra **Daedra, Dremora, Atronachs e Gárgulas** (incluindo invocações daédricas). | `Sais de Fogo` *(T4)*, `Sais de Gelo` *(T4)*, `Gancho Espinhoso` *(T4)* |
| 29 | **Tônico de Sangue Frio** *(Supressor da Fera)* | Poção | Sobrenatural | Duração | `600s` (base `40s`) | Para **Vampiros** (`mp.__aetheriusBloodReserve` + `aetheriusBloodPresentation` / `aetheriusBloodFeral`): desacelera/pausa a queda da Reserva de Sangue e oculta temporariamente aura `FERAL` e sinais visuais para disfarce RP. **Sem `Restore Health` puro** (evita veto de `vampire-healing.js`). | `Pó de Vampiro` *(T4)*, `Fauce Gritador` *(T4)*, `Invólucro Fátuo` *(T4)* |
| 30 | **Elixir da Lua Minguante** *(Freio Licantrópico)* | Poção | Sobrenatural | Duração | `600s` (base `40s`) | Para **Lobisomens** (`forced-werewolf.js` / `masser.js`): segura temporariamente o gatilho de transformação forçada na janela `20h–5h` (72h online / Lua Cheia) e suaviza olhos `BronzeGlow` para dar tempo de sair da cidade. Não zera o contador nem cura a maldição. | `Lua Minguante` *(T4)*, `Esporo Gigante de Azura Hydnum` *(T4)*, `Icor de Élitro` *(T4)* |
| 31 | **Narcótico de Bolso** *(Veneno Atordoante)* | Veneno | Heavy RP / Assalto | Duração | `15s` efeito (base `1.0s`) | Veneno não-letal para assalto/sequestro RP (`SkyRobbery`): drena Vigor pesado, reduz velocidade e borra visão para facilitar rendição (`B`) e revista (`H`) sem matar. | `Flor Venenosa` *(T4)*, `Icor de Élitro` *(T4)*, `Bílis de Imp` *(T4)* |
| 32 | **Elixir da Pele de Pedra** | Poção | Combate Tático | Magnitude | `-30%` dano burst/flecha (base `2.0`, `60s` fixo) | Reduz temporariamente o dano recebido especificamente de **ataques poderosos** (*power attacks*) e **flechas/virotes**. | `Geleia de Netch` *(T4)*, `Chifre de Minotauro` *(T4)*, `Dentes de Ogro` *(T4)* |
| 33 | **Frasco da Neblina** | Poção | Infiltração | Duração | `20s` (base `1.33s`) | Combina **Invisibilidade curta + Abafamento (`Muffle`)** para fuga tática ou rompimento de linha de visão em emboscadas. | `Invólucro Fátuo` *(T4)*, `Pó Brilhante` *(T4)*, `Cinzas Vivas` *(T4)* |
| 34 | **Veneno Necrótico** *(Anti-Cura)* | Veneno | Combate Tático | Magnitude | `-45%` cura recebida (base `3.0`, **`60s` fixo**) | Reduz em `40%–50%` (teto Mestre) a eficácia de **poções de cura e feitiços de Restauração** recebidos pelo alvo durante **`1 minuto` (`60s`)**. | `Casca Podre` *(T4)*, `Putrescência Congelada` *(T4)*, `Cabeça de Minhoca` *(T4)* |

---

### 2.4. Mestre — Tier 5 (`8` receitas · cobre todos os `15` itens T5)

| # | Nome | Tipo | Categoria | Eixo | Teto Mestre (Ref. `15×`) | Efeito e Integração no Servidor | 3 Ingredientes do Catálogo 2 |
| :---: | :--- | :--- | :--- | :---: | :--- | :--- | :--- |
| 35 | **Óleo Dracônico** *(Flagelo dos Dragões)* | Óleo / Veneno | Criaturas | Magnitude | `+50%` dano / `-25%` res. (base `3.3`, cargas) | Revestimento de arma contra **Dragões** (`Dragons SE` / `Simply Stronger Dragons`): dano bônus contra escamas dracônicas e redução da resistência elemental do dragão. | `Coração de Daedra` *(T5)*, `Dentes de Daedroth` *(T5)*, `Sais Nulos` *(T5)* |
| 36 | **Ícor do Pacto** | Poção | Sobrenatural | Duração | `300s` (base `20s`) | Para **Bruxas** (`aetherius-veil-bond.json` / `aetherius-veil-terror.json`): desacelera a queda do **Vínculo do Véu**, suprime eventos de **Terror** e estabiliza a janela de **Sobrecarga (`>100`)**, cobrando toxicidade extra (`+15` extra além dos `50` do Tier 5 = `65` total). Não substitui o Ritual do Véu. | `Coração de Espinhos` *(T5)*, `Licor` *(T5)*, `Olho do Vigilante Cego` *(T5)* |
| 37 | **Soro da Verdade** *(Língua Solta)* | Veneno / Bebida RP | Heavy RP | Duração | `300s` (base `20s`) | Exibe aviso/status claro na tela do alvo indicando efeito do soro — gatilho mecânico para interrogatórios Heavy RP sem metagaming. | `Língua de Fome` *(T5)*, `Olho do Observador` *(T5)*, `Licor` *(T5)* |
| 38 | **Elixir da Vontade Inabalável** | Poção | Combate / Chefe | Duração | `20s` (base `1.33s`) | Imunidade ou redução drástica contra **Paralisia, Medo, Frenesi e Silêncio** + forte resistência a *stagger* em chefes/raides. | `Coração da Ordem` *(T5)*, `Olho do Observador` *(T5)*, `Seda Daedra` *(T5)* |
| 39 | **Soro da Devoradora Arcana** | Poção | Combate / Chefe | Magnitude | `45%` Absorção + sifão (base `3.0`, `30s` fixo) | Concede alta **Absorção de Feitiços** temporária e converte parte do dano mágico absorvido em **Magicka**. | `Essência do Vazio` *(T5)*, `Sais Nulos` *(T5)*, `Olho do Vigilante Cego` *(T5)* |
| 40 | **Elixir do Último Suspiro** | Poção | Morte / Raid | Duração | `45s` janela (base `3.0s`) | Se o usuário sofrer golpe letal durante a janela ativa, evita cair em `DOWNED` (`skydeath-service.js`) **uma única vez**, segurando `10%–15%` de HP (com longo cooldown interno). | `Ambrosia` *(T5)*, `Coração Humano` *(T5)*, `Coração da Ordem` *(T5)* |
| 41 | **Veneno da Ruína Abissal** | Veneno | Combate / Chefe | Magnitude | **`-35%` Armadura** (teto `30–40%`), `-25%` Elem., `-20%` Dano (`15s`, 2–3 cargas) | Debuff supremo contra chefes e tanques com **teto percentual limitado** (`30%–40%`, nunca zerando `100%` da armadura). Base sugerida: `2.3` (`×15 = 35%`, `×17.25 = 40%` concentrado). | `Veneno Daedra` *(T5)*, `Dentes de Daedroth` *(T5)*, `Língua de Fome` *(T5)* |
| 42 | **Ícor Carmesim** | Poção | Ocultismo / Chefe | Magnitude | `+35%` surto poder/atrib. (`45s` fixo, **+10 extra = 60 tox.**) | Exclusivo para **Bruxas e mortais**: concede forte surto temporário de poder mágico/atributos em combate ou ritual, cobrando toxicidade severa (`+10` extra além dos `50` do Tier 5 = `60` total). **Não** afeta Reserva de Sangue de vampiros *(poção de sangue vampírica será criada separadamente)*. | `Carne Humana` *(T5)*, `Coração de Daedra` *(T5)*, `Coração de Espinhos` *(T5)* |

---

## 3. Mapa Reverso Completo — Todos os 94 Ingredientes do Catálogo 2

> **Verificação de integridade:** `8 (T1) + 18 (T2) + 28 (T3) + 25 (T4) + 15 (T5) = 94 / 94 ingredientes cobertos`, **0 sobras** e **0 colisões de pares**. Como cada ingrediente possui 4 slots no Skyrim, apenas **1 ou 2 slots** são preenchidos agora — deixando 2 a 3 slots livres para futuras expansões (como a *Poção de Sangue do Vampiro*).

### Tier 1 — Catálogo 2 (`8` itens · base para Aprendiz)

| # | Ingrediente | FormKey | Slot 1 (Novo MGEF) | Slot 2 (Novo MGEF) |
| :---: | :--- | :--- | :--- | :--- |
| 1 | **Flor Amarela da Montanha** | `002A78:Dawnguard.esm` | Unguento Cicatrizante de Viagem | — |
| 2 | **Airela** | `000806:ccBGSSSE037-Curios.esl` | Elixir da Hidratação | Poção do Calor |
| 3 | **Fibra de Kresh** | `000811:ccBGSSSE037-Curios.esl` | Óleo Repelente de Umidade | — |
| 4 | **Folha de Hackle-Lo** | `00082E:ccBGSSSE037-Curios.esl` | Elixir do Peregrino | Unguento Cicatrizante de Viagem |
| 5 | **Fruta Alocasia** | `000D62:ccBGSSSE037-Curios.esl` | Elixir da Hidratação | — |
| 6 | **Broto do Pântano** | `000814:ccBGSSSE037-Curios.esl` | Elixir da Hidratação | — |
| 7 | **Arroz de Sal** | `00081A:ccBGSSSE037-Curios.esl` | Poção da Saciedade | — |
| 8 | **Vagem de Grama de Cinzas** | `016E26:Dragonborn.esm` | Brasa Líquida | Poção do Calor |

### Tier 2 — Catálogo 2 (`18` itens · Aprendiz + ponte T3)

| # | Ingrediente | FormKey | Slot 1 (Novo MGEF) | Slot 2 (Novo MGEF) |
| :---: | :--- | :--- | :--- | :--- |
| 9 | **Asa de Mariposa Ancestral** | `0059BA:Dawnguard.esm` | Olho da Presa | Tônico de Reflexos Felinos |
| 10 | **Pó de Osso** | `034CDD:Skyrim.esm` | Veneno do Caçador | — |
| 11 | **Scrib Fatiado** | `00081D:ccBGSSSE037-Curios.esl` | Poção da Saciedade | — |
| 12 | **Farol do Pântano** | `000D6C:ccBGSSSE037-Curios.esl` | Olho da Presa | — |
| 13 | **Flor Coda** | `000805:ccBGSSSE037-Curios.esl` | Tônico de Reflexos Felinos | Elixir da Mente Desperta *(Adepto)* |
| 14 | **Flor de Vermosto** | `000818:ccBGSSSE037-Curios.esl` | Elixir da Mente Desperta *(Adepto)* | — |
| 15 | **Geléia de Scrib** | `00081C:ccBGSSSE037-Curios.esl` | Óleo Repelente de Umidade | Veneno Quitinoso |
| 16 | **Hypha Facia** | `00080E:ccBGSSSE037-Curios.esl` | Óleo Repelente de Umidade | — |
| 17 | **Canete Dourado** | `00082D:ccBGSSSE037-Curios.esl` | Brasa Líquida | Veneno Quitinoso |
| 18 | **Pétalas de Verde Amargo** | `000D68:ccBGSSSE037-Curios.esl` | Veneno do Caçador | — |
| 19 | **Raiz de Bulbo de Cortiça** | `000809:ccBGSSSE037-Curios.esl` | Poção da Saciedade | Elixir do Peregrino |
| 20 | **Restolho** | `000819:ccBGSSSE037-Curios.esl` | Brasa Líquida | Elixir do Peregrino |
| 21 | **Russula Luminosa** | `000813:ccBGSSSE037-Curios.esl` | Poção das Profundezas | Olho da Presa |
| 22 | **Asa de Borboleta Roxa** | `059153:ccBGSSSE025-AdvDSGS.esm` | Poção das Profundezas | — |
| 23 | **Asa de Borboleta Verde** | `059151:ccBGSSSE025-AdvDSGS.esm` | Tônico de Reflexos Felinos | — |
| 24 | **Musgo Parasol Imperador** | `01FF75:Dragonborn.esm` | Unguento Cicatrizante de Viagem | — |
| 25 | **Raiz de Trama** | `017008:Dragonborn.esm` | Poção do Calor | Veneno do Caçador |
| 26 | **Arranha-papo** | `017E97:Dragonborn.esm` | Poção das Profundezas | Veneno Quitinoso |

### Tier 3 — Catálogo 2 (`28` itens · Adepto)

| # | Ingrediente | FormKey | Slot 1 (Novo MGEF) | Slot 2 (Novo MGEF) |
| :---: | :--- | :--- | :--- | :--- |
| 27 | **Garra de Bruxa-harpia** | `06B689:Skyrim.esm` | Veneno da Fadiga Súbita | — |
| 28 | **Penas de Bruxa-harpia** | `03AD66:Skyrim.esm` | Elixir da Barreira Arcana | — |
| 29 | **Flor Brilhante** | `00B097:Dawnguard.esm` | Óleo Consagrado | — |
| 30 | **Orelha de Falmer** | `03AD5D:Skyrim.esm` | Toxina Cega | — |
| 31 | **Ectoplasma** | `03AD63:Skyrim.esm` | Óleo Consagrado | — |
| 32 | **Barbatana de Scalon** | `00081B:ccBGSSSE037-Curios.esl` | Elixir da Barreira Arcana | — |
| 33 | **Bexiga de Gás de Algas Vermelhas** | `000817:ccBGSSSE037-Curios.esl` | Solvente Corrosivo Dwemer | — |
| 34 | **Casca de Gnarl** | `00082C:ccBGSSSE037-Curios.esl` | Elixir do Equilíbrio Férreo | — |
| 35 | **Caule de Chama** | `00082A:ccBGSSSE037-Curios.esl` | Elixir da Barreira Arcana | — |
| 36 | **Caule de Fungo** | `00082B:ccBGSSSE037-Curios.esl` | Quelante Alquímico | — |
| 37 | **Cera de Dreugh** | `000827:ccBGSSSE037-Curios.esl` | Solvente Corrosivo Dwemer | — |
| 38 | **Cabeça de Morchella** | `000D6A:ccBGSSSE037-Curios.esl` | Poção do Banquete | — |
| 39 | **Cabeça de Talo Frágil** | `000823:ccBGSSSE037-Curios.esl` | Toxina Cega | — |
| 40 | **Pele de Kagouti** | `000810:ccBGSSSE037-Curios.esl` | Elixir do Equilíbrio Férreo | — |
| 41 | **Erva Daninha Sufocante** | `000804:ccBGSSSE037-Curios.esl` | Toxina Cega | — |
| 42 | **Miolo de Flora Áster** | `000D66:ccBGSSSE037-Curios.esl` | Poção do Banquete | — |
| 43 | **Orelha de Pau** | `000802:ccBGSSSE037-Curios.esl` | Quelante Alquímico | — |
| 44 | **Pétala de Fogo** | `000829:ccBGSSSE037-Curios.esl` | Elixir da Mente Desperta | — |
| 45 | **Pétalas de Amargor Verde** | `00081F:ccBGSSSE037-Curios.esl` | Extrato da Lucidez | — |
| 46 | **Sabão de Lesma** | `00081E:ccBGSSSE037-Curios.esl` | Solvente Corrosivo Dwemer | — |
| 47 | **Torax de Inseto Alegre** | `059155:ccBGSSSE025-AdvDSGS.esm` | Extrato da Lucidez | — |
| 48 | **Geleia de Saltador das Cinzas** | `01CD71:Dragonborn.esm` | Poção do Banquete | — |
| 49 | **Presa de Javali** | `01CD6F:Dragonborn.esm` | Elixir do Equilíbrio Férreo | — |
| 50 | **Raiz de Trepadeira Cinerária** | `01CD74:Dragonborn.esm` | Veneno da Fadiga Súbita | — |
| 51 | **Penas de Felsaad Tern** | `03CD8E:Dragonborn.esm` | Extrato da Lucidez | — |
| 52 | **Raiz Nodosa** | `03AD71:Skyrim.esm` | Quelante Alquímico | — |
| 53 | **Seiva de Spriggan** | `063B5F:Skyrim.esm` | Óleo Consagrado | — |
| 54 | **Gordura de Troll** | `03AD72:Skyrim.esm` | Veneno da Fadiga Súbita | — |

### Tier 4 — Catálogo 2 (`25` itens · Especialista)

| # | Ingrediente | FormKey | Slot 1 (Novo MGEF) | Slot 2 (Novo MGEF) |
| :---: | :--- | :--- | :--- | :--- |
| 55 | **Sais de Fogo** | `03AD5E:Skyrim.esm` | Veneno da Sede Ardente / Inanição | Essência de Banimento |
| 56 | **Sais de Gelo** | `03AD5F:Skyrim.esm` | Veneno Invernal | Essência de Banimento |
| 57 | **Antena de Chaurus Caçador** | `0183B7:Dawnguard.esm` | Toxina do Colosso | — |
| 58 | **Flor Venenosa** | `0185FB:Dawnguard.esm` | Narcótico de Bolso | — |
| 59 | **Dentes de Espectro de Gelo** | `03AD6A:Skyrim.esm` | Veneno Invernal | — |
| 60 | **Dedão de Gigante** | `03AD64:Skyrim.esm` | Toxina do Colosso | — |
| 61 | **Bílis de Imp** | `00080F:ccBGSSSE037-Curios.esl` | Toxina do Colosso | Narcótico de Bolso |
| 62 | **Cabeça de Minhoca** | `000825:ccBGSSSE037-Curios.esl` | Veneno Necrótico | — |
| 63 | **Chifre de Minotauro** | `000815:ccBGSSSE037-Curios.esl` | Elixir da Pele de Pedra | — |
| 64 | **Arônia** | `000838:ccBGSSSE037-Curios.esl` | Elixir de Convalescença | — |
| 65 | **Dentes de Ogro** | `000816:ccBGSSSE037-Curios.esl` | Elixir da Pele de Pedra | — |
| 66 | **Casca Podre** | `00306D:Update.esm` | Veneno Necrótico | — |
| 67 | **Esporo Gigante de Azura Hydnum** | `00080D:ccBGSSSE037-Curios.esl` | Elixir de Convalescença | Elixir da Lua Minguante |
| 68 | **Gancho Espinhoso** | `00306F:Update.esm` | Soro de Prata | Essência de Banimento |
| 69 | **Fauce Gritador** | `00306E:Update.esm` | Tônico de Sangue Frio | — |
| 70 | **Icor de Élitro** | `000828:ccBGSSSE037-Curios.esl` | Elixir da Lua Minguante | Narcótico de Bolso |
| 71 | **Lua Minguante** | `000824:ccBGSSSE037-Curios.esl` | Elixir da Lua Minguante | — |
| 72 | **Putrescência Congelada** | `000807:ccBGSSSE037-Curios.esl` | Veneno Invernal | Veneno Necrótico |
| 73 | **Caule de Chamas** | `095E23:ccBGSSSE025-AdvDSGS.esm` | Veneno da Sede Ardente / Inanição | — |
| 74 | **Cinzas Vivas** | `01CD6D:Dragonborn.esm` | Soro de Prata | Frasco da Neblina |
| 75 | **Geleia de Netch** | `01CD72:Dragonborn.esm` | Elixir da Pele de Pedra | — |
| 76 | **Madeira de Spriggan Queimada** | `01CD6E:Dragonborn.esm` | Veneno da Sede Ardente / Inanição | — |
| 77 | **Pó de Vampiro** | `03AD76:Skyrim.esm` | Soro de Prata | Tônico de Sangue Frio |
| 78 | **Invólucro Fátuo** | `06BC0E:Skyrim.esm` | Tônico de Sangue Frio | Frasco da Neblina |
| 79 | **Pó Brilhante** | `03AD73:Skyrim.esm` | Elixir de Convalescença | Frasco da Neblina |

### Tier 5 — Catálogo 2 (`15` itens · Mestre)

| # | Ingrediente | FormKey | Slot 1 (Novo MGEF) | Slot 2 (Novo MGEF) |
| :---: | :--- | :--- | :--- | :--- |
| 80 | **Sais Nulos** | `03AD60:Skyrim.esm` | Óleo Dracônico | Soro da Devoradora Arcana |
| 81 | **Coração de Daedra** | `03AD5B:Skyrim.esm` | Óleo Dracônico | Ícor Carmesim |
| 82 | **Coração de Espinhos** | `03AD61:Skyrim.esm` | Ícor do Pacto | Ícor Carmesim |
| 83 | **Carne Humana** | `1016B3:Skyrim.esm` | Ícor Carmesim | — |
| 84 | **Coração Humano** | `0B18CD:Skyrim.esm` | Elixir do Último Suspiro | — |
| 85 | **Ambrosia** | `000836:ccBGSSSE037-Curios.esl` | Elixir do Último Suspiro | — |
| 86 | **Coração da Ordem** | `000851:ccBGSSSE037-Curios.esl` | Elixir da Vontade Inabalável | Elixir do Último Suspiro |
| 87 | **Dentes de Daedroth** | `000826:ccBGSSSE037-Curios.esl` | Óleo Dracônico | Veneno da Ruína Abissal |
| 88 | **Essência do Vazio** | `000820:ccBGSSSE037-Curios.esl` | Soro da Devoradora Arcana | — |
| 89 | **Licor** | `000837:ccBGSSSE037-Curios.esl` | Ícor do Pacto | Soro da Verdade |
| 90 | **Língua de Fome** | `00080C:ccBGSSSE037-Curios.esl` | Soro da Verdade | Veneno da Ruína Abissal |
| 91 | **Olho do Observador** | `000821:ccBGSSSE037-Curios.esl` | Soro da Verdade | Elixir da Vontade Inabalável |
| 92 | **Olho do Vigilante Cego** | `000822:ccBGSSSE037-Curios.esl` | Ícor do Pacto | Soro da Devoradora Arcana |
| 93 | **Seda Daedra** | `00080A:ccBGSSSE037-Curios.esl` | Elixir da Vontade Inabalável | — |
| 94 | **Veneno Daedra** | `00080B:ccBGSSSE037-Curios.esl` | Veneno da Ruína Abissal | — |

---

## 4. Integração Técnica Verificada com os Módulos do Servidor

| Bloco | Módulos/APIs Reais do Servidor | Pontos de Atenção |
| :--- | :--- | :--- |
| **Sobrevivência & Clima** | `gamemode/survival-service.js`, `core/survival.js`, `core/survival-cold.js` (`hunger`, `thirst`, `cold`, `wet`, `nearHeat`) | `survival-service.js` roda em ticks autoritativos no servidor; buffs de retenção/bloqueio de `wet` e drenos por veneno conectam direto ao estado por `characterId`. |
| **Morte e Resgate (`SkyDeath`)** | `gamemode/skydeath/src/death-system.js` (`skyDeathAidWeakness`, `onHealth`, `down()`) | *Elixir de Convalescença* limpa/encurta `skyDeathAidWeakness`; *Elixir do Último Suspiro* intercepta `down()` uma única vez com cooldown interno. |
| **Venenos e Óleos por Criatura** | `server/ts/systems/aetheriusWeaponPoison.ts` + `mp.onAetheriusHit` + `mp.lookupEspmRecordById` | Classificação de raça/keywords do alvo (`ActorTypeAnimal`, `ActorTypeUndead`, `ActorTypeDaedra`, `ActorTypeDwarven`, `ActorTypeDragon`, `JogadorVampiro`, `JogadorLobisomem`, `JogadorBruxa`) acontece 100% no servidor. |
| **Sobrenatural — Vampiro** | `supernatural-service.js`, `mp.__aetheriusBloodReserve`, `vampire-healing.js`, `aetheriusBloodPresentation`, `aetheriusBloodFeral` | `vampire-healing.js` veta `ALCH` de cura pura de `Health` (e o C++ consome o frasco mesmo se vetado). Poções para vampiro **nunca** devem carregar `Restore Health` puro. |
| **Sobrenatural — Lobisomem** | `werewolf-service.js`, `forced-werewolf.js`, `masser.js`, `po3_MoonMod.dll`, `aetherius-werewolf-compulsion.json` | Transformação forçada ocorre após `72h` online ou nas 3 noites de Lua Cheia (`20h–5h`), com `BronzeGlow` após `24h`. *Elixir da Lua Minguante* congela/adia temporariamente o gatilho sem curar nem zerar o contador. |
| **Sobrenatural — Bruxa & Invocações** | `aetherius-veil-bond.json`, `aetherius-veil-terror.json`, `aetheriusVeilAura`, `gamemode/magic-service.js` (`companions`, `isSummon`, `end`) | Bruxas usam **Vínculo do Véu (`0–100`)**, **Terror (`≤30`/`0`)** e **Sobrecarga (`100–300`, até `+4` invocações extras)**. *Ícor do Pacto* atua no Vínculo/Terror/Sobrecarga; *Óleo Consagrado* atinge invocações pelo `magic-service.js`. |

---

## 5. Próximos Itens & Descartados

### Próxima Etapa (Planejado)
- **Poção de Sangue do Vampiro:** receita dedicada exclusivamente para reposição de Reserva de Sangue (`mp.__aetheriusBloodReserve`), separada do *Ícor Carmesim* e sem `Restore Health` puro.
- **Limpeza em `GuildAlchemy.esp` *(concluída)*:** bancada de alquimia antiga em **Arcadia's Cauldron** (`WhiterunArcadiasCauldron` / `GuildAlchemy_Workbench_Arcadia_REF`) removida do plugin.
- **Criação dos 42 novos `MGEF`s + atualização dos 94 `INGR`** no `GuildAlchemy.esp` e cadastro em `server/config/alchemy-defaults.json`.

### Itens Descartados Oficialmente
- **Fortalecer Persuasão** (`Skyrim.esm|0D6947`) e **Visão Noturna** (`ccBGSSSE037-Curios.esl|000803`): descartados por não funcionarem no servidor.
- **Manutenção / Durabilidade de Armadura:** descartado (sistema próprio de manutenção).
- **Veneno da Hemorragia Profana (`SkyDeath`):** descartado.
- **Cajado e Pergaminho:** descartado (inexistentes no servidor).
