#pragma once

// Hearthbrew's alchemy lab: the mortar, the burner, the flask and its alembic, and how good a potion turned out.
//
// Plain C++ with no game or standard-library code (as Hearthcooking's kitchen), so the same rules run in the SKSE
// plugin and in the native tests. The plugin draws what this says and feeds it the player's hands: turns of the
// pestle, the burner's knob, pours from the dishes, the vial slid under the spout.
//
// A brew goes:
//   1. Grind each ingredient in the mortar to its own fineness: petals and leaves stay coarse, caps and flesh
//      medium, roots, bone, scales and crystals fine. Grinding past it turns the powder to paste.
//   2. Light the burner and bring the flask of water up to a simmer.
//   3. Pour each powder in, a measured dose, hardest first (it needs the longest steep), each once the last has
//      gone into the water.
//   4. Keep it at a simmer while it steeps.
//   5. Seat the alembic's head on the flask's neck and turn the flame up to distil: the first drops off the spout are
//      cloudy (the heads), then it runs clear (the heart), then cloudy again (the tails). Slide the vial under for
//      the heart only. (The head is off while the powders go in: nothing distils without it.)
//
// A brew earns a rank, which goes in front of the game's name for the potion (Master Poison of Paralysis). Each rank
// above Failed adds a step of bonus on top of the game's potion, up to kMaxBonus for Master; a Failed brew comes out
// kFailedPenalty weaker than the game's own.

#include "Math.h"

namespace hb
{
	constexpr double kMaxBonus = 0.20;       // Master: 20% stronger, longer and dearer than the game's
	constexpr double kFailedPenalty = 0.05;  // Failed: 5% weaker, shorter and cheaper

	enum class Rank
	{
		Failed = 0,      // kFailedPenalty weaker than the game's
		Apprentice = 1,  // a quarter of the bonus
		Adept = 2,       // half
		Expert = 3,      // three quarters
		Master = 4       // all of it
	};

	// ------------------------------------------------------------------ where things are
	// Game units, z up, the worktop at z = 0; you look at the bench from the front (-y). tools/make_meshes.py makes
	// Hearthbrew's own things to these; the game's own are fitted into the same spaces.
	namespace layout
	{
		constexpr double kTopW = 70.0, kTopD = 36.0;

		// the ingredients, waiting their turn down the left (below the StepsCard parchment)
		constexpr double kRackX = -27.5, kRackY0 = -1.0, kRackStep = -4.2;

		// the mortar (its bowl's inside: radius, floor, rim) and the pestle
		constexpr double kMortarX = -14.0, kMortarY = -2.0;
		constexpr double kMortarR = 3.4, kMortarIn = 2.4, kMortarFloor = 0.8, kMortarRim = 2.9;  // (both mortars this size)
		constexpr double kPestleLen = 5.6;

		// the juicing bowl (berries crushed with a pestle of its own), at the front on the left
		constexpr double kJuicerX = -19.0, kJuicerY = -13.0, kJuicerR = 3.2;

		// the cutting board (what's chopped: mushrooms, hearts, flesh; its handle at +x) and its knife laid behind it,
		// front left of the dishes
		constexpr double kBoardX = -10.0, kBoardY = -12.6, kBoardW = 11.0, kBoardD = 6.4, kBoardH = 0.45;
		constexpr double kKnifeX = -10.5, kKnifeY = -8.0, kKnifeLen = 6.4;
		// the second mortar (the same as the first), where what's chopped is mashed to a paste: beside the board, left
		constexpr double kPasteX = -16.0, kPasteY = 10.0, kPasteK = 1.0;  // (well behind the other)

		// the dishes the powders wait in, along the front
		constexpr double kDishY = -12.8, kDishX0 = -1.0, kDishStep = 5.6, kDishR = 2.4;

