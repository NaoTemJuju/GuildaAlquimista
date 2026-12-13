#include "../src/sim/Lab.h"
#include <cassert>
#include <cstdio>
#include <cmath>

static void GrindToTarget(hb::Reagent& r, double tol)
{
    for (int i = 0; i < 400 && r.ground < r.Target(); ++i) {
        r.Grind(1.0, 1.0);
    }
    assert(r.GrindScore(tol) >= 0.99);
}

static void RunBaseCycle(hb::Flask& f)
{
    const int baseN = f.BaseCount();
    for (int i = 0; i < baseN; ++i) {
        GrindToTarget(f.At(i), f.GrindTol());
    }

    // Aquece até simmer estável
    const double midSimmerFlame = ((f.SimmerLo() + f.SimmerHi()) * 0.5) - 0.1;
    for (int i = 0; i < 200; ++i) f.Step(0.1, midSimmerFlame);

    // Despeja do mais duro ao mais macio (baseN ingredientes)
    for (int i = 0; i < baseN; ++i) {
        assert(f.Pour(i, 1.0));
        for (int s = 0; s < 220 && f.At(i).dissolved < 0.90; ++s) f.Step(0.1, midSimmerFlame);
    }

    // Infusão completa
    for (int i = 0; i < 240; ++i) f.Step(0.1, midSimmerFlame);
    assert(f.Steeped() >= 0.98);

    // Vedação e destilação base pura
    f.SetHead(true);
    const double distilFlame = ((f.DistilTemp() + f.ScorchTemp()) * 0.5) - 0.1;
    for (int i = 0; i < 700 && !f.BaseDistilDone(); ++i) {
        const bool clear = f.Run() >= f.Heads() && f.Run() <= f.Tails();
        f.SetVial(clear);
        f.Step(0.1, distilFlame);
    }
    assert(f.BaseDistilDone());
}

static void TestTierDifficultyScaling()
{
    const double hard[2] = { 0.8, 0.3 };
    hb::BrewSpec s1; s1.tier = 1;
    hb::BrewSpec s5; s5.tier = 5;
    hb::Flask f1(hard, 2, nullptr, s1);
    hb::Flask f5(hard, 2, nullptr, s5);

    assert(f5.SimmerLo() > f1.SimmerLo());
    assert(f5.SimmerHi() < f1.SimmerHi());
    assert(f5.ScorchTemp() < f1.ScorchTemp());
    assert(f5.GrindTol() < f1.GrindTol());
    assert(f5.Heads() > f1.Heads());
    assert(f5.Tails() < f1.Tails());
    std::printf("[OK] Tier T1..T5 scaling\n");
}

