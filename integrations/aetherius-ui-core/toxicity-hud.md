# HUD de Tolerância à Toxicidade (`#survival-hud`)

Integração cirúrgica do selo circular de **Tolerância à Toxicidade** no HUD de sobrevivência do cliente (`MeridianUI/aetherius-client/index.html`) e na property `alchemyToxicity` do servidor (`aetheriusAlchemyUi.ts`).

---

## 1. Comportamento visual (padronizado com Fome, Sede e Frio)

O selo é renderizado dentro de `#survival-hud` **imediatamente à esquerda de Fome** (`order: 0`, inserido via `hudEl.prepend`), usando a mesma moldura circular (`sv-frame`, `sv-inner`), marcas de `25 / 50 / 75%`, losango no topo (`.sv-spark`) e linha fina conectando os selos.

Funciona como **Tolerância à Toxicidade** (começa **100% cheio** e esvazia conforme o jogador bebe poções, idêntico ao comportamento visual dos selos de fome, sede e frio):

| Toxicidade (`value / max`) | Tolerância no anel (`100 - pct`) | Estágio visual (`data-stage`) | Cor / Animação |
|---|---|---|---|
| `0%` | `100%` (cheio) | `1` | Verde `#6fd957`, selo esmaecido (`opacity: 0.55`) |
| `1%–65%` | `99% → 35%` | `2` | Verde `#6fd957`, anel esvaziando no sentido horário |
| `66%–89%` | `34% → 11%` | `3` | Âmbar `#e0b241`, losango do topo aceso com brilho |
| `≥ 90%` (Estágio 5) | `≤ 10%` | `4` | Vermelho `#d0574a`, anel, moldura e losango pulsando em 2 tempos (`step-end` — sem redraw contínuo 60fps no MeridianUI) |

Ao consumir um **Elixir de Purificação** (`GuildAlchemy.esp|000811`), a toxicidade zera e o anel volta imediatamente para `100%` cheio (estágio `1`). O selo funciona de forma independente: aparece mesmo se `ENABLE_SURVIVAL_SERVICE=false` e não é removido quando `window.setSurvivalHud` atualiza fome/sede/frio.

---

## 2. Patch no cliente (`MeridianUI/aetherius-client/index.html`)

### 2.1. CSS (bloco `#survival-hud`)

Logo antes de `.sv-need[data-need="hunger"]`:

```css
.sv-need[data-need="toxicity"] { --sv-c: #6fd957; --sv-a: #6fd957; order: 0; }
.sv-need[data-need="toxicity"][data-stage="3"] { --sv-c: #e0b241; --sv-a: #e0b241; }
```

Logo após `.sv-need[data-stage="4"] .sv-spark`:

```css
.sv-need[data-need="toxicity"][data-stage="4"] { --sv-c: #d0574a; --sv-a: #d0574a; }
.sv-need[data-need="toxicity"][data-stage="4"] .sv-frame { stroke: rgba(208,87,74,0.88); animation: sv-dim 1.2s step-end infinite; }
```

### 2.2. Ícone SVG (`64×64`, em `const ICONS`)

Frasco alquímico de fundo redondo com líquido ondulado, bolhas e vapores, nas mesmas espessuras de traço (`3.2`, `2.1`, `1.2`, `'a'`, `'af'`) dos ícones de fome, sede e frio:

```js
toxicity: [
  [3.2, 'M25.5 22.5C16.2 26.2 12 34.4 13.4 43c1.4 8.2 8.7 13.8 18.6 13.8s17.2-5.6 18.6-13.8c1.4-8.6-2.8-16.8-12.1-20.5'],
  [3.2, 'M25.5 22.5V14.5M38.5 22.5V14.5'],
  [2.1, 'M22.5 14.5h19M25.5 18.5h13'],
  [1.2, 'M18.6 39.2c-.4 5.2 2.4 10 6.8 12.1M44.6 33.8c1.2 2.1 1.7 4.4 1.5 6.8'],
  ['a', 2.2, 'M16.8 41.5q7.6-3.4 15.2 0t15.2 0'],
  ['a', 1.9, 'M26 10.5c-1.5-1.8-1.5-3.8 0-5.6M38 10.5c1.5-1.8 1.5-3.8 0-5.6'],
  ['af', 0, 'M25.6 47.4a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0M35.2 45.6a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0M30.4 33.8a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0-3.4 0M30.3 8.4a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0-3.4 0']
],
```

### 2.3. Proteção em `renderNeeds` e função `window.setAlchemyToxicityHud`

Em `renderNeeds(needs)`, ignore a chave `'toxicity'` ao limpar necessidades do survival:

```js
for (const n of needs) {
  if (n && n.need !== 'toxicity' && ICONS[n.need]) wanted.set(n.need, n);
}
for (const [need, row] of rows) {
  if (need === 'toxicity') continue;
  if (!wanted.has(need)) {
    row.el.remove();
    rows.delete(need);
  }
}
if (!wanted.size && !rows.has('toxicity')) {
  hudEl.textContent = '';
  return;
}
```

E exponha o receptor da property:

```js
window.setAlchemyToxicityHud = function (payload) {
  let data = payload;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { return; }
  }
  if (!data || data.v !== 1) return;
  const max = Number(data.max) > 0 ? Number(data.max) : 100;
  const val = Math.max(0, Math.min(max, Number(data.value) || 0));
  const pct = (val / max) * 100;
  const tolerance = Math.max(0, Math.min(100, 100 - pct));
  const srvStage = Number(data.stage) || 1;
  let row = rows.get('toxicity');
  if (!row) {
    row = makeRow('toxicity');
    rows.set('toxicity', row);
    hudEl.prepend(row.el);
  } else if (hudEl.firstElementChild !== row.el) {
    hudEl.prepend(row.el);
  }
  const visualStage = (pct >= 90 || srvStage >= 5) ? 4 : (pct >= 66 || srvStage >= 4) ? 3 : (val > 0 ? 2 : 1);
  if (row.el.dataset.stage !== String(visualStage)) row.el.dataset.stage = String(visualStage);
  row.el.setAttribute('aria-label', 'Tolerância à toxicidade: ' + Math.round(tolerance) + '%');
  row.fill.setAttribute('stroke-dasharray', tolerance.toFixed(2) + ' ' + (100 - tolerance).toFixed(2));
};
```

---

## 3. Ponte no servidor (`aetheriusAlchemyUi.ts` → `TOX_UPDATE_OWNER`)

Ao final do script `TOX_UPDATE_OWNER` da property `alchemyToxicity` (mesmo padrão de reaplicação a cada `3000 ms` do `survival-hud.js`):

```js
if (sp.browser && sp.browser.executeJavaScript) {
  if (s.toxHudRev !== v.rev || now - (s.toxHudAt || 0) >= 3000) {
    s.toxHudRev = v.rev;
    s.toxHudAt = now;
    sp.browser.executeJavaScript(
      'window.setAlchemyToxicityHud && window.setAlchemyToxicityHud(' +
      JSON.stringify({ v: 1, rev: v.rev, value: v.value, max: v.max, stage: v.stage }) +
      ')'
    );
  }
}
```