		// The distiller is the game's own (meshes\Furniture\AlchemyWorkbench.nif: its burner, the flask on the burner's
		// cage, the bulb on its stand, the hose and the retort on its dish), at kAppScale of its size, stood on a wooden
		// plinth kPlinthH high (so a vial fits under the retort's beak). Its mesh space (x, y, z) is here at
		// (kAppX, kAppY, kAppZ) + (x, y, z) * kAppScale; the places below are the mesh's, worked out the same way.
		constexpr double kAppScale = 0.38, kPlinthH = 3.2;
		constexpr double kAppX = 21.0 - 25.0 * kAppScale, kAppY = 3.2 - 95.0 * kAppScale, kAppZ = kPlinthH - 65.9 * kAppScale;
		constexpr double kBaseX = 21.8, kBaseY = 5.2, kBaseR = 12.8;  // the round stone base it stands on
		// the base's top: the game's alchemy table's own round top (its stone, its inlaid star), kBaseScale of its size, its
		// top (the mesh's z 66, its middle at 0, 70.8) at kPlinthH; under it a short foot of ours. Its stone (52.5 across
		// the middle, in the mesh) out to the foot's edge
		constexpr double kBaseScale = (kBaseR - 0.45) / 52.5, kBaseFoot = kPlinthH - 12.0 * kBaseScale;
		// the burner (its middle, its pot's top where the coals lie inside its cage)
		constexpr double kBurnerX = kAppX + 7.85 * kAppScale, kBurnerY = kAppY + 111.95 * kAppScale, kFlameZ = kAppZ + 93.8 * kAppScale;
		constexpr double kPanR = 1.25, kPanLow = kFlameZ - 0.2, kPanHigh = kPanLow, kCoalZ = 0.3;  // (the coals, on the grate on the burner's top rim: in sight)
		constexpr double kHandleDeg = 270.0;  // (the burner's air vent: a slide on the front of its pot, kDamperZ up)
		constexpr double kDamperZ = kAppZ + 76.0 * kAppScale;
		constexpr double kPostX = kBurnerX, kPostY = kBurnerY + 5.0;  // (unused)
		// the charcoal waiting in a dish, the bellows (its nozzle's end, pointing at the burner), the candle and its taper
		constexpr double kCoalsX = 1.0, kCoalsY = -1.5;
		// (the bellows' nozzle in the burner's grate, the opening in the front of its pot; the bellows on a crate)
		constexpr double kBellowsX = kAppX + 3.8 * kAppScale, kBellowsY = kAppY + 103.5 * kAppScale, kBellowsZ = kAppZ + 77.0 * kAppScale - 0.3;
		constexpr double kCandleX = -4.0, kCandleY = -0.5, kCandleH = 4.0;  // (beside the charcoal; ours this high)
		constexpr double kCandleStickH = 7.5;  // the game's silver candlestick, this high
		constexpr double kTaperX = -9.3, kTaperY = -5.2;
		// the flask on the burner: its top (where it's poured into, and stoppered), the water in it
		constexpr double kFlaskX = kAppX + 7.8 * kAppScale, kFlaskY = kAppY + 111.85 * kAppScale, kFlaskZ = kAppZ + 102.3 * kAppScale;  // its bottom
		constexpr double kBulbR = 6.75 * kAppScale, kBulbRz = 5.0 * kAppScale, kBulbZ = kAppZ + 107.3 * kAppScale;  // (round and a little squat, as the game's: it sits in the stand's ring)
		constexpr double kNeckR = 2.2 * kAppScale, kNeckTop = kAppZ + 115.0 * kAppScale;  // (its wide mouth)
		constexpr double kLiquidZ = kAppZ + 107.0 * kAppScale;  // the water's surface

		// the stopper's top, the retort's beak (the spout), the slop dish under it
		constexpr double kHeadTop = kNeckTop + 1.0;
		constexpr double kSpoutX = kAppX + 9.0 * kAppScale, kSpoutY = kAppY + 65.9 * kAppScale, kSpoutZ = kAppZ + 70.4 * kAppScale + 0.4;
		constexpr double kSlopR = 1.3;
		// the retort's liquid (the distillate gathering): its bottom and top
		constexpr double kRetortLo = kAppZ + 67.4 * kAppScale, kRetortHi = kAppZ + 76.3 * kAppScale;

		// the vial: under the spout, or standing aside in front
		constexpr double kVialAsideX = 22.5, kVialAsideY = -11.5;
		constexpr double kVialH = 3.8;

		// Estação dedicada de Concentração (Fase 2): tripé + lamparina + cadinho evaporador de cobre + bastão de vidro
		constexpr double kConcX = 3.0, kConcY = 7.2;
		constexpr double kConcStandH = 3.55;  // altura do anel superior do tripé (base do cadinho)
		constexpr double kEvapFloor = 0.32;   // fundo interno do cadinho acima da sua base
		constexpr double kEvapRim = 2.05;     // altura da borda do cadinho
		constexpr double kEvapInR = 3.05;     // raio interno útil do cadinho
		constexpr double kLampWickZ = 2.74;   // altura do pavio da lamparina
		constexpr double kStirRodLen = 6.34;  // comprimento do bastão de vidro

		// Estação dedicada de Estabilizar (Banho de Gelo + Suporte Deslizante + Pipeta)
		constexpr double kReactZHigh = 4.45;  // frasco erguido fora do gelo
		constexpr double kReactZLow  = 0.62;  // frasco mergulhado na água gelada
		constexpr double kReactMouthH = 3.68; // altura da boca do frasco de reação
		constexpr double kCatVialX = 0.2, kCatVialY = -6.2;

		// Estação dedicada de Purificar (Torre de Filtragem + Funil + Torneira + Carvão Ativado)
		constexpr double kFunnelTopZ   = 9.25;
		constexpr double kFunnelSpoutZ = 4.35;
		constexpr double kValveZ       = 5.02;
		constexpr double kMediaBowlX   = -0.2, kMediaBowlY = -6.2;
		constexpr double kScoopX       = 3.4,  kScoopY     = -6.4;

