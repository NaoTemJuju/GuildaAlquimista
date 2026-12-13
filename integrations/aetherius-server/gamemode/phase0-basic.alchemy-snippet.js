'use strict';
/**
 * Trecho de integração para mesclar em `server/gamemode/phase0-basic.js`.
 * NÃO substitua `phase0-basic.js` inteiro — mescle estas chamadas mantendo
 * os ganchos oficiais existentes (incluindo `host.patch` das Bancadas V3).
 */

// 1) No bloco inicial de serviços de gamemode (junto aos demais `.install(mp)`):
if (typeof mp !== 'undefined') {
  try { require(path.join(gamemodeDir, 'alchemy', 'toxicity-fx-service')).install(mp); }
  catch (err) { console.error('[toxicity-fx] não iniciou:', err?.message || err); }
}
if (typeof mp !== 'undefined') {
  try { require(path.join(gamemodeDir, 'cacadores', 'lua-psicodelica-service')).install(mp); }
  catch (err) { console.error('[lua-psicodelica] não iniciou:', err?.message || err); }
}

// 2) No bloco final de ativação de hooks (após o registro de sistemas/onActivate base):
globalThis.aetheriusAlchemyActivateHook?.();
if (typeof mp !== 'undefined') {
  try { require(path.join(gamemodeDir, 'alchemy', 'catalog2-runtime-service')).install(mp); }
  catch (err) { console.error('[alchemy-catalog2] não iniciou:', err?.message || err); }
}
if (typeof mp !== 'undefined') {
  try { require(path.join(gamemodeDir, 'alchemy', 'native-consumption-bridge')).install(mp); }
  catch (err) { console.error('[alchemy-native] não iniciou:', err?.message || err); }
}
