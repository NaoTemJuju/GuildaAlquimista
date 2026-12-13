'use strict';
// Aetherius (21/11, Sistema Caçadores): regras dos colaterais da Lua Psicodélica, sem `mp` nem disco.
// Tudo aqui é função pura sobre o estado de UM personagem, para o serviço e os testes usarem igual.
//
// Estado (persistido por characterId pelo serviço):
//   uses           quantas Luas o personagem já bebeu (nunca diminui)
//   effectUntil    fim dos 300 s do efeito (ms UTC; 0 = sem efeito)
//   debilityUntil  fim da debilidade de 24 h (-80% nos máximos)
//   afterUntil     fim da ressaca de 10 min (-50% nos máximos), começa quando o efeito acaba
//   afterPending   o efeito atual ainda não gerou a ressaca (vira afterUntil quando effectUntil passa)
//   wolf           'none' | 'pending' (sorteado, esperando o jogador poder virar) | 'done' (já aconteceu; nunca mais)
//   originalEye    olho do personagem antes da primeira troca (0 = nada guardado)
//   appliedEye     olho que o servidor pôs por último (0 = nenhum); se o atual for outro, o jogador trocou no editor

const EFFECT_MS = 300 * 1000;
const DEBILITY_MS = 24 * 60 * 60 * 1000;
const AFTER_MS = 10 * 60 * 1000;
const DEBILITY_MULT = 0.2;   // -80%
const AFTER_MULT = 0.5;      // -50%
const WOLF_CHANCE = 0.01;
const DARK_EYES_FROM = 5;    // 5..9: azul escuro (Miggyluv) permanente
const BRIGHT_EYES_FROM = 10; // 10+: azul brilhante (Lamae) permanente

function emptyState() {
  return { uses: 0, effectUntil: 0, debilityUntil: 0, afterUntil: 0, afterPending: false, wolf: 'none', originalEye: 0, appliedEye: 0 };
}

function normalize(raw) {
  const s = emptyState();
  if (!raw || typeof raw !== 'object') return s;
  const int = v => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
  s.uses = int(raw.uses);
  s.effectUntil = int(raw.effectUntil);
  s.debilityUntil = int(raw.debilityUntil);
  s.afterUntil = int(raw.afterUntil);
  s.afterPending = raw.afterPending === true;
  s.wolf = ['none', 'pending', 'done'].includes(raw.wolf) ? raw.wolf : 'none';
  s.originalEye = int(raw.originalEye);
  s.appliedEye = int(raw.appliedEye);
  return s;
}

// Uso 1 = 5%, uso 2 = 6%, ... (teto 100%).
function debilityChance(uses) {
  // Em pontos percentuais inteiros: 0.05 + 0.01 daria 0.060000000000000005 e erraria a borda.
  return Math.min(100, 5 + Math.max(0, uses - 1)) / 100;
}

// Um consumo. `random` devolve [0,1) e é chamado sempre duas vezes (debilidade, lobisomem), na mesma ordem.
function consume(prev, now, random) {
  const s = normalize(prev);
  const events = [];
  s.uses += 1;
  // Rebeber durante o efeito renova os 300 s (o jogo reaplica o ALCH inteiro); a ressaca é uma só, no fim.
  s.effectUntil = now + EFFECT_MS;
  s.afterPending = true;
  const debilityRoll = random();
  if (debilityRoll < debilityChance(s.uses)) {
    // Não acumula prazo: renova as 24 h a partir de agora.
    s.debilityUntil = now + DEBILITY_MS;
    events.push('debility');
  }
  const wolfRoll = random();
  if (s.wolf === 'none' && wolfRoll < WOLF_CHANCE) {
    s.wolf = 'pending';
    events.push('wolf');
  }
  return { state: s, events };
}

// Passagem do tempo. Idempotente: chamar duas vezes no mesmo `now` não muda nada.
function advance(prev, now) {
  const s = normalize(prev);
  const events = [];
  if (s.effectUntil && now >= s.effectUntil) {
    if (s.afterPending) {
      // A ressaca conta do fim real do efeito, mesmo que o jogador estivesse offline nessa hora.
      s.afterUntil = s.effectUntil + AFTER_MS;
      s.afterPending = false;
      if (now < s.afterUntil) events.push('after');
    }
    s.effectUntil = 0;
    events.push('effectEnd');
  }
  if (s.debilityUntil && now >= s.debilityUntil) { s.debilityUntil = 0; events.push('debilityEnd'); }
  if (s.afterUntil && now >= s.afterUntil) { s.afterUntil = 0; events.push('afterEnd'); }
  return { state: s, events };
}

function effectActive(s, now) { return s.effectUntil > now; }

// Empilhamento: vale a penalidade mais forte ativa; elas NÃO se multiplicam (0,2 × 0,5 = 0,1 seria -90%).
function maxMultiplier(s, now) {
  let mult = 1;
  if (s.debilityUntil > now) mult = Math.min(mult, DEBILITY_MULT);
  if (s.afterUntil > now) mult = Math.min(mult, AFTER_MULT);
  return mult;
}

// Fim da penalidade que está valendo agora (para o C++ saber até quando aplicar `mult`).
function multiplierUntil(s, now) {
  const mult = maxMultiplier(s, now);
  if (mult === 1) return 0;
  let until = 0;
  if (s.debilityUntil > now && DEBILITY_MULT <= mult) until = Math.max(until, s.debilityUntil);
  if (s.afterUntil > now && AFTER_MULT <= mult) until = Math.max(until, s.afterUntil);
  return until;
}

// Que olho o personagem deve ter: 'bright' (Lamae), 'dark' (Miggyluv) ou 'original'.
function eyeStage(s, now) {
  if (s.uses >= BRIGHT_EYES_FROM || effectActive(s, now)) return 'bright';
  if (s.uses >= DARK_EYES_FROM) return 'dark';
  return 'original';
}

module.exports = {
  EFFECT_MS, DEBILITY_MS, AFTER_MS, DEBILITY_MULT, AFTER_MULT, WOLF_CHANCE, DARK_EYES_FROM, BRIGHT_EYES_FROM,
  emptyState, normalize, debilityChance, consume, advance, effectActive, maxMultiplier, multiplierUntil, eyeStage,
};