		// Estação 1 da Lua Psicodélica: Câmara Astrolábica de Sublimação Lunar (centro-fundo com respiro)
		constexpr double kSublimX         = 2.0,  kSublimY         = 6.2;
		constexpr double kSublimTrayZ     = 2.62;
		constexpr double kSublimDomeRestX = -8.5, kSublimDomeRestY = 7.4;
		constexpr double kSublimFlaskX    = kSublimX + 7.30;
		constexpr double kSublimFlaskY    = kSublimY - 2.40;
		constexpr double kSublimSpoutZ    = 3.85;
		constexpr double kSublimValveX    = kSublimX - 4.15;
		constexpr double kSublimValveY    = kSublimY + 1.75;
		constexpr double kSublimValveZ    = 2.30;
		constexpr double kSublimDualLX    = kSublimX - 5.10;
		constexpr double kSublimDualRX    = kSublimX + 5.10;
		constexpr double kSublimDualY     = kSublimY - 1.65;
		constexpr double kSublimDualZ     = 1.82;
		constexpr double kSublimPrismR    = 4.80;
		constexpr double kSublimPrismZ    = 1.15;

		// Estação 2 da Lua Psicodélica: Centrífuga Alquímica de Manivela & Freio (direita-fundo espaçada)
		constexpr double kCentX           = 21.5, kCentY           = 7.6;
		constexpr double kCentRotorZ      = 4.15;

		// Estação 3 da Lua Psicodélica: Aparato Alquímico de Vácuo com Campânula, Serpentina & Sangria (direita-frente)
		constexpr double kVacX            = 18.8, kVacY            = -7.6;
		constexpr double kVacFlaskX       = kVacX + 5.20;
		constexpr double kVacFlaskY       = kVacY;
	}

	// Faixas explícitas de dureza dos ingredientes (0 = Macio, 1 = Médio, 2 = Duro)
	inline int HardnessTier(double a_hardness) { return a_hardness >= 0.65 ? 2 : (a_hardness >= 0.30 ? 1 : 0); }
	inline const char* HardnessLabel(double a_hardness)
	{
		const int t = HardnessTier(a_hardness);
		return t == 2 ? "Duro" : (t == 1 ? "Médio" : "Macio");
	}

	const char* RankName(Rank a_rank);
	// What the rank adds to the game's potion: 0.1 is 10% stronger, -0.05 is 5% weaker
	double      RankBonus(Rank a_rank, double a_maxBonus = kMaxBonus, double a_failedPenalty = kFailedPenalty);

	enum class RefineStage
	{
		None = 0,        // Ciclo base (macerar -> aquecer -> despejar -> infundir -> destilar)
		Stabilize = 1,   // Pós-poção: estação real de Banho de Gelo + Pipeta Catalisadora
		Purify = 2,      // Pós-poção: estação real de Torre de Filtragem por Gravidade
		Concentrate = 3, // Pós-poção: estação real (cadinho + lamparina + reagente extra + agitação + envase)
		Complete = 4     // Tudo concluído: pronto para arrolhar o frasco
	};

	enum class StabStep
	{
		None = 0,        // Ainda não entrou em Estabilizar
		PourToReact = 1, // Despejar poção base do frasco no frasco de reação sobre a bacia de gelo
		Balance = 2,     // Mergulhar/erguer no banho de gelo + pingar catalisador até acalmar 100%
		PourBack = 3,    // Devolver poção estabilizada ao frasco
		Done = 4         // Estabilização concluída
	};

	enum class PurifyStep
	{
		None = 0,         // Ainda não entrou em Purificar
		BuildFilter = 1,  // Colocar 2 colheradas de carvão ativado no funil de vidro
		PourToFunnel = 2, // Despejar poção base no funil (com frasco encaixado sob o bico)
		FilterRun = 3,    // Abrir torneira devagar + desentupir suavemente até filtrar 100%
		Done = 4          // Purificação concluída (frasco já cheio sob a torre)
	};

	enum class ConcStep
	{
		None = 0,          // Ainda não entrou na estação de Concentração
		PourBase = 1,      // Despejar poção base do frasco no cadinho de cobre
		AddReagent = 2,    // Preparar e despejar reagente extra no cadinho
		ReduceAndStir = 3, // Acender lamparina, regular chama e agitar continuamente com bastão de vidro
		PourBack = 4,      // Despejar elixir concentrado do cadinho de volta no frasco
		Done = 5           // Concentração concluída
	};

	enum class PsyStep
	{
		None = 0,            // Não é receita de Lua Psicodélica
		LoadPowders = 1,     // Estação 1: Preparar e despejar os 3 pós secos na bandeja lunar
		SealAndIgnite = 2,   // Estação 1: Selar a cúpula astrolábica de cristal e acender o queimador seco
		TunePrisms = 3,      // Estação 1 (Fase I): Sintonizar os 3 prismas lunares + aliviar pressão
		DualFusion = 4,      // Estação 1 (Fase II): Equilibrar as 2 válvulas opostas (Carmesim x Lunar)
		EclipseCycle = 5,    // Estação 1 (Fase III): Capturar os 3 pulsos cronometrados do Ciclo Lunar
		Condense = 6,        // Estação 1: Condensação do extrato no frasco intermediário
		CentrifugeLoad = 7,  // Estação 2: Transferir extrato sublimado para a Centrífuga Alquímica
		CentrifugeSpin = 8,  // Estação 2: Girar manivela para separar cinzas de vampiro (RPM ideal)
		CentrifugeBrake = 9, // Estação 2: Acionar freio suavemente até parar sem remisturar
		VacuumLoad = 10,     // Estação 3: Transferir extrato purificado para o Frasco Cristalizado na Bomba de Vácuo
		VacuumPump = 11,     // Estação 3: Bombear pistão rítmico mantendo Vácuo Puro sem implodir
		Done = 12            // Pronto para arrolhar o Frasco Cristalizado final
	};