static void TestPostPotionStabilizeAndConcentrateWithExtraReagent()
{
    // 2 ingredientes base + 1 reagente extra de Concentração
    const double hard[3] = { 0.8, 0.3, 0.5 };
    hb::BrewSpec spec;
    spec.tier = 3;
    spec.stabilize = true;
    spec.concentrate = true;
    spec.baseCount = 2;

    hb::Flask f(hard, 3, nullptr, spec);
    assert(f.BaseCount() == 2);
    assert(f.ReagentIndex() == 2);
    // Não pode despejar reagente extra durante o ciclo base
    assert(!f.Pour(2, 1.0));

    RunBaseCycle(f);

    // Deve ter entrado na etapa pós-poção 1: Estabilizar (Banho de Gelo + Pipeta)
    assert(f.Stage() == hb::RefineStage::Stabilize);
    assert(f.TakeStageTransition() == hb::RefineStage::Stabilize);
    assert(f.StabilizeStep() == hb::StabStep::PourToReact);
    assert(!f.CanFinish());

    // 1. Despeja a poção base no frasco de reação
    for (int i = 0; i < 20 && f.StabilizeStep() == hb::StabStep::PourToReact; ++i) {
        assert(f.PourBaseToReact(0.1));
    }
    assert(f.StabilizeStep() == hb::StabStep::Balance);
    assert(f.ReactLiquidLevel() > 0.9);

    // 2. Equilibra a reação usando o banho de gelo (profundidade) + gotas de catalisador
    const double stabMid = (f.StabLo() + f.StabHi()) * 0.5;
    for (int i = 0; i < 600 && f.StabilizeStep() == hb::StabStep::Balance; ++i) {
        const double diff = f.StabLevel() - stabMid;
        const double wantDepth = hb::m::Clamp(0.45 + diff * 3.5, 0.0, 1.0);
        f.SetStabDepth(wantDepth);
        if (std::fabs(diff) > 0.06) {
            f.AddCatalystDrop();
        }
        f.Step(0.1, 0.0);
    }
    assert(f.StabilizeProgress() >= 1.0);
    assert(f.StabilizeStep() == hb::StabStep::PourBack);

    // 3. Devolve a poção estabilizada ao frasco
    for (int i = 0; i < 20 && f.StabilizeStep() == hb::StabStep::PourBack; ++i) {
        assert(f.PourReactToVial(0.1));
    }

    // Deve ter transitado automaticamente para Concentrar (Estação real do cadinho de cobre)
    assert(f.Stage() == hb::RefineStage::Concentrate);
    assert(f.TakeStageTransition() == hb::RefineStage::Concentrate);
    assert(f.ConcentrateStep() == hb::ConcStep::PourBase);
    assert(!f.ConcentrateReagentIn());

    // 1. Despeja a poção base do frasco no cadinho de cobre
    for (int i = 0; i < 20 && f.ConcentrateStep() == hb::ConcStep::PourBase; ++i) {
        assert(f.PourBaseToEvap(0.1));
    }
    assert(f.ConcentrateStep() == hb::ConcStep::AddReagent);
    assert(f.EvapLiquidLevel() > 0.9);

    // 2. Prepara e despeja o reagente extra (índice 2) no cadinho
    GrindToTarget(f.At(2), f.GrindTol());
    assert(f.PourReagentToEvap(2, 1.0));
    assert(f.ConcentrateReagentIn());
    assert(f.ConcentrateStep() == hb::ConcStep::ReduceAndStir);

    // 3. Acende a lamparina, ajusta chama na faixa âmbar e agita continuamente no ritmo ideal
    f.LightLamp();
    f.SetLampNotch(6);
    const double midStir = (f.StirLo() + f.StirHi()) * 0.5;
    for (int i = 0; i < 400 && f.ConcentrateStep() == hb::ConcStep::ReduceAndStir; ++i) {
        // Ajusta rosca se sair da faixa âmbar
        if (f.ConcTemp() > f.ScorchTemp() - 0.03) f.SetLampNotch(5);
        else if (f.ConcTemp() < f.ReduceLo() + 0.02) f.SetLampNotch(6);
        f.Stir(midStir * 0.1, 0.1);
        f.Step(0.1, 0.0);
    }
    assert(f.ConcentrateProgress() >= 1.0);
    assert(f.ConcentrateStep() == hb::ConcStep::PourBack);

    // 4. Despeja o concentrado de volta no frasco
    for (int i = 0; i < 20 && f.ConcentrateStep() == hb::ConcStep::PourBack; ++i) {
        assert(f.PourEvapToVial(0.1));
    }
    assert(f.Stage() == hb::RefineStage::Complete);
    assert(f.TakeStageTransition() == hb::RefineStage::Complete);
    assert(f.CanFinish());
    assert(f.Done());

    const hb::Result res = f.Score(0.0, 0.0);
    assert(res.rank == hb::Rank::Master || res.rank == hb::Rank::Expert);
    std::printf("[OK] Post-potion Stabilize + Real Concentrate Station (T3) -> %s (quality=%.2f)\n",
        hb::RankName(res.rank), res.quality);
}

