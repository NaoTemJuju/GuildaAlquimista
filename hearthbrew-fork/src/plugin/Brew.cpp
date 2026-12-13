// Hearthbrew - brew potions by hand in Skyrim Special Edition.
// Copyright (C) 2026 evodube. GPL-3.0 (LICENSE.txt).
#include "SteamOverlay.h"
#include "Brew.h"

#include "Audio.h"
#include "Config.h"
#include "Kit.h"
#include "Lang.h"
#include "Overlay.h"
#include "Potions.h"
#include "Scene.h"
#include "Ui.h"

#include "../sim/Lab.h"

namespace Brew
{
	namespace
	{
		using hb::Quat;
		using hb::Vec3;
		namespace L = hb::layout;
		using namespace Ui;

		constexpr double kPi = 3.14159265358979;
		constexpr double kCarryZ = 7.0;      // how high things are carried
		constexpr double kDishFull = 1.5;    // a dish holds this many doses of its powder
		constexpr double kPourRate = 0.55;   // doses a second, tipped over the flask
		constexpr double kVialLift = 0.7;    // the vial stands this far up off the bench (about a centimetre)
		constexpr double kPourZ = L::kNeckTop + 3.0;  // a dish is carried this high, to pour into the neck

		// ---------------------------------------------------------------- small helpers
		double Clamp(double v, double a, double b) { return v < a ? a : v > b ? b : v; }
		double Smooth(double t)
		{
			t = Clamp(t, 0.0, 1.0);
			return t * t * (3.0 - 2.0 * t);
		}
		float Rand01() { return static_cast<float>(std::rand()) / static_cast<float>(RAND_MAX); }
		float Hash(int a_k, int a_salt = 0)
		{
			unsigned h = static_cast<unsigned>(a_k) * 0x9E3779B1u + static_cast<unsigned>(a_salt) * 0x85EBCA77u;
			h ^= h >> 15;
			h *= 0x2C1B3C6Du;
			h ^= h >> 12;
			return (h & 0xFFFFFF) / 16777216.0f;
		}
		Quat RotX(double a) { return Quat::FromAxisAngle({ 1, 0, 0 }, a); }
		Quat RotY(double a) { return Quat::FromAxisAngle({ 0, 1, 0 }, a); }
		Quat RotZ(double a) { return Quat::FromAxisAngle({ 0, 0, 1 }, a); }

		// The rotation taking a to b (both unit)
		Quat FromTo(const Vec3& a_a, const Vec3& a_b)
		{
			const Vec3   a = a_a.Normalized(), b = a_b.Normalized();
			const double d = a.Dot(b);
			if (d > 0.99999) {
				return {};
			}
			if (d < -0.99999) {
				const Vec3 ax = std::abs(a.x) < 0.9 ? Vec3{ 1, 0, 0 }.Cross(a) : Vec3{ 0, 1, 0 }.Cross(a);
				return Quat::FromAxisAngle(ax, kPi);
			}
			return Quat::FromAxisAngle(a.Cross(b), std::acos(Clamp(d, -1.0, 1.0)));
		}

		// A rotation from its matrix (rows)
		Quat FromRows(const double m[3][3])
		{
			Quat         q;
			const double tr = m[0][0] + m[1][1] + m[2][2];
			if (tr > 0) {
				const double s = std::sqrt(tr + 1.0) * 2;
				q = { 0.25 * s, (m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s };
			} else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
				const double s = std::sqrt(1.0 + m[0][0] - m[1][1] - m[2][2]) * 2;
				q = { (m[2][1] - m[1][2]) / s, 0.25 * s, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s };
			} else if (m[1][1] > m[2][2]) {
				const double s = std::sqrt(1.0 + m[1][1] - m[0][0] - m[2][2]) * 2;
				q = { (m[0][2] - m[2][0]) / s, (m[0][1] + m[1][0]) / s, 0.25 * s, (m[1][2] + m[2][1]) / s };
			} else {
				const double s = std::sqrt(1.0 + m[2][2] - m[0][0] - m[1][1]) * 2;
				q = { (m[1][0] - m[0][1]) / s, (m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, 0.25 * s };
			}
			q.Normalize();
			return q;
		}

		// ---------------------------------------------------------------- state
		enum class Phase
		{
			Idle,
			Ask,      // Quick Brew or Brew by Hand
			Brewing,
			Result
		};

		enum class Hold
		{
			None,
			Ingredient,  // carried from the rack to the mortar
			Pestle,      // grinding
			Mortar,      // carried to a dish, to tip the powder out
			Knife,       // chopping on the board
			Board,       // the cutting board, carried to the paste mortar to tip what's chopped in
			Mash,        // the paste mortar's pestle, mashing what's chopped to a paste
			Paster,      // the paste mortar, carried to a dish to scrape the paste in
			Dish,        // carried over the flask, pouring
			Coal,        // a lump of charcoal, carried from the dish to the brazier's pan
			Taper,       // the taper: lit at the candle, carried to the coals
			Pan,         // the brazier's pan, wound up or down its post by its handle
			Bellows,     // pumping the bellows
			Vial,        // slid under the spout or away
			Squeeze,     // (unused)
			Muddle,      // the green mortar's pestle, crushing berries
			Juicer,      // the green mortar, carried to a dish to tip the juice in
			Cork,        // carried to the vial's mouth to stopper it
			Stopper,     // the flask's stopper, carried up to its mouth to seal it (or taken out)
			LampKnob,    // rosca de latão da lamparina a óleo (estação de Concentração)
			StirRod,     // bastão de vidro agitando dentro do cadinho de cobre
			EvapDish,    // cadinho evaporador de cobre carregado pela alça até o frasco
			ReactCradle, // berço deslizante sobre o banho de gelo (estação de Estabilizar)
			ReactPour,   // frasco de reação levado ao frasco final para devolver a poção estabilizada
			Dropper,     // pipeta catalisadora (estação de Estabilizar)
			BrassScoop,  // colherinha de latão para carvão ativado (estação de Purificar)
			FilterValve, // torneira borboleta da torre de filtragem (estação de Purificar)
			SublimDome,  // redoma de cristal da Câmara de Sublimação Lunar (Lua Psicodélica)
			PrismDial,   // um dos 3 seletores prismáticos lunares (Lua Psicodélica)
			DualValve,   // uma das 2 válvulas duais (Carmesim / Lunar) da Lua Psicodélica
			SublimFlask, // frasco intermediário da Estação 1 levado para encher os 2 tubos da Centrífuga
			CentCrank,   // manivela da Centrífuga Alquímica (Estação 2 da Lua Psicodélica)
			CentBrake,   // alavanca de freio da Centrífuga Alquímica (Estação 2 da Lua Psicodélica)
			CentVial     // uma das 2 ampolas da Centrífuga levada ao Frasco Cristalizado da Estação 3
		};

		struct Ing
		{
			std::string         name, model;
			RE::TESBoundObject* form = nullptr;
			Scene::Id           whole = -1;   // its own mesh
			Scene::Id           powder = -1;  // its powder (in the mortar, then in its dish)
			Scene::Id           pool = -1;    // a liquid's pool, in its dish
			double              hardness = 0.5;  // 0 a petal .. 1 a gem
			Scene::Id           chunks[6]{ -1, -1, -1, -1, -1, -1 };  // a hard one's small chunks, not yet ground, in its powder
			Scene::Id           standIn = -1;  // shown in place of its own mesh, if none ever shows
			double              waited = 0.0;  // how long the mesh being tried has taken to show
			std::vector<std::string> meshes;   // the meshes to try, best first (Kit::IngredientMeshes)
			int                 tried = 0;     // the one being tried
			bool                kept = false;  // it showed (and was kept in the INI)
			bool                relaxed = false;  // the mesh being tried has been tried with the renderer's rules relaxed
			// an egg: cracked on its dish's rim into two halves of shell (its own mesh, each cut at the middle), the
			// yolk and white dropping in
			bool                egg = false;
			bool                paste = false;  // crushed to a paste (garlic)
			bool                bulb = false;   // a head broken into its cloves at the first knocks (garlic)
			Scene::Id           cloves = -1;
			Scene::Id           contents = -1;  // a ready bowl's contents, drawn apart from its bowl (they go as it's poured)
			bool                ready = false;  // it comes in a bowl of its own (bone meal): set out as its dish, ready to pour
			double              crackT = -1.0;  // time since it was cracked (-1: not yet)
			Scene::Id           shellA = -1, shellB = -1, yolk = -1, white = -1;
			// chopped: its pieces (each its own mesh, cut between two of the knife's strokes) and where the strokes fell,
			// along it from its middle
			std::vector<Scene::Id> bits, cores;  // (each piece's solid inside, its cut faces drawn: Hearthcooking's)
			std::vector<double>    cuts;
			int                    chops = 0;
			// what's inside it, by the kind of egg: a bird's yolk and white; a spider's or a chaurus's goo (in its own
			// shell's texture, tinted)
			float               yolkCol[3]{ 1.0f, 0.62f, 0.08f };
			float               whiteCol[3]{ 0.97f, 0.95f, 0.86f };
			float               whiteAlpha = 0.6f;
			float               yolkSize = 0.62f;  // (0: none, all of it the one goo)
			bool                eggSkin = false;   // its insides wear its shell's own texture
			Potions::Prep       prep = Potions::Prep::Grind;
			float               colour[3]{ 0.8f, 0.6f, 0.25f };
			bool                powderKnown = false;
			float               dust[3]{ 0.86f, 0.82f, 0.72f };  // the colour it grinds to
			bool Grinds() const { return prep == Potions::Prep::Grind; }
			bool Chops() const { return prep == Potions::Prep::Chop; }
			bool Liquid() const { return prep == Potions::Prep::Liquid || prep == Potions::Prep::Juice; }  // (poured as a liquid)
			bool Juice() const { return prep == Potions::Prep::Juice; }
			double squeezed = 0.0;  // berries: how much of their juice is out (0..1)
			enum class At
			{
				Rack,
				Held,
				Mortar,
				Board,   // on the cutting board, being chopped
				Paster,  // in the paste mortar, being mashed
				Juicer,  // in the green mortar, being crushed
				Dish
			} at = At::Rack;
			int    dish = -1;
			double left = 0.0;  // doses still in its dish
		};

		void EggLook(Ing& a_in, const std::string& a_n);

		struct Props
		{
			Scene::Id juicer = -1, muddler = -1;
			Scene::Id board = -1, knife = -1;  // the cutting board and its knife (when anything's chopped)
			Scene::Id paster = -1, masher = -1;  // the paste mortar and its pestle
			// the game's distiller (its alchemy workbench's, without its table): the glass, burner, hose and stands; the
			// water in the flask (and the bulb); the distillate in the retort; the coals' glow in the burner. Our plinth
			// under it, the flask's stopper, the burner's air vent
			Scene::Id app = -1, appWater = -1, appDrip = -1, appGlow = -1, plinth = -1, stopper = -1, damper = -1;
			Scene::Id glassTeal = -1, glassGreen = -1, crate = -1, baseTop = -1, grate = -1, grateGlow = -1;  // (our fine glass in the game's coarse glass's place)
			Scene::Id table = -1, mortar = -1, pestle = -1, burner = -1, stand = -1, flask = -1, liquid = -1, alembic = -1,
					  slop = -1, vial = -1, vialCollar = -1, vialLiquid = -1, cork = -1, result = -1;
			// The vial as the very potion being brewed: its own mesh (whatever mod replaced it), twice - the empty
			// glass above the level, and the potion itself filled up to it
			Scene::Id potGlass = -1, potFill = -1;
			bool      vialPotion = false;
			bool      potCorked = false;  // its own cork was found (a part named for it): hidden; the finished potion has it
			int       potState = 0;       // 0 being measured, 1 its liquid drawn apart from its glass, 2 one piece (no liquid apart)
			std::string potModel;
			double    potLiqLo = 0.0, potLiqHi = 1.0;  // its liquid's bottom and top (its own space, z)
			float     potScale = 1.0f;    // as it was fitted (the finished potion stands at the same size)
			int vialLevel = 0;  // which of the vial's fill levels is showing (0: none)
			// the brazier: its pan and post, the coals in the pan (one per lump), the charcoal waiting in its dish and
			// the lump being carried; the bellows (three parts) and the taper. The candle is the "burner" (Kit's)
			Scene::Id pan = -1, post = -1, coalDish = -1, coalCarry = -1, taper = -1, bellowsBase = -1, bellowsTop = -1, bellowsLeather = -1;
			// Estação dedicada de Concentração (Fase 2)
			Scene::Id concStand = -1, spiritLamp = -1, lampKnob = -1, evapDish = -1, evapLiquid = -1, stirRod = -1;
			// Estação dedicada de Estabilizar (Banho de Gelo + Suporte Deslizante + Pipeta)
			Scene::Id coolingBath = -1, reactStand = -1, reactCradle = -1, reactLiquid = -1, catalystVial = -1, dropper = -1;
			// Estação dedicada de Purificar (Torre de Filtragem + Funil + Torneira + Carvão Ativado)
			Scene::Id filterTower = -1, filterFunnel = -1, filterValve = -1, filterBed = -1, funnelLiquid = -1, filterMediaBowl = -1, brassScoop = -1, scoopPowder = -1;
			// Estação exclusiva da Lua Psicodélica (Estação 1 Câmara + Estação 2 Centrífuga + Estação 3 Bomba de Vácuo)
			Scene::Id sublimBase = -1, sublimTray = -1, sublimDome = -1, sublimDomeGlass = -1, sublimPowders = -1, reliefValve = -1, crystalFlask = -1, crystalLiquid = -1;
			Scene::Id prismDials[3]{ -1, -1, -1 };
			Scene::Id dualValves[2]{ -1, -1 };
			Scene::Id centBase = -1, centRotor = -1, centCrank = -1, centBrake = -1;
			Scene::Id centVials[2]{ -1, -1 };
			Scene::Id centVialLiqs[2]{ -1, -1 };
			Scene::Id vacBase = -1, vacGlass = -1, vacCondGlass = -1, vacHandle = -1, vacValve = -1, vacNeedle = -1, vacFlask = -1, vacLiquid = -1;
			std::vector<Scene::Id> coals, coalHeap;
			bool coalsGame = false;  // the lumps are the game's own charcoal
			std::vector<Scene::Id> dishes;
			std::vector<bool>      readyDish;  // the dish is an ingredient that comes in its own bowl
			std::vector<std::pair<Scene::Id, int>> decor;
			std::array<bool, static_cast<int>(Kit::Role::Count)> game{};  // the game's own mesh (fitted), not ours
			bool pestleOurs = true;                                        // the pestle is ours (not split from the game's)
			bool splitting = false;                                        // the game's mortar being split into bowl and pestle
		};

		// Something of the game's, fitted into the space the lab gives it
		struct Fitting
		{
			Scene::Id id = -1;
			Kit::Role role = Kit::Role::Count;
			Vec3      at;
			Vec3      size;
			double    rotZ = 0;
			bool      stretch = false;
			double    scale = 0.0;  // uniform at this size (0: as big as fits)
		};

		struct Grain
		{
			Vec3   p, v;
			double life = 1.0, age = 0.0, floor = 0.05;
			float  col[4]{ 1, 1, 1, 1 };
			float  size = 0.12f;
			Render3D::Sprite::Kind kind = Render3D::Sprite::Kind::Grain;
			bool   gravity = true;
		};

		std::recursive_mutex g_mtx;
		Phase                g_phase = Phase::Idle;
		double               g_clock = 0.0;
		std::string          g_toast;
		double               g_toastAt = -10.0;
		bool                 g_help = false, g_confirm = false, g_soundBox = false;  // (g_soundBox: M's panel of sliders)

		Potions::Brew          g_brew;
		std::vector<Ing>       g_ings;
		std::unique_ptr<hb::Flask> g_flask;
		bool                   g_aetheriusActive = false;
		bool                   g_aetheriusSent = false;
		AetheriusBridge::Session g_aetheriusSession{};
		std::chrono::steady_clock::time_point g_aetheriusStartedAt{};
		hb::Brazier            g_brazier;
		// the fire: the taper (lit at the candle; how long its end has been in the candle's flame), the bellows' last
		// pump, a fire spell cast at the coals (when; -1 none), the notch the pan was grabbed at
		bool        g_taperLit = false;
		double      g_taperHeld = 0.0;
		double      g_pumpT = -10.0;
		double      g_castT = -10.0;
		bool        g_castLit = false;
		int         g_grabNotch = 0;
		RE::SpellItem* g_fireSpell = nullptr;  // the player's cheapest fire spell to light the coals with (none: the taper)
		float       g_fireCost = 0.0f;
		Props                  P;
		std::vector<Fitting>   g_fits;
		std::vector<Grain>     g_grains;

		// hands
		Hold   g_hold = Hold::None;
		int    g_held = -1;     // the ingredient or dish held
		Vec3   g_carry;         // where the held thing is
		int    g_inMortar = -1;  // the ingredient in the mortar
		int    g_onBoard = -1;   // the ingredient on the cutting board
		int    g_inPaster = -1;  // in the paste mortar
		bool   g_overPaster = false;  // the board's held over it
		Vec3   g_mashTip;        // its pestle's end
		double g_knifeX = 0.0;   // the knife over the board (along it)
		double g_lastCut = 1e9;  // (unused)
		double g_chopAt = -10.0; // when it last came down
		// the knife (Hearthcooking's): over the board it follows the mouse; a click brings it down, the cut landing a
		// moment after
		bool   g_knifeOn = false, g_knifeCut = false;
		double g_knifeAnim = -1.0;
		double g_fallT = 10.0;   // since what was chopped was tipped into the paste mortar (falling in)
		constexpr double kBoardCarryZ = 9.0;  // the board's held this high: above the mortars, its right end over one
		constexpr double kChopLen = 4.4;  // what's chopped, laid along the board
		constexpr int    kMaxBits = 8;    // pieces drawn (more strokes mince them smaller)
		int    g_inJuicer = -1;  // the berries in the green mortar
		Vec3   g_muddleTip;      // the green mortar's pestle's end
		Vec3   g_pestleTip;
		double g_travel = 0.0;   // pestle travel since the last grinding sound
		double g_grabY = 0.0;
		double g_head = 0.0;     // the alembic's head: 0 lifted .. 1 seated (eased)
		bool   g_vialUnder = false;
		Vec3   g_vialAt{ L::kVialAsideX, L::kVialAsideY, kVialLift };
		double g_pourT = 0.0, g_tipT = 0.0;  // the held dish's tip (0..1, eased), the mortar's
		double g_pourSound = 0.0;
		double g_corkIn = -1.0;  // when the cork went into the vial (-1: not yet)
		int    g_overDish = -1;  // the dish the carried mortar is over
		bool   g_overFlask = false;
		// Estação dedicada de Concentração (mãos e animações)
		Vec3   g_stirTip{ L::kConcX, L::kConcY, L::kConcStandH + L::kEvapFloor + 0.35 };
		double g_stirAngle = 0.0;
		double g_stirSoundT = 0.0;
		double g_sizzleSoundT = 0.0;
		int    g_grabLampNotch = 3;
		double g_vialPourT = 0.0;
		double g_evapPourT = 0.0;
		bool   g_overEvap = false;
		bool   g_overVial = false;
		bool   g_concReadyPing = false;
		// Estação dedicada de Estabilizar (Banho de Gelo + Pipeta)
		double g_grabDepth = 0.0;
		double g_reactPourT = 0.0;
		bool   g_overReact = false;
		bool   g_stabReadyPing = false;
		double g_iceVaporT = 0.0;
		double g_dissolveSmokeT = 0.0;
		// Estação dedicada de Purificar (Torre de Filtragem + Carvão + Torneira)
		bool   g_scoopFull = false;
		double g_scoopPourT = 0.0;
		int    g_grabValveNotch = 0;
		bool   g_overFunnel = false;
		double g_funnelShakeT = -10.0;
		bool   g_purifyVialDocked = false;
		// Estação exclusiva da Lua Psicodélica (Sublimação a seco + 3 Prismas + Névoa Psicodélica)
		double g_domeT = 0.0;
		int    g_heldPrism = -1;
		double g_grabPrismVal = 0.5;
		bool   g_overTray = false;
		double g_psyVentT = -10.0;
		double g_psySmokeT = 0.0;
		bool   g_psyCondPing = false;
		int    g_lastAligned = 0;
		int    g_heldDual = -1;
		double g_grabDualVal = 0.5;
		bool   g_dualReadyPing = false;
		bool   g_eclipseReadyPing = false;
		double g_eclipseFlashT = -10.0;
		bool   g_eclipseFlashHit = true;
		// Estações 2 (Centrífuga) e 3 (Aparato de Vácuo) da Lua Psicodélica
		double g_crankAngle = 0.0;
		double g_crankLastAng = 0.0;
		double g_crankDir = 0.0;
		double g_crankArc = 0.0;
		double g_crankSoundT = 0.0;
		double g_grabBrake = 0.0;
		int    g_overCentVial = -1;
		double g_sublimPourT = 0.0;
		int    g_heldCentVial = -1;
		bool   g_overVacFlask = false;
		double g_centVialPourT = 0.0;
		double g_vacPumpT = -10.0;
		double g_vacBleedT = -10.0;
		double g_vacGlassOpen = 0.0;
		float  g_psyFocusX = 0.5f, g_psyFocusY = 0.5f;
		bool   g_centLoadPing = false;
		bool   g_centBrakePing = false;
		bool   g_vacLoadPing = false;

		// the result
		hb::Result       g_result;
		RE::AlchemyItem* g_given = nullptr;
		std::string      g_givenName;
		double           g_servedAt = 0.0;
		bool             g_unranked = false;  // it couldn't be made into the ranked potion: the game's own was kept

		// UI -> lab
		enum class Act
		{
			ByHand,
			Quick,
			Abandon,
			AbandonYes,
			AbandonNo,
			Stopper,
			CastFire,
			Done,
			Help,
			Mute
		};
		std::vector<Act> g_acts;
		std::mutex       g_actMtx;
		void Post(Act a_act)
		{
			std::lock_guard lk(g_actMtx);
			g_acts.push_back(a_act);
		}

		void Toast(std::string a_text)
		{
			g_toast = std::move(a_text);
			g_toastAt = g_clock;
		}

		RE::GPtr<RE::CraftingMenu> Crafting()
		{
			auto* ui = RE::UI::GetSingleton();
			return ui ? ui->GetMenu<RE::CraftingMenu>() : RE::GPtr<RE::CraftingMenu>();
		}

		void ShowCrafting(bool a_show)
		{
			if (auto m = Crafting(); m && m->uiMovie) {
				m->uiMovie->SetVisible(a_show);
			}
		}

		// ---------------------------------------------------------------- where things are
		Vec3   MortarAt()
		{
			if (g_flask && g_flask->IsPsychedelic()) {
				return { -19.5, 4.5, 0.0 };
			}
			return { L::kMortarX, L::kMortarY, 0.0 };
		}
		Vec3   JuicerAt() { return { L::kJuicerX, L::kJuicerY, 0.0 }; }
		double JuicerK() { return L::kJuicerR / L::kMortarR; }                // the juicing mortar: ours, this much the size
		double JuicerFloor() { return (L::kMortarFloor + 0.2) * JuicerK(); }  // its floor, inside
		Vec3   BoardAt() { return { L::kBoardX, L::kBoardY, 0.0 }; }
		Vec3   KnifeRestAt() { return { L::kKnifeX, L::kKnifeY, 0.0 }; }
		// the board's left end: where it's picked up (Hearthcooking's), the knife over the rest of it
		Vec3   BoardHandleAt() { return { L::kBoardX - L::kBoardW * 0.5 + 0.8, L::kBoardY, L::kBoardH }; }
		Vec3   PasterAt() { return { L::kPasteX, L::kPasteY, 0.0 }; }
		double PasteFloor() { return (L::kMortarFloor + 0.25) * L::kPasteK; }
		Vec3   DishAt(int a_k)
		{
			if (g_flask && g_flask->IsPsychedelic()) {
				return { -4.2 + a_k * 5.6, -12.8, 0.0 };
			}
			return { L::kDishX0 + a_k * L::kDishStep, L::kDishY, 0.0 };
		}
		Vec3   RackAt(int a_k) { return { L::kRackX, L::kRackY0 + a_k * L::kRackStep, 0.0 }; }
		Vec3   MouthAt() { return { L::kFlaskX, L::kFlaskY, L::kNeckTop }; }
		Vec3   SpoutAt() { return { L::kSpoutX, L::kSpoutY, L::kSpoutZ - 0.4 }; }
		Vec3   VialUnderAt() { return { L::kSpoutX, L::kSpoutY, 0.0 }; }
		// the slop bowl: under the beak too, nudged out a little from the base (clear of it; the drips still land in it)
		Vec3   SlopAt()
		{
			const double dx = L::kSpoutX - L::kBaseX, dy = L::kSpoutY - L::kBaseY, d = std::hypot(dx, dy);
			return { L::kSpoutX + dx / d * 0.35, L::kSpoutY + dy / d * 0.35, 0.0 };
		}
		double PanZ() { return L::kPanLow + (L::kPanHigh - L::kPanLow) * g_brazier.Height(); }
		Vec3   PanAt() { return { L::kBurnerX, L::kBurnerY, PanZ() }; }
		Vec3   CoalTopAt() { return PanAt() + Vec3{ 0, 0, L::kCoalZ }; }
		// the burner's air vent: a brass slide riding along an outer arc on the front-right of its pot (always outside the mesh)
		constexpr double kGrateT = 0.08;     // the coals' grate: its thickness (the coals lie on its top, at PanAt)
		constexpr double kDamperRadius = 3.75;
		constexpr double kDamperAngleMin = 0.18;  // fogo mínimo (frente-centro, bem fora do queimador e à direita do fole)
		constexpr double kDamperAngleMax = 0.94;  // fogo máximo (frente-direita)
		double DamperAngle()
		{
			return kDamperAngleMin + (kDamperAngleMax - kDamperAngleMin) * g_brazier.Height();
		}
		Vec3   HandleAt()
		{
			const double a = DamperAngle();
			return { L::kBurnerX + std::sin(a) * kDamperRadius, L::kBurnerY - std::cos(a) * kDamperRadius, L::kDamperZ };
		}
		Vec3   CoalsAt() { return { L::kCoalsX, L::kCoalsY, 0.0 }; }
		Vec3   CandleAt()
		{
			if (g_flask && g_flask->IsPsychedelic()) {
				return { -16.5, -10.5, 0.0 };
			}
			return { L::kCandleX, L::kCandleY, 0.0 };
		}
		Vec3   CandleFlameAt();
		Vec3   CandleBox()
		{
			std::string m = Kit::Get(Kit::Role::Burner).path;
			std::transform(m.begin(), m.end(), m.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
			return { 0.0, 0.0, m.find("silvercandlestick") != std::string::npos ? L::kCandleStickH : L::kCandleH };
		}
		std::vector<Vec3> CandleFlames();  // every wick's flame (ours has two candles)
		Vec3   BellowsAt() { return { L::kBellowsX, L::kBellowsY, L::kBellowsZ }; }
		double BellowsYaw() { return std::atan2(L::kBurnerY - L::kBellowsY, L::kBurnerX - L::kBellowsX); }
		Vec3   BellowsBodyAt() { return BellowsAt() + RotZ(BellowsYaw()).Rotate(Vec3{ -3.6, 0, 0.5 }); }
		Vec3   TaperRestTip()
		{
			if (g_flask && g_flask->IsPsychedelic()) {
				return { -10.8, -11.8, 0.15 };
			}
			return { L::kTaperX + 4.8, L::kTaperY + 1.4, 0.15 };
		}
		constexpr double kTaperLen = 5.0;
		constexpr double kTaperGrip = 3.6;  // held this far back from its tip (the mouse at your fingers, the tip out ahead, in sight)
		Quat             TaperHeldQ() { return RotZ(1.25) * RotY(0.8); }  // held from the front, its end down toward what it's lighting
		double TaperZ();  // the carried taper's end: at the height of the candle's flame (where you'd light it)
		Vec3   ResultAt() { return { L::kVialAsideX, L::kVialAsideY, 0.0 }; }  // the finished potion: where the vial stands aside
		Vec3   CorkAt()
		{
			if (g_flask && g_flask->IsPsychedelic()) {
				return { L::kVacFlaskX + 3.2, L::kVacFlaskY - 2.6, 0.45 };
			}
			return { L::kVialAsideX + 3.2, L::kVialAsideY - 1.5, 0.45 };
		}
		// Estação dedicada de Concentração (centro da mesa)
		constexpr double kEvapRestYaw = 0.65;
		Vec3   ConcAt() { return { L::kConcX, L::kConcY, 0.0 }; }
		Vec3   EvapRestAt() { return { L::kConcX, L::kConcY, L::kConcStandH }; }
		Vec3   EvapHandleAt() { return EvapRestAt() + RotZ(kEvapRestYaw).Rotate(Vec3{ -5.4, 0.0, 2.35 }); }
		Vec3   LampWickAt() { return { L::kConcX, L::kConcY, L::kLampWickZ }; }
		Vec3   LampKnobAt() { return { L::kConcX + 1.80, L::kConcY - 1.25, 1.52 }; }
		Vec3   LampIgniteAt() { return { L::kConcX + 1.45, L::kConcY - 1.15, 2.05 }; }  // ao lado da rosca serrilhada
		Vec3   StirRodRestAt() { return { L::kConcX - 1.8, -6.5, 0.32 }; }  // deitado na madeira limpa entre o carvão e os pratos
		Vec3   StirRodMidAt() { return StirRodRestAt() + Vec3{ L::kStirRodLen * 0.5, 0.25, 0.25 }; }
		double EvapFloorZ() { return L::kConcStandH + L::kEvapFloor + 0.25; }
		Vec3   StirRodTop() { return g_stirTip + Vec3{ 0.22, -0.18, 1.0 }.Normalized() * L::kStirRodLen; }
		// Estação dedicada de Estabilizar (Banho de Gelo + Pipeta)
		double ReactBaseZ()
		{
			const double d = g_flask ? g_flask->StabDepth() : 0.0;
			return L::kReactZHigh + (L::kReactZLow - L::kReactZHigh) * d;
		}
		Vec3   ReactFlaskAt() { return { L::kConcX, L::kConcY, ReactBaseZ() }; }
		Vec3   ReactHandleAt() { return ReactFlaskAt() + Vec3{ -3.55, -1.0, 1.85 }; }
		Vec3   ReactMouthAt() { return ReactFlaskAt() + Vec3{ 0.0, 0.0, L::kReactMouthH }; }
		Vec3   CatalystVialAt() { return { L::kCatVialX, L::kCatVialY, 0.0 }; }
		Vec3   DropperRestAt() { return { L::kCatVialX + 2.1, L::kCatVialY - 0.2, 0.35 }; }
		Vec3   DropperMidAt() { return DropperRestAt() + Vec3{ 2.2, 0.1, 0.25 }; }
		// Estação dedicada de Purificar (Torre de Filtragem + Carvão + Torneira)
		Vec3   FilterTowerAt() { return { L::kConcX, L::kConcY, 0.0 }; }
		Vec3   FilterFunnelTopAt() { return { L::kConcX, L::kConcY, L::kFunnelTopZ }; }
		Vec3   FilterSpoutAt() { return { L::kConcX, L::kConcY, L::kFunnelSpoutZ }; }
		Vec3   FilterValveAt() { return { L::kConcX + 0.72, L::kConcY - 0.52, L::kValveZ }; }
		Vec3   FilterMediaBowlAt() { return { L::kMediaBowlX, L::kMediaBowlY, 0.0 }; }
		Vec3   BrassScoopRestAt() { return { L::kScoopX, L::kScoopY, 0.34 }; }
		Vec3   BrassScoopMidAt() { return BrassScoopRestAt() + Vec3{ 2.1, 0.0, 0.35 }; }
		Vec3   FilterDockVialAt() { return { L::kConcX, L::kConcY, 0.26 }; }
		// Estação exclusiva da Lua Psicodélica (Câmara de Sublimação a Seco + 3 Prismas Lunares)
		bool   IsPsychedelic() { return g_flask && g_flask->IsPsychedelic(); }
		Vec3   SublimAt() { return { L::kSublimX, L::kSublimY, 0.0 }; }
		Vec3   SublimTrayAt() { return { L::kSublimX, L::kSublimY, L::kSublimTrayZ }; }
		Vec3   SublimDomeRestAt() { return { L::kSublimDomeRestX, L::kSublimDomeRestY, 0.0 }; }
		Vec3   SublimFlaskAt() { return { L::kSublimFlaskX, L::kSublimFlaskY, 0.34 }; }
		Vec3   SublimSpoutAt() { return { L::kSublimFlaskX, L::kSublimFlaskY, L::kSublimSpoutZ }; }
		Vec3   SublimValveAt() { return { L::kSublimValveX, L::kSublimValveY, L::kSublimValveZ }; }
		Vec3   DualValveAt(int a_side) { return { a_side == 0 ? L::kSublimDualLX : L::kSublimDualRX, L::kSublimDualY, L::kSublimDualZ }; }
		Vec3   EclipseCrownAt() { return SublimTrayAt() + Vec3{ 0.0, 0.0, 6.8 }; }
		Vec3   SublimBurnerIgniteAt() { return { L::kSublimX, L::kSublimY - 3.6, 2.35 }; }
		// Estação 2: Centrífuga Alquímica
		Vec3   CentAt() { return { L::kCentX, L::kCentY, 0.0 }; }
		Vec3   CentRotorAt() { return { L::kCentX, L::kCentY, L::kCentRotorZ }; }
		Vec3   CentVialSlotAt(int a_idx)
		{
			const double sx = (a_idx == 0) ? -3.15 : 3.15;
			const double ang = g_flask ? g_flask->CentAngle() : 0.0;
			return CentRotorAt() + RotZ(ang).Rotate(Vec3{ sx, 0.0, -0.82 });
		}
		Vec3   CentCrankAt() { return { L::kCentX - 3.15, L::kCentY - 1.65, 2.20 }; }
		Vec3   CentBrakeAt() { return { L::kCentX + 3.10, L::kCentY - 1.40, 2.15 }; }
		// Estação 3: Aparato Alquímico de Vácuo (Condensador + Campânula de Cristal + Válvula de Sangria)
		Vec3   VacAt() { return { L::kVacX, L::kVacY, 0.0 }; }
		Vec3   VacHandleAt() { return { L::kVacX, L::kVacY, 4.55 }; }
		Vec3   VacValveAt() { return { L::kVacX - 1.95, L::kVacY - 0.55, 2.35 }; }
		Vec3   VacCondAt() { return { L::kVacX, L::kVacY + 1.55, 2.15 }; }
		Vec3   VacNeedleAt() { return { L::kVacX, L::kVacY - 1.88, 3.30 }; }
		Vec3   VacFlaskAt() { return { L::kVacFlaskX, L::kVacFlaskY, 0.44 }; }
		Vec3   PrismDialAt(int a_k)
		{
			static constexpr double kDegs[3] = { -145.0, -90.0, -35.0 };
			const double a = kDegs[std::clamp(a_k, 0, 2)] * (kPi / 180.0);
			return { L::kSublimX + std::cos(a) * L::kSublimPrismR, L::kSublimY + std::sin(a) * L::kSublimPrismR, L::kSublimPrismZ };
		}
		int    ActiveStation()
		{
			if (!g_flask) {
				return 0;
			}
			switch (g_flask->Stage()) {
			case hb::RefineStage::Stabilize:
				return 1;
			case hb::RefineStage::Purify:
				return 2;
			case hb::RefineStage::Concentrate:
				return 3;
			default:
				if (g_flask->Spec().stabilize) return 1;
				if (g_flask->Spec().purify) return 2;
				if (g_flask->Spec().concentrate) return 3;
				return 0;
			}
		}
		double FloorZ() { return L::kMortarFloor + 0.25; }
		double LiquidZ()
		{
			if (!g_flask) {
				return L::kLiquidZ;
			}
			switch (g_flask->Stage()) {
			case hb::RefineStage::Stabilize:
				return L::kLiquidZ - 0.35;
			case hb::RefineStage::Concentrate:
				return L::kLiquidZ - 0.25 - g_flask->ConcentrateProgress() * 0.95;
			default:
				return L::kLiquidZ - g_flask->Run() * 1.3;
			}
		}
		bool IsIngredientHidden(int a_i)
		{
			return g_flask && g_flask->ReagentIndex() == a_i && g_flask->Stage() != hb::RefineStage::Concentrate;
		}

		// ---- the game's meshes: how one lies (longest side along x, shortest up) and fitting one into a space
		struct Lie
		{
			Quat   q;
			Vec3   c;
			double d[3]{ 1, 1, 1 };  // long, middle, short
		};

		bool LieOf(Scene::Id a_id, Lie& a_out)
		{
			Vec3 mn, mx;
			if (a_id < 0 || !Scene::Bounds(a_id, mn, mx)) {
				return false;
			}
			const double e[3] = { mx.x - mn.x, mx.y - mn.y, mx.z - mn.z };
			int          ord[3] = { 0, 1, 2 };
			std::sort(ord, ord + 3, [&](int a, int b) { return e[a] > e[b]; });
			double m[3][3]{};
			for (int r = 0; r < 3; ++r) {
				m[r][ord[r]] = 1.0;
			}
			const double det = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
			                   m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
			if (det < 0) {
				for (auto& v : m[1]) {
					v = -v;
				}
			}
			a_out.q = FromRows(m);
			a_out.c = { (mn.x + mx.x) * 0.5, (mn.y + mx.y) * 0.5, (mn.z + mx.z) * 0.5 };
			for (int k = 0; k < 3; ++k) {
				a_out.d[k] = (std::max)(0.05, e[ord[k]]);
			}
			return true;
		}

		struct Pose
		{
			Vec3  pos;
			Quat  q;
			float s = 1.0f;
			float w[3]{ 1, 1, 1 };
		};

		// Fits a mesh's bounds into a box: its base's middle at a_at, a_size across (x, y) and high (z), turned a_rotZ
		// (and the INI's turn and tilt for it). Uniform: as big as fits. Stretched: exactly the box.
		bool FitBox(Scene::Id a_id, const Kit::Mesh& a_m, const Vec3& a_at, const Vec3& a_size, double a_rotZ, bool a_stretch, Pose& a_out, double a_scale = 0.0)
		{
			Vec3 mn, mx;
			if (a_id < 0 || !Scene::Bounds(a_id, mn, mx)) {
				return false;
			}
			const Quat q = RotZ(a_rotZ + a_m.turn * kPi / 180.0) * RotX(a_m.tilt * kPi / 180.0);
			Vec3       lo{ 1e9, 1e9, 1e9 }, hi{ -1e9, -1e9, -1e9 };
			for (int c = 0; c < 8; ++c) {
				const Vec3 v = q.Rotate({ (c & 1) ? mx.x : mn.x, (c & 2) ? mx.y : mn.y, (c & 4) ? mx.z : mn.z });
				lo = { (std::min)(lo.x, v.x), (std::min)(lo.y, v.y), (std::min)(lo.z, v.z) };
				hi = { (std::max)(hi.x, v.x), (std::max)(hi.y, v.y), (std::max)(hi.z, v.z) };
			}
			const double e[3] = { (std::max)(0.01, hi.x - lo.x), (std::max)(0.01, hi.y - lo.y), (std::max)(0.01, hi.z - lo.z) };
			const double want[3] = { a_size.x, a_size.y, a_size.z };
			double       r[3]{}, fit = 1e9, sum = 0;
			int          n = 0;
			for (int k = 0; k < 3; ++k) {
				if (want[k] > 0) {
					r[k] = want[k] / e[k];
					fit = (std::min)(fit, r[k]);
					sum += r[k];
					++n;
				}
			}
			if (n == 0) {
				fit = 1.0;
			}
			Pose p;
			p.q = q;
			if (a_stretch && n > 0) {
				p.s = 1.0f;
				for (int k = 0; k < 3; ++k) {
					p.w[k] = static_cast<float>(want[k] > 0 ? r[k] : sum / n);
				}
			} else {
				p.s = static_cast<float>(a_scale > 0.0 ? a_scale : fit);
			}
			const Vec3 bc{ (lo.x + hi.x) * 0.5 * p.s, (lo.y + hi.y) * 0.5 * p.s, lo.z * p.s };
			p.pos = a_at - Vec3{ bc.x * p.w[0], bc.y * p.w[1], bc.z * p.w[2] };
			a_out = p;
			return true;
		}

		void Apply(Scene::Id a_id, const Pose& a_p)
		{
			Scene::Place(a_id, a_p.pos, a_p.q, a_p.s);
			Scene::StretchWorld(a_id, a_p.w[0], a_p.w[1], a_p.w[2]);
			Scene::Hide(a_id, false);
		}

		bool Game(Kit::Role a_r) { return P.game[static_cast<int>(a_r)]; }

		Scene::Id Ours(const char* a_name)
		{
			const auto id = Scene::Add(std::string("Hearthbrew\\") + a_name + ".nif");
			if (id < 0) {
				spdlog::warn("Lab: {} didn't load", a_name);
			}
			return id;
		}

		// One of the lab's things: the game's mesh if there is one (and it loads), else ours
		Scene::Id KitAdd(Kit::Role a_r)
		{
			const auto& m = Kit::Get(a_r);
			P.game[static_cast<int>(a_r)] = false;
			if (m.vanilla && !m.path.empty()) {
				const auto id = Scene::Add(m.path);
				if (id >= 0) {
					P.game[static_cast<int>(a_r)] = true;
					Scene::Hide(id, true);  // until it's measured and fitted
					return id;
				}
				spdlog::warn("Lab: the game's {} ({}) didn't load; using ours", Kit::Name(a_r), m.path);
			}
			return Scene::Add(Kit::Ours(a_r));
		}

		// Places a fixed thing: ours exactly where it was made to go, the game's fitted into the same space
		void Settle(Scene::Id a_id, Kit::Role a_r, const Vec3& a_at, const Vec3& a_size, double a_rotZ, bool a_stretch, const Vec3& a_oursAt)
		{
			if (a_id < 0) {
				return;
			}
			if (Game(a_r)) {
				g_fits.push_back({ a_id, a_r, a_at, a_size, a_rotZ, a_stretch });
			} else {
				Scene::Place(a_id, a_oursAt, RotZ(a_rotZ), 1.0f);
			}
		}

		// A fitted thing taken away: its fitting goes too (its id is given to the next thing added)
		void DropFits(Scene::Id a_id)
		{
			std::erase_if(g_fits, [&](const Fitting& f) { return f.id == a_id; });
		}

		void Refit()
		{
			for (const auto& f : g_fits) {
				Pose p;
				if (FitBox(f.id, f.role == Kit::Role::Count ? Kit::Mesh{} : Kit::Get(f.role), f.at, f.size, f.rotZ, f.stretch, p, f.scale)) {
					Apply(f.id, p);
				}
			}
		}

		// A form's alternate textures, as the inventory shows it
		void Swaps(Scene::Id a_id, RE::TESForm* a_form)
		{
			auto* sw = a_id >= 0 && a_form ? a_form->As<RE::TESModelTextureSwap>() : nullptr;
			if (!sw || !sw->alternateTextures) {
				return;
			}
			for (std::uint32_t i = 0; i < sw->numAlternateTextures; ++i) {
				const auto& alt = sw->alternateTextures[i];
				if (!alt.textureSet) {
					continue;
				}
				const char* name = alt.name3D.c_str();
				Scene::SwapTextures(a_id, name ? name : "", static_cast<int>(alt.index3D), alt.textureSet->textures[0].textureName.c_str(),
					alt.textureSet->textures[1].textureName.c_str());
			}
		}

		// A long thing (the pestle, an ingredient) laid along a direction: its middle at a_mid, a_len long
		void LayAlong(Scene::Id a_id, const Vec3& a_mid, const Vec3& a_dir, double a_len, double a_spin = 0.0)
		{
			Lie lie;
			if (a_id < 0 || !LieOf(a_id, lie)) {
				if (a_id >= 0) {
					Scene::Hide(a_id, true);
				}
				return;
			}
			const double s = a_len / lie.d[0];
			const Quat   q = FromTo({ 1, 0, 0 }, a_dir) * RotX(a_spin) * lie.q;
			Scene::Place(a_id, a_mid - q.Rotate(lie.c) * s, q, static_cast<float>(s));
			Scene::StretchWorld(a_id, 1.0f, 1.0f, 1.0f);
			Scene::Hide(a_id, false);
		}

		// Its thickness laid flat (the shortest side), at a length
		double LieHeight(Scene::Id a_id, double a_len)
		{
			Lie lie;
			return a_id >= 0 && LieOf(a_id, lie) ? lie.d[2] * a_len / lie.d[0] : 1.0;
		}

		// ---- chopping: the board's top, the pieces of what's chopped
		double BoardTop()
		{
			Pose p;
			Vec3 mn, mx;
			if (Game(Kit::Role::Board) && Scene::Bounds(P.board, mn, mx) &&
				FitBox(P.board, Kit::Get(Kit::Role::Board), {}, { L::kBoardW, L::kBoardD, 0.0 }, 0.0, false, p)) {
				return (std::max)(0.2, (mx.z - mn.z) * p.s);
			}
			return L::kBoardH;
		}

		// What's inside it, where it's cut: a colour and a texture (a section across it, one along: Hearthcooking's way)
		ID3D11ShaderResourceView* FleshOf(const Ing& a_in, float (&a_rgb)[3])
		{
			std::string n = a_in.name;
			std::transform(n.begin(), n.end(), n.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
			auto has = [&](std::initializer_list<const char*> ws) {
				for (const char* w : ws) {
					if (n.find(w) != std::string::npos) {
						return true;
					}
				}
				return false;
			};
			const char* tex = "mushroom";
			float       c[3] = { 0.92f, 0.88f, 0.78f };
			if (has({ "longfin", "spadetail", "histcarp", "betty", "perch", "salmon", "trout", "carp", "fish" })) {
				tex = "ear", c[0] = 0.94f, c[1] = 0.8f, c[2] = 0.74f;  // (pale pink fish flesh)
			} else if (has({ "bee", "thorax", "antenna" })) {
				tex = "fungus", c[0] = 0.86f, c[1] = 0.74f, c[2] = 0.42f;  // (an insect's soft insides)
			} else if (has({ "heart" })) {
				tex = "heart", c[0] = 0.48f, c[1] = 0.08f, c[2] = 0.1f;
			} else if (has({ "eye" })) {
				tex = "eye", c[0] = 0.3f, c[1] = 0.26f, c[2] = 0.22f;
			} else if (has({ " ear", "ear " }) || n.rfind("ear") == n.size() - 3) {
				tex = "ear", c[0] = 0.86f, c[1] = 0.66f, c[2] = 0.62f;
			} else if (has({ "flesh", "meat", "tail", "toe", "hide", "liver", "tongue" })) {
				tex = "flesh", c[0] = 0.69f, c[1] = 0.26f, c[2] = 0.27f;
			} else if (has({ "glow" })) {
				tex = "glowcap", c[0] = 0.84f, c[1] = 0.92f, c[2] = 0.94f;
			} else if (has({ "lichen", "fungal", "fungus", "rot", "tapinella", "pholiota", "spawn" })) {
				tex = "fungus", c[0] = 0.88f, c[1] = 0.81f, c[2] = 0.67f;
			}
			std::memcpy(a_rgb, c, sizeof(c));
			return Scene::Texture(fmt::format("textures\\Hearthbrew\\flesh_{}.dds", tex).c_str());
		}

		// Its pieces: its own mesh, once for each piece (each drawn cut down to its piece), and each piece's solid
		void MakeBits(Ing& a_in)
		{
			if (!a_in.bits.empty() || a_in.whole < 0) {
				return;
			}
			const auto& m = a_in.tried < static_cast<int>(a_in.meshes.size()) ? a_in.meshes[a_in.tried] : a_in.model;
			for (int k = 0; k < kMaxBits; ++k) {
				const auto id = Scene::Add(m);
				if (id < 0) {
					break;
				}
				if (m == a_in.model) {
					Swaps(id, a_in.form);
				}
				if (a_in.relaxed) {
					Scene::Relax(id);
				}
				Scene::Hide(id, true);
				a_in.bits.push_back(id);
				const auto core = Ours("Hull");
				Scene::Hide(core, true);
				a_in.cores.push_back(core);
			}
			float rgb[3];
			FleshOf(a_in, rgb);
			std::memcpy(a_in.dust, rgb, sizeof(rgb));  // (its paste: the colour inside it)
		}

		// One piece: the whole's own mesh laid in the frame a_f (x along it) with the whole's middle at a_c and a_len
		// long, cut to [a_a, a_b] along it (+-1e9: not cut there); inside it its solid, whose cut faces are drawn
		// (Hearthcooking's PlacePiece)
		void PlaceBit(Ing& a_in, int a_k, const Vec3& a_c, const Quat& a_f, double a_len, double a_a, double a_b)
		{
			const auto id = a_in.bits[a_k], core = a_k < static_cast<int>(a_in.cores.size()) ? a_in.cores[a_k] : -1;
			Lie        lie;
			if (!LieOf(id, lie)) {
				Scene::Hide(id, true);
				Scene::Hide(core, true);
				return;
			}
			const double s = a_len / lie.d[0];
			const Quat   q = a_f * lie.q;
			Scene::Place(id, a_c - q.Rotate(lie.c) * s, q, static_cast<float>(s));
			Scene::StretchWorld(id, 1.0f, 1.0f, 1.0f);
			Scene::Hide(id, false);
			const bool cut = std::abs(a_a) < 1e6 || std::abs(a_b) < 1e6;
			const double box[6] = { a_a, a_b, -1e9, 1e9, -1e9, 1e9 };
			auto clipTo = [&](Scene::Look& lk, bool a_on) {
				for (int k = 0; k < 6; ++k) {
					const int    axis = k / 2;
					const bool   hi = (k & 1) != 0;
					const double v = box[k];
					const Vec3   n = a_f.Rotate({ axis == 0 ? 1.0 : 0.0, axis == 1 ? 1.0 : 0.0, axis == 2 ? 1.0 : 0.0 }) * (hi ? 1.0 : -1.0);
					const bool   on = a_on && std::abs(v) < 1e6;
					lk.clips[k][0] = on ? static_cast<float>(n.x) : 0.0f;
					lk.clips[k][1] = on ? static_cast<float>(n.y) : 0.0f;
					lk.clips[k][2] = on ? static_cast<float>(n.z) : 0.0f;
					lk.clips[k][3] = static_cast<float>(n.Dot(a_c) + (hi ? v : -v));
				}
				std::memset(lk.shape, 0, sizeof(lk.shape));
			};
			float      fl[3];
			auto*      tex = FleshOf(a_in, fl);
			auto&      lk = Scene::LookOf(id);
			clipTo(lk, cut);
			std::copy(fl, fl + 3, lk.flesh);
			lk.flesh[3] = cut ? 3.0f : 0.0f;  // seen from inside, the skin shows its flesh
			lk.fleshTex = tex;
			if (core < 0) {
				return;
			}
			if (!cut) {
				Scene::Hide(core, true);
				return;
			}
			// the solid: a box round the piece, within the whole's size; its cut faces drawn where they're inside the mesh
			const double R[3] = { a_len * 0.5, (std::max)(0.05, lie.d[1] * s * 0.5), (std::max)(0.05, lie.d[2] * s * 0.5) };
			const double lo[3] = { (std::max)(a_a, -R[0]), -R[1], -R[2] }, hi[3] = { (std::min)(a_b, R[0]), R[1], R[2] };
			if (hi[0] <= lo[0]) {
				Scene::Hide(core, true);
				return;
			}
			const Vec3 mid{ (lo[0] + hi[0]) * 0.5, 0.0, 0.0 };
			Scene::Place(core, a_c + a_f.Rotate(mid), a_f, 1.0f);
			Scene::Stretch(core, static_cast<float>((hi[0] - lo[0]) * 1.04), static_cast<float>((hi[1] - lo[1]) * 1.04), static_cast<float>((hi[2] - lo[2]) * 1.04));
			Scene::Hide(core, false);
			auto& cl = Scene::LookOf(core);
			clipTo(cl, true);
			std::copy(fl, fl + 3, cl.flesh);
			cl.flesh[3] = 4.0f;
			cl.fleshTex = tex;
			cl.shadow = false;
			const Vec3 axv[3] = { a_f.Rotate({ 1, 0, 0 }) * (1.0 / (R[0] * 1.01)), a_f.Rotate({ 0, 1, 0 }) * (1.0 / (R[1] * 1.01)), a_f.Rotate({ 0, 0, 1 }) * (1.0 / (R[2] * 1.01)) };
			for (auto* look : { &cl, &lk }) {
				look->shape[0][0] = static_cast<float>(a_c.x);
				look->shape[0][1] = static_cast<float>(a_c.y);
				look->shape[0][2] = static_cast<float>(a_c.z);
				look->shape[0][3] = 2.0f;
				for (int j = 0; j < 3; ++j) {
					look->shape[j + 1][0] = static_cast<float>(axv[j].x);
					look->shape[j + 1][1] = static_cast<float>(axv[j].y);
					look->shape[j + 1][2] = static_cast<float>(axv[j].z);
				}
			}
		}

		// The pieces, each between two of the knife's strokes (a_len long in all): piece k's middle at a_at(k, n, a, b),
		// the piece lying along a_frameOf(k)'s x; only the first a_show drawn, each shrunk by a_shrink
		template <class At, class Frame>
		void DrawBits(Ing& a_in, double a_len, int a_show, At a_at, Frame a_frameOf, double a_shrink = 1.0)
		{
			std::vector<double> edges{ -a_len * 0.5 };
			std::vector<double> cuts = a_in.cuts;
			std::sort(cuts.begin(), cuts.end());
			for (double c : cuts) {
				edges.push_back(c * a_len / kChopLen);
			}
			edges.push_back(a_len * 0.5);
			const int n = static_cast<int>(edges.size()) - 1;
			for (int k = 0; k < static_cast<int>(a_in.bits.size()); ++k) {
				const auto core = k < static_cast<int>(a_in.cores.size()) ? a_in.cores[k] : -1;
				if (k >= n || k >= a_show || a_shrink < 0.05) {
					Scene::Hide(a_in.bits[k], true);
					Scene::Hide(core, true);
					continue;
				}
				const double a = edges[k] * a_shrink, b = edges[k + 1] * a_shrink, c = (a + b) * 0.5;
				const Quat   F = a_frameOf(k);
				const Vec3   P = a_at(k, n, a, b);
				const Vec3   M = P - F.Rotate(Vec3{ c, 0, 0 });  // (the whole's middle, so this piece's middle lands at P)
				PlaceBit(a_in, k, M, F, a_len * a_shrink, k > 0 ? a : -1e9, k < n - 1 ? b : 1e9);
			}
		}


		// ---------------------------------------------------------------- building the lab
		// The candle's flame: on its wick, at the top of the candle as it's fitted on the bench
		Vec3 CandleFlameAt()
		{
			Pose p;
			Vec3 mn, mx;
			if (Game(Kit::Role::Burner) && Scene::Bounds(P.burner, mn, mx) &&
				FitBox(P.burner, Kit::Get(Kit::Role::Burner), CandleAt(), CandleBox(), 0.0, false, p)) {
				Vec3 tp{ (mn.x + mx.x) * 0.5, (mn.y + mx.y) * 0.5, mx.z };
				// the wick: where the game hangs the candle's flame (its AddOnNode), else the very top of the tallest
				// candle (not the middle of the dish)
				if (Scene::NodeAt(P.burner, "AddOnNode49", tp)) {
					return p.q.Rotate(tp) * p.s + p.pos;
				}
				Scene::TopPoint(P.burner, tp);
				const Vec3 top = p.q.Rotate(tp) * p.s + p.pos;
				return top + Vec3{ 0, 0, 0.2 };
			}
			return CandleAt() + Vec3{ 0, 0, L::kCandleH + 0.12 };
		}

		// A lump of charcoal, lifted a little so it reads against a dark bowl, with a dull sheen
		void CoalLook(Scene::Id a_id)
		{
			if (a_id < 0) {
				return;
			}
			auto& lk = Scene::LookOf(a_id);
			lk.lift[0] = 0.5f, lk.lift[1] = 0.49f, lk.lift[2] = 0.47f;
			lk.lift[3] = 0.16f;
			lk.fx[3] = 0.35f;  // (glinting)
		}

		// ours: its two candles' wicks (tools/make_meshes.py L_TOPS)
		std::vector<Vec3> CandleFlames()
		{
			if (Game(Kit::Role::Burner)) {
				return { CandleFlameAt() };
			}
			return { CandleAt() + Vec3{ -0.42, 0.05, L::kCandleH + 0.12 }, CandleAt() + Vec3{ 0.48, -0.1, L::kCandleH - 0.55 + 0.12 } };
		}

		double TaperZ() { return CandleFlameAt().z; }

		// The game's charcoal (a misc item: a lump, 000BFB09; else the stick, 00033760; else one by its name): its mesh
		// for the lumps
		std::string CharcoalModel()
		{
			for (const RE::FormID id : { 0x000BFB09u, 0x00033760u }) {
				auto* f = RE::TESForm::LookupByID<RE::TESObjectMISC>(id);
				if (f && f->GetModel() && *f->GetModel()) {
					spdlog::info("Lab: the coals are the game's charcoal ({})", f->GetModel());
					return f->GetModel();
				}
			}
			auto* dh = RE::TESDataHandler::GetSingleton();
			if (!dh) {
				return {};
			}
			for (auto* f : dh->GetFormArray<RE::TESObjectMISC>()) {
				const char* n = f ? f->GetName() : nullptr;
				if (n && _stricmp(n, "Charcoal") == 0 && f->GetModel() && *f->GetModel()) {
					return f->GetModel();
				}
			}
			return {};
		}


		// The vial is the potion the game brewed, by its own mesh: so it's the bottle you'll get, whatever replaced it.
		// Its cork (a part named for one) and what's modelled inside it (a part named for the liquid) are found by name.
		// The brew's colour from the potion's own liquid (its texture's colour, whatever mod made it): asked for once its
		// bottle's sorted, then in a frame or two; until then (and with no bottle of its own) the colour its effect suggests
		int g_liqAsk = 0;  // 0 not yet asked, 1 asked, 2 in

		void LiquidColour()
		{
			if (!P.vialPotion || P.potState == 0 || g_liqAsk == 2) {
				return;
			}
			if (g_liqAsk == 0) {
				if (auto* srv = Scene::Skin(P.potState == 1 ? P.potFill : P.potGlass)) {
					Render3D::RequestAverage(srv);
					g_liqAsk = 1;
				}
				return;
			}
			float c[4];
			if (!Render3D::AverageResult(c)) {
				return;
			}
			g_liqAsk = 2;
			const float mx = (std::max)({ c[0], c[1], c[2] });
			if (mx < 0.02f) {
				spdlog::info("Lab: the potion's liquid came out black; keeping the colour its effect suggests");
				return;
			}
			// as bright as the brews are drawn (its hue kept): a colourful one up to 0.85, a clear or grey one paler
			const float k = std::clamp((c[3] > 0.5f ? 0.85f : 0.8f) / mx, 0.5f, 5.0f);
			for (int i = 0; i < 3; ++i) {
				g_brew.colour[i] = std::clamp(c[i] * k, 0.0f, 1.0f);
			}
			spdlog::info("Lab: the brew's colour from the potion's own liquid: {:.2f} {:.2f} {:.2f}{}", g_brew.colour[0], g_brew.colour[1],
				g_brew.colour[2], c[3] > 0.5f ? "" : " (a clear one)");
		}

		void PotionVial()
		{
			g_liqAsk = 0;
			P.vialPotion = false;
			P.potCorked = false;
			P.potState = 0;
			P.potGlass = P.potFill = -1;
			auto* m = g_brew.potion ? g_brew.potion->As<RE::TESModel>() : nullptr;
			P.potModel = m && m->GetModel() ? m->GetModel() : "";
			if (P.potModel.empty() || !Config::Get().vialFromPotion) {
				return;
			}
			P.potGlass = Scene::Add(P.potModel);
			if (P.potGlass < 0) {
				spdlog::warn("Lab: the potion's own bottle ({}) didn't load; using ours", P.potModel);
				return;
			}
			Swaps(P.potGlass, g_brew.potion);
			Scene::Hide(P.potGlass, true);
			P.vialPotion = true;
		}

		// Once the potion's bottle is measured: its parts sorted into glass, cork and the liquid inside (by their names,
		// else by where they are: the cork a small part on top, the liquid a part inside the glass reaching its bottom).
		// With its liquid apart, the glass is drawn as it is and the liquid filled up inside it; else (one piece) the
		// bottle's drawn as empty glass above the level and as itself below.
		void SortPotionVial()
		{
			const auto boxes = Scene::ShapeBoxes(P.potGlass);
			if (boxes.empty()) {
				return;
			}
			Vec3 lo{ 1e9, 1e9, 1e9 }, hi{ -1e9, -1e9, -1e9 };
			for (const auto& b : boxes) {
				lo = { (std::min)(lo.x, b.lo.x), (std::min)(lo.y, b.lo.y), (std::min)(lo.z, b.lo.z) };
				hi = { (std::max)(hi.x, b.hi.x), (std::max)(hi.y, b.hi.y), (std::max)(hi.z, b.hi.z) };
			}
			const double H = (std::max)(0.01, hi.z - lo.z), W = (std::max)(0.01, (std::max)(hi.x - lo.x, hi.y - lo.y));
			static const char* kCork[] = { "cork", "stopper", "plug", "lid", "cap" };
			static const char* kLiquid[] = { "liquid", "fluid", "content", "inner", "water", "juice", "fill", "potion_l" };
			auto named = [](const std::string& n, const char* const* a_ws, int a_n) {
				for (int k = 0; k < a_n; ++k) {
					if (n.find(a_ws[k]) != std::string::npos) {
						return true;
					}
				}
				return false;
			};
			std::vector<std::string> cork, liquid;
			std::string              names;
			const Scene::ShapeBox*   liq = nullptr;
			for (const auto& b : boxes) {
				names += fmt::format("'{}' ({:.1f}..{:.1f}) ", b.name, b.lo.z, b.hi.z);
				const double w = (std::max)(b.hi.x - b.lo.x, b.hi.y - b.lo.y);
				if (named(b.name, kCork, 5) || (b.lo.z > lo.z + 0.82 * H && w < 0.6 * W)) {
					cork.push_back(b.name);
					continue;
				}
				bool inside = named(b.name, kLiquid, 8);
				if (!inside && b.lo.z < lo.z + 0.35 * H && w > 0.3 * W) {
					// held inside another part (the glass), a little in from it all round
					for (const auto& o : boxes) {
						const double e = 0.005 * W;
						if (&o != &b && o.lo.x <= b.lo.x + e && o.lo.y <= b.lo.y + e && o.lo.z <= b.lo.z + e && o.hi.x >= b.hi.x - e &&
							o.hi.y >= b.hi.y - e && o.hi.z >= b.hi.z - e && (o.hi.x - o.lo.x) > (b.hi.x - b.lo.x) * 1.01) {
							inside = true;
						}
					}
				}
				if (inside && !liq) {
					liq = &b;
					liquid.push_back(b.name);
				}
			}
			// names good to hide or keep by: not empty, and no other part's name holding them
			auto clean = [&](const std::vector<std::string>& a_ns) {
				for (const auto& n : a_ns) {
					if (n.empty()) {
						return false;
					}
					int holders = 0;
					for (const auto& b : boxes) {
						holders += b.name.find(n) != std::string::npos ? 1 : 0;
					}
					if (holders > 1) {
						return false;
					}
				}
				return true;
			};
			if (!clean(cork)) {
				cork.clear();
			}
			P.potCorked = !cork.empty();
			if (liq && clean(liquid)) {
				P.potState = 1;
				P.potLiqLo = liq->lo.z;
				P.potLiqHi = liq->hi.z;
				std::vector<std::string> hides = cork;
				hides.insert(hides.end(), liquid.begin(), liquid.end());
				Scene::HideShapes(P.potGlass, hides);
				P.potFill = Scene::Add(P.potModel);
				Swaps(P.potFill, g_brew.potion);
				Scene::KeepShapes(P.potFill, liquid);
			} else {
				P.potState = 2;
				P.potLiqLo = lo.z;
				P.potLiqHi = lo.z + H * 0.8;
				if (!cork.empty()) {
					Scene::HideShapes(P.potGlass, cork);
				}
				P.potFill = Scene::Add(P.potModel);
				Swaps(P.potFill, g_brew.potion);
				if (!cork.empty()) {
					Scene::HideShapes(P.potFill, cork);
				}
			}
			Scene::Hide(P.potFill, true);
			spdlog::info("Lab: the vial is the potion's own bottle, {}: parts {}; cork {}, liquid {}", P.potModel, names,
				cork.empty() ? "none" : cork.front(), P.potState == 1 ? liquid.front() : "not apart (drawn as one piece)");
		}

		void BuildLab()
		{
			Scene::RemoveAll();
			P = Props{};
			g_fits.clear();
			// the table (the game's, stretched under the bench's space)
			P.table = KitAdd(Kit::Role::Table);
			Settle(P.table, Kit::Role::Table, { 0.0, 0.0, -14.0 }, { L::kTopW, L::kTopD, 14.0 }, 0.0, true, {});
			// the mortar, and its pestle (the game's mortar and pestle are one mesh: split by its parts' names)
			P.mortar = KitAdd(Kit::Role::Mortar);
			Settle(P.mortar, Kit::Role::Mortar, MortarAt(), { 2 * L::kMortarR, 2 * L::kMortarR, 0.0 }, 0.0, false, MortarAt());
			P.pestleOurs = true;
			if (Game(Kit::Role::Mortar)) {
				const auto& km = Kit::Get(Kit::Role::Mortar);
				const auto  names = Scene::ShapeNames(P.mortar);
				// (split only if some parts are the pestle and some aren't)
				bool anyPestle = false, anyMortar = false;
				for (const auto& n : names) {
					bool p = false;
					for (const auto& w : km.pestleShapes) {
						p |= n.find(w) != std::string::npos;
					}
					(p ? anyPestle : anyMortar) = true;
				}
				const bool split = anyPestle && anyMortar;
				const auto& kp = Kit::Get(Kit::Role::Pestle);
				const bool  samePestle = kp.vanilla && _stricmp(kp.path.c_str(), km.path.c_str()) == 0;
				if (split && samePestle) {
					Scene::HideShapes(P.mortar, km.pestleShapes);
					P.pestle = Scene::Add(km.path);
					if (P.pestle >= 0) {
						Scene::KeepShapes(P.pestle, km.pestleShapes);
						P.pestleOurs = false;
					}
				} else if (kp.vanilla && !samePestle) {
					P.pestle = Scene::Add(kp.path);  // a pestle of its own, named in the INI
					P.pestleOurs = P.pestle < 0;
				} else if (samePestle) {
					// one shape: split by its pieces (the bowl, the long thin pestle), checked for a hole where the
					// pestle was (Scene::SetPart; settled in SettleSplit)
					Scene::SetPart(P.mortar, 1);
					P.pestle = Scene::Add(km.path);
					if (P.pestle >= 0) {
						Scene::SetPart(P.pestle, 2);
						P.pestleOurs = false;
						P.splitting = true;
					}
				}
				std::string list;
				for (const auto& n : names) {
					list += (list.empty() ? "" : ", ") + n;
				}
				spdlog::info("Lab: the game's mortar's parts: {} ({})", list, split ? "its pestle taken out of it" : "no pestle part found: ours is used");
			}
			if (P.pestle < 0) {
				P.pestle = Ours("Pestle");
			}
			// the green mortar and its own pestle, when there are berries to crush
			bool juice = false;
			for (const auto& in : g_ings) {
				juice |= in.Juice();
			}
			if (juice) {
				// a mortar as the others, in a dark green stone
				P.juicer = Ours("Mortar");
				P.muddler = Ours("Pestle");
				Scene::Place(P.juicer, JuicerAt(), {}, static_cast<float>(JuicerK()));
				for (auto id : { P.juicer, P.muddler }) {
					auto& jl = Scene::LookOf(id);
					jl.tint[0] = 0.34f, jl.tint[1] = 0.46f, jl.tint[2] = 0.38f;
				}
			}
			// the cutting board and its knife, when anything's chopped
			bool chop = false;
			for (const auto& in : g_ings) {
				chop |= in.Chops();
			}
			if (chop) {
				P.board = KitAdd(Kit::Role::Board);
				Settle(P.board, Kit::Role::Board, BoardAt(), { L::kBoardW, L::kBoardD, 0.0 }, 0.0, false, BoardAt());
				P.knife = KitAdd(Kit::Role::Knife);
				Scene::Hide(P.knife, true);
				P.paster = Ours("Mortar");
				P.masher = Ours("Pestle");
				Scene::Place(P.paster, PasterAt(), RotZ(0.6), static_cast<float>(L::kPasteK));
				for (auto id : { P.paster, P.masher }) {
					auto& pl = Scene::LookOf(id);
					pl.tint[0] = 0.62f, pl.tint[1] = 0.5f, pl.tint[2] = 0.42f;  // (a darker, redder stone: the paste mortar)
				}
			}
			// the dishes along the front
			for (int k = 0; k < static_cast<int>(g_brew.ings.size()); ++k) {
				const auto id = KitAdd(Kit::Role::Dish);
				Settle(id, Kit::Role::Dish, DishAt(k), { 2 * L::kDishR, 2 * L::kDishR, 0.0 }, 0.0, false, DishAt(k));
				P.dishes.push_back(id);
			}
			P.readyDish.assign(P.dishes.size(), false);
			// the fire: the brazier's pan on its post, the charcoal in a dish, the bellows, a candle and its taper
			P.burner = KitAdd(Kit::Role::Burner);  // (the candle: the game's candle or oil lamp, else ours)
			Settle(P.burner, Kit::Role::Burner, CandleAt(), CandleBox(), 0.0, false, CandleAt());
			P.pan = Ours("Brazier");
			P.post = Ours("BrazierPost");
			Scene::Place(P.post, { L::kPostX, L::kPostY, 0.0 }, {}, 1.0f);
			P.coalDish = KitAdd(Kit::Role::Dish);
			Settle(P.coalDish, Kit::Role::Dish, CoalsAt(), { 2 * L::kDishR + 0.6, 2 * L::kDishR + 0.6, 1.4 }, 0.3, false, CoalsAt());
			{
				const std::string charcoal = CharcoalModel();
				auto lump = [&]() {
					Scene::Id id = charcoal.empty() ? -1 : Scene::Add(charcoal);
					if (id < 0) {
						id = Ours("Coal");
					}
					Scene::Hide(id, true);
					return id;
				};
				P.coalsGame = !charcoal.empty();
				P.coals.clear();
				P.coalHeap.clear();
				for (int k = 0; k < hb::Brazier::kMaxCoals; ++k) {
					P.coals.push_back(lump());
				}
				for (int k = 0; k < 6; ++k) {
					P.coalHeap.push_back(lump());
				}
				P.coalCarry = lump();
			}
			P.bellowsBase = Ours("BellowsBase");
			P.bellowsTop = Ours("BellowsTop");
			P.bellowsLeather = Ours("BellowsLeather");
			Scene::Place(P.bellowsBase, BellowsAt(), RotZ(BellowsYaw()), 1.0f);
			P.taper = Ours("Taper");
			g_fireSpell = nullptr;  // (the coals are lit with the taper alone: no fire spell)
			// the game's alchemy lab you're at: its mesh and its parts, for the log (to take its apparatus and candles from)
			if (auto* pc = RE::PlayerCharacter::GetSingleton()) {
				if (auto furn = pc->GetOccupiedFurniture().get(); furn && furn->GetBaseObject()) {
					auto* m = furn->GetBaseObject()->As<RE::TESModel>();
					const std::string model = m && m->GetModel() ? m->GetModel() : "";
					if (!model.empty()) {
						const auto id = Scene::Add(model);
						std::string names;
						for (const auto& n : Scene::ShapeNames(id)) {
							names += "'" + n + "' ";
						}
						spdlog::info("Lab: at the game's alchemy lab {} ({:08X}): its parts {}", model, furn->GetBaseObject()->GetFormID(), names);
						Scene::Remove(id);
					}
				}
			}
			// the distiller: the game's own (its alchemy workbench's), on our plinth
			{
				static constexpr const char* kApp = "Furniture\\AlchemyWorkbench.nif";
				const Vec3  at{ L::kAppX, L::kAppY, L::kAppZ };
				const float sc = static_cast<float>(L::kAppScale);
				auto part = [&](std::vector<std::string> a_keep) {
					const auto id = Scene::Add(kApp);
					if (id >= 0) {
						Scene::KeepShapes(id, std::move(a_keep));
						Scene::Place(id, at, {}, sc);
					}
					return id;
				};
				P.app = part({ "hose01", "dish01", "frame01", "frame02", "burner01:10" });
				// its glass: ours, smooth and clear, made over the game's to stand where it stands
				for (auto* id : { &P.glassTeal, &P.glassGreen }) {
					*id = Ours(id == &P.glassTeal ? "GlassTeal" : "GlassGreen");
					Scene::Place(*id, at, {}, sc);
					auto& gl = Scene::LookOf(*id);
					// fine clear glass, faintly tinted (deeper at its edges, where the eye looks through more of it)
					const bool teal = id == &P.glassTeal;
					gl.glass[0] = teal ? 0.80f : 0.84f, gl.glass[1] = teal ? 0.95f : 0.94f, gl.glass[2] = teal ? 0.93f : 0.82f, gl.glass[3] = 1.0f;
					gl.shadow = false;
					gl.occludes = false;
					gl.unshadowed = true;
				}
				// the water: in the flask on the burner only (the game's own fills the bulb and the flask under it too,
				// before anything's distilled)
				P.appWater = Ours("FlaskWater");
				if (P.appWater >= 0) {
					Scene::Place(P.appWater, at, {}, sc);
				}
				P.appDrip = part({ "liquid01:15" });
				P.appGlow = part({ "burner01:23" });
				Scene::Relax(P.appGlow);  // (an effect shader: the coals' glow)
				if (P.app < 0) {
					spdlog::warn("Lab: the game's alchemy workbench ({}) didn't load: no distiller to draw", kApp);
				} else {
					std::string names;
					for (const auto& n : Scene::ShapeNames(P.app)) {
						names += "'" + n + "' ";
					}
					spdlog::info("Lab: the distiller is the game's {} (its parts {})", kApp, names);
				}
				P.plinth = -1;  // (no foot under it: the stone's own, down to the bench)
				// the base's top: the game's alchemy table's own round top (its legs and the carving behind cut away)
				P.baseTop = Scene::Add(kApp);
				if (P.baseTop >= 0) {
					Scene::KeepShapes(P.baseTop, { "table01:10", "table01:24" });
					const double bs = L::kBaseScale;
					// its slab (the mesh's z 54 to 66) stretched to stand on the bench, its top at kPlinthH
					const double sz = L::kPlinthH / 12.0;
					Scene::Place(P.baseTop, { L::kBaseX, L::kBaseY - 70.8 * bs, -54.0 * sz }, {}, static_cast<float>(bs));
					Scene::Stretch(P.baseTop, 1.0f, 1.0f, static_cast<float>(sz / bs));
					auto& bl = Scene::LookOf(P.baseTop);
					bl.clips[0][2] = 1.0f, bl.clips[0][3] = static_cast<float>(L::kPlinthH + 0.03);
					bl.clips[1][2] = -1.0f, bl.clips[1][3] = 0.03f;
				}
				// the bellows' stand: a wrought-iron cradle on splayed legs, on the base (their nozzle in the burner's grate)
				P.crate = Ours("BellowsStand");
				Scene::Place(P.crate, BellowsBodyAt() - Vec3{ 0, 0, BellowsBodyAt().z - L::kPlinthH }, RotZ(BellowsYaw()), 1.0f);
				// the coals' grate, on top of the burner: an iron grid, the air coming up through its holes; a glow under it
				P.grate = Ours("CoalGrate");
				P.grateGlow = Ours("GrateGlow");
				Scene::LookOf(P.grateGlow).unshadowed = true;
				Scene::LookOf(P.grateGlow).shadow = false;
				P.stopper = Ours("Stopper");
				P.damper = Ours("Damper");
			}
			// the slop dish under the spout, and the vial (the potion's own bottle)
			P.slop = KitAdd(Kit::Role::Slop);
			// (low, so the vial stands up out of it)
			Settle(P.slop, Kit::Role::Slop, SlopAt(), { 2 * L::kSlopR + 1.0, 2 * L::kSlopR + 1.0, 2.2 }, 0.0, false, SlopAt());
			// the vial: an empty one of the game's if there is one; and its cork, on the bench beside it
			P.vial = KitAdd(Kit::Role::Vial);
			Scene::Hide(P.vial, true);
			P.vialCollar = Ours("VialCollar");  // (its iron collar: drawn apart from the see-through glass)
			Scene::Hide(P.vialCollar, true);
			P.vialLiquid = -1;
			P.vialLevel = 0;
			PotionVial();
			P.cork = Ours("CorkLoose");
			// Estação dedicada de Concentração (aparece na mesa somente quando Concentrar está ativo)
			if (g_flask && g_flask->Spec().concentrate) {
				P.concStand = Ours("ConcStand");
				Scene::Place(P.concStand, ConcAt(), {}, 1.0f);
				P.spiritLamp = Ours("SpiritLamp");
				Scene::Place(P.spiritLamp, ConcAt(), {}, 1.0f);
				P.lampKnob = Ours("LampKnob");
				P.evapDish = Ours("EvapDish");
				P.evapLiquid = Ours("Liquid");
				Scene::Hide(P.evapLiquid, true);
				P.stirRod = Ours("StirRod");
			}
			// Estação dedicada de Estabilizar (Banho de Gelo + Suporte Deslizante + Pipeta Catalisadora)
			if (g_flask && g_flask->Spec().stabilize) {
				P.coolingBath = Ours("CoolingBath");
				P.reactStand = Ours("ReactStand");
				P.reactCradle = Ours("ReactCradle");
				P.reactLiquid = Ours("Liquid");
				Scene::Hide(P.reactLiquid, true);
				P.catalystVial = Ours("CatalystVial");
				P.dropper = Ours("Dropper");
			}
			// Estação dedicada de Purificar (Torre de Filtragem + Funil + Torneira + Carvão Ativado)
			if (g_flask && g_flask->Spec().purify) {
				P.filterTower = Ours("FilterTower");
				P.filterFunnel = Ours("FilterFunnel");
				P.filterValve = Ours("FilterValve");
				P.filterBed = Ours("FilterBed");
				Scene::Hide(P.filterBed, true);
				P.funnelLiquid = Ours("Liquid");
				Scene::Hide(P.funnelLiquid, true);
				P.filterMediaBowl = Ours("FilterMediaBowl");
				P.brassScoop = Ours("BrassScoop");
				P.scoopPowder = Ours("Powder");
				Scene::Hide(P.scoopPowder, true);
			}
			// Estação exclusiva da Lua Psicodélica (Câmara Astrolábica a Seco + 3 Prismas + 2 Válvulas Duais + Frasco Cristalizado)
			if (IsPsychedelic()) {
				P.sublimBase = Ours("SublimBase");
				P.sublimTray = Ours("SublimTray");
				P.sublimDome = Ours("SublimDomeFrame");
				P.sublimDomeGlass = Ours("SublimDomeGlass");
				P.sublimPowders = Ours("Powder");
				Scene::Hide(P.sublimPowders, true);
				for (int k = 0; k < 3; ++k) {
					P.prismDials[k] = Ours("PrismDial");
				}
				for (int k = 0; k < 2; ++k) {
					P.dualValves[k] = Ours("DualValve");
				}
				P.reliefValve = Ours("ReliefValve");
				P.crystalFlask = Ours("CrystalFlask");
				P.crystalLiquid = Ours("Liquid");
				Scene::Hide(P.crystalLiquid, true);
				// Estação 2: Centrífuga Alquímica (com 2 ampolas independentes e líquido interno)
				P.centBase = Ours("CentrifugeBase");
				P.centRotor = Ours("CentrifugeRotor");
				P.centCrank = Ours("CentrifugeCrank");
				P.centBrake = Ours("CentrifugeBrake");
				for (int k = 0; k < 2; ++k) {
					P.centVials[k] = Ours("CentrifugeVial");
					P.centVialLiqs[k] = Ours("Liquid");
					Scene::Hide(P.centVialLiqs[k], true);
				}
				// Estação 3: Aparato Alquímico de Vácuo (campânula de vidro, condensador, pistão, sangria)
				P.vacBase = Ours("VacuumBase");
				P.vacGlass = Ours("VacuumGlass");
				P.vacCondGlass = Ours("VacuumCondGlass");
				P.vacHandle = Ours("VacuumHandle");
				P.vacValve = Ours("VacuumValve");
				P.vacNeedle = Ours("VacuumNeedle");
				P.vacFlask = Ours("CrystalFlask");
				P.vacLiquid = Ours("Liquid");
				Scene::Hide(P.vacLiquid, true);
			}
			// the clutter at the back
			static const Vec3 kSpots[] = { { -24.0, 13.0, 0.0 }, { -6.0, 14.0, 0.0 }, { 29.0, 12.0, 0.0 }, { 30.0, -11.0, 0.0 }, { -30.0, -13.0, 0.0 } };
			const auto&       decor = Kit::Decor();
			for (int k = 0; k < static_cast<int>(decor.size()) && k < static_cast<int>(std::size(kSpots)); ++k) {
				const auto id = Scene::Add(decor[k]);
				if (id >= 0) {
					Scene::Hide(id, true);
					g_fits.push_back({ id, Kit::Role::Count, kSpots[k], { 6.5, 6.5, 0.0 }, 0.6 * k, false });
					P.decor.emplace_back(id, k);
				}
			}
			// the ingredients, on the rack, and their powders
			int lastDish = static_cast<int>(P.dishes.size());
			for (int idx = 0; idx < static_cast<int>(g_ings.size()); ++idx) {
				auto& in = g_ings[idx];
				const bool isExtraReagent = g_flask && g_flask->ReagentIndex() == idx;
				in.meshes = Kit::IngredientMeshes(in.name, in.model);
				in.tried = 0;
				in.whole = -1;
				while (in.whole < 0 && in.tried < static_cast<int>(in.meshes.size())) {
					in.whole = Scene::Add(in.meshes[in.tried]);
					if (in.whole < 0) {
						++in.tried;
					}
				}
				if (in.whole >= 0 && in.meshes[in.tried] == in.model) {
					Swaps(in.whole, in.form);  // (its own mesh only: another's would be wrongly dressed)
				}
				in.powder = Ours("Powder");
				Scene::Hide(in.powder, true);
				if (in.Liquid()) {
					in.pool = Ours("Liquid");
					Scene::Hide(in.pool, true);
				}
				// one that comes in a bowl of its own (bone meal): that bowl is its dish, set out at the front, ready to
				// pour (the dishes from the right). O reagente extra de Concentração fica oculto no rack até a Fase 2.
				if (!isExtraReagent && in.whole >= 0 && !in.Grinds() && !in.egg) {
					std::string m = in.tried < static_cast<int>(in.meshes.size()) ? in.meshes[in.tried] : in.model, nm = in.name;
					std::transform(m.begin(), m.end(), m.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
					std::transform(nm.begin(), nm.end(), nm.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
					bool bowl = m.find("bowl") != std::string::npos || m.find("dish") != std::string::npos || nm.find("bone meal") != std::string::npos;
					for (const auto& sh : Scene::ShapeNames(in.whole)) {
						bowl |= sh.find("bowl") != std::string::npos || sh.find("dish") != std::string::npos;
					}
					if (bowl && lastDish > 0) {
						const int d = --lastDish;
						DropFits(P.dishes[d]);
						Scene::Remove(P.dishes[d]);
						P.dishes[d] = in.whole;
						P.readyDish[d] = true;
						in.ready = true;
						in.at = Ing::At::Dish;
						in.dish = d;
						in.left = kDishFull;
						in.kept = true;
						// its contents apart from its bowl (its flattest part), to go down as it's poured; with only one
						// part, the bowl's swapped for an empty dish once it's poured out
						if (Scene::ShapeNames(in.whole).size() >= 2) {
							Scene::LookOf(in.whole).hideFlat = true;
							in.contents = Scene::Add(in.tried < static_cast<int>(in.meshes.size()) ? in.meshes[in.tried] : in.model);
							if (in.contents >= 0) {
								Scene::LookOf(in.contents).onlyFlat = true;
								Scene::Hide(in.contents, true);
					if (in.Juice()) {
						Scene::Hide(in.pool, true);
					}
							}
						}
						spdlog::info("Lab: the {} comes in its own bowl ({}, parts {}): set out as dish {}", in.name,
							in.tried < static_cast<int>(in.meshes.size()) ? in.meshes[in.tried] : in.model, Scene::ShapeNames(in.whole).size(), d);
					}
				}
				if (in.bulb) {
					in.cloves = Ours("GarlicCloves");
					Scene::Hide(in.cloves, true);
					Scene::Hide(in.contents, true);
				}
				if (in.egg) {
					in.yolk = Ours("Yolk");
					in.white = Ours("White");
					Scene::Hide(in.yolk, true);
					Scene::Hide(in.white, true);
					Scene::Hide(in.cloves, true);
				}
			}
		}

		// The game's mortar, split: once it's done, keep it; if it couldn't be split, our pestle; if its bowl has a hole
		// where the pestle was, our bowl dressed in its textures
		void SettleSplit()
		{
			if (!P.splitting) {
				return;
			}
			const int bowl = Scene::PartState(P.mortar), pestle = Scene::PartState(P.pestle);
			if (bowl == 0 || pestle == 0) {
				return;
			}
			P.splitting = false;
			if (bowl == 2 || pestle == 2) {
				// it couldn't be split: the game's whole mortar as it is (its own pestle standing in it, its own look),
				// and no pestle of ours beside it (grinding still works, in the bowl)
				Scene::SetPart(P.mortar, 0);
				Scene::Remove(P.pestle);
				P.pestle = -1;
				P.pestleOurs = false;
				spdlog::info("Lab: the game's mortar couldn't be split: it's used whole");
				return;
			}
			if (bowl == 3) {
				spdlog::info("Lab: the game's mortar's bowl may have a gap where its pestle lay; it's kept (it looked whole in game)");
			}
		}

		void ResetHands()
		{
			g_hold = Hold::None;
			g_held = -1;
			g_inMortar = -1;
			g_inJuicer = -1;
			g_muddleTip = JuicerAt() + Vec3{ 0.6, 0.5, JuicerFloor() };
			g_pestleTip = MortarAt() + Vec3{ 0.8, 0.4, FloorZ() };
			g_travel = 0.0;
			g_head = 0.0;
			g_vialUnder = false;
			g_vialAt = { L::kVialAsideX, L::kVialAsideY, kVialLift };
			g_pourT = g_tipT = 0.0;
			g_overDish = -1;
			g_overFlask = false;
			g_corkIn = -1.0;
			g_stirTip = EvapRestAt() + Vec3{ 0.9, 0.0, L::kEvapFloor + 0.35 };
			g_stirAngle = 0.0;
			g_stirSoundT = 0.0;
			g_sizzleSoundT = 0.0;
			g_grabLampNotch = 3;
			g_vialPourT = 0.0;
			g_evapPourT = 0.0;
			g_overEvap = false;
			g_overVial = false;
			g_concReadyPing = false;
			g_grabDepth = 0.0;
			g_reactPourT = 0.0;
			g_overReact = false;
			g_stabReadyPing = false;
			g_iceVaporT = 0.0;
			g_dissolveSmokeT = 0.0;
			g_scoopFull = false;
			g_scoopPourT = 0.0;
			g_grabValveNotch = 0;
			g_overFunnel = false;
			g_funnelShakeT = -10.0;
			g_purifyVialDocked = false;
			g_domeT = 0.0;
			g_heldPrism = -1;
			g_grabPrismVal = 0.5;
			g_overTray = false;
			g_psyVentT = -10.0;
			g_psySmokeT = 0.0;
			g_psyCondPing = false;
			g_lastAligned = 0;
			g_heldDual = -1;
			g_grabDualVal = 0.5;
			g_dualReadyPing = false;
			g_eclipseReadyPing = false;
			g_eclipseFlashT = -10.0;
			g_eclipseFlashHit = true;
			g_crankAngle = 0.0;
			g_crankLastAng = 0.0;
			g_crankDir = 0.0;
			g_crankArc = 0.0;
			g_crankSoundT = 0.0;
			g_grabBrake = 0.0;
			g_overCentVial = -1;
			g_sublimPourT = 0.0;
			g_heldCentVial = -1;
			g_overVacFlask = false;
			g_centVialPourT = 0.0;
			g_vacPumpT = -10.0;
			g_vacBleedT = -10.0;
			g_vacGlassOpen = 0.0;
			g_psyFocusX = 0.5f;
			g_psyFocusY = 0.5f;
			g_centLoadPing = false;
			g_centBrakePing = false;
			g_vacLoadPing = false;
			if (IsPsychedelic()) {
				g_vialAt = VacFlaskAt();  // a rolha sela o Frasco Cristalizado final na Estação 3!
			}
			g_grains.clear();
		}

		void CloseLab()
		{
			if (g_soundBox) {
				g_soundBox = false;
				Config::Save();  // (the sliders kept)
			}
			Audio::StopAll();
			Scene::Close();
			g_phase = Phase::Idle;
			g_ings.clear();
			g_flask.reset();
			g_brew = Potions::Brew{};
			g_help = g_confirm = false;
			if (!g_aetheriusActive) {
				ShowCrafting(true);
			}
			g_aetheriusActive = false;
			g_aetheriusSent = false;
			g_aetheriusSession = {};
		}

		void EmitAetheriusCancel(const char* a_reason)
		{
			if (g_aetheriusActive && !g_aetheriusSent) {
				g_aetheriusSent = true;
				const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
					std::chrono::steady_clock::now() - g_aetheriusStartedAt).count();
				hb::Result empty{};
				AetheriusBridge::SendResult(g_aetheriusSession, false, true, empty, ms, a_reason ? a_reason : "abandoned");
			}
		}

		void OpenLabFromBrew(Potions::Brew a_brew, const hb::BrewSpec& a_spec, bool a_aetherius)
		{
			g_brew = std::move(a_brew);
			g_ings.clear();
			std::vector<double> hard;
			for (const auto& in : g_brew.ings) {
				Ing i;
				i.name = in.name;
				i.model = in.model;
				i.form = in.form;
				i.prep = in.prep;
				i.paste = in.paste;
				i.bulb = in.bulb;
				{
					std::string n = in.name;
					std::transform(n.begin(), n.end(), n.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
					i.egg = in.prep == Potions::Prep::Liquid && (n.find("egg") != std::string::npos || n.find("roe") != std::string::npos || n.find("ovo") != std::string::npos);
					if (i.egg) {
						EggLook(i, n);
					}
				}
				std::memcpy(i.colour, in.colour, sizeof(i.colour));
				i.powderKnown = in.powderKnown;
				std::memcpy(i.dust, in.powder, sizeof(i.dust));
				i.hardness = in.hardness;
				g_ings.push_back(std::move(i));
				hard.push_back(in.hardness);
			}
			bool grind[hb::Flask::kMax]{};
			for (int k = 0; k < static_cast<int>(g_ings.size()) && k < hb::Flask::kMax; ++k) {
				grind[k] = g_ings[k].Grinds() || g_ings[k].Chops();
			}
			g_flask = std::make_unique<hb::Flask>(hard.data(), static_cast<int>(hard.size()), grind, a_spec);
			for (int k = 0; k < g_flask->Count(); ++k) {
				g_flask->At(k).paste = g_ings[k].paste;
				g_flask->At(k).chop = g_ings[k].Chops();
				if (g_ings[k].Chops()) {
					g_flask->At(k).paste = true;
					g_ings[k].paste = false;
				}
			}
			g_onBoard = -1;
			g_inPaster = -1;
			g_mashTip = PasterAt() + Vec3{ 0.5, 0.3, PasteFloor() };
			g_lastCut = 1e9;
			g_brazier = hb::Brazier{};
			g_taperLit = false;
			g_taperHeld = 0.0;
			g_pumpT = -10.0;
			g_castT = -10.0;
			g_castLit = false;
			if (!a_aetherius) {
				ShowCrafting(false);
			}
			Scene::Open();
			BuildLab();
			ResetHands();
			g_clock = 0.0;
			g_toast.clear();
			g_toastAt = -10.0;
			g_help = g_confirm = false;
			Scene::SetCamera({ -1.0, 0.0, 4.0 }, 84.0f, true);
			Audio::Ready();
			g_phase = (a_aetherius || !Config::Get().ask) ? Phase::Brewing : Phase::Ask;
			if (!a_aetherius && !Potions::EspLoaded()) {
				Toast(Tr("Hearthbrew.esp isn't enabled: this potion can't be ranked"));
			}
			if (g_phase == Phase::Brewing) {
				Audio::Play({ "ui_equip", 0.8f });
			}
			spdlog::info("At the lab: {} (mode={}, T{}, stab={}, pur={}, conc={})",
				g_brew.name, a_aetherius ? "aetherius" : "vanilla", a_spec.tier, a_spec.stabilize, a_spec.purify, a_spec.concentrate);
			if (Kit::OursMissing()) {
				Toast(Tr("Hearthbrew's meshes aren't installed: reinstall it with its whole Data folder (meshes, textures, SKSE)"));
			}
		}

		void OpenLab()
		{
			std::lock_guard lk(g_mtx);
			if (Scene::IsOpen() || !Config::Get().enabled || Config::Get().aetheriusMode) {
				return;
			}
			Potions::Brew b;
			if (!Potions::TakeWaiting(b)) {
				return;
			}
			if (b.ings.size() < 2) {
				spdlog::warn("Brewed {}, but its ingredients weren't seen: the game's own is kept", b.name);
				return;
			}
			g_aetheriusActive = false;
			g_aetheriusSent = false;
			OpenLabFromBrew(std::move(b), hb::BrewSpec{}, false);
		}

		// ---------------------------------------------------------------- particles
		void Spray(const Vec3& a_at, int a_n, const float (&a_col)[4], double a_speed, double a_up, float a_size, double a_floor, bool a_gravity = true,
			Render3D::Sprite::Kind a_kind = Render3D::Sprite::Kind::Grain, double a_life = 0.9)
		{
			for (int k = 0; k < a_n && g_grains.size() < 600; ++k) {
				Grain g;
				g.p = a_at + Vec3{ (Rand01() - 0.5) * 0.4, (Rand01() - 0.5) * 0.4, 0.0 };
				const double a = Rand01() * 2 * kPi;
				g.v = { std::cos(a) * a_speed * Rand01(), std::sin(a) * a_speed * Rand01(), a_up * (0.5 + Rand01()) };
				g.life = a_life * (0.6 + 0.8 * Rand01());
				std::memcpy(g.col, a_col, sizeof(g.col));
				g.size = a_size * (0.7f + 0.6f * Rand01());
				g.kind = a_kind;
				g.gravity = a_gravity;
				g.floor = a_floor;
				g_grains.push_back(g);
			}
		}

		// A fire spell at the coals: its magicka spent, the jet of flame drawn, and the coals catch as it reaches them
		void CastFire()
		{
			auto* pc = RE::PlayerCharacter::GetSingleton();
			if (!g_fireSpell || !pc || g_brazier.Lit() || g_brazier.Coals() == 0) {
				return;
			}
			auto* av = pc->AsActorValueOwner();
			if (av->GetActorValue(RE::ActorValue::kMagicka) < g_fireCost) {
				Toast(Tr("Not enough magicka: use the taper and the candle"));
				Audio::Play({ "ui_deny", 0.6f });
				return;
			}
			av->DamageActorValue(RE::ActorValue::kMagicka, g_fireCost);
			g_castT = g_clock;
			g_castLit = false;
			Audio::Take("bellows_", 0.7f, 0.15f);
			spdlog::info("Lab: cast {} at the coals ({:.0f} magicka)", g_fireSpell->GetName(), g_fireCost);
		}

		// ---------------------------------------------------------------- serving
		void Serve()
		{
			if (g_phase != Phase::Brewing || !g_flask) {
				return;
			}
			const auto& cfg = Config::Get();
			if (g_aetheriusActive) {
				g_result = g_flask->Score(0.0, 0.0);
				if (g_aetheriusSession.incompatible) {
					g_result.rank = hb::Rank::Failed;
				}
				g_given = nullptr;
				g_givenName = g_brew.name;
				g_unranked = false;
				if (!g_aetheriusSent) {
					g_aetheriusSent = true;
					const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
						std::chrono::steady_clock::now() - g_aetheriusStartedAt).count();
					AetheriusBridge::SendResult(g_aetheriusSession, true, false, g_result, ms);
				}
			} else {
				g_result = g_flask->Score(cfg.maxBonus / 100.0, cfg.failedPenalty / 100.0);
				g_given = Potions::Give(g_brew, g_result.rank, g_givenName);
				g_unranked = g_given == g_brew.potion;
			}
			g_phase = Phase::Result;
			g_servedAt = g_clock;
			g_hold = Hold::None;
			Audio::SetLoop("loop_flame", 0.0f);
			Audio::SetLoop("loop_simmer", 0.0f);
			Audio::SetLoop("loop_boil", 0.0f);
			Audio::Play({ "cork", 0.9f });
			Audio::Play({ g_result.rank == hb::Rank::Failed ? "fizzle" : "done", 0.9f });
			spdlog::info("Stoppered {}: {} (quality {:.2f})", g_givenName, hb::RankName(g_result.rank), g_result.quality);
			// the potion, stood on the bench in front of you
			if (P.result >= 0) {
				DropFits(P.result);
				Scene::Remove(P.result);
			}
			auto* m = g_given ? g_given->As<RE::TESModel>() : nullptr;
			if (m && m->GetModel() && *m->GetModel()) {
				P.result = Scene::Add(m->GetModel());
				Swaps(P.result, g_given);
				if (P.result >= 0) {
					Scene::Hide(P.result, true);
					if (P.vialPotion) {
						// the very bottle that was filled, at the size it stood at, now whole (corked, full)
						g_fits.push_back({ P.result, Kit::Role::Count, ResultAt() + Vec3{ 0, 0, kVialLift }, { 0.0, 0.0, L::kVialH }, 0.4, false, P.potScale });
					} else {
						g_fits.push_back({ P.result, Kit::Role::Count, ResultAt(), { 0.0, 0.0, 6.5 }, 0.3, false });
					}
				}
			}
			Scene::Hide(P.vial, true);
			Scene::Hide(P.vialLiquid, true);
			Scene::Hide(P.vialCollar, true);
			Scene::Hide(P.potGlass, true);
			Scene::Hide(P.potFill, true);
			Scene::SetCamera(ResultAt() + Vec3{ -2.0, 0.0, 3.5 }, 40.0f);
		}

		// ---------------------------------------------------------------- picking
		bool NearScreen(const Vec3& a_p, float a_mx, float a_my, double a_r, float a_minPx = 16.0f)
		{
			float sx = 0, sy = 0;
			if (!Scene::Project(a_p, sx, sy)) {
				return false;
			}
			const float r = (std::max)(S(a_minPx), static_cast<float>(a_r) * Scene::PixelsPerUnit(a_p));
			return std::hypot(sx - a_mx, sy - a_my) <= r;
		}

		bool OnPlane(float a_mx, float a_my, double a_z, double& a_x, double& a_y) { return Scene::Unproject(a_mx, a_my, a_z, a_x, a_y); }

		bool CanStopperNow() { return g_flask && g_flask->CanFinish(); }

		Vec3 PestleTop() { return g_pestleTip + Vec3{ 0.25, 0.15, 1.0 }.Normalized() * L::kPestleLen; }

		// the flask's stopper, out: lying on the plinth by the burner
		Vec3 StopperRest() { return { L::kBaseX - 5.0, L::kBaseY - 1.4, L::kPlinthH + 0.35 }; }  // (on the base's front left, clear of the glass)

		Vec3 HeadAt()
		{
			const double k = Smooth(g_head);
			return StopperRest() * (1.0 - k) + (MouthAt() + Vec3{ 0, 0, 0.3 }) * k;
		}

		bool OverMortar(float mx, float my) { return NearScreen(MortarAt() + Vec3{ 0, 0, L::kMortarRim * 0.6 }, mx, my, L::kMortarR + 0.5, 40.0f); }
		int  DishUnder(float mx, float my)
		{
			for (int k = 0; k < static_cast<int>(P.dishes.size()); ++k) {
				if (NearScreen(DishAt(k) + Vec3{ 0, 0, 0.8 }, mx, my, L::kDishR + 0.8, 32.0f)) {
					return k;
				}
			}
			return -1;
		}
		int IngInDish(int a_dish)
		{
			for (int i = 0; i < static_cast<int>(g_ings.size()); ++i) {
				if (g_ings[i].at == Ing::At::Dish && g_ings[i].dish == a_dish) {
					return i;
				}
			}
			return -1;
		}
		bool OverMouth(float mx, float my) { return NearScreen(MouthAt() + Vec3{ 0, 0, 1.0 }, mx, my, 3.2, 44.0f); }
		bool OverEvap(float mx, float my) { return P.evapDish >= 0 && NearScreen(EvapRestAt() + Vec3{ 0, 0, L::kEvapRim * 0.7 }, mx, my, L::kEvapInR + 0.9, 44.0f); }
		bool OverReactMouth(float mx, float my) { return P.reactCradle >= 0 && NearScreen(ReactMouthAt() + Vec3{ 0, 0, 0.4 }, mx, my, 2.5, 42.0f); }
		bool OverFunnelTop(float mx, float my) { return P.filterFunnel >= 0 && NearScreen(FilterFunnelTopAt() + Vec3{ 0, 0, 0.3 }, mx, my, 3.0, 44.0f); }
		bool OverSublimTray(float mx, float my) { return P.sublimTray >= 0 && NearScreen(SublimTrayAt() + Vec3{ 0, 0, 1.0 }, mx, my, 3.8, 48.0f); }
		bool OverVialMouth(float mx, float my) { return NearScreen(g_vialAt + Vec3{ 0, 0, L::kVialH + 0.5 }, mx, my, 2.4, 42.0f); }

		// A pump of the bellows: the coals flare (from a grab of their handle, or the controller's shoulder button)
		void PumpBellows()
		{
			g_brazier.Pump();
			g_pumpT = g_clock;
			Audio::Take("bellows_", 0.6f);
			if (g_brazier.Lit()) {
				const float col[4] = { 1.0f, 0.6f, 0.2f, 1.0f };
				Spray(CoalTopAt() + Vec3{ 0, 0, 0.3 }, 8, col, 0.6, 2.5, 0.05f, -5.0, false, Render3D::Sprite::Kind::Ember, 1.0);
			}
		}

		void Grab(float mx, float my)
		{
			if (g_phase != Phase::Brewing || !g_flask) {
				return;
			}
			// Estação exclusiva da Lua Psicodélica: Estação 1 (Câmara) + Estação 2 (Centrífuga) + Estação 3 (Aparato de Vácuo)
			if (IsPsychedelic()) {
				const auto pStep = g_flask->PsychedelicStep();
				// ---- ESTAÇÃO 3: Válvula de Sangria lateral (alivia surtos de implosão!)
				if (NearScreen(VacValveAt() + Vec3{ -0.7, 0.0, 0.0 }, mx, my, 1.6, 38.0f)) {
					if (pStep == hb::PsyStep::VacuumPump && g_flask->BleedVacuum()) {
						g_vacBleedT = g_clock;
						Audio::Take("bellows_", 0.65f, 0.14f);
						const float mist[4] = { 0.55f, 0.88f, 1.0f, 0.70f };
						Spray(VacValveAt() + Vec3{ -0.9, 0.0, 0.2 }, 10, mist, 1.6, 0.9, 0.55f, 0.0, false, Render3D::Sprite::Kind::Smoke, 0.85);
					} else {
						Toast(Tr("The vacuum bleed valve relieves implosion surges during Station 3"));
					}
					return;
				}
				// ---- ESTAÇÃO 3: Êmbolo / Pistão Alquímico da Bomba de Vácuo
				if (NearScreen(VacHandleAt() + Vec3{ 0, 0, 2.5 }, mx, my, 2.8, 44.0f) || NearScreen(VacAt() + Vec3{ 0, 0, 3.4 }, mx, my, 2.4, 40.0f)) {
					if (pStep != hb::PsyStep::VacuumPump) {
						Toast(pStep == hb::PsyStep::VacuumLoad
							? Tr("Pick up both Centrifuge vials (one at a time) and pour them into the Crystallized Flask first!")
							: (pStep < hb::PsyStep::VacuumLoad
								? Tr("Complete the Sublimation Chamber and Centrifuge before using the Vacuum Apparatus")
								: Tr("Vacuum crystallization is already complete!")));
						return;
					}
					if (g_flask->PumpVacuum()) {
						g_vacPumpT = g_clock;
						Audio::Take("bellows_", 0.65f, 0.12f);
						const float mist[4] = { 0.80f, 0.34f, 1.0f, 0.65f };
						Spray(VacFlaskAt() + Vec3{ 0, 0, 3.4 }, 6, mist, 0.8, 1.4, 0.32f, 0.0, false, Render3D::Sprite::Kind::Smoke, 0.7);
					}
					return;
				}
				// ---- TRANSFERÊNCIA MANUAL 2 -> 3: Pegar cada uma das 2 ampolas da Centrífuga para despejar no Frasco Cristalizado!
				if (pStep == hb::PsyStep::VacuumLoad) {
					for (int k = 0; k < 2; ++k) {
						if (g_flask->CentVialPoured(k) >= 0.99) {
							continue;
						}
						if (NearScreen(CentVialSlotAt(k) + Vec3{ 0, 0, 1.1 }, mx, my, 2.2, 42.0f)) {
							g_hold = Hold::CentVial;
							g_heldCentVial = k;
							g_overVacFlask = false;
							g_centVialPourT = 0.0;
							g_carry = CentVialSlotAt(k) + Vec3{ 0, 0, 2.2 };
							Audio::Take("clink_", 0.55f);
							return;
						}
					}
				}
				// ---- TRANSFERÊNCIA MANUAL 1 -> 2: Pegar o Frasco Intermediário da Estação 1 e despejar nos 2 tubos da Centrífuga!
				if (pStep == hb::PsyStep::CentrifugeLoad && NearScreen(SublimFlaskAt() + Vec3{ 0, 0, 1.8 }, mx, my, 2.6, 44.0f)) {
					g_hold = Hold::SublimFlask;
					g_overCentVial = -1;
					g_sublimPourT = 0.0;
					g_carry = SublimFlaskAt() + Vec3{ 0, 0, 3.0 };
					Audio::Take("clink_", 0.55f);
					return;
				}
				// ---- ESTAÇÃO 2: Manivela da Centrífuga (exige giro circular real ao redor do eixo!)
				if (NearScreen(CentCrankAt() + Vec3{ 0, -0.8, 1.4 }, mx, my, 2.4, 42.0f)) {
					if (pStep != hb::PsyStep::CentrifugeSpin) {
						Toast(pStep == hb::PsyStep::CentrifugeLoad
							? Tr("Pick up the Station 1 flask and pour into BOTH Centrifuge vials first!")
							: (pStep < hb::PsyStep::CentrifugeLoad
								? Tr("Finish Station 1 and pour the sublimated extract into the Centrifuge vials first")
								: Tr("Separation complete! Now pull the brake lever gently on the right of the Centrifuge")));
						return;
					}
					g_hold = Hold::CentCrank;
					float px = mx, py = my;
					Scene::Project(CentCrankAt() + Vec3{ 0, -0.3, 0.9 }, px, py);
					g_crankLastAng = std::atan2(static_cast<double>(my - py), static_cast<double>(mx - px));
					g_crankDir = 0.0;
					g_crankArc = 0.0;
					Audio::Take("knob_", 0.45f);
					return;
				}
				// ---- ESTAÇÃO 2: Alavanca de Freio da Centrífuga
				if (NearScreen(CentBrakeAt() + Vec3{ 0, 0, 2.2 }, mx, my, 2.2, 42.0f)) {
					if (pStep != hb::PsyStep::CentrifugeBrake) {
						Toast(pStep < hb::PsyStep::CentrifugeBrake
							? Tr("Spin the Centrifuge crank until separation reaches 100% before braking")
							: Tr("The Centrifuge has already come to a gentle stop"));
						return;
					}
					g_hold = Hold::CentBrake;
					g_grabY = my;
					g_grabBrake = g_flask->CentBrake();
					Audio::Take("knob_", 0.45f);
					return;
				}
				// ---- ESTAÇÃO 1: 2 Válvulas Duais laterais (0 = Carmesim esquerda, 1 = Lunar direita) — Fase II
				for (int s = 0; s < 2; ++s) {
					if (NearScreen(DualValveAt(s) + Vec3{ 0, 0, 0.9 }, mx, my, 1.5, 36.0f)) {
						if (pStep != hb::PsyStep::DualFusion) {
							Toast(Tr("Finish prism resonance first to unlock the Crimson & Lunar dual valves"));
							return;
						}
						g_hold = Hold::DualValve;
						g_heldDual = s;
						g_grabY = mx;
						g_grabDualVal = g_flask->DualValve(s);
						Audio::Take("knob_", 0.5f);
						return;
					}
				}
				// 3 Seletores prismáticos (arraste lateral para sintonizar) — Fase I
				for (int k = 0; k < 3; ++k) {
					if (NearScreen(PrismDialAt(k) + Vec3{ 0, 0, 0.5 }, mx, my, 1.5, 34.0f)) {
						if (pStep != hb::PsyStep::TunePrisms) {
							Toast(pStep < hb::PsyStep::TunePrisms
								? Tr("Load the dry powders, seal the crystal dome and ignite the dry burner first")
								: Tr("Prism resonance is already locked in"));
							return;
						}
						g_hold = Hold::PrismDial;
						g_heldPrism = k;
						g_grabY = mx;
						g_grabPrismVal = g_flask->PrismVal(k);
						Audio::Take("knob_", 0.45f);
						return;
					}
				}
				// Válvula de alívio de pressão (clique para soltar o excesso de vapor psicodélico em qualquer fase ativa)
				if (NearScreen(SublimValveAt() + Vec3{ 0, 0, 1.2 }, mx, my, 1.6, 36.0f)) {
					if ((pStep == hb::PsyStep::TunePrisms || pStep == hb::PsyStep::DualFusion || pStep == hb::PsyStep::EclipseCycle) && g_flask->VentPressure()) {
						g_psyVentT = g_clock;
						Audio::Take("bellows_", 0.65f, 0.1f);
						const float mist[4] = { 0.78f, 0.28f, 0.96f, 0.52f };
						Spray(SublimValveAt() + Vec3{ 0, 0, 1.4 }, 10, mist, 1.8, 0.4, 0.85f, 0.8, false, Render3D::Sprite::Kind::Smoke, 1.0);
					} else {
						Toast(Tr("The relief valve vents excess vapor during the lunar ritual"));
					}
					return;
				}
				// Fase III: Clique na cúpula / coroa do Eclipse para capturar o pulso luminoso na janela exata!
				if (pStep == hb::PsyStep::EclipseCycle &&
					(NearScreen(EclipseCrownAt(), mx, my, 3.2, 48.0f) || NearScreen(SublimTrayAt() + Vec3{ 0, 0, 3.2 }, mx, my, 4.2, 56.0f))) {
					bool hit = false;
					if (g_flask->TriggerEclipsePulse(hit)) {
						g_eclipseFlashT = g_clock;
						g_eclipseFlashHit = hit;
						if (hit) {
							Audio::Play({ "done", 0.85f });
							const float gold[4] = { 1.0f, 0.75f, 1.0f, 0.95f };
							Spray(EclipseCrownAt(), 18, gold, 2.2, 2.2, 0.14f, -5.0, false, Render3D::Sprite::Kind::Ember, 1.1);
							if (g_flask->EclipseHits() == 1) Toast(Tr("Crescent Pulse captured! (1/3) — Prepare for Full Moon"));
							else if (g_flask->EclipseHits() == 2) Toast(Tr("Full Moon Pulse captured! (2/3) — Final Eclipse incoming!"));
						} else {
							Audio::Play({ "ui_deny", 0.85f });
							const float red[4] = { 1.0f, 0.22f, 0.22f, 0.95f };
							Spray(EclipseCrownAt(), 14, red, 1.8, 1.5, 0.14f, -5.0, false, Render3D::Sprite::Kind::Ember, 0.9);
							Toast(TrF("Pulse mistimed! ({}/3 misses — 3 ruins the essence!)", g_flask->EclipseMisses()));
						}
					}
					return;
				}
				// Redoma de cristal (arrastar da mesa até o topo da câmara para selar)
				if (!g_flask->DomeClosed() && NearScreen(SublimDomeRestAt() + Vec3{ 0, 0, 3.2 }, mx, my, 4.0, 52.0f)) {
					if (pStep < hb::PsyStep::SealAndIgnite) {
						Toast(Tr("Pour all dry powders into the lunar tray before sealing the crystal dome"));
						return;
					}
					g_hold = Hold::SublimDome;
					g_carry = SublimDomeRestAt() + Vec3{ 0, 0, 5.2 };
					Audio::Take("clink_", 0.55f);
					return;
				}
			}
			// the fire: the pan's handle (wound up and down), the bellows, the taper, the charcoal
			if (!IsPsychedelic() && NearScreen(HandleAt(), mx, my, 1.8, 34.0f)) {
				g_hold = Hold::Pan;
				g_grabY = mx;  // (slid side to side)
				g_grabNotch = g_brazier.Notch();
				return;
			}
			if (!IsPsychedelic() && NearScreen(BellowsBodyAt(), mx, my, 2.0, 30.0f)) {
				g_hold = Hold::Bellows;
				PumpBellows();
				return;
			}
			if (NearScreen(TaperRestTip() - Vec3{ 2.4, 0.7, 0 }, mx, my, 2.6, 22.0f)) {
				g_hold = Hold::Taper;
				g_taperHeld = 0.0;
				g_carry = TaperRestTip() + Vec3{ 0, 0, TaperZ() };
				return;
			}
			if (!IsPsychedelic() && NearScreen(CoalsAt() + Vec3{ 0, 0, 1.0 }, mx, my, L::kDishR + 0.6, 30.0f)) {
				g_hold = Hold::Coal;
				g_carry = CoalsAt() + Vec3{ 0, 0, 3.0 };
				Audio::Take("coal_", 0.35f);
				return;
			}
			// Estação dedicada de Estabilizar: berço deslizante no banho de gelo e pipeta catalisadora
			if (ActiveStation() == 1 && P.reactCradle >= 0) {
				const bool inStab = g_flask->Stage() == hb::RefineStage::Stabilize;
				const auto sStep = g_flask->StabilizeStep();
				// Pipeta catalisadora (ou clique no frasquinho de catalisador)
				if (NearScreen(DropperMidAt(), mx, my, 2.6, 34.0f) || NearScreen(CatalystVialAt() + Vec3{ 0, 0, 1.4 }, mx, my, 1.6, 30.0f)) {
					if (!inStab || sStep != hb::StabStep::Balance) {
						Toast(Tr("Pour the base potion into the reaction flask first"));
						return;
					}
					g_hold = Hold::Dropper;
					g_carry = DropperRestAt() + Vec3{ 0, 0, 4.5 };
					Audio::Take("clink_", 0.45f);
					return;
				}
				// Puxador do berço ou o próprio frasco de reação
				if (NearScreen(ReactHandleAt(), mx, my, 1.8, 34.0f) || NearScreen(ReactFlaskAt() + Vec3{ 0, 0, 1.8 }, mx, my, 2.1, 34.0f)) {
					if (!inStab || sStep < hb::StabStep::Balance) {
						Toast(Tr("Pour the base potion into the reaction flask first"));
						return;
					}
					if (sStep == hb::StabStep::PourBack) {
						g_hold = Hold::ReactPour;
						g_carry = ReactFlaskAt() + Vec3{ 0, 0, 3.0 };
						Audio::Take("clink_", 0.55f);
						return;
					}
					g_hold = Hold::ReactCradle;
					g_grabY = my;
					g_grabDepth = g_flask->StabDepth();
					Audio::Take("knob_", 0.4f);
					return;
				}
			}
			// Estação dedicada de Purificar: torneira, colherinha de carvão e toque no funil
			if (ActiveStation() == 2 && P.filterFunnel >= 0) {
				const bool inPur = g_flask->Stage() == hb::RefineStage::Purify;
				const auto pStep = g_flask->PurifyStepState();
				// Torneira borboleta de latão
				if (NearScreen(FilterValveAt(), mx, my, 1.2, 30.0f)) {
					if (!inPur || pStep != hb::PurifyStep::FilterRun) {
						Toast(Tr("Build the charcoal filter and pour the potion into the funnel first"));
						return;
					}
					g_hold = Hold::FilterValve;
					g_grabY = mx;
					g_grabValveNotch = g_flask->FilterValve();
					return;
				}
				// Colherinha de latão ou tigela de carvão ativado
				if (NearScreen(BrassScoopMidAt(), mx, my, 2.8, 34.0f) || NearScreen(FilterMediaBowlAt() + Vec3{ 0, 0, 1.0 }, mx, my, 2.3, 34.0f)) {
					if (!inPur || pStep != hb::PurifyStep::BuildFilter) {
						Toast(Tr("The charcoal filter bed is already prepared"));
						return;
					}
					g_hold = Hold::BrassScoop;
					g_scoopFull = true;  // já colhe uma medida de carvão ativado!
					g_carry = FilterMediaBowlAt() + Vec3{ 0, 0, 5.2 };
					Audio::Take("coal_", 0.45f);
					return;
				}
				// Clique no funil durante a filtragem: toque suave para desentupir o leito!
				if (inPur && pStep == hb::PurifyStep::FilterRun && NearScreen(FilterTowerAt() + Vec3{ 0, 0, 7.6 }, mx, my, 2.8, 38.0f)) {
					if (g_flask->TapFilter()) {
						g_funnelShakeT = g_clock;
						Audio::Take("clink_", 0.55f, 0.1f);
						const float dust[4] = { 0.25f, 0.24f, 0.22f, 0.7f };
						Spray(FilterTowerAt() + Vec3{ 0, 0, 6.8 }, 6, dust, 0.8, 0.4, 0.08f, 6.0);
					}
					return;
				}
			}
			// Estação dedicada de Concentração: rosca da lamparina, bastão de vidro e cadinho de cobre
			if (ActiveStation() == 3 && P.evapDish >= 0 && g_flask->Spec().concentrate) {
				if (NearScreen(LampKnobAt(), mx, my, 1.1, 28.0f)) {
					g_hold = Hold::LampKnob;
					g_grabY = mx;
					g_grabLampNotch = g_flask->LampNotch();
					return;
				}
				const bool inConc = g_flask->Stage() == hb::RefineStage::Concentrate;
				const auto cStep = g_flask->ConcentrateStep();
				// Cadinho pela alça (ou clicando na tigela quando pronto para despejar no frasco)
				if (NearScreen(EvapHandleAt(), mx, my, 2.0, 34.0f) || (inConc && cStep == hb::ConcStep::PourBack && OverEvap(mx, my))) {
					if (!inConc || cStep != hb::ConcStep::PourBack) {
						Toast(Tr("Finish reducing the concentrate before pouring it back into the vial"));
						return;
					}
					g_hold = Hold::EvapDish;
					g_carry = EvapRestAt() + Vec3{ 0, 0, 4.5 };
					Audio::Take("clink_", 0.55f);
					return;
				}
				// Bastão de vidro: na madeira limpa à frente do carvão ou clicando dentro do cadinho durante ReduceAndStir
				if (NearScreen(StirRodMidAt(), mx, my, 3.2, 36.0f) || NearScreen(StirRodRestAt() + Vec3{ 0, 0, 0.3 }, mx, my, 2.0, 28.0f) ||
					(inConc && cStep == hb::ConcStep::ReduceAndStir && OverEvap(mx, my))) {
					if (!inConc || cStep < hb::ConcStep::ReduceAndStir) {
						Toast(Tr("Pour the base potion and extra reagent into the crucible first"));
						return;
					}
					g_hold = Hold::StirRod;
					g_stirTip = EvapRestAt() + Vec3{ 0.9, 0.0, L::kEvapFloor + 0.35 };
					Audio::Take("clink_", 0.45f);
					return;
				}
			}
			// the knife comes down where it is (over the board, something on it)
			if (g_knifeOn && g_knifeAnim < 0.0) {
				g_knifeAnim = 0.0;
				g_knifeCut = false;
				return;
			}
			// the board, by its handle (the end away from the knife), with what's chopped on it: to the paste mortar
			if (P.board >= 0 && g_onBoard >= 0 && NearScreen(BoardHandleAt(), mx, my, 1.8, 30.0f)) {
				if (g_ings[g_onBoard].chops == 0) {
					Toast(TrF("Chop the {} first: click over it with the knife", g_ings[g_onBoard].name));
					return;
				}
				g_hold = Hold::Board;
				g_carry = BoardHandleAt() + Vec3{ 0, 0, kBoardCarryZ - L::kBoardH };
				return;
			}
			// the paste mortar: its pestle (mashing), or the mortar with a paste in it (to a dish)
			if (P.paster >= 0) {
				const Vec3 top = g_mashTip + Vec3{ 0.2, 0.3, 1.0 }.Normalized() * L::kPestleLen;
				if (NearScreen(top, mx, my, 1.3, 24.0f) || (g_inPaster >= 0 && NearScreen(PasterAt() + Vec3{ 0, 0, PasteFloor() }, mx, my, L::kMortarIn * L::kPasteK * 0.6, 26.0f))) {
					g_hold = Hold::Mash;
					return;
				}
				if (g_inPaster >= 0 && NearScreen(PasterAt() + Vec3{ 0, 0, 2.0 }, mx, my, L::kMortarR * L::kPasteK + 0.5, 36.0f)) {
					const auto& r = g_flask->At(g_inPaster);
					if (r.ground < r.ChopLimit() + 0.03) {
						Toast(Tr("Mash it first: take the pestle and work it round the bowl"));
						return;
					}
					g_hold = Hold::Paster;
					g_carry = PasterAt();
					return;
				}
			}
			// the cork: picked up, carried to the vial's mouth to stopper it
			if (NearScreen(CorkAt(), mx, my, 1.0, 22.0f)) {
				if (!CanStopperNow()) {
					if (g_flask && g_flask->InRefinement()) {
						Toast(Tr("Finish the refinement stage before stoppering the vial"));
					} else {
						Toast(Tr("Nothing's been distilled into the vial yet"));
					}
					return;
				}
				g_hold = Hold::Cork;
				g_carry = CorkAt() + Vec3{ 0, 0, 3.0 };
				return;
			}
			// the vial (no modo Lua Psicodélica o Frasco Cristalizado fica acoplado sob o condensador)
			if (!IsPsychedelic() && NearScreen(g_vialAt + Vec3{ 0, 0, L::kVialH * 0.5 }, mx, my, 1.8, 26.0f)) {
				if (g_purifyVialDocked && g_flask && g_flask->Stage() == hb::RefineStage::Purify) {
					Toast(Tr("Keep the vial docked under the funnel spout until filtration finishes"));
					return;
				}
				g_hold = Hold::Vial;
				g_flask->SetVial(false);
				g_vialUnder = false;
				Audio::Take("clink_", 0.5f);
				return;
			}
			// the flask's stopper: picked up (out of the flask's mouth, if it's in) and carried
			if (NearScreen(HeadAt(), mx, my, 1.4, 26.0f)) {
				if (g_flask->HeadOn()) {
					g_flask->SetHead(false);
					Audio::Take("stopper_", 0.45f, 0.1f);
				}
				g_hold = Hold::Stopper;
				g_carry = HeadAt() + Vec3{ 0, 0, 1.0 };
				return;
			}
			// the pestle (by its handle, or anywhere in the mortar with something in it)
			if (NearScreen(PestleTop(), mx, my, 1.4, 26.0f) || (g_inMortar >= 0 && NearScreen(MortarAt() + Vec3{ 0, 0, FloorZ() }, mx, my, L::kMortarIn, 30.0f))) {
				g_hold = Hold::Pestle;
				return;
			}
			// the green mortar: its pestle (by its handle, or anywhere in it with berries in), or the bowl by its rim
			if (P.juicer >= 0) {
				const Vec3 top = g_muddleTip + Vec3{ 0.2, 0.3, 1.0 }.Normalized() * (L::kPestleLen * 0.85);
				if (NearScreen(top, mx, my, 1.3, 24.0f) || (g_inJuicer >= 0 && NearScreen(JuicerAt() + Vec3{ 0, 0, 0.6 }, mx, my, L::kJuicerR * 0.6, 26.0f))) {
					g_hold = Hold::Muddle;
					return;
				}
				if (g_inJuicer >= 0 && NearScreen(JuicerAt() + Vec3{ 0, 0, 0.8 }, mx, my, L::kJuicerR + 0.6, 34.0f)) {
					if (g_ings[g_inJuicer].squeezed < 0.05) {
						Toast(Tr("Crush them with the pestle first"));
						return;
					}
					g_hold = Hold::Juicer;
					g_carry = JuicerAt();
					return;
				}
			}
			// a dish with powder in it
			if (const int d = DishUnder(mx, my); d >= 0) {
				const int i = IngInDish(d);
				if (i >= 0 && g_ings[i].left > 0.02) {
					const bool concReagentDish = g_flask->Stage() == hb::RefineStage::Concentrate && g_flask->ReagentIndex() == i;
					if (g_flask->HeadOn() && !concReagentDish) {
						Toast(Tr("Take the stopper out of the flask to pour"));
						return;
					}
					g_hold = Hold::Dish;
					g_held = d;
					g_carry = DishAt(d) + Vec3{ 0, 0, kPourZ };
					Audio::Take("clink_", 0.4f);
					return;
				}
			}
			// an ingredient on the rack
			for (int i = 0; i < static_cast<int>(g_ings.size()); ++i) {
				if (IsIngredientHidden(i)) {
					continue;
				}
				if (g_ings[i].at == Ing::At::Rack && NearScreen(RackAt(i) + Vec3{ 0, 0, 1.0 }, mx, my, 2.6, 30.0f)) {
					if (g_inMortar >= 0 && g_ings[i].Grinds()) {
						Toast(Tr("Tip the mortar out into a dish first"));
						return;
					}
					if (g_onBoard >= 0 && g_ings[i].Chops()) {
						Toast(Tr("Tip the board out into the stone mortar first"));
						return;
					}
					g_hold = Hold::Ingredient;
					g_held = i;
					g_ings[i].at = Ing::At::Held;
					g_carry = RackAt(i) + Vec3{ 0, 0, kCarryZ };
					return;
				}
			}
			// the mortar, with a powder in it: carried to a dish
			if (g_inMortar >= 0 && OverMortar(mx, my)) {
				g_hold = Hold::Mortar;
				g_carry = MortarAt();
				return;
			}
		}

		// what's chopped, slid off the board's right end into the paste mortar
		void SpillBoard()
		{
			if (g_onBoard < 0 || g_inPaster >= 0) {
				return;
			}
			auto& in = g_ings[g_onBoard];
			in.at = Ing::At::Paster;
			g_inPaster = g_onBoard;
			g_fallT = 0.0;
			Audio::Take("squish_", 0.4f);
			Audio::Take("clink_", 0.3f);
			g_onBoard = -1;
		}

		// the held board: its middle and its tilt (held by its left end, tipped down to the right over the mortar)
		void BoardHeld(Vec3& a_mid, Quat& a_tilt)
		{
			a_tilt = RotY(Smooth(g_tipT) * 0.5);
			a_mid = g_carry + a_tilt.Rotate(Vec3{ L::kBoardW * 0.5 - 0.8, 0, 0 });
		}
		// (its right end, tipped: over the mortar)
		Vec3 BoardSpillEnd() { return g_carry + Vec3{ (L::kBoardW - 0.8) * 0.92, 0, 0 }; }

		void Drop(float mx, float my)
		{
			switch (g_hold) {
			case Hold::Ingredient:
				if (g_held >= 0 && g_ings[g_held].Juice()) {
					// berries: into the green mortar, to be crushed
					auto& in = g_ings[g_held];
					in.at = Ing::At::Rack;
					if (P.juicer >= 0 && g_inJuicer < 0 && NearScreen(JuicerAt() + Vec3{ 0, 0, 0.8 }, mx, my, L::kJuicerR + 0.6, 34.0f)) {
						in.at = Ing::At::Juicer;
						in.squeezed = 0.0;
						g_inJuicer = g_held;
						Audio::Take("squish_", 0.35f);
					} else if (g_inJuicer >= 0) {
						Toast(Tr("Tip the green mortar out into a dish first"));
					} else if (DishUnder(mx, my) >= 0 || OverMortar(mx, my)) {
						Toast(TrF("Crush the {} in the green mortar, with its own pestle", in.name));
					}
				} else if (g_held >= 0 && g_ings[g_held].Chops()) {
					// onto the cutting board, to be chopped
					auto& in = g_ings[g_held];
					in.at = Ing::At::Rack;
					if (P.board >= 0 && g_onBoard < 0 && NearScreen(BoardAt() + Vec3{ 0, 0, 0.5 }, mx, my, L::kBoardW * 0.5 + 0.6, 40.0f)) {
						in.at = Ing::At::Board;
						g_onBoard = g_held;
						in.cuts.clear();
						in.chops = 0;
						MakeBits(in);
						Audio::Take("clink_", 0.4f);
					} else if (g_onBoard >= 0) {
						Toast(Tr("Tip the board out into the stone mortar first"));
					} else if (DishUnder(mx, my) >= 0 || OverMortar(mx, my)) {
						Toast(TrF("Chop the {} on the board, with the knife", in.name));
					}
				} else if (g_held >= 0 && !g_ings[g_held].Grinds()) {
					// a liquid or a powder: straight into a dish
					auto&     in = g_ings[g_held];
					const int d = DishUnder(mx, my);
					in.at = Ing::At::Rack;
					if (d >= 0 && IngInDish(d) < 0) {
						in.at = Ing::At::Dish;
						in.dish = d;
						in.left = kDishFull;
						const float col[4] = { in.colour[0], in.colour[1], in.colour[2], 1.0f };
						const float dust[4] = { in.dust[0], in.dust[1], in.dust[2], 1.0f };
						if (in.Juice()) {
							// in the dish whole, to be squeezed: the juice comes as they're pressed
							in.left = 0.0;
							in.squeezed = 0.0;
							Audio::Take("squish_", 0.4f);
						} else if (in.egg) {
							// cracked on the rim: its own mesh, twice, each half cut at the middle
							in.crackT = 0.0;
							const auto& m = in.tried < static_cast<int>(in.meshes.size()) ? in.meshes[in.tried] : in.model;
							if (!m.empty()) {
								in.shellA = Scene::Add(m);
								in.shellB = Scene::Add(m);
								if (m == in.model) {
									Swaps(in.shellA, in.form);
									Swaps(in.shellB, in.form);
								}
								// drawn the way its whole was on the rack (a spider's egg shows only with its hidden and
								// effect-shader parts)
								if (in.relaxed) {
									Scene::Relax(in.shellA);
									Scene::Relax(in.shellB);
								}
								spdlog::info("Lab: cracked the {} ({}{})", in.name, m, in.relaxed ? ", relaxed" : "");
							}
							Audio::Take("egg_", 0.7f, 0.05f);
						} else {
							Spray(DishAt(d) + Vec3{ 0, 0, 2.5 }, in.Liquid() ? 10 : 24, in.Liquid() ? col : dust, 0.8, -1.0, in.Liquid() ? 0.12f : 0.08f, 0.9);
							if (in.Liquid()) {
								Audio::Take("plop_", 0.7f);  // (a powder goes onto its dish in silence)
							}
							if (in.Liquid()) {
								Audio::Take("clink_", 0.35f);  // (the stopper)
							}
						}
					} else if (d >= 0) {
						Toast(Tr("That dish already has something in it"));
					} else if (OverMortar(mx, my)) {
						Toast(TrF("No need to grind the {}: put it straight in a dish", in.name));
					}
				} else if (g_held >= 0) {
					auto& in = g_ings[g_held];
					if (DishUnder(mx, my) >= 0) {
						Toast(TrF("Grind the {} in the mortar first", in.name));
					}
					if (OverMortar(mx, my) && g_inMortar < 0) {
						in.at = Ing::At::Mortar;
						g_inMortar = g_held;
						g_pestleTip = MortarAt() + Vec3{ 0.8, 0.4, FloorZ() };
						Audio::Take("clink_", 0.6f);
					} else {
						in.at = Ing::At::Rack;
					}
				}
				break;
			case Hold::Mortar:
				if (g_overDish >= 0 && g_inMortar >= 0 && IngInDish(g_overDish) < 0) {
					auto& in = g_ings[g_inMortar];
					in.at = Ing::At::Dish;
					in.dish = g_overDish;
					in.left = kDishFull;
					const float col[4] = { in.dust[0], in.dust[1], in.dust[2], 1.0f };
					Spray(DishAt(g_overDish) + Vec3{ 0, 0, 3.0 }, 24, col, 1.0, -1.0, 0.08f, 0.9);  // (tipped out in silence)
					g_inMortar = -1;
				} else if (g_overDish >= 0) {
					Toast(Tr("That dish already has a powder in it"));
				}
				break;
			case Hold::Coal:
				// over the burner's cage: in it goes
				if (NearScreen(CoalTopAt() + Vec3{ 0, 0, 1.2 }, mx, my, L::kPanR + 1.6, 46.0f) ||
					std::hypot(g_carry.x - L::kBurnerX, g_carry.y - L::kBurnerY) < L::kPanR + 1.6) {
					if (g_brazier.AddCoal()) {
						Audio::Take("coal_", 0.7f);
						if (g_brazier.Lit()) {
							const float col[4] = { 1.0f, 0.55f, 0.18f, 1.0f };
							Spray(CoalTopAt() + Vec3{ 0, 0, 0.4 }, 10, col, 1.2, 2.0, 0.05f, -5.0, false, Render3D::Sprite::Kind::Ember, 0.9);
						}
					} else {
						Toast(Tr("The pan's full"));
					}
				}
				break;
			case Hold::Taper:
				g_taperLit = false;  // (pinched out, laid back down)
				break;
			case Hold::Board:
				// over the paste mortar: what's chopped tipped in, to be mashed
				if (g_overPaster && g_onBoard >= 0 && g_inPaster < 0) {
					SpillBoard();
				} else if (g_overPaster && g_onBoard >= 0) {
					Toast(Tr("Scrape the mortar out into a dish first"));
				} else if (g_overDish >= 0) {
					Toast(Tr("Mash it to a paste in the stone mortar first"));
				}
				break;
			case Hold::Paster:
				// over an empty dish: the paste scraped in
				if (g_overDish >= 0 && g_inPaster >= 0 && IngInDish(g_overDish) < 0) {
					auto& in = g_ings[g_inPaster];
					in.at = Ing::At::Dish;
					in.dish = g_overDish;
					in.left = kDishFull;
					const float col[4] = { in.dust[0], in.dust[1], in.dust[2], 1.0f };
					Spray(DishAt(g_overDish) + Vec3{ 0, 0, 2.5 }, 8, col, 0.5, -1.0, 0.09f, 0.9);  // (scraped in, in silence)
					g_inPaster = -1;
				} else if (g_overDish >= 0) {
					Toast(Tr("That dish already has something in it"));
				}
				break;
			case Hold::Juicer:
				// over an empty dish: the juice tipped in (as much as was crushed out)
				if (g_overDish >= 0 && g_inJuicer >= 0 && IngInDish(g_overDish) < 0) {
					auto& in = g_ings[g_inJuicer];
					in.at = Ing::At::Dish;
					in.dish = g_overDish;
					in.left = kDishFull * Clamp(in.squeezed, 0.0, 1.0);
					in.squeezed = 1.0;  // (what's left of the berries stays in the green mortar's dregs)
					const float col[4] = { in.colour[0], in.colour[1], in.colour[2], 1.0f };
					Spray(DishAt(g_overDish) + Vec3{ 0, 0, 3.0 }, 10, col, 0.6, -1.0, 0.12f, 0.9);
					Audio::Take("plop_", 0.6f);
					g_inJuicer = -1;
				} else if (g_overDish >= 0) {
					Toast(Tr("That dish already has something in it"));
				}
				break;
			case Hold::Stopper:
				// over the flask's mouth: pushed in, sealing it; anywhere else, laid back down on the base
				if (NearScreen(MouthAt(), mx, my, 1.8, 40.0f) || std::hypot(g_carry.x - L::kFlaskX, g_carry.y - L::kFlaskY) < 2.0) {
					if (!g_flask->AllIn()) {
						Toast(Tr("Every powder goes in before the flask's stoppered"));
						g_head = 0.0;
					} else if (g_flask->Stage() == hb::RefineStage::Concentrate) {
						Toast(Tr("Keep the flask open while concentrating with the extra reagent"));
						Audio::Play({ "ui_deny", 0.6f });
						g_head = 0.0;
					} else {
						g_flask->SetHead(true);
						g_head = 1.0;
						Audio::Take("stopper_", 0.7f);
					}
				} else {
					g_head = 0.0;
				}
				break;
			case Hold::Cork:
				// over the vial's mouth: pushed in, and the brew's done
				if (NearScreen(g_vialAt + Vec3{ 0, 0, L::kVialH + 0.4 }, mx, my, 1.4, 34.0f)) {
					g_corkIn = g_clock;
				}
				break;
			case Hold::Vial:
				{
					const bool inRefine = g_flask && g_flask->InRefinement();
					const Vec3 u = VialUnderAt();
					g_vialUnder = !inRefine && std::hypot(g_vialAt.x - u.x, g_vialAt.y - u.y) < 4.5;
					if (g_purifyVialDocked && g_flask && (g_flask->Stage() == hb::RefineStage::Purify || g_flask->Stage() == hb::RefineStage::Complete)) {
						g_vialAt = FilterDockVialAt();
					} else {
						g_vialAt = g_vialUnder ? u + Vec3{ 0, 0, kVialLift } : Vec3{ L::kVialAsideX, L::kVialAsideY, kVialLift };
					}
					g_flask->SetVial(g_vialUnder);
					Audio::Take("clink_", 0.6f);
				}
				break;
			case Hold::LampKnob:
				break;
			case Hold::StirRod:
				Audio::Take("clink_", 0.35f);
				break;
			case Hold::EvapDish:
				Audio::Take("clink_", 0.55f);
				break;
			case Hold::ReactCradle:
				break;
			case Hold::ReactPour:
				Audio::Take("clink_", 0.5f);
				break;
			case Hold::Dropper:
				if (g_overReact && g_flask && g_flask->AddCatalystDrop()) {
					Audio::Take("drip_", 0.65f, 0.08f);
					const float dropCol[4] = { 0.45f, 0.88f, 1.0f, 0.96f };
					Spray(ReactMouthAt() + Vec3{ 0, 0, 1.5 }, 3, dropCol, 0.12, -3.5, 0.11f, ReactMouthAt().z - 0.35);
				}
				break;
			case Hold::BrassScoop:
				g_scoopFull = false;
				Audio::Take("clink_", 0.35f);
				break;
			case Hold::FilterValve:
				break;
			case Hold::SublimDome:
				if (IsPsychedelic() && (NearScreen(SublimTrayAt() + Vec3{ 0, 0, 1.2 }, mx, my, 4.5, 56.0f) || std::hypot(g_carry.x - L::kSublimX, g_carry.y - L::kSublimY) < 5.0)) {
					g_flask->SetDomeClosed(true);
					Audio::Take("stopper_", 0.7f);
					if (!g_flask->DryBurnerLit()) {
						Toast(Tr("Crystal dome sealed! Light the taper at the candle and ignite the dry burner"));
					}
				}
				break;
			case Hold::PrismDial:
				g_heldPrism = -1;
				break;
			case Hold::DualValve:
				g_heldDual = -1;
				break;
			case Hold::SublimFlask:
				g_overCentVial = -1;
				g_sublimPourT = 0.0;
				Audio::Take("clink_", 0.4f);
				break;
			case Hold::CentCrank:
				g_crankDir = 0.0;
				g_crankArc = 0.0;
				break;
			case Hold::CentBrake:
				if (g_flask) {
					g_flask->SetCentrifugeBrake(0.0);
				}
				break;
			case Hold::CentVial:
				g_heldCentVial = -1;
				g_overVacFlask = false;
				g_centVialPourT = 0.0;
				Audio::Take("clink_", 0.4f);
				break;
			default:
				break;
			}
			g_hold = Hold::None;
			g_held = -1;
			g_overDish = -1;
			g_overPaster = false;
		}

		void Carry(float mx, float my, double dt)
		{
			double x = 0, y = 0;
			switch (g_hold) {
			case Hold::Ingredient:
				if (OnPlane(mx, my, kCarryZ, x, y)) {
					g_carry = { x, y, kCarryZ };
				}
				break;
			case Hold::Mortar:
				if (OnPlane(mx, my, 3.0, x, y)) {
					g_carry = { x, y, 3.0 };
				}
				g_overDish = DishUnder(mx, my);
				break;
			case Hold::Dish:
				{
					const double dishZ = (g_overEvap && g_flask && g_flask->Stage() == hb::RefineStage::Concentrate)
						? (L::kConcStandH + L::kEvapRim + 2.4)
						: kPourZ;
					if (OnPlane(mx, my, dishZ, x, y)) {
						g_carry = { x, y, dishZ };
					}
				}
				break;
			case Hold::Pan:
				{
					const int n = g_grabNotch + static_cast<int>(std::lround((mx - g_grabY) / (22.0 * (std::max)(0.3f, g_ui))));
					if (std::clamp(n, 0, hb::Brazier::kNotches - 1) != g_brazier.Notch()) {
						g_brazier.SetNotch(n);
						Audio::Take("knob_", 0.55f);
					}
				}
				break;
			case Hold::Coal:
				if (OnPlane(mx, my, CoalTopAt().z + 1.5, x, y)) {
					g_carry = { x, y, CoalTopAt().z + 1.5 };
				}
				break;
			case Hold::Taper:
				{
					// held by its end: the mouse at your fingers, its tip out ahead of them (what lights). The tip at the
					// candle's flame's height by the candle, the coals' over the burner (between, between)
					const Vec3 d = TaperHeldQ().Rotate(Vec3{ kTaperGrip, 0, 0 });
					double     z = g_carry.z;
					for (int it = 0; it < 3; ++it) {
						if (!OnPlane(mx, my, z - d.z, x, y)) {
							break;
						}
						const double tx = x + d.x, ty = y + d.y;
						const Vec3   cf = CandleFlameAt();
						const double dc = std::hypot(tx - cf.x, ty - cf.y), db = std::hypot(tx - L::kBurnerX, ty - L::kBurnerY);
						const Vec3   li = LampIgniteAt();
						const double dl = P.spiritLamp >= 0 ? std::hypot(tx - li.x, ty - li.y) : 1e9;
						if (dl < db && dl < 7.5) {
							const double wl = Smooth(Clamp(dc / (std::max)(0.01, dc + dl) * 1.6 - 0.3, 0.0, 1.0));
							z = cf.z + (li.z - cf.z) * wl;
						} else {
							const double w = Smooth(Clamp(dc / (std::max)(0.01, dc + db) * 1.6 - 0.3, 0.0, 1.0));
							z = cf.z + (CoalTopAt().z + 0.4 - cf.z) * w;
						}
					}
					if (OnPlane(mx, my, z - d.z, x, y)) {
						g_carry = { x + d.x, y + d.y, z };
					}
				}
				break;
			case Hold::Juicer:
			case Hold::Board:
			case Hold::Paster:
				{
					// (the board held up high, over the mortar's rim)
					const double cz = g_hold == Hold::Board ? kBoardCarryZ : 3.0;
					if (OnPlane(mx, my, cz, x, y)) {
						g_carry = { x, y, cz };
					}
				}
				g_overDish = DishUnder(mx, my);
				// (the board's right end over the paste mortar: it tips to the right and its pieces slide off into it)
				g_overPaster = g_hold == Hold::Board &&
				               std::hypot(BoardSpillEnd().x - L::kPasteX, BoardSpillEnd().y - L::kPasteY) < L::kMortarR * L::kPasteK + 1.6;
				if (g_overPaster) {
					g_overDish = -1;
				}
				break;
			case Hold::Mash:
				// round the paste mortar's bowl: the pieces mashed down to a paste
				if (OnPlane(mx, my, PasteFloor(), x, y)) {
					const Vec3   c = PasterAt() + Vec3{ 0, 0, PasteFloor() };
					Vec3         d{ x - c.x, y - c.y, 0.0 };
					const double r = std::hypot(d.x, d.y), lim = L::kMortarIn * L::kPasteK - 0.9;
					if (r > lim) {
						d = d * (lim / r);
					}
					const Vec3   next = c + d;
					const double moved = std::hypot(next.x - g_mashTip.x, next.y - g_mashTip.y);
					g_mashTip = next;
					if (g_inPaster >= 0 && moved > 0.0) {
						auto& r2 = g_flask->At(g_inPaster);
						r2.Grind((std::min)(moved, 40.0 * dt), 1.0);
						g_travel += moved;
						if (g_travel > 2.6) {
							g_travel = 0.0;
							Audio::Take("mash_", 0.45f, 0.1f);
							const auto& pw = g_ings[g_inPaster].dust;
							const float col[4] = { pw[0], pw[1], pw[2], 1.0f };
							Spray(g_mashTip + Vec3{ 0, 0, 0.3 }, 2, col, 0.5, 0.8, 0.06f, PasteFloor());
						}
					}
				}
				break;
			case Hold::Muddle:
				if (OnPlane(mx, my, JuicerFloor(), x, y)) {
					const Vec3   c = JuicerAt() + Vec3{ 0, 0, JuicerFloor() };
					Vec3         d{ x - c.x, y - c.y, 0.0 };
					const double r = std::hypot(d.x, d.y), lim = L::kMortarIn * JuicerK() - 0.6;
					if (r > lim) {
						d = d * (lim / r);
					}
					const Vec3   next = c + d;
					const double moved = std::hypot(next.x - g_muddleTip.x, next.y - g_muddleTip.y);
					g_muddleTip = next;
					if (g_inJuicer >= 0 && moved > 0.0) {
						auto& in = g_ings[g_inJuicer];
						in.squeezed = (std::min)(1.0, in.squeezed + (std::min)(moved, 40.0 * dt) * 0.012);
						g_travel += moved;
						if (g_travel > 2.4) {
							g_travel = 0.0;
							Audio::Take("squish_", 0.5f, 0.1f);
							const float col[4] = { in.colour[0], in.colour[1], in.colour[2], 1.0f };
							Spray(g_muddleTip + Vec3{ 0, 0, 0.4 }, 3, col, 1.2, 2.0, 0.08f, 0.6);
						}
					}
				}
				break;
			case Hold::Stopper:
				if (OnPlane(mx, my, L::kNeckTop + 1.2, x, y)) {
					g_carry = { x, y, L::kNeckTop + 1.2 };
				}
				break;
			case Hold::Cork:
				if (OnPlane(mx, my, L::kVialH + 1.5, x, y)) {
					g_carry = { x, y, L::kVialH + 1.5 };
				}
				break;
			case Hold::Vial:
				if (g_flask && g_flask->InRefinement()) {
					double carryZ = 4.6;
					if (g_overEvap) {
						carryZ = L::kConcStandH + L::kEvapRim + 3.8;
					} else if (g_overReact) {
						carryZ = ReactMouthAt().z + 4.8;
					} else if (g_overFunnel) {
						carryZ = L::kFunnelTopZ + 4.8;
					}
					if (OnPlane(mx, my, carryZ, x, y)) {
						g_vialAt = { Clamp(x, -6.0, L::kSpoutX + 6.0), Clamp(y, L::kVialAsideY - 2.0, L::kConcY + 4.5), carryZ };
					}
				} else if (OnPlane(mx, my, 0.0, x, y)) {
					g_vialAt = { Clamp(x, L::kSpoutX - 6.0, L::kSpoutX + 6.0), Clamp(y, L::kVialAsideY - 2.0, L::kSpoutY + 2.0), kVialLift };
				}
				break;
			case Hold::ReactCradle:
				{
					// Arrastar mouse para baixo (my aumenta) mergulha no banho de gelo; para cima ergue!
					const double d = Clamp(g_grabDepth + (my - g_grabY) / (155.0 * (std::max)(0.4f, g_ui)), 0.0, 1.0);
					g_flask->SetStabDepth(d);
				}
				break;
			case Hold::ReactPour:
				if (OnPlane(mx, my, L::kVialH + 4.2, x, y)) {
					g_carry = { Clamp(x, -6.0, 28.0), Clamp(y, -15.0, 14.0), L::kVialH + 4.2 };
				}
				break;
			case Hold::Dropper:
				{
					const double dz = g_overReact ? (ReactMouthAt().z + 2.2) : 6.0;
					if (OnPlane(mx, my, dz, x, y)) {
						g_carry = { Clamp(x, -10.0, 16.0), Clamp(y, -14.0, 14.0), dz };
					}
				}
				break;
			case Hold::BrassScoop:
				{
					const double sz = g_overFunnel ? (L::kFunnelTopZ + 2.2) : 6.5;
					if (OnPlane(mx, my, sz, x, y)) {
						g_carry = { Clamp(x, -10.0, 16.0), Clamp(y, -14.0, 14.0), sz };
					}
					if (!g_scoopFull && std::hypot(g_carry.x - L::kMediaBowlX, g_carry.y - L::kMediaBowlY) < 2.6) {
						g_scoopFull = true;
						Audio::Take("coal_", 0.45f);
					}
				}
				break;
			case Hold::FilterValve:
				{
					const int n = g_grabValveNotch + static_cast<int>(std::lround((mx - g_grabY) / (22.0 * (std::max)(0.3f, g_ui))));
					const int clamped = std::clamp(n, 0, hb::Flask::kValveNotches - 1);
					if (clamped != g_flask->FilterValve()) {
						g_flask->SetFilterValve(clamped);
						Audio::Take("knob_", 0.5f);
					}
				}
				break;
			case Hold::SublimDome:
				if (OnPlane(mx, my, 5.4, x, y)) {
					g_carry = { Clamp(x, -14.0, 22.0), Clamp(y, -8.0, 14.0), 5.4 };
				}
				break;
			case Hold::PrismDial:
				if (g_heldPrism >= 0 && g_heldPrism < 3 && g_flask) {
					const double v = Clamp(g_grabPrismVal + (mx - g_grabY) / (155.0 * (std::max)(0.4f, g_ui)), 0.0, 1.0);
					g_flask->SetPrism(g_heldPrism, v);
				}
				break;
			case Hold::DualValve:
				if ((g_heldDual == 0 || g_heldDual == 1) && g_flask) {
					const double v = Clamp(g_grabDualVal + (mx - g_grabY) / (145.0 * (std::max)(0.4f, g_ui)), 0.0, 1.0);
					g_flask->SetDualValve(g_heldDual, v);
				}
				break;
			case Hold::SublimFlask:
				if (g_flask) {
					// Verifica sobre qual dos 2 tubos ainda não cheios da Centrífuga o mouse está
					int overV = -1;
					for (int k = 0; k < 2; ++k) {
						if (g_flask->CentVialFill(k) < 0.99 && NearScreen(CentVialSlotAt(k) + Vec3{ 0, 0, 1.8 }, mx, my, 2.8, 48.0f)) {
							overV = k;
							break;
						}
					}
					g_overCentVial = overV;
					const double cz = overV >= 0 ? (CentVialSlotAt(overV).z + 4.8) : 5.8;
					if (OnPlane(mx, my, cz, x, y)) {
						g_carry = { Clamp(x, -2.0, 29.0), Clamp(y, -8.0, 14.0), cz };
					}
				}
				break;
			case Hold::CentCrank:
				if (g_flask) {
					// Giro circular REAL em torno do pivô projetado da manivela: arrastar esquerda-direita não funciona!
					float pivX = mx, pivY = my;
					Scene::Project(CentCrankAt() + Vec3{ 0, -0.3, 0.9 }, pivX, pivY);
					const double rx = static_cast<double>(mx - pivX);
					const double ry = static_cast<double>(my - pivY);
					const double radius = std::hypot(rx, ry);
					if (radius >= 12.0 * static_cast<double>((std::max)(0.4f, g_ui))) {
						const double ang = std::atan2(ry, rx);
						double dAng = ang - g_crankLastAng;
						while (dAng > kPi) dAng -= 2.0 * kPi;
						while (dAng < -kPi) dAng += 2.0 * kPi;
						g_crankLastAng = ang;
						const double absA = std::abs(dAng);
						if (absA > 0.015 && absA < 1.35) {
							const double sgn = dAng > 0.0 ? 1.0 : -1.0;
							if (g_crankDir == 0.0 || g_crankDir == sgn) {
								g_crankDir = sgn;
								g_crankArc = (std::min)(4.0, g_crankArc + absA);
								g_crankAngle += dAng;
								// Só acelera o volante depois de um arco circular consistente (~26 graus no mesmo sentido)!
								if (g_crankArc >= 0.45) {
									g_flask->CrankCentrifuge(absA * 1.45, dt);
									if (g_clock > g_crankSoundT) {
										g_crankSoundT = g_clock + (0.28 - 0.14 * Clamp(g_flask->CentRpm(), 0.0, 1.0));
										Audio::Take("knob_", 0.34f, 0.14f);
									}
								}
							} else {
								// Inverteu direção (ex: vai-e-vem lateral): quebra o embalo circular!
								g_crankDir = sgn;
								g_crankArc = 0.0;
							}
						}
					}
				}
				break;
			case Hold::CentBrake:
				if (g_flask) {
					// Arrastar mouse para baixo (my aumenta) puxa o freio suavemente (0..1)
					const double b = Clamp(g_grabBrake + (my - g_grabY) / (150.0 * (std::max)(0.4f, g_ui)), 0.0, 1.0);
					g_flask->SetCentrifugeBrake(b);
				}
				break;
			case Hold::CentVial:
				if (g_flask && (g_heldCentVial == 0 || g_heldCentVial == 1)) {
					g_overVacFlask = NearScreen(VacFlaskAt() + Vec3{ 0, 0, 2.5 }, mx, my, 3.2, 54.0f);
					const double cz = g_overVacFlask ? (VacFlaskAt().z + 5.6) : 6.0;
					if (OnPlane(mx, my, cz, x, y)) {
						g_carry = { Clamp(x, 6.0, 30.0), Clamp(y, -14.0, 13.0), cz };
					}
				}
				break;
			case Hold::LampKnob:
				{
					const int n = g_grabLampNotch + static_cast<int>(std::lround((mx - g_grabY) / (22.0 * (std::max)(0.3f, g_ui))));
					const int clamped = std::clamp(n, 0, hb::Flask::kLampNotches - 1);
					if (clamped != g_flask->LampNotch()) {
						g_flask->SetLampNotch(clamped);
						Audio::Take("knob_", 0.5f);
					}
				}
				break;
			case Hold::StirRod:
				if (OnPlane(mx, my, EvapFloorZ(), x, y)) {
					const Vec3   c = EvapRestAt() + Vec3{ 0, 0, L::kEvapFloor + 0.35 };
					Vec3         d{ x - c.x, y - c.y, 0.0 };
					const double r = std::hypot(d.x, d.y), lim = L::kEvapInR - 0.55;
					if (r > lim) {
						d = d * (lim / r);
					}
					const Vec3   next = c + d;
					const double moved = std::hypot(next.x - g_stirTip.x, next.y - g_stirTip.y);
					g_stirTip = next;
					if (moved > 0.0 && g_flask) {
						const double capped = (std::min)(moved, 45.0 * dt);
						g_flask->Stir(capped, dt);
						g_stirAngle += capped * 0.45;
						if (g_clock > g_stirSoundT && moved > 0.04) {
							g_stirSoundT = g_clock + 0.42;
							Audio::Take("pourliq_", 0.28f, 0.15f);
						}
					}
				}
				break;
			case Hold::EvapDish:
				if (OnPlane(mx, my, L::kVialH + 4.8, x, y)) {
					g_carry = { Clamp(x, -8.0, 28.0), Clamp(y, -15.0, 14.0), L::kVialH + 4.8 };
				}
				break;
			case Hold::Pestle:
				if (OnPlane(mx, my, FloorZ(), x, y)) {
					Vec3         want{ x, y, FloorZ() };
					const Vec3   c = MortarAt() + Vec3{ 0, 0, FloorZ() };
					Vec3         d = want - c;
					const double r = std::hypot(d.x, d.y), lim = L::kMortarIn - 0.9;
					if (r > lim) {
						d = d * (lim / r);
					}
					const Vec3   next = c + Vec3{ d.x, d.y, 0.0 };
					const double moved = std::hypot(next.x - g_pestleTip.x, next.y - g_pestleTip.y);
					g_pestleTip = next;
					if (g_inMortar >= 0 && moved > 0.0) {
						auto& r2 = g_flask->At(g_inMortar);
						r2.Grind((std::min)(moved, 40.0 * dt), 0.8);
						g_travel += moved;
						if (g_travel > 2.6) {
							g_travel = 0.0;
							Audio::Take("grind_", static_cast<float>(0.45 + 0.4 * Clamp(moved / (dt * 20.0 + 1e-6), 0.0, 1.0)));
							if (r2.ground > 0.2) {
								const auto& pw = g_ings[g_inMortar].dust;
								const float col[4] = { pw[0], pw[1], pw[2], 0.9f };
								Spray(g_pestleTip + Vec3{ 0, 0, 0.3 }, 2, col, 0.6, 1.0, 0.05f, FloorZ());
							}
						}
					}
				}
				break;
			default:
				break;
			}
		}

		void Cancel()
		{
			if (g_hold == Hold::Ingredient && g_held >= 0) {
				g_ings[g_held].at = Ing::At::Rack;
			}
			g_hold = Hold::None;
			g_held = -1;
			g_overDish = -1;
		}

		void HandleInput(double dt)
		{
			float mx = 0, my = 0;
			Overlay::MousePos(mx, my);
			for (const auto& p : Overlay::TakePresses()) {
				if (g_soundBox) {
					continue;  // (the sound panel's up: the bench waits)
				}
				if (p.button == 1 && p.down) {
					Cancel();
					continue;
				}
				if (p.button != 0) {
					continue;
				}
				if (p.down) {
					if (!p.onUi && g_hold == Hold::None) {
						Grab(p.x, p.y);
					}
				} else if (g_hold != Hold::None) {
					Drop(p.x, p.y);
				}
			}
			if (g_hold != Hold::None && !Overlay::ButtonHeld(0)) {
				Drop(mx, my);  // a release that never arrived
			}
			if (g_hold != Hold::None) {
				Carry(mx, my, dt);
			}
			g_overFlask = !IsPsychedelic() && g_hold == Hold::Dish && OverMouth(mx, my) && !g_flask->HeadOn() && g_flask->Stage() != hb::RefineStage::Concentrate;
			g_overTray  = IsPsychedelic() && g_hold == Hold::Dish && !g_flask->DomeClosed() && g_flask->PsychedelicStep() == hb::PsyStep::LoadPowders && OverSublimTray(mx, my);
			g_overEvap = (g_hold == Hold::Vial && g_flask->Stage() == hb::RefineStage::Concentrate && g_flask->ConcentrateStep() == hb::ConcStep::PourBase && OverEvap(mx, my)) ||
			             (g_hold == Hold::Dish && g_flask->Stage() == hb::RefineStage::Concentrate && g_flask->ConcentrateStep() == hb::ConcStep::AddReagent && OverEvap(mx, my));
			g_overReact = (g_hold == Hold::Vial && g_flask->Stage() == hb::RefineStage::Stabilize && g_flask->StabilizeStep() == hb::StabStep::PourToReact && OverReactMouth(mx, my)) ||
			              (g_hold == Hold::Dropper && g_flask->Stage() == hb::RefineStage::Stabilize && g_flask->StabilizeStep() == hb::StabStep::Balance && OverReactMouth(mx, my));
			g_overFunnel = (g_hold == Hold::BrassScoop && g_flask->Stage() == hb::RefineStage::Purify && g_flask->PurifyStepState() == hb::PurifyStep::BuildFilter && OverFunnelTop(mx, my)) ||
			               (g_hold == Hold::Vial && g_flask->Stage() == hb::RefineStage::Purify && g_flask->PurifyStepState() == hb::PurifyStep::PourToFunnel && OverFunnelTop(mx, my));
			g_overVial = (g_hold == Hold::EvapDish && g_flask->Stage() == hb::RefineStage::Concentrate && g_flask->ConcentrateStep() == hb::ConcStep::PourBack && OverVialMouth(mx, my)) ||
			             (g_hold == Hold::ReactPour && g_flask->Stage() == hb::RefineStage::Stabilize && g_flask->StabilizeStep() == hb::StabStep::PourBack && OverVialMouth(mx, my));
			// the knife follows the mouse over the board (not over its handle end)
			g_knifeOn = false;
			if (g_hold == Hold::None && P.knife >= 0 && g_onBoard >= 0) {
				double x = 0, y = 0;
				if (OnPlane(mx, my, BoardTop() + 1.0, x, y) && std::abs(y - L::kBoardY) < L::kBoardD * 0.5 + 0.5 &&
					x > L::kBoardX - L::kBoardW * 0.5 + 2.0 && x < L::kBoardX + L::kBoardW * 0.5) {
					g_knifeOn = true;
					if (g_knifeAnim < 0.0) {
						g_knifeX = Clamp(x, L::kBoardX - L::kBoardW * 0.5 + 2.0, L::kBoardX + L::kBoardW * 0.5 - 0.8);
					}
				}
			}
		}

		// ---------------------------------------------------------------- every frame: the lab moves
		void Step(double dt)
		{
			if (!g_flask) {
				return;
			}
			g_brazier.Step(dt);
			g_flask->Step(dt, g_brazier.Flame());
			g_fallT += dt;
			if (g_hold == Hold::Board && g_overPaster && g_tipT > 0.75) {
				SpillBoard();  // (tipped far enough: off it slides)
			}
			// the knife's chop lands a moment after the click
			if (g_knifeAnim >= 0.0) {
				g_knifeAnim += dt;
				if (!g_knifeCut && g_knifeAnim >= 0.06) {
					g_knifeCut = true;
					g_chopAt = g_clock;
					const double rel = g_knifeX - L::kBoardX;
					if (g_onBoard >= 0 && std::abs(rel) < kChopLen * 0.5 - 0.15) {
						auto& in = g_ings[g_onBoard];
						bool  closeBy = false;
						for (double c : in.cuts) {
							closeBy |= std::abs(c - rel) < 0.3;
						}
						if (static_cast<int>(in.cuts.size()) >= kMaxBits - 1) {
							Toast(Tr("Chopped small enough: tip it into the stone mortar"));
							Audio::Take("chop_", 0.4f, 0.08f);
						} else if (closeBy) {
							Audio::Take("chop_", 0.4f, 0.08f);  // (the same cut again: the board)
						} else {
							in.cuts.push_back(rel);
							g_flask->At(g_onBoard).Chop();
							++in.chops;
							Audio::Take("chop_", 0.8f, 0.08f);
							const float col[4] = { in.dust[0], in.dust[1], in.dust[2], 1.0f };
							Spray(Vec3{ g_knifeX, L::kBoardY, BoardTop() + 0.3 }, 3, col, 0.8, 1.2, 0.06f, BoardTop());
						}
					} else {
						Audio::Take("chop_", 0.4f, 0.08f);
					}
				}
				if (g_knifeAnim > 0.2) {
					g_knifeAnim = -1.0;
				}
			}
			// the taper: lit by holding its end in the candle's flame a moment; it lights the coals it's held over
			if (g_hold == Hold::Taper) {
				bool atFlame = false;
				for (const auto& c : CandleFlames()) {
					atFlame |= std::hypot(g_carry.x - c.x, g_carry.y - c.y) < 1.0 && std::abs(g_carry.z - c.z) < 1.2;
				}
				if (!g_taperLit && atFlame) {
					g_taperHeld += dt;
					if (g_taperHeld > 0.5) {
						g_taperLit = true;
						Audio::Take("light_", 0.6f, 0.08f);  // (the taper catching at the candle)
					}
				}
				if (g_taperLit && std::hypot(g_carry.x - L::kBurnerX, g_carry.y - L::kBurnerY) < L::kPanR + 0.8) {
					if (!g_brazier.Lit()) {
						if (g_brazier.Light()) {
							Audio::Play({ "ignite", 0.8f });
							const float col[4] = { 1.0f, 0.6f, 0.2f, 1.0f };
							Spray(CoalTopAt() + Vec3{ 0, 0, 0.3 }, 14, col, 0.8, 2.5, 0.05f, -5.0, false, Render3D::Sprite::Kind::Ember, 1.0);
						} else if (g_toast.empty() || g_clock - g_toastAt > 2.0) {
							Toast(Tr("Put some charcoal in the pan first"));
						}
					}
				}
				// Acender a lamparina a óleo: encostando ao lado da rosca serrilhada ou sob o cadinho
				if (g_taperLit && P.spiritLamp >= 0 && !g_flask->LampLit()) {
					const Vec3   li = LampIgniteAt();
					const Vec3   lk = LampKnobAt();
					const bool nearLamp = std::hypot(g_carry.x - L::kConcX, g_carry.y - L::kConcY) < 2.4 ||
					                      std::hypot(g_carry.x - li.x, g_carry.y - li.y) < 2.4 ||
					                      std::hypot(g_carry.x - lk.x, g_carry.y - lk.y) < 2.4;
					if (nearLamp) {
						g_flask->LightLamp();
						Audio::Play({ "ignite", 0.75f });
						const float col[4] = { 1.0f, 0.72f, 0.28f, 1.0f };
						Spray(LampWickAt() + Vec3{ 0, 0, 0.2 }, 10, col, 0.7, 2.2, 0.05f, -5.0, false, Render3D::Sprite::Kind::Ember, 0.8);
					}
				}
				// Acender o queimador seco da Câmara de Sublimação Lunar (Lua Psicodélica)
				if (g_taperLit && IsPsychedelic() && !g_flask->DryBurnerLit()) {
					const Vec3 bi = SublimBurnerIgniteAt();
					const bool nearSublim = std::hypot(g_carry.x - bi.x, g_carry.y - bi.y) < 3.6 ||
					                        std::hypot(g_carry.x - L::kSublimX, g_carry.y - L::kSublimY) < 4.5;
					if (nearSublim) {
						if (g_flask->IgniteDryBurner()) {
							Audio::Play({ "ignite", 0.85f });
							const float col[4] = { 0.88f, 0.36f, 1.0f, 1.0f };
							Spray(SublimTrayAt() + Vec3{ 0, 0, 0.4 }, 16, col, 1.1, 2.6, 0.07f, -5.0, false, Render3D::Sprite::Kind::Ember, 1.0);
							if (g_flask->PsychedelicStep() == hb::PsyStep::TunePrisms) {
								Toast(Tr("Lunar sublimation begun! Align all 3 prisms through the psychedelic haze"));
							} else {
								Toast(Tr("Dry burner ignited! Now seal the crystal dome over the lunar tray"));
							}
						} else if (g_toast.empty() || g_clock - g_toastAt > 2.0) {
							Toast(Tr("Pour all dry powders into the lunar tray before igniting"));
						}
					}
				}
			}
			// a fire spell cast at the coals: they catch as it reaches them
			if (g_castT >= 0.0 && !g_castLit && g_clock - g_castT > 0.45) {
				g_castLit = true;
				if (IsPsychedelic()) {
					if (g_flask->IgniteDryBurner()) {
						Audio::Play({ "ignite", 0.9f });
						const float col[4] = { 0.88f, 0.36f, 1.0f, 1.0f };
						Spray(SublimTrayAt() + Vec3{ 0, 0, 0.4 }, 20, col, 1.2, 2.8, 0.07f, -5.0, false, Render3D::Sprite::Kind::Ember, 1.0);
					}
				} else if (g_brazier.Light()) {
					Audio::Play({ "ignite", 0.9f });
					const float col[4] = { 1.0f, 0.6f, 0.2f, 1.0f };
					Spray(CoalTopAt() + Vec3{ 0, 0, 0.3 }, 20, col, 1.2, 3.0, 0.05f, -5.0, false, Render3D::Sprite::Kind::Ember, 1.0);
				}
			}
			const double headWant = g_flask->HeadOn() ? 1.0 : 0.0;
			g_head += Clamp(headWant - g_head, -dt * 2.5, dt * 2.5);
			const double domeWant = (IsPsychedelic() && g_flask->DomeClosed()) ? 1.0 : 0.0;
			g_domeT += Clamp(domeWant - g_domeT, -dt * 3.0, dt * 3.0);

			// the held dish tips over the flask (ciclo base), copper crucible (Concentrar) or lunar tray (Lua Psicodélica)
			const bool dishOverTarget = g_overFlask || (g_hold == Hold::Dish && (g_overEvap || g_overTray));
			g_pourT += Clamp((dishOverTarget ? 1.0 : 0.0) - g_pourT, -dt * 4.0, dt * 4.0);
			if (g_hold == Hold::Dish && g_held >= 0 && g_pourT > 0.6) {
				const int i = IngInDish(g_held);
				if (i >= 0 && g_ings[i].left > 0.0) {
					const double amt = (std::min)(g_ings[i].left, kPourRate * dt);
					const bool   toTray = g_overTray && IsPsychedelic();
					const bool   toEvap = g_overEvap && g_flask->Stage() == hb::RefineStage::Concentrate;
					const bool   ok = toTray ? g_flask->PourToTray(i, amt) : (toEvap ? g_flask->PourReagentToEvap(i, amt) : g_flask->Pour(i, amt));
					if (ok) {
						g_ings[i].left -= amt;
						if (toEvap && g_flask->ConcentrateStep() != hb::ConcStep::AddReagent) {
							g_ings[i].left = 0.0;  // esvazia o pratinho completamente ao concluir o reagente extra
						}
						if (toTray && g_flask->At(i).dosed >= 0.72) {
							g_ings[i].left = 0.0;  // esvazia o pratinho completamente assim que a dose seca completa!
						}
						const auto&  in = g_ings[i];
						const float* c3 = in.Liquid() ? in.colour : in.dust;
						const float  col[4] = { c3[0], c3[1], c3[2], 1.0f };
						if (toTray) {
							const Vec3 dropFrom = SublimTrayAt() + Vec3{ 0.0, 0.0, 2.2 };
							Spray(dropFrom, 4, col, 0.30, -2.6, 0.065f, L::kSublimTrayZ + 0.32);
						} else if (toEvap) {
							const Vec3 dropFrom = EvapRestAt() + Vec3{ 0.0, 0.0, L::kEvapRim + 0.9 };
							Spray(dropFrom, 3, col, 0.22, -2.8, in.Liquid() ? 0.1f : 0.06f, L::kConcStandH + L::kEvapFloor + 0.85);
						} else {
							Spray(g_carry + Vec3{ (MouthAt().x - g_carry.x) * 0.3, (MouthAt().y - g_carry.y) * 0.3, -0.6 }, 3, col, 0.4, -2.0, in.Liquid() ? 0.1f : 0.06f, MouthAt().z - 1.0);
						}
					}
				}
			}
			// Fumacinha sutil na boca do balão enquanto um ingrediente está dissolvendo na água quente
			if (!IsPsychedelic() && g_flask->Stage() == hb::RefineStage::None && !g_flask->HeadOn()) {
				const int dis = g_flask->ActiveDissolvingIndex();
				if (dis >= 0 && dis < static_cast<int>(g_ings.size()) && g_flask->Temp() >= 0.40) {
					g_dissolveSmokeT += dt;
					if (g_dissolveSmokeT >= 0.16) {
						g_dissolveSmokeT = 0.0;
						const auto&  in = g_ings[dis];
						const float* c3 = in.Liquid() ? in.colour : in.dust;
						const float  fade = static_cast<float>(Clamp(1.0 - g_flask->At(dis).dissolved * 0.55, 0.25, 1.0));
						const float  smokeCol[4] = {
							0.45f + c3[0] * 0.55f,
							0.45f + c3[1] * 0.55f,
							0.45f + c3[2] * 0.55f,
							0.26f * fade
						};
						Spray(MouthAt() + Vec3{ 0.0, 0.0, 0.35 }, 2, smokeCol, 0.32, 1.35, 0.44f, 0.0, false, Render3D::Sprite::Kind::Smoke, 1.25);
					}
				} else {
					g_dissolveSmokeT = 0.0;
				}
			}
			// Estações dedicadas pós-poção: frasco despejando a poção base no alvo ativo (Cadinho / Frasco de Reação / Funil)
			const bool vialToEvap   = g_hold == Hold::Vial && g_overEvap   && g_flask->Stage() == hb::RefineStage::Concentrate && g_flask->ConcentrateStep() == hb::ConcStep::PourBase;
			const bool vialToReact  = g_hold == Hold::Vial && g_overReact  && g_flask->Stage() == hb::RefineStage::Stabilize   && g_flask->StabilizeStep()   == hb::StabStep::PourToReact;
			const bool vialToFunnel = g_hold == Hold::Vial && g_overFunnel && g_flask->Stage() == hb::RefineStage::Purify      && g_flask->PurifyStepState() == hb::PurifyStep::PourToFunnel;
			const bool vialPouring  = vialToEvap || vialToReact || vialToFunnel;
			g_vialPourT += Clamp((vialPouring ? 1.0 : 0.0) - g_vialPourT, -dt * 4.5, dt * 4.5);
			if (vialPouring && g_vialPourT > 0.55) {
				const float col[4] = { g_brew.colour[0], g_brew.colour[1], g_brew.colour[2], 0.92f };
				bool poured = false;
				Vec3 dropFrom{};
				double floorZ = 1.0;
				if (vialToEvap) {
					poured = g_flask->PourBaseToEvap(0.65 * dt);
					dropFrom = EvapRestAt() + Vec3{ 0.0, 0.0, L::kEvapRim + 1.8 };
					floorZ = EvapFloorZ() + 0.55;
				} else if (vialToReact) {
					poured = g_flask->PourBaseToReact(0.65 * dt);
					dropFrom = ReactMouthAt() + Vec3{ 0.0, 0.0, 1.9 };
					floorZ = ReactMouthAt().z - 0.35;  // morre dentro do gargalo do frasco de reação, sem atravessar até a bacia de gelo!
				} else if (vialToFunnel) {
					poured = g_flask->PourBaseToFunnel(0.65 * dt);
					dropFrom = FilterFunnelTopAt() + Vec3{ 0.0, 0.0, 1.9 };
					floorZ = L::kFunnelTopZ - 0.95;  // morre dentro do cone superior do funil, sem atravessar o filtro!
					if (g_flask->PurifyStepState() == hb::PurifyStep::FilterRun) {
						// Encaixa o frasco automaticamente sob o bico da torre de filtragem!
						g_purifyVialDocked = true;
						g_vialAt = FilterDockVialAt();
						g_hold = Hold::None;
						Audio::Take("clink_", 0.65f);
						Toast(Tr("Potion poured! Vial docked under spout — open the valve slowly to filter"));
					}
				}
				if (poured) {
					Spray(dropFrom, 2, col, 0.16, -3.2, 0.11f, floorZ);
					if (g_clock > g_pourSound) {
						g_pourSound = g_clock + 0.55;
						Audio::Take("pourliq_", 0.55f, 0.1f);
					}
				}
			}
			// Estação de Concentração: cadinho despejando o elixir concentrado de volta no frasco (PourBack)
			const bool evapPouring = g_hold == Hold::EvapDish && g_overVial && g_flask->Stage() == hb::RefineStage::Concentrate && g_flask->ConcentrateStep() == hb::ConcStep::PourBack;
			g_evapPourT += Clamp((evapPouring ? 1.0 : 0.0) - g_evapPourT, -dt * 4.5, dt * 4.5);
			if (evapPouring && g_evapPourT > 0.55) {
				if (g_flask->PourEvapToVial(0.65 * dt)) {
					const float col[4] = {
						(std::min)(1.0f, g_brew.colour[0] + 0.25f),
						(std::min)(1.0f, g_brew.colour[1] + 0.25f),
						(std::min)(1.0f, g_brew.colour[2] + 0.25f),
						0.96f
					};
					Spray(g_vialAt + Vec3{ 0, 0, L::kVialH + 2.8 }, 3, col, 0.25, -4.0, 0.13f, L::kVialH * 0.6);
					if (g_clock > g_pourSound) {
						g_pourSound = g_clock + 0.55;
						Audio::Take("pourliq_", 0.6f, 0.1f);
					}
				}
			}
			// Estação de Estabilizar: frasco de reação devolvendo a poção estabilizada ao frasco (PourBack)
			const bool reactPouring = g_hold == Hold::ReactPour && g_overVial && g_flask->Stage() == hb::RefineStage::Stabilize && g_flask->StabilizeStep() == hb::StabStep::PourBack;
			g_reactPourT += Clamp((reactPouring ? 1.0 : 0.0) - g_reactPourT, -dt * 4.5, dt * 4.5);
			if (reactPouring && g_reactPourT > 0.55) {
				if (g_flask->PourReactToVial(0.65 * dt)) {
					const float col[4] = {
						(std::min)(1.0f, g_brew.colour[0] + 0.12f),
						(std::min)(1.0f, g_brew.colour[1] + 0.18f),
						(std::min)(1.0f, g_brew.colour[2] + 0.22f),
						0.95f
					};
					Spray(g_vialAt + Vec3{ 0, 0, L::kVialH + 2.5 }, 3, col, 0.22, -4.0, 0.12f, L::kVialH * 0.6);
					if (g_clock > g_pourSound) {
						g_pourSound = g_clock + 0.55;
						Audio::Take("pourliq_", 0.6f, 0.1f);
					}
				}
			}
			// Estação de Purificar: colherinha despejando carvão ativado no funil (BuildFilter)
			const bool scoopPouring = g_hold == Hold::BrassScoop && g_scoopFull && g_overFunnel && g_flask->Stage() == hb::RefineStage::Purify && g_flask->PurifyStepState() == hb::PurifyStep::BuildFilter;
			g_scoopPourT += Clamp((scoopPouring ? 1.0 : 0.0) - g_scoopPourT, -dt * 5.0, dt * 5.0);
			if (scoopPouring && g_scoopPourT > 0.55) {
				if (g_flask->AddFilterScoop(0.55)) {
					g_scoopFull = false;
					g_scoopPourT = 0.0;
					const float coalCol[4] = { 0.16f, 0.15f, 0.14f, 0.96f };
					Spray(FilterFunnelTopAt() + Vec3{ 0, 0, 0.8 }, 16, coalCol, 0.35, -3.2, 0.07f, L::kFunnelTopZ - 2.2);
					Audio::Take("coal_", 0.55f);
					if (g_flask->PurifyStepState() == hb::PurifyStep::PourToFunnel) {
						Toast(Tr("Charcoal filter bed ready! Now pour the base potion into the funnel"));
					} else {
						Toast(Tr("First scoop in — add one more scoop of activated charcoal"));
					}
				}
			}
			// Feedback sensorial da Lua Psicodélica (transferências físicas + transições das 3 estações!)
			if (IsPsychedelic()) {
				const auto ps = g_flask->PsychedelicStep();
				// Transferência manual 1 -> 2: despejar frasco da Estação 1 nos 2 tubos da Centrífuga
				const bool sublimPouring = g_hold == Hold::SublimFlask && g_overCentVial >= 0 && ps == hb::PsyStep::CentrifugeLoad;
				g_sublimPourT += Clamp((sublimPouring ? 1.0 : 0.0) - g_sublimPourT, -dt * 5.0, dt * 5.0);
				if (sublimPouring && g_sublimPourT > 0.50) {
					const int vIdx = g_overCentVial;
					if (g_flask->PourSublimToCentVial(vIdx, dt * 0.72)) {
						const float liqCol[4] = { 0.86f, 0.30f, 1.0f, 0.95f };
						const Vec3  slot = CentVialSlotAt(vIdx);
						Spray(slot + Vec3{ 0.0, 0.0, 3.6 }, 3, liqCol, 0.14, -4.5, 0.11f, slot.z + 1.4);
						if (g_clock > g_pourSound) {
							g_pourSound = g_clock + 0.28;
							Audio::Take("pourliq_", 0.55f, 0.10f);
						}
						if (g_flask->PsychedelicStep() == hb::PsyStep::CentrifugeSpin) {
							g_hold = Hold::None;
							g_overCentVial = -1;
							g_sublimPourT = 0.0;
							Audio::Play({ "done", 0.75f });
							Toast(Tr("Both Centrifuge vials loaded! Grab the crank and spin in REAL circles!"));
						} else if (g_flask->CentVialFill(vIdx) >= 0.99) {
							Audio::Take("clink_", 0.65f);
							Toast(Tr("First vial filled! Now pour the rest into the second Centrifuge vial"));
						}
					}
				}
				// Transferência manual 2 -> 3: despejar as 2 ampolas da Centrífuga no Frasco Cristalizado da Bomba de Vácuo
				const bool centVialPouring = g_hold == Hold::CentVial && (g_heldCentVial == 0 || g_heldCentVial == 1) && g_overVacFlask && ps == hb::PsyStep::VacuumLoad;
				g_centVialPourT += Clamp((centVialPouring ? 1.0 : 0.0) - g_centVialPourT, -dt * 5.0, dt * 5.0);
				if (centVialPouring && g_centVialPourT > 0.50) {
					const int vIdx = g_heldCentVial;
					if (g_flask->PourCentVialToVacuum(vIdx, dt * 0.78)) {
						const float liqCol[4] = { 0.90f, 0.36f, 1.0f, 0.96f };
						Spray(VacFlaskAt() + Vec3{ 0.0, 0.0, 4.4 }, 3, liqCol, 0.14, -4.5, 0.11f, VacFlaskAt().z + 2.2);
						if (g_clock > g_pourSound) {
							g_pourSound = g_clock + 0.28;
							Audio::Take("pourliq_", 0.55f, 0.10f);
						}
						if (g_flask->PsychedelicStep() == hb::PsyStep::VacuumPump) {
							g_hold = Hold::None;
							g_heldCentVial = -1;
							g_overVacFlask = false;
							g_centVialPourT = 0.0;
							Audio::Play({ "done", 0.8f });
							Toast(Tr("Vacuum chamber sealed! Pump the handle and click the Bleed Valve on implosion surges!"));
						} else if (g_flask->CentVialPoured(vIdx) >= 0.99) {
							g_hold = Hold::None;
							g_heldCentVial = -1;
							g_overVacFlask = false;
							g_centVialPourT = 0.0;
							Audio::Take("clink_", 0.65f);
							Toast(Tr("First ampoule poured! Now pick up the second Centrifuge vial and pour it in"));
						}
					}
				}
				const double wantOpen = (ps == hb::PsyStep::VacuumLoad) ? 1.0 : 0.0;
				g_vacGlassOpen += Clamp(wantOpen - g_vacGlassOpen, -dt * 3.0, dt * 3.0);

				const int aligned = g_flask->PrismsAlignedCount();
				if (ps == hb::PsyStep::TunePrisms && aligned > g_lastAligned) {
					Audio::Take(aligned == 3 ? "done" : "clink_", aligned == 3 ? 0.7f : 0.55f);
				}
				g_lastAligned = aligned;
				if (!g_dualReadyPing && ps == hb::PsyStep::DualFusion) {
					g_dualReadyPing = true;
					Audio::Play({ "done", 0.8f });
					Toast(Tr("Prisms locked! Phase II: balance the Crimson (left) & Lunar (right) valves!"));
				}
				if (!g_eclipseReadyPing && ps == hb::PsyStep::EclipseCycle) {
					g_eclipseReadyPing = true;
					Audio::Play({ "done", 0.85f });
					Toast(Tr("Dual fusion complete! Phase III: click the crystal dome on the 3 Lunar Eclipse pulses!"));
				}
				if (!g_psyCondPing && ps == hb::PsyStep::Condense) {
					g_psyCondPing = true;
					Audio::Play({ "done", 0.9f });
					Toast(Tr("All 3 Eclipse pulses captured! Condensing extract into the intermediate flask..."));
				}
				if (!g_centLoadPing && ps == hb::PsyStep::CentrifugeLoad) {
					g_centLoadPing = true;
					Audio::Play({ "done", 0.85f });
					Toast(Tr("Station 1 complete! Pick up the intermediate flask and pour into BOTH Centrifuge vials!"));
				}
				if (!g_centBrakePing && ps == hb::PsyStep::CentrifugeBrake) {
					g_centBrakePing = true;
					Audio::Play({ "done", 0.85f });
					Toast(Tr("Ash separated! Heavy flywheel spinning — pull the brake lever GENTLY to stop it!"));
				}
				if (!g_vacLoadPing && ps == hb::PsyStep::VacuumLoad) {
					g_vacLoadPing = true;
					Audio::Play({ "done", 0.85f });
					Toast(Tr("Station 2 complete! Pick up the 2 Centrifuge vials and pour both into the Crystallized Flask!"));
				}
			}
			// Feedback sensorial da Estação de Estabilizar (Banho de Gelo + Pipeta contínua)
			if (g_flask->Stage() == hb::RefineStage::Stabilize) {
				if (g_hold == Hold::Dropper && g_overReact && g_flask->StabilizeStep() == hb::StabStep::Balance) {
					// Enquanto segura a pipeta sobre a boca do frasco de reação, pinga catalisador continuamente!
					if (g_flask->AddCatalystDrop()) {
						Audio::Take("drip_", 0.65f, 0.08f);
						const float dropCol[4] = { 0.45f, 0.88f, 1.0f, 0.96f };
						Spray(ReactMouthAt() + Vec3{ 0, 0, 1.5 }, 3, dropCol, 0.12, -3.5, 0.11f, ReactMouthAt().z - 0.35);
					}
				}
				if (!g_stabReadyPing && g_flask->StabilizeStep() == hb::StabStep::PourBack) {
					g_stabReadyPing = true;
					Audio::Play({ "done", 0.8f });
					Toast(Tr("Potion stabilized! Lift the reaction flask and pour it back into the vial"));
				}
				if (g_flask->StabilizeStep() == hb::StabStep::Balance) {
					// Névoa gelada subindo da bacia quando o frasco está mergulhado
					if (g_flask->StabDepth() > 0.35 && g_clock > g_iceVaporT) {
						g_iceVaporT = g_clock + 0.32;
						const float mist[4] = { 0.72f, 0.88f, 0.98f, 0.34f };
						Spray(ConcAt() + Vec3{ 0, 0, 2.2 }, 2, mist, 0.9, 1.4, 0.65f, 0.0, false, Render3D::Sprite::Kind::Smoke, 1.0);
					}
					// Faíscas/bolhas voláteis vermelhas quando a reação sobe acima do ponto estável
					if (g_flask->StabLevel() > g_flask->StabHi() && Hash(static_cast<int>(g_clock * 14.0), 61) < 0.5) {
						const float spark[4] = { 1.0f, 0.42f, 0.18f, 0.92f };
						Spray(ReactMouthAt() + Vec3{ 0, 0, 0.3 }, 2, spark, 0.6, 2.6, 0.10f, ReactFlaskAt().z + 0.8, false, Render3D::Sprite::Kind::Ember, 0.7);
					}
				}
			}
			// Feedback ao atingir saturação na Concentração + avisos sensoriais (queima / espuma)
			if (g_flask->Stage() == hb::RefineStage::Concentrate) {
				if (!g_concReadyPing && g_flask->ConcentrateStep() == hb::ConcStep::PourBack) {
					g_concReadyPing = true;
					Audio::Play({ "done", 0.8f });
					Toast(Tr("Concentrate reached saturation! Lift the crucible by its handle and pour into the vial"));
				}
				if (g_flask->ConcentrateStep() == hb::ConcStep::ReduceAndStir && g_flask->ConcCrust() > 0.30 && g_clock > g_sizzleSoundT) {
					g_sizzleSoundT = g_clock + 0.85;
					const float darkSmoke[4] = { 0.22f, 0.18f, 0.14f, 0.52f };
					Spray(EvapRestAt() + Vec3{ 0, 0, L::kEvapRim * 0.85 }, 3, darkSmoke, 0.7, 1.8, 0.55f, 0.0, false, Render3D::Sprite::Kind::Smoke, 1.1);
				}
				if (g_flask->ConcentrateStep() == hb::ConcStep::ReduceAndStir && g_flask->ConcFoam() > 0.25 && Hash(static_cast<int>(g_clock * 15.0), 41) < 0.45) {
					const float foam[4] = { 0.96f, 0.96f, 0.94f, 0.82f };
					Spray(EvapRestAt() + Vec3{ 0, 0, L::kEvapRim * 0.75 }, 2, foam, 1.2, 2.2, 0.14f, EvapFloorZ());
				}
			}
			// berries squeezed while the button's held on their dish
			if (g_hold == Hold::Squeeze && g_held >= 0) {
				if (const int i = IngInDish(g_held); i >= 0 && g_ings[i].Juice()) {
					auto& in = g_ings[i];
					in.squeezed = (std::min)(1.0, in.squeezed + dt * 0.45);
					in.left = kDishFull * in.squeezed;
					if (g_clock > g_pourSound) {
						g_pourSound = g_clock + 0.35;
						Audio::Take("squish_", 0.55f, 0.1f);
						const float col[4] = { in.colour[0], in.colour[1], in.colour[2], 1.0f };
						Spray(DishAt(g_held) + Vec3{ 0, 0, 1.4 }, 4, col, 1.6, 2.5, 0.09f, 0.8);
					}
					if (in.squeezed >= 1.0) {
						g_hold = Hold::None;
						g_held = -1;
						Toast(TrF("The {} are squeezed dry", in.name));
					}
				}
			}
			// an egg's crack, playing out
			for (auto& in : g_ings) {
				if (in.crackT >= 0.0 && in.crackT < 100.0) {
					in.crackT += dt;
				}
			}
			// the mortar tips over a dish it's held over
			g_tipT += Clamp((((g_hold == Hold::Mortar || g_hold == Hold::Juicer || g_hold == Hold::Board || g_hold == Hold::Paster) && (g_overDish >= 0 || g_overPaster)) ? 1.0 : 0.0) - g_tipT, -dt * 4.0, dt * 4.0);

			// Transições de etapas pós-poção (Estabilizar -> Purificar -> Concentrar -> Concluído)
			switch (g_flask->TakeStageTransition()) {
			case hb::RefineStage::Stabilize:
				g_vialUnder = false;
				g_purifyVialDocked = false;
				g_vialAt = { L::kVialAsideX, L::kVialAsideY, kVialLift };
				g_flask->SetVial(false);
				g_stabReadyPing = false;
				Audio::Take("clink_", 0.7f);
				Toast(Tr("Base brew done! Pour the vial into the reaction flask over the ice bath"));
				break;
			case hb::RefineStage::Purify:
				g_vialUnder = false;
				g_purifyVialDocked = false;
				g_scoopFull = false;
				g_vialAt = { L::kVialAsideX, L::kVialAsideY, kVialLift };
				g_flask->SetVial(false);
				Audio::Take("clink_", 0.7f);
				Toast(Tr("Base brew done! Scoop activated charcoal into the glass funnel to build the filter"));
				break;
			case hb::RefineStage::Concentrate:
				g_vialUnder = false;
				g_purifyVialDocked = false;
				g_vialAt = { L::kVialAsideX, L::kVialAsideY, kVialLift };
				g_flask->SetVial(false);
				g_concReadyPing = false;
				Audio::Take("clink_", 0.7f);
				Toast(Tr("Base brew done! Pour the vial into the copper crucible to begin concentration"));
				break;
			case hb::RefineStage::Complete:
				if (g_purifyVialDocked) {
					g_purifyVialDocked = false;
					g_vialAt = { L::kVialAsideX, L::kVialAsideY, kVialLift };
					Audio::Take("clink_", 0.65f);
				}
				Audio::Play({ "done", 0.75f });
				Toast(Tr("Refinement complete! Carry the cork to the vial to finish"));
				break;
			default:
				break;
			}

			// Segurança multiplayer: fecha o minigame se o personagem morreu
			if (g_aetheriusActive && g_phase == Phase::Brewing) {
				if (auto* pc = RE::PlayerCharacter::GetSingleton()) {
					auto* av = pc->AsActorValueOwner();
					if (pc->IsDead() || (av && av->GetActorValue(RE::ActorValue::kHealth) <= 1.0f)) {
						EmitAetheriusCancel("player_incapacitated");
						CloseLab();
						return;
					}
				}
			}

			// drops off the spout (alembic spout in base brew, glass filter spout in Purify, or lunar condenser in Psychedelic Moon)
			int intoVial = 0;
			const int drops = g_flask->TakeDrops(intoVial);
			if (drops > 0) {
				const bool inPsy    = IsPsychedelic();
				const bool inPurify = !inPsy && g_flask->Stage() == hb::RefineStage::Purify;
				const Vec3 dropOrigin = inPsy ? SublimSpoutAt() : (inPurify ? FilterSpoutAt() : SpoutAt());
				const double c = inPsy ? 0.0 : g_flask->Cloudiness();
				const bool   cloudy = c >= 0.05;
				const float  col[4] = {
					inPsy ? 0.88f : (cloudy ? static_cast<float>(0.68 + 0.14 * c) : static_cast<float>((std::min)(1.0, g_brew.colour[0] + 0.25))),
					inPsy ? 0.38f : (cloudy ? static_cast<float>(0.58 + 0.10 * c) : static_cast<float>((std::min)(1.0, g_brew.colour[1] + 0.25))),
					inPsy ? 1.00f : (cloudy ? static_cast<float>(0.42 + 0.08 * c) : static_cast<float>((std::min)(1.0, g_brew.colour[2] + 0.25))),
					cloudy ? 0.98f : 0.95f
				};
				const float dropSize = cloudy ? 0.18f : (inPsy ? 0.16f : 0.14f);
				const double floorZ = inPsy ? (SublimFlaskAt().z + 2.6) : (inPurify ? (FilterDockVialAt().z + L::kVialH * 0.75) : (g_vialUnder ? L::kVialH + kVialLift : 1.2));
				for (int k = 0; k < drops && k < 4; ++k) {
					Spray(dropOrigin, 1, col, 0.0, 0.0, dropSize, floorZ, true, Render3D::Sprite::Kind::Grain, std::sqrt(2.0 * (std::max)(0.2, dropOrigin.z - floorZ) / 60.0));
				}
				if (cloudy) {
					const float haze[4] = { 0.78f, 0.72f, 0.56f, 0.42f };
					Spray(dropOrigin + Vec3{ 0.0, 0.0, -0.2 }, 1, haze, 0.25, 0.4, 0.45f, floorZ, false, Render3D::Sprite::Kind::Smoke, 0.65);
				}
				Audio::Take("drip_", (inPsy || inPurify || g_vialUnder) ? 0.55f : 0.4f, 0.12f);
			}

			// the sounds that go on: the flame, the simmer, the boil
			const double fl = g_brazier.Glow(), tmp = g_flask->Temp();
			Audio::SetLoop("loop_flame", static_cast<float>(Clamp(fl * 0.6, 0.0, 0.8)));
			Audio::SetLoop("loop_simmer", static_cast<float>(Clamp((tmp - 0.38) / 0.2, 0.0, 1.0) * (1.0 - Clamp((tmp - 0.8) / 0.1, 0.0, 1.0)) * 0.7));
			Audio::SetLoop("loop_boil", static_cast<float>(Clamp((tmp - 0.76) / 0.15, 0.0, 1.0) * 0.75));

			for (auto& g : g_grains) {
				g.age += dt;
				if (g.gravity) {
					g.v.z -= 60.0 * dt;
				} else {
					g.v = g.v * (1.0 / (1.0 + dt * 1.5));
					g.v.z += 3.0 * dt;
				}
				g.p += g.v * dt;
				if (g.p.z < g.floor) {
					g.p.z = g.floor;
					g.v = {};
					g.age = (std::max)(g.age, g.life - 0.12);
				}
			}
			std::erase_if(g_grains, [](const Grain& g) { return g.age > g.life; });
		}

		// ---------------------------------------------------------------- every frame: the lab as it looks
		Render3D::Sprite Sprite(const Vec3& a_p, float a_size, const float (&a_col)[4], Render3D::Sprite::Kind a_kind, float a_seed = 0.0f, float a_stretch = 1.0f)
		{
			Render3D::Sprite s;
			s.pos[0] = static_cast<float>(a_p.x);
			s.pos[1] = static_cast<float>(a_p.y);
			s.pos[2] = static_cast<float>(a_p.z);
			s.size = a_size;
			std::memcpy(s.color, a_col, sizeof(s.color));
			s.kind = a_kind;
			s.seed = a_seed;
			s.stretch = a_stretch;
			return s;
		}

		// An egg cracked into its dish: knocked on the rim, pulled apart in two halves of shell (its own mesh, each cut at
		// its middle), the yolk and white dropping in; the shells set down behind the dish. The yolk and white lie on the
		// dish's floor, tip with it and pour out (smaller as they go).
		// What's inside an egg, by its kind (a_n: its name, lower case)
		void EggLook(Ing& a_in, const std::string& a_n)
		{
			auto set3 = [](float (&a_c)[3], float r, float g, float b) { a_c[0] = r, a_c[1] = g, a_c[2] = b; };
			if (a_n.find("spider") != std::string::npos) {
				// a spider's: a milky, greenish goo with a darker heart, in its shell's own texture
				set3(a_in.yolkCol, 0.62f, 0.66f, 0.48f);
				set3(a_in.whiteCol, 0.86f, 0.88f, 0.8f);
				a_in.whiteAlpha = 0.85f;
				a_in.yolkSize = 0.45f;
				a_in.eggSkin = true;
			} else if (a_n.find("chaurus") != std::string::npos) {
				set3(a_in.yolkCol, 0.3f, 0.62f, 0.56f);
				set3(a_in.whiteCol, 0.5f, 0.78f, 0.72f);
				a_in.whiteAlpha = 0.7f;
				a_in.yolkSize = 0.5f;
				a_in.eggSkin = true;
			} else if (a_n.find("slaughterfish") != std::string::npos || a_n.find("roe") != std::string::npos || a_n.find("fish") != std::string::npos) {
				set3(a_in.yolkCol, 0.95f, 0.5f, 0.16f);
				set3(a_in.whiteCol, 0.96f, 0.7f, 0.42f);
				a_in.whiteAlpha = 0.55f;
				a_in.yolkSize = 0.5f;
				a_in.eggSkin = true;
			} else if (a_n.find("chicken") == std::string::npos && a_n.find("hawk") == std::string::npos && a_n.find("warbler") == std::string::npos &&
					   a_n.find("thrush") == std::string::npos && a_n.find("bird") == std::string::npos && a_n.find("nightingale") == std::string::npos) {
				// another creature's (a mod's): its shell's texture, a little tinted toward a pale yolk
				a_in.eggSkin = true;
				a_in.yolkSize = 0.5f;
			}
		}

		void DrawEgg(Ing& in, int a_dish, const Vec3& a_base, const Quat& a_tilt, double a_dh, double a_full, bool a_held)
		{
			const double t = in.crackT;
			const Vec3   dish = DishAt(a_dish);
			Lie          lie;
			const bool   shells = t >= 0.0 && in.shellA >= 0 && in.shellB >= 0 && LieOf(in.shellA, lie);
			for (int k = 0; k < 2; ++k) {
				const auto id = k ? in.shellB : in.shellA;
				if (id < 0) {
					continue;
				}
				Scene::Hide(id, !shells);
				if (!shells) {
					continue;
				}
				const double s = k ? 1.0 : -1.0;  // which end: -x (k 0) or +x (k 1)
				const double ks = 2.3 / (std::max)(0.01, lie.d[0]);
				Quat         q;
				Vec3         at;
				if (t < 1.4) {
					const double tap = t < 0.3 ? -std::sin(t / 0.3 * kPi) * 0.7 : 0.0;  // knocked on the rim
					const double open = Clamp((t - 0.3) / 0.45, 0.0, 1.0);
					q = RotY(-s * open * 1.35) * lie.q;  // the cracked ends tip down and apart
					at = dish + Vec3{ s * open * 0.85, 0.0, a_dh + 3.2 + tap };
				} else {
					// set down behind the dish, hollow up
					q = RotZ(0.6 + k * 1.9) * RotY(s * kPi * 0.5) * lie.q;
					at = dish + Vec3{ -0.9 + k * 1.8, 3.6, ks * lie.d[0] * 0.5 * 0.95 };
				}
				Scene::Place(id, at - q.Rotate(lie.c) * ks, q, static_cast<float>(ks));
				// cut at its middle: only its own end shows
				auto&      lk = Scene::LookOf(id);
				const Vec3 n = q.Rotate(lie.q.Conjugate().Rotate({ 1, 0, 0 })) * (k ? -1.0 : 1.0);
				std::memset(lk.clips, 0, sizeof(lk.clips));
				lk.clips[0][0] = static_cast<float>(n.x), lk.clips[0][1] = static_cast<float>(n.y), lk.clips[0][2] = static_cast<float>(n.z);
				lk.clips[0][3] = static_cast<float>(n.Dot(at));
				lk.flesh[3] = 0.0f;
				lk.shadow = t >= 1.4;
			}
			// the yolk and white: dropping from the shell, then lying on the dish's floor (and tipping and pouring with it)
			const bool in_ = t >= 0.45 && a_full > 0.02;
			const double fall = Clamp((t - 0.45) / 0.35, 0.0, 1.0);
			const double k = std::sqrt(Clamp(a_full, 0.0, 1.0));  // (shrinking as it pours)
			Vec3 slide{};
			if (a_held) {
				const Vec3   to = MouthAt() - a_base;
				const double ang = std::atan2(to.y, to.x);
				slide = Vec3{ std::cos(ang), std::sin(ang), 0.0 } * (L::kDishR * 0.3 * Smooth(g_pourT));
			}
			const Vec3 floor = a_base + a_tilt.Rotate(slide + Vec3{ 0, 0, a_dh * 0.22 });
			const Vec3 from = dish + Vec3{ 0, 0, a_dh + 2.8 };
			const Vec3 at = t < 0.8 ? from + (floor - from) * (fall * fall) : floor;
			if (in.white >= 0) {
				Scene::Hide(in.white, !in_);
				if (in_) {
					// runs out once it lands (no wider than the bowl's floor; narrower as the dish tips)
					const double spread = L::kDishR * (0.3 + 0.18 * Clamp((t - 0.75) / 0.4, 0.0, 1.0)) * k * (a_held ? 1.0 - 0.45 * Smooth(g_pourT) : 1.0);
					Scene::Place(in.white, at + a_tilt.Rotate({ 0, 0, -0.04 }), a_tilt * RotZ(0.7), static_cast<float>(spread));
					Scene::Stretch(in.white, 1.0f, 0.88f, 0.5f);
					auto& wl = Scene::LookOf(in.white);
					wl.lift[0] = in.whiteCol[0], wl.lift[1] = in.whiteCol[1], wl.lift[2] = in.whiteCol[2];
					wl.lift[3] = in.eggSkin ? 0.6f : 0.85f;
					wl.skin = in.eggSkin ? Scene::Skin(in.shellA >= 0 ? in.shellA : in.whole) : nullptr;
					wl.alpha = in.whiteAlpha;
					wl.shadow = false;
					wl.occludes = false;
				}
			}
			if (in.yolk >= 0) {
				Scene::Hide(in.yolk, !in_ || in.yolkSize <= 0.0f);
				if (in_ && in.yolkSize > 0.0f) {
					Scene::Place(in.yolk, at + a_tilt.Rotate({ 0.15, 0.1, 0.18 * k }), a_tilt, static_cast<float>(in.yolkSize * k));
					Scene::Stretch(in.yolk, 1.0f, 1.0f, 0.62f);
					auto& yl = Scene::LookOf(in.yolk);
					yl.lift[0] = in.yolkCol[0], yl.lift[1] = in.yolkCol[1], yl.lift[2] = in.yolkCol[2];
					yl.lift[3] = in.eggSkin ? 0.6f : 0.92f;
					yl.skin = in.eggSkin ? Scene::Skin(in.shellA >= 0 ? in.shellA : in.whole) : nullptr;
					yl.shadow = false;
					yl.occludes = false;
				}
			}
		}

		// A dish's height as it stands on the bench (the game's bowl, fitted; or ours)
		double DishHeight(Scene::Id a_id)
		{
			Pose p;
			Vec3 mn, mx;
			if (Game(Kit::Role::Dish) && Scene::Bounds(a_id, mn, mx) &&
				FitBox(a_id, Kit::Get(Kit::Role::Dish), {}, { 2 * L::kDishR, 2 * L::kDishR, 0.0 }, 0.0, false, p)) {
				return (std::max)(0.5, (mx.z - mn.z) * p.s);
			}
			return 1.25;
		}

		// A heap of powder: its middle at a_at (its base), a_r across, wearing its ingredient's own skin
		void Heap(Ing& in, const Vec3& a_at, double a_r, bool a_paste, const Quat& a_tilt = Quat{})
		{
			if (in.powder < 0) {
				return;
			}
			if (a_r < 0.08) {
				Scene::Hide(in.powder, true);
				return;
			}
			Scene::Place(in.powder, a_at, a_tilt * RotZ(Hash(static_cast<int>(&in - g_ings.data()), 3) * 6.0), static_cast<float>(a_r));
			Scene::Stretch(in.powder, 1.0f, 1.0f, a_paste ? 0.28f : 0.5f);
			Scene::Hide(in.powder, false);
			auto& lk = Scene::LookOf(in.powder);
			if (in.powderKnown) {
				// the colour it grinds to (garlic ivory), on the powder's own grainy texture
				lk.skin = nullptr;
				lk.lift[0] = in.dust[0], lk.lift[1] = in.dust[1], lk.lift[2] = in.dust[2], lk.lift[3] = a_paste ? 0.75f : 0.88f;
			} else {
				if (auto* sk = in.whole >= 0 ? Scene::Skin(in.whole) : nullptr) {
					lk.skin = sk;  // its own colour, ground fine
					lk.uv[0] = lk.uv[1] = 0.08f;
				}
				// a powder is dry, pale and dusty, with no shine; a paste darker and damp
				lk.lift[0] = 0.8f, lk.lift[1] = 0.76f, lk.lift[2] = 0.68f, lk.lift[3] = a_paste ? 0.12f : 0.5f;
			}
			lk.tint[0] = lk.tint[1] = lk.tint[2] = a_paste ? 0.7f : 1.0f;
			lk.fx[0] = 0.0f;
			lk.fx[1] = a_paste ? 0.0f : 0.8f;  // dusted
			lk.fx[3] = a_paste ? 0.35f : 0.0f;
			if (in.Chops()) {
				// a paste of what was chopped: its own insides mashed smooth, lumpy and wet, glistening
				float rgb[3];
				if (auto* tex = FleshOf(in, rgb)) {
					lk.skin = tex;
					lk.uv[0] = lk.uv[1] = 0.35f;
				}
				lk.lift[0] = rgb[0], lk.lift[1] = rgb[1], lk.lift[2] = rgb[2], lk.lift[3] = 0.3f;
				lk.tint[0] = lk.tint[1] = lk.tint[2] = 0.9f;
				lk.fx[0] = 0.65f;  // lumps
				lk.fx[3] = 0.75f;  // wet
				Scene::Stretch(in.powder, 1.0f, 1.0f, 0.4f);
			}
			lk.occludes = false;
		}

		void Look3D()
		{
			const double t = g_clock;
			std::vector<Render3D::Sprite> sp;
			Refit();
			SettleSplit();
			if (!g_flask) {
				Scene::SetSprites(std::move(sp));
				return;
			}
			// ---- the mortar: at home, or carried and tipping toward a dish
			{
				Vec3 base = MortarAt();
				Quat T{};
				if (g_hold == Hold::Mortar) {
					base = g_carry;
					if (g_overDish >= 0) {
						const Vec3   to = DishAt(g_overDish) - base;
						const double ang = std::atan2(to.y, to.x);
						T = RotZ(ang) * RotY(Smooth(g_tipT) * 1.9) * RotZ(-ang);
						base = base + Vec3{ 0, 0, 2.5 * g_tipT };
					}
				}
				if (Game(Kit::Role::Mortar)) {
					Pose p;
					if (FitBox(P.mortar, Kit::Get(Kit::Role::Mortar), MortarAt(), { 2 * L::kMortarR, 2 * L::kMortarR, 0.0 }, 0.0, false, p)) {
						p.pos = base + T.Rotate(p.pos - MortarAt());
						p.q = T * p.q;
						Apply(P.mortar, p);
					}
				} else {
					Scene::Place(P.mortar, base, T, 1.0f);
				}
				// the pestle: in your hand grinding, leaning in the mortar, or laid by while the mortar's carried
				if (g_hold == Hold::Mortar) {
					const Vec3 tip = MortarAt() + Vec3{ 3.0, 4.5, 0.55 };
					LayAlong(P.pestle, tip + Vec3{ 0.2, 1.0, 0.0 }.Normalized() * (L::kPestleLen * 0.5), { 0.2, 1.0, 0.0 }, L::kPestleLen);
				} else {
					const Vec3 c = MortarAt() + Vec3{ 0, 0, FloorZ() };
					const Vec3 off = g_pestleTip - c;
					const Vec3 dir = Vec3{ 0.25 + off.x * 0.07, 0.15 + off.y * 0.07, 1.0 }.Normalized();
					LayAlong(P.pestle, g_pestleTip + dir * (L::kPestleLen * 0.5), dir, L::kPestleLen, t * 0.0);
				}
				// what's in it: the ingredient whole, going to powder as it's ground
				if (g_inMortar >= 0) {
					auto&        in = g_ings[g_inMortar];
					const auto&  rg = g_flask->At(g_inMortar);
					const double whole = Clamp(1.0 - rg.ground / (std::max)(0.12, rg.Target() * 0.6), 0.0, 1.0);  // (broken up as fast as the powder heaps)
					const Vec3   c = base + T.Rotate(Vec3{ 0, 0, FloorZ() - 0.2 });
					if (in.standIn >= 0) {
						Scene::Hide(in.standIn, true);  // (straight to its powder)
					}
					if (in.bulb && rg.ground > 0.03 && in.cloves >= 0) {
						// knocked apart into its cloves, which are crushed smaller and smaller into the paste
						Scene::Hide(in.whole, true);
						const double left = Clamp(1.0 - (rg.ground - 0.03) * 1.3, 0.0, 1.0);
						if (left > 0.04) {
							const double len = 4.0 * (0.3 + 0.7 * left);
							LayAlong(in.cloves, c + Vec3{ 0, 0, LieHeight(in.cloves, len) * 0.5 }, T.Rotate({ 1, 0.4, 0 }), len, 0.0);
						} else {
							Scene::Hide(in.cloves, true);
						}
					} else if (in.whole >= 0) {
						if (whole > 0.05) {
							const double len = 3.6 * (0.35 + 0.65 * whole);
							LayAlong(in.whole, c + Vec3{ 0, 0, LieHeight(in.whole, len) * 0.5 }, T.Rotate({ 1, 0.3, 0 }), len, Hash(g_inMortar, 9));
						} else {
							Scene::Hide(in.whole, true);
						}
					}
					// the powder (or paste) heaps up early and plenty: most of it there by half way to its grind
					const double amount = Clamp(rg.ground / (std::max)(0.12, rg.Target() * 0.5), 0.0, 1.0);
					const double heapR = L::kMortarIn * 0.92 * std::sqrt(amount) * (in.paste ? 0.85 : 1.0);
					Heap(in, c, heapR, rg.Paste() || in.paste, T);
					// a hard one (bone, shell, stone) leaves small chunks in its powder, fewer and smaller as it's ground fine
					const bool   chunky = in.hardness >= 0.55 && !in.paste && !rg.Paste() && !in.Chops();
					const double left = Clamp(1.0 - rg.ground / (std::max)(0.1, rg.Target()), 0.0, 1.0);
					const int    show = chunky && amount > 0.12 ? static_cast<int>(std::ceil(6.0 * std::pow(left, 0.6) - 0.15)) : 0;
					for (int j = 0; j < 6; ++j) {
						if (j >= show) {
							if (in.chunks[j] >= 0) {
								Scene::Hide(in.chunks[j], true);
							}
							continue;
						}
						if (in.chunks[j] < 0) {
							in.chunks[j] = Ours("Coal");
							if (in.chunks[j] < 0) {
								continue;
							}
						}
						const int    seed = g_inMortar * 17 + j;
						const double a = Hash(seed, 41) * 6.283, rr = heapR * 0.62 * std::sqrt(0.15 + 0.85 * Hash(seed, 42));
						const double rise = heapR * 0.5 * (1.0 - (rr / (std::max)(heapR, 0.01)) * (rr / (std::max)(heapR, 0.01)));
						const double sc = (0.22 + 0.3 * left * in.hardness) * (0.75 + 0.5 * Hash(seed, 43));
						Scene::Place(in.chunks[j], c + T.Rotate(Vec3{ std::cos(a) * rr, std::sin(a) * rr, rise - 0.05 }),
							T * RotZ(Hash(seed, 44) * 6.283) * RotY((Hash(seed, 45) - 0.5) * 1.2), static_cast<float>(sc));
						Scene::Hide(in.chunks[j], false);
						auto& ck = Scene::LookOf(in.chunks[j]);
						if (auto* sk = in.whole >= 0 ? Scene::Skin(in.whole) : nullptr) {
							ck.skin = sk;  // (bits of the thing itself)
							ck.uv[0] = ck.uv[1] = 0.15f;
						}
						ck.lift[0] = in.dust[0], ck.lift[1] = in.dust[1], ck.lift[2] = in.dust[2], ck.lift[3] = 0.35f;
					}
				}
				// (nothing in it: no chunks left lying about)
				for (auto& ing : g_ings) {
					if (&ing - g_ings.data() != g_inMortar) {
						for (auto id : ing.chunks) {
							if (id >= 0) {
								Scene::Hide(id, true);
							}
						}
					}
				}
			}
			// ---- the cutting board: at home, or carried and tipping what's chopped into a dish; the knife; the pieces
			if (P.board >= 0) {
				Vec3 base = BoardAt();
				Quat T{};
				if (g_hold == Hold::Board) {
					BoardHeld(base, T);
				}
				if (Game(Kit::Role::Board)) {
					Pose p;
					if (FitBox(P.board, Kit::Get(Kit::Role::Board), BoardAt(), { L::kBoardW, L::kBoardD, 0.0 }, 0.0, false, p)) {
						p.pos = base + T.Rotate(p.pos - BoardAt());
						p.q = T * p.q;
						Apply(P.board, p);
					}
				} else {
					Scene::Place(P.board, base + T.Rotate(Vec3{ 0, 0, L::kBoardH * 0.5 }), T, 1.0f);  // (its middle at its middle)
					// Hearthcooking's: it wears the game's own table wood, lighter, a patch of it to a face
					if (Game(Kit::Role::Table)) {
						if (auto* wood = Scene::Skin(P.table)) {
							auto& lk = Scene::LookOf(P.board);
							lk.skin = wood;
							lk.tint[0] = 1.45f, lk.tint[1] = 1.3f, lk.tint[2] = 1.12f;
							lk.uv[0] = lk.uv[1] = 0.45f;
						}
					}
				}
				const double top = BoardTop();
				// the knife: laid behind the board, or chopping (upright across it, coming down with each stroke)
				if (P.knife >= 0) {
					if (g_knifeOn || g_knifeAnim >= 0.0) {
						const double dip = g_knifeAnim < 0.0 ? 0.0 : g_knifeAnim < 0.06 ? g_knifeAnim / 0.06 : 1.0 - (g_knifeAnim - 0.06) / 0.14;
						const double h = g_onBoard >= 0 ? LieHeight(g_ings[g_onBoard].whole >= 0 ? g_ings[g_onBoard].whole : g_ings[g_onBoard].standIn, kChopLen) : 1.0;
						const double z = top + (1.0 - Clamp(dip, 0.0, 1.0)) * (h + 1.2);  // (the blade's edge)
						if (Game(Kit::Role::Knife)) {
							// the game's knife on its edge across the board (as Hearthcooking holds it): long along y, its
							// blade's depth up, its thin side along x, turned over so the edge is down (the silver knife is
							// modelled the other way up: it isn't turned)
							Lie kl;
							if (LieOf(P.knife, kl)) {
								static const double kCyc[3][3] = { { 0, 0, 1 }, { 1, 0, 0 }, { 0, 1, 0 } };
								std::string kp = Kit::Get(Kit::Role::Knife).path;
								std::transform(kp.begin(), kp.end(), kp.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
								const bool   flipped = kp.find("silver") != std::string::npos;
								const Quat   q = (flipped ? Quat{} : RotY(kPi)) * FromRows(kCyc) * kl.q;
								const double ks = L::kKnifeLen / kl.d[0];
								const Vec3   c{ g_knifeX, L::kBoardY + 0.4, z + kl.d[1] * ks * 0.5 };
								Scene::Place(P.knife, c - q.Rotate(kl.c) * ks, q, static_cast<float>(ks));
								Scene::StretchWorld(P.knife, 1.0f, 1.0f, 1.0f);
								Scene::Hide(P.knife, false);
							}
						} else {
							// ours: along y (its tip away from you), its edge down
							Scene::Place(P.knife, Vec3{ g_knifeX, L::kBoardY - 2.0, z }, RotZ(kPi * 0.5), 1.0f);
							Scene::StretchWorld(P.knife, 1.0f, 1.0f, 1.0f);
							Scene::Hide(P.knife, false);
						}
					} else {
						LayAlong(P.knife, KnifeRestAt() + Vec3{ 0, 0, LieHeight(P.knife, L::kKnifeLen) * 0.5 }, { 1, 0, 0 }, L::kKnifeLen, 0.0);
					}
				}
				// what's on it, in its pieces (spread a little apart), minced smaller past its last pieces
				if (g_onBoard >= 0) {
					auto&        in = g_ings[g_onBoard];
					const double mince = Clamp((in.chops - (kMaxBits - 1)) / 8.0, 0.0, 1.0);
					const double len = kChopLen * (1.0 - 0.35 * mince);
					if (!in.bits.empty()) {
						const Scene::Id ref = in.bits.front();
						const double    lh = LieHeight(ref, len);
						DrawBits(in, len, kMaxBits, [&](int k, int n, double a, double b) {
							const double gap = 0.16 + 0.1 * mince;
							return base + T.Rotate(Vec3{ (a + b) * 0.5 + (k - (n - 1) * 0.5) * gap, 0.0, top + lh * 0.5 }); },
							[&](int) { return T; });
					} else if (in.standIn >= 0) {
						Scene::Place(in.standIn, base + T.Rotate(Vec3{ 0, 0, top }), T, static_cast<float>(1.0 - 0.4 * mince));
						Scene::Hide(in.standIn, false);
					}
					Scene::Hide(in.whole, true);
				}
			}
			// ---- the paste mortar: at home, or carried and scraped into a dish; its pestle; the pieces mashed into a paste
			if (P.paster >= 0) {
				Vec3 base = PasterAt();
				Quat T{};
				if (g_hold == Hold::Paster) {
					base = g_carry;
					if (g_overDish >= 0) {
						const Vec3   to = DishAt(g_overDish) - base;
						const double ang = std::atan2(to.y, to.x);
						T = RotZ(ang) * RotY(Smooth(g_tipT) * 1.7) * RotZ(-ang);
						base = base + Vec3{ 0, 0, 2.0 * g_tipT };
					}
				}
				Scene::Place(P.paster, base, T * RotZ(0.6), static_cast<float>(L::kPasteK));
				const double plen = L::kPestleLen;
				if (g_hold == Hold::Paster) {
					LayAlong(P.masher, PasterAt() + Vec3{ 3.0, -3.5, 0.5 }, { 1.0, -0.3, 0.0 }, plen);
				} else {
					const Vec3 off = g_mashTip - (PasterAt() + Vec3{ 0, 0, PasteFloor() });
					const Vec3 dir = Vec3{ 0.2 + off.x * 0.06, 0.3 + off.y * 0.06, 1.0 }.Normalized();
					LayAlong(P.masher, g_mashTip + dir * (plen * 0.5), dir, plen);
				}
				if (g_inPaster >= 0) {
					auto&        in = g_ings[g_inPaster];
					const auto&  r = g_flask->At(g_inPaster);
					const double k = Clamp((r.ground - r.ChopLimit()) / (std::max)(0.05, r.Target() - r.ChopLimit()), 0.0, 1.3);
					const Vec3   floor = base + T.Rotate(Vec3{ 0, 0, PasteFloor() });
					// the pieces: smaller and fewer as they're mashed
					if (!in.bits.empty()) {
						const double len = (std::min)(kChopLen, L::kMortarIn * L::kPasteK * 1.3);
						const double lh = LieHeight(in.bits.front(), len);
						const int    show = static_cast<int>(std::ceil(kMaxBits * (1.0 - Clamp(k, 0.0, 1.0)) - 0.01));
						DrawBits(in, len, show, [&](int j, int, double, double) {
							const double a = Hash(j + g_inPaster * 13, 31) * 6.283, rr = L::kMortarIn * L::kPasteK * 0.35 * std::sqrt(Hash(j + g_inPaster * 13, 32));
							// tipped in off the board: falling, one after another, then lying in the bowl
							const double ft = Clamp((g_fallT - 0.04 * j) / 0.4, 0.0, 1.0);
							const double drop = (1.0 - ft * ft) * 5.0;
							return floor + T.Rotate(Vec3{ std::cos(a) * rr * (0.4 + 0.6 * ft), std::sin(a) * rr * (0.4 + 0.6 * ft), lh * 0.5 * (1.0 - 0.5 * k) + 0.06 * (j % 3) + drop }); },
							[&](int j) { return T * RotZ(Hash(j + g_inPaster * 13, 33) * 6.283); }, 1.0 - 0.6 * Clamp(k, 0.0, 1.0));
					}
					// the paste, growing as it's mashed
					Heap(in, floor, L::kMortarIn * L::kPasteK * 0.9 * std::sqrt(Clamp(k * 1.8, 0.0, 1.0)), true, T);  // (plenty, early)
					if (g_hold == Hold::Paster && g_tipT > 0.6) {
						Scene::Hide(in.powder, true);
					}
				}
			}
			// ---- the green mortar: at home, or carried and tipping its juice into a dish; its pestle; the berries in it
			if (P.juicer >= 0) {
				Vec3 base = JuicerAt();
				Quat T{};
				if (g_hold == Hold::Juicer) {
					base = g_carry;
					if (g_overDish >= 0) {
						const Vec3   to = DishAt(g_overDish) - base;
						const double ang = std::atan2(to.y, to.x);
						T = RotZ(ang) * RotY(Smooth(g_tipT) * 1.7) * RotZ(-ang);
						base = base + Vec3{ 0, 0, 2.0 * g_tipT };
					}
				}
				Scene::Place(P.juicer, base, T, static_cast<float>(JuicerK()));
				// its pestle: in your hand crushing, leaning in the bowl, or laid by while the bowl's carried
				if (g_hold == Hold::Juicer) {
					LayAlong(P.muddler, JuicerAt() + Vec3{ 2.5, 4.0, 0.5 }, { 1.0, 0.3, 0.0 }, L::kPestleLen * 0.85);
				} else {
					const Vec3 off = g_muddleTip - (JuicerAt() + Vec3{ 0, 0, JuicerFloor() });
					const Vec3 dir = Vec3{ 0.2 + off.x * 0.06, 0.3 + off.y * 0.06, 1.0 }.Normalized();
					LayAlong(P.muddler, g_muddleTip + dir * (L::kPestleLen * 0.85 * 0.5), dir, L::kPestleLen * 0.85);
				}
				if (g_inJuicer >= 0) {
					auto&        in = g_ings[g_inJuicer];
					const double sq = in.squeezed;
					const Vec3   floor = base + T.Rotate(Vec3{ 0, 0, JuicerFloor() });
					// the berries, crushed smaller and flatter
					const Scene::Id b = in.whole >= 0 ? in.whole : in.standIn;
					if (b >= 0 && sq < 0.97) {
						if (in.whole >= 0) {
							const double len = 3.0 * (1.0 - 0.65 * sq);
							LayAlong(in.whole, floor + T.Rotate(Vec3{ 0, 0, LieHeight(in.whole, len) * 0.5 * (1.0 - 0.5 * sq) }), T.Rotate({ 1, 0.25, 0 }), len, 0.0);
						} else {
							Scene::Place(in.standIn, floor, T, static_cast<float>(0.9 * (1.0 - 0.5 * sq)));
							Scene::Stretch(in.standIn, 1.0f, 1.0f, static_cast<float>(1.0 - 0.6 * sq));
							Scene::Hide(in.standIn, false);
						}
					} else if (b >= 0) {
						Scene::Hide(b, true);
					}
					// their juice, pooling as they're crushed (tipping with the bowl, gone into the stream once it's over)
					if (in.pool >= 0) {
						const double tip = g_hold == Hold::Juicer ? Smooth(g_tipT) : 0.0;
						const double r = L::kJuicerR * (0.25 + 0.3 * sq) * (1.0 - 0.6 * tip);
						Scene::Hide(in.pool, sq < 0.04 || tip > 0.7);
						Scene::Place(in.pool, floor + T.Rotate(Vec3{ 0, 0, 0.05 + 0.25 * sq }), T, 1.0f);
						Scene::Stretch(in.pool, static_cast<float>(r), static_cast<float>(r), 1.0f);
						auto& lk = Scene::LookOf(in.pool);
						lk.lift[0] = in.colour[0], lk.lift[1] = in.colour[1], lk.lift[2] = in.colour[2], lk.lift[3] = 0.98f;
						lk.emissive[0] = in.colour[0] * 0.08f, lk.emissive[1] = in.colour[1] * 0.08f, lk.emissive[2] = in.colour[2] * 0.08f;
						lk.shadow = false;
						lk.unshadowed = true;
						lk.occludes = false;
						lk.fx[3] = 0.0f;
						lk.fx2[2] = 0.94f;
					}
				}
			}
			// ---- the ingredients: on the rack, carried, or done with
			for (int i = 0; i < static_cast<int>(g_ings.size()); ++i) {
				auto& in = g_ings[i];
				if (IsIngredientHidden(i)) {
					Scene::Hide(in.whole, true);
					Scene::Hide(in.standIn, true);
					Scene::Hide(in.powder, true);
					Scene::Hide(in.pool, true);
					continue;
				}
				if (in.at == Ing::At::Rack || in.at == Ing::At::Held) {
					const Vec3 at = in.at == Ing::At::Held ? g_carry : RackAt(i);
					Lie        lie;
					// its own mesh, unless it can't be measured or nothing of it is drawn (a flower drawn by a shader
					// the lab doesn't have): then a stand-in
					if (in.standIn < 0 && (in.whole < 0 || !LieOf(in.whole, lie) || Scene::Drawn(in.whole) == 0)) {
						in.waited += 1.0 / 60.0;
						if (in.whole >= 0 && in.waited > 1.2 && !in.relaxed) {
							// nothing of it drawn: once more with its hidden parts and effect-shader parts drawn too
							spdlog::info("Lab: the {}: {} shows nothing ({}); trying it with its hidden and effect parts", in.name, in.meshes[in.tried], Scene::WhyNotDrawn(in.whole));
							Scene::Relax(in.whole);
							in.relaxed = true;
							in.waited = 0.0;
						} else if (in.whole < 0 || in.waited > 1.2) {
							// that mesh has nothing the lab can draw: the next that carries its name
							in.relaxed = false;
							if (in.whole >= 0) {
								spdlog::info("Lab: the {}: {} shows nothing, trying the next: {}", in.name, in.meshes[in.tried], Scene::WhyNotDrawn(in.whole));
							}
							Scene::Remove(in.whole);
							in.whole = -1;
							in.waited = 0.0;
							while (in.whole < 0 && ++in.tried < static_cast<int>(in.meshes.size())) {
								in.whole = Scene::Add(in.meshes[in.tried]);
							}
							if (in.whole < 0) {
								spdlog::warn("Lab: none of the {}'s {} meshes showed: a stand-in is used", in.name, in.meshes.size());
								in.standIn = Ours(in.Juice() ? "Berries" : in.Grinds() ? "Sprig" : "Powder");  // (berries: a cluster; a herb: a sprig)
							}
						}
					} else if (in.standIn < 0 && !in.kept && in.whole >= 0 && in.tried < static_cast<int>(in.meshes.size())) {
						in.kept = true;
						if (in.meshes[in.tried] != in.model) {
							Kit::KeepIngredientMesh(in.name, in.meshes[in.tried]);
						}
					}
					if (in.standIn >= 0) {
						// a little heap of it (or berries), in its own colour if it's a liquid
						Scene::Place(in.standIn, at, RotZ(i * 1.3), in.Juice() || in.Grinds() ? 1.0f : 1.6f);
						Scene::Stretch(in.standIn, 1.0f, 1.0f, in.Juice() || in.Grinds() ? 1.0f : 0.7f);
						Scene::Hide(in.standIn, false);
						auto& lk = Scene::LookOf(in.standIn);
						const float dk = in.Juice() ? 0.75f : 1.0f;  // (berries a shade darker than their juice)
						if (in.Grinds()) {
							// a sprig: green, touched with the colour it grinds to (a thistle's purple)
							lk.lift[0] = in.dust[0], lk.lift[1] = in.dust[1], lk.lift[2] = in.dust[2], lk.lift[3] = 0.25f;
						} else {
							lk.lift[0] = in.colour[0] * dk, lk.lift[1] = in.colour[1] * dk, lk.lift[2] = in.colour[2] * dk, lk.lift[3] = in.Liquid() ? 0.8f : 0.2f;
						}
					} else {
						LayAlong(in.whole, at + Vec3{ 0, 0, LieHeight(in.whole, 4.4) * 0.5 }, { 1, 0.15, 0 }, 4.4, 0.0);
					}
					Scene::Hide(in.powder, true);
				} else {
					if (in.at != Ing::At::Juicer) {
						Scene::Hide(in.standIn, true);  // (in the green mortar it's drawn there)
					}
					if (in.at != Ing::At::Mortar) {
						Scene::Hide(in.cloves, true);
					}
					if ((in.at == Ing::At::Dish || in.at == Ing::At::Board || in.at == Ing::At::Paster) && !in.ready && !in.Juice()) {
						Scene::Hide(in.whole, true);
					}
					if (in.at != Ing::At::Board && in.at != Ing::At::Paster) {
						for (auto id : in.bits) {
							Scene::Hide(id, true);
						}
						for (auto id : in.cores) {
							Scene::Hide(id, true);
						}
					}
				}
			}
			// ---- the dishes, and the powder in each; the held one carried and tipping over the flask
			for (int d = 0; d < static_cast<int>(P.dishes.size()); ++d) {
				const auto id = P.dishes[d];
				const bool held = g_hold == Hold::Dish && g_held == d;
				Vec3       base = held ? g_carry : DishAt(d);
				Quat       T{};
				if (held) {
					const Vec3   tgt = (g_overTray && IsPsychedelic()) ? SublimTrayAt()
					                 : (g_overEvap && g_flask && g_flask->Stage() == hb::RefineStage::Concentrate) ? EvapRestAt()
					                                                                                               : MouthAt();
					const Vec3   to = tgt - base;
					const double ang = std::atan2(to.y, to.x);
					T = RotZ(ang) * RotY(Smooth(g_pourT) * 1.5) * RotZ(-ang);
				}
				const bool ready = d < static_cast<int>(P.readyDish.size()) && P.readyDish[d];
				if (Game(Kit::Role::Dish) || ready) {
					Pose p;
					if (FitBox(id, ready ? Kit::Mesh{} : Kit::Get(Kit::Role::Dish), DishAt(d), { 2 * L::kDishR + (ready ? 0.6 : 0.0), 2 * L::kDishR + (ready ? 0.6 : 0.0), 0.0 }, 0.0, false, p)) {
						p.pos = base + T.Rotate(p.pos - DishAt(d));
						p.q = T * p.q;
						Apply(id, p);
						// a ready bowl's contents: the same, shrunk toward the bowl's floor as they're poured
						if (const int i = IngInDish(d); ready && i >= 0 && g_ings[i].contents >= 0) {
							const double k = std::sqrt(Clamp(g_ings[i].left / kDishFull, 0.0, 1.0));
							if (k < 0.08) {
								Scene::Hide(g_ings[i].contents, true);
							} else {
								Pose c = p;
								c.pos = base + (p.pos - base) * k;
								c.s = static_cast<float>(p.s * k);
								Apply(g_ings[i].contents, c);
							}
						}
					}
				} else {
					Scene::Place(id, base, T, 1.0f);
				}
				if (const int i = IngInDish(d); i >= 0) {
					auto&        in = g_ings[i];
					Vec3         bmn, bmx;
					const double full = Clamp(in.left / kDishFull, 0.0, 1.0);
					const double dh = DishHeight(id);
					if (false && in.Juice() && in.squeezed < 0.97 && (in.whole >= 0 || in.standIn >= 0)) {
						// the berries in the dish, pressed smaller as their juice runs out round them
						const double sq = in.squeezed + (g_hold == Hold::Squeeze && g_held == d ? 0.04 * std::sin(g_clock * 18.0) : 0.0);
						if (in.whole >= 0) {
							const double len = 2.8 * (1.0 - 0.65 * sq);
							LayAlong(in.whole, base + T.Rotate(Vec3{ 0, 0, dh * 0.25 + LieHeight(in.whole, len) * 0.5 }), T.Rotate({ 1, 0.25, 0 }), len, 0.0);
						} else {
							const double k = 1.0 - 0.6 * sq;
							Scene::Place(in.standIn, base + T.Rotate(Vec3{ 0, 0, dh * 0.22 }), T, static_cast<float>(0.75 * k));
							Scene::Stretch(in.standIn, 1.0f, 1.0f, static_cast<float>(1.0 - 0.5 * sq));  // (squashed flat)
							Scene::Hide(in.standIn, false);
						}
					} else if (in.Juice()) {
						Scene::Hide(in.whole, true);
						Scene::Hide(in.standIn, true);
					}
					if (in.ready && !held && (Scene::Drawn(id) == 0 || !Scene::Bounds(id, bmn, bmx))) {
						// its bowl shows nothing: once more with its hidden and effect parts drawn too; then a dish of ours
						in.waited += 1.0 / 60.0;
						if (in.waited > 1.2 && !in.relaxed) {
							spdlog::info("Lab: the {}'s bowl shows nothing ({}); trying it with its hidden and effect parts", in.name, Scene::WhyNotDrawn(id));
							Scene::Relax(id);
							Scene::Relax(in.contents);
							in.relaxed = true;
						} else if (in.waited > 3.5) {
							spdlog::warn("Lab: the {}'s bowl still shows nothing ({}): set out in a dish instead", in.name, Scene::WhyNotDrawn(id));
							Scene::Hide(id, true);
							Scene::Remove(in.contents);
							in.contents = -1;
							P.dishes[d] = KitAdd(Kit::Role::Dish);
							P.readyDish[d] = false;
							in.ready = false;
							if (!Game(Kit::Role::Dish)) {
								Scene::Place(P.dishes[d], DishAt(d), {}, 1.0f);
							}
						}
					} else if (in.ready) {
						in.waited = 0.0;
					}
					if (in.ready) {
						// its own bowl, its own powder in it, as it comes
						Scene::Hide(in.powder, true);
						Scene::Hide(in.standIn, true);
						if (in.contents < 0 && full < 0.02 && !held) {
							// poured out, and its contents can't be drawn apart: an empty dish in its place
							P.dishes[d] = KitAdd(Kit::Role::Dish);
							P.readyDish[d] = false;
							Scene::Hide(in.whole, true);
							in.ready = false;
							if (!Game(Kit::Role::Dish)) {
								Scene::Place(P.dishes[d], DishAt(d), {}, 1.0f);
							}
						}
					} else if (in.egg) {
						Scene::Hide(in.powder, true);
						Scene::Hide(in.pool, true);
						DrawEgg(in, d, base, T, dh, full, held);
					} else if (in.Liquid()) {
						// a pool inside the bowl: a bowl narrows to its floor, so the lower it sits the smaller it is. Tipped,
						// it tips with the dish (a level pool would cut out through its side or its foot), runs toward the
						// lip and narrows, and once it's well over it's all in the stream
						Scene::Hide(in.powder, true);
						if (in.pool >= 0) {
							const double tip = held ? Smooth(g_pourT) : 0.0;
							const double z = dh * (0.22 + 0.33 * full) * (1.0 - 0.3 * tip);
							const double r = L::kDishR * (0.42 + 0.3 * (z / dh)) * (1.0 - 0.6 * tip);
							Scene::Hide(in.pool, full < 0.02 || tip > 0.7);
							Scene::Place(in.pool, base + T.Rotate(Vec3{ 0, 0, z }), T * RotZ(g_clock * 0.2), 1.0f);
							Scene::Stretch(in.pool, static_cast<float>(r), static_cast<float>(r), 1.0f);
							auto& lk = Scene::LookOf(in.pool);
							lk.lift[0] = in.colour[0], lk.lift[1] = in.colour[1], lk.lift[2] = in.colour[2], lk.lift[3] = 0.98f;
							lk.emissive[0] = in.colour[0] * 0.08f, lk.emissive[1] = in.colour[1] * 0.08f, lk.emissive[2] = in.colour[2] * 0.08f;
							lk.shadow = false;
							lk.unshadowed = true;
							lk.occludes = false;
							lk.fx[3] = 0.0f;
							lk.fx2[2] = 0.94f;  // elimina reflexo especular branco/amarelo do braseiro no prato
						}
					} else {
						// on the bowl's floor, inside its sloping sides
						// tipped with the dish, kept to the bowl's floor (a bowl narrows to it: a wider heap would show through
						// its side when it's tipped), smaller while it's tipped
						const double tipK = held ? 1.0 - 0.4 * Smooth(g_pourT) : 1.0;
						Heap(in, base + T.Rotate(Vec3{ 0, 0, dh * 0.24 }), L::kDishR * 0.42 * std::sqrt(full) * tipK, g_flask->At(i).Paste() || in.paste || in.Chops(), T);
					}
				}
			}
			// ---- the fire: the brazier's pan at its notch, the coals in it (glowing as they burn), the charcoal waiting
			// in its dish, the bellows, the candle's flame and the taper
			const double fl = g_brazier.Flame();
			const double glow = g_brazier.Glow();
			Scene::Hide(P.pan, true);  // (the coals lie in the game's burner)
			Scene::Hide(P.post, true);
			auto lumpPose = [&](Scene::Id a_id, const Vec3& a_at, double a_turn, double a_size) {
				if (a_id < 0) {
					return;
				}
				Pose p;
				if (FitBox(a_id, Kit::Mesh{}, a_at, { a_size, a_size, 0.0 }, a_turn, false, p)) {
					Apply(a_id, p);
				}
			};
			{
				// in the pan, a ring of lumps on the bottom and one on top
				static const double kSlots[hb::Brazier::kMaxCoals][3] = {
					{ -0.7, -0.4, 0.0 }, { 0.75, -0.3, 0.0 }, { 0.0, 0.8, 0.0 }, { 0.05, -0.95, 0.0 }, { -0.85, 0.55, 0.0 }, { 0.1, 0.0, 0.35 }
				};
				const int    n = g_brazier.Coals();
				const double burning = g_brazier.Burning();
				for (int k = 0; k < static_cast<int>(P.coals.size()); ++k) {
					const auto id = P.coals[k];
					if (k >= n) {
						Scene::Hide(id, true);
						continue;
					}
					// the first lumps in are the ones burning; the last of those part burnt away (smaller)
					const double left = Clamp(burning - k, 0.0, 1.0);
					const bool   alight = g_brazier.Lit() && left > 0.0;
					const double size = alight ? 0.62 * (0.55 + 0.45 * left) : 0.62;
					const Vec3   at = PanAt() + Vec3{ kSlots[k][0] * 0.55, kSlots[k][1] * 0.55, 0.05 + kSlots[k][2] * 0.6 };
					lumpPose(id, at, k * 1.3, size);
					auto& lk = Scene::LookOf(id);
					const double flick = 0.85 + 0.15 * std::sin(g_clock * (3.0 + k) + k * 1.7);
					const double e = alight ? Clamp(glow, 0.0, 1.4) * flick * (0.6 + 0.4 * left) : 0.0;
					lk.emissive[0] = static_cast<float>(1.6 * e);
					lk.emissive[1] = static_cast<float>(0.42 * e);
					lk.emissive[2] = static_cast<float>(0.08 * e);
					// burnt lumps grey over with ash
					const float ash = static_cast<float>(alight ? 0.25 * (1.0 - left) : 0.0);
					CoalLook(id);
					lk.lift[3] += ash;
				}
				// the charcoal waiting in its dish
				// (heaped up out of the bowl, so they show over its rim)
				static const double kHeap[6][3] = { { 0, 0, 0.2 }, { 0.95, 0.35, 0.15 }, { -0.9, 0.45, 0.15 }, { 0.25, -0.95, 0.15 }, { 0.15, 0.3, 0.85 }, { -0.45, -0.55, 0.75 } };
				for (int k = 0; k < static_cast<int>(P.coalHeap.size()); ++k) {
					lumpPose(P.coalHeap[k], CoalsAt() + Vec3{ kHeap[k][0], kHeap[k][1], 0.3 + kHeap[k][2] }, k * 2.1, 1.45);
					CoalLook(P.coalHeap[k]);
				}
				if (g_hold == Hold::Coal) {
					lumpPose(P.coalCarry, g_carry, 0.4, 1.4);
					CoalLook(P.coalCarry);
				} else {
					Scene::Hide(P.coalCarry, true);
				}
			}
			if (glow > 0.03) {
				const Vec3 fz = CoalTopAt();
				const int  licks = 2 + static_cast<int>(glow * 3.0);
				for (int k = 0; k < licks; ++k) {
					const float c[4] = { 1, 1, 1, static_cast<float>(Clamp(glow * 1.2, 0.0, 1.0)) };
					const double a = Hash(k, 5) * 6.283, r = Hash(k, 6) * L::kPanR * 0.6;
					sp.push_back(Sprite(fz + Vec3{ std::cos(a) * r, std::sin(a) * r, 0.1 }, static_cast<float>(0.2 + 0.4 * glow * (0.7 + 0.3 * Hash(k, 3))),
						c, Render3D::Sprite::Kind::Flame, 3.0f + k * 1.7f, 1.8f));
				}
				const float g[4] = { 1.0f, 0.42f, 0.1f, static_cast<float>(0.25 * glow) };
				sp.push_back(Sprite(fz + Vec3{ 0, 0, 0.4 }, static_cast<float>(2.4 + 2.0 * glow), g, Render3D::Sprite::Kind::Glow));
				Scene::SetFire(fz + Vec3{ 0, 0, 0.6 }, static_cast<float>(0.3 + 0.55 * glow));
				// a pump of the bellows: the air up through the grate's holes, sparks rising off the coals
				if (g_clock - g_pumpT < 0.5 && Hash(static_cast<int>(g_clock * 30.0), 21) < 0.5) {
					const int   h = static_cast<int>(g_clock * 30.0);
					const float ec[4] = { 1.0f, 0.6f, 0.18f, 1.0f };
					const double a = Hash(h, 22) * 6.283, r = Hash(h, 23) * L::kPanR * 0.7;
					Spray(PanAt() + Vec3{ std::cos(a) * r, std::sin(a) * r, 0.2 }, 1, ec, 0.4, 2.6, 0.035f, -4.0, false, Render3D::Sprite::Kind::Ember, 1.0);
				}
				if (Hash(static_cast<int>(g_clock * 7.0), 9) < 0.15 * glow) {
					const float ec[4] = { 1.0f, 0.55f, 0.15f, 1.0f };
					Spray(fz + Vec3{ (Hash(static_cast<int>(g_clock * 7.0), 10) - 0.5) * 2.0, 0, 0.2 }, 1, ec, 0.3, 1.6, 0.04f, -5.0, false, Render3D::Sprite::Kind::Ember, 1.2);
				}
			} else {
				Scene::SetFire(CoalTopAt(), 0.0f);
			}
			Scene::SetHaze(CoalTopAt() + Vec3{ 0, 0, 1.5 }, static_cast<float>(fl * 0.4));
			// the bellows: the top board hinged open, squeezed shut by a pump and easing back
			{
				const Quat   yaw = RotZ(BellowsYaw());
				const double since = g_clock - g_pumpT;
				const double squeeze = since < 0.15 ? Smooth(since / 0.15) : since < 0.8 ? 1.0 - Smooth((since - 0.15) / 0.65) : 0.0;
				const double open = 0.21 - 0.17 * squeeze;
				const Vec3   hinge = BellowsAt() + yaw.Rotate(Vec3{ -1.0, 0, 0.18 });
				Scene::Place(P.bellowsTop, hinge, yaw * RotY(open), 1.0f);
				Scene::Place(P.bellowsLeather, hinge, yaw, 1.0f);
				Scene::Stretch(P.bellowsLeather, 1.0f, 1.0f, static_cast<float>((std::max)(0.05, 5.0 * std::sin(open))));
			}
			// the candle's flame, always lit
			{
				int k = 0;
				for (const auto& cf : CandleFlames()) {
					const float c[4] = { 1, 1, 1, 0.9f };
					sp.push_back(Sprite(cf + Vec3{ 0, 0, 0.12 }, 0.36f, c, Render3D::Sprite::Kind::Flame, 7.0f + 3.1f * k, 2.2f));
					const float g[4] = { 1.0f, 0.6f, 0.25f, 0.2f };
					sp.push_back(Sprite(cf + Vec3{ 0, 0, 0.35 }, 2.0f, g, Render3D::Sprite::Kind::Glow));
					++k;
				}
			}
			// the taper: lying by the candle, or held by its end (lit at the candle)
			{
				Vec3 tip;
				Quat q;
				if (g_hold == Hold::Taper) {
					q = TaperHeldQ();
					tip = g_carry;
				} else {
					q = RotZ(0.28);
					tip = TaperRestTip();
				}
				Scene::Place(P.taper, tip - q.Rotate(Vec3{ kTaperLen, 0, 0 }), q, 1.0f);
				if (g_taperLit && g_hold == Hold::Taper) {
					const float c[4] = { 1, 1, 1, 0.95f };
					sp.push_back(Sprite(tip + Vec3{ 0, 0, 0.15 }, 0.2f, c, Render3D::Sprite::Kind::Flame, 11.0f, 2.0f));
				}
			}
			// a fire spell cast at the coals: a jet of flame from your hand to the pan
			if (g_castT >= 0.0 && g_clock - g_castT < 0.9) {
				const double t = g_clock - g_castT;
				const Vec3   from = PanAt() + Vec3{ -6.0, -16.0, 9.0 }, to = CoalTopAt();
				const double reach = Clamp(t / 0.45, 0.0, 1.0), fade = t > 0.6 ? 1.0 - (t - 0.6) / 0.3 : 1.0;
				for (int k = 0; k < 14; ++k) {
					const double u = std::fmod(k / 14.0 + t * 2.2, 1.0) * reach;
					const Vec3   p = from + (to - from) * u + Vec3{ (Hash(k, 21) - 0.5) * 0.6, (Hash(k, 22) - 0.5) * 0.6, (Hash(k, 23) - 0.5) * 0.6 };
					const float  c[4] = { 1, 1, 1, static_cast<float>(0.9 * fade) };
					sp.push_back(Sprite(p, static_cast<float>(0.5 + 0.6 * u), c, Render3D::Sprite::Kind::Flame, 13.0f + k, 1.3f));
				}
			}
			// ---- the flask: glass; the water in it, coloured as the powders go in and steep
			if (P.appWater >= 0) {
				const double z = LiquidZ();
				const double dz = z - L::kBulbZ;
				const double r = L::kBulbR * std::sqrt((std::max)(0.02, 1.0 - (dz / L::kBulbRz) * (dz / L::kBulbRz))) - 0.15;
				const double tmp = g_flask->Temp();
				// the water takes the colours of what's gone into it (each ingredient's own: its powder's, its juice's),
				// deepening as it steeps; distilling, it turns to the potion's own colour (a poison's green, a resist's
				// element, a restore's red, blue or green)
				double mixc[3]{}, wsum = 0.0, amount = 0.0;
				for (int i = 0; i < g_flask->Count() && i < static_cast<int>(g_ings.size()); ++i) {
					const auto&  r = g_flask->At(i);
					const double w = r.dissolved * (std::min)(r.dosed, 1.5);
					const float* c3 = g_ings[i].Liquid() ? g_ings[i].colour : g_ings[i].dust;
					for (int c = 0; c < 3; ++c) {
						mixc[c] += c3[c] * w;
					}
					wsum += w;
					amount += w;
				}
				const float water[3] = { 0.42f, 0.52f, 0.56f };  // (clear water: dark, mostly the glass's)
				float       steep[3];
				for (int c = 0; c < 3; ++c) {
					steep[c] = static_cast<float>(wsum > 0.0 ? mixc[c] / wsum : water[c]);
				}
				const double k = Clamp(amount / (std::max)(1, g_flask->BaseCount()) * (0.60 + 0.40 * g_flask->Steeped()), 0.0, 1.0);
				const double turn = (g_flask->BaseDistilDone() || g_flask->InRefinement()) ? 1.0 :
				                    (g_flask->Distilling() || g_flask->Run() > 0.0 ? Smooth(Clamp(g_flask->Run() / 0.5, 0.0, 1.0) * 0.85 + 0.15) : 0.0);
				// the game's water in the flask (and the bulb by it), coloured so, down to its level as it boils off
				auto& lk = Scene::LookOf(P.appWater);
				for (int c = 0; c < 3; ++c) {
					const double brew = water[c] + (steep[c] - water[c]) * k;  // the ingredients in the water
					lk.lift[c] = static_cast<float>(brew + (g_brew.colour[c] - brew) * turn);
				}
				lk.lift[3] = 0.85f;
				lk.alpha = 0.82f;  // (a little clear: the glass's far side faintly through it)
				lk.shadow = false;
				lk.occludes = false;
				std::memset(lk.clips, 0, sizeof(lk.clips));
				lk.clips[0][2] = 1.0f, lk.clips[0][3] = static_cast<float>(z);
				lk.fx2[0] = static_cast<float>(Clamp((tmp - 0.4) * 1.8, 0.0, 1.0));
				// the distillate in the retort: gathering as it runs, the potion's colour
				if (P.appDrip >= 0) {
					const double run = Clamp(g_flask->Run() / (std::max)(0.05, g_flask->Tails()), 0.0, 1.0);
					Scene::Hide(P.appDrip, run < 0.01);
					auto& dl = Scene::LookOf(P.appDrip);
					for (int c = 0; c < 3; ++c) {
						dl.lift[c] = g_brew.colour[c];
					}
					dl.lift[3] = 0.85f;
					dl.shadow = false;
					dl.occludes = false;
					std::memset(dl.clips, 0, sizeof(dl.clips));
					dl.clips[0][2] = 1.0f;
					dl.clips[0][3] = static_cast<float>(L::kRetortLo + (L::kRetortHi - L::kRetortLo) * (0.15 + 0.85 * run));
				}
				// bubbles: a few small ones at a simmer, a roil at the boil
				if (g_flask->Bubbling()) {
					const int n = g_flask->Boiling() ? 14 : 6;
					for (int b = 0; b < n; ++b) {
						const double p = std::fmod(t * (0.8 + 0.6 * Hash(b, 11)) + Hash(b, 12), 1.0);
						const double a = Hash(b, 13) * 2 * kPi, rr = Hash(b, 14) * r * 0.8;
						const float  c[4] = { 0.95f, 0.95f, 0.95f, static_cast<float>(0.7 * (1.0 - p * p)) };
						sp.push_back(Sprite({ L::kFlaskX + std::cos(a) * rr, L::kFlaskY + std::sin(a) * rr, z + 0.02 }, static_cast<float>(0.08 + 0.22 * p * (g_flask->Boiling() ? 1.6 : 1.0)),
							c, Render3D::Sprite::Kind::Bubble));
					}
				}
				// steam: out of the open neck at the boil (the head lifted), or a haze inside the glass with it on
				if (tmp > 0.7) {
					const double s = Clamp((tmp - 0.7) / 0.2, 0.0, 1.0);
					for (int k2 = 0; k2 < 6; ++k2) {
						const double p = std::fmod(t * 0.35 + k2 / 6.0, 1.0);
						const Vec3   at = g_head < 0.5 ? MouthAt() + Vec3{ std::sin(t * 0.7 + k2) * p * 1.5, 0.0, p * 9.0 } :
						                                 Vec3{ L::kFlaskX + std::sin(t + k2) * 1.5, L::kFlaskY, z + 0.8 + p * 3.0 };
						const float  c[4] = { 0.92f, 0.92f, 0.92f, static_cast<float>(0.16 * s * (1.0 - p)) };
						sp.push_back(Sprite(at, static_cast<float>((g_head < 0.5 ? 0.8 : 0.5) + p * 2.0), c, Render3D::Sprite::Kind::Smoke, k2 * 2.3f));
					}
				}
			}
			// ---- the flask's stopper: in its top, or lying on the plinth beside it; the burner's air vent; the coals' glow
			{
				// (in the mouth: half pushed in; out: lying on its side on the base)
				const double k = Smooth(g_head);
				const Vec3   rest = StopperRest() + Vec3{ 0, 0, 0.6 }, seat = MouthAt() + Vec3{ 0, 0, -0.5 };
				const Vec3   at = rest * (1.0 - k) + seat * k + Vec3{ 0, 0, std::sin(k * kPi) * 3.0 };
				if (g_hold == Hold::Stopper) {
					Scene::Place(P.stopper, g_carry, {}, 1.0f);  // (carried upright, ready to push in)
				} else {
					Scene::Place(P.stopper, at, Quat::Nlerp(RotZ(0.4) * RotY(kPi * 0.5) * Quat{}, Quat{}, k), 1.0f);
				}
				Scene::Place(P.damper, HandleAt(), RotZ(DamperAngle()), 1.55f);
				{
					float mx = 0.0f, my = 0.0f;
					Overlay::MousePos(mx, my);
					const bool hoverDamper = g_hold == Hold::Pan || (g_hold == Hold::None && NearScreen(HandleAt(), mx, my, 1.8, 34.0f));
					auto& dl = Scene::LookOf(P.damper);
					dl.lift[0] = 0.95f; dl.lift[1] = 0.78f; dl.lift[2] = 0.36f;
					dl.lift[3] = hoverDamper ? 0.35f : 0.14f;
					dl.emissive[0] = hoverDamper ? 0.45f : 0.10f;
					dl.emissive[1] = hoverDamper ? 0.32f : 0.06f;
					dl.emissive[2] = hoverDamper ? 0.08f : 0.01f;
				}
				// the coals' grate, the coals on it; under it, their glow through its holes (brighter as the air's blown)
				Scene::Place(P.grate, PanAt() - Vec3{ 0, 0, kGrateT }, {}, 1.0f);
				Scene::Place(P.grateGlow, PanAt() - Vec3{ 0, 0, kGrateT + 0.3 }, {}, 1.0f);
				{
					const double gw = g_brazier.Lit() ? Clamp(g_brazier.Glow(), 0.0, 1.5) : 0.0;
					const double pumped = Clamp(1.0 - (g_clock - g_pumpT) / 0.9, 0.0, 1.0);
					const double e = gw * (0.75 + 0.25 * std::sin(g_clock * 5.3)) * (1.0 + 0.8 * pumped);
					auto& lg = Scene::LookOf(P.grateGlow);
					lg.emissive[0] = static_cast<float>(2.4 * e), lg.emissive[1] = static_cast<float>(0.7 * e), lg.emissive[2] = static_cast<float>(0.12 * e);
					Scene::Hide(P.grateGlow, gw <= 0.01);
				}
				Scene::Hide(P.appGlow, !g_brazier.Lit() || g_brazier.Glow() < 0.15);
			}
			// ---- Estações dedicadas de Refino no centro da mesa (exibe apenas a estação ativa por vez)
			const int activeSt = ActiveStation();
			// Visibilidade da Estação de Concentração (activeSt == 3)
			if (P.concStand >= 0) Scene::Hide(P.concStand, activeSt != 3);
			if (P.spiritLamp >= 0) Scene::Hide(P.spiritLamp, activeSt != 3);
			if (P.lampKnob >= 0) Scene::Hide(P.lampKnob, activeSt != 3);
			if (P.evapDish >= 0) Scene::Hide(P.evapDish, activeSt != 3);
			if (P.evapLiquid >= 0 && activeSt != 3) Scene::Hide(P.evapLiquid, true);
			if (P.stirRod >= 0) Scene::Hide(P.stirRod, activeSt != 3);
			// Visibilidade da Estação de Estabilizar (activeSt == 1)
			if (P.coolingBath >= 0) Scene::Hide(P.coolingBath, activeSt != 1);
			if (P.reactStand >= 0) Scene::Hide(P.reactStand, activeSt != 1);
			if (P.reactCradle >= 0) Scene::Hide(P.reactCradle, activeSt != 1);
			if (P.reactLiquid >= 0 && activeSt != 1) Scene::Hide(P.reactLiquid, true);
			if (P.catalystVial >= 0) Scene::Hide(P.catalystVial, activeSt != 1);
			if (P.dropper >= 0) Scene::Hide(P.dropper, activeSt != 1);
			// Visibilidade da Estação de Purificar (activeSt == 2)
			if (P.filterTower >= 0) Scene::Hide(P.filterTower, activeSt != 2);
			if (P.filterFunnel >= 0) Scene::Hide(P.filterFunnel, activeSt != 2);
			if (P.filterValve >= 0) Scene::Hide(P.filterValve, activeSt != 2);
			if (P.filterBed >= 0 && activeSt != 2) Scene::Hide(P.filterBed, true);
			if (P.funnelLiquid >= 0 && activeSt != 2) Scene::Hide(P.funnelLiquid, true);
			if (P.filterMediaBowl >= 0) Scene::Hide(P.filterMediaBowl, activeSt != 2);
			if (P.brassScoop >= 0) Scene::Hide(P.brassScoop, activeSt != 2);
			if (P.scoopPowder >= 0 && activeSt != 2) Scene::Hide(P.scoopPowder, true);

			// ---- Estação dedicada de Concentração (tripé + lamparina + rosca + cadinho + líquido + bastão de vidro)
			if (activeSt == 3 && P.evapDish >= 0 && g_flask && g_flask->Spec().concentrate) {
				float mx = 0.0f, my = 0.0f;
				Overlay::MousePos(mx, my);
				const bool inConc = g_flask->Stage() == hb::RefineStage::Concentrate;
				// Rosca da lamparina: gira ao redor do eixo da haste conforme o notch
				if (P.lampKnob >= 0) {
					const double knobSpin = g_flask->LampNotch() * 0.65;
					const Quat   kq = RotZ(-0.60) * RotX(knobSpin);
					Scene::Place(P.lampKnob, LampKnobAt(), kq, 1.15f);
					const bool hoverKnob = g_hold == Hold::LampKnob || (g_hold == Hold::None && NearScreen(LampKnobAt(), mx, my, 1.1, 28.0f));
					auto& kl = Scene::LookOf(P.lampKnob);
					kl.lift[0] = 0.98f; kl.lift[1] = 0.80f; kl.lift[2] = 0.36f;
					kl.lift[3] = hoverKnob ? 0.35f : 0.12f;
					kl.emissive[0] = hoverKnob ? 0.45f : 0.08f;
					kl.emissive[1] = hoverKnob ? 0.30f : 0.05f;
					kl.emissive[2] = hoverKnob ? 0.08f : 0.01f;
				}
				// Chama da lamparina a óleo
				if (g_flask->LampLit()) {
					const double lf = g_flask->LampFlame();
					const Vec3   wAt = LampWickAt();
					const float  fc[4] = { 1.0f, 0.95f, 0.82f, static_cast<float>(Clamp(0.55 + lf * 0.45, 0.4, 1.0)) };
					sp.push_back(Sprite(wAt + Vec3{ 0, 0, 0.15 + lf * 0.18 }, static_cast<float>(0.24 + 0.38 * lf), fc, Render3D::Sprite::Kind::Flame, 19.0f, 2.0f));
					const float  gc[4] = { 1.0f, 0.58f, 0.16f, static_cast<float>(0.22 + 0.25 * lf) };
					sp.push_back(Sprite(wAt + Vec3{ 0, 0, 0.35 }, static_cast<float>(1.8 + 1.8 * lf), gc, Render3D::Sprite::Kind::Glow));
				}
				// Cadinho evaporador de cobre: no tripé ou levado até o frasco
				Vec3 evapPos = EvapRestAt();
				Quat evapRot = RotZ(kEvapRestYaw);
				if (g_hold == Hold::EvapDish) {
					evapPos = g_carry;
					const Vec3   to = g_vialAt - evapPos;
					const double ang = std::atan2(to.y, to.x);
					evapRot = RotZ(ang) * RotY(Smooth(g_evapPourT) * 1.15) * RotZ(-ang) * RotZ(kEvapRestYaw);
				}
				Scene::Place(P.evapDish, evapPos, evapRot, 1.0f);
				{
					const bool hoverEvap = g_hold == Hold::EvapDish || (inConc && g_flask->ConcentrateStep() == hb::ConcStep::PourBack && g_hold == Hold::None && (NearScreen(EvapHandleAt(), mx, my, 2.0, 34.0f) || OverEvap(mx, my)));
					auto& el = Scene::LookOf(P.evapDish);
					el.emissive[0] = hoverEvap ? 0.28f : 0.0f;
					el.emissive[1] = hoverEvap ? 0.16f : 0.0f;
					el.emissive[2] = hoverEvap ? 0.05f : 0.0f;
				}
				// Líquido dentro do cadinho: sobe ao despejar base, reduz e brilha mais intenso ao concentrar, gira com a agitação
				if (P.evapLiquid >= 0) {
					const double lv = g_flask->EvapLiquidLevel();
					const bool   showLiq = lv > 0.02 && (g_hold != Hold::EvapDish || g_evapPourT < 0.72);
					Scene::Hide(P.evapLiquid, !showLiq);
					if (showLiq) {
						const double dz = L::kEvapFloor + 0.12 + lv * 1.05;
						const double rad = 2.05 + lv * 0.95;
						const double prog = g_flask->ConcentrateProgress();
						const double crust = g_flask->ConcCrust();
						const double foam = g_flask->ConcFoam();
						Scene::Place(P.evapLiquid, evapPos + evapRot.Rotate(Vec3{ 0, 0, dz }), evapRot * RotZ(g_stirAngle + t * (0.25 + g_flask->StirSpeed() * 0.08)), 1.0f);
						Scene::Stretch(P.evapLiquid, static_cast<float>(rad), static_cast<float>(rad), 1.0f);
						auto& ll = Scene::LookOf(P.evapLiquid);
						for (int c = 0; c < 3; ++c) {
							double col = g_brew.colour[c] * (0.95 + 0.30 * prog);
							col = col * (1.0 - crust * 0.55) + 0.12 * crust;
							col = col * (1.0 - foam * 0.45) + 0.95 * foam;
							ll.lift[c] = static_cast<float>(Clamp(col, 0.0, 1.0));
							ll.emissive[c] = static_cast<float>(g_brew.colour[c] * (0.12 + 0.48 * prog) * (1.0 - crust * 0.6));
						}
						ll.lift[3] = 0.95f;
						ll.alpha = 0.92f;
						ll.shadow = false;
						ll.unshadowed = true;
						ll.occludes = false;
						ll.fx[3] = 0.85f;
						// Bolhas e vapor do cadinho aquecido
						const double ct = g_flask->ConcTemp();
						if (g_hold != Hold::EvapDish && ct > g_flask->SimmerLo() - 0.02) {
							const int nb = ct > g_flask->ReduceLo() ? 10 : 4;
							for (int b = 0; b < nb; ++b) {
								const double p = std::fmod(t * (1.0 + 0.7 * Hash(b, 51)) + Hash(b, 52), 1.0);
								const double a = Hash(b, 53) * 2.0 * kPi, rr = Hash(b, 54) * rad * 0.78;
								const float  bc[4] = { 0.96f, 0.96f, 0.94f, static_cast<float>((0.65 + 0.3 * foam) * (1.0 - p * p)) };
								sp.push_back(Sprite(evapPos + Vec3{ std::cos(a) * rr, std::sin(a) * rr, dz + 0.05 }, static_cast<float>(0.09 + 0.18 * p * (1.0 + foam)), bc, Render3D::Sprite::Kind::Bubble));
							}
						}
						if (g_hold != Hold::EvapDish && ct > g_flask->ReduceLo() - 0.05) {
							const double s = Clamp((ct - (g_flask->ReduceLo() - 0.05)) / 0.25, 0.0, 1.0);
							for (int k2 = 0; k2 < 5; ++k2) {
								const double p = std::fmod(t * 0.42 + k2 / 5.0, 1.0);
								const Vec3   at = evapPos + Vec3{ std::sin(t * 0.9 + k2) * p * 1.4, std::cos(t * 0.7 + k2) * p * 0.8, dz + 0.4 + p * 6.5 };
								const float  sc[4] = {
									static_cast<float>(0.90 - 0.55 * crust + 0.10 * prog * g_brew.colour[0]),
									static_cast<float>(0.90 - 0.58 * crust + 0.10 * prog * g_brew.colour[1]),
									static_cast<float>(0.90 - 0.62 * crust + 0.10 * prog * g_brew.colour[2]),
									static_cast<float>((0.18 + 0.18 * crust) * s * (1.0 - p))
								};
								sp.push_back(Sprite(at, static_cast<float>(0.65 + p * 1.8), sc, Render3D::Sprite::Kind::Smoke, 25.0f + k2 * 1.9f));
							}
						}
					}
				}
				// Bastão de vidro alquímico: deitado sobre a madeira limpa ou mergulhado no cadinho agitando
				if (P.stirRod >= 0) {
					if (g_hold == Hold::StirRod) {
						const Vec3 d = g_stirTip - (EvapRestAt() + Vec3{ 0, 0, L::kEvapFloor + 0.35 });
						const Quat tilt = RotX(d.y * 0.12 - 0.18) * RotY(-d.x * 0.12 + 0.16);
						Scene::Place(P.stirRod, g_stirTip, tilt, 1.0f);
					} else {
						Scene::Place(P.stirRod, StirRodRestAt(), RotZ(0.08) * RotY(kPi * 0.5), 1.0f);
					}
					const bool hoverRod = g_hold == Hold::StirRod || (inConc && g_flask->ConcentrateStep() == hb::ConcStep::ReduceAndStir && g_hold == Hold::None && NearScreen(StirRodMidAt(), mx, my, 3.2, 36.0f));
					auto& rl = Scene::LookOf(P.stirRod);
					rl.emissive[0] = hoverRod ? 0.30f : 0.04f;
					rl.emissive[1] = hoverRod ? 0.35f : 0.05f;
					rl.emissive[2] = hoverRod ? 0.38f : 0.06f;
				}
			}
			// ---- Estação dedicada de Estabilizar (bacia de banho de gelo + suporte deslizante + frasco de reação + pipeta)
			if (activeSt == 1 && P.reactCradle >= 0 && g_flask && g_flask->Spec().stabilize) {
				float mx = 0.0f, my = 0.0f;
				Overlay::MousePos(mx, my);
				const bool inStab = g_flask->Stage() == hb::RefineStage::Stabilize;
				const auto ss = g_flask->StabilizeStep();
				if (P.coolingBath >= 0) {
					Scene::Place(P.coolingBath, ConcAt(), {}, 1.0f);
					// Leve reflexo frio azulado na água/gelo da bacia
					auto& bl = Scene::LookOf(P.coolingBath);
					bl.emissive[0] = 0.03f; bl.emissive[1] = 0.08f; bl.emissive[2] = 0.14f;
				}
				if (P.reactStand >= 0) {
					Scene::Place(P.reactStand, ConcAt(), {}, 1.0f);
				}
				// Berço + frasco de reação: desliza verticalmente no trilho ou é carregado até o frasco final em PourBack
				Vec3 reactPos = ReactFlaskAt();
				Quat reactRot{};
				if (g_hold == Hold::ReactPour) {
					reactPos = g_carry;
					const Vec3   to = g_vialAt - reactPos;
					const double ang = std::atan2(to.y, to.x);
					reactRot = RotZ(ang) * RotY(Smooth(g_reactPourT) * 1.25) * RotZ(-ang);
				}
				Scene::Place(P.reactCradle, reactPos, reactRot, 1.0f);
				{
					const bool hoverCradle = g_hold == Hold::ReactCradle || g_hold == Hold::ReactPour ||
						(inStab && g_hold == Hold::None && (ss == hb::StabStep::Balance || ss == hb::StabStep::PourBack) &&
						 (NearScreen(ReactHandleAt(), mx, my, 2.2, 36.0f) || NearScreen(ReactFlaskAt() + Vec3{ 0, 0, 1.8 }, mx, my, 2.2, 34.0f)));
					auto& cl = Scene::LookOf(P.reactCradle);
					cl.emissive[0] = hoverCradle ? 0.14f : 0.0f;
					cl.emissive[1] = hoverCradle ? 0.24f : 0.0f;
					cl.emissive[2] = hoverCradle ? 0.30f : 0.0f;
				}
				// Líquido no frasco de reação: pulsa e muda tom conforme estabilidade (azul-gelo se frio, vermelho se volátil)
				if (P.reactLiquid >= 0) {
					const double lv = g_flask->ReactLiquidLevel();
					const bool   showLiq = lv > 0.02 && (g_hold != Hold::ReactPour || g_reactPourT < 0.72);
					Scene::Hide(P.reactLiquid, !showLiq);
					if (showLiq) {
						const double dz = 0.45 + lv * 1.65;
						const double rad = 1.25 + lv * 0.45;
						const double st = g_flask->StabLevel();
						const double hot = Clamp((st - g_flask->StabHi()) / 0.25, 0.0, 1.0);
						const double cold = Clamp((g_flask->StabLo() - st) / 0.25, 0.0, 1.0);
						const double pulse = 0.5 + 0.5 * std::sin(t * (3.0 + hot * 9.0));
						Scene::Place(P.reactLiquid, reactPos + reactRot.Rotate(Vec3{ 0, 0, dz }), reactRot * RotZ(t * (0.4 + hot * 1.5)), 1.0f);
						Scene::Stretch(P.reactLiquid, static_cast<float>(rad), static_cast<float>(rad), 1.0f);
						auto& rl = Scene::LookOf(P.reactLiquid);
						for (int c = 0; c < 3; ++c) {
							const double hotCol[3]  = { 1.0, 0.32, 0.14 };
							const double coldCol[3] = { 0.48, 0.84, 1.0 };
							double col = g_brew.colour[c];
							col = col * (1.0 - hot * 0.55) + hotCol[c] * (hot * 0.55);
							col = col * (1.0 - cold * 0.55) + coldCol[c] * (cold * 0.55);
							rl.lift[c] = static_cast<float>(Clamp(col, 0.0, 1.0));
							rl.emissive[c] = static_cast<float>(col * (0.14 + 0.38 * hot * pulse + 0.22 * cold));
						}
						rl.lift[3] = 0.94f;
						rl.alpha = 0.90f;
						rl.shadow = false;
						rl.unshadowed = true;
						rl.occludes = false;
						// Bolhas agitadas se a reação estiver quente/instável
						if (g_hold != Hold::ReactPour && st > g_flask->StabHi() - 0.04) {
							const int nb = st > g_flask->StabHi() ? 9 : 4;
							for (int b = 0; b < nb; ++b) {
								const double p = std::fmod(t * (1.2 + 0.8 * Hash(b, 71)) + Hash(b, 72), 1.0);
								const double a = Hash(b, 73) * 2.0 * kPi, rr = Hash(b, 74) * rad * 0.72;
								const float  bc[4] = { 1.0f, static_cast<float>(0.92 - 0.35 * hot), static_cast<float>(0.92 - 0.55 * hot), static_cast<float>(0.72 * (1.0 - p * p)) };
								sp.push_back(Sprite(reactPos + Vec3{ std::cos(a) * rr, std::sin(a) * rr, dz + 0.06 }, static_cast<float>(0.08 + 0.15 * p), bc, Render3D::Sprite::Kind::Bubble));
							}
						}
					}
				}
				// Frasco de catalisador e pipeta conta-gotas na madeira limpa
				if (P.catalystVial >= 0) {
					Scene::Place(P.catalystVial, CatalystVialAt(), {}, 1.0f);
					auto& vl = Scene::LookOf(P.catalystVial);
					vl.emissive[0] = 0.04f; vl.emissive[1] = 0.16f; vl.emissive[2] = 0.24f;
				}
				if (P.dropper >= 0) {
					if (g_hold == Hold::Dropper) {
						// Pipeta vertical, ponta voltada para baixo pronta para pingar no gargalo
						Scene::Place(P.dropper, g_carry + Vec3{ 0, 0, 3.6 }, RotX(kPi) * RotY(0.12), 1.0f);
					} else {
						Scene::Place(P.dropper, DropperRestAt(), RotZ(0.15) * RotY(kPi * 0.5), 1.0f);
					}
					const bool hoverDropper = g_hold == Hold::Dropper ||
						(inStab && ss == hb::StabStep::Balance && g_hold == Hold::None &&
						 (NearScreen(DropperMidAt(), mx, my, 2.6, 34.0f) || NearScreen(CatalystVialAt() + Vec3{ 0, 0, 1.5 }, mx, my, 2.0, 32.0f)));
					auto& dl = Scene::LookOf(P.dropper);
					dl.emissive[0] = hoverDropper ? 0.18f : 0.04f;
					dl.emissive[1] = hoverDropper ? 0.38f : 0.08f;
					dl.emissive[2] = hoverDropper ? 0.45f : 0.10f;
				}
			}
			// ---- Estação dedicada de Purificar (torre de filtragem + funil + torneira + carvão ativado + colherinha)
			if (activeSt == 2 && P.filterTower >= 0 && g_flask && g_flask->Spec().purify) {
				float mx = 0.0f, my = 0.0f;
				Overlay::MousePos(mx, my);
				const bool inPur = g_flask->Stage() == hb::RefineStage::Purify;
				const auto ps = g_flask->PurifyStepState();
				Scene::Place(P.filterTower, FilterTowerAt(), {}, 1.0f);
				// Funil de vidro (com leve vibração lateral ao clicar para desentupir)
				const double sinceShake = g_clock - g_funnelShakeT;
				const double shakeX = sinceShake < 0.26 ? std::sin(sinceShake * 55.0) * 0.22 * (1.0 - sinceShake / 0.26) : 0.0;
				const Vec3   funnelPos = FilterTowerAt() + Vec3{ shakeX, 0.0, 0.0 };
				if (P.filterFunnel >= 0) {
					Scene::Place(P.filterFunnel, funnelPos, {}, 1.0f);
					const bool hoverFunnel = inPur && ps == hb::PurifyStep::FilterRun && g_hold == Hold::None && g_flask->FilterClog() > 0.15 &&
						NearScreen(FilterFunnelTopAt() - Vec3{ 0, 0, 1.5 }, mx, my, 2.6, 38.0f);
					auto& fl = Scene::LookOf(P.filterFunnel);
					fl.emissive[0] = hoverFunnel ? 0.16f : 0.0f;
					fl.emissive[1] = hoverFunnel ? 0.24f : 0.0f;
					fl.emissive[2] = hoverFunnel ? 0.26f : 0.0f;
				}
				// Torneira fina de latão: gira conforme abertura (0..7)
				if (P.filterValve >= 0) {
					const double valveAngle = g_flask->FilterValve() * 0.22;
					Scene::Place(P.filterValve, FilterValveAt(), RotZ(-0.60) * RotX(valveAngle), 1.15f);
					const bool hoverValve = g_hold == Hold::FilterValve ||
						(inPur && ps == hb::PurifyStep::FilterRun && g_hold == Hold::None && NearScreen(FilterValveAt(), mx, my, 1.4, 30.0f));
					auto& vl = Scene::LookOf(P.filterValve);
					vl.lift[0] = 0.96f; vl.lift[1] = 0.80f; vl.lift[2] = 0.36f;
					vl.lift[3] = hoverValve ? 0.36f : 0.14f;
					vl.emissive[0] = hoverValve ? 0.45f : 0.08f;
					vl.emissive[1] = hoverValve ? 0.32f : 0.05f;
					vl.emissive[2] = hoverValve ? 0.08f : 0.01f;
				}
				// Leito de carvão ativado dentro do funil: cresce ao colocar as colheradas e escurece/pulsa se entupir
				if (P.filterBed >= 0) {
					const double bed = g_flask->FilterBed();
					const bool   showBed = bed > 0.02;
					Scene::Hide(P.filterBed, !showBed);
					if (showBed) {
						const double clog = g_flask->FilterClog();
						Scene::Place(P.filterBed, funnelPos, {}, 1.0f);
						Scene::Stretch(P.filterBed, static_cast<float>(0.55 + 0.45 * bed), static_cast<float>(0.55 + 0.45 * bed), static_cast<float>(0.35 + 0.65 * bed));
						auto& bl = Scene::LookOf(P.filterBed);
						bl.emissive[0] = static_cast<float>(clog > 0.45 ? 0.28 * (0.5 + 0.5 * std::sin(t * 7.0)) : 0.0);
						bl.emissive[1] = static_cast<float>(clog > 0.45 ? 0.10 * (0.5 + 0.5 * std::sin(t * 7.0)) : 0.0);
						bl.emissive[2] = 0.0f;
					}
				}
				// Líquido no funil de vidro: sobe ao despejar e desce conforme filtra
				if (P.funnelLiquid >= 0) {
					const double lv = g_flask->FunnelLiquidLevel();
					const bool   showLiq = lv > 0.02;
					Scene::Hide(P.funnelLiquid, !showLiq);
					if (showLiq) {
						const double z = (L::kFunnelTopZ - 2.35) + lv * 1.95;
						const double rad = 1.25 + lv * 1.35;
						Scene::Place(P.funnelLiquid, funnelPos + Vec3{ 0, 0, z }, RotZ(t * 0.25), 1.0f);
						Scene::Stretch(P.funnelLiquid, static_cast<float>(rad), static_cast<float>(rad), 1.0f);
						auto& ll = Scene::LookOf(P.funnelLiquid);
						for (int c = 0; c < 3; ++c) {
							ll.lift[c] = static_cast<float>(g_brew.colour[c]);
							ll.emissive[c] = static_cast<float>(g_brew.colour[c] * 0.14);
						}
						ll.lift[3] = 0.94f;
						ll.alpha = 0.88f;
						ll.shadow = false;
						ll.unshadowed = true;
						ll.occludes = false;
					}
				}
				// Tigela de carvão ativado + colherinha de latão + montinho de pó na concha
				if (P.filterMediaBowl >= 0) {
					Scene::Place(P.filterMediaBowl, FilterMediaBowlAt(), {}, 1.0f);
				}
				if (P.brassScoop >= 0) {
					Vec3 scoopPos = BrassScoopRestAt();
					Quat scoopRot = RotZ(0.12);
					if (g_hold == Hold::BrassScoop) {
						scoopPos = g_carry;
						scoopRot = RotZ(-0.25) * RotX(Smooth(g_scoopPourT) * 1.35);
					}
					Scene::Place(P.brassScoop, scoopPos, scoopRot, 1.0f);
					const bool hoverScoop = g_hold == Hold::BrassScoop ||
						(inPur && ps == hb::PurifyStep::BuildFilter && g_hold == Hold::None &&
						 (NearScreen(BrassScoopMidAt(), mx, my, 2.6, 36.0f) || NearScreen(FilterMediaBowlAt() + Vec3{ 0, 0, 0.8 }, mx, my, 2.2, 34.0f)));
					auto& sl = Scene::LookOf(P.brassScoop);
					sl.emissive[0] = hoverScoop ? 0.36f : 0.05f;
					sl.emissive[1] = hoverScoop ? 0.26f : 0.04f;
					sl.emissive[2] = hoverScoop ? 0.08f : 0.01f;
					if (P.scoopPowder >= 0) {
						const bool showPow = g_hold == Hold::BrassScoop && g_scoopFull && g_scoopPourT < 0.65;
						Scene::Hide(P.scoopPowder, !showPow);
						if (showPow) {
							Scene::Place(P.scoopPowder, scoopPos + scoopRot.Rotate(Vec3{ 0.0, 0.0, 0.18 }), scoopRot, 0.28f);
							auto& pl = Scene::LookOf(P.scoopPowder);
							pl.lift[0] = 0.14f; pl.lift[1] = 0.13f; pl.lift[2] = 0.13f; pl.lift[3] = 0.96f;
						}
					}
				}
			}
			// ---- Estação exclusiva da Lua Psicodélica (Câmara de Sublimação a Seco + 3 Prismas + Frasco Cristalizado)
			if (IsPsychedelic() && P.sublimBase >= 0) {
				// Esconde completamente o alambique de água/fervura, braseiro, carvão e fole: ritual 100% a seco!
				auto hideIf = [](Scene::Id a_id) { if (a_id >= 0) Scene::Hide(a_id, true); };
				hideIf(P.app); hideIf(P.appWater); hideIf(P.appDrip); hideIf(P.appGlow); hideIf(P.baseTop);
				hideIf(P.glassTeal); hideIf(P.glassGreen); hideIf(P.crate); hideIf(P.grate); hideIf(P.grateGlow);
				hideIf(P.stopper); hideIf(P.damper); hideIf(P.slop); hideIf(P.coalDish); hideIf(P.coalCarry);
				hideIf(P.bellowsBase); hideIf(P.bellowsTop); hideIf(P.bellowsLeather);
				for (auto cid : P.coals) hideIf(cid);
				for (auto cid : P.coalHeap) hideIf(cid);

				float mx = 0.0f, my = 0.0f;
				Overlay::MousePos(mx, my);
				const auto   ps = g_flask->PsychedelicStep();
				const double hz = g_flask->PsyHaze();
				const double pr = g_flask->PsyPressure();
				const double res = g_flask->PsyResonance();

				Scene::Place(P.sublimBase, SublimAt(), {}, 1.0f);
				if (P.sublimTray >= 0) {
					Scene::Place(P.sublimTray, SublimTrayAt(), {}, 1.0f);
				}
				// Montinho de pós secos na bandeja lunar (brilha em carmesim/violeta conforme aquece e sublima)
				if (P.sublimPowders >= 0) {
					const double tf = g_flask->PsyTrayFill();
					const bool   showP = tf > 0.03;
					Scene::Hide(P.sublimPowders, !showP);
					if (showP) {
						Scene::Place(P.sublimPowders, SublimTrayAt() + Vec3{ 0, 0, 0.20 }, RotZ(t * 0.15), static_cast<float>(0.65 + 0.55 * tf));
						Scene::Stretch(P.sublimPowders, 1.35f, 1.35f, static_cast<float>(0.35 + 0.45 * tf));
						auto& pl = Scene::LookOf(P.sublimPowders);
						pl.lift[0] = 0.88f; pl.lift[1] = 0.36f; pl.lift[2] = 0.72f; pl.lift[3] = 0.92f;
						const float glowK = g_flask->DryBurnerLit() ? static_cast<float>(0.35 + 0.45 * res) : 0.08f;
						pl.emissive[0] = 0.95f * glowK;
						pl.emissive[1] = 0.25f * glowK;
						pl.emissive[2] = 0.88f * glowK;
					}
				}
				// Chama seca violeta-âmbar sob a bandeja quando o queimador está aceso
				if (g_flask->DryBurnerLit()) {
					const float fc[4] = { 0.95f, 0.48f, 1.0f, 0.88f };
					sp.push_back(Sprite(SublimTrayAt() + Vec3{ 0, 0, -0.18 }, static_cast<float>(0.42 + 0.20 * res), fc, Render3D::Sprite::Kind::Flame, 31.0f, 1.8f));
					const float gc[4] = { 0.76f, 0.24f, 0.98f, static_cast<float>(0.26 + 0.28 * hz) };
					sp.push_back(Sprite(SublimTrayAt() + Vec3{ 0, 0, 1.8 }, static_cast<float>(3.4 + 2.4 * hz), gc, Render3D::Sprite::Kind::Glow));
				}
				// Cúpula Astrolábica: gaiola gótica opaca (P.sublimDome) + vidro facetado transparente (P.sublimDomeGlass)
				if (P.sublimDome >= 0) {
					const bool   inEclipseWin = ps == hb::PsyStep::EclipseCycle && g_flask->EclipseInWindow();
					const double shake = (g_flask->DomeClosed() && (pr > 0.65 || (g_clock - g_eclipseFlashT < 0.30 && !g_eclipseFlashHit)))
						? std::sin(t * 48.0) * 0.16 : 0.0;
					const Vec3   rest = SublimDomeRestAt();
					const Vec3   seat = SublimTrayAt() + Vec3{ shake, 0.0, -0.05 };
					const double k = Smooth(g_domeT);
					Vec3         domePos = rest * (1.0 - k) + seat * k + Vec3{ 0, 0, std::sin(k * kPi) * 3.5 };
					if (g_hold == Hold::SublimDome) {
						domePos = g_carry;
					}
					const Quat domeSpin = g_flask->DomeClosed() ? RotZ(t * (ps >= hb::PsyStep::DualFusion ? 0.35 : 0.12)) : Quat{};
					Scene::Place(P.sublimDome, domePos, domeSpin, 1.0f);
					const bool hoverDome = g_hold == Hold::SublimDome || (!g_flask->DomeClosed() && ps == hb::PsyStep::SealAndIgnite && g_hold == Hold::None && NearScreen(rest + Vec3{ 0, 0, 3.2 }, mx, my, 4.0, 52.0f));
					auto& dl = Scene::LookOf(P.sublimDome);
					if (inEclipseWin) {
						dl.emissive[0] = 0.85f; dl.emissive[1] = 0.55f; dl.emissive[2] = 0.95f;
					} else if (g_flask->DomeClosed() && pr > 0.72) {
						const float alert = static_cast<float>((pr - 0.72) / 0.28 * (0.5 + 0.5 * std::sin(t * 10.0)));
						dl.emissive[0] = 0.75f * alert; dl.emissive[1] = 0.10f * alert; dl.emissive[2] = 0.22f * alert;
					} else if (hoverDome) {
						dl.emissive[0] = 0.32f; dl.emissive[1] = 0.20f; dl.emissive[2] = 0.42f;
					} else {
						dl.emissive[0] = static_cast<float>(0.14 * hz);
						dl.emissive[1] = static_cast<float>(0.06 * hz);
						dl.emissive[2] = static_cast<float>(0.22 * hz);
					}
					if (P.sublimDomeGlass >= 0) {
						Scene::Place(P.sublimDomeGlass, domePos, domeSpin, 1.0f);
						auto& gl = Scene::LookOf(P.sublimDomeGlass);
						gl.alpha = 0.22f;  // cristal verdadeiramente transparente para ver os feixes e a névoa dentro!
						gl.shadow = false;
						gl.occludes = false;
						gl.fx2[2] = 0.45f;
						if (inEclipseWin) {
							gl.lift[0] = 1.0f; gl.lift[1] = 0.82f; gl.lift[2] = 1.0f; gl.lift[3] = 0.65f;
							gl.emissive[0] = 0.65f; gl.emissive[1] = 0.35f; gl.emissive[2] = 0.85f;
						} else {
							gl.lift[0] = 0.76f; gl.lift[1] = 0.68f; gl.lift[2] = 0.96f; gl.lift[3] = 0.35f;
							gl.emissive[0] = static_cast<float>(0.18 * hz);
							gl.emissive[1] = static_cast<float>(0.06 * hz);
							gl.emissive[2] = static_cast<float>(0.28 * hz);
						}
					}
				}
				// 2 Válvulas Duais laterais (0 = Carmesim esquerda, 1 = Lunar direita) — Fase II
				static const float kDualCols[2][3] = {
					{ 1.00f, 0.20f, 0.28f },  // Carmesim (quente)
					{ 0.56f, 0.86f, 1.00f }   // Lunar / Vampiro (frio)
				};
				for (int s = 0; s < 2; ++s) {
					if (P.dualValves[s] < 0) continue;
					const Vec3   at = DualValveAt(s);
					const double v = g_flask->DualValve(s);
					const bool   act = (g_hold == Hold::DualValve && g_heldDual == s) ||
						(ps == hb::PsyStep::DualFusion && g_hold == Hold::None && NearScreen(at + Vec3{ 0, 0, 0.9 }, mx, my, 1.5, 36.0f));
					Scene::Place(P.dualValves[s], at, RotZ(-kPi * 0.6 + v * (kPi * 1.2)), 1.05f);
					auto& vl = Scene::LookOf(P.dualValves[s]);
					const float boost = (ps == hb::PsyStep::DualFusion) ? (act ? 0.72f : 0.36f) : 0.10f;
					vl.emissive[0] = kDualCols[s][0] * boost;
					vl.emissive[1] = kDualCols[s][1] * boost;
					vl.emissive[2] = kDualCols[s][2] * boost;
				}
				// Névoa psicodélica RASTEIRA cobrindo a MESA INTEIRA + redemoinho luminoso dentro da cúpula!
				if (hz > 0.04) {
					// 1) Redemoinho denso DENTRO da cúpula transparente (muda de cor na Fusão Dual e pulsa no Eclipse!)
					const double db = g_flask->DualBalance();
					const bool   inDual = ps == hb::PsyStep::DualFusion;
					const bool   inEclW = ps == hb::PsyStep::EclipseCycle && g_flask->EclipseInWindow();
					for (int m = 0; m < 10; ++m) {
						const double a = t * (0.9 + 0.35 * (m % 3)) + m * (2.0 * kPi / 10.0);
						const double rr = 0.8 + 1.8 * Hash(m, 91);
						const double zz = 3.2 + 2.4 * (0.5 + 0.5 * std::sin(t * 0.7 + m * 1.3));
						float cr = 0.76f, cg = 0.24f, cb = 0.98f;
						if (inDual) {
							if (db < 0.38)      { cr = 1.0f; cg = 0.22f; cb = 0.25f; }
							else if (db > 0.62) { cr = 0.55f; cg = 0.82f; cb = 1.0f; }
							else                { cr = 0.94f; cg = 0.26f; cb = 0.96f; }
						} else if (inEclW) {
							cr = 1.0f; cg = 0.86f; cb = 0.55f;
						}
						const float ic[4] = { cr, cg, cb, static_cast<float>(0.34 * hz) };
						sp.push_back(Sprite({ L::kSublimX + std::cos(a) * rr, L::kSublimY + std::sin(a) * rr, zz }, static_cast<float>(1.6 + 0.9 * hz), ic, Render3D::Sprite::Kind::Smoke, m * 1.7f));
					}
					// 2) Tapete de NÉVOA RASTEIRA cobrindo toda a largura da mesa (x: -28..+28, y: -14..+12, z: 0.7..2.1 — NÃO sobe como chaminé!)
					for (int f = 0; f < 32; ++f) {
						const double u0 = Hash(f, 101), v0 = Hash(f, 102);
						const double driftX = std::sin(t * (0.22 + 0.14 * Hash(f, 103)) + f * 1.9) * 3.8;
						const double driftY = std::cos(t * (0.18 + 0.12 * Hash(f, 104)) + f * 2.3) * 2.4;
						const double fx = -28.0 + u0 * 56.0 + driftX;
						const double fy = -14.0 + v0 * 26.0 + driftY;
						const double fz = 0.75 + 1.25 * (0.5 + 0.5 * std::sin(t * 0.45 + f * 1.1));
						const double ph = t * 0.65 + f * 0.45;
						const float  mr = static_cast<float>(0.58 + 0.36 * std::sin(ph));
						const float  mg = static_cast<float>(0.22 + 0.28 * std::sin(ph + 2.1));
						const float  mb = static_cast<float>(0.84 + 0.15 * std::sin(ph + 4.2));
						const float  fa = static_cast<float>((0.16 + 0.16 * hz) * (0.75 + 0.25 * std::sin(t * 0.8 + f)));
						const float  mc[4] = { mr, mg, mb, fa };
						sp.push_back(Sprite({ fx, fy, fz }, static_cast<float>(3.4 + 2.8 * Hash(f, 105) * (0.6 + 0.5 * hz)), mc, Render3D::Sprite::Kind::Smoke, f * 2.1f));
					}
					// 3) Esporos psicodélicos brilhantes derivando suavemente sobre toda a bancada + névoa extra envolvendo Estações 2 e 3
					for (int e = 0; e < 24; ++e) {
						const double ex = -25.0 + Hash(e, 111) * 56.0 + std::sin(t * 0.55 + e * 2.4) * 2.8;
						const double ey = -13.5 + Hash(e, 112) * 26.0 + std::cos(t * 0.48 + e * 1.7) * 2.0;
						const double ez = 1.4 + 4.4 * (0.5 + 0.5 * std::sin(t * 0.72 + e * 1.5));
						const double ph = t * 1.1 + e * 0.9;
						const float  ec[4] = {
							static_cast<float>(0.72 + 0.28 * std::sin(ph)),
							static_cast<float>(0.35 + 0.45 * std::sin(ph + 2.0)),
							static_cast<float>(0.82 + 0.18 * std::sin(ph + 4.0)),
							static_cast<float>(0.72 * hz)
						};
						sp.push_back(Sprite({ ex, ey, ez }, static_cast<float>(0.30 + 0.28 * (0.5 + 0.5 * std::sin(t * 2.3 + e))), ec, Render3D::Sprite::Kind::Glow));
					}
					if (ps >= hb::PsyStep::CentrifugeLoad) {
						// Redemoinho de névoa psicodélica envolvendo a estação ativa na direita (Centrífuga ou Aparato de Vácuo)
						const Vec3 focus3D = (ps >= hb::PsyStep::VacuumLoad) ? (VacAt() + Vec3{ 2.6, 0.0, 2.2 }) : (CentAt() + Vec3{ 0.0, 0.0, 2.4 });
						for (int f = 0; f < 10; ++f) {
							const double a = t * (0.55 + 0.25 * (f % 3)) + f * (2.0 * kPi / 10.0);
							const double rr = 3.2 + 3.8 * Hash(f, 121);
							const double zz = 0.8 + 3.0 * (0.5 + 0.5 * std::sin(t * 0.9 + f * 1.3));
							const double ph = t * 0.85 + f * 0.6;
							const float  mc[4] = {
								static_cast<float>(0.65 + 0.34 * std::sin(ph)),
								static_cast<float>(0.24 + 0.34 * std::sin(ph + 2.1)),
								static_cast<float>(0.88 + 0.12 * std::sin(ph + 4.2)),
								static_cast<float>(0.22 * hz)
							};
							sp.push_back(Sprite({ focus3D.x + std::cos(a) * rr, focus3D.y + std::sin(a) * rr, zz }, static_cast<float>(2.8 + 1.8 * Hash(f, 122)), mc, Render3D::Sprite::Kind::Smoke, f * 3.1f));
						}
					}
				}
				// Os 3 Seletores Prismáticos (Carmesim, Violeta, Prata-Ciano Lunar) + feixes harmônicos quando alinhados!
				static const float kPrismCols[3][3] = {
					{ 1.00f, 0.22f, 0.38f },  // I: Carmesim (Raiz de Nirn)
					{ 0.76f, 0.24f, 1.00f },  // II: Violeta (Psicodélico)
					{ 0.52f, 0.88f, 1.00f }   // III: Prata Lunar (Açúcar Lunar)
				};
				for (int k = 0; k < 3; ++k) {
					if (P.prismDials[k] < 0) {
						continue;
					}
					const Vec3   at = PrismDialAt(k);
					const double val = g_flask->PrismVal(k);
					const bool   aligned = (ps == hb::PsyStep::TunePrisms || ps >= hb::PsyStep::Condense) && g_flask->PrismAligned(k);
					const bool   hoverP = (g_hold == Hold::PrismDial && g_heldPrism == k) ||
						(ps == hb::PsyStep::TunePrisms && g_hold == Hold::None && NearScreen(at + Vec3{ 0, 0, 0.5 }, mx, my, 1.5, 34.0f));
					const double yaw = -kPi * 0.75 + val * (kPi * 1.5);
					Scene::Place(P.prismDials[k], at, RotZ(yaw), 1.05f);
					auto& pl = Scene::LookOf(P.prismDials[k]);
					const float boost = aligned ? 0.65f : (hoverP ? 0.42f : 0.18f);
					pl.emissive[0] = kPrismCols[k][0] * boost;
					pl.emissive[1] = kPrismCols[k][1] * boost;
					pl.emissive[2] = kPrismCols[k][2] * boost;
					// Feixe de luz prismático atravessando a névoa até o centro da redoma quando sintonizado!
					if (aligned) {
						const Vec3 from = at + Vec3{ 0, 0, 0.9 };
						const Vec3 to = SublimTrayAt() + Vec3{ 0, 0, 2.3 };
						for (int s = 1; s <= 5; ++s) {
							const double u = s / 5.0;
							const Vec3   pt = from * (1.0 - u) + to * u;
							const float  gc[4] = { kPrismCols[k][0], kPrismCols[k][1], kPrismCols[k][2], 0.36f };
							sp.push_back(Sprite(pt, static_cast<float>(0.65 + 0.35 * u), gc, Render3D::Sprite::Kind::Glow));
						}
					}
				}
				// Válvula de alívio de pressão (gira ao clicar e pulsa vermelho quando pressão > 65%)
				if (P.reliefValve >= 0) {
					const double sinceV = g_clock - g_psyVentT;
					const double spin = sinceV < 0.45 ? Smooth(sinceV / 0.45) * kPi * 2.0 : 0.0;
					Scene::Place(P.reliefValve, SublimValveAt(), RotZ(spin), 1.05f);
					const bool hoverV = ps == hb::PsyStep::TunePrisms && g_hold == Hold::None && NearScreen(SublimValveAt() + Vec3{ 0, 0, 1.2 }, mx, my, 1.6, 36.0f);
					auto& vl = Scene::LookOf(P.reliefValve);
					if (pr > 0.65) {
						const float pulse = static_cast<float>(0.55 + 0.45 * std::sin(t * 9.0));
						vl.emissive[0] = 0.85f * pulse; vl.emissive[1] = 0.18f * pulse; vl.emissive[2] = 0.14f * pulse;
					} else {
						vl.emissive[0] = hoverV ? 0.42f : 0.10f;
						vl.emissive[1] = hoverV ? 0.30f : 0.06f;
						vl.emissive[2] = hoverV ? 0.14f : 0.02f;
					}
				}
				// Frasco intermediário da Estação 1 (enche em Condense e é PEGO COM O MOUSE para despejar nos 2 tubos da Centrífuga!)
				if (P.crystalFlask >= 0) {
					Scene::Hide(P.vial, true);
					Scene::Hide(P.vialCollar, true);
					Scene::Hide(P.vialLiquid, true);
					Scene::Hide(P.potGlass, true);
					Scene::Hide(P.potFill, true);
					Scene::Hide(P.crystalFlask, g_phase == Phase::Result);
					if (g_phase != Phase::Result) {
						const double cf = g_flask->SublimFlaskFill();
						const bool   held = g_hold == Hold::SublimFlask;
						const Vec3   fPos = held ? g_carry : SublimFlaskAt();
						const Quat   fRot = held ? (RotZ(0.25) * RotY(Smooth(g_sublimPourT) * 1.12)) : RotZ(0.25);
						Scene::Place(P.crystalFlask, fPos, fRot, 1.0f);
						auto& fl = Scene::LookOf(P.crystalFlask);
						fl.alpha = 0.42f;
						fl.shadow = false;
						fl.occludes = false;
						const bool hovF = !held && ps == hb::PsyStep::CentrifugeLoad && NearScreen(SublimFlaskAt() + Vec3{ 0, 0, 1.8 }, mx, my, 2.6, 44.0f);
						fl.emissive[0] = static_cast<float>((hovF ? 0.35 : 0.08) + 0.24 * cf);
						fl.emissive[1] = static_cast<float>((hovF ? 0.18 : 0.05) + 0.12 * cf);
						fl.emissive[2] = static_cast<float>((hovF ? 0.42 : 0.12) + 0.30 * cf);
						if (P.crystalLiquid >= 0) {
							const bool showC = cf > 0.02;
							Scene::Hide(P.crystalLiquid, !showC);
							if (showC) {
								const double dz = 0.25 + cf * 1.75;
								const double rad = 1.05 + 0.28 * std::sin(cf * kPi);
								const Vec3   lOff = fRot.Rotate(Vec3{ 0.0, 0.0, dz });
								Scene::Place(P.crystalLiquid, fPos + lOff, fRot * RotZ(t * 0.9), 1.0f);
								Scene::Stretch(P.crystalLiquid, static_cast<float>(rad), static_cast<float>(rad), 1.0f);
								auto& cl = Scene::LookOf(P.crystalLiquid);
								cl.lift[0] = 0.82f; cl.lift[1] = 0.24f; cl.lift[2] = 0.98f; cl.lift[3] = 0.96f;
								cl.emissive[0] = 0.46f; cl.emissive[1] = 0.12f; cl.emissive[2] = 0.62f;
								cl.shadow = false; cl.unshadowed = true; cl.occludes = false;
								cl.fx2[2] = 0.85f;
							}
						}
					} else if (P.crystalLiquid >= 0) {
						Scene::Hide(P.crystalLiquid, true);
					}
				}
				// ---- ESTAÇÃO 2: Centrífuga Alquímica de Manivela & Freio + 2 Ampolas Individuais pegáveis!
				if (P.centBase >= 0) {
					Scene::Place(P.centBase, CentAt(), {}, 1.0f);
					const double rpm = g_flask->CentRpm();
					const double cAng = g_flask->CentAngle();
					const double overVib = rpm > 0.84 ? std::sin(t * 55.0) * 0.12 : 0.0;
					if (P.centRotor >= 0) {
						Scene::Place(P.centRotor, CentRotorAt() + Vec3{ overVib, 0.0, 0.0 }, RotZ(cAng), 1.0f);
						auto& rl = Scene::LookOf(P.centRotor);
						if (rpm > 0.84) {
							rl.emissive[0] = 0.65f; rl.emissive[1] = 0.12f; rl.emissive[2] = 0.18f;
						} else if (ps == hb::PsyStep::CentrifugeBrake && g_flask->CentBrake() < 0.22) {
							const float pulse = static_cast<float>(0.45 + 0.45 * std::sin(t * 8.0));
							rl.emissive[0] = 0.55f * pulse; rl.emissive[1] = 0.30f * pulse; rl.emissive[2] = 0.12f;
						} else {
							rl.emissive[0] = rl.emissive[1] = rl.emissive[2] = 0.05f;
						}
					}
					// As 2 Ampolas da Centrífuga (0 = esquerda, 1 = direita): giram e inclinam no rotor; pegáveis em VacuumLoad!
					for (int k = 0; k < 2; ++k) {
						if (P.centVials[k] < 0) {
							continue;
						}
						const bool   heldV = (g_hold == Hold::CentVial && g_heldCentVial == k);
						const double fillIn = (ps < hb::PsyStep::CentrifugeLoad) ? 0.0
						                    : (ps == hb::PsyStep::CentrifugeLoad) ? g_flask->CentVialFill(k)
						                    : (ps == hb::PsyStep::CentrifugeSpin || ps == hb::PsyStep::CentrifugeBrake) ? 1.0
						                    : (ps == hb::PsyStep::VacuumLoad) ? (1.0 - g_flask->CentVialPoured(k))
						                                                      : 0.0;
						const double sx = (k == 0) ? -1.0 : 1.0;
						const Vec3   vPos = heldV ? g_carry : (CentVialSlotAt(k) + Vec3{ overVib, 0.0, 0.0 });
						const Quat   vRot = heldV
							? (RotZ(0.25) * RotY(Smooth(g_centVialPourT) * 1.15))
							: (RotZ(cAng) * RotY(sx * (0.14 + rpm * 0.55)));
						Scene::Place(P.centVials[k], vPos, vRot, 1.05f);
						auto& vl = Scene::LookOf(P.centVials[k]);
						vl.alpha = 0.48f; vl.shadow = false; vl.occludes = false;
						const bool highlightLoad = (ps == hb::PsyStep::CentrifugeLoad && g_flask->CentVialFill(k) < 0.99);
						const bool highlightPick = (ps == hb::PsyStep::VacuumLoad && g_flask->CentVialPoured(k) < 0.99);
						if (heldV || (highlightLoad && g_overCentVial == k) || (highlightPick && NearScreen(CentVialSlotAt(k) + Vec3{ 0, 0, 1.1 }, mx, my, 2.2, 42.0f))) {
							vl.emissive[0] = 0.48f; vl.emissive[1] = 0.34f; vl.emissive[2] = 0.62f;
						} else {
							vl.emissive[0] = static_cast<float>(0.08 + 0.30 * fillIn);
							vl.emissive[1] = static_cast<float>(0.06 + 0.14 * fillIn);
							vl.emissive[2] = static_cast<float>(0.12 + 0.42 * fillIn);
						}
						if (P.centVialLiqs[k] >= 0) {
							const bool showL = fillIn > 0.03;
							Scene::Hide(P.centVialLiqs[k], !showL);
							if (showL) {
								const Vec3 lOff = vRot.Rotate(Vec3{ 0.0, 0.0, 0.35 + fillIn * 1.25 });
								Scene::Place(P.centVialLiqs[k], vPos + lOff, vRot, 1.0f);
								Scene::Stretch(P.centVialLiqs[k], 0.34f, 0.34f, static_cast<float>(0.5 + 0.5 * fillIn));
								auto& cl = Scene::LookOf(P.centVialLiqs[k]);
								const float sep = static_cast<float>(g_flask->CentProgress());
								cl.lift[0] = 0.80f + 0.12f * sep; cl.lift[1] = 0.22f + 0.14f * sep; cl.lift[2] = 0.98f; cl.lift[3] = 0.96f;
								cl.emissive[0] = 0.40f + 0.25f * sep; cl.emissive[1] = 0.10f + 0.12f * sep; cl.emissive[2] = 0.55f + 0.30f * sep;
								cl.shadow = false; cl.unshadowed = true; cl.occludes = false;
								cl.fx2[2] = 0.85f;
							}
						}
					}
					if (P.centCrank >= 0) {
						Scene::Place(P.centCrank, CentCrankAt(), RotZ(0.45) * RotY(g_crankAngle), 1.05f);
						const bool act = g_hold == Hold::CentCrank || (ps == hb::PsyStep::CentrifugeSpin && NearScreen(CentCrankAt() + Vec3{ 0, -0.8, 1.4 }, mx, my, 2.4, 42.0f));
						auto& cl = Scene::LookOf(P.centCrank);
						cl.emissive[0] = act ? 0.48f : (ps == hb::PsyStep::CentrifugeSpin ? 0.18f : 0.02f);
						cl.emissive[1] = act ? 0.36f : (ps == hb::PsyStep::CentrifugeSpin ? 0.12f : 0.02f);
						cl.emissive[2] = act ? 0.12f : 0.02f;
					}
					if (P.centBrake >= 0) {
						const double brk = g_flask->CentBrake();
						Scene::Place(P.centBrake, CentBrakeAt(), RotZ(-0.35) * RotX(-0.20 + brk * 0.95), 1.05f);
						const bool act = g_hold == Hold::CentBrake || (ps == hb::PsyStep::CentrifugeBrake && NearScreen(CentBrakeAt() + Vec3{ 0, 0, 2.2 }, mx, my, 2.2, 42.0f));
						auto& bl = Scene::LookOf(P.centBrake);
						if (brk > 0.78 && rpm > 0.14) {
							bl.emissive[0] = 0.85f; bl.emissive[1] = 0.14f; bl.emissive[2] = 0.14f;
						} else if (ps == hb::PsyStep::CentrifugeBrake && brk < 0.22) {
							const float pulse = static_cast<float>(0.50 + 0.50 * std::sin(t * 7.5));
							bl.emissive[0] = 0.65f * pulse; bl.emissive[1] = 0.45f * pulse; bl.emissive[2] = 0.10f;
						} else {
							bl.emissive[0] = act ? 0.45f : (ps == hb::PsyStep::CentrifugeBrake ? 0.22f : 0.02f);
							bl.emissive[1] = act ? 0.32f : (ps == hb::PsyStep::CentrifugeBrake ? 0.14f : 0.02f);
							bl.emissive[2] = act ? 0.10f : 0.02f;
						}
					}
				}
				// ---- ESTAÇÃO 3: Aparato Alquímico de Vácuo (Campânula Transparente + Condensador + Pistão + Válvula de Sangria + Manômetro 3D!)
				if (P.vacBase >= 0) {
					Scene::Place(P.vacBase, VacAt(), {}, 1.0f);
					const double vLvl = g_flask->VacLevel();
					const bool   imploding = ps == hb::PsyStep::VacuumPump && (vLvl > 0.84 || g_flask->VacSurgeImplode());
					const bool   dropSurge = ps == hb::PsyStep::VacuumPump && g_flask->VacSurgeDrop();
					if (P.vacCondGlass >= 0) {
						Scene::Place(P.vacCondGlass, VacCondAt(), {}, 1.0f);
						auto& cg = Scene::LookOf(P.vacCondGlass);
						cg.alpha = 0.32f; cg.shadow = false; cg.occludes = false;
						if (imploding) {
							cg.emissive[0] = 0.85f; cg.emissive[1] = 0.16f; cg.emissive[2] = 0.24f;
						} else {
							cg.emissive[0] = static_cast<float>(0.18 + 0.45 * vLvl);
							cg.emissive[1] = static_cast<float>(0.10 + 0.25 * vLvl);
							cg.emissive[2] = static_cast<float>(0.32 + 0.58 * vLvl);
						}
					}
					if (P.vacGlass >= 0) {
						// Campânula de cristal sobe em VacuumLoad para despejar as 2 ampolas e fecha selando em VacuumPump!
						const double liftZ = Smooth(g_vacGlassOpen) * 3.4;
						Scene::Hide(P.vacGlass, g_phase == Phase::Result);
						if (g_phase != Phase::Result) {
							Scene::Place(P.vacGlass, VacFlaskAt() + Vec3{ 0.0, 0.0, liftZ }, {}, 1.0f);
							auto& vg = Scene::LookOf(P.vacGlass);
							vg.alpha = 0.24f; vg.shadow = false; vg.occludes = false;
							vg.emissive[0] = imploding ? 0.72f : static_cast<float>(0.12 + 0.28 * vLvl);
							vg.emissive[1] = imploding ? 0.12f : static_cast<float>(0.08 + 0.18 * vLvl);
							vg.emissive[2] = imploding ? 0.18f : static_cast<float>(0.22 + 0.42 * vLvl);
						}
					}
					if (P.vacHandle >= 0) {
						const double sinceP = g_clock - g_vacPumpT;
						const double stroke = sinceP < 0.12 ? Smooth(sinceP / 0.12) * 1.40
						                    : sinceP < 0.32 ? (1.0 - Smooth((sinceP - 0.12) / 0.20)) * 1.40 : 0.0;
						Scene::Place(P.vacHandle, VacHandleAt() - Vec3{ 0.0, 0.0, stroke }, {}, 1.0f);
						const bool hov = ps == hb::PsyStep::VacuumPump && NearScreen(VacHandleAt() + Vec3{ 0, 0, 2.5 }, mx, my, 2.8, 44.0f);
						auto& hl = Scene::LookOf(P.vacHandle);
						if (dropSurge) {
							const float pulse = static_cast<float>(0.55 + 0.45 * std::sin(t * 9.5));
							hl.emissive[0] = 0.30f * pulse; hl.emissive[1] = 0.78f * pulse; hl.emissive[2] = 0.95f * pulse;
						} else {
							hl.emissive[0] = hov ? 0.50f : (ps == hb::PsyStep::VacuumPump ? 0.24f : 0.03f);
							hl.emissive[1] = hov ? 0.36f : (ps == hb::PsyStep::VacuumPump ? 0.14f : 0.03f);
							hl.emissive[2] = hov ? 0.30f : (ps == hb::PsyStep::VacuumPump ? 0.22f : 0.04f);
						}
					}
					if (P.vacValve >= 0) {
						const double sinceB = g_clock - g_vacBleedT;
						const double bSpin = sinceB < 0.45 ? Smooth(sinceB / 0.45) * kPi * 2.0 : 0.0;
						Scene::Place(P.vacValve, VacValveAt(), RotX(bSpin), 1.05f);
						const bool hovB = ps == hb::PsyStep::VacuumPump && NearScreen(VacValveAt() + Vec3{ -0.7, 0.0, 0.0 }, mx, my, 1.6, 38.0f);
						auto& bl = Scene::LookOf(P.vacValve);
						if (imploding) {
							const float pulse = static_cast<float>(0.55 + 0.45 * std::sin(t * 11.0));
							bl.emissive[0] = 0.95f * pulse; bl.emissive[1] = 0.22f * pulse; bl.emissive[2] = 0.16f * pulse;
						} else {
							bl.emissive[0] = hovB ? 0.45f : 0.10f;
							bl.emissive[1] = hovB ? 0.35f : 0.08f;
							bl.emissive[2] = hovB ? 0.52f : 0.12f;
						}
					}
					if (P.vacNeedle >= 0) {
						const double ang = -2.10 + vLvl * 4.20;
						Scene::Place(P.vacNeedle, VacNeedleAt(), RotY(ang), 1.0f);
						auto& nl = Scene::LookOf(P.vacNeedle);
						nl.emissive[0] = imploding ? 0.95f : 0.32f;
						nl.emissive[1] = 0.14f;
						nl.emissive[2] = 0.22f;
					}
					if (P.vacFlask >= 0) {
						Scene::Hide(P.vacFlask, g_phase == Phase::Result);
						if (g_phase != Phase::Result) {
							const double vib = imploding ? std::sin(t * 60.0) * 0.14 : 0.0;
							const double vFill = g_flask->VacFlaskFill();
							const double vp = g_flask->VacProgress();
							Scene::Place(P.vacFlask, VacFlaskAt() + Vec3{ vib, 0.0, 0.0 }, RotZ(0.25), 1.04f);
							auto& fl = Scene::LookOf(P.vacFlask);
							fl.alpha = 0.42f; fl.shadow = false; fl.occludes = false;
							if (imploding) {
								fl.emissive[0] = 0.85f; fl.emissive[1] = 0.12f; fl.emissive[2] = 0.16f;
							} else if (ps == hb::PsyStep::VacuumLoad && g_overVacFlask) {
								fl.emissive[0] = 0.45f; fl.emissive[1] = 0.30f; fl.emissive[2] = 0.65f;
							} else {
								fl.emissive[0] = static_cast<float>(vFill > 0.02 ? 0.18 + 0.36 * vp : 0.06);
								fl.emissive[1] = static_cast<float>(vFill > 0.02 ? 0.08 + 0.16 * vp : 0.04);
								fl.emissive[2] = static_cast<float>(vFill > 0.02 ? 0.26 + 0.44 * vp : 0.10);
							}
							if (P.vacLiquid >= 0) {
								const bool showV = vFill > 0.02;
								Scene::Hide(P.vacLiquid, !showV);
								if (showV) {
									const double fill = vFill * (0.82 + 0.14 * vp);
									const double dz = 0.25 + fill * 1.80;
									const double rad = 1.05 + 0.26 * vFill;
									Scene::Place(P.vacLiquid, VacFlaskAt() + Vec3{ vib, 0.0, dz }, RotZ(t * (0.8 + 1.4 * vp)), 1.0f);
									Scene::Stretch(P.vacLiquid, static_cast<float>(rad), static_cast<float>(rad), 1.0f);
									auto& cl = Scene::LookOf(P.vacLiquid);
									cl.lift[0] = 0.84f; cl.lift[1] = 0.24f; cl.lift[2] = 1.00f; cl.lift[3] = 0.96f;
									cl.emissive[0] = static_cast<float>(0.36 + 0.36 * vp);
									cl.emissive[1] = static_cast<float>(0.10 + 0.16 * vp);
									cl.emissive[2] = static_cast<float>(0.50 + 0.45 * vp);
									cl.shadow = false; cl.unshadowed = true; cl.occludes = false;
									cl.fx2[2] = 0.85f;
								}
							}
						} else if (P.vacLiquid >= 0) {
							Scene::Hide(P.vacLiquid, true);
						}
					}
				}
			}
			// ---- the vial: under the spout or aside (stood up to the vial's height); its cork lying by
			Scene::Hide(P.cork, g_phase == Phase::Result);
			if (g_corkIn >= 0.0) {
				const double k = Smooth((g_clock - g_corkIn) / 0.35);
				Scene::Place(P.cork, g_vialAt + Vec3{ 0, 0, L::kVialH + 0.9 - 0.55 * k }, {}, 1.0f);  // (pushed down into its neck)
				if (g_clock - g_corkIn > 0.55 && g_phase == Phase::Brewing) {
					Post(Act::Stopper);
				}
			} else if (g_hold == Hold::Cork) {
				Scene::Place(P.cork, g_carry, {}, 1.0f);
			} else {
				Scene::Place(P.cork, CorkAt(), RotY(kPi * 0.5) * RotZ(0.3), 1.0f);
			}
			if (g_phase != Phase::Result && !IsPsychedelic() && P.vialPotion) {
				// the potion's own bottle: its glass as it is and its liquid filled up inside it to the level (cut flat
				// across, the surface the brew's colour); or, in one piece, empty glass above the level and the bottle
				// below. Its own cork is left off (the finished potion wears it).
				Scene::Hide(P.vial, true);
				Scene::Hide(P.vialCollar, true);
				Scene::Hide(P.vialLiquid, true);
				LiquidColour();
				Pose p;
				if (P.potState == 0) {
					Vec3 mn, mx;
					if (Scene::Bounds(P.potGlass, mn, mx)) {
						SortPotionVial();
					}
				} else if (FitBox(P.potGlass, Kit::Mesh{}, g_vialAt, { 0.0, 0.0, L::kVialH }, 0.4, false, p)) {
					if (g_hold == Hold::Vial && g_vialPourT > 0.01) {
						const Vec3   pourTarget = g_flask && g_flask->Stage() == hb::RefineStage::Stabilize ? ReactMouthAt()
						                        : g_flask && g_flask->Stage() == hb::RefineStage::Purify    ? FilterFunnelTopAt()
						                                                                                    : EvapRestAt();
						const Vec3   to = pourTarget - g_vialAt;
						const double ang = std::atan2(to.y, to.x);
						const Quat   tilt = RotZ(ang) * RotY(Smooth(g_vialPourT) * 1.35) * RotZ(-ang);
						p.q = tilt * p.q;
					}
					P.potScale = p.s;
					Apply(P.potGlass, p);
					// a clean heart fills it to about four fifths (ou esvazia/enche na estação de Concentração)
					const double fill = Clamp(g_flask->VialVisualFill() * 0.95, 0.0, 0.95);
					const double cloud = g_flask->InVial() > 0.0 ? Clamp(g_flask->CutInVial() / g_flask->InVial() * 2.5, 0.0, 1.0) : 0.0;
					Vec3         gmn, gmx;
					Scene::Bounds(P.potGlass, gmn, gmx);
					const double base = p.pos.z + gmn.z * p.s;  // (the glass's bottom on the bench)
					const double z0 = p.pos.z + P.potLiqLo * p.s, z1 = p.pos.z + P.potLiqHi * p.s;
					const float  level = static_cast<float>(z0 + (z1 - z0) * fill);
					(void)base;
					auto& gl = Scene::LookOf(P.potGlass);
					std::memset(gl.clips, 0, sizeof(gl.clips));
					gl.shadow = false;
					gl.occludes = false;
					if (P.potState == 2) {
						gl.alpha = 0.32f;  // empty glass above the level: its colour left out, what's behind it shows
						gl.lift[0] = 0.78f, gl.lift[1] = 0.82f, gl.lift[2] = 0.84f, gl.lift[3] = 0.7f;
					} else {
						gl.alpha = 1.0f;  // (its own glass, see-through as its maker made it)
						gl.lift[3] = 0.0f;
					}
					const bool any = fill >= 0.015 && P.potFill >= 0;
					if (any) {
						if (P.potState == 2) {
							gl.clips[0][2] = -1.0f, gl.clips[0][3] = -level;  // (below the level: the bottle's own)
						}
						Apply(P.potFill, p);
						auto& fl = Scene::LookOf(P.potFill);
						std::memset(fl.clips, 0, sizeof(fl.clips));
						fl.clips[0][2] = 1.0f, fl.clips[0][3] = level;
						if (P.potState == 1) {
							// the liquid's surface, flat across it at the level, a shade darker than the brew
							for (int c = 0; c < 3; ++c) {
								fl.flesh[c] = static_cast<float>((g_brew.colour[c] + (0.8 - g_brew.colour[c]) * cloud * 0.6) * 0.7);
							}
							fl.flesh[3] = 1.0f;
						} else {
							fl.flesh[3] = 0.0f;
						}
						fl.lift[0] = fl.lift[1] = fl.lift[2] = 0.8f;
						fl.lift[3] = static_cast<float>(cloud * 0.35);  // muddied by the cloudy runs let in
						fl.shadow = false;
						fl.occludes = false;
					} else if (P.potState == 1 && P.potFill >= 0 && !Scene::Skin(P.potFill)) {
						// (drawn, but cut away entirely, so its texture's known: the brew's colour is read from it)
						Apply(P.potFill, p);
						Scene::Hide(P.potFill, false);
						auto& fl = Scene::LookOf(P.potFill);
						std::memset(fl.clips, 0, sizeof(fl.clips));
						fl.clips[0][2] = 1.0f, fl.clips[0][3] = -1.0e6f;
						fl.shadow = false;
						fl.occludes = false;
					} else {
						Scene::Hide(P.potFill, true);
					}
				}
			} else if (g_phase != Phase::Result && !IsPsychedelic()) {
				Pose p, vialPose;
				bool vialPlaced = false;
				if (FitBox(P.vial, Kit::Get(Kit::Role::Vial), g_vialAt, { 0.0, 0.0, L::kVialH }, 0.4, false, p)) {
					if (g_hold == Hold::Vial && g_vialPourT > 0.01) {
						const Vec3   pourTarget = g_flask && g_flask->Stage() == hb::RefineStage::Stabilize ? ReactMouthAt()
						                        : g_flask && g_flask->Stage() == hb::RefineStage::Purify    ? FilterFunnelTopAt()
						                                                                                    : EvapRestAt();
						const Vec3   to = pourTarget - g_vialAt;
						const double ang = std::atan2(to.y, to.x);
						const Quat   tilt = RotZ(ang) * RotY(Smooth(g_vialPourT) * 1.35) * RotZ(-ang);
						p.q = tilt * p.q;
					}
					Apply(P.vial, p);
					vialPose = p;
					vialPlaced = true;
					if (!Game(Kit::Role::Vial)) {
						Apply(P.vialCollar, p);
					}
					auto& vl = Scene::LookOf(P.vial);
					vl.alpha = 0.38f;  // glass: what's in it shows
					vl.shadow = false;
					vl.occludes = false;
				}
				// what's in it: the inside of its body filled to the level (one of its fill steps), clear or clouded by
				// what's been let in
				{
					const double fill = Clamp(g_flask->VialVisualFill() * 1.05, 0.0, 1.0);
					const int    level = fill < 0.02 || Game(Kit::Role::Vial) ? 0 : std::clamp(static_cast<int>(std::lround(fill * 16.0)), 1, 16);
					if (level != P.vialLevel) {
						Scene::Remove(P.vialLiquid);
						P.vialLiquid = level ? Ours(fmt::format("VialLiquid{:02}", level).c_str()) : -1;
						P.vialLevel = level;
					}
					if (P.vialLiquid >= 0 && vialPlaced) {
						Apply(P.vialLiquid, vialPose);
						const double cloud = g_flask->InVial() > 0.0 ? Clamp(g_flask->CutInVial() / g_flask->InVial() * 2.5, 0.0, 1.0) : 0.0;
						auto&        ll = Scene::LookOf(P.vialLiquid);
						for (int c = 0; c < 3; ++c) {
							ll.lift[c] = static_cast<float>(g_brew.colour[c] + (0.8 - g_brew.colour[c]) * cloud * 0.6);
						}
						ll.lift[3] = 0.95f;
						ll.alpha = static_cast<float>(0.75 + 0.2 * cloud);
						ll.shadow = false;
						ll.unshadowed = true;
						ll.occludes = false;
					} else if (P.vialLiquid >= 0) {
						Scene::Hide(P.vialLiquid, true);
					}
				}

			}
			// ---- the grains: powder, drops
			for (const auto& g : g_grains) {
				Render3D::Sprite s = Sprite(g.p, g.size, g.col, g.kind, static_cast<float>(&g - g_grains.data()) * 0.7f);
				const double     k = g.age / (std::max)(0.01, g.life);
				s.color[3] *= static_cast<float>(1.0 - k * k);
				sp.push_back(s);
			}
			// ---- the result, once stoppered
			if (g_phase == Phase::Result) {
				for (auto& in : g_ings) {
					Scene::Hide(in.powder, true);
					Scene::Hide(in.whole, true);
					Scene::Hide(in.pool, true);
					Scene::Hide(in.standIn, true);
					Scene::Hide(in.yolk, true);
					Scene::Hide(in.white, true);
					Scene::Hide(in.shellA, true);
					Scene::Hide(in.shellB, true);
					for (auto id : in.bits) {
						Scene::Hide(id, true);
					}
					for (auto id : in.cores) {
						Scene::Hide(id, true);
					}
				}
				Scene::Hide(P.knife, true);
			}
			Scene::SetSprites(std::move(sp));
		}

		// ---------------------------------------------------------------- the menu's buttons, and the keys
		void ProcessActs()
		{
			std::vector<Act> acts;
			{
				std::lock_guard lk(g_actMtx);
				acts.swap(g_acts);
			}
			for (const auto act : acts) {
				switch (act) {
				case Act::ByHand:
					if (g_phase == Phase::Ask) {
						g_phase = Phase::Brewing;
						Audio::Play({ "ui_equip", 0.8f });
						spdlog::info("Brewing {} by hand", g_brew.name);
					}
					break;
				case Act::Quick:
					spdlog::info("Quick Brew: the game's own {}", g_brew.name);
					CloseLab();
					return;
				case Act::Abandon:
					if (g_phase == Phase::Brewing) {
						g_confirm = true;
					}
					break;
				case Act::AbandonYes:
					spdlog::info("Stopped brewing: {}", g_brew.name);
					EmitAetheriusCancel("abandoned");
					CloseLab();
					return;
				case Act::AbandonNo:
					g_confirm = false;
					break;
				case Act::Stopper:
					Serve();
					break;
				case Act::CastFire:
					CastFire();
					break;
				case Act::Done:
					CloseLab();
					return;
				case Act::Help:
					g_help = !g_help;
					break;
				case Act::Mute:
					g_soundBox = !g_soundBox;
					g_help = false;
					if (!g_soundBox) {
						Config::Save();
					}
					break;
				}
			}
		}

		void HandleKeys()
		{
			for (int key : Overlay::TakeKeys()) {
				if (key == 0x01) {  // Esc
					if (g_soundBox) {
						g_soundBox = false;
						Config::Save();
					} else if (g_help) {
						g_help = false;
					} else if (g_confirm) {
						g_confirm = false;
					} else if (g_hold != Hold::None) {
						Cancel();
					} else if (g_phase == Phase::Ask) {
						Post(Act::Quick);
					} else if (g_phase == Phase::Result) {
						Post(Act::Done);
					} else if (g_phase == Phase::Brewing) {
						g_confirm = true;
					}
				} else if (key == 0x0F) {  // Tab
					if (g_phase == Phase::Brewing) {
						g_confirm = !g_confirm;
					} else if (g_phase == Phase::Ask) {
						Post(Act::Quick);
					} else if (g_phase == Phase::Result) {
						Post(Act::Done);
					}
				} else if (key == 0x12 || key == 0x1C) {  // E, Enter
					if (g_phase == Phase::Ask) {
						Post(Act::ByHand);
					} else if (g_phase == Phase::Result) {
						Post(Act::Done);
					} else if (g_confirm) {
						Post(Act::AbandonYes);
					}
				} else if (key == 0x23) {  // H
					g_help = !g_help;
				} else if (key == Overlay::kPadPumpKey) {  // the controller's left shoulder: a pump of the bellows
					if (g_phase == Phase::Brewing && g_hold == Hold::None) {
						PumpBellows();
					}
				} else if (key == 0x32 || key == Overlay::kPadSoundKey) {  // M: the sound panel
					g_soundBox = !g_soundBox;
					g_help = false;
					if (!g_soundBox) {
						Config::Save();
					}
				}
			}
		}

		// ---------------------------------------------------------------- the interface
		std::string GrindWord(double a_target) { return a_target < 0.45 ? Tr("a coarse grind") : a_target < 0.7 ? Tr("a medium grind") : Tr("a fine grind"); }
		std::string GrindShort(double a_target) { return a_target < 0.45 ? Tr("coarse grind") : a_target < 0.7 ? Tr("medium grind") : Tr("fine grind"); }

		bool CanStopper() { return g_flask && g_flask->CanFinish(); }

		struct CardLine
		{
			std::string text;
			bool        done = false;
		};

		std::vector<CardLine> Steps()
		{
			std::vector<CardLine> out;
			if (!g_flask) {
				return out;
			}
			const int baseN = (std::min)(g_flask->BaseCount(), static_cast<int>(g_ings.size()));
			if (IsPsychedelic()) {
				const auto ps = g_flask->PsychedelicStep();
				for (int i = 0; i < baseN; ++i) {
					const auto& in = g_ings[i];
					const auto text = in.Grinds() ? TrF("Grind the {} ({})", in.name, GrindShort(g_flask->At(i).Target()))
					                              : TrF("The {} into a dish (a powder already)", in.name);
					out.push_back({ text, in.at == Ing::At::Dish || g_flask->At(i).dosed > 0.72 || ps >= hb::PsyStep::SealAndIgnite });
				}
				for (int i = 0; i < baseN; ++i) {
					out.push_back({ TrF("Pour dry {} into the lunar tray", g_ings[i].name), g_flask->At(i).dosed > 0.72 || ps >= hb::PsyStep::SealAndIgnite });
				}
				out.push_back({ Tr("Seal the crystal dome over the lunar tray"), g_flask->DomeClosed() || ps >= hb::PsyStep::TunePrisms });
				out.push_back({ Tr("Ignite the dry burner with the lit taper"), g_flask->DryBurnerLit() || ps >= hb::PsyStep::TunePrisms });
				const int rpct = static_cast<int>(std::round(g_flask->PsyResonance() * 100.0));
				out.push_back({ fmt::format("{} ({}%)", Tr("Station 1 · Phase I: align 3 lunar prisms"), rpct), ps >= hb::PsyStep::DualFusion });
				const int dpct = static_cast<int>(std::round(g_flask->DualProgress() * 100.0));
				out.push_back({ fmt::format("{} ({}%)", Tr("Station 1 · Phase II: balance Crimson & Lunar valves"), dpct), ps >= hb::PsyStep::EclipseCycle });
				out.push_back({ fmt::format("{} ({}/3)", Tr("Station 1 · Phase III: capture 3 Eclipse pulses"), g_flask->EclipseHits()), ps >= hb::PsyStep::Condense });
				const int cpct = static_cast<int>(std::round(g_flask->CentProgress() * 100.0));
				out.push_back({ fmt::format("{} ({}%)", Tr("Station 2 · Centrifuge: spin crank & brake gently"), cpct), ps >= hb::PsyStep::VacuumLoad });
				const int vpct = static_cast<int>(std::round(g_flask->VacProgress() * 100.0));
				out.push_back({ fmt::format("{} ({}%)", Tr("Station 3 · Vacuum Pump: pump pure vacuum"), vpct), ps >= hb::PsyStep::Done });
				out.push_back({ Tr("Cork the Crystallized Flask to finish"), ps == hb::PsyStep::Done && g_corkIn >= 0.0 });
				return out;
			}
			for (int i = 0; i < baseN; ++i) {
				const auto& in = g_ings[i];
				const auto text = in.ready ? TrF("The {} (ready in its own bowl)", in.name) :
				                  in.paste ? TrF("Crush the {} to a paste", in.name) :
				                  in.Juice() ? TrF("Crush the {} in the green mortar, the juice into a dish", in.name) :
				                  in.Chops() ? TrF("Chop the {}, then mash it", in.name) : in.Grinds() ? TrF("Grind the {} ({})", in.name, GrindShort(g_flask->At(i).Target())) :
				                  in.Liquid() ? TrF("The {} into a dish (no grinding)", in.name) :
				                                TrF("The {} into a dish (a powder already)", in.name);
				out.push_back({ text, in.at == Ing::At::Dish || g_flask->BaseDistilDone() });
			}
			out.push_back({ Tr("Bring the water to a simmer"), g_flask->Temp() >= g_flask->SimmerLo() - 0.03 || g_flask->AllIn() || g_flask->BaseDistilDone() });
			for (int i = 0; i < baseN; ++i) {
				out.push_back({ TrF("A dose of {} into the flask", g_ings[i].name), g_flask->At(i).dosed > 0.85 || (g_flask->HeadOn() && g_flask->At(i).order >= 0) || g_flask->BaseDistilDone() });
			}
			out.push_back({ Tr("Let it steep at a simmer"), g_flask->Steeped() >= 0.98 || g_flask->Distilling() || g_flask->BaseDistilDone() });
			out.push_back({ Tr("Stopper the flask"), g_flask->HeadOn() || g_flask->BaseDistilDone() });
			const bool baseDistilStepDone = g_flask->BaseDistilDone() || (!g_flask->HasAnyRefinement() && (g_flask->Done() || g_flask->Run() > g_flask->Tails()));
			out.push_back({ Tr("Distil the clear heart into the vial"), baseDistilStepDone });

			// Etapas dedicadas pós-poção (Fase 2)
			if (g_flask->Spec().stabilize) {
				const auto ss = g_flask->StabilizeStep();
				out.push_back({ Tr("Stabilize: pour base potion into the reaction flask"), g_flask->StabBaseIn() >= 0.99 || ss >= hb::StabStep::Balance });
				const int pct = static_cast<int>(std::round(g_flask->StabilizeProgress() * 100.0));
				out.push_back({ fmt::format("{} ({}%)", Tr("Stabilize: balance in the ice bath & drip catalyst"), pct), g_flask->StabilizeProgress() >= 1.0 });
				out.push_back({ Tr("Stabilize: pour stabilized potion back into the vial"), ss == hb::StabStep::Done || g_flask->Stage() > hb::RefineStage::Stabilize });
			}
			if (g_flask->Spec().purify) {
				const auto ps = g_flask->PurifyStepState();
				out.push_back({ Tr("Purify: scoop 2 doses of activated charcoal into the funnel"), g_flask->FilterBed() >= 0.99 || ps >= hb::PurifyStep::PourToFunnel });
				out.push_back({ Tr("Purify: pour base potion into the glass funnel"), g_flask->PurifyBaseIn() >= 0.99 || ps >= hb::PurifyStep::FilterRun });
				const int pct = static_cast<int>(std::round(g_flask->PurifyProgress() * 100.0));
				out.push_back({ fmt::format("{} ({}%)", Tr("Purify: open valve slowly & tap funnel if clogged"), pct), ps == hb::PurifyStep::Done || g_flask->Stage() > hb::RefineStage::Purify });
			}
			if (g_flask->Spec().concentrate) {
				const auto cs = g_flask->ConcentrateStep();
				out.push_back({ Tr("Concentrate: pour base potion into the copper crucible"), g_flask->ConcBaseIn() >= 0.99 || cs >= hb::ConcStep::AddReagent });
				const int ri = g_flask->ReagentIndex();
				if (ri >= 0 && ri < static_cast<int>(g_ings.size())) {
					out.push_back({ TrF("Concentrate: prepare & pour extra reagent ({}) into crucible", g_ings[ri].name), g_flask->ConcentrateReagentIn() });
				}
				const int pct = static_cast<int>(std::round(g_flask->ConcentrateProgress() * 100.0));
				out.push_back({ fmt::format("{} ({}%)", Tr("Concentrate: light lamp, reduce & stir with glass rod"), pct), g_flask->ConcentrateProgress() >= 1.0 });
				out.push_back({ Tr("Concentrate: pour elixir from crucible back into the vial"), cs == hb::ConcStep::Done || g_flask->Stage() == hb::RefineStage::Complete });
			}
			out.push_back({ Tr("Stopper the vial (carry the cork to it)"), false });
			return out;
		}

		std::string Hint()
		{
			if (!g_flask) {
				return {};
			}
			auto& f = *g_flask;
			if (g_hold == Hold::Dish) {
				if (IsPsychedelic()) {
					return g_overTray ? Tr("Pouring dry powder onto the lunar sublimation tray...") : Tr("Carry the dish over the lunar tray (no water!) to pour");
				}
				if (f.Stage() == hb::RefineStage::Concentrate) {
					return g_overEvap ? Tr("Pouring extra reagent into the copper crucible...") : Tr("Hold the dish over the copper crucible to pour");
				}
				return g_overFlask ? Tr("Pouring... a level dose is about two thirds of the dish") : Tr("Hold the dish over the flask's neck to pour");
			}
			if (g_hold == Hold::SublimDome) {
				return Tr("Carry the crystal dome over the lunar tray and let go to seal the chamber");
			}
			if (g_hold == Hold::PrismDial) {
				return Tr("Slide left or right to align this lunar prism into the green harmonic band");
			}
			if (g_hold == Hold::DualValve) {
				return g_heldDual == 0
					? Tr("Crimson Valve (left): slide right to push balance left toward Crimson, left to ease")
					: Tr("Lunar Valve (right): slide right to push balance right toward Lunar, left to ease");
			}
			if (g_hold == Hold::SublimFlask) {
				return g_overCentVial >= 0
					? Tr("Pouring sublimated extract into the Centrifuge vial...")
					: Tr("Carry the Station 1 flask over BOTH Centrifuge vials (back-right) to fill them");
			}
			if (g_hold == Hold::CentCrank) {
				return Tr("Spin the mouse in REAL circles around the crank to keep RPM inside the green band!");
			}
			if (g_hold == Hold::CentBrake) {
				return Tr("Pull down GENTLY to slow the heavy flywheel — pulling all the way down jolts and remixes the ash!");
			}
			if (g_hold == Hold::CentVial) {
				return g_overVacFlask
					? Tr("Pouring purified essence into the Crystallized Flask...")
					: Tr("Carry this Centrifuge vial over the Crystallized Flask (front-right) to pour");
			}
			if (g_hold == Hold::LampKnob) {
				return Tr("Slide the lamp knob right for more heat, left for less");
			}
			if (g_hold == Hold::StirRod) {
				return Tr("Stir in smooth circles inside the copper crucible: not too slow (burns), not too fast (foams)");
			}
			if (g_hold == Hold::EvapDish) {
				return g_overVial ? Tr("Pouring concentrated elixir back into the vial...") : Tr("Carry the copper crucible over the empty vial to pour");
			}
			if (g_hold == Hold::ReactCradle) {
				return Tr("Slide down to dip into the ice bath (cools), slide up to lift out (warms)");
			}
			if (g_hold == Hold::ReactPour) {
				return g_overVial ? Tr("Pouring stabilized potion back into the vial...") : Tr("Carry the reaction flask over the empty vial to pour");
			}
			if (g_hold == Hold::Dropper) {
				return g_overReact ? Tr("Dripping neutralizing catalyst into the reaction flask...") : Tr("Hold the catalyst pipette over the reaction flask's mouth to drip continuously");
			}
			if (g_hold == Hold::BrassScoop) {
				if (!g_scoopFull) {
					return Tr("Dip the brass scoop into the activated charcoal bowl to fill it");
				}
				return g_overFunnel ? Tr("Pouring activated charcoal into the glass funnel...") : Tr("Carry the filled scoop over the top of the glass funnel");
			}
			if (g_hold == Hold::FilterValve) {
				return Tr("Slide the brass valve right to open flow, left to slow it down");
			}
			if (g_hold == Hold::Vial && f.Stage() == hb::RefineStage::Stabilize && f.StabilizeStep() == hb::StabStep::PourToReact) {
				return g_overReact ? Tr("Pouring base potion into the reaction flask...") : Tr("Carry the vial over the reaction flask above the ice bath to pour");
			}
			if (g_hold == Hold::Vial && f.Stage() == hb::RefineStage::Purify && f.PurifyStepState() == hb::PurifyStep::PourToFunnel) {
				return g_overFunnel ? Tr("Pouring base potion into the glass funnel...") : Tr("Carry the vial over the top of the glass funnel to pour");
			}
			if (g_hold == Hold::Vial && f.Stage() == hb::RefineStage::Concentrate && f.ConcentrateStep() == hb::ConcStep::PourBase) {
				return g_overEvap ? Tr("Pouring base potion into the copper crucible...") : Tr("Carry the vial over the copper crucible to pour the base potion in");
			}
			if (g_hold == Hold::Mortar) {
				return Tr("Over an empty dish: let go to tip the powder in");
			}
			if (g_hold == Hold::Pan) {
				return Tr("Slide the burner's air vent open for more heat, shut for less");
			}
			if (g_hold == Hold::Coal) {
				return Tr("Over the grate on top of the burner, under the flask: let go to drop it on");
			}
			if (g_hold == Hold::Taper) {
				if (IsPsychedelic() && !f.DryBurnerLit()) {
					return g_taperLit ? Tr("Touch the lit taper to the dry burner in front of the sublimation chamber")
					                  : Tr("You hold it by its end: put its tip (out ahead of your hand) in the candle's flame to light it");
				}
				if (f.Stage() == hb::RefineStage::Concentrate && !f.LampLit()) {
					return g_taperLit ? Tr("Hold the lit tip over the spirit lamp wick under the copper crucible")
					                  : Tr("You hold it by its end: put its tip (out ahead of your hand) in the candle's flame to light it");
				}
				return g_taperLit ? (g_brazier.Lit() ? Tr("The coals are lit: let go to put the taper down") : Tr("Hold the lit tip over the coals on the burner's grate")) :
				                    Tr("You hold it by its end: put its tip (out ahead of your hand) in the candle's flame to light it");
			}
			if (g_hold == Hold::Bellows) {
				return Tr("A pump of the bellows: the coals flare, then settle");
			}
			if (g_hold == Hold::Cork) {
				return Tr("Over the vial's mouth: let go to stopper it");
			}
			if (g_hold == Hold::Stopper) {
				return Tr("Carry it up over the flask's mouth and let go to seal it (anywhere else lays it back down)");
			}
			if (g_hold == Hold::Board) {
				return Tr("Hold its right end over the stone mortar: it tips, and the pieces slide in");
			}
			if (g_hold == Hold::Mash) {
				return Tr("Work the pestle round the bowl: the pieces mash down to a paste");
			}
			if (g_hold == Hold::Paster) {
				return Tr("Over an empty dish: let go to scrape the paste in");
			}
			if (g_inPaster >= 0) {
				const auto& in = g_ings[g_inPaster];
				const auto& r = f.At(g_inPaster);
				if (r.ground < r.Target() - 0.06) {
					return TrF("Take the stone mortar's pestle and mash the {} to a smooth paste", in.name);
				}
				return r.Paste() ? Tr("Mashed too long. Drag the mortar to a dish to scrape it in") : Tr("A smooth paste. Drag the stone mortar by its rim to a dish to scrape it in");
			}
			if (g_onBoard >= 0) {
				const auto& in = g_ings[g_onBoard];
				const auto& r = f.At(g_onBoard);
				if (r.ground < r.ChopLimit() - 0.04) {
					return TrF("Move the knife over the {} and click to chop it, piece by piece", in.name);
				}
				return Tr("Chopped. Pick the board up by its left end and hold its right end over the stone mortar: the pieces slide in");
			}
			if (g_hold == Hold::Muddle) {
				return Tr("Press round the bowl: the more you crush them, the more juice");
			}
			if (g_hold == Hold::Juicer) {
				return Tr("Over an empty dish: let go to tip the juice in");
			}
			if (g_inJuicer >= 0) {
				const auto& in = g_ings[g_inJuicer];
				return in.squeezed < 0.9 ? TrF("Hold the green mortar's pestle and crush the {} for their juice", in.name) :
				                           Tr("Crushed dry. Drag the green mortar by its rim to a dish to tip the juice in");
			}
			if (g_inMortar >= 0) {
				const auto& r = f.At(g_inMortar);
				const auto& in = g_ings[g_inMortar];
				if (in.paste) {
					if (r.ground < 0.03) {
						return TrF("Hold the pestle and knock the {} apart into its cloves", in.name);
					}
					if (r.ground < r.Target() - 0.06) {
						return TrF("Keep crushing the {} cloves down to a smooth paste", in.name);
					}
					return Tr("A smooth paste. Drag the mortar by its rim to a dish to scrape it out");
				}
				if (r.Paste()) {
					return Tr("Ground to paste. Drag the mortar by its rim to a dish to tip it out");
				}
				if (r.ground < r.Target() - 0.06) {
					return TrF("Hold the pestle and grind in circles: the {} wants {}", in.name, GrindWord(r.Target()));
				}
				return Tr("Ground. Drag the mortar by its rim to a dish to tip the powder out");
			}
			// ---- DICAS DA FÓRMULA EXCLUSIVA LUA PSICODÉLICA (SUBLIMAÇÃO A SECO) ----
			if (IsPsychedelic()) {
				const auto ps = f.PsychedelicStep();
				if (ps == hb::PsyStep::LoadPowders) {
					const int baseN = (std::min)(f.BaseCount(), static_cast<int>(g_ings.size()));
					for (int i = 0; i < baseN; ++i) {
						const auto& in = g_ings[i];
						if (in.at == Ing::At::Rack) {
							return in.Grinds() ? TrF("Lunar Sublimation: drag {} into the mortar to grind fine", in.name)
							                   : TrF("Lunar Sublimation: drag dry {} straight onto an empty dish", in.name);
						}
					}
					return Tr("Carry each dish of dry powder over the silver lunar tray (no water!) to pour");
				}
				if (ps == hb::PsyStep::SealAndIgnite) {
					if (!f.DomeClosed()) {
						return Tr("Drag the crystal dome onto the sublimation base to seal the dry powders inside");
					}
					return Tr("Light the taper at the candle and ignite the dry burner beneath the chamber");
				}
				if (ps == hb::PsyStep::TunePrisms) {
					if (f.PsyPressure() >= 0.65) {
						return Tr("Vapor pressure spiking! Click the brass relief valve on the left side of the chamber!");
					}
					const int al = f.PrismsAlignedCount();
					if (al < 3) {
						return fmt::format("{} ({}/3 — {:.0f}%)", Tr("Phase I: drag the 3 drifting lunar prisms into harmony"), al, f.PsyResonance() * 100.0);
					}
					return fmt::format("{} ({:.0f}%)", Tr("Full lunar resonance! Hold the 3 prisms in harmony..."), f.PsyResonance() * 100.0);
				}
				if (ps == hb::PsyStep::DualFusion) {
					if (f.PsyPressure() >= 0.65) {
						return Tr("Vapor pressure spiking! Click the brass relief valve on the left side of the chamber!");
					}
					const double db = f.DualBalance();
					if (db < 0.38) {
						return fmt::format("{} ({:.0f}%)", Tr("Too Crimson (burning)! Open the right Lunar valve or close the left Crimson valve"), f.DualProgress() * 100.0);
					}
					if (db > 0.62) {
						return fmt::format("{} ({:.0f}%)", Tr("Too Lunar (coagulating)! Open the left Crimson valve or close the right Lunar valve"), f.DualProgress() * 100.0);
					}
					return fmt::format("{} ({:.0f}%)", Tr("Phase II: psychedelic equilibrium! Keep both valves balanced..."), f.DualProgress() * 100.0);
				}
				if (ps == hb::PsyStep::EclipseCycle) {
					if (f.PsyPressure() >= 0.72) {
						return Tr("Vapor pressure spiking! Click the brass relief valve on the left side of the chamber!");
					}
					return f.EclipseInWindow()
						? fmt::format("{} ({}/3)", Tr("NOW! Click the glowing crystal dome to capture the Eclipse pulse!"), f.EclipseHits() + 1)
						: fmt::format("{} ({}/3)", Tr("Phase III: wait for the golden Eclipse window, then click the crystal dome!"), f.EclipseHits());
				}
				if (ps == hb::PsyStep::Condense) {
					return Tr("Condensing sublimated extract into the intermediate flask...");
				}
				if (ps == hb::PsyStep::CentrifugeLoad) {
					const int filled = (f.CentVialFill(0) >= 0.99 ? 1 : 0) + (f.CentVialFill(1) >= 0.99 ? 1 : 0);
					return fmt::format("{} ({}/2)", Tr("Station 2: pick up the Station 1 flask and pour into both Centrifuge vials"), filled);
				}
				if (ps == hb::PsyStep::CentrifugeSpin) {
					if (f.CentRpm() > 0.84) {
						return fmt::format("{} ({:.0f}%)", Tr("Too fast! Ease off the Centrifuge crank so the vortex doesn't muddle!"), f.CentProgress() * 100.0);
					}
					if (f.CentRpm() < 0.45) {
						return fmt::format("{} ({:.0f}%)", Tr("Station 2: hold the crank and spin in REAL circles up into the green band"), f.CentProgress() * 100.0);
					}
					return fmt::format("{} ({:.0f}%)", Tr("Centrifuging: clean ash separation in progress..."), f.CentProgress() * 100.0);
				}
				if (ps == hb::PsyStep::CentrifugeBrake) {
					if (f.CentBrake() > 0.78) {
						return Tr("Braking too hard — remixing the ash! Ease up the brake lever slightly!");
					}
					if (f.CentBrake() < 0.22) {
						return Tr("Heavy flywheel spinning freely! Grab the brake lever (right) and pull GENTLY to slow it!");
					}
					return Tr("Gentle braking in progress — hold steady until the rotor comes to a stop...");
				}
				if (ps == hb::PsyStep::VacuumLoad) {
					const int poured = (f.CentVialPoured(0) >= 0.99 ? 1 : 0) + (f.CentVialPoured(1) >= 0.99 ? 1 : 0);
					return fmt::format("{} ({}/2)", Tr("Station 3: pick up each Centrifuge vial and pour into the Crystallized Flask"), poured);
				}
				if (ps == hb::PsyStep::VacuumPump) {
					if (f.VacLevel() > 0.84 || f.VacSurgeImplode()) {
						return fmt::format("{} ({:.0f}%)", Tr("IMPLOSION SURGE! Click the side Bleed Valve NOW to vent excess vacuum!"), f.VacProgress() * 100.0);
					}
					if (f.VacSurgeDrop() || f.VacLevel() < 0.52) {
						return fmt::format("{} ({:.0f}%)", Tr("Vacuum dropping! Pump the alchemical piston rhythmically into the violet band!"), f.VacProgress() * 100.0);
					}
					return fmt::format("{} ({:.0f}%)", Tr("Pure vacuum! Hold steady — watch for pressure surges on the gauge..."), f.VacProgress() * 100.0);
				}
				return Tr("Psychedelic Moon crystallized! Carry the cork to the Crystallized Flask to seal it");
			}
			// ---- DICAS DAS ETAPAS PÓS-POÇÃO (FASE 2) ----
			if (f.Stage() == hb::RefineStage::Stabilize) {
				const auto ss = f.StabilizeStep();
				if (ss == hb::StabStep::PourToReact) {
					return Tr("Stabilize: pick up the vial and pour the base potion into the reaction flask over the ice bath");
				}
				if (ss == hb::StabStep::Balance) {
					if (f.StabLevel() > f.StabHi()) {
						return fmt::format("{} ({:.0f}%)", Tr("Reaction spiking! Drag the cradle down into the ice bath or drip catalyst with the pipette"), f.StabilizeProgress() * 100.0);
					}
					if (f.StabLevel() < f.StabLo()) {
						return fmt::format("{} ({:.0f}%)", Tr("Too cold (freezing)! Drag the cradle up out of the ice bath or drip catalyst"), f.StabilizeProgress() * 100.0);
					}
					return fmt::format("{} ({:.0f}%)", Tr("Stabilizing: hold inside the green zone with the ice bath and catalyst pipette"), f.StabilizeProgress() * 100.0);
				}
				if (ss == hb::StabStep::PourBack) {
					return Tr("Potion stabilized! Lift the reaction flask and pour it back into the vial");
				}
			}
			if (f.Stage() == hb::RefineStage::Purify) {
				const auto ps = f.PurifyStepState();
				if (ps == hb::PurifyStep::BuildFilter) {
					return f.FilterBed() < 0.05
						? Tr("Purify: grab the brass scoop from the charcoal bowl and tip 2 scoops into the glass funnel")
						: Tr("Purify: add one more scoop of activated charcoal into the glass funnel");
				}
				if (ps == hb::PurifyStep::PourToFunnel) {
					return Tr("Purify: pick up the vial and pour the base potion into the top of the glass funnel");
				}
				if (ps == hb::PurifyStep::FilterRun) {
					if (f.FilterValve() == 0) {
						return Tr("Purify: slide the brass valve slightly right into the slow pure band to start filtering");
					}
					if (f.FilterTooFast()) {
						return fmt::format("{} ({:.0f}%)", Tr("Flow too fast — impurities passing! Slide the brass valve left immediately"), f.PurifyProgress() * 100.0);
					}
					if (f.FilterClog() >= 0.45) {
						return fmt::format("{} ({:.0f}%)", Tr("Charcoal bed clogging! Click the glass funnel gently to clear flow"), f.PurifyProgress() * 100.0);
					}
					return fmt::format("{} ({:.0f}%)", Tr("Purifying: filtering crystal-clear drops into the docked vial..."), f.PurifyProgress() * 100.0);
				}
			}
			if (f.Stage() == hb::RefineStage::Concentrate) {
				const auto cs = f.ConcentrateStep();
				if (cs == hb::ConcStep::PourBase) {
					return Tr("Concentrate: pick up the vial and pour the base potion into the copper crucible");
				}
				if (cs == hb::ConcStep::AddReagent) {
					const int ri = f.ReagentIndex();
					if (ri >= 0 && ri < static_cast<int>(g_ings.size())) {
						const auto& in = g_ings[ri];
						if (in.at == Ing::At::Rack) {
							if (in.Juice()) {
								return TrF("Concentrate: drag the extra reagent ({}) into the green mortar", in.name);
							}
							if (in.Chops()) {
								return TrF("Concentrate: drag the extra reagent ({}) onto the cutting board", in.name);
							}
							if (!in.Grinds()) {
								return TrF("Concentrate: drag the extra reagent ({}) straight onto an empty dish", in.name);
							}
							return TrF("Concentrate: drag the extra reagent ({}) into the mortar", in.name);
						}
						if (in.at == Ing::At::Dish) {
							return TrF("Concentrate: carry the dish with {} over the copper crucible and pour it in", in.name);
						}
					}
				}
				if (cs == hb::ConcStep::ReduceAndStir) {
					if (!f.LampLit()) {
						return Tr("Concentrate: light the taper at the candle and touch the spirit lamp under the crucible");
					}
					if (f.ConcTemp() > f.ScorchTemp()) {
						return Tr("Crucible too hot! Slide the spirit lamp knob left before it scorches");
					}
					if (f.ConcTemp() < f.ReduceLo()) {
						return Tr("Concentrate: slide the spirit lamp knob right into the amber reduction zone");
					}
					if (f.StirSpeed() < f.StirLo()) {
						return fmt::format("{} ({:.0f}%)", Tr("Grab the glass rod and stir steadily so the concentrate doesn't burn!"), f.ConcentrateProgress() * 100.0);
					}
					if (f.StirSpeed() > f.StirHi()) {
						return fmt::format("{} ({:.0f}%)", Tr("Too fast! Stir more gently so the concentrate doesn't foam"), f.ConcentrateProgress() * 100.0);
					}
					return fmt::format("{} ({:.0f}%)", Tr("Concentrating: steady heat and smooth stirring..."), f.ConcentrateProgress() * 100.0);
				}
				if (cs == hb::ConcStep::PourBack) {
					return Tr("Concentrate ready! Pick up the copper crucible by its handle and pour into the vial");
				}
			}
			if (f.Stage() == hb::RefineStage::Complete) {
				return f.HasAnyRefinement()
					? Tr("Refinement complete! Carry the cork to the vial to stopper it")
					: Tr("The flask's run dry. Carry the cork to the vial to stopper it");
			}

			// ---- DICAS DO CICLO BASE ----
			const int baseN = (std::min)(f.BaseCount(), static_cast<int>(g_ings.size()));
			bool anyRack = false, anyDish = false;
			for (int i = 0; i < baseN; ++i) {
				anyRack |= g_ings[i].at == Ing::At::Rack;
				anyDish |= g_ings[i].at == Ing::At::Dish && f.At(i).order < 0;
			}
			if (!f.AllIn() && f.Temp() < f.SimmerLo() - 0.05 && !anyRack) {
				if (g_brazier.Coals() == 0) {
					return Tr("Drag a few lumps of charcoal from the dish onto the grate on top of the burner (under the flask)");
				}
				if (!g_brazier.Lit()) {
					return g_fireSpell ? TrF("Light the coals: cast {} at them, or light the taper at the candle", g_fireSpell->GetName()) :
					                     std::string(Tr("Light the taper at the candle and hold it over the coals"));
				}
				if (g_brazier.Glow() < 0.5) {
					return Tr("Let the coals catch (the bellows hurry them), and open the burner's air vent");
				}
			}
			if (anyRack && !anyDish) {
				for (int i = 0; i < baseN; ++i) {
					const auto& in = g_ings[i];
					if (in.at == Ing::At::Rack && in.Juice() && g_inJuicer < 0) {
						return TrF("Drag the {} into the green mortar", in.name);
					}
					if (in.at == Ing::At::Rack && in.Chops() && g_onBoard < 0) {
						return TrF("Drag the {} onto the cutting board", in.name);
					}
					if (in.at == Ing::At::Rack && !in.Grinds() && !in.Juice() && !in.Chops()) {
						return TrF("The {} needs no grinding: drag it straight onto a dish", in.name);
					}
				}
				return Tr("Drag an ingredient into the mortar");
			}
			if (anyDish && !f.AllIn()) {
				if (f.Temp() < f.SimmerLo() - 0.05) {
					return Tr("Wait for small bubbles: powders don't take in cold water");
				}
				return Tr("Carry a dish over the flask to pour a dose: hardest first, each once the last has gone in");
			}
			if (anyRack) {
				for (int i = 0; i < baseN; ++i) {
					const auto& in = g_ings[i];
					if (in.at == Ing::At::Rack) {
						return in.Grinds() ? TrF("Drag the {} into the mortar", in.name) :
						       in.Chops()  ? TrF("Drag the {} onto the cutting board", in.name) :
						                     TrF("The {} needs no grinding: drag it straight onto a dish", in.name);
					}
				}
			}
			if (f.Temp() > f.SimmerHi() + 0.03 && !f.HeadOn()) {
				return Tr("It's boiling: slide the burner's air vent shut a notch or two");
			}
			if (f.Temp() < f.SimmerLo() - 0.04 && !f.HeadOn()) {
				return g_brazier.Coals() <= 1 ? Tr("It's cooling: the coals are burning down, add more charcoal") : Tr("It's cooling: slide the air vent open a notch");
			}
			if (f.Steeped() < 0.98 && !f.HeadOn()) {
				return Tr("Keep it at a gentle simmer while it steeps: small bubbles, no boil");
			}
			if (!f.HeadOn()) {
				return Tr("Steeped. Drag the stopper (on the base) up to the flask's mouth to seal it");
			}
			if (!f.Distilling()) {
				return Tr("Open the air vent (or pump the bellows) to distil");
			}
			if (f.Done()) {
				return Tr("The flask's run dry. Carry the cork to the vial to stopper it");
			}
			const double c = f.Cloudiness();
			if (f.Run() < f.Heads()) {
				return g_vialUnder ? Tr("Those first drops are cloudy: slide the vial away") : Tr("The first drops are cloudy: let them fall in the slop dish");
			}
			if (f.Run() < f.Tails() && c < 0.05) {
				if (f.Temp() > f.ScorchTemp()) {
					return Tr("Boiling too hard: the drops are muddied. Turn it down a little");
				}
				return g_vialUnder ? Tr("Running clear into the vial") : Tr("Running clear: slide the vial under the spout");
			}
			if (f.HasAnyRefinement()) {
				return g_vialUnder
					? Tr("Clouding again: pull the vial away while the base run finishes")
					: Tr("Base distillation finishing: refinement stage begins next");
			}
			return g_vialUnder ? Tr("Clouding again: pull the vial away, and carry the cork to it") : Tr("The tails: carry the cork to the vial when you're ready");
		}

		bool MenuBtnInk(const char* a_id, const std::string& a_label, float a_cx, float a_y, bool a_enabled)
		{
			auto*       dl = ImGui::GetWindowDrawList();
			const float w = Measure(F.bookSC, a_label, 0.04f) + S(40), h = F.bookSC->FontSize + S(8);
			bool        hov = false;
			const bool  r = Clicked(a_id, ImVec2(a_cx - w * 0.5f, a_y), ImVec2(a_cx + w * 0.5f, a_y + h), &hov, a_enabled);
			const ImU32 c = !a_enabled ? Alpha(kInkSoft, 0.45f) : hov ? kRubric : kInk;
			if (hov) {
				Diamond(dl, ImVec2(a_cx - w * 0.5f + S(6), a_y + h * 0.5f), S(4), kRubric, 0);
				Diamond(dl, ImVec2(a_cx + w * 0.5f - S(6), a_y + h * 0.5f), S(4), kRubric, 0);
			}
			TextC(dl, F.bookSC, a_cx, a_y + S(3), c, a_label, 0.04f);
			return r;
		}

		void AskCard(float W, float H)
		{
			Vignette(ImGui::GetBackgroundDrawList(), W, H);
			const float  w = S(520), h = S(300) + S(26) * static_cast<float>(g_brew.ings.size());
			const ImVec2 pos(W * 0.5f - w * 0.5f, H * 0.5f - h * 0.5f);
			BeginArea("##ask", pos, ImVec2(w, h));
			auto* dl = ImGui::GetWindowDrawList();
			Sheet(dl, pos, ImVec2(w, h), 1);
			float y = pos.y + S(28);
			TextC(dl, F.bookSC, pos.x + w * 0.5f, y, kInk, g_brew.name);
			y += S(42);
			TextC(dl, F.bookIt, pos.x + w * 0.5f, y, kInkSoft, Tr("Brewed at the alchemy lab, from"));
			y += S(30);
			for (const auto& in : g_brew.ings) {
				TextC(dl, F.book, pos.x + w * 0.5f, y, kInk, in.name);
				y += S(26);
			}
			y += S(10);
			FadeRule(dl, pos.x + S(40), pos.x + w - S(40), y, 0.5f, kInkSoft);
			y += S(22);
			if (MenuBtnInk("hand", Tr("Brew by Hand"), pos.x + w * 0.5f, y, true)) {
				Post(Act::ByHand);
			}
			y += S(46);
			if (MenuBtnInk("quick", Tr("Quick Brew (the game's own)"), pos.x + w * 0.5f, y, true)) {
				Post(Act::Quick);
			}
			y += S(46);
			TextC(dl, F.bookIt, pos.x + w * 0.5f, y, Alpha(kInkSoft, 0.8f), Tr("Brewed by hand, it's named for how well it went: Failed to Master"));
			ImGui::End();
		}

		void StepsCard()
		{
			const auto steps = Steps();
			std::string subline;
			if (g_aetheriusActive && g_flask) {
				if (IsPsychedelic()) {
					subline = fmt::format("Fórmula Restrita  |  Sublimação a Seco  |  Lote x{}", g_aetheriusSession.operations);
				} else {
					subline = fmt::format("Tier T{}  |  Lote x{}", g_flask->Spec().tier, g_aetheriusSession.operations);
					if (g_flask->Spec().stabilize) subline += "  |  Estabilizar";
					if (g_flask->Spec().purify) subline += "  |  Purificar";
					if (g_flask->Spec().concentrate) subline += "  |  Concentrar";
				}
			}
			float      w = S(400);
			w = (std::max)(w, Measure(F.bookSC, g_brew.name, 0.02f) + S(64));
			if (!subline.empty()) {
				w = (std::max)(w, Measure(F.bookSCsm, subline, 0.02f) + S(64));
			}
			for (const auto& st : steps) {
				w = (std::max)(w, Measure(F.book, st.text, 0.0f) + S(84));
			}
			w = (std::min)(w, S(680));
			const float rowH = S(25);
			const float extraSub = subline.empty() ? 0.0f : S(22);
			const float h = S(30) + S(44) + extraSub + S(14) + rowH * static_cast<float>(steps.size()) + S(26);
			const ImVec2 pos(S(22), S(22));
			BeginArea("##card", pos, ImVec2(w, h));
			auto* dl = ImGui::GetWindowDrawList();
			Sheet(dl, pos, ImVec2(w, h), 0);
			float y = pos.y + S(24);
			Text(dl, F.bookSC, ImVec2(pos.x + S(30), y), kInk, g_brew.name, 0.02f);
			y += S(34);
			if (!subline.empty()) {
				Text(dl, F.bookSCsm, ImVec2(pos.x + S(30), y), kRubric, subline, 0.02f);
				y += S(24);
			} else {
				y += S(8);
			}
			FadeRule(dl, pos.x + S(26), pos.x + w - S(26), y, 0.45f, kInkSoft);
			y += S(12);
			bool first = true;
			for (const auto& st : steps) {
				const bool now = !st.done && first;
				if (!st.done) {
					first = false;
				}
				const ImVec2 c(pos.x + S(38), y + rowH * 0.5f);
				if (st.done) {
					dl->AddLine(ImVec2(c.x - S(5), c.y), ImVec2(c.x - S(1), c.y + S(4)), kGreenInk, S(2));
					dl->AddLine(ImVec2(c.x - S(1), c.y + S(4)), ImVec2(c.x + S(6), c.y - S(5)), kGreenInk, S(2));
				} else {
					Diamond(dl, c, S(3.5f), now ? kRubric : 0, Alpha(kInkSoft, 0.8f));
				}
				Text(dl, now ? F.book : F.bookIt, ImVec2(pos.x + S(54), y + (rowH - F.book->FontSize) * 0.5f), st.done ? Alpha(kInkSoft, 0.7f) : now ? kInk : kInkSoft, st.text);
				y += rowH;
			}
			ImGui::End();
		}

		// With a controller in hand, the words the mouse wants turned into its buttons (Xbox's, or PlayStation's)
		struct PadNames
		{
			const char *a, *b, *x, *y, *lb, *rb, *lt, *back;
		};
		const PadNames& Pad()
		{
			static const PadNames kXbox{ "A", "B", "X", "Y", "LB", "RB", "LT", "View" };
			static const PadNames kPs{ "Cross", "Circle", "Square", "Triangle", "L1", "R1", "L2", "Share" };
			return Config::Get().padStyle == 1 ? kPs : kXbox;
		}

		std::string PadWords(std::string a_s)
		{
			if (!Overlay::UsingPad()) {
				return a_s;
			}
			const auto& p = Pad();
			auto swap = [&](const std::string& from, const std::string& to) {
				if (from.empty() || from == to) {
					return;
				}
				for (std::size_t at = a_s.find(from); at != std::string::npos; at = a_s.find(from, at + to.size())) {
					a_s.replace(at, from.size(), to);
				}
			};
			swap(Tr("Right-click"), TrF("Press {}", p.lt));
			swap(Tr("right-click"), TrF("press {}", p.lt));
			swap(Tr("Drag "), TrF("Hold {} and move ", p.a));
			swap(Tr("drag "), TrF("hold {} and move ", p.a));
			swap(Tr("Click "), TrF("Press {} on ", p.a));
			swap(Tr("and click to"), TrF("and press {} to", p.a));
			swap(Tr("click over"), TrF("press {} over", p.a));
			swap(Tr("each click"), TrF("each press of {}", p.a));
			swap(Tr("let go"), TrF("let go of {}", p.a));
			swap(Tr("the mouse"), Tr("the pointer"));
			swap(Tr("pump the bellows"), TrF("pump the bellows ({})", p.lb));
			swap(Tr("the bellows hurry them"), TrF("the bellows ({}) hurry them", p.lb));
			return a_s;
		}

		void HintLine(float W, float H)
		{
			if (!Config::Get().hints) {
				return;
			}
			const auto h = PadWords(Hint());
			if (h.empty()) {
				return;
			}
			auto*       dl = ImGui::GetBackgroundDrawList();
			const float y = S(74);  // (near the top, in the middle: easier to see)
			const float tw = Measure(F.sans, h, 0.02f);
			Shadow(dl, ImVec2(W * 0.5f - tw * 0.5f - S(30), y - S(8)), ImVec2(W * 0.5f + tw * 0.5f + S(30), y + F.sans->FontSize + S(8)), S(12), 0.55f);
			TextC(dl, F.sans, W * 0.5f, y, kWhite, h, 0.02f, 0.8f);
		}

		// The flask's temperature, as a gauge beside it: cold, a simmer (to steep), the distilling heat, too hot; a mark
		// for the water now and a fainter one for where the flame is taking it
		// How fine what's in a mortar (or on the board) is: a bar from whole to dust, its right fineness marked in green
		// (a little either side of it yellow; past it, red: worked to slurry), and where it is now
		void FinenessMeter(float W, float H, const Vec3& a_at, const hb::Reagent& a_r, bool a_board)
		{
			float sx = 0, sy = 0;
			if (!Scene::Project(a_at, sx, sy)) {
				return;
			}
			(void)W;
			sy = Clamp(sy, S(90), H - S(120));
			auto*        dl = ImGui::GetBackgroundDrawList();
			const float  w = S(190), h = S(12);
			const float  x0 = sx - w * 0.5f, x1 = sx + w * 0.5f, y0 = sy, y1 = sy + h;
			const double tg = a_r.Target();
			auto X = [&](double v) { return x0 + static_cast<float>(Clamp(v, 0.0, 1.0)) * w; };
			Shadow(dl, ImVec2(x0 - S(12), y0 - S(30)), ImVec2(x1 + S(12), y1 + S(10)), S(10), 0.5f);
			dl->AddRectFilled(ImVec2(x0, y0), ImVec2(x1, y1), IM_COL32(70, 70, 70, 200));
			if (a_board) {
				// chopping only goes so far (then it's mashed): the bar fills to there
				dl->AddRectFilled(ImVec2(X(a_r.ChopLimit() - 0.02), y0), ImVec2(X(a_r.ChopLimit()), y1), IM_COL32(80, 160, 90, 230));
			} else {
				const double tol = g_flask ? g_flask->GrindTol() : 0.06;
				dl->AddRectFilled(ImVec2(X(tg - tol * 3.0), y0), ImVec2(X(tg - tol), y1), IM_COL32(190, 170, 80, 210));
				dl->AddRectFilled(ImVec2(X(tg - tol), y0), ImVec2(X(tg + tol), y1), IM_COL32(80, 160, 90, 230));
				dl->AddRectFilled(ImVec2(X(tg + tol), y0), ImVec2(X(tg + tol * 2.0), y1), IM_COL32(190, 170, 80, 210));
				dl->AddRectFilled(ImVec2(X(tg + tol * 2.0), y0), ImVec2(x1, y1), IM_COL32(190, 70, 50, 210));
			}
			dl->AddRect(ImVec2(x0, y0), ImVec2(x1, y1), Alpha(kWhite, 0.7f), 0.0f, 0, 1.2f * g_ui);
			const float cx = X(a_r.ground);
			dl->AddRectFilled(ImVec2(cx - S(1.5f), y0 - S(4)), ImVec2(cx + S(1.5f), y1 + S(4)), kWhite);
			const double d = a_r.ground - tg;
			const double tol = g_flask ? g_flask->GrindTol() : 0.06;
			std::string label;
			if (a_board) {
				label = a_r.ground >= a_r.ChopLimit() - 0.005 ? Tr("CHOPPED: INTO THE PASTE MORTAR") : Tr("CHOP");
			} else {
				const bool p = a_r.paste || a_r.chop;
				label = d < -tol * 3.0 ? (p ? Tr("LUMPY") : Tr("COARSE")) : d < -tol ? Tr("NEARLY") : d <= tol ? Tr("JUST RIGHT") : d <= tol * 2.0 ? (p ? Tr("A LITTLE THIN") : Tr("A LITTLE FINE")) : (p ? Tr("SLURRY") : Tr("PASTE"));
				label = std::string(p ? Tr("PASTE: ") : Tr("GRIND: ")) + label;
			}
			TextC(dl, F.tiny, sx, y0 - S(22), kWhite, label, 0.12f, 0.75f);
		}

		void FinenessMeters(float W, float H)
		{
			if (!Config::Get().grindMeter || !g_flask || g_phase != Phase::Brewing) {
				return;
			}
			if (g_inMortar >= 0 && g_inMortar < g_flask->Count()) {
				FinenessMeter(W, H, MortarAt() + Vec3{ 0, 0, L::kMortarRim + 9.0 }, g_flask->At(g_inMortar), false);
			}
			if (g_inPaster >= 0 && g_inPaster < g_flask->Count()) {
				FinenessMeter(W, H, PasterAt() + Vec3{ 0, 0, L::kMortarRim * L::kPasteK + 9.0 }, g_flask->At(g_inPaster), false);
			}
			if (g_onBoard >= 0 && g_onBoard < g_flask->Count() && g_inPaster != g_onBoard) {
				FinenessMeter(W, H, BoardAt() - Vec3{ 0, L::kBoardD * 0.5 + 1.6, 0 }, g_flask->At(g_onBoard), true);  // (below the board, clear of what's on it)
			}
		}

		void TempMeter(float W, float H)
		{
			if (!Config::Get().tempMeter || !g_flask) {
				return;
			}
			const bool inPsy  = IsPsychedelic();
			const bool inStab = !inPsy && g_flask->Stage() == hb::RefineStage::Stabilize;
			const bool inPur  = !inPsy && g_flask->Stage() == hb::RefineStage::Purify;
			const bool inConc = !inPsy && g_flask->Stage() == hb::RefineStage::Concentrate;
			float sx = 0, sy = 0;
			// Na Lua Psicodélica, posiciona o medidor PERTINHO da estação ativa (evitando jogar o olhar na borda extrema direita!)
			Vec3 anchor{ L::kBaseX + L::kBaseR + 3.0, L::kBaseY, L::kBulbZ };
			if (inPsy) {
				const auto ps = g_flask->PsychedelicStep();
				if (ps >= hb::PsyStep::VacuumLoad) {
					anchor = VacAt() + Vec3{ -7.2, 3.6, 5.0 };
				} else if (ps >= hb::PsyStep::CentrifugeLoad) {
					anchor = CentAt() + Vec3{ -7.6, 2.2, 5.2 };
				} else {
					anchor = SublimTrayAt() + Vec3{ 10.6, 3.2, 4.0 };
				}
			}
			if (!Scene::Project(anchor, sx, sy)) {
				sx = W * 0.7f, sy = H * 0.45f;
			}
			if (inPsy) {
				sx = Clamp(sx, S(340), W - S(150));
				sy = Clamp(sy, S(160), H - S(170));
			}
			auto*       dl = ImGui::GetBackgroundDrawList();
			const float h = S(inPsy ? 195.0f : 230.0f), w = S(16);
			const float x0 = sx, y1 = sy + h * 0.5f, y0 = sy - h * 0.5f;
			const double kTop = (inPsy || inStab || inPur) ? 1.0 : 1.1;
			auto Y = [&](double t) { return y1 - static_cast<float>(Clamp(t / kTop, 0.0, 1.0)) * h; };
			Shadow(dl, ImVec2(x0 - S(10), y0 - S(30)), ImVec2(x0 + w + S(112), y1 + S(14)), S(10), 0.55f);
			struct Band
			{
				double      lo, hi;
				ImU32       col;
				const char* label;
			};
			const double sLo = g_flask->SimmerLo();
			const double sHi = g_flask->SimmerHi();
			const double dT  = g_flask->DistilTemp();
			const double scT = g_flask->ScorchTemp();
			std::vector<Band> bands;
			if (inPsy) {
				const auto ps = g_flask->PsychedelicStep();
				if (ps >= hb::PsyStep::VacuumLoad) {
					bands = {
						{ 0.0, 0.52, IM_COL32(75, 115, 175, 220), N_("Air Leak") },
						{ 0.52, 0.76, IM_COL32(175, 78, 235, 240), N_("Pure Vacuum") },
						{ 0.76, 0.84, IM_COL32(225, 155, 65, 230), "" },
						{ 0.84, 1.0, IM_COL32(225, 55, 65, 245), N_("Implosion") },
					};
				} else if (ps >= hb::PsyStep::CentrifugeLoad) {
					bands = {
						{ 0.0, 0.45, IM_COL32(75, 115, 175, 220), N_("Too Slow") },
						{ 0.45, 0.78, IM_COL32(76, 196, 120, 240), N_("Separate") },
						{ 0.78, 1.0, IM_COL32(220, 65, 60, 240), N_("Overspeed") },
					};
				} else {
					bands = {
						{ 0.0, 0.55, IM_COL32(95, 195, 225, 230), N_("Calm") },
						{ 0.55, 0.84, IM_COL32(185, 110, 235, 235), N_("Turbulent") },
						{ 0.84, 1.0, IM_COL32(220, 60, 75, 240), N_("Critical") },
					};
				}
			} else if (inStab) {
				const double stLo = g_flask->StabLo();
				const double stHi = g_flask->StabHi();
				bands = {
					{ 0.0, stLo, IM_COL32(82, 168, 225, 220), N_("Freezing") },
					{ stLo, stHi, IM_COL32(70, 200, 110, 240), N_("Stable") },
					{ stHi, 1.0, IM_COL32(215, 70, 50, 235), N_("Volatile") },
				};
			} else if (inPur) {
				const double pMax = g_flask->FilterMaxValve();
				bands = {
					{ 0.0, 0.08, IM_COL32(70, 110, 170, 210), N_("Closed") },
					{ 0.08, pMax, IM_COL32(70, 195, 205, 240), N_("Slow Pure") },
					{ pMax, 1.0, IM_COL32(210, 65, 50, 235), N_("Too Fast") },
				};
			} else if (inConc) {
				const double rLo = g_flask->ReduceLo();
				bands = {
					{ 0.0, sLo, IM_COL32(70, 110, 170, 200), N_("Cold") },
					{ sLo, rLo, IM_COL32(100, 150, 95, 200), N_("Simmer") },
					{ rLo, scT, IM_COL32(235, 170, 45, 240), N_("Reduce") },
					{ scT, kTop, IM_COL32(200, 60, 45, 225), N_("Too hot") },
				};
			} else {
				bands = {
					{ 0.0, sLo, IM_COL32(70, 110, 170, 200), N_("Cold") },
					{ sLo, sHi, IM_COL32(80, 160, 90, 220), N_("Simmer") },
					{ sHi, dT, IM_COL32(150, 140, 90, 200), "" },
					{ dT, scT, IM_COL32(210, 150, 60, 220), N_("Distil") },
					{ scT, kTop, IM_COL32(200, 60, 45, 220), N_("Too hot") },
				};
			}
			for (const auto& b : bands) {
				dl->AddRectFilled(ImVec2(x0, Y(b.hi)), ImVec2(x0 + w, Y(b.lo)), b.col);
				if (*b.label) {
					Text(dl, F.tiny, ImVec2(x0 + w + S(8), (Y(b.hi) + Y(b.lo)) * 0.5f - F.tiny->FontSize * 0.5f), kGrey, Upper(Tr(b.label)), 0.1f, 0.7f);
				}
			}
			dl->AddRect(ImVec2(x0, y0), ImVec2(x0 + w, y1), Alpha(kWhite, 0.7f), 0.0f, 0, 1.2f * g_ui);
			if (inPsy) {
				const auto ps = g_flask->PsychedelicStep();
				const double val = ps >= hb::PsyStep::VacuumLoad ? g_flask->VacLevel()
				                 : ps >= hb::PsyStep::CentrifugeLoad ? g_flask->CentRpm()
				                                                     : g_flask->PsyPressure();
				const char* ttl = ps >= hb::PsyStep::VacuumLoad ? "VACUUM"
				                : ps >= hb::PsyStep::CentrifugeLoad ? "SPIN RPM"
				                                                    : "PRESSURE";
				const float cy = Y(val);
				dl->AddRectFilled(ImVec2(x0 - S(4), cy - S(1.8f)), ImVec2(x0 + w + S(4), cy + S(1.8f)), kWhite);
				TextC(dl, F.tiny, x0 + w * 0.5f, y0 - S(22), kWhite, Tr(ttl), 0.12f, 0.7f);
			} else if (inStab) {
				const float cy = Y(g_flask->StabLevel());
				dl->AddRectFilled(ImVec2(x0 - S(4), cy - S(1.8f)), ImVec2(x0 + w + S(4), cy + S(1.8f)), kWhite);
				TextC(dl, F.tiny, x0 + w * 0.5f, y0 - S(22), kWhite, Tr("STABILITY"), 0.12f, 0.7f);
			} else if (inPur) {
				const double valveFrac = static_cast<double>(g_flask->FilterValve()) / static_cast<double>(hb::Flask::kValveNotches - 1);
				const float ty = Y(Clamp(g_flask->FilterFlow(), 0.0, 1.0));
				dl->AddTriangleFilled(ImVec2(x0 - S(2), ty), ImVec2(x0 - S(9), ty - S(5)), ImVec2(x0 - S(9), ty + S(5)), IM_COL32(130, 235, 245, 190));
				const float cy = Y(valveFrac);
				dl->AddRectFilled(ImVec2(x0 - S(4), cy - S(1.8f)), ImVec2(x0 + w + S(4), cy + S(1.8f)), kWhite);
				TextC(dl, F.tiny, x0 + w * 0.5f, y0 - S(22), kWhite, Tr("FLOW"), 0.12f, 0.7f);
			} else {
				const double curFlame = inConc ? g_flask->LampFlame() : g_brazier.Flame();
				const double curTemp  = inConc ? g_flask->ConcTemp() : g_flask->Temp();
				const float ty = Y(Clamp(0.1 + curFlame, 0.0, 1.1));
				dl->AddTriangleFilled(ImVec2(x0 - S(2), ty), ImVec2(x0 - S(9), ty - S(5)), ImVec2(x0 - S(9), ty + S(5)), Alpha(kWhite, 0.45f));
				const float cy = Y(curTemp);
				dl->AddRectFilled(ImVec2(x0 - S(4), cy - S(1.5f)), ImVec2(x0 + w + S(4), cy + S(1.5f)), kWhite);
				TextC(dl, F.tiny, x0 + w * 0.5f, y0 - S(22), kWhite, Tr(inConc ? "CRUCIBLE" : "HEAT"), 0.12f, 0.7f);
			}
		}

		// Indicador claro de pureza das gotas junto ao bico da retorta durante a destilação e Purificação
		void SpoutMeter(float W, float H)
		{
			if (!g_flask || g_phase != Phase::Brewing) {
				return;
			}
			const bool active = (g_flask->Distilling() || g_flask->Stage() == hb::RefineStage::Purify) && !g_flask->Done() && g_flask->Run() < 1.0;
			if (!active) {
				return;
			}
			float sx = 0.0f, sy = 0.0f;
			if (!Scene::Project(SpoutAt() + Vec3{ 0.0, 0.0, 3.0 }, sx, sy)) {
				return;
			}
			const float w = S(196), h = S(11);
			sx = Clamp(sx, w * 0.5f + S(20), W - w * 0.5f - S(20));
			sy = Clamp(sy, S(120), H - S(140));
			const float x0 = sx - w * 0.5f, x1 = sx + w * 0.5f, y0 = sy, y1 = sy + h;
			auto*       dl = ImGui::GetBackgroundDrawList();
			auto        X = [&](double v) { return x0 + static_cast<float>(Clamp(v, 0.0, 1.0)) * w; };

			const double hd = g_flask->Heads();
			const double tl = g_flask->Tails();
			const double c = g_flask->Cloudiness();
			const bool   overheat = (g_flask->Stage() == hb::RefineStage::Purify)
				? (g_flask->Temp() > g_flask->PurifyMaxTemp())
				: (g_flask->Temp() > g_flask->ScorchTemp());
			const bool   cloudy = c >= 0.05;

			Shadow(dl, ImVec2(x0 - S(14), y0 - S(30)), ImVec2(x1 + S(14), y1 + S(10)), S(10), 0.55f);
			// Cabeças (turvo), Coração (límpido / ou vermelho se superaquecido), Caudas (turvo)
			dl->AddRectFilled(ImVec2(x0, y0), ImVec2(X(hd), y1), IM_COL32(150, 130, 92, 225));
			dl->AddRectFilled(ImVec2(X(hd), y0), ImVec2(X(tl), y1), overheat ? IM_COL32(205, 65, 50, 235) : IM_COL32(72, 196, 168, 235));
			dl->AddRectFilled(ImVec2(X(tl), y0), ImVec2(x1, y1), IM_COL32(150, 130, 92, 225));
			dl->AddRect(ImVec2(x0, y0), ImVec2(x1, y1), Alpha(kWhite, 0.75f), 0.0f, 0, 1.2f * g_ui);

			const float rx = X(g_flask->Run());
			dl->AddRectFilled(ImVec2(rx - S(1.8f), y0 - S(4)), ImVec2(rx + S(1.8f), y1 + S(4)), kWhite);

			std::string status;
			ImU32       col = kWhite;
			if (overheat) {
				status = Tr("CLOUDY (TOO HOT!)");
				col = IM_COL32(255, 115, 95, 255);
			} else if (cloudy) {
				status = Tr("CLOUDY — KEEP VIAL AWAY");
				col = IM_COL32(235, 200, 135, 255);
			} else {
				status = Tr("CLEAR — COLLECT IN VIAL");
				col = IM_COL32(120, 245, 210, 255);
			}
			TextC(dl, F.tiny, sx, y0 - S(22), col, status, 0.08f, 0.85f);
		}

		// Marcador discreto no registro de ar para deixá-lo fácil de localizar e ajustar
		void DamperHint(float W, float H)
		{
			if (!g_flask || g_phase != Phase::Brewing || IsPsychedelic()) {
				return;
			}
			(void)W; (void)H;
			float sx = 0.0f, sy = 0.0f;
			if (!Scene::Project(HandleAt() + Vec3{ 0.0, 0.0, 0.9 }, sx, sy)) {
				return;
			}
			float mx = 0.0f, my = 0.0f;
			Overlay::MousePos(mx, my);
			const bool active = g_hold == Hold::Pan;
			const bool hover = !active && g_hold == Hold::None && NearScreen(HandleAt(), mx, my, 1.8, 34.0f);
			auto* dl = ImGui::GetBackgroundDrawList();
			if (active || hover) {
				const std::string lbl = fmt::format("{} ({}/{})", Tr("AIR VENT"), g_brazier.Notch(), hb::Brazier::kNotches - 1);
				const float tw = Measure(F.tiny, lbl, 0.08f);
				Shadow(dl, ImVec2(sx - tw * 0.5f - S(10), sy - S(28)), ImVec2(sx + tw * 0.5f + S(10), sy - S(6)), S(8), 0.6f);
				TextC(dl, F.tiny, sx, sy - S(25), active ? kGold : kWhite, lbl, 0.08f, 0.85f);
			} else if (g_brazier.Lit()) {
				// Anel sutil dourado sobre o puxador enquanto o fogo está aceso
				dl->AddCircle(ImVec2(sx, sy + S(12)), S(7.5f), Alpha(kGold, 0.55f), 20, 1.4f * g_ui);
			}
		}

		// Efeito Psicodélico INTENSO que acompanha o foco da estação ativa (Estação 1, 2 ou 3) + cobertura de tela inteira!
		void PsychedelicOverlay(float W, float H)
		{
			if (!IsPsychedelic() || g_phase != Phase::Brewing) {
				return;
			}
			const double hz = g_flask->PsyHaze();
			if (hz < 0.04) {
				return;
			}
			// Calcula o foco em tela da estação ativa (assim o efeito psicodélico bate forte no olho mesmo olhando para a direita!)
			const auto ps = g_flask->PsychedelicStep();
			Vec3 focusWorld = SublimTrayAt() + Vec3{ 0.0, 0.0, 2.5 };
			if (ps >= hb::PsyStep::VacuumLoad) {
				focusWorld = VacAt() + Vec3{ 2.2, 0.0, 2.8 };
			} else if (ps >= hb::PsyStep::CentrifugeLoad) {
				focusWorld = CentRotorAt();
			}
			float tx = W * 0.5f, ty = H * 0.5f;
			if (Scene::Project(focusWorld, tx, ty) && W > 1.0f && H > 1.0f) {
				const float wantX = static_cast<float>(Clamp(tx / W, 0.28, 0.78));
				const float wantY = static_cast<float>(Clamp(ty / H, 0.28, 0.72));
				g_psyFocusX += (wantX - g_psyFocusX) * 0.06f;
				g_psyFocusY += (wantY - g_psyFocusY) * 0.06f;
			}

			auto*        dl = ImGui::GetBackgroundDrawList();
			const double ph = g_clock * 1.45;
			const double pulse = 0.78 + 0.22 * std::sin(g_clock * 3.1);
			const float  a = static_cast<float>(Clamp(hz * 0.44 * pulse, 0.0, 0.48));
			auto colOf = [&](double shift, float alpha) -> ImU32 {
				const int r = static_cast<int>(Clamp(155.0 + 100.0 * std::sin(ph + shift), 35.0, 255.0));
				const int g = static_cast<int>(Clamp(50.0 + 85.0 * std::sin(ph + shift + 2.1), 15.0, 225.0));
				const int b = static_cast<int>(Clamp(190.0 + 65.0 * std::sin(ph + shift + 4.0), 110.0, 255.0));
				return IM_COL32(r, g, b, static_cast<int>(Clamp(alpha, 0.0f, 1.0f) * 255.0f));
			};
			// 0. Pulso cromático translúcido global em tela cheia (garante imersão olhando para qualquer lado)
			const float washA = static_cast<float>(0.055 * hz * (0.7 + 0.3 * std::sin(g_clock * 2.2)));
			dl->AddRectFilledMultiColor(ImVec2(0, 0), ImVec2(W, H),
				colOf(0.0, washA), colOf(1.6, washA), colOf(3.2, washA), colOf(4.8, washA));

			// 1. Vinheta cromática profunda nas 4 bordas da tela
			const float edge = (std::min)(W, H) * static_cast<float>(0.21 + 0.12 * hz);
			const ImU32 cTL = colOf(0.0, a), cTR = colOf(1.5, a), cBR = colOf(3.0, a), cBL = colOf(4.5, a);
			dl->AddRectFilledMultiColor(ImVec2(0, 0), ImVec2(W, edge), cTL, cTR, IM_COL32(0, 0, 0, 0), IM_COL32(0, 0, 0, 0));
			dl->AddRectFilledMultiColor(ImVec2(0, H - edge), ImVec2(W, H), IM_COL32(0, 0, 0, 0), IM_COL32(0, 0, 0, 0), cBR, cBL);
			dl->AddRectFilledMultiColor(ImVec2(0, 0), ImVec2(edge, H), cTL, IM_COL32(0, 0, 0, 0), IM_COL32(0, 0, 0, 0), cBL);
			dl->AddRectFilledMultiColor(ImVec2(W - edge, 0), ImVec2(W, H), IM_COL32(0, 0, 0, 0), cTR, cBR, IM_COL32(0, 0, 0, 0));

			// 2. Anéis hipnóticos primários emanando direto do FOCO da estação ativa (onde seu olho está!)
			const float fx = W * g_psyFocusX + static_cast<float>(std::sin(g_clock * 1.1) * S(22) * hz);
			const float fy = H * g_psyFocusY + static_cast<float>(std::cos(g_clock * 0.85) * S(16) * hz);
			const float focusMaxR = std::hypot(W, H) * 0.48f;
			for (int k = 0; k < 5; ++k) {
				const double frac = std::fmod(g_clock * 0.28 + k * 0.20, 1.0);
				const float  rad = static_cast<float>(frac) * focusMaxR;
				const float  ra = static_cast<float>(std::sin(frac * kPi) * 0.19 * hz);
				dl->AddCircle(ImVec2(fx, fy), rad, colOf(k * 1.25, ra), 64, S(3.2f + 2.6f * static_cast<float>(hz)));
			}
			// 2b. Anéis amplos secundários atravessando a tela inteira a partir do centro
			const float cx = W * 0.5f + static_cast<float>(std::cos(g_clock * 0.7) * S(24) * hz);
			const float cy = H * 0.5f + static_cast<float>(std::sin(g_clock * 0.6) * S(16) * hz);
			const float wideMaxR = std::hypot(W, H) * 0.62f;
			for (int k = 0; k < 3; ++k) {
				const double frac = std::fmod(g_clock * 0.17 + k * 0.333, 1.0);
				const float  rad = static_cast<float>(frac) * wideMaxR;
				const float  ra = static_cast<float>(std::sin(frac * kPi) * 0.12 * hz);
				dl->AddCircle(ImVec2(cx, cy), rad, colOf(k * 2.1 + 1.0, ra), 64, S(2.6f + 1.8f * static_cast<float>(hz)));
			}

			// 3. Halos/ondas cromáticas orbitando o foco ativo + bordas periféricas (cobre toda a tela inclusive a direita!)
			for (int k = 0; k < 18; ++k) {
				const bool   aroundFocus = (k < 8);
				const double ang = g_clock * (aroundFocus ? (0.42 + 0.10 * (k % 3)) : (0.26 + 0.08 * (k % 3))) + k * (2.0 * kPi / (aroundFocus ? 8.0 : 10.0));
				const double dist = aroundFocus ? (0.14 + 0.08 * std::sin(g_clock * 1.4 + k * 1.5))
				                                : (0.36 + 0.11 * std::sin(g_clock * 1.1 + k * 1.7));
				const float  ox = aroundFocus ? fx : W * 0.5f;
				const float  oy = aroundFocus ? fy : H * 0.5f;
				const float  px = ox + static_cast<float>(std::cos(ang) * W * dist);
				const float  py = oy + static_cast<float>(std::sin(ang) * H * dist);
				const float  pr = S(18.0f + 22.0f * static_cast<float>(0.5 + 0.5 * std::sin(g_clock * 2.2 + k)));
				const float  pa = static_cast<float>((aroundFocus ? 0.13 : 0.11) * hz * (0.6 + 0.4 * std::sin(g_clock * 2.5 + k)));
				dl->AddCircleFilled(ImVec2(px, py), pr, colOf(k * 0.75, pa), 20);
			}

			// 4. Flash instantâneo ao acertar ou errar um Pulso do Eclipse
			const double sinceF = g_clock - g_eclipseFlashT;
			if (sinceF >= 0.0 && sinceF < 0.45) {
				const float fa = static_cast<float>((1.0 - sinceF / 0.45) * 0.30);
				const ImU32 fc = g_eclipseFlashHit
					? IM_COL32(235, 165, 255, static_cast<int>(fa * 255.0f))
					: IM_COL32(255, 55, 70, static_cast<int>(fa * 255.0f));
				dl->AddRectFilled(ImVec2(0, 0), ImVec2(W, H), fc);
			}
		}

		// HUD contextual das estações de refino (Lua Psicodélica, Estabilizar, Purificar e Concentrar)
		void RefineHud(float W, float H)
		{
			if (!g_flask || g_phase != Phase::Brewing) {
				return;
			}
			auto* dl = ImGui::GetBackgroundDrawList();
			float mx = 0.0f, my = 0.0f;
			Overlay::MousePos(mx, my);

			// ---- HUD da Estação exclusiva da Lua Psicodélica (3 Prismas Lunares + Válvula + Ressonância)
			if (IsPsychedelic()) {
				const auto ps = g_flask->PsychedelicStep();
				// Anel/etiqueta da redoma quando pronta para encaixar
				if (ps == hb::PsyStep::SealAndIgnite && !g_flask->DomeClosed()) {
					float dx = 0.0f, dy = 0.0f;
					if (Scene::Project(SublimDomeRestAt() + Vec3{ 0, 0, 5.2 }, dx, dy)) {
						const std::string lbl = Tr("CRYSTAL DOME");
						const float tw = Measure(F.tiny, lbl, 0.08f);
						Shadow(dl, ImVec2(dx - tw * 0.5f - S(10), dy - S(24)), ImVec2(dx + tw * 0.5f + S(10), dy - S(2)), S(8), 0.6f);
						TextC(dl, F.tiny, dx, dy - S(21), kGold, lbl, 0.08f, 0.85f);
					}
				}
				// Anéis nos 3 prismas + painel tático de sintonia acima da Câmara durante TunePrisms
				if (ps == hb::PsyStep::TunePrisms) {
					static const char* kPrismNames[3] = { N_("I · CRIMSON"), N_("II · VIOLET"), N_("III · LUNAR") };
					static const ImU32 kPrismHudCols[3] = {
						IM_COL32(255, 95, 130, 240),
						IM_COL32(205, 110, 255, 240),
						IM_COL32(140, 225, 255, 240)
					};
					for (int k = 0; k < 3; ++k) {
						float px = 0.0f, py = 0.0f;
						if (Scene::Project(PrismDialAt(k) + Vec3{ 0, 0, 0.9 }, px, py)) {
							const bool act = g_hold == Hold::PrismDial && g_heldPrism == k;
							const bool al = g_flask->PrismAligned(k);
							dl->AddCircle(ImVec2(px, py), S(act ? 10.0f : 8.0f), al ? IM_COL32(120, 255, 170, 235) : kPrismHudCols[k], 20, (act ? 2.2f : 1.5f) * g_ui);
						}
					}
					// Painel compacto dos 3 prismas acima da câmara
					float cx = 0.0f, cy = 0.0f;
					if (Scene::Project(SublimTrayAt() + Vec3{ 0, 0, 7.6 }, cx, cy)) {
						const float bw = S(186), bh = S(10), rowGap = S(22);
						cx = Clamp(cx, bw * 0.5f + S(24), W - bw * 0.5f - S(24));
						cy = Clamp(cy, S(130), H - S(190));
						const float x0 = cx - bw * 0.5f, x1 = cx + bw * 0.5f;
						const float topY = cy - rowGap * 1.5f;
						Shadow(dl, ImVec2(x0 - S(16), topY - S(26)), ImVec2(x1 + S(16), topY + rowGap * 3.0f + S(10)), S(12), 0.62f);
						const std::string hdr = fmt::format("{} ({:.0f}%)", Tr("LUNAR RESONANCE"), g_flask->PsyResonance() * 100.0);
						TextC(dl, F.tiny, cx, topY - S(20), g_flask->PrismsAlignedCount() == 3 ? IM_COL32(140, 255, 185, 255) : kWhite, hdr, 0.08f, 0.85f);
						for (int k = 0; k < 3; ++k) {
							const float y0 = topY + k * rowGap + S(6);
							const float y1 = y0 + bh;
							auto X = [&](double v) { return x0 + static_cast<float>(Clamp(v, 0.0, 1.0)) * bw; };
							dl->AddRectFilled(ImVec2(x0, y0), ImVec2(x1, y1), IM_COL32(42, 34, 54, 215));
							const double tg = g_flask->PrismTarget(k);
							const bool   al = g_flask->PrismAligned(k);
							dl->AddRectFilled(ImVec2(X(tg - 0.088), y0), ImVec2(X(tg + 0.088), y1), al ? IM_COL32(85, 225, 140, 235) : kPrismHudCols[k]);
							dl->AddRect(ImVec2(x0, y0), ImVec2(x1, y1), Alpha(kWhite, 0.65f), 0.0f, 0, 1.1f * g_ui);
							const float curX = X(g_flask->PrismVal(k));
							dl->AddRectFilled(ImVec2(curX - S(2.0f), y0 - S(3)), ImVec2(curX + S(2.0f), y1 + S(3)), kWhite);
							Text(dl, F.tiny, ImVec2(x0 - S(72), y0 - S(3)), al ? IM_COL32(140, 255, 185, 255) : kPrismHudCols[k], Tr(kPrismNames[k]), 0.04f, 0.8f);
						}
					}
				}
				// Fase II: Painel de Equilíbrio Dual Carmesim x Lunar + anéis nas 2 Válvulas Duais!
				if (ps == hb::PsyStep::DualFusion) {
					static const char* kDualLbl[2] = { N_("CRIMSON VALVE"), N_("LUNAR VALVE") };
					static const ImU32 kDualCol[2] = { IM_COL32(255, 95, 115, 240), IM_COL32(145, 225, 255, 240) };
					for (int s = 0; s < 2; ++s) {
						float dx = 0.0f, dy = 0.0f;
						if (Scene::Project(DualValveAt(s) + Vec3{ 0, 0, 1.4 }, dx, dy)) {
							const bool act = g_hold == Hold::DualValve && g_heldDual == s;
							const bool hov = !act && g_hold == Hold::None && NearScreen(DualValveAt(s) + Vec3{ 0, 0, 0.9 }, mx, my, 1.5, 36.0f);
							if (act || hov) {
								const std::string lbl = fmt::format("{} ({:.0f}%)", Tr(kDualLbl[s]), g_flask->DualValve(s) * 100.0);
								const float tw = Measure(F.tiny, lbl, 0.08f);
								Shadow(dl, ImVec2(dx - tw * 0.5f - S(10), dy - S(26)), ImVec2(dx + tw * 0.5f + S(10), dy - S(4)), S(8), 0.62f);
								TextC(dl, F.tiny, dx, dy - S(23), act ? kGold : kDualCol[s], lbl, 0.08f, 0.85f);
							} else {
								dl->AddCircle(ImVec2(dx, dy + S(8)), S(9.0f), kDualCol[s], 20, 1.8f * g_ui);
							}
						}
					}
					float cx = 0.0f, cy = 0.0f;
					if (Scene::Project(SublimTrayAt() + Vec3{ 0, 0, 7.6 }, cx, cy)) {
						const float bw = S(226), bh = S(13);
						cx = Clamp(cx, bw * 0.5f + S(24), W - bw * 0.5f - S(24));
						cy = Clamp(cy, S(128), H - S(170));
						const float x0 = cx - bw * 0.5f, x1 = cx + bw * 0.5f, y0 = cy, y1 = cy + bh;
						auto X = [&](double v) { return x0 + static_cast<float>(Clamp(v, 0.0, 1.0)) * bw; };
						Shadow(dl, ImVec2(x0 - S(18), y0 - S(30)), ImVec2(x1 + S(18), y1 + S(22)), S(12), 0.64f);
						const double db = g_flask->DualBalance();
						const bool   ok = db >= 0.38 && db <= 0.62;
						const std::string hdr = fmt::format("{} ({:.0f}%)", Tr("DUAL FUSION"), g_flask->DualProgress() * 100.0);
						TextC(dl, F.tiny, cx, y0 - S(22), ok ? IM_COL32(235, 150, 255, 255) : kWhite, hdr, 0.08f, 0.88f);
						dl->AddRectFilled(ImVec2(x0, y0), ImVec2(X(0.38), y1), IM_COL32(210, 58, 65, 230));
						dl->AddRectFilled(ImVec2(X(0.38), y0), ImVec2(X(0.62), y1), IM_COL32(195, 72, 235, 240));
						dl->AddRectFilled(ImVec2(X(0.62), y0), ImVec2(x1, y1), IM_COL32(82, 165, 225, 230));
						dl->AddRect(ImVec2(x0, y0), ImVec2(x1, y1), Alpha(kWhite, 0.78f), 0.0f, 0, 1.2f * g_ui);
						const float curX = X(db);
						dl->AddRectFilled(ImVec2(curX - S(2.2f), y0 - S(4)), ImVec2(curX + S(2.2f), y1 + S(4)), kWhite);
						Text(dl, F.tiny, ImVec2(x0, y1 + S(4)), IM_COL32(255, 120, 130, 235), Tr("CRIMSON"), 0.06f, 0.8f);
						TextC(dl, F.tiny, cx, y1 + S(4), IM_COL32(235, 165, 255, 245), Tr("PSYCHEDELIC"), 0.06f, 0.8f);
						const std::string rl = Tr("LUNAR");
						Text(dl, F.tiny, ImVec2(x1 - Measure(F.tiny, rl, 0.06f), y1 + S(4)), IM_COL32(145, 225, 255, 235), rl, 0.06f, 0.8f);
					}
				}
				// Fase III: Barra rítmica do Ciclo do Eclipse + alerta pulsante para clicar na cúpula na janela exata!
				if (ps == hb::PsyStep::EclipseCycle) {
					float cx = 0.0f, cy = 0.0f;
					if (Scene::Project(EclipseCrownAt() + Vec3{ 0, 0, 1.6 }, cx, cy)) {
						const float bw = S(230), bh = S(14);
						cx = Clamp(cx, bw * 0.5f + S(24), W - bw * 0.5f - S(24));
						cy = Clamp(cy, S(128), H - S(170));
						const float x0 = cx - bw * 0.5f, x1 = cx + bw * 0.5f, y0 = cy, y1 = cy + bh;
						auto X = [&](double v) { return x0 + static_cast<float>(Clamp(v, 0.0, 1.0)) * bw; };
						const bool inWin = g_flask->EclipseInWindow();
						Shadow(dl, ImVec2(x0 - S(18), y0 - S(32)), ImVec2(x1 + S(18), y1 + S(24)), S(12), 0.68f);
						const int hits = g_flask->EclipseHits();
						const char* phaseLbl = hits == 0 ? N_("ECLIPSE I · CRESCENT") : (hits == 1 ? N_("ECLIPSE II · FULL MOON") : N_("ECLIPSE III · TOTAL"));
						TextC(dl, F.tiny, cx, y0 - S(24), inWin ? IM_COL32(255, 235, 130, 255) : IM_COL32(225, 175, 255, 255), Tr(phaseLbl), 0.10f, 0.9f);
						dl->AddRectFilled(ImVec2(x0, y0), ImVec2(x1, y1), IM_COL32(48, 30, 68, 225));
						dl->AddRectFilled(ImVec2(X(g_flask->EclipseWinLo()), y0), ImVec2(X(g_flask->EclipseWinHi()), y1), inWin ? IM_COL32(255, 215, 75, 250) : IM_COL32(195, 135, 255, 230));
						dl->AddRect(ImVec2(x0, y0), ImVec2(x1, y1), Alpha(kWhite, 0.82f), 0.0f, 0, 1.3f * g_ui);
						const float curX = X(g_flask->EclipsePhase());
						dl->AddRectFilled(ImVec2(curX - S(2.6f), y0 - S(5)), ImVec2(curX + S(2.6f), y1 + S(5)), inWin ? IM_COL32(255, 255, 180, 255) : kWhite);
						const std::string sub = inWin ? Tr("CLICK THE DOME NOW!") : Tr("WAIT FOR THE GOLDEN WINDOW...");
						TextC(dl, F.tiny, cx, y1 + S(5), inWin ? IM_COL32(255, 235, 120, 255) : kGrey, sub, 0.08f, 0.88f);
					}
				}
				// ---- ESTAÇÃO 2: HUD da Centrífuga Alquímica (transferir frasco p/ os 2 tubos, manivela circular, freio de alta inércia!)
				if (ps == hb::PsyStep::CentrifugeLoad) {
					if (g_hold != Hold::SublimFlask) {
						float fx = 0.0f, fy = 0.0f;
						if (Scene::Project(SublimFlaskAt() + Vec3{ 0, 0, 3.6 }, fx, fy)) {
							const std::string lbl = Tr("DRAG FLASK TO CENTRIFUGE");
							const float tw = Measure(F.tiny, lbl, 0.08f);
							Shadow(dl, ImVec2(fx - tw * 0.5f - S(10), fy - S(24)), ImVec2(fx + tw * 0.5f + S(10), fy - S(2)), S(8), 0.65f);
							TextC(dl, F.tiny, fx, fy - S(21), kGold, lbl, 0.08f, 0.88f);
						}
					}
					for (int k = 0; k < 2; ++k) {
						if (g_flask->CentVialFill(k) >= 0.99) {
							continue;
						}
						float vx = 0.0f, vy = 0.0f;
						if (Scene::Project(CentVialSlotAt(k) + Vec3{ 0, 0, 2.8 }, vx, vy)) {
							const std::string lbl = k == 0 ? Tr("POUR VIAL 1") : Tr("POUR VIAL 2");
							const float tw = Measure(F.tiny, lbl, 0.08f);
							Shadow(dl, ImVec2(vx - tw * 0.5f - S(8), vy - S(22)), ImVec2(vx + tw * 0.5f + S(8), vy - S(2)), S(8), 0.62f);
							TextC(dl, F.tiny, vx, vy - S(19), g_overCentVial == k ? IM_COL32(150, 255, 185, 255) : IM_COL32(225, 165, 255, 255), lbl, 0.08f, 0.86f);
						}
					}
				}
				if (ps == hb::PsyStep::CentrifugeSpin) {
					float cx = 0.0f, cy = 0.0f;
					if (Scene::Project(CentCrankAt() + Vec3{ 0, -0.8, 2.2 }, cx, cy)) {
						const std::string lbl = Tr("CRANK (SPIN CIRCLES)");
						const float tw = Measure(F.tiny, lbl, 0.08f);
						Shadow(dl, ImVec2(cx - tw * 0.5f - S(10), cy - S(24)), ImVec2(cx + tw * 0.5f + S(10), cy - S(2)), S(8), 0.62f);
						TextC(dl, F.tiny, cx, cy - S(21), g_hold == Hold::CentCrank ? kGold : kWhite, lbl, 0.08f, 0.85f);
					}
				}
				if (ps == hb::PsyStep::CentrifugeBrake) {
					float bx = 0.0f, by = 0.0f;
					if (Scene::Project(CentBrakeAt() + Vec3{ 0, 0, 3.6 }, bx, by)) {
						const bool hard = g_flask->CentBrake() > 0.78;
						const bool idle = g_flask->CentBrake() < 0.22;
						const std::string lbl = hard ? Tr("TOO HARD — EASE BRAKE!")
						                      : idle ? Tr("PULL BRAKE GENTLY!")
						                             : Tr("BRAKING SMOOTHLY...");
						const float tw = Measure(F.tiny, lbl, 0.08f);
						Shadow(dl, ImVec2(bx - tw * 0.5f - S(10), by - S(24)), ImVec2(bx + tw * 0.5f + S(10), by - S(2)), S(8), 0.65f);
						const ImU32 bcol = hard ? IM_COL32(255, 105, 110, 255) : (idle ? kGold : IM_COL32(130, 245, 175, 255));
						TextC(dl, F.tiny, bx, by - S(21), bcol, lbl, 0.08f, 0.88f);
					}
				}
				// ---- ESTAÇÃO 3: HUD do Aparato Alquímico de Vácuo (pegar 2 ampolas, bombear pistão, Válvula de Sangria!)
				if (ps == hb::PsyStep::VacuumLoad) {
					if (g_hold != Hold::CentVial) {
						for (int k = 0; k < 2; ++k) {
							if (g_flask->CentVialPoured(k) >= 0.99) {
								continue;
							}
							float ax = 0.0f, ay = 0.0f;
							if (Scene::Project(CentVialSlotAt(k) + Vec3{ 0, 0, 2.8 }, ax, ay)) {
								const std::string lbl = k == 0 ? Tr("GRAB VIAL 1") : Tr("GRAB VIAL 2");
								const float tw = Measure(F.tiny, lbl, 0.08f);
								Shadow(dl, ImVec2(ax - tw * 0.5f - S(8), ay - S(22)), ImVec2(ax + tw * 0.5f + S(8), ay - S(2)), S(8), 0.65f);
								TextC(dl, F.tiny, ax, ay - S(19), kGold, lbl, 0.08f, 0.88f);
							}
						}
					}
					float fx = 0.0f, fy = 0.0f;
					if (Scene::Project(VacFlaskAt() + Vec3{ 0, 0, 4.6 }, fx, fy)) {
						const int poured = (g_flask->CentVialPoured(0) >= 0.99 ? 1 : 0) + (g_flask->CentVialPoured(1) >= 0.99 ? 1 : 0);
						const std::string lbl = fmt::format("{} ({}/2)", Tr("POUR HERE"), poured);
						const float tw = Measure(F.tiny, lbl, 0.08f);
						Shadow(dl, ImVec2(fx - tw * 0.5f - S(10), fy - S(24)), ImVec2(fx + tw * 0.5f + S(10), fy - S(2)), S(8), 0.65f);
						TextC(dl, F.tiny, fx, fy - S(21), g_overVacFlask ? IM_COL32(150, 255, 185, 255) : IM_COL32(225, 165, 255, 255), lbl, 0.08f, 0.88f);
					}
				}
				if (ps == hb::PsyStep::VacuumPump) {
					const bool implo = g_flask->VacLevel() > 0.84 || g_flask->VacSurgeImplode();
					const bool dropS = g_flask->VacSurgeDrop();
					float vx = 0.0f, vy = 0.0f;
					if (Scene::Project(VacHandleAt() + Vec3{ 0, 0, 4.0 }, vx, vy)) {
						const std::string lbl = dropS
							? Tr("VACUUM DROP — PUMP!")
							: fmt::format("{} ({:.0f}%)", Tr("PUMP PISTON"), g_flask->VacProgress() * 100.0);
						const float tw = Measure(F.tiny, lbl, 0.08f);
						Shadow(dl, ImVec2(vx - tw * 0.5f - S(10), vy - S(24)), ImVec2(vx + tw * 0.5f + S(10), vy - S(2)), S(8), 0.65f);
						TextC(dl, F.tiny, vx, vy - S(21), dropS ? IM_COL32(125, 230, 255, 255) : IM_COL32(225, 165, 255, 255), lbl, 0.08f, 0.88f);
					}
					float bx = 0.0f, by = 0.0f;
					if (Scene::Project(VacValveAt() + Vec3{ -0.8, 0.0, 1.3 }, bx, by)) {
						if (implo) {
							const std::string warn = Tr("SURGE — CLICK BLEED VALVE!");
							const float tw = Measure(F.tiny, warn, 0.08f);
							const float pulse = 0.72f + 0.28f * static_cast<float>(std::sin(g_clock * 10.0));
							Shadow(dl, ImVec2(bx - tw * 0.5f - S(10), by - S(24)), ImVec2(bx + tw * 0.5f + S(10), by - S(2)), S(8), 0.70f);
							TextC(dl, F.tiny, bx, by - S(21), Alpha(IM_COL32(255, 95, 105, 255), pulse), warn, 0.08f, 0.92f);
						} else if (NearScreen(VacValveAt() + Vec3{ -0.7, 0.0, 0.0 }, mx, my, 1.6, 38.0f)) {
							const std::string lbl = Tr("BLEED VALVE");
							const float tw = Measure(F.tiny, lbl, 0.08f);
							Shadow(dl, ImVec2(bx - tw * 0.5f - S(10), by - S(24)), ImVec2(bx + tw * 0.5f + S(10), by - S(2)), S(8), 0.62f);
							TextC(dl, F.tiny, bx, by - S(21), kGold, lbl, 0.08f, 0.86f);
						}
					}
				}
				// Aviso sobre a válvula de alívio em todas as 3 fases ativas da Estação 1 (Prismas, Fusão Dual, Eclipse)
				if (ps == hb::PsyStep::TunePrisms || ps == hb::PsyStep::DualFusion || ps == hb::PsyStep::EclipseCycle) {
					float vx = 0.0f, vy = 0.0f;
					if (Scene::Project(SublimValveAt() + Vec3{ 0, 0, 2.2 }, vx, vy)) {
						if (g_flask->PsyPressure() >= 0.60) {
							const std::string warn = Tr("HIGH PRESSURE — CLICK VALVE!");
							const float tw = Measure(F.tiny, warn, 0.08f);
							const float pulse = 0.72f + 0.28f * static_cast<float>(std::sin(g_clock * 8.0));
							Shadow(dl, ImVec2(vx - tw * 0.5f - S(10), vy - S(26)), ImVec2(vx + tw * 0.5f + S(10), vy - S(4)), S(8), 0.68f);
							TextC(dl, F.tiny, vx, vy - S(23), Alpha(IM_COL32(255, 115, 130, 255), pulse), warn, 0.08f, 0.9f);
						} else if (NearScreen(SublimValveAt() + Vec3{ 0, 0, 1.2 }, mx, my, 1.6, 36.0f)) {
							const std::string lbl = Tr("RELIEF VALVE");
							const float tw = Measure(F.tiny, lbl, 0.08f);
							Shadow(dl, ImVec2(vx - tw * 0.5f - S(10), vy - S(26)), ImVec2(vx + tw * 0.5f + S(10), vy - S(4)), S(8), 0.6f);
							TextC(dl, F.tiny, vx, vy - S(23), kGold, lbl, 0.08f, 0.85f);
						}
					}
				}
				return;
			}

			// ---- HUD da Estação de Estabilizar (Banho de Gelo + Pipeta Catalisadora)
			if (g_flask->Stage() == hb::RefineStage::Stabilize && P.reactCradle >= 0) {
				const auto ss = g_flask->StabilizeStep();
				// Marcador do puxador deslizante do berço no banho de gelo
				if (ss == hb::StabStep::Balance || ss == hb::StabStep::PourBack) {
					float hx = 0.0f, hy = 0.0f;
					if (Scene::Project(ReactHandleAt() + Vec3{ 0.0, 0.0, 0.8 }, hx, hy)) {
						const bool active = g_hold == Hold::ReactCradle || g_hold == Hold::ReactPour;
						const bool hover = !active && g_hold == Hold::None && NearScreen(ReactHandleAt(), mx, my, 2.2, 36.0f);
						if (active || hover) {
							const std::string lbl = ss == hb::StabStep::PourBack
								? std::string(Tr("REACTION FLASK"))
								: fmt::format("{} ({:.0f}%)", Tr("ICE BATH"), g_flask->StabDepth() * 100.0);
							const float tw = Measure(F.tiny, lbl, 0.08f);
							Shadow(dl, ImVec2(hx - tw * 0.5f - S(10), hy - S(28)), ImVec2(hx + tw * 0.5f + S(10), hy - S(6)), S(8), 0.6f);
							TextC(dl, F.tiny, hx, hy - S(25), active ? kGold : kWhite, lbl, 0.08f, 0.85f);
						} else {
							dl->AddCircle(ImVec2(hx, hy + S(10)), S(7.5f), IM_COL32(130, 215, 255, 180), 20, 1.5f * g_ui);
						}
					}
				}
				// Marcador da pipeta catalisadora durante o equilíbrio
				if (ss == hb::StabStep::Balance && P.dropper >= 0) {
					float dx = 0.0f, dy = 0.0f;
					if (Scene::Project(DropperMidAt() + Vec3{ 0.0, 0.0, 1.0 }, dx, dy)) {
						const bool active = g_hold == Hold::Dropper;
						const bool hover = !active && g_hold == Hold::None && NearScreen(DropperMidAt(), mx, my, 2.6, 34.0f);
						if (active || hover) {
							const std::string lbl = Tr("CATALYST");
							const float tw = Measure(F.tiny, lbl, 0.08f);
							Shadow(dl, ImVec2(dx - tw * 0.5f - S(10), dy - S(28)), ImVec2(dx + tw * 0.5f + S(10), dy - S(6)), S(8), 0.6f);
							TextC(dl, F.tiny, dx, dy - S(25), active ? kGold : kWhite, lbl, 0.08f, 0.85f);
						} else {
							dl->AddCircle(ImVec2(dx, dy + S(10)), S(7.0f), IM_COL32(120, 235, 255, 165), 20, 1.4f * g_ui);
						}
					}
				}
				return;
			}

			// ---- HUD da Estação de Purificar (Torre de Filtragem + Carvão Ativado + Torneira)
			if (g_flask->Stage() == hb::RefineStage::Purify && P.filterTower >= 0) {
				const auto ps = g_flask->PurifyStepState();
				// Marcador da colherinha / tigela de carvão ao montar o filtro
				if (ps == hb::PurifyStep::BuildFilter) {
					float bx = 0.0f, by = 0.0f;
					if (Scene::Project(FilterMediaBowlAt() + Vec3{ 0.0, 0.0, 1.4 }, bx, by)) {
						const bool hover = g_hold == Hold::BrassScoop || (g_hold == Hold::None && NearScreen(FilterMediaBowlAt() + Vec3{ 0, 0, 0.8 }, mx, my, 2.5, 36.0f));
						if (hover) {
							const std::string lbl = Tr("ACTIVATED CHARCOAL");
							const float tw = Measure(F.tiny, lbl, 0.08f);
							Shadow(dl, ImVec2(bx - tw * 0.5f - S(10), by - S(28)), ImVec2(bx + tw * 0.5f + S(10), by - S(6)), S(8), 0.6f);
							TextC(dl, F.tiny, bx, by - S(25), kGold, lbl, 0.08f, 0.85f);
						} else {
							dl->AddCircle(ImVec2(bx, by + S(10)), S(7.5f), Alpha(kGold, 0.65f), 20, 1.5f * g_ui);
						}
					}
				}
				// Marcador da torneira fina de latão durante a filtragem
				if (ps == hb::PurifyStep::FilterRun) {
					float vx = 0.0f, vy = 0.0f;
					if (Scene::Project(FilterValveAt() + Vec3{ 0.0, 0.0, 0.8 }, vx, vy)) {
						const bool active = g_hold == Hold::FilterValve;
						const bool hover = !active && g_hold == Hold::None && NearScreen(FilterValveAt(), mx, my, 1.4, 30.0f);
						if (active || hover) {
							const std::string lbl = fmt::format("{} ({}/{})", Tr("VALVE"), g_flask->FilterValve(), hb::Flask::kValveNotches - 1);
							const float tw = Measure(F.tiny, lbl, 0.08f);
							Shadow(dl, ImVec2(vx - tw * 0.5f - S(10), vy - S(28)), ImVec2(vx + tw * 0.5f + S(10), vy - S(6)), S(8), 0.6f);
							TextC(dl, F.tiny, vx, vy - S(25), active ? kGold : kWhite, lbl, 0.08f, 0.85f);
						} else {
							dl->AddCircle(ImVec2(vx, vy + S(10)), S(7.5f), Alpha(kGold, 0.7f), 20, 1.5f * g_ui);
						}
					}
					// Aviso de entupimento acima do funil de vidro
					if (g_flask->FilterClog() >= 0.40) {
						float fx = 0.0f, fy = 0.0f;
						if (Scene::Project(FilterFunnelTopAt() + Vec3{ 0.0, 0.0, 2.2 }, fx, fy)) {
							const std::string warn = Tr("FILTER CLOGGING — CLICK FUNNEL!");
							const float tw = Measure(F.tiny, warn, 0.08f);
							fx = Clamp(fx, tw * 0.5f + S(20), W - tw * 0.5f - S(20));
							fy = Clamp(fy, S(115), H - S(140));
							const float pulse = 0.72f + 0.28f * static_cast<float>(std::sin(g_clock * 7.0));
							Shadow(dl, ImVec2(fx - tw * 0.5f - S(12), fy - S(8)), ImVec2(fx + tw * 0.5f + S(12), fy + F.tiny->FontSize + S(8)), S(8), 0.68f);
							TextC(dl, F.tiny, fx, fy, Alpha(IM_COL32(255, 190, 95, 255), pulse), warn, 0.08f, 0.88f);
						}
					}
				}
				return;
			}

			// ---- HUD da Estação de Concentração (rosca da lamparina e barra de agitação)
			if (g_flask->Stage() != hb::RefineStage::Concentrate || P.evapDish < 0) {
				return;
			}

			// Etiqueta / anel da rosca da lamparina
			{
				float kx = 0.0f, ky = 0.0f;
				if (Scene::Project(LampKnobAt() + Vec3{ 0.0, 0.0, 0.8 }, kx, ky)) {
					const bool active = g_hold == Hold::LampKnob;
					const bool hover = !active && g_hold == Hold::None && NearScreen(LampKnobAt(), mx, my, 1.1, 28.0f);
					if (active || hover) {
						const std::string lbl = fmt::format("{} ({}/{})", Tr("SPIRIT LAMP"), g_flask->LampNotch(), hb::Flask::kLampNotches - 1);
						const float tw = Measure(F.tiny, lbl, 0.08f);
						Shadow(dl, ImVec2(kx - tw * 0.5f - S(10), ky - S(28)), ImVec2(kx + tw * 0.5f + S(10), ky - S(6)), S(8), 0.6f);
						TextC(dl, F.tiny, kx, ky - S(25), active ? kGold : kWhite, lbl, 0.08f, 0.85f);
					} else if (g_flask->ConcentrateStep() == hb::ConcStep::ReduceAndStir) {
						dl->AddCircle(ImVec2(kx, ky + S(10)), S(7.5f), Alpha(kGold, 0.65f), 20, 1.5f * g_ui);
					}
				}
			}

			// Barra de agitação (apenas durante ReduceAndStir quando a lamparina está acesa ou mexendo)
			if (g_flask->ConcentrateStep() == hb::ConcStep::ReduceAndStir && (g_flask->LampLit() || g_hold == Hold::StirRod)) {
				float sx = 0.0f, sy = 0.0f;
				if (Scene::Project(EvapRestAt() + Vec3{ 0.0, 0.0, L::kEvapRim + 4.8 }, sx, sy)) {
					const float w = S(196), h = S(11);
					sx = Clamp(sx, w * 0.5f + S(20), W - w * 0.5f - S(20));
					sy = Clamp(sy, S(120), H - S(140));
					const float x0 = sx - w * 0.5f, x1 = sx + w * 0.5f, y0 = sy, y1 = sy + h;
					constexpr double kMaxSpd = 38.0;
					auto X = [&](double v) { return x0 + static_cast<float>(Clamp(v / kMaxSpd, 0.0, 1.0)) * w; };

					Shadow(dl, ImVec2(x0 - S(12), y0 - S(30)), ImVec2(x1 + S(12), y1 + S(10)), S(10), 0.55f);
					dl->AddRectFilled(ImVec2(x0, y0), ImVec2(X(g_flask->StirLo()), y1), IM_COL32(195, 70, 50, 225));
					dl->AddRectFilled(ImVec2(X(g_flask->StirLo()), y0), ImVec2(X(g_flask->StirHi()), y1), IM_COL32(76, 178, 98, 235));
					dl->AddRectFilled(ImVec2(X(g_flask->StirHi()), y0), ImVec2(x1, y1), IM_COL32(215, 175, 65, 225));
					dl->AddRect(ImVec2(x0, y0), ImVec2(x1, y1), Alpha(kWhite, 0.75f), 0.0f, 0, 1.2f * g_ui);

					const float cx = X(g_flask->StirSpeed());
					dl->AddRectFilled(ImVec2(cx - S(1.8f), y0 - S(4)), ImVec2(cx + S(1.8f), y1 + S(4)), kWhite);

					const double spd = g_flask->StirSpeed();
					std::string lbl;
					ImU32 col = kWhite;
					if (spd < g_flask->StirLo()) {
						lbl = Tr("STIR: TOO SLOW");
						col = IM_COL32(255, 130, 105, 255);
					} else if (spd > g_flask->StirHi()) {
						lbl = Tr("STIR: TOO FAST");
						col = IM_COL32(245, 215, 110, 255);
					} else {
						lbl = fmt::format("{} ({:.0f}%)", Tr("STIR: STEADY"), g_flask->ConcentrateProgress() * 100.0);
						col = IM_COL32(140, 240, 165, 255);
					}
					TextC(dl, F.tiny, sx, y0 - S(22), col, lbl, 0.08f, 0.85f);
				}
			}
		}

		// Light the coals with a fire spell, when you know one: under the flask's gauge
		void FireButton(float W, float H)
		{
			if (!g_fireSpell || g_phase != Phase::Brewing || g_brazier.Lit() || g_brazier.Coals() == 0 || g_hold != Hold::None) {
				return;
			}
			(void)W;
			Vec3 at = CoalTopAt() + Vec3{ 0, -L::kPanR - 4.0, 0 };
			float sx = 0, sy = 0;
			if (!Scene::Project(at, sx, sy)) {
				return;
			}
			sy = (std::min)(sy, H - S(140));
			BeginArea("##fire", ImVec2(sx - S(150), sy - S(27)), ImVec2(S(300), S(54)));
			if (MenuButton("fire", TrF("Cast {} ({:.0f})", g_fireSpell->GetName(), g_fireCost).c_str(), sx, sy - S(19))) {
				Post(Act::CastFire);
			}
			ImGui::End();
		}

		void StopperButton(float W, float H)
		{
			if (!CanStopper()) {
				return;
			}
			BeginArea("##stopper", ImVec2(W * 0.5f - S(180), H - S(84)), ImVec2(S(360), S(54)));
			if (MenuButton("stopper", Tr("Stopper the vial"), W * 0.5f, H - S(76))) {
				Post(Act::Stopper);
			}
			ImGui::End();
		}

		void KeyBar(float W, float H)
		{
			struct Key
			{
				const char* key;
				const char* label;
				Act         act;
			};
			const bool brewing = g_phase == Phase::Brewing;
			const bool pad = Overlay::UsingPad();
			const Key  keys[3] = { { pad ? Pad().x : "H", N_("How to brew"), Act::Help }, { pad ? Pad().back : "M", g_soundBox ? N_("Close sound") : Audio::Muted() ? N_("Sound (muted)") : N_("Sound"), Act::Mute },
				 { pad ? Pad().y : "Tab", brewing ? N_("Stop brewing") : g_phase == Phase::Ask ? N_("Quick Brew") : N_("Done"), brewing ? Act::Abandon : g_phase == Phase::Ask ? Act::Quick : Act::Done } };
			float widths[3]{}, total = 0;
			for (int k = 0; k < 3; ++k) {
				widths[k] = (std::max)(S(26), Measure(F.sansSemi, keys[k].key, 0.04f) + S(10)) + S(9) + Measure(F.sans, Upper(Tr(keys[k].label)), 0.14f);
				total += widths[k];
			}
			total += S(26) * 2;
			const float bottom = H - S(22), h = S(24);
			float       x = 0.0f;
			if (g_aetheriusActive) {
				// Ancora no canto inferior esquerdo para não colidir com os ícones de sobrevivência/toxicidade à direita
				const float  left = S(30);
				const float  areaW = left + total + S(120);
				const ImVec2 area(0.0f, bottom - h - S(26));
				BeginArea("##keys", area, ImVec2(areaW, H - area.y));
				auto* dl = ImGui::GetWindowDrawList();
				dl->AddRectFilled(area, ImVec2(areaW * 0.7f, H), IM_COL32(0, 0, 0, 158));
				dl->AddRectFilledMultiColor(ImVec2(areaW * 0.7f, area.y), ImVec2(areaW, H), IM_COL32(0, 0, 0, 158), IM_COL32(0, 0, 0, 0), IM_COL32(0, 0, 0, 0), IM_COL32(0, 0, 0, 158));
				x = left;
			} else {
				const float  right = W - S(30);
				const ImVec2 area(right - total - S(120), bottom - h - S(26));
				BeginArea("##keys", area, ImVec2(W - area.x, H - area.y));
				auto* dl = ImGui::GetWindowDrawList();
				dl->AddRectFilledMultiColor(area, ImVec2(area.x + (W - area.x) * 0.3f, H), IM_COL32(0, 0, 0, 0), IM_COL32(0, 0, 0, 158), IM_COL32(0, 0, 0, 158), IM_COL32(0, 0, 0, 0));
				dl->AddRectFilled(ImVec2(area.x + (W - area.x) * 0.3f, area.y), ImVec2(W, H), IM_COL32(0, 0, 0, 158));
				x = right - total;
			}
			auto* dl = ImGui::GetWindowDrawList();
			for (int k = 0; k < 3; ++k) {
				bool hov = false;
				ImGui::PushID(k);
				if (Clicked("key", ImVec2(x, bottom - h - S(2)), ImVec2(x + widths[k], bottom + S(2)), &hov)) {
					Post(keys[k].act);
				}
				ImGui::PopID();
				const ImU32  col = hov ? kWhite : kGrey;
				const float  kw = (std::max)(S(26), Measure(F.sansSemi, keys[k].key, 0.04f) + S(10));
				const ImVec2 ka(x, bottom - h), kb(x + kw, bottom);
				dl->AddRectFilled(ka, kb, IM_COL32(0, 0, 0, 90), S(4));
				dl->AddRect(ka, kb, col, S(4), 0, 1.5f * g_ui);
				TextC(dl, F.sansSemi, x + kw * 0.5f + S(0.5f), ka.y + (h - F.sansSemi->FontSize) * 0.5f, col, keys[k].key, 0.04f);
				Text(dl, F.sans, ImVec2(kb.x + S(9), ka.y + (h - F.sans->FontSize) * 0.5f), col, Upper(Tr(keys[k].label)), 0.14f, 0.7f);
				x += widths[k] + S(26);
			}
			ImGui::End();
		}

		void ToastLine(float W, float H)
		{
			const double age = g_clock - g_toastAt;
			if (g_toast.empty() || age > 3.0) {
				return;
			}
			const float a = static_cast<float>(Clamp((3.0 - age) / 0.5, 0.0, 1.0));
			const auto  msg = PadWords(g_toast);
			auto*       dl = ImGui::GetForegroundDrawList();
			const float y = H * 0.15f;
			const float tw = Measure(F.toastLong, msg, 0.03f);
			Shadow(dl, ImVec2(W * 0.5f - tw * 0.5f - S(28), y - S(10)), ImVec2(W * 0.5f + tw * 0.5f + S(28), y + F.toastLong->FontSize + S(10)), S(12), 0.65f * a);
			TextC(dl, F.toastLong, W * 0.5f, y, Alpha(kWhite, a), msg, 0.03f, 0.9f * a);
		}

		void ConfirmBox(float W, float H)
		{
			const float  w = S(560), h = S(170);
			const ImVec2 a(W * 0.5f - w * 0.5f, H * 0.5f - h * 0.5f), b(a.x + w, a.y + h);
			BeginArea("##confirm", a, ImVec2(w, h));
			auto* dl = ImGui::GetWindowDrawList();
			MsgBox(dl, a, b);
			TextC(dl, F.sans, W * 0.5f, a.y + S(34), kWhite, TrF("Stop brewing? You keep the game's own {}.", g_brew.name), 0.02f);
			switch (MenuButtons("confirm", { { Tr("Stop"), false }, { Tr("Keep brewing"), false } }, W * 0.5f, a.y + S(100))) {
			case 0:
				Post(Act::AbandonYes);
				break;
			case 1:
				Post(Act::AbandonNo);
				break;
			default:
				break;
			}
			ImGui::End();
		}

		// M: the sounds, each with a slider (0 off, 1 as it comes, 2 twice as loud), and all of them off at once; kept in
		// Hearthbrew.ini when it's closed (as Hearthcooking's)
		void SoundBox(float W, float H)
		{
			auto& v = Config::Edit();
			struct Row
			{
				std::string label;
				float*      value;
			};
			std::vector<Row> rows;
			rows.push_back({ Tr("All the lab's sounds"), &v.volume });
			rows.push_back({ Tr("Fire, simmer and boil"), &v.ambience });
			rows.push_back({ Tr("Menu clicks"), &v.effectsVolume });
			for (std::size_t k = 0; k < std::size(Config::kSoundNames); ++k) {
				if (!v.soundLevels.count(Config::kSoundNames[k])) {
					v.soundLevels[Config::kSoundNames[k]] = Config::Values::kSoundDefault;
				}
				rows.push_back({ Tr(Config::kSoundLabels[k]), &v.soundLevels[Config::kSoundNames[k]] });
			}
			const float rowH = (std::min)(S(28), (H - S(220)) / static_cast<float>(rows.size() + 1));
			const float w = S(600), h = S(130) + rowH * (rows.size() + 1), x = W * 0.5f - w * 0.5f, y = (std::max)(S(30), H * 0.5f - h * 0.5f);
			BeginArea("##sound", ImVec2(x, y), ImVec2(w, h));
			auto* dl = ImGui::GetWindowDrawList();
			MsgBox(dl, ImVec2(x, y), ImVec2(x + w, y + h));
			TextC(dl, F.menu, W * 0.5f, y + S(22), kWhite, Tr("SOUND"), 0.26f);
			float yy = y + S(66);
			{
				bool       hov = false;
				const bool muted = Audio::Muted();
				if (Clicked("mute", ImVec2(x + S(32), yy), ImVec2(x + w - S(32), yy + rowH), &hov)) {
					Audio::SetMuted(!muted);
				}
				Text(dl, F.sans, ImVec2(x + S(32), yy + (rowH - F.sans->FontSize) * 0.5f), hov ? kWhite : kGrey,
					muted ? (Overlay::UsingPad() ? TrF("Muted: press {} here to hear it again", Pad().a) : std::string(Tr("Muted: click to hear it again"))) : std::string(Tr("Mute everything")), 0.0f, 0.7f);
				yy += rowH + S(6);
			}
			const float bx0 = x + S(320), bx1 = x + w - S(84);
			for (std::size_t r = 0; r < rows.size(); ++r) {
				ImGui::PushID(static_cast<int>(r));
				const float cy = yy + rowH * 0.5f;
				Text(dl, F.sans, ImVec2(x + S(32), yy + (rowH - F.sans->FontSize) * 0.5f), r < 3 ? kWhite : kGrey, rows[r].label, 0.0f, 0.7f);
				ImGui::SetCursorScreenPos(ImVec2(bx0 - S(8), yy));
				ImGui::InvisibleButton("bar", ImVec2(bx1 - bx0 + S(16), rowH));
				const bool hov = ImGui::IsItemHovered(), act = ImGui::IsItemActive();
				if (act) {
					const float f = std::clamp((ImGui::GetIO().MousePos.x - bx0) / (bx1 - bx0), 0.0f, 1.0f);
					float       val = f * 2.0f;
					if (std::abs(val - 1.0f) < 0.04f) {
						val = 1.0f;  // (it catches at "as it comes")
					}
					*rows[r].value = val;
				}
				const float f = std::clamp(*rows[r].value / 2.0f, 0.0f, 1.0f);
				dl->AddRectFilled(ImVec2(bx0, cy - S(2)), ImVec2(bx1, cy + S(2)), IM_COL32(255, 255, 255, 40), S(2));
				dl->AddRectFilled(ImVec2(bx0, cy - S(2)), ImVec2(bx0 + (bx1 - bx0) * f, cy + S(2)), hov || act ? kGold : kGrey, S(2));
				dl->AddLine(ImVec2((bx0 + bx1) * 0.5f, cy - S(6)), ImVec2((bx0 + bx1) * 0.5f, cy + S(6)), IM_COL32(255, 255, 255, 60), 1.0f * g_ui);  // (1: as it comes)
				dl->AddCircleFilled(ImVec2(bx0 + (bx1 - bx0) * f, cy), S(act ? 8 : 7), hov || act ? kWhite : kGrey);
				Text(dl, F.sans, ImVec2(bx1 + S(14), yy + (rowH - F.sans->FontSize) * 0.5f), kGrey, fmt::format("{:.0f}%", *rows[r].value * 100.0f), 0.0f, 0.7f);
				ImGui::PopID();
				yy += rowH;
			}
			TextC(dl, F.sans, W * 0.5f, y + h - S(34), kDim, Overlay::UsingPad() ? TrF("{} or {} to close", Pad().back, Pad().b) : std::string(Tr("M or Esc to close")), 0.1f);
			ImGui::End();
		}

		void HelpBox(float W)
		{
			static const char* kText[] = {
				N_("Grind: drag an ingredient into the mortar, hold the pestle and grind in circles. Petals and leaves want a coarse grind, caps and flesh medium, roots, bone, scales and crystals fine. Past it the powder turns to paste."),
				N_("Chop: mushrooms, hearts, flesh, ears and tails are chopped, not ground: drag one onto the cutting board; the knife follows the mouse over it, and each click brings it down for a cut. Pick the board up by its left end and hold its right end over the stone mortar to slide the pieces in, mash the pieces to a smooth paste with its pestle, and scrape the paste into a dish."),
				N_("Eggs, oils, blood, venom and the like need no grinding, nor do dusts and salts: drag them straight onto a dish."),
				N_("Berries and grapes are juiced: drag them into the green mortar, crush them with its own pestle, and tip the juice into a dish."),
				N_("Tip it out: drag the mortar by its rim over an empty dish and let go."),
				N_("Heat: drag lumps of charcoal onto the grate on top of the burner (under the flask) and light them, with the taper (its tip in the candle's flame, then over the coals). Slide the brass air vent on the burner's pot open for more heat, shut for less; pump the bellows for a quick flare (the air comes up through the grate). The coals burn down: add more as it goes. Read the water: small bubbles are a simmer, a roil is a boil."),
				N_("Measure: carry a dish over the flask's neck to pour. About two thirds of a dish is one dose. Hardest first, each once the last has gone into the water. Not into cold water."),
				N_("Steep: keep it at a simmer while its colour deepens."),
				N_("Distil: drag the stopper lying on the base up to the flask's mouth to seal it, and bring up the heat. The first drops are cloudy, then clear, then cloudy again: slide the vial under the spout for the clear part only. Too much flame muddies it."),
				N_("Stopper the vial when you're done: carry the cork beside it to the vial's mouth (or use the button). The potion is named for how well it went: Failed, Apprentice, Adept, Expert or Master."),
			};
			const float              w = S(600);
			float                    h = S(70);
			std::vector<std::string> text;
			for (const char* p : kText) {
				text.push_back(PadWords(Tr(p)));  // (with a controller: its buttons named)
			}
			if (Overlay::UsingPad()) {
				text.push_back(TrF("Controller: left stick moves the pointer (right stick finely); {} picks up and holds, {} puts back; {} pumps the bellows; {} is Brew by Hand and Done; {} stops brewing.",
					Pad().a, Pad().lt, Pad().lb, Pad().rb, Pad().y));
			}
			for (const auto& p : text) {
				h += F.book->CalcTextSizeA(F.book->FontSize, FLT_MAX, w - S(70), p.c_str()).y + S(10);
			}
			const ImVec2 pos(W - w - S(30), S(30));
			BeginArea("##help", pos, ImVec2(w, h));
			auto* dl = ImGui::GetWindowDrawList();
			Sheet(dl, pos, ImVec2(w, h), 1);
			float y = pos.y + S(22);
			TextC(dl, F.bookSC, pos.x + w * 0.5f, y, kInk, Tr("How to brew"));
			y += S(44);
			for (const auto& p : text) {
				y += Para(dl, F.book, pos.x + S(35), y, w - S(70), kInk, p.c_str()) + S(10);
			}
			ImGui::End();
		}

		std::string Advice(const hb::Line& a_l)
		{
			const std::string l = a_l.label;
			if (l == "The grind") {
				return Tr("Each ingredient wants its own grind (the meter by the mortar shows it): petals coarse, roots and bone fine. Stop in the green.");
			}
			if (l == "The measure (unused)") {
				return Tr("About two thirds of a dish is one dose: not a pinch, not the lot.");
			}
			if (l == "The paste") {
				return Tr("Chop it small, then mash it in the paste mortar till the meter's in the green: smooth, but not worked to slurry.");
			}
			if (l == "The heat") {
				return Tr("Keep it at a simmer while it steeps: small bubbles, never a rolling boil.");
			}
			if (l == "The steep") {
				return Tr("Give it time at a simmer before you seat the head and distil.");
			}
			if (l == "The distillate") {
				return Tr("Only the clear drops: let the cloudy first ones fall in the slop dish, and pull the vial away when it clouds again. Not too much heat.");
			}
			if (l == "Stabilization") {
				return Tr("Dip and lift the reaction flask in the ice bath and drip catalyst with the pipette to stay in the green zone.");
			}
			if (l == "Concentration") {
				return Tr("Prepare the extra reagent well, reduce in the copper crucible in the amber zone, and stir smoothly with the glass rod.");
			}
			if (l == "Purification") {
				return Tr("Build the activated charcoal bed, keep the brass valve in the slow pure band, and gently tap the funnel if it clogs.");
			}
			if (l == "Dry powders") {
				return Tr("Grind the Crimson Nirnroot fine and pour full doses of all 3 dry powders into the lunar tray without water.");
			}
			if (l == "Prism resonance") {
				return Tr("Slide all 3 drifting lunar prisms into their narrow harmonic bands while venting vapor pressure.");
			}
			if (l == "Dual fusion") {
				return Tr("Balance the left Crimson and right Lunar valves to hold the bar in the central psychedelic magenta zone.");
			}
			if (l == "Eclipse pulses") {
				return Tr("Click the crystal dome strictly inside the golden Eclipse window for all 3 lunar pulses without missing.");
			}
			if (l == "Centrifuge") {
				return Tr("Spin the Centrifuge crank smoothly inside the green RPM band, then pull the brake lever gently so the ash stays separated.");
			}
			if (l == "Vacuum seal") {
				return Tr("Pump the Vacuum Pump handle rhythmically inside the violet Pure Vacuum band without letting air leak in or imploding the crystal.");
			}
			if (l == "Vapor pressure") {
				return Tr("Click the brass relief valve whenever chamber vapor pressure rises into the red zone.");
			}
			if (l == "Lunar sublimation") {
				return Tr("Keep the 3 prisms aligned until 100% resonance so the psychedelic vapor condenses into the Crystallized Flask.");
			}
			return {};
		}

		void DrawResult(float W, float H)
		{
			auto* bg = ImGui::GetBackgroundDrawList();
			Vignette(bg, W, H);
			const double t = g_clock - g_servedAt;
			const float  a = static_cast<float>(Clamp(t / 0.6, 0.0, 1.0));
			const auto   rank = g_result.rank;
			const bool   incompat = g_aetheriusActive && g_aetheriusSession.incompatible;
			const ImU32  col = incompat ? IM_COL32(205, 155, 135, 255) :
			                   rank == hb::Rank::Master ? kGold : rank == hb::Rank::Failed ? IM_COL32(190, 150, 140, 255) : kWhite;
			const auto   title = incompat ? Upper(Tr("No reaction")) : Upper(Tr(hb::RankName(rank)));
			const float  ty = S(70);
			if (!incompat && rank == hb::Rank::Master) {
				Glow(bg, F.title, ImVec2(W * 0.5f - Measure(F.title, title, 0.12f) * 0.5f, ty), Alpha(kGold, 0.08f * a), title, 0.12f, S(8));
			}
			TextC(bg, F.title, W * 0.5f, ty, Alpha(col, a), title, 0.12f, 0.9f * a);
			DiamondRule(bg, W * 0.5f, ty + F.title->FontSize + S(12), S(520));
			TextC(bg, F.menu, W * 0.5f, ty + F.title->FontSize + S(26), Alpha(kGrey, a), Upper(g_givenName), 0.2f, 0.8f);
			{
				if (g_aetheriusActive) {
					std::string s;
					ImU32       scol = kWhite;
					if (incompat) {
						s = Tr("Incompatible ingredients: nothing useful formed — turned into Alchemical Dregs (materials consumed)");
						scol = IM_COL32(235, 165, 145, 255);
					} else if (rank == hb::Rank::Failed) {
						s = Tr("Brew failed: turned into Alchemical Dregs (materials consumed)");
						scol = IM_COL32(230, 150, 140, 255);
					} else if (rank == hb::Rank::Master) {
						s = Tr("Alchemical Mastery: -10% potion toxicity");
						scol = kGold;
					} else {
						s = Tr("Standard brew: no bonus or penalty");
					}
					TextC(bg, F.sans, W * 0.5f, ty + F.title->FontSize + S(64), Alpha(scol, a), s, 0.05f, 0.8f);
				} else {
					const double b = g_result.bonus;
					const auto   s = std::abs(b) < 0.0005 ? std::string(Tr("As strong as the game's own")) : TrF("{}{:.0f}% strength, duration and worth", b > 0 ? "+" : "-", std::abs(b) * 100.0);
					TextC(bg, F.sans, W * 0.5f, ty + F.title->FontSize + S(64), Alpha(b < 0 ? IM_COL32(230, 170, 150, 255) : kWhite, a), s, 0.05f, 0.8f);
					if (g_unranked) {
						TextC(bg, F.sans, W * 0.5f, ty + F.title->FontSize + S(94), Alpha(IM_COL32(230, 170, 150, 255), a),
							Potions::EspLoaded() ? Tr("It couldn't be made: you keep the game's own potion (see Hearthbrew.log)") :
							                       Tr("Hearthbrew.esp isn't enabled: you keep the game's own potion. Enable it in your load order."),
							0.03f, 0.8f);
					}
				}
			}
			std::vector<std::pair<double, std::string>> tips;
			for (int i = 0; i < g_result.count; ++i) {
				if (g_result.lines[i].score < 0.8) {
					if (auto adv = Advice(g_result.lines[i]); !adv.empty()) {
						tips.emplace_back(g_result.lines[i].score, std::move(adv));
					}
				}
			}
			std::sort(tips.begin(), tips.end(), [](const auto& x, const auto& y) { return x.first < y.first; });
			if (tips.size() > 2) {
				tips.resize(2);
			}
			const float w = S(470), rowH = S(30);
			float       tipsH = 0.0f;
			for (const auto& tp : tips) {
				tipsH += F.hand->CalcTextSizeA(F.hand->FontSize, FLT_MAX, w - S(60), PadWords(tp.second).c_str()).y + S(6);
			}
			const float  h = S(30) + S(40) + rowH * static_cast<float>(g_result.count) + (tips.empty() ? 0.0f : S(44) + tipsH) + S(28);
			const ImVec2 pos(W - w - S(40), H * 0.5f - h * 0.5f);
			BeginArea("##verdict", pos, ImVec2(w, h));
			auto* dl = ImGui::GetWindowDrawList();
			Sheet(dl, pos, ImVec2(w, h), 1);
			float y = pos.y + S(24);
			TextC(dl, F.bookSC, pos.x + w * 0.5f, y, kInk, Tr("How it went"));
			y += S(42);
			for (int i = 0; i < g_result.count; ++i) {
				const auto& l = g_result.lines[i];
				const ImU32 c = l.score >= 0.8 ? kGreenInk : l.score >= 0.5 ? kInk : kRubric;
				const char* mark = l.score >= 0.8 ? "+" : l.score >= 0.5 ? "~" : "-";
				TextC(dl, F.bookSC, pos.x + S(26), y - S(1), c, mark);
				Text(dl, F.bookSCsm, ImVec2(pos.x + S(44), y + S(4)), kRubric, Tr(l.label), 0.04f);
				Text(dl, F.hand, ImVec2(pos.x + w - S(30) - Measure(F.hand, Tr(l.verdict), 0), y), c, Tr(l.verdict));
				y += rowH;
			}
			if (!tips.empty()) {
				y += S(10);
				dl->AddLine(ImVec2(pos.x + S(30), y), ImVec2(pos.x + w - S(30), y), Alpha(kInkSoft, 0.35f), 1.0f * g_ui);
				y += S(10);
				Text(dl, F.bookSCsm, ImVec2(pos.x + S(30), y + S(2)), kRubric, Tr("Next time"), 0.04f);
				y += S(24);
				for (const auto& tp : tips) {
					y += Para(dl, F.hand, pos.x + S(30), y, w - S(60), kInkSoft, PadWords(tp.second)) + S(6);
				}
			}
			ImGui::End();
			BeginArea("##done", ImVec2(W * 0.5f - S(160), H - S(90)), ImVec2(S(320), S(60)));
			if (MenuButton("done", Tr("Done"), W * 0.5f, H - S(80))) {
				Post(Act::Done);
			}
			ImGui::End();
		}

		void DebugMarks()
		{
			if (!Config::Get().debugOverlay || g_phase != Phase::Brewing) {
				return;
			}
			auto* dl = ImGui::GetForegroundDrawList();
			auto  mark = [&](const Vec3& a_p, double a_r, ImU32 a_c) {
				float sx = 0, sy = 0;
				if (Scene::Project(a_p, sx, sy)) {
					dl->AddCircle(ImVec2(sx, sy), (std::max)(S(12), static_cast<float>(a_r) * Scene::PixelsPerUnit(a_p)), a_c, 24, 1.5f);
				}
			};
			mark(HandleAt(), 1.1, IM_COL32(255, 200, 80, 200));
			mark(BellowsBodyAt(), 2.0, IM_COL32(255, 160, 80, 200));
			mark(TaperRestTip() - Vec3{ 2.4, 0.7, 0 }, 2.6, IM_COL32(255, 240, 160, 200));
			mark(CoalsAt() + Vec3{ 0, 0, 1.0 }, L::kDishR + 0.6, IM_COL32(160, 160, 160, 200));
			mark(g_vialAt + Vec3{ 0, 0, L::kVialH * 0.5 }, 1.8, IM_COL32(120, 200, 255, 200));
			mark(HeadAt(), 2.4, IM_COL32(255, 140, 80, 200));
			mark(PestleTop(), 1.4, IM_COL32(200, 200, 200, 200));
			mark(MouthAt() + Vec3{ 0, 0, 1.0 }, 3.2, IM_COL32(120, 255, 120, 200));
			mark(MortarAt() + Vec3{ 0, 0, L::kMortarRim * 0.6 }, L::kMortarR + 0.5, IM_COL32(200, 200, 200, 120));
			for (int k = 0; k < static_cast<int>(P.dishes.size()); ++k) {
				mark(DishAt(k) + Vec3{ 0, 0, 0.8 }, L::kDishR + 0.8, IM_COL32(220, 180, 120, 160));
			}
			for (int i = 0; i < static_cast<int>(g_ings.size()); ++i) {
				mark(RackAt(i) + Vec3{ 0, 0, 1.0 }, 2.6, IM_COL32(160, 220, 160, 160));
			}
		}

		class MenuWatch final : public RE::BSTEventSink<RE::MenuOpenCloseEvent>
		{
		public:
			RE::BSEventNotifyControl ProcessEvent(const RE::MenuOpenCloseEvent* a_e, RE::BSTEventSource<RE::MenuOpenCloseEvent>*) override
			{
				if (a_e && !a_e->opening && std::string_view(a_e->menuName.c_str()) == RE::CraftingMenu::MENU_NAME) {
					SKSE::GetTaskInterface()->AddTask([] {
						std::lock_guard lk(g_mtx);
						if (Scene::IsOpen() && !g_aetheriusActive) {
							CloseLab();  // the lab went away under us
						}
					});
				}
				return RE::BSEventNotifyControl::kContinue;
			}
		};
	}

	void StartAetheriusSession(const AetheriusBridge::Session& a_session)
	{
		std::lock_guard lk(g_mtx);
		if (!Config::Get().enabled) {
			hb::Result empty{};
			AetheriusBridge::SendResult(a_session, false, true, empty, 0, "hearthbrew_disabled");
			return;
		}
		if (Scene::IsOpen()) {
			EmitAetheriusCancel("replaced_by_new_session");
			CloseLab();
		}

		Potions::Brew brew;
		brew.potion = nullptr;
		brew.name   = a_session.productName.empty() ? "Poção Alquímica" : a_session.productName;
		brew.poison = a_session.poison;
		{
			// Cor real da poção/veneno sendo produzido conforme o efeito principal (PT-BR e EN)
			auto foldAscii = [](const std::string& a_s) {
				std::string out;
				out.reserve(a_s.size());
				for (std::size_t idx = 0; idx < a_s.size(); ++idx) {
					const unsigned char c = static_cast<unsigned char>(a_s[idx]);
					if (c == 0xC3 && idx + 1 < a_s.size()) {
						const unsigned char n = static_cast<unsigned char>(a_s[++idx]);
						switch (n) {
						case 0x80: case 0x81: case 0x82: case 0x83: case 0x84: case 0xA0: case 0xA1: case 0xA2: case 0xA3: case 0xA4: out += 'a'; break;
						case 0x88: case 0x89: case 0x8A: case 0x8B: case 0xA8: case 0xA9: case 0xAA: case 0xAB: out += 'e'; break;
						case 0x8C: case 0x8D: case 0x8E: case 0x8F: case 0xAC: case 0xAD: case 0xAE: case 0xAF: out += 'i'; break;
						case 0x92: case 0x93: case 0x94: case 0x95: case 0x96: case 0xB2: case 0xB3: case 0xB4: case 0xB5: case 0xB6: out += 'o'; break;
						case 0x99: case 0x9A: case 0x9B: case 0x9C: case 0xB9: case 0xBA: case 0xBB: case 0xBC: out += 'u'; break;
						case 0x87: case 0xA7: out += 'c'; break;
						default: break;
						}
					} else {
						out += static_cast<char>(std::tolower(c));
					}
				}
				return out;
			};
			const std::string nm = foldAscii(brew.name);
			auto has = [&](std::initializer_list<const char*> ws) {
				for (const char* w : ws) {
					if (nm.find(w) != std::string::npos) {
						return true;
					}
				}
				return false;
			};
			auto setCol = [&](float r, float g, float b) {
				brew.colour[0] = r; brew.colour[1] = g; brew.colour[2] = b;
			};

			if (a_session.incompatible) {
				setCol(0.58f, 0.48f, 0.32f);  // caldo alquímico neutro âmbar-turvo
			} else if (a_session.poison) {
				if (has({ "paralis", "paraly" })) {
					setCol(0.56f, 0.16f, 0.84f);  // roxo vibrante (Paralisia)
				} else if (has({ "lentid", "slow", "medo", "fear", "frenes", "furia", "frenzy", "demenc" })) {
					setCol(0.44f, 0.20f, 0.68f);  // roxo-índigo
				} else if (has({ "magick", "magia", "mana" })) {
					setCol(0.26f, 0.28f, 0.78f);  // azul-violeta venenoso
				} else if (has({ "vigor", "stamin" })) {
					setCol(0.46f, 0.66f, 0.14f);  // verde-oliva ácido
				} else if (has({ "fogo", "fire" })) {
					setCol(0.86f, 0.34f, 0.10f);  // laranja tóxico
				} else if (has({ "gelo", "frio", "geada", "frost" })) {
					setCol(0.24f, 0.62f, 0.78f);  // ciano frio
				} else if (has({ "raio", "choque", "shock" })) {
					setCol(0.48f, 0.34f, 0.82f);  // violeta elétrico
				} else {
					setCol(0.28f, 0.68f, 0.14f);  // verde venenoso clássico
				}
			} else {
				if (has({ "resist" })) {
					if (has({ "fogo", "fire" })) {
						setCol(0.94f, 0.42f, 0.10f);  // laranja flamejante
					} else if (has({ "gelo", "frio", "geada", "frost", "cold" })) {
						setCol(0.42f, 0.82f, 0.98f);  // azul-gelo cristalino
					} else if (has({ "raio", "choque", "shock", "eletric" })) {
						setCol(0.58f, 0.42f, 0.96f);  // violeta elétrico
					} else {
						setCol(0.18f, 0.72f, 0.70f);  // turquesa (veneno/doença/magia)
					}
				} else if (has({ "curar doenc", "cure disease" })) {
					setCol(0.34f, 0.82f, 0.74f);      // ciano-esverdeado claro
				} else if (has({ "invisib" })) {
					setCol(0.76f, 0.82f, 0.92f);      // prata-lavanda
				} else if (has({ "visao noturna", "night eye" })) {
					setCol(0.48f, 0.32f, 0.80f);      // índigo-roxo
				} else if (has({ "aquatic", "waterbreath", "respir" })) {
					setCol(0.18f, 0.66f, 0.84f);      // azul-água
				} else if (has({ "luz", "light" })) {
					setCol(0.94f, 0.88f, 0.48f);      // branco-dourado luminoso
				} else if (has({ "absor" })) {
					setCol(0.26f, 0.62f, 0.94f);      // azul-ciano arcano
				} else if (has({ "saude", "health", "vida", "cura", "heal" })) {
					setCol(0.84f, 0.14f, 0.12f);      // vermelho rubi (Saúde)
				} else if (has({ "magick", "mana" })) {
					setCol(0.14f, 0.36f, 0.90f);      // azul safira (Mágicka)
				} else if (has({ "vigor", "stamin", "energia" })) {
					setCol(0.18f, 0.74f, 0.22f);      // verde esmeralda (Vigor)
				} else if (has({ "fortalec", "fortify" })) {
					setCol(0.90f, 0.66f, 0.18f);      // dourado / âmbar (Fortalecer)
				} else {
					setCol(0.80f, 0.54f, 0.18f);      // âmbar alquímico padrão
				}
			}
			spdlog::info("[Aetherius] Cor da pocao '{}' (poison={}, incompat={}) -> RGB({:.2f}, {:.2f}, {:.2f})",
				brew.name, brew.poison, a_session.incompatible, brew.colour[0], brew.colour[1], brew.colour[2]);
		}

		auto lookupBound = [](RE::TESDataHandler* a_dh, std::uint32_t a_localFormId, const std::string& a_plugin) -> RE::TESBoundObject* {
			if (!a_dh || a_plugin.empty() || a_localFormId == 0) {
				return nullptr;
			}
			// TESDataHandler::LookupForm<TESBoundObject>() sempre falha (TESBoundObject::FORMTYPE == None);
			// usar LookupForm não-template e converter via As<IngredientItem>() / As<AlchemyItem>() / As<TESBoundObject>()!
			RE::TESForm* raw = a_dh->LookupForm(a_localFormId, a_plugin);
			if (!raw) {
				raw = a_dh->LookupFormRaw(a_localFormId, a_plugin);
			}
			if (!raw) {
				return nullptr;
			}
			if (auto* ing = raw->As<RE::IngredientItem>()) {
				return ing;
			}
			if (auto* alch = raw->As<RE::AlchemyItem>()) {
				return alch;
			}
			return raw->As<RE::TESBoundObject>();
		};

		auto* dh = RE::TESDataHandler::GetSingleton();
		const int maxBase = (a_session.concentrate && a_session.hasReagent) ? (hb::Flask::kMax - 1) : hb::Flask::kMax;
		for (const auto& ref : a_session.ingredients) {
			if (static_cast<int>(brew.ings.size()) >= maxBase) {
				break;
			}
			RE::TESBoundObject* form = lookupBound(dh, ref.localFormId, ref.plugin);
			auto classified = Potions::ClassifyIngredient(form, ref.name);
			spdlog::info("[Aetherius] Ingrediente '{}' ({}|{:06X}) -> form={:08X}, model='{}'",
				classified.name, ref.plugin, ref.localFormId, form ? form->GetFormID() : 0u, classified.model);
			brew.ings.push_back(std::move(classified));
		}

		if (brew.ings.size() < 2) {
			spdlog::warn("[Aetherius] Sessao {} sem ingredientes suficientes ({})", a_session.sessionId, brew.ings.size());
			hb::Result empty{};
			AetheriusBridge::SendResult(a_session, false, true, empty, 0, "missing_ingredients");
			return;
		}

		hb::BrewSpec spec;
		spec.tier        = a_session.tier;
		spec.stabilize   = a_session.stabilize;
		spec.purify      = a_session.purify;
		spec.concentrate = a_session.concentrate;
		spec.psychedelic = (a_session.formulaMode == "psychedelic_moon");
		spec.baseCount   = static_cast<int>(brew.ings.size());
		if (spec.psychedelic) {
			brew.colour[0] = 0.80f; brew.colour[1] = 0.24f; brew.colour[2] = 0.96f;  // magenta-violeta psicodélico
		}

		// Reagente extra de Concentração (revelado no rack somente na etapa pós-poção de Concentração)
		if (a_session.concentrate && a_session.hasReagent && static_cast<int>(brew.ings.size()) < hb::Flask::kMax) {
			RE::TESBoundObject* rForm = lookupBound(dh, a_session.reagent.localFormId, a_session.reagent.plugin);
			auto classified = Potions::ClassifyIngredient(rForm, a_session.reagent.name);
			spdlog::info("[Aetherius] Reagente extra '{}' ({}|{:06X}) -> form={:08X}, model='{}'",
				classified.name, a_session.reagent.plugin, a_session.reagent.localFormId, rForm ? rForm->GetFormID() : 0u, classified.model);
			brew.ings.push_back(std::move(classified));
		}

		g_aetheriusActive    = true;
		g_aetheriusSent      = false;
		g_aetheriusSession   = a_session;
		g_aetheriusStartedAt = std::chrono::steady_clock::now();

		OpenLabFromBrew(std::move(brew), spec, true);
	}

	void CancelAetheriusSession(const char* a_reason)
	{
		std::lock_guard lk(g_mtx);
		if (!g_aetheriusActive) {
			return;
		}
		EmitAetheriusCancel(a_reason);
		if (Scene::IsOpen()) {
			CloseLab();
		} else {
			g_aetheriusActive = false;
			g_aetheriusSent = false;
			g_aetheriusSession = {};
		}
	}

	void OnDataLoaded()
	{
		Kit::Resolve();
		Scene::Register();
		Potions::OnDataLoaded();
		Potions::SetOnBrewed([] { OpenLab(); });
		{
			std::vector<std::string> ours;
			for (const char* n : { "Worktop", "Mortar", "Pestle", "Powder", "Dish", "Slop", "Burner", "Brazier", "BrazierPost", "Plinth", "Damper", "Crate", "BellowsStand", "CoalGrate", "GrateGlow", "Stopper", "GlassTeal", "GlassGreen", "FlaskWater", "Coal", "BellowsBase", "BellowsTop", "BellowsLeather", "Taper", "Board", "Knife", "Hull", "Stand", "Flask", "Liquid", "Alembic", "Vial", "CorkLoose", "Yolk", "White", "GarlicCloves", "Berries", "VialCollar", "Sprig", "ConcStand", "SpiritLamp", "LampKnob", "EvapDish", "StirRod", "CoolingBath", "ReactStand", "ReactCradle", "CatalystVial", "Dropper", "FilterTower", "FilterFunnel", "FilterValve", "FilterBed", "FilterMediaBowl", "BrassScoop", "SublimBase", "SublimTray", "SublimDome", "SublimDomeFrame", "SublimDomeGlass", "PrismDial", "ReliefValve", "DualValve", "CrystalFlask", "CentrifugeBase", "CentrifugeRotor", "CentrifugeCrank", "CentrifugeBrake", "VacuumBase", "VacuumHandle", "VacuumNeedle" }) {
				ours.push_back(fmt::format("Hearthbrew\\{}.nif", n));
			}
			for (int k = 1; k <= 16; ++k) {
				ours.push_back(fmt::format("Hearthbrew\\VialLiquid{:02}.nif", k));
			}
			for (int k = 0; k < static_cast<int>(Kit::Role::Count); ++k) {
				const auto& m = Kit::Get(static_cast<Kit::Role>(k));
				if (m.vanilla && !m.path.empty()) {
					ours.push_back(m.path);
				}
			}
			Scene::Preload(ours);
		}
		static MenuWatch s_watch;
		if (auto* ui = RE::UI::GetSingleton()) {
			ui->AddEventSink<RE::MenuOpenCloseEvent>(&s_watch);
		}
	}

	void OnGameLoaded()
	{
		std::lock_guard lk(g_mtx);
		if (Scene::IsOpen()) {
			CloseLab();
		}
	}

	void Tick(float a_dt)
	{
		std::lock_guard lk(g_mtx);
		const double    dt = std::clamp(static_cast<double>(a_dt), 0.001, 0.05);
		// the Steam overlay up (Shift+Tab), or the game in the background: everything holds still, sound too
		const bool paused = g_phase != Phase::Idle && (SteamOverlay::Open() || !Overlay::GameFocused());
		Audio::SetPaused(paused);
		if (paused) {
			Overlay::TakePresses();
			if (g_hold != Hold::None) {
				Cancel();
			}
			Look3D();
			return;
		}
		g_clock += dt;
		ProcessActs();
		if (g_phase == Phase::Idle) {
			return;
		}
		HandleKeys();
		if (g_phase == Phase::Brewing && !g_confirm && !g_help) {
			HandleInput(dt);
		} else {
			Overlay::TakePresses();  // the buttons are ImGui's
			if (g_hold != Hold::None) {
				Cancel();
			}
			g_overFlask = false;
		}
		if (g_phase == Phase::Brewing || g_phase == Phase::Ask) {
			Step(dt);
		}
		Look3D();
	}

	void Abort()
	{
		std::lock_guard lk(g_mtx);
		spdlog::error("The lab hit a problem and was closed");
		EmitAetheriusCancel("runtime_error");
		CloseLab();
	}

	void SetupUi(float a_screenH) { Ui::Setup(a_screenH); }

	void DrawUi()
	{
		std::lock_guard lk(g_mtx);
		if (!Scene::IsOpen() || g_phase == Phase::Idle) {
			return;
		}
		Ui::LoadArt();
		auto& io = ImGui::GetIO();
		io.MouseDrawCursor = false;
		const float W = io.DisplaySize.x, H = io.DisplaySize.y;
		switch (g_phase) {
		case Phase::Ask:
			AskCard(W, H);
			break;
		case Phase::Brewing:
			Vignette(ImGui::GetBackgroundDrawList(), W, H);
			PsychedelicOverlay(W, H);
			StepsCard();
			TempMeter(W, H);
			DamperHint(W, H);
			RefineHud(W, H);
			FinenessMeters(W, H);
			HintLine(W, H);
			StopperButton(W, H);
			FireButton(W, H);
			if (g_confirm) {
				ConfirmBox(W, H);
			}
			if (g_help) {
				HelpBox(W);
			}
			break;
		case Phase::Result:
			DrawResult(W, H);
			break;
		default:
			break;
		}
		KeyBar(W, H);
		if (g_soundBox) {
			SoundBox(W, H);
		}
		ToastLine(W, H);
		DebugMarks();
		// the pointer: the game's own cursor (or a cursor mod's) when it's up; ours, tinted while carrying, with a controller
		if (!Overlay::GameCursorShown()) {
			Ui::Cursor(g_hold != Hold::None ? IM_COL32(255, 226, 170, 245) : IM_COL32(241, 238, 232, 245));
		}
	}

	void Save(SKSE::SerializationInterface* a_intfc) { Potions::Save(a_intfc); }
	void Load(SKSE::SerializationInterface* a_intfc) { Potions::Load(a_intfc); }
	void Revert(SKSE::SerializationInterface*) { Potions::Revert(); }
}