	struct BrewSpec
	{
		int  tier = 1;            // 1..5 (T3, T4, T5 mais difíceis)
		bool stabilize = false;   // Pós-poção: domar reação instável
		bool purify = false;      // Pós-poção: redestilação lenta em fogo baixo
		bool concentrate = false; // Pós-poção: reagente extra + redução térmica
		bool psychedelic = false; // Fórmula exclusiva a seco: Câmara de Sublimação Lunar (Lua Psicodélica)
		int  baseCount = 0;       // Quantidade de ingredientes base (0 = todos são base; < count = último é reagente extra)
	};

	// ------------------------------------------------------------------ the scoring
	struct Line
	{
		const char* label = "";    // "The grind"
		const char* verdict = "";  // "Fine and even"
		double      score = 0.0;   // 0..1
	};

	struct Result
	{
		Rank   rank = Rank::Failed;
		double quality = 0.0;  // 0..1, the weighted lines
		double bonus = 0.0;    // on the game's potion, the rank's step (0.1: 10% stronger, -0.05: 5% weaker)
		Line   lines[10]{};
		int    count = 0;
	};

	// How a stretch went in the heat: the share of the time the flask sat in the window.
	struct HeatLog
	{
		double lo = 0.45, hi = 0.75;
		double time = 0.0, inZone = 0.0, hot = 0.0, cold = 0.0;
		void   Add(double a_temp, double a_dt);
		double Score() const;
		const char* Verdict() const;
	};

	// ------------------------------------------------------------------ an ingredient
	// Hardness 0 (a petal) .. 1 (a bone, a crystal) decides how fine it wants grinding, how slowly it grinds, and how
	// long it takes to go into the water. The plugin works it out from the ingredient (Hardness() in the plugin).
	struct Reagent
	{
		static constexpr double kDose = 1.0;  // one measured dose

		double hardness = 0.5;
		bool   grind = true;      // ground in the mortar (false: a liquid, or a powder already: straight into a dish)
		bool   paste = false;     // crushed to a paste, not a powder (garlic): its fineness is how smooth
		bool   chop = false;      // chopped with a knife on the board, not ground (a mushroom, a heart): its fineness is how small
		double ground = 0.0;      // 0 whole .. 1 dust
		double dosed = 0.0;       // how much has gone into the flask (kDose is right)
		int    order = -1;        // when it went in (0 first), -1 not yet
		double dissolved = 0.0;   // 0 .. 1, gone into the water
		bool   early = false;     // went in before the one before it had dissolved
		bool   cold = false;      // went in before the water was warm

		double Target() const { return 0.3 + 0.6 * hardness; }  // the fineness it wants
		bool   Paste(double a_tol = 0.06) const { return ground > Target() + a_tol * 2.0; }
		// A turn of the pestle round the bowl: this far (units) at this pressure (0..1)
		void   Grind(double a_travel, double a_pressure);
		void   Chop();  // a stroke of the knife through it (harder things take more)
		double ChopLimit() const { return Target() * 0.55; }  // as fine as chopping gets it (then it's mashed to a paste)
		double GrindScore(double a_tol = 0.06) const;
		double DoseScore() const;
		const char* GrindVerdict(double a_tol = 0.06) const;
	};

	// ------------------------------------------------------------------ the brazier
	// Charcoal in an iron pan under the flask. Lumps go in cold and catch from the ones burning (a few seconds each,
	// quicker with air); burning ones slowly burn away. The bellows blow air in: the coals flare, then settle. How
	// much of the coals' heat reaches the flask goes by how high the pan is wound up its post.
	class Brazier
	{
	public:
		static constexpr int kMaxCoals = 6;
		static constexpr int kNotches = 8;  // the post's notches: 0 at the bottom .. kNotches - 1 right under the flask

		bool   AddCoal();  // false: the pan's full
		bool   Light();    // false: nothing in it to light
		void   Pump();     // a breath of the bellows
		void   SetNotch(int a_notch);
		int    Notch() const { return _notch; }
		double Height() const { return _height; }  // 0 .. 1, eased toward the notch
		void   Step(double a_dt);