static void TestPostPotionPurifySlowLowHeat()
{
    const double hard[2] = { 0.7, 0.2 };
    hb::BrewSpec spec;
    spec.tier = 4;
    spec.purify = true;
    spec.baseCount = 2;

    hb::Flask f(hard, 2, nullptr, spec);
    RunBaseCycle(f);

    // Deve entrar na etapa pós-poção Purify (Estação real de Torre de Filtragem)
    assert(f.Stage() == hb::RefineStage::Purify);
    assert(f.TakeStageTransition() == hb::RefineStage::Purify);
    assert(f.PurifyStepState() == hb::PurifyStep::BuildFilter);
    assert(!f.CanFinish());

    // 1. Monta o leito filtrante com 2 colheradas de carvão ativado
    assert(f.AddFilterScoop(0.55));
    assert(f.PurifyStepState() == hb::PurifyStep::BuildFilter);
    assert(f.AddFilterScoop(0.55));
    assert(f.PurifyStepState() == hb::PurifyStep::PourToFunnel);

    // 2. Despeja a poção base no funil de vidro
    for (int i = 0; i < 20 && f.PurifyStepState() == hb::PurifyStep::PourToFunnel; ++i) {
        assert(f.PourBaseToFunnel(0.1));
    }
    assert(f.PurifyStepState() == hb::PurifyStep::FilterRun);
    assert(f.FunnelLiquidLevel() > 0.9);

    // 3. Abre a torneira na faixa lenta segura (notch 2) e dá toques no funil quando entupir
    f.SetFilterValve(2);
    assert(!f.FilterTooFast());
    for (int i = 0; i < 1200 && f.Stage() == hb::RefineStage::Purify; ++i) {
        if (f.FilterClog() >= 0.45) {
            f.TapFilter();
        }
        f.Step(0.1, 0.0);
    }
    assert(f.Stage() == hb::RefineStage::Complete);
    assert(f.TakeStageTransition() == hb::RefineStage::Complete);
    assert(f.Done());
    assert(f.CanFinish());

    const hb::Result res = f.Score(0.0, 0.0);
    assert(res.rank == hb::Rank::Master || res.rank == hb::Rank::Expert);
    std::printf("[OK] Post-potion Real Purify Filter Tower (T4) -> %s (quality=%.2f)\n",
        hb::RankName(res.rank), res.quality);
}

static void TestPurifyOverheatFails()
{
    const double hard[2] = { 0.7, 0.2 };
    hb::BrewSpec spec;
    spec.tier = 3;
    spec.purify = true;
    spec.baseCount = 2;

    hb::Flask f(hard, 2, nullptr, spec);
    RunBaseCycle(f);
    assert(f.Stage() == hb::RefineStage::Purify);

    // Monta o filtro e despeja a poção no funil
    assert(f.AddFilterScoop(0.55));
    assert(f.AddFilterScoop(0.55));
    for (int i = 0; i < 20 && f.PurifyStepState() == hb::PurifyStep::PourToFunnel; ++i) {
        assert(f.PourBaseToFunnel(0.1));
    }
    assert(f.PurifyStepState() == hb::PurifyStep::FilterRun);

    // Abre a torneira no talo (impurezas passam o tempo todo!)
    f.SetFilterValve(7);
    assert(f.FilterTooFast());
    for (int i = 0; i < 800 && f.Stage() == hb::RefineStage::Purify; ++i) {
        if (f.FilterClog() >= 0.60) {
            f.TapFilter();
        }
        f.Step(0.1, 0.0);
    }
    assert(f.Stage() == hb::RefineStage::Complete);
    const hb::Result res = f.Score(0.0, 0.0);
    assert(res.rank == hb::Rank::Failed);
    std::printf("[OK] Post-potion Real Purify too-fast penalty -> %s (quality=%.2f)\n",
        hb::RankName(res.rank), res.quality);
}