		bool   Lit() const { return _lit; }
		int    Coals() const;                       // lumps in the pan
		double Burning() const { return _burning; } // coals' worth alight
		double Fresh() const { return _fresh; }     // coals' worth not yet caught
		double Glow() const { return _glow; }       // 0 .. ~1.4
		double Air() const { return _air; }         // 0 .. 1, the last pumps
		double Flame() const;                       // the heat reaching the flask: 0 .. ~1.2 (as the burner's flame)

	private:
		double _fresh = 0.0, _burning = 0.0, _glow = 0.0, _air = 0.0, _height = 0.5;
		int    _notch = 4;
		bool   _lit = false;
	};

	// ------------------------------------------------------------------ the burner (the tests' plain heat source)
	// An oil lamp under the flask with a knob for its wick: the flame follows the knob in a second or two, the flask
	// follows the flame slowly.
	class Burner
	{
	public:
		void   SetWick(double a_wick) { _wick = m::Clamp(a_wick, 0.0, 1.0); }
		double Wick() const { return _wick; }
		void   Step(double a_dt);
		double Flame() const { return _flame; }  // 0 (out) .. 1 (full)

	private:
		double _wick = 0.0, _flame = 0.0;
	};

	// ------------------------------------------------------------------ the flask and the alembic
	class Flask
	{
	public:
		static constexpr int kMax = 4;

		// The distillate, as a share of all there is: heads, then the heart, then the tails
		static constexpr double kHeads = 0.12, kTails = 0.80;

		// The water's temperature (0 cold .. 1 a hard boil) and what it means
		static constexpr double kSimmerLo = 0.45, kSimmerHi = 0.75;  // steeping
		static constexpr double kDistil = 0.78;                      // drops come off the alembic above this
		static constexpr double kScorch = 0.96;                      // and above this it's too hot: the cut smears

		// a_grind: which of them are ground (null: all of them)
		Flask(const double* a_hardness, int a_count, const bool* a_grind = nullptr, const BrewSpec& a_spec = {});

		const BrewSpec& Spec() const { return _spec; }
		int    BaseCount() const { return _baseCount; }
		int    ReagentIndex() const { return _reagentIdx; }  // -1 se não há reagente extra de concentração
		RefineStage Stage() const { return _stage; }
		bool   InRefinement() const { return _stage == RefineStage::Stabilize || _stage == RefineStage::Purify || _stage == RefineStage::Concentrate; }
		bool   HasAnyRefinement() const { return _spec.stabilize || _spec.purify || _spec.concentrate; }
		RefineStage TakeStageTransition();  // retorna RefineStage::None se não houve transição neste frame

		double SimmerLo() const { return _simmerLo; }
		double SimmerHi() const { return _simmerHi; }
		double DistilTemp() const { return _distilTemp; }
		double ScorchTemp() const { return _scorchTemp; }
		double GrindTol() const { return _grindTol; }
		double Heads() const { return _stage == RefineStage::Purify ? _purifyHeads : _heads; }
		double Tails() const { return _stage == RefineStage::Purify ? _purifyTails : _tails; }
		double StabLo() const { return _stabLo; }
		double StabHi() const { return _stabHi; }
		double PurifyDistilLo() const { return _purifyDistilLo; }
		double PurifyMaxTemp() const { return _purifyMaxTemp; }
		double ReduceLo() const { return _reduceLo; }
		double ReduceHi() const { return _reduceHi; }

		double StabilizeProgress() const { return _stabProgress; }
		double PurifyProgress() const { return _stage == RefineStage::Purify ? _run : (_purifyDone ? 1.0 : 0.0); }
		bool   ConcentrateReagentIn() const;
		double ConcentrateProgress() const { return _concProgress; }
		bool   BaseDistilDone() const { return _baseDone; }

		// Estação dedicada de Concentração (cadinho evaporador + lamparina + bastão de vidro)
		static constexpr int kLampNotches = 8;
		ConcStep ConcentrateStep() const { return _concStep; }
		bool   PourBaseToEvap(double a_amount);
		bool   PourReagentToEvap(int a_i, double a_amount);
		void   LightLamp() { _lampLit = true; }
		bool   LampLit() const { return _lampLit; }
		void   SetLampNotch(int a_notch);
		int    LampNotch() const { return _lampNotch; }
		double LampFlame() const { return _lampFlame; }
		void   Stir(double a_travel, double a_dt);
		bool   PourEvapToVial(double a_amount);

		double ConcBaseIn() const { return _concBaseIn; }
		double ConcPouredBack() const { return _concPouredBack; }
		double ConcTemp() const { return _concTemp; }
		double StirSpeed() const { return _stirSpeed; }
		double StirLo() const { return _stirLo; }
		double StirHi() const { return _stirHi; }
		double ConcCrust() const { return _concCrust; }
		double ConcFoam() const { return _concFoam; }
		double EvapLiquidLevel() const;
		double VialVisualFill() const;

		// Estação dedicada de Estabilizar (Banho de Gelo + Suporte Deslizante + Pipeta Catalisadora)
		StabStep StabilizeStep() const { return _stabStep; }
		bool   PourBaseToReact(double a_amount);
		void   SetStabDepth(double a_depth);
		double StabDepth() const { return _stabDepth; }
		bool   AddCatalystDrop();
		bool   PourReactToVial(double a_amount);
		double StabLevel() const { return _stabLevel; }
		double StabBaseIn() const { return _stabBaseIn; }
		double StabPouredBack() const { return _stabPouredBack; }
		double ReactLiquidLevel() const;
		double StabShock() const { return _stabShock; }
		double StabFreeze() const { return _stabFreeze; }

		// Estação dedicada de Purificar (Torre de Filtragem + Carvão Ativado + Torneira)
		static constexpr int kValveNotches = 8;
		PurifyStep PurifyStepState() const { return _purifyStep; }
		bool   AddFilterScoop(double a_amount);
		bool   PourBaseToFunnel(double a_amount);
		void   SetFilterValve(int a_notch);
		int    FilterValve() const { return _filterValve; }
		bool   TapFilter();
		double FilterBed() const { return _filterBed; }
		double PurifyBaseIn() const { return _purifyBaseIn; }
		double FilterClog() const { return _filterClog; }
		double FilterMaxValve() const { return _purifyMaxValve; }
		double FilterFlow() const { return _filterFlow; }
		double FunnelLiquidLevel() const;
		bool   FilterTooFast() const;

		// Estação exclusiva da Lua Psicodélica (Sublimação a seco + 3 Prismas Lunares + Efeito Psicodélico)
		bool    IsPsychedelic() const { return _spec.psychedelic; }
		PsyStep PsychedelicStep() const { return _psyStep; }
		bool    PourToTray(int a_i, double a_amount);
		void    SetDomeClosed(bool a_closed);
		bool    DomeClosed() const { return _domeClosed; }
		bool    IgniteDryBurner();
		bool    DryBurnerLit() const { return _dryLit; }
		void    SetPrism(int a_idx, double a_val);
		double  PrismVal(int a_idx) const { return (a_idx >= 0 && a_idx < 3) ? _prismVal[a_idx] : 0.5; }
		double  PrismTarget(int a_idx) const { return (a_idx >= 0 && a_idx < 3) ? _prismTarget[a_idx] : 0.5; }
		bool    PrismAligned(int a_idx) const;
		int     PrismsAlignedCount() const;
		bool    VentPressure();
		double  PsyResonance() const { return _psyResonance; }
		double  PsyPressure() const { return _psyPressure; }
		double  PsyHaze() const { return _psyHaze; }
		double  PsyCondense() const { return _psyCondense; }
		double  PsyTrayFill() const;
		// Fase II: Fusão Dual Carmesim x Lunar
		void    SetDualValve(int a_side, double a_val);
		double  DualValve(int a_side) const { return (a_side == 0 || a_side == 1) ? _dualValve[a_side] : 0.5; }
		double  DualBalance() const { return _dualBalance; }
		double  DualProgress() const { return _dualProgress; }
		double  DualBurn() const { return _dualBurn; }
		// Fase III: Pulsos do Ciclo Lunar (Crescente -> Cheia -> Eclipse)
		bool    TriggerEclipsePulse(bool& a_hit);
		double  EclipsePhase() const { return _eclipsePhase; }
		double  EclipseWinLo() const;
		double  EclipseWinHi() const;
		bool    EclipseInWindow() const { return _eclipsePhase >= EclipseWinLo() && _eclipsePhase <= EclipseWinHi(); }
		int     EclipseHits() const { return _eclipseHits; }
		int     EclipseMisses() const { return _eclipseMisses; }
		// Estação 2: Centrífuga Alquímica de Manivela & Freio (transferência manual nos 2 tubos + volante de alta inércia)
		bool    LoadCentrifuge();
		bool    PourSublimToCentVial(int a_vial, double a_amount);
		double  CentVialFill(int a_vial) const { return (a_vial == 0 || a_vial == 1) ? _centVialFill[a_vial] : 0.0; }
		double  SublimFlaskFill() const;
		void    CrankCentrifuge(double a_travel, double a_dt);
		void    SetCentrifugeBrake(double a_brake);
		double  CentRpm() const { return _centRpm; }
		double  CentAngle() const { return _centAngle; }
		double  CentProgress() const { return _centProgress; }
		double  CentBrake() const { return _centBrake; }
		double  CentJolt() const { return _centJolt; }
		double  CentBrakeWaste() const { return _centBrakeWaste; }
		// Estação 3: Aparato Alquímico de Vácuo (despejar as 2 ampolas + bombear + válvula de sangria contra surtos)
		bool    LoadVacuum();
		bool    PourCentVialToVacuum(int a_vial, double a_amount);
		double  CentVialPoured(int a_vial) const { return (a_vial == 0 || a_vial == 1) ? _centVialPoured[a_vial] : 0.0; }
		double  VacFlaskFill() const;
		bool    PumpVacuum();
		bool    BleedVacuum();
		double  VacLevel() const { return _vacLevel; }
		double  VacProgress() const { return _vacProgress; }
		double  VacImplode() const { return _vacImplode; }
		double  VacOxidize() const { return _vacOxidize; }
		double  VacSurge() const { return _vacSurge; }
		bool    VacSurgeImplode() const { return _vacSurge > 0.12; }
		bool    VacSurgeDrop() const { return _vacSurge < -0.12; }