static void TestPsychedelicMoonDrySublimation()
{
    const double hard[3] = { 0.70, 0.12, 0.12 };  // Raiz de Nirn Carmesim, Açúcar Lunar, Pó de Vampiro
    const bool   grind[3] = { true, false, false };
    hb::BrewSpec spec;
    spec.tier = 5;
    spec.psychedelic = true;
    spec.baseCount = 3;

    hb::Flask f(hard, 3, grind, spec);
    assert(f.IsPsychedelic());
    assert(f.PsychedelicStep() == hb::PsyStep::LoadPowders);
    assert(!f.CanFinish());

    // 1. Mói Raiz de Nirn Carmesim e despeja os 3 pós secos na bandeja lunar
    GrindToTarget(f.At(0), f.GrindTol());
    assert(f.PourToTray(0, 1.0));
    assert(f.PourToTray(1, 1.0));
    assert(f.PourToTray(2, 1.0));
    assert(f.PsychedelicStep() == hb::PsyStep::SealAndIgnite);

    // 2. Sela a redoma de cristal e acende o queimador seco
    f.SetDomeClosed(true);
    assert(f.IgniteDryBurner());
    assert(f.PsychedelicStep() == hb::PsyStep::TunePrisms);

    // 3. Fase I: Mantém os 3 prismas em deriva alinhados e alivia pressão
    for (int i = 0; i < 400 && f.PsychedelicStep() == hb::PsyStep::TunePrisms; ++i) {
        for (int k = 0; k < 3; ++k) {
            f.SetPrism(k, f.PrismTarget(k));
        }
        assert(f.PrismsAlignedCount() == 3);
        if (f.PsyPressure() > 0.5) f.VentPressure();
        f.Step(0.1, 0.0);
    }
    assert(f.PsychedelicStep() == hb::PsyStep::DualFusion);
    assert(f.PsyHaze() > 0.5);

    // 4. Fase II: Equilibra as 2 válvulas duais (Carmesim x Lunar) no centro psicodélico
    for (int i = 0; i < 400 && f.PsychedelicStep() == hb::PsyStep::DualFusion; ++i) {
        const double err = 0.50 - f.DualBalance();
        if (err > 0.0) {
            f.SetDualValve(0, 0.2);
            f.SetDualValve(1, hb::m::Clamp(0.5 + err * 2.5, 0.5, 1.0));
        } else {
            f.SetDualValve(0, hb::m::Clamp(0.5 - err * 2.5, 0.5, 1.0));
            f.SetDualValve(1, 0.2);
        }
        if (f.PsyPressure() > 0.5) f.VentPressure();
        f.Step(0.1, 0.0);
    }
    assert(f.PsychedelicStep() == hb::PsyStep::EclipseCycle);

    // 5. Fase III: Captura os 3 pulsos do Eclipse dentro da janela dourada (0 erros)
    for (int i = 0; i < 400 && f.PsychedelicStep() == hb::PsyStep::EclipseCycle; ++i) {
        if (f.EclipseInWindow()) {
            bool hit = false;
            assert(f.TriggerEclipsePulse(hit));
            assert(hit);
        }
        if (f.PsyPressure() > 0.5) f.VentPressure();
        f.Step(0.05, 0.0);
    }
    assert(f.PsychedelicStep() == hb::PsyStep::Condense);
    assert(f.EclipseHits() == 3);
    assert(f.EclipseMisses() == 0);

    // 6. Condensação na Estação 1 -> avança para Estação 2 (Centrífuga)
    for (int i = 0; i < 100 && f.PsychedelicStep() == hb::PsyStep::Condense; ++i) {
        f.Step(0.1, 0.0);
    }
    assert(f.PsychedelicStep() == hb::PsyStep::CentrifugeLoad);

    // 7. Estação 2: Centrífuga Alquímica (despeja nos 2 tubos manualmente, gira na faixa verde e freia o volante pesado suavemente!)
    assert(f.PourSublimToCentVial(0, 1.0));
    assert(f.PsychedelicStep() == hb::PsyStep::CentrifugeLoad);  // só avança quando AMBOS os tubos estiverem cheios!
    assert(f.PourSublimToCentVial(1, 1.0));
    assert(f.PsychedelicStep() == hb::PsyStep::CentrifugeSpin);
    for (int i = 0; i < 300 && f.PsychedelicStep() == hb::PsyStep::CentrifugeSpin; ++i) {
        if (f.CentRpm() < 0.62) {
            f.CrankCentrifuge(2.2, 0.1);
        }
        f.Step(0.1, 0.0);
    }
    assert(f.PsychedelicStep() == hb::PsyStep::CentrifugeBrake);
    f.SetCentrifugeBrake(0.55);  // freio suave: para o volante de alta inércia sem tranco nem desgaste!
    for (int i = 0; i < 120 && f.PsychedelicStep() == hb::PsyStep::CentrifugeBrake; ++i) {
        f.Step(0.1, 0.0);
    }
    assert(f.PsychedelicStep() == hb::PsyStep::VacuumLoad);
    assert(f.CentJolt() < 0.05);
    assert(f.CentBrakeWaste() < 0.05);

    // 8. Estação 3: Aparato Alquímico de Vácuo (despeja as 2 ampolas manualmente, bombeia + usa Válvula de Sangria nos surtos!)
    assert(f.PourCentVialToVacuum(0, 1.0));
    assert(f.PsychedelicStep() == hb::PsyStep::VacuumLoad);  // só fecha a campânula quando AMBAS as ampolas forem despejadas!
    assert(f.PourCentVialToVacuum(1, 1.0));
    assert(f.PsychedelicStep() == hb::PsyStep::VacuumPump);
    for (int i = 0; i < 400 && f.PsychedelicStep() == hb::PsyStep::VacuumPump; ++i) {
        if (f.VacSurgeImplode() || f.VacLevel() > 0.78) {
            f.BleedVacuum();
        } else if (f.VacLevel() < 0.62) {
            f.PumpVacuum();
        }
        f.Step(0.1, 0.0);
    }
    assert(f.PsychedelicStep() == hb::PsyStep::Done);
    assert(f.CanFinish());
    assert(f.Done());

    const hb::Result res = f.Score(0.0, 0.0);
    assert(res.rank == hb::Rank::Master);
    std::printf("[OK] Psychedelic Moon 3-Station Ritual (Astrolabe + Centrifuge + Vacuum Pump) -> %s (quality=%.2f)\n",
        hb::RankName(res.rank), res.quality);
}

static void TestPsychedelicMoonEclipseMissesFail()
{
    const double hard[3] = { 0.70, 0.12, 0.12 };
    const bool   grind[3] = { true, false, false };
    hb::BrewSpec spec;
    spec.tier = 5;
    spec.psychedelic = true;
    spec.baseCount = 3;

    hb::Flask f(hard, 3, grind, spec);
    GrindToTarget(f.At(0), f.GrindTol());
    f.PourToTray(0, 1.0); f.PourToTray(1, 1.0); f.PourToTray(2, 1.0);
    f.SetDomeClosed(true);
    f.IgniteDryBurner();
    for (int i = 0; i < 400 && f.PsychedelicStep() == hb::PsyStep::TunePrisms; ++i) {
        for (int k = 0; k < 3; ++k) f.SetPrism(k, f.PrismTarget(k));
        f.Step(0.1, 0.0);
    }
    for (int i = 0; i < 400 && f.PsychedelicStep() == hb::PsyStep::DualFusion; ++i) {
        const double err = 0.50 - f.DualBalance();
        f.SetDualValve(0, err < 0 ? 0.9 : 0.1);
        f.SetDualValve(1, err > 0 ? 0.9 : 0.1);
        f.Step(0.1, 0.0);
    }
    assert(f.PsychedelicStep() == hb::PsyStep::EclipseCycle);
    int missed = 0;
    for (int i = 0; i < 600 && f.PsychedelicStep() == hb::PsyStep::EclipseCycle; ++i) {
        if (missed < 3 && !f.EclipseInWindow()) {
            bool hit = false;
            if (f.TriggerEclipsePulse(hit)) {
                assert(!hit);
                ++missed;
            }
        } else if (missed >= 3 && f.EclipseInWindow()) {
            bool hit = false;
            f.TriggerEclipsePulse(hit);
        }
        f.Step(0.05, 0.0);
    }
    for (int i = 0; i < 100 && f.PsychedelicStep() == hb::PsyStep::Condense; ++i) f.Step(0.1, 0.0);
    assert(f.LoadCentrifuge());
    for (int i = 0; i < 300 && f.PsychedelicStep() == hb::PsyStep::CentrifugeSpin; ++i) {
        if (f.CentRpm() < 0.62) f.CrankCentrifuge(3.2, 0.1);
        f.Step(0.1, 0.0);
    }
    f.SetCentrifugeBrake(0.55);
    for (int i = 0; i < 120 && f.PsychedelicStep() == hb::PsyStep::CentrifugeBrake; ++i) f.Step(0.1, 0.0);
    assert(f.LoadVacuum());
    for (int i = 0; i < 400 && f.PsychedelicStep() == hb::PsyStep::VacuumPump; ++i) {
        if (f.VacSurgeImplode() || f.VacLevel() > 0.78) f.BleedVacuum();
        else if (f.VacLevel() < 0.62) f.PumpVacuum();
        f.Step(0.1, 0.0);
    }
    assert(f.PsychedelicStep() == hb::PsyStep::Done);
    const hb::Result res = f.Score(0.0, 0.0);
    assert(res.rank == hb::Rank::Failed);
    std::printf("[OK] Psychedelic Moon 3-Station failure penalty -> %s (quality=%.2f)\n",
        hb::RankName(res.rank), res.quality);
}