		int      Count() const { return _n; }
		Reagent& At(int a_i) { return _r[a_i]; }
		const Reagent& At(int a_i) const { return _r[a_i]; }

		// Pour from the i-th dish: this much (doses). False with the alembic's head on (it's sealed).
		bool   Pour(int a_i, double a_amount);
		// The alembic's head seated on the neck (true) or lifted off. Lifting it off stops the distilling.
		void   SetHead(bool a_on) { _head = a_on; if (!a_on) _distilling = false; }
		bool   HeadOn() const { return _head; }
		bool   Distilling() const { return _distilling; }
		bool   AllIn() const;

		// The vial under the spout (true) or the slop dish (false)
		void   SetVial(bool a_under) { _vial = a_under; }
		bool   VialUnder() const { return _vial; }

		void   Step(double a_dt, double a_flame);

		double Temp() const { return _temp; }
		bool   Bubbling() const { return _temp > _simmerLo - 0.03; }
		bool   Boiling() const { return _temp > (_stage == RefineStage::Purify ? _purifyDistilLo : _distilTemp); }
		double Steeped() const { return _steep; }     // 0 .. 1
		int    ActiveDissolvingIndex() const;        // índice base atualmente dissolvendo (< 0.85), ou -1 se pronto
		double Run() const { return _run; }           // 0 .. 1 of the active distillation run
		bool   Dripping() const { return _dripRate > 0.0 && _run < 1.0; }
		double DripRate() const { return _dripRate; }  // share of the whole per second
		// How cloudy the drop coming off right now is: 1 heads/tails at their worst .. 0 clear
		double Cloudiness() const;
		bool   Done() const { return _spec.psychedelic ? (_psyStep == PsyStep::Done) : (_stage == RefineStage::Complete || (!HasAnyRefinement() && _run >= 1.0)); }
		bool   CanFinish() const { return _spec.psychedelic ? (_psyStep == PsyStep::Done) : (HasAnyRefinement() ? (_stage == RefineStage::Complete) : (_run > 0.0 || _run >= 1.0)); }
		double InVial() const { return _vHeads + _vHeart + _vTails + _vSmeared; }  // (the smeared heart too: it came over)
		double HeartInVial() const { return _vHeart; }
		double CutInVial() const { return _vHeads + _vTails + _vSmeared * 0.4; }  // (what clouds it)

		// Drops since the last call (for sounds and the splashes): how many fell, and how many of them into the vial
		int    TakeDrops(int& a_intoVial);

		Result Score(double a_maxBonus = kMaxBonus, double a_failedPenalty = kFailedPenalty) const;

	private:
		void   AdvanceRefineStage();
		double ComputeCurrentCut(double a_heads, double a_tails, double a_dirtyWeight, const char*& a_why) const;

		BrewSpec    _spec{};
		RefineStage _stage = RefineStage::None;
		RefineStage _pendingTransition = RefineStage::None;
		bool        _baseDone = false;
		bool        _stabDone = false;
		bool        _purifyDone = false;
		bool        _concDone = false;

		double  _simmerLo = kSimmerLo, _simmerHi = kSimmerHi;
		double  _distilTemp = kDistil, _scorchTemp = kScorch;
		double  _grindTol = 0.06;
		double  _heads = kHeads, _tails = kTails;
		double  _stabLo = 0.48, _stabHi = 0.66;
		double  _purifyDistilLo = 0.62, _purifyMaxTemp = 0.82;
		double  _purifyHeads = 0.18, _purifyTails = 0.78;
		double  _reduceLo = 0.74, _reduceHi = 0.90;
		double  _steepDuration = 14.0;
		double  _failThreshold = 0.20, _masterThreshold = 0.90;

		Reagent _r[kMax]{};
		int     _n = 0, _baseCount = 0, _reagentIdx = -1, _added = 0;
		double  _temp = 0.1;
		double  _thermalClock = 0.0;
		double  _steep = 0.0;
		double  _refineClock = 0.0;
		StabStep _stabStep = StabStep::None;
		double  _stabProgress = 0.0, _stabScorch = 0.0;
		double  _stabBaseIn = 0.0, _stabPouredBack = 0.0;
		double  _stabDepth = 0.0;   // 0 erguido .. 1 mergulhado no banho de gelo
		double  _stabLevel = 0.55;  // 0 congelando .. 0.5 calmo .. 1 pico volátil
		double  _stabShock = 0.0, _stabFreeze = 0.0, _catalystCd = 0.0, _catalystDamp = 0.0;

		PurifyStep _purifyStep = PurifyStep::None;
		double  _purifyScore = 0.0, _purifyOverheat = 0.0;
		double  _filterBed = 0.0, _purifyBaseIn = 0.0;
		int     _filterValve = 0;
		double  _purifyMaxValve = 0.55;
		double  _filterClog = 0.0, _filterFlow = 0.0;
		double  _purifyImpurity = 0.0, _purifyCleanDrop = 0.0, _purifyTotalDrop = 0.0, _tapCd = 0.0;
		ConcStep _concStep = ConcStep::None;
		bool    _lampLit = false;
		int     _lampNotch = 3;
		double  _lampFlame = 0.0;
		double  _concTemp = 0.1;
		double  _concBaseIn = 0.0;
		double  _concPouredBack = 0.0;
		double  _concProgress = 0.0, _concScorch = 0.0;
		double  _stirSpeed = 0.0, _stirLo = 6.0, _stirHi = 26.0;
		double  _stirTime = 0.0, _stirInZone = 0.0, _concOverStir = 0.0;
		double  _concCrust = 0.0, _concFoam = 0.0;
		double  _baseCut = 0.0;
		const char* _baseCutWhy = "Nothing ran into the vial";
		bool    _distilling = false, _vial = false, _head = false;
		double  _run = 0.0, _dripRate = 0.0, _drip = 0.0;
		int     _drops = 0, _dropsVial = 0;
		double  _vHeads = 0.0, _vHeart = 0.0, _vTails = 0.0, _vSmeared = 0.0;
		double  _scorch = 0.0;
		HeatLog _heat{ kSimmerLo, kSimmerHi };
		HeatLog _stabHeat{ 0.48, 0.66 };
		HeatLog _concHeat{ 0.74, 0.90 };
		// Estado da Câmara de Sublimação Lunar (Lua Psicodélica)
		PsyStep _psyStep = PsyStep::None;
		bool    _domeClosed = false;
		bool    _dryLit = false;
		double  _prismVal[3]{ 0.18, 0.82, 0.22 };
		double  _prismBase[3]{ 0.72, 0.32, 0.78 };
		double  _prismTarget[3]{ 0.72, 0.32, 0.78 };
		double  _psyClock = 0.0;
		double  _psyResonance = 0.0;
		double  _psyPressure = 0.0;
		double  _psyOverpressure = 0.0;
		double  _psyHaze = 0.0;
		double  _psyCondense = 0.0;
		double  _psyVentCd = 0.0;
		double  _psyTuneTime = 0.0;
		double  _psySyncTime = 0.0;
		// Fase II: Fusão Dual Carmesim (0) x Lunar (1)
		double  _dualValve[2]{ 0.5, 0.5 };
		double  _dualBalance = 0.5;
		double  _dualProgress = 0.0;
		double  _dualTime = 0.0;
		double  _dualInZone = 0.0;
		double  _dualBurn = 0.0;
		// Fase III: 3 Pulsos do Ciclo Lunar (Crescente -> Lua Cheia -> Eclipse Total)
		double  _eclipsePhase = 0.0;
		double  _eclipseDir = 1.0;
		double  _eclipseCd = 0.0;
		int     _eclipseHits = 0;
		int     _eclipseMisses = 0;
		// Estação 2: Centrífuga Alquímica (Manivela & Freio + 2 tubos individuais)
		double  _centVialFill[2]{ 0.0, 0.0 };
		double  _centRpm = 0.0;        // 0 .. 1.1 (ideal 0.45..0.78)
		double  _centAngle = 0.0;
		double  _centProgress = 0.0;   // 0 .. 1 separação concluída
		double  _centBrake = 0.0;      // 0 .. 1 alavanca de freio
		double  _centSpinTime = 0.0;
		double  _centInZone = 0.0;
		double  _centOverspeed = 0.0;
		double  _centJolt = 0.0;       // tranco por frear brusco demais
		double  _centBrakeWaste = 0.0; // vibração prolongada por não puxar o freio!
		// Estação 3: Aparato Alquímico de Vácuo (2 ampolas + Pistão + Válvula de Sangria + Surtos)
		double  _centVialPoured[2]{ 0.0, 0.0 };
		double  _vacLevel = 0.0;       // 0 .. 1 (ideal 0.52..0.76)
		double  _vacProgress = 0.0;    // 0 .. 1 cristalização sob vácuo
		double  _vacPumpCd = 0.0;
		double  _vacBleedCd = 0.0;
		double  _vacSurge = 0.0;       // >0 surto de implosão (abrir sangria!), <0 queda súbita (bombear!)
		double  _vacSurgeTimer = 3.0;
		int     _vacSurgeIdx = 0;
		double  _vacTime = 0.0;
		double  _vacInZone = 0.0;
		double  _vacOxidize = 0.0;
		double  _vacImplode = 0.0;
	};

	// Puts the weighted lines together into a quality, a rank and its bonus. How far the quality goes from 0.3 (nothing
	// earned) to 0.95 (flawless) decides the rank. a_key is the line that says whether there's a potion worth the name
	// at all: the rank can't go past that line's own score.
	Result Grade(const Line* a_lines, const double* a_weights, int a_count, int a_key, double a_maxBonus, double a_failedPenalty,
		double a_failThreshold = 0.20, double a_masterThreshold = 0.90);
}