static void TestBrazierBalanceAndTierWave()
{
    const double hard[2] = { 0.7, 0.3 };
    hb::BrewSpec spec;
    spec.tier = 5;
    spec.baseCount = 2;

    // 1. Exploit antigo (encher 6 carvões e travar em 1 -> 2) não consegue mais destilar nem finalizar
    {
        hb::Brazier z;
        hb::Flask   f(hard, 2, nullptr, spec);
        GrindToTarget(f.At(0), f.GrindTol());
        GrindToTarget(f.At(1), f.GrindTol());
        for (int i = 0; i < hb::Brazier::kMaxCoals; ++i) z.AddCoal();
        z.SetNotch(1);
        z.Light();
        for (int s = 0; s < 200; ++s) { z.Step(0.1); f.Step(0.1, z.Flame()); }
        assert(f.Pour(0, 1.0));
        for (int s = 0; s < 60; ++s) { z.Step(0.1); f.Step(0.1, z.Flame()); }
        assert(f.Pour(1, 1.0));
        for (int s = 0; s < 250; ++s) { z.Step(0.1); f.Step(0.1, z.Flame()); }
        f.SetHead(true);
        z.SetNotch(2);
        for (int s = 0; s < 600; ++s) { z.Step(0.1); f.Step(0.1, z.Flame()); }
        assert(!f.BaseDistilDone());
        assert(f.Run() < 0.05);
    }

    // 2. Oscilação térmica suave em T5 não destrói uma poção mantida no centro da janela,
    //    e usar o registro progressivamente (6 -> 2/3 -> 4 -> 5/6) entrega Master.
    {
        hb::Brazier z;
        hb::Flask   f(hard, 2, nullptr, spec);
        GrindToTarget(f.At(0), f.GrindTol());
        GrindToTarget(f.At(1), f.GrindTol());
        for (int i = 0; i < hb::Brazier::kMaxCoals; ++i) z.AddCoal();
        z.SetNotch(6);  // aquece rápido no começo
        z.Light();
        for (int s = 0; s < 180; ++s) {
            z.Step(0.1);
            f.Step(0.1, z.Flame());
            if (f.Temp() >= f.SimmerLo()) z.SetNotch(2);
        }
        const double simmerMid = (f.SimmerLo() + f.SimmerHi()) * 0.5;
        auto adjustSimmer = [&]() {
            const double pred = f.Temp() + (0.1 + z.Flame() - f.Temp()) * 0.45;
            if (pred > f.SimmerHi() - 0.025 && z.Notch() > 0) z.SetNotch(z.Notch() - 1);
            else if (pred < simmerMid - 0.02 && z.Notch() < 7) z.SetNotch(z.Notch() + 1);
        };
        assert(f.Pour(0, 1.0));
        for (int s = 0; s < 240 && f.At(0).dissolved < 0.90; ++s) {
            z.Step(0.1); f.Step(0.1, z.Flame());
            if (s % 12 == 0) adjustSimmer();
        }
        assert(f.Pour(1, 1.0));
        for (int s = 0; s < 320 && f.Steeped() < 1.0; ++s) {
            z.Step(0.1); f.Step(0.1, z.Flame());
            if (s % 12 == 0) adjustSimmer();
            if (z.Coals() <= 1) z.AddCoal();
        }
        assert(f.Steeped() >= 0.98);
        f.SetHead(true);
        z.SetNotch(z.Notch() + 1);
        const double distilMid = (f.DistilTemp() + f.ScorchTemp()) * 0.5;
        int notchChanges = 0;
        int lastN = z.Notch();
        for (int s = 0; s < 900 && !f.BaseDistilDone(); ++s) {
            z.Step(0.1);
            f.SetVial(f.Dripping() && f.Cloudiness() < 0.02);
            f.Step(0.1, z.Flame());
            if (s % 12 == 0) {
                const double pred = f.Temp() + (0.1 + z.Flame() - f.Temp()) * 0.45;
                if (pred > f.ScorchTemp() - 0.025 && z.Notch() > 0) z.SetNotch(z.Notch() - 1);
                else if (pred < distilMid - 0.015 && z.Notch() < 7) z.SetNotch(z.Notch() + 1);
                if (z.Coals() <= 1) z.AddCoal();
                if (z.Notch() != lastN) { ++notchChanges; lastN = z.Notch(); }
            }
        }
        assert(f.BaseDistilDone());
        assert(notchChanges >= 1);
        const hb::Result res = f.Score(0.20, 0.05);
        std::printf("[INFO] Brazier T5 quality=%.2f rank=%s\n", res.quality, hb::RankName(res.rank));
        for (int i = 0; i < res.count; ++i) {
            std::printf("   - %s: %s (%.2f)\n", res.lines[i].label, res.lines[i].verdict, res.lines[i].score);
        }
        assert(res.rank == hb::Rank::Master);
        std::printf("[OK] Brazier balance & T5 gentle wave -> %s (quality=%.2f, ventChanges=%d)\n",
            hb::RankName(res.rank), res.quality, notchChanges);
    }

    // 3. Ordem errada (Macio antes de Duro) ou pressa (sem esperar dissolver) impede Master
    {
        const double ordHard[2] = { 0.80, 0.15 };  // Duro, Macio
        hb::BrewSpec s1; s1.tier = 1; s1.baseCount = 2;
        hb::Flask f(ordHard, 2, nullptr, s1);
        GrindToTarget(f.At(0), f.GrindTol());
        GrindToTarget(f.At(1), f.GrindTol());
        const double midSimmerFlame = ((f.SimmerLo() + f.SimmerHi()) * 0.5) - 0.1;
        for (int i = 0; i < 200; ++i) f.Step(0.1, midSimmerFlame);
        // Despeja Macio (1) antes de Duro (0), e sem esperar dissolver (early)
        assert(f.Pour(1, 1.0));
        assert(f.Pour(0, 1.0));
        assert(f.At(0).early);
        for (int i = 0; i < 240; ++i) f.Step(0.1, midSimmerFlame);
        f.SetHead(true);
        const double distilFlame = ((f.DistilTemp() + f.ScorchTemp()) * 0.5) - 0.1;
        for (int i = 0; i < 700 && !f.BaseDistilDone(); ++i) {
            f.SetVial(f.Run() >= f.Heads() && f.Run() <= f.Tails());
            f.Step(0.1, distilFlame);
        }
        const hb::Result badOrd = f.Score(0.20, 0.05);
        assert(badOrd.rank < hb::Rank::Master);
        std::printf("[OK] Ordem invertida + pressa impede Master -> %s (quality=%.2f)\n",
            hb::RankName(badOrd.rank), badOrd.quality);
    }

    // 4. Ordem certa (Duro depois Macio), mas jogados seguidos sem esperar dissolver (fumaça ainda ativa) -> nega Master (P)
    {
        const double ordHard[2] = { 0.80, 0.15 };  // Duro, Macio
        hb::BrewSpec s1; s1.tier = 1; s1.baseCount = 2;
        hb::Flask f(ordHard, 2, nullptr, s1);
        GrindToTarget(f.At(0), f.GrindTol());
        GrindToTarget(f.At(1), f.GrindTol());
        const double midSimmerFlame = ((f.SimmerLo() + f.SimmerHi()) * 0.5) - 0.1;
        for (int i = 0; i < 200; ++i) f.Step(0.1, midSimmerFlame);
        // Despeja Duro (0) e logo em seguida Macio (1) sem esperar dissolver
        assert(f.Pour(0, 1.0));
        assert(f.Pour(1, 1.0));
        assert(f.At(1).early);
        for (int i = 0; i < 240; ++i) f.Step(0.1, midSimmerFlame);
        f.SetHead(true);
        const double distilFlame = ((f.DistilTemp() + f.ScorchTemp()) * 0.5) - 0.1;
        for (int i = 0; i < 700 && !f.BaseDistilDone(); ++i) {
            f.SetVial(f.Run() >= f.Heads() && f.Run() <= f.Tails());
            f.Step(0.1, distilFlame);
        }
        const hb::Result rushed = f.Score(0.20, 0.05);
        assert(rushed.rank == hb::Rank::Expert);
        std::printf("[OK] Ordem certa + sem esperar dissolução nega Master -> %s (quality=%.2f)\n",
            hb::RankName(rushed.rank), rushed.quality);
    }
}

int main()
{
    TestTierDifficultyScaling();
    TestPostPotionStabilizeAndConcentrateWithExtraReagent();
    TestPostPotionPurifySlowLowHeat();
    TestPurifyOverheatFails();
    TestPsychedelicMoonDrySublimation();
    TestPsychedelicMoonEclipseMissesFail();
    TestBrazierBalanceAndTierWave();
    return 0;
}
