#include "Lab.h"

#include <algorithm>
#include <cmath>

namespace hb
{
	namespace
	{
		double Lag(double a_value, double a_target, double a_tau, double a_dt) { return a_value + (a_target - a_value) * a_dt / (a_tau + a_dt); }

		constexpr double kWarm = 0.4;           // below this the water's too cold for a powder to take
		constexpr double kDropsPerRun = 120.0;  // drops in the whole distillate
	}

	const char* RankName(Rank a_rank)
	{
		switch (a_rank) {
		case Rank::Apprentice:
			return "Apprentice";
		case Rank::Adept:
			return "Adept";
		case Rank::Expert:
			return "Expert";
		case Rank::Master:
			return "Master";
		default:
			return "Failed";
		}
	}

	double RankBonus(Rank a_rank, double a_maxBonus, double a_failedPenalty)
	{
		if (a_rank == Rank::Failed) {
			return -m::Clamp(a_failedPenalty, 0.0, 0.9);
		}
		return m::Max(0.0, a_maxBonus) * static_cast<int>(a_rank) / 4.0;
	}

	// ------------------------------------------------------------------ the scoring
	void HeatLog::Add(double a_temp, double a_dt)
	{
		time += a_dt;
		if (a_temp < lo) {
			cold += a_dt;
		} else if (a_temp > hi) {
			hot += a_dt;
		} else {
			inZone += a_dt;
		}
	}

	double HeatLog::Score() const { return time > 0.0 ? inZone / time : 0.0; }

	const char* HeatLog::Verdict() const
	{
		const double s = Score();
		if (s >= 0.85) {
			return "A steady simmer";
		}
		if (s >= 0.6) {
			return hot > cold ? "Ran a little hot" : "Dipped a little cool";
		}
		return hot > cold ? "Boiled hard" : "Barely warm";
	}

	Result Grade(const Line* a_lines, const double* a_weights, int a_count, int a_key, double a_maxBonus, double a_failedPenalty,
		double a_failThreshold, double a_masterThreshold)
	{
		Result r;
		double sum = 0.0, wsum = 0.0;
		for (int i = 0; i < a_count && r.count < 10; ++i) {
			if (a_weights[i] < 0.0) {
				continue;
			}
			r.lines[r.count++] = a_lines[i];
			sum += a_lines[i].score * a_weights[i];
			wsum += a_weights[i];
		}
		r.quality = wsum > 0.0 ? sum / wsum : 0.0;
		double share = m::Clamp((r.quality - 0.3) / 0.65, 0.0, 1.0);
		if (a_key >= 0 && a_key < a_count) {
			share = m::Min(share, a_lines[a_key].score);
		}
		if (share >= a_masterThreshold) {
			r.rank = Rank::Master;
		} else if (share >= 0.7) {
			r.rank = Rank::Expert;
		} else if (share >= 0.45) {
			r.rank = Rank::Adept;
		} else if (share >= a_failThreshold) {
			r.rank = Rank::Apprentice;
		} else {
			r.rank = Rank::Failed;
		}
		r.bonus = RankBonus(r.rank, a_maxBonus, a_failedPenalty);
		return r;
	}

	// ------------------------------------------------------------------ an ingredient
	void Reagent::Grind(double a_travel, double a_pressure)
	{
		// Dobro de voltas e diferença tátil clara: macio cede em 3-6 voltas, duro exige 16-20 voltas
		const double p = m::Clamp(a_pressure, 0.0, 1.0);
		ground = m::Min(1.0, ground + m::Abs(a_travel) * p * 0.0056 / (0.45 + 1.25 * hardness));
	}

	// chopping takes it only so far: the rest is mashing it to a paste in the mortar
	void Reagent::Chop() { ground = m::Min(ChopLimit(), ground + 0.06 / (0.7 + 0.5 * hardness)); }

	double Reagent::GrindScore(double a_tol) const
	{
		if (!grind) {
			return 1.0;  // nothing to grind
		}
		const double d = ground - Target();
		const double off = m::Abs(d) - a_tol;  // near enough is right
		if (off <= 0.0) {
			return 1.0;
		}
		return m::Max(0.0, 1.0 - off * (d > 0.0 ? 4.0 : 2.5));  // paste is worse than coarse
	}

	const char* Reagent::GrindVerdict(double a_tol) const
	{
		const double d = ground - Target();
		if (ground < 0.05) {
			return "Went in whole";
		}
		if (chop && ground < ChopLimit() + 0.02) {
			return "Chopped, never mashed";
		}
		if (paste) {
			return d < -a_tol * 3.0 ? "Still in lumps" : d < -a_tol ? "A little lumpy" : d <= a_tol ? "Crushed to a smooth paste" : "Mashed too long";
		}
		if (d < -a_tol * 3.0) {
			return "Coarse and lumpy";
		}
		if (d < -a_tol) {
			return "A little coarse";
		}
		if (d <= a_tol) {
			return "Ground just right";
		}
		return Paste(a_tol) ? "Ground to paste" : "A little fine";
	}

	double Reagent::DoseScore() const
	{
		if (dosed < 0.85) {
			return dosed / 0.85;
		}
		if (dosed > 1.15) {
			return m::Max(0.0, 1.0 - (dosed - 1.15) * 1.5);
		}
		return 1.0;
	}

	// ------------------------------------------------------------------ the burner
	void Burner::Step(double a_dt) { _flame = Lag(_flame, _wick, 1.2, a_dt); }

	// ------------------------------------------------------------------ the brazier
	bool Brazier::AddCoal()
	{
		if (Coals() >= kMaxCoals) {
			return false;
		}
		_fresh += 1.0;
		return true;
	}

	bool Brazier::Light()
	{
		if (_fresh + _burning < 0.1) {
			return false;
		}
		if (!_lit) {
			_lit = true;
			const double catchNow = m::Clamp(_fresh, 0.0, 0.5);  // the tinder under it: half a lump catches at once
			_fresh -= catchNow;
			_burning += catchNow;
		}
		return true;
	}

	void Brazier::Pump() { _air = m::Clamp(_air + 0.4, 0.0, 1.0); }

	void Brazier::SetNotch(int a_notch) { _notch = a_notch < 0 ? 0 : (a_notch >= kNotches ? kNotches - 1 : a_notch); }

	int Brazier::Coals() const
	{
		const double all = _fresh + _burning;
		return all < 0.05 ? 0 : static_cast<int>(std::ceil(all - 0.05));
	}

	void Brazier::Step(double a_dt)
	{
		_height = Lag(_height, static_cast<double>(_notch) / (kNotches - 1), 0.15, a_dt);
		if (_lit) {
			// cold lumps catch from the burning ones (quicker as more burn, and with air)
			const double catchRate = (0.20 + 0.14 * (std::min)(_burning, 3.0)) * (1.0 + 2.0 * _air);
			const double caught = (std::min)(_fresh, _fresh * catchRate * a_dt + (_fresh > 0 ? 0.03 * a_dt : 0.0));
			_fresh -= caught;
			_burning += caught;
			// Empilhar muitos carvões (>2.8) e abrir o registro de ar aceleram a queima das brasas,
			// evitando que encher o braseiro trave o calor num platô fixo por todo o preparo.
			const double heapBurn = (std::max)(0.0, _burning - 2.8) * 0.022;
			_burning -= _burning * (0.0068 + heapBurn + 0.0105 * _height + 0.014 * _air) * a_dt + 0.0010 * a_dt;
			if (_burning <= 0.02) {
				_burning = 0.0;
				_lit = false;  // gone out (fresh lumps left in it want lighting again)
			}
		}
		_air = (std::max)(0.0, _air - 0.4 * a_dt);
		// Curva contínua sem saturação precoce em 3–4 carvões: 1..6 carvões escalam progressivamente.
		const double coalGlow = _lit ? (2.02 * _burning) / (_burning + 2.30) : 0.0;
		const double target = coalGlow * (1.0 + 0.55 * _air);
		_glow = Lag(_glow, target, target > _glow ? 1.2 : 2.5, a_dt);
	}

	double Brazier::Flame() const { return _glow * (0.14 + 0.86 * _height); }

	// ------------------------------------------------------------------ the flask
	Flask::Flask(const double* a_hardness, int a_count, const bool* a_grind, const BrewSpec& a_spec)
		: _spec(a_spec)
	{
		const int tier = _spec.tier < 1 ? 1 : (_spec.tier > 5 ? 5 : _spec.tier);
		_spec.tier = tier;

		// Dificuldade escalada por Tier (T1-T2 base; T3, T4, T5 progressivamente mais exigentes)
		static constexpr double kSimmerLoByTier[5] = { 0.45, 0.46, 0.48, 0.50, 0.52 };
		static constexpr double kSimmerHiByTier[5] = { 0.75, 0.74, 0.72, 0.70, 0.68 };
		static constexpr double kDistilByTier[5]   = { 0.78, 0.78, 0.77, 0.76, 0.75 };
		static constexpr double kScorchByTier[5]   = { 0.96, 0.95, 0.93, 0.91, 0.89 };
		static constexpr double kGrindTolByTier[5] = { 0.060, 0.055, 0.048, 0.040, 0.032 };
		static constexpr double kHeadsByTier[5]    = { 0.12, 0.13, 0.15, 0.17, 0.19 };
		static constexpr double kTailsByTier[5]    = { 0.80, 0.79, 0.77, 0.75, 0.73 };
		static constexpr double kFailByTier[5]     = { 0.20, 0.22, 0.26, 0.31, 0.36 };
		static constexpr double kMasterByTier[5]   = { 0.91, 0.91, 0.92, 0.92, 0.93 };

		const int ti = tier - 1;
		_simmerLo = kSimmerLoByTier[ti];
		_simmerHi = kSimmerHiByTier[ti];
		_distilTemp = kDistilByTier[ti];
		_scorchTemp = kScorchByTier[ti];
		_grindTol = kGrindTolByTier[ti];
		_heads = kHeadsByTier[ti];
		_tails = kTailsByTier[ti];
		_failThreshold = kFailByTier[ti];
		_masterThreshold = kMasterByTier[ti];
		_steepDuration = 14.0 + (tier >= 3 ? (tier - 2) * 1.5 : 0.0);

		// Parâmetros dedicados das etapas pós-poção
		_stabLo = 0.34 + ti * 0.015;  // zona calma do Banho de Gelo (0.34..0.66 em T1 -> 0.40..0.60 em T5)
		_stabHi = 0.66 - ti * 0.015;
		_purifyDistilLo = 0.60;
		_purifyMaxTemp = 0.82 - ti * 0.012;
		_purifyHeads = 0.18 + ti * 0.01;
		_purifyTails = 0.78 - ti * 0.01;
		_purifyMaxValve = 0.62 - ti * 0.045;  // abertura segura máxima da torneira (notches 0..4 em T1, 0..3 em T5)
		_reduceLo = m::Min(_simmerHi + 0.02, _scorchTemp - 0.10);
		_reduceHi = m::Max(_reduceLo + 0.06, _scorchTemp - 0.02);
		_stirLo = 5.5 + ti * 0.6;
		_stirHi = 28.0 - ti * 2.0;

		_heat = HeatLog{ _simmerLo, _simmerHi };
		_stabHeat = HeatLog{ _stabLo, _stabHi };
		_concHeat = HeatLog{ _reduceLo, _reduceHi };

		_n = a_count < 0 ? 0 : (a_count > kMax ? kMax : a_count);
		_baseCount = (_spec.baseCount > 0 && _spec.baseCount < _n) ? _spec.baseCount : _n;
		_reagentIdx = (_spec.concentrate && _baseCount < _n) ? _baseCount : -1;

		for (int i = 0; i < _n; ++i) {
			_r[i].hardness = m::Clamp(a_hardness[i], 0.0, 1.0);
			_r[i].grind = a_grind ? a_grind[i] : true;
			if (!_r[i].grind) {
				_r[i].ground = _r[i].Target();  // as it comes
			}
		}
		if (_spec.psychedelic) {
			_psyStep = PsyStep::LoadPowders;
		}
	}

	RefineStage Flask::TakeStageTransition()
	{
		const RefineStage t = _pendingTransition;
		_pendingTransition = RefineStage::None;
		return t;
	}

	bool Flask::ConcentrateReagentIn() const
	{
		if (!_spec.concentrate) {
			return true;
		}
		if (_reagentIdx < 0 || _reagentIdx >= _n) {
			return true;
		}
		return _r[_reagentIdx].order >= 0 && _r[_reagentIdx].dosed >= 0.75;
	}

	void Flask::SetLampNotch(int a_notch)
	{
		_lampNotch = a_notch < 0 ? 0 : (a_notch >= kLampNotches ? kLampNotches - 1 : a_notch);
	}

	bool Flask::PourBaseToEvap(double a_amount)
	{
		if (_stage != RefineStage::Concentrate || _concStep != ConcStep::PourBase || a_amount <= 0.0) {
			return false;
		}
		_concBaseIn = m::Min(1.0, _concBaseIn + a_amount);
		if (_concBaseIn >= 0.99) {
			_concBaseIn = 1.0;
			_concStep = (_reagentIdx >= 0 && _reagentIdx < _n) ? ConcStep::AddReagent : ConcStep::ReduceAndStir;
		}
		return true;
	}

	bool Flask::PourReagentToEvap(int a_i, double a_amount)
	{
		if (_stage != RefineStage::Concentrate || _concStep != ConcStep::AddReagent || a_amount <= 0.0) {
			return false;
		}
		if (_reagentIdx < 0 || a_i != _reagentIdx || a_i >= _n) {
			return false;
		}
		Reagent& r = _r[a_i];
		if (r.order < 0) {
			r.order = _added++;
			r.cold = false;
		}
		r.dosed += a_amount;
		if (r.dosed >= 0.85) {
			_concStep = ConcStep::ReduceAndStir;
		}
		return true;
	}

	void Flask::Stir(double a_travel, double a_dt)
	{
		if (_stage != RefineStage::Concentrate || a_dt <= 0.0 || a_travel <= 0.0) {
			return;
		}
		const double inst = m::Clamp(a_travel / a_dt, 0.0, 55.0);
		_stirSpeed = Lag(_stirSpeed, inst, 0.18, a_dt);
	}

	bool Flask::PourEvapToVial(double a_amount)
	{
		if (_stage != RefineStage::Concentrate || _concStep != ConcStep::PourBack || a_amount <= 0.0) {
			return false;
		}
		_concPouredBack = m::Min(1.0, _concPouredBack + a_amount);
		if (_concPouredBack >= 0.99) {
			_concPouredBack = 1.0;
			_concStep = ConcStep::Done;
			_concDone = true;
			AdvanceRefineStage();
		}
		return true;
	}

	double Flask::EvapLiquidLevel() const
	{
		if (!_spec.concentrate) {
			return 0.0;
		}
		if (_concStep == ConcStep::None || _concStep == ConcStep::Done) {
			return 0.0;
		}
		const double reduced = 1.0 - _concProgress * 0.45;  // evapora ~45% do volume ao concentrar
		return m::Clamp(_concBaseIn * reduced * (1.0 - _concPouredBack), 0.0, 1.0);
	}

	double Flask::VialVisualFill() const
	{
		const double heartSpan = m::Max(0.05, Tails() - Heads());
		const double raw = m::Clamp(InVial() / heartSpan, 0.0, 1.0);
		if (_spec.psychedelic) {
			return m::Clamp(_psyCondense * 0.92, 0.0, 0.92);
		}
		if (_stage == RefineStage::Stabilize) {
			if (_stabStep == StabStep::PourToReact) {
				return raw * (1.0 - _stabBaseIn);
			}
			if (_stabStep == StabStep::Balance) {
				return 0.0;
			}
			if (_stabStep == StabStep::PourBack) {
				return m::Max(raw, 0.85) * _stabPouredBack;
			}
		}
		if (_stage == RefineStage::Purify) {
			if (_purifyStep == PurifyStep::BuildFilter) {
				return raw;
			}
			if (_purifyStep == PurifyStep::PourToFunnel) {
				return raw * (1.0 - _purifyBaseIn);
			}
			if (_purifyStep == PurifyStep::FilterRun) {
				return m::Max(raw, 0.85) * _run;
			}
		}
		if (_stage == RefineStage::Concentrate) {
			if (_concStep == ConcStep::PourBase) {
				return raw * (1.0 - _concBaseIn);
			}
			if (_concStep == ConcStep::AddReagent || _concStep == ConcStep::ReduceAndStir) {
				return 0.0;
			}
			if (_concStep == ConcStep::PourBack) {
				return m::Max(raw, 0.85) * _concPouredBack;
			}
		}
		if ((_stabDone || _purifyDone || _concDone) && _stage == RefineStage::Complete) {
			return m::Max(raw, 0.85);
		}
		return raw;
	}

	// ---- Estação dedicada de Estabilizar (Banho de Gelo + Pipeta Catalisadora) ----
	bool Flask::PourBaseToReact(double a_amount)
	{
		if (_stage != RefineStage::Stabilize || _stabStep != StabStep::PourToReact || a_amount <= 0.0) {
			return false;
		}
		_stabBaseIn = m::Min(1.0, _stabBaseIn + a_amount);
		if (_stabBaseIn >= 0.99) {
			_stabBaseIn = 1.0;
			_stabStep = StabStep::Balance;
			_stabLevel = 0.62;  // começa levemente agitado para incentivar o uso do banho de gelo
			_catalystDamp = 0.0;
		}
		return true;
	}

	void Flask::SetStabDepth(double a_depth)
	{
		_stabDepth = m::Clamp(a_depth, 0.0, 1.0);
	}

	bool Flask::AddCatalystDrop()
	{
		if (_stage != RefineStage::Stabilize || _stabStep != StabStep::Balance || _catalystCd > 0.0) {
			return false;
		}
		_catalystCd = 0.42;
		// Gota neutralizante puxa a reação firmemente para o centro calmo e amortece as ondas por alguns segundos
		const double mid = (_stabLo + _stabHi) * 0.5;
		const double diff = mid - _stabLevel;
		_stabLevel = m::Clamp(_stabLevel + m::Clamp(diff * 0.45, -0.09, 0.11), 0.15, 0.85);
		_catalystDamp = m::Min(1.0, _catalystDamp + 0.65);
		return true;
	}

	bool Flask::PourReactToVial(double a_amount)
	{
		if (_stage != RefineStage::Stabilize || _stabStep != StabStep::PourBack || a_amount <= 0.0) {
			return false;
		}
		_stabPouredBack = m::Min(1.0, _stabPouredBack + a_amount);
		if (_stabPouredBack >= 0.99) {
			_stabPouredBack = 1.0;
			_stabStep = StabStep::Done;
			_stabDone = true;
			AdvanceRefineStage();
		}
		return true;
	}

	double Flask::ReactLiquidLevel() const
	{
		if (!_spec.stabilize || _stabStep == StabStep::None || _stabStep == StabStep::Done) {
			return 0.0;
		}
		return m::Clamp(_stabBaseIn * (1.0 - _stabPouredBack), 0.0, 1.0);
	}

	// ---- Estação dedicada de Purificar (Torre de Filtragem por Gravidade) ----
	bool Flask::AddFilterScoop(double a_amount)
	{
		if (_stage != RefineStage::Purify || _purifyStep != PurifyStep::BuildFilter || a_amount <= 0.0) {
			return false;
		}
		_filterBed = m::Min(1.0, _filterBed + a_amount);
		if (_filterBed >= 0.98) {
			_filterBed = 1.0;
			_purifyStep = PurifyStep::PourToFunnel;
		}
		return true;
	}

	bool Flask::PourBaseToFunnel(double a_amount)
	{
		if (_stage != RefineStage::Purify || _purifyStep != PurifyStep::PourToFunnel || a_amount <= 0.0) {
			return false;
		}
		_purifyBaseIn = m::Min(1.0, _purifyBaseIn + a_amount);
		if (_purifyBaseIn >= 0.99) {
			_purifyBaseIn = 1.0;
			_purifyStep = PurifyStep::FilterRun;
			_run = 0.0;
			_filterValve = 0;
			_filterClog = 0.0;
		}
		return true;
	}

	void Flask::SetFilterValve(int a_notch)
	{
		_filterValve = a_notch < 0 ? 0 : (a_notch >= kValveNotches ? kValveNotches - 1 : a_notch);
	}

	bool Flask::TapFilter()
	{
		if (_stage != RefineStage::Purify || _purifyStep != PurifyStep::FilterRun || _tapCd > 0.0) {
			return false;
		}
		_tapCd = 0.30;
		if (_filterClog >= 0.12) {
			_filterClog = m::Max(0.0, _filterClog - 0.48);
		} else {
			// Bater quando já está limpo perturba o leito de carvão
			_purifyImpurity += 0.08;
		}
		return true;
	}

	double Flask::FunnelLiquidLevel() const
	{
		if (!_spec.purify || _purifyStep == PurifyStep::None || _purifyStep == PurifyStep::Done) {
			return 0.0;
		}
		return m::Clamp(_purifyBaseIn * (1.0 - _run), 0.0, 1.0);
	}

	bool Flask::FilterTooFast() const
	{
		if (_stage != RefineStage::Purify || _purifyStep != PurifyStep::FilterRun || _filterValve <= 0) {
			return false;
		}
		const double valve = static_cast<double>(_filterValve) / (kValveNotches - 1);
		return valve > _purifyMaxValve + 0.005;
	}

	// ---- Estação exclusiva da Lua Psicodélica (Sublimação a seco + 3 Prismas Lunares) ----
	bool Flask::PourToTray(int a_i, double a_amount)
	{
		if (!_spec.psychedelic || _psyStep != PsyStep::LoadPowders || _domeClosed || a_i < 0 || a_i >= _baseCount || a_amount <= 0.0) {
			return false;
		}
		Reagent& r = _r[a_i];
		if (r.order < 0) {
			r.order = _added++;
		}
		r.dosed += a_amount;
		r.dissolved = 1.0;
		// Verifica se todos os pós secos já receberam dose na bandeja lunar
		bool allLoaded = _baseCount > 0;
		for (int k = 0; k < _baseCount; ++k) {
			if (_r[k].dosed < 0.72) {
				allLoaded = false;
				break;
			}
		}
		if (allLoaded) {
			_psyStep = PsyStep::SealAndIgnite;
		}
		return true;
	}

	void Flask::SetDomeClosed(bool a_closed)
	{
		if (!_spec.psychedelic) {
			return;
		}
		if (a_closed && _psyStep < PsyStep::SealAndIgnite) {
			return;
		}
		_domeClosed = a_closed;
		if (_domeClosed && _dryLit && _psyStep == PsyStep::SealAndIgnite) {
			_psyStep = PsyStep::TunePrisms;
		}
	}

	bool Flask::IgniteDryBurner()
	{
		if (!_spec.psychedelic || _psyStep < PsyStep::SealAndIgnite || _dryLit) {
			return false;
		}
		_dryLit = true;
		if (_domeClosed && _psyStep == PsyStep::SealAndIgnite) {
			_psyStep = PsyStep::TunePrisms;
		}
		return true;
	}

	void Flask::SetPrism(int a_idx, double a_val)
	{
		if (a_idx < 0 || a_idx >= 3) {
			return;
		}
		_prismVal[a_idx] = m::Clamp(a_val, 0.0, 1.0);
	}

	bool Flask::PrismAligned(int a_idx) const
	{
		if (a_idx < 0 || a_idx >= 3) {
			return false;
		}
		return m::Abs(_prismVal[a_idx] - _prismTarget[a_idx]) <= 0.105;  // justo e desafiador
	}

	int Flask::PrismsAlignedCount() const
	{
		int n = 0;
		for (int k = 0; k < 3; ++k) {
			if (PrismAligned(k)) {
				++n;
			}
		}
		return n;
	}

	bool Flask::VentPressure()
	{
		if (!_spec.psychedelic || (_psyStep != PsyStep::TunePrisms && _psyStep != PsyStep::DualFusion && _psyStep != PsyStep::EclipseCycle) || _psyVentCd > 0.0) {
			return false;
		}
		_psyVentCd = 0.45;
		_psyPressure = m::Max(0.0, _psyPressure - 0.42);
		return true;
	}

	double Flask::PsyTrayFill() const
	{
		if (!_spec.psychedelic || _baseCount <= 0) {
			return 0.0;
		}
		double sum = 0.0;
		for (int k = 0; k < _baseCount; ++k) {
			sum += m::Clamp(_r[k].dosed / Reagent::kDose, 0.0, 1.0);
		}
		const double baseFill = sum / _baseCount;
		return baseFill * (1.0 - _psyResonance * 0.85);
	}

	void Flask::SetDualValve(int a_side, double a_val)
	{
		if (a_side != 0 && a_side != 1) {
			return;
		}
		_dualValve[a_side] = m::Clamp(a_val, 0.0, 1.0);
	}

	double Flask::EclipseWinLo() const
	{
		const double half = _eclipseHits == 0 ? 0.095 : (_eclipseHits == 1 ? 0.080 : 0.065);
		return 0.50 - half;
	}

	double Flask::EclipseWinHi() const
	{
		const double half = _eclipseHits == 0 ? 0.095 : (_eclipseHits == 1 ? 0.080 : 0.065);
		return 0.50 + half;
	}

	bool Flask::TriggerEclipsePulse(bool& a_hit)
	{
		a_hit = false;
		if (!_spec.psychedelic || _psyStep != PsyStep::EclipseCycle || _eclipseCd > 0.0) {
			return false;
		}
		_eclipseCd = 0.35;
		if (EclipseInWindow()) {
			a_hit = true;
			++_eclipseHits;
			_psyPressure = m::Max(0.0, _psyPressure - 0.18);
			// Reposiciona fase para o próximo ciclo
			_eclipsePhase = (_eclipseHits & 1) ? 0.06 : 0.94;
			_eclipseDir   = (_eclipseHits & 1) ? 1.0 : -1.0;
			if (_eclipseHits >= 3) {
				_psyStep = PsyStep::Condense;
			}
		} else {
			a_hit = false;
			++_eclipseMisses;
			_psyPressure = m::Min(1.0, _psyPressure + 0.24);
		}
		return true;
	}

	// ---- Estação 2 da Lua Psicodélica: Centrífuga Alquímica de Manivela & Freio ----
	bool Flask::LoadCentrifuge()
	{
		if (!_spec.psychedelic || _psyStep != PsyStep::CentrifugeLoad) {
			return false;
		}
		_centVialFill[0] = 1.0;
		_centVialFill[1] = 1.0;
		_psyStep = PsyStep::CentrifugeSpin;
		_centRpm = 0.0;
		_centProgress = 0.0;
		_centBrake = 0.0;
		_centBrakeWaste = 0.0;
		return true;
	}

	bool Flask::PourSublimToCentVial(int a_vial, double a_amount)
	{
		if (!_spec.psychedelic || _psyStep != PsyStep::CentrifugeLoad || (a_vial != 0 && a_vial != 1) || a_amount <= 0.0) {
			return false;
		}
		if (_centVialFill[a_vial] >= 1.0) {
			return false;
		}
		_centVialFill[a_vial] = m::Min(1.0, _centVialFill[a_vial] + a_amount);
		if (_centVialFill[0] >= 0.99 && _centVialFill[1] >= 0.99) {
			_centVialFill[0] = 1.0;
			_centVialFill[1] = 1.0;
			_psyStep = PsyStep::CentrifugeSpin;
			_centRpm = 0.0;
			_centProgress = 0.0;
			_centBrake = 0.0;
			_centBrakeWaste = 0.0;
		}
		return true;
	}

	double Flask::SublimFlaskFill() const
	{
		if (!_spec.psychedelic) {
			return 0.0;
		}
		if (_psyStep < PsyStep::Condense) {
			return 0.0;
		}
		if (_psyStep == PsyStep::Condense) {
			return _psyCondense;
		}
		if (_psyStep == PsyStep::CentrifugeLoad) {
			return m::Clamp(1.0 - 0.5 * (_centVialFill[0] + _centVialFill[1]), 0.0, 1.0);
		}
		return 0.0;
	}

	void Flask::CrankCentrifuge(double a_travel, double a_dt)
	{
		if (!_spec.psychedelic || _psyStep != PsyStep::CentrifugeSpin || a_travel <= 0.0 || a_dt <= 0.0) {
			return;
		}
		// Movimento circular real do mouse (em radianos ou passo equivalente) acelera o volante pesado
		const double impulse = m::Clamp(a_travel * 0.032, 0.0, 0.14);
		_centRpm = m::Clamp(_centRpm + impulse, 0.0, 1.08);
	}

	void Flask::SetCentrifugeBrake(double a_brake)
	{
		_centBrake = m::Clamp(a_brake, 0.0, 1.0);
	}

	// ---- Estação 3 da Lua Psicodélica: Aparato Alquímico de Vácuo (Ampolas + Pistão + Sangria) ----
	bool Flask::LoadVacuum()
	{
		if (!_spec.psychedelic || _psyStep != PsyStep::VacuumLoad) {
			return false;
		}
		_centVialPoured[0] = 1.0;
		_centVialPoured[1] = 1.0;
		_psyStep = PsyStep::VacuumPump;
		_vacLevel = 0.24;
		_vacProgress = 0.0;
		_vacSurge = 0.0;
		_vacSurgeTimer = 2.8;
		_vacSurgeIdx = 0;
		return true;
	}

	bool Flask::PourCentVialToVacuum(int a_vial, double a_amount)
	{
		if (!_spec.psychedelic || _psyStep != PsyStep::VacuumLoad || (a_vial != 0 && a_vial != 1) || a_amount <= 0.0) {
			return false;
		}
		if (_centVialPoured[a_vial] >= 1.0) {
			return false;
		}
		_centVialPoured[a_vial] = m::Min(1.0, _centVialPoured[a_vial] + a_amount);
		if (_centVialPoured[0] >= 0.99 && _centVialPoured[1] >= 0.99) {
			_centVialPoured[0] = 1.0;
			_centVialPoured[1] = 1.0;
			_psyStep = PsyStep::VacuumPump;
			_vacLevel = 0.24;
			_vacProgress = 0.0;
			_vacSurge = 0.0;
			_vacSurgeTimer = 2.8;
			_vacSurgeIdx = 0;
		}
		return true;
	}

	double Flask::VacFlaskFill() const
	{
		if (!_spec.psychedelic || _psyStep < PsyStep::VacuumLoad) {
			return 0.0;
		}
		if (_psyStep == PsyStep::VacuumLoad) {
			return 0.5 * (_centVialPoured[0] + _centVialPoured[1]);
		}
		return 1.0;
	}

	bool Flask::PumpVacuum()
	{
		if (!_spec.psychedelic || _psyStep != PsyStep::VacuumPump || _vacPumpCd > 0.0) {
			return false;
		}
		_vacPumpCd = 0.22;
		_vacLevel = m::Clamp(_vacLevel + 0.16, 0.0, 1.0);
		// Se estava em surto de queda, bombear ajuda a conter o vazamento
		if (_vacSurge < 0.0) {
			_vacSurge = m::Min(0.0, _vacSurge + 0.18);
		}
		return true;
	}

	bool Flask::BleedVacuum()
	{
		if (!_spec.psychedelic || _psyStep != PsyStep::VacuumPump || _vacBleedCd > 0.0) {
			return false;
		}
		_vacBleedCd = 0.22;
		_vacLevel = m::Clamp(_vacLevel - 0.21, 0.0, 1.0);
		// Alivia imediatamente surtos de contrapressão/implosão!
		if (_vacSurge > 0.0) {
			_vacSurge *= 0.22;
		}
		return true;
	}

	double Flask::ComputeCurrentCut(double a_heads, double a_tails, double a_dirtyWeight, const char*& a_why) const
	{
		const double total = _vHeads + _vHeart + _vTails + _vSmeared;
		a_why = "Nothing ran into the vial";
		if (total <= 0.0) {
			return 0.0;
		}
		const double heartFrac = (_vHeart + _vSmeared * 0.75) / m::Max(0.05, a_tails - a_heads);
		const double heartYield = m::Min(1.0, heartFrac / 0.91);  // Coletar >=91% do coração sem gotas turvas para nota máxima
		const double dirty = (_vHeads + _vTails + _vSmeared * 0.15) / total;
		const double cut = m::Clamp(heartYield * (1.0 - dirty * a_dirtyWeight), 0.0, 1.0);
		if (_vSmeared > 0.1) {
			a_why = "Boiled too hard: it came over muddied";
		} else if (_vHeads > 0.03 && _vHeads >= _vTails) {
			a_why = "Caught the cloudy first drops";
		} else if (_vTails > 0.03) {
			a_why = "Let in the cloudy last drops";
		} else if (heartYield < 0.85) {
			a_why = "Missed some of the clear drops";
		} else {
			a_why = "Clear as springwater";
		}
		return cut;
	}

	void Flask::AdvanceRefineStage()
	{
		_refineClock = 0.0;
		if (_spec.stabilize && !_stabDone) {
			_stage = RefineStage::Stabilize;
			_stabStep = StabStep::PourToReact;
			_stabBaseIn = 0.0;
			_stabPouredBack = 0.0;
			_stabDepth = 0.0;
			_stabLevel = 0.55;
			_stabProgress = 0.0;
			_stabShock = 0.0;
			_stabFreeze = 0.0;
			_catalystCd = 0.0;
			_distilling = false;
			_dripRate = 0.0;
			_pendingTransition = RefineStage::Stabilize;
			return;
		}
		if (_spec.purify && !_purifyDone) {
			_stage = RefineStage::Purify;
			_purifyStep = PurifyStep::BuildFilter;
			_filterBed = 0.0;
			_purifyBaseIn = 0.0;
			_filterValve = 0;
			_filterClog = 0.0;
			_filterFlow = 0.0;
			_purifyImpurity = 0.0;
			_purifyCleanDrop = 0.0;
			_purifyTotalDrop = 0.0;
			_tapCd = 0.0;
			_run = 0.0;
			_distilling = false;
			_dripRate = 0.0;
			_pendingTransition = RefineStage::Purify;
			return;
		}
		if (_spec.concentrate && !_concDone) {
			_stage = RefineStage::Concentrate;
			_concStep = ConcStep::PourBase;
			_concBaseIn = 0.0;
			_concPouredBack = 0.0;
			_concProgress = 0.0;
			_concTemp = 0.12;
			_stirSpeed = 0.0;
			_concCrust = 0.0;
			_concFoam = 0.0;
			_distilling = false;
			_dripRate = 0.0;
			_pendingTransition = RefineStage::Concentrate;
			return;
		}
		_stage = RefineStage::Complete;
		_distilling = false;
		_dripRate = 0.0;
		_pendingTransition = RefineStage::Complete;
	}

	bool Flask::Pour(int a_i, double a_amount)
	{
		if (_head || a_i < 0 || a_i >= _n || a_amount <= 0.0) {
			return false;
		}
		// Durante o ciclo base, só ingredientes base podem entrar; o reagente extra só entra na etapa de Concentrar
		if (_stage == RefineStage::None && a_i >= _baseCount) {
			return false;
		}
		if (_stage == RefineStage::Concentrate && _reagentIdx >= 0 && a_i != _reagentIdx) {
			return false;
		}
		Reagent& r = _r[a_i];
		if (r.order < 0) {
			r.order = _added++;
			r.cold = _temp < kWarm;
			if (_stage == RefineStage::None) {
				for (int j = 0; j < _baseCount && r.order > 0; ++j) {
					if (j != a_i && _r[j].order >= 0 && _r[j].order < r.order && _r[j].dissolved < 0.85) {
						r.early = true;
					}
				}
			}
		}
		r.dosed += a_amount;
		return true;
	}

	bool Flask::AllIn() const
	{
		for (int i = 0; i < _baseCount; ++i) {
			if (_r[i].order < 0) {
				return false;
			}
		}
		return _baseCount > 0;
	}

	int Flask::ActiveDissolvingIndex() const
	{
		if (_stage != RefineStage::None || _head) {
			return -1;
		}
		int best = -1;
		int bestOrder = -1;
		for (int i = 0; i < _baseCount; ++i) {
			if (_r[i].order >= 0 && _r[i].dissolved < 0.85 && _r[i].order > bestOrder) {
				best = i;
				bestOrder = _r[i].order;
			}
		}
		return best;
	}

	double Flask::Cloudiness() const
	{
		const double run = _run;
		const double h = Heads();
		const double tEnd = Tails();
		double c;
		if (run < h) {
			const double t = 1.0 - run / h;
			c = t * t * 0.6 + t * 0.4;
		} else if (run < tEnd) {
			c = 0.0;
		} else {
			const double t = (run - tEnd) / (1.0 - tEnd);
			c = m::Min(1.0, t * 1.6);
		}
		if (_stage == RefineStage::Purify) {
			return FilterTooFast() ? 0.80 : 0.0;
		} else if (_temp > _scorchTemp) {
			c = m::Max(c, 0.45);
		}
		return c;
	}

	void Flask::Step(double a_dt, double a_flame)
	{
		// ---- FÓRMULA EXCLUSIVA A SECO: LUA PSICODÉLICA (Ritual Completo: Prismas + Fusão Dual + Pulsos do Eclipse) ----
		if (_spec.psychedelic) {
			_psyClock += a_dt;
			_psyVentCd = m::Max(0.0, _psyVentCd - a_dt);
			_eclipseCd = m::Max(0.0, _eclipseCd - a_dt);
			_vacPumpCd = m::Max(0.0, _vacPumpCd - a_dt);
			_vacBleedCd = m::Max(0.0, _vacBleedCd - a_dt);
			_dripRate = 0.0;

			if (_psyStep == PsyStep::TunePrisms) {
				_psyTuneTime += a_dt;
				// Alvos harmônicos dos 3 prismas derivam com ritmo equilibrado (desafiador, sem ser punitivo demais)
				_prismTarget[0] = m::Clamp(_prismBase[0] + std::sin(_psyClock * 0.33) * 0.11, 0.15, 0.85);
				_prismTarget[1] = m::Clamp(_prismBase[1] + std::sin(_psyClock * 0.42 + 2.1) * 0.12, 0.15, 0.85);
				_prismTarget[2] = m::Clamp(_prismBase[2] + std::sin(_psyClock * 0.37 + 4.3) * 0.11, 0.15, 0.85);

				const int aligned = PrismsAlignedCount();
				if (aligned == 3) {
					_psySyncTime += a_dt;
					_psyResonance = m::Min(1.0, _psyResonance + a_dt / 11.5);
					_psyPressure = m::Max(0.0, _psyPressure - a_dt * 0.055);
				} else if (aligned == 2) {
					_psySyncTime += a_dt * 0.42;
					_psyResonance = m::Min(1.0, _psyResonance + a_dt / 36.0);
					_psyPressure = m::Min(1.0, _psyPressure + a_dt * 0.050);
				} else {
					_psyPressure = m::Min(1.0, _psyPressure + a_dt * 0.102);
				}
				if (_psyPressure > 0.84) {
					_psyOverpressure += a_dt;
				}
				const double wantHaze = m::Clamp(0.55 + _psyResonance * 0.32 + _psyPressure * 0.18, 0.0, 1.0);
				_psyHaze = Lag(_psyHaze, wantHaze, 1.4, a_dt);

				if (_psyResonance >= 1.0) {
					_psyResonance = 1.0;
					_psyStep = PsyStep::DualFusion;
					_dualBalance = 0.30;  // começa pendendo para o Carmesim (quente) para exigir equilíbrio imediato!
					_dualValve[0] = 0.5;
					_dualValve[1] = 0.5;
				}
			} else if (_psyStep == PsyStep::DualFusion) {
				_dualTime += a_dt;
				// Fase II (Ideia 2): Válvula Carmesim (0) puxa p/ esquerda (-), Válvula Lunar (1) puxa p/ direita (+)
				const double valvePush = (_dualValve[1] - _dualValve[0]) * 0.48;
				const double chaos = std::sin(_psyClock * 0.78) * 0.17 + std::sin(_psyClock * 1.48 + 1.3) * 0.08;
				_dualBalance = m::Clamp(_dualBalance + (valvePush + chaos) * a_dt, 0.0, 1.0);

				if (_dualBalance >= 0.38 && _dualBalance <= 0.62) {
					_dualInZone += a_dt;
					_dualProgress = m::Min(1.0, _dualProgress + a_dt / 12.0);
					_psyPressure = m::Max(0.0, _psyPressure - a_dt * 0.03);
				} else {
					_psyPressure = m::Min(1.0, _psyPressure + a_dt * 0.075);
					if (_dualBalance < 0.18 || _dualBalance > 0.82) {
						_dualBurn += a_dt;
					}
				}
				if (_psyPressure > 0.84) {
					_psyOverpressure += a_dt;
				}
				const double wantHaze = m::Clamp(0.76 + _dualProgress * 0.18 + _psyPressure * 0.12, 0.0, 1.0);
				_psyHaze = Lag(_psyHaze, wantHaze, 1.2, a_dt);

				if (_dualProgress >= 1.0) {
					_dualProgress = 1.0;
					_psyStep = PsyStep::EclipseCycle;
					_eclipsePhase = 0.05;
					_eclipseDir = 1.0;
					_eclipseHits = 0;
					_eclipseMisses = 0;
				}
			} else if (_psyStep == PsyStep::EclipseCycle) {
				// Fase III (Ideia 3): 3 Pulsos Cronometrados no auge do efeito psicodélico!
				const double spd = _eclipseHits == 0 ? 0.54 : (_eclipseHits == 1 ? 0.70 : 0.86);
				_eclipsePhase += _eclipseDir * spd * a_dt;
				if (_eclipsePhase >= 1.0) {
					_eclipsePhase = 1.0;
					_eclipseDir = -1.0;
				} else if (_eclipsePhase <= 0.0) {
					_eclipsePhase = 0.0;
					_eclipseDir = 1.0;
				}
				// Pressão cresce gradualmente no ciclo do eclipse, exigindo manter calma ou aliviar!
				_psyPressure = m::Min(1.0, _psyPressure + a_dt * 0.032);
				if (_psyPressure > 0.84) {
					_psyOverpressure += a_dt;
				}
				_psyHaze = Lag(_psyHaze, 1.0, 1.0, a_dt);
			} else if (_psyStep == PsyStep::Condense) {
				_psyCondense = m::Min(1.0, _psyCondense + a_dt / 3.0);
				_psyHaze = Lag(_psyHaze, 0.85 * (1.0 - _psyCondense * 0.45), 1.2, a_dt);
				_psyPressure = m::Max(0.0, _psyPressure - a_dt * 0.45);
				_dripRate = 0.35;
				_drip += a_dt * 14.0;
				while (_drip >= 1.0) {
					_drip -= 1.0;
					++_drops;
					++_dropsVial;
				}
				if (_psyCondense >= 1.0) {
					_psyCondense = 1.0;
					_psyStep = PsyStep::CentrifugeLoad;  // avança para Estação 2: Centrífuga Alquímica!
				}
			} else if (_psyStep == PsyStep::CentrifugeLoad) {
				_psyHaze = Lag(_psyHaze, 0.78, 1.5, a_dt);
			} else if (_psyStep == PsyStep::CentrifugeSpin) {
				// Volante pesado de alta inércia: desacelera bem devagar sozinho; manter em [0.45 .. 0.78] separa a essência pura das cinzas!
				_centRpm = m::Max(0.0, _centRpm - (0.055 + _centRpm * 0.065) * a_dt);
				_centAngle += _centRpm * 18.0 * a_dt;
				if (_centRpm > 0.10) {
					_centSpinTime += a_dt;
				}
				if (_centRpm >= 0.45 && _centRpm <= 0.78) {
					_centInZone += a_dt;
					_centProgress = m::Min(1.0, _centProgress + a_dt / 10.5);
				} else if (_centRpm > 0.84) {
					_centOverspeed += a_dt;
				}
				_psyHaze = Lag(_psyHaze, 0.88, 1.4, a_dt);
				if (_centProgress >= 1.0) {
					_centProgress = 1.0;
					_psyStep = PsyStep::CentrifugeBrake;
				}
			} else if (_psyStep == PsyStep::CentrifugeBrake) {
				// Volante pesado de altíssima inércia! Quase não desacelera sem puxar o freio (~45s sozinho).
				// Deixar girando solto (_centBrake < 0.22) vai remisturando lentamente por vibração (_centBrakeWaste)!
				// Puxar o freio na faixa suave (0.25..0.74) para em ~3.5s sem tranco; puxar no talo (>0.78) dá tranco (_centJolt)!
				const double decel = 0.012 + _centBrake * 0.34;
				_centRpm = m::Max(0.0, _centRpm - decel * a_dt);
				_centAngle += _centRpm * 18.0 * a_dt;
				if (_centBrake < 0.22 && _centRpm > 0.15) {
					_centBrakeWaste += a_dt * 0.32;
				}
				if (_centBrake > 0.78 && _centRpm > 0.14) {
					_centJolt += a_dt * 1.6;
				}
				_psyHaze = Lag(_psyHaze, 0.90, 1.4, a_dt);
				if (_centRpm <= 0.03) {
					_centRpm = 0.0;
					_centBrake = 0.0;
					_centVialPoured[0] = 0.0;
					_centVialPoured[1] = 0.0;
					_psyStep = PsyStep::VacuumLoad;  // avança para Estação 3: pegar as 2 ampolas e despejar no Frasco Cristalizado!
				}
			} else if (_psyStep == PsyStep::VacuumLoad) {
				_psyHaze = Lag(_psyHaze, 0.92, 1.4, a_dt);
			} else if (_psyStep == PsyStep::VacuumPump) {
				// Física viva e desafiadora: vazamento mais rápido + surtos alternados de contrapressão (IMPLOSÃO -> abrir Sangria!)
				// e de queda súbita (OXIDAÇÃO -> bombear firme!). Faixa ideal: [0.52 .. 0.76].
				_vacSurgeTimer -= a_dt;
				if (_vacSurgeTimer <= 0.0) {
					++_vacSurgeIdx;
					// Alterna surto de contrapressão (+0.52, exige Válvula de Sangria!) e queda de vácuo (-0.42, exige bombear!)
					_vacSurge = (_vacSurgeIdx % 2 == 1) ? 0.52 : -0.42;
					_vacSurgeTimer = 3.6 + (_vacSurgeIdx % 3) * 0.45;
				}
				// Surto decai gradualmente ao longo de ~2s (ou é cortado clicando na Sangria / Bombeando)
				if (_vacSurge > 0.0) {
					_vacSurge = m::Max(0.0, _vacSurge - a_dt * 0.24);
				} else if (_vacSurge < 0.0) {
					_vacSurge = m::Min(0.0, _vacSurge + a_dt * 0.24);
				}
				const double leak = 0.165 + _vacLevel * 0.105;
				const double surgeForce = _vacSurge > 0.0 ? (_vacSurge * 0.68) : (_vacSurge * 0.45);
				_vacLevel = m::Clamp(_vacLevel + (surgeForce - leak) * a_dt, 0.0, 1.0);
				_vacTime += a_dt;
				if (_vacLevel >= 0.52 && _vacLevel <= 0.76) {
					_vacInZone += a_dt;
					_vacProgress = m::Min(1.0, _vacProgress + a_dt / 12.0);
				} else if (_vacLevel < 0.34) {
					_vacOxidize += a_dt;
				} else if (_vacLevel > 0.84) {
					_vacImplode += a_dt;
				}
				_psyHaze = Lag(_psyHaze, 1.0, 1.2, a_dt);
				if (_vacProgress >= 1.0) {
					_vacProgress = 1.0;
					_vacSurge = 0.0;
					_psyStep = PsyStep::Done;
					_stage = RefineStage::Complete;
					_pendingTransition = RefineStage::Complete;
				}
			} else if (_psyStep == PsyStep::Done) {
				_psyHaze = Lag(_psyHaze, 0.42, 2.5, a_dt);
			} else {
				_psyHaze = Lag(_psyHaze, _dryLit ? 0.30 : 0.0, 2.0, a_dt);
			}
			return;
		}

		// ---- FASE PÓS-POÇÃO 1: ESTABILIZAR (Estação de Banho de Gelo + Pipeta Catalisadora) ----
		if (_stage == RefineStage::Stabilize) {
			_refineClock += a_dt;
			_temp = Lag(_temp, 0.1 + a_flame * 1.0, 5.0, a_dt);
			_dripRate = 0.0;
			_catalystCd = m::Max(0.0, _catalystCd - a_dt);

			if (_stabStep == StabStep::Balance) {
				_catalystDamp = m::Max(0.0, _catalystDamp - a_dt * 0.22);
				const double damp = 1.0 - 0.72 * _catalystDamp;
				// Física previsível e suave: erguido aquece sempre, mergulhado no gelo esfria sempre;
				// ~45% equilibra a base enquanto ondas lentas pedem pequenos ajustes ou gotas de catalisador.
				const double baseHeat = 0.15;
				const double waveAmp = (0.060 + (_spec.tier - 1) * 0.014) * damp;
				const double wave = baseHeat + (std::sin(_refineClock * 0.62) * 0.75 + std::sin(_refineClock * 1.20 + 1.1) * 0.25) * waveAmp;
				const double cooling = _stabDepth * 0.34;
				_stabLevel = m::Clamp(_stabLevel + (wave - cooling) * a_dt, 0.0, 1.0);
				_stabHeat.Add(_stabLevel, a_dt);

				if (_stabLevel > 0.85) {
					_stabShock += a_dt;
				} else if (_stabLevel < 0.16) {
					_stabFreeze += a_dt;
				}
				if (_stabLevel >= _stabLo && _stabLevel <= _stabHi) {
					const double stabDur = 9.5 + (_spec.tier - 1) * 1.1;
					_stabProgress = m::Min(1.0, _stabProgress + a_dt / stabDur);
				}
				if (_stabProgress >= 1.0) {
					_stabProgress = 1.0;
					_stabStep = StabStep::PourBack;
				}
			}
			return;
		}

		// ---- FASE PÓS-POÇÃO 2: PURIFICAR (Estação de Torre de Filtragem por Gravidade) ----
		if (_stage == RefineStage::Purify) {
			_refineClock += a_dt;
			_temp = Lag(_temp, 0.1 + a_flame * 1.0, 5.0, a_dt);
			_tapCd = m::Max(0.0, _tapCd - a_dt);

			if (_purifyStep != PurifyStep::FilterRun) {
				_dripRate = 0.0;
				_filterFlow = 0.0;
				return;
			}

			const double valve = static_cast<double>(_filterValve) / (kValveNotches - 1);
			const bool   tooFast = FilterTooFast();
			const double clogFactor = 1.0 - 0.86 * _filterClog;
			_filterFlow = valve * clogFactor;
			_dripRate = _filterValve > 0 ? (_filterFlow * 0.115) : 0.0;

			if (_dripRate > 0.0 && _run < 1.0) {
				const double a = _run;
				const double b = m::Min(1.0, _run + _dripRate * a_dt);
				const double delta = b - a;
				_run = b;

				// Acúmulo de impurezas retidas no leito filtrante (entope gradualmente, mais rápido em T3..T5)
				const double clogRate = (0.068 + (_spec.tier - 1) * 0.016) * (tooFast ? 1.4 : 1.0);
				_filterClog = m::Min(1.0, _filterClog + clogRate * a_dt);

				_purifyTotalDrop += delta;
				if (tooFast) {
					_purifyImpurity += delta * 1.45;
					_purifyOverheat += a_dt;
				} else {
					_purifyCleanDrop += delta;
				}

				const double drop = delta * 95.0;
				_drip += drop;
				while (_drip >= 1.0) {
					_drip -= 1.0;
					++_drops;
					++_dropsVial;
				}
			}

			if (_run >= 1.0) {
				const double cleanRatio = _purifyTotalDrop > 0.0 ? m::Clamp(_purifyCleanDrop / _purifyTotalDrop, 0.0, 1.0) : 0.0;
				_purifyScore = m::Clamp(cleanRatio - _purifyImpurity * 0.45, 0.0, 1.0);
				_purifyDone = true;
				_purifyStep = PurifyStep::Done;
				_dripRate = 0.0;
				AdvanceRefineStage();
			}
			return;
		}

		// ---- FASE PÓS-POÇÃO 3: CONCENTRAR (Estação dedicada: cadinho de cobre + lamparina + reagente + agitação) ----
		if (_stage == RefineStage::Concentrate) {
			_refineClock += a_dt;
			// Braseiro do alambique segue esfriando em paralelo
			_temp = Lag(_temp, 0.1 + a_flame * 1.0, 5.0, a_dt);
			_dripRate = 0.0;

			// Lamparina a óleo independente sob o cadinho de cobre
			const double lampTarget = _lampLit ? (0.14 + 0.90 * (static_cast<double>(_lampNotch) / (kLampNotches - 1))) : 0.0;
			_lampFlame = Lag(_lampFlame, lampTarget, 0.75, a_dt);

			// Em Tiers 3..5, uma leve onda térmica durante a redução exige ajuste fino na rosca da lamparina
			const double tierPulse = (_concStep == ConcStep::ReduceAndStir && _spec.tier >= 3)
				? std::sin(_refineClock * 0.55) * (_spec.tier - 2) * 0.032
				: 0.0;
			const double evapTargetT = m::Clamp(0.10 + _lampFlame * 0.94 + tierPulse, 0.10, 1.08);
			_concTemp = Lag(_concTemp, evapTargetT, 2.6, a_dt);

			// Velocidade de agitação decai rapidamente se o jogador soltar ou parar o bastão de vidro
			_stirSpeed *= std::exp(-a_dt * 2.4);
			if (_stirSpeed < 0.05) {
				_stirSpeed = 0.0;
			}

			// Dissolve o reagente extra no cadinho aquecido
			if (_reagentIdx >= 0 && _reagentIdx < _n && _r[_reagentIdx].order >= 0 && _concTemp >= kWarm) {
				_r[_reagentIdx].dissolved = m::Min(1.0, _r[_reagentIdx].dissolved + a_dt / 2.2);
			}

			if (_concStep == ConcStep::ReduceAndStir) {
				if (_lampLit || _concTemp >= _simmerLo) {
					_concHeat.Add(_concTemp, a_dt);
				}
				if (_concTemp > _scorchTemp) {
					_concScorch += a_dt * 1.35;
					_concCrust = m::Min(1.0, _concCrust + a_dt * 0.35);
				}
				if (_concTemp >= _reduceLo && _concTemp <= _scorchTemp) {
					const double reduceDur = 11.5 + (_spec.tier - 1) * 1.25;
					_stirTime += a_dt;
					if (_stirSpeed >= _stirLo && _stirSpeed <= _stirHi) {
						_stirInZone += a_dt;
						_concProgress = m::Min(1.0, _concProgress + a_dt / reduceDur);
						_concCrust = m::Max(0.0, _concCrust - a_dt * 0.30);
						_concFoam = m::Max(0.0, _concFoam - a_dt * 0.35);
					} else if (_stirSpeed < _stirLo) {
						// Quente sem agitar: forma crosta nas bordas e começa a queimar!
						_concProgress = m::Min(1.0, _concProgress + (a_dt / reduceDur) * 0.12);
						_concCrust = m::Min(1.0, _concCrust + a_dt * 0.24);
						_concScorch += a_dt * 0.45;
						_concFoam = m::Max(0.0, _concFoam - a_dt * 0.25);
					} else {
						// Agitando rápido demais: espuma e oxida o concentrado!
						_concProgress = m::Min(1.0, _concProgress + (a_dt / reduceDur) * 0.35);
						_concFoam = m::Min(1.0, _concFoam + a_dt * 0.32);
						_concOverStir += a_dt;
						_concCrust = m::Max(0.0, _concCrust - a_dt * 0.15);
					}
				} else {
					_concCrust = m::Max(0.0, _concCrust - a_dt * 0.15);
					_concFoam = m::Max(0.0, _concFoam - a_dt * 0.25);
				}

				if (_concProgress >= 1.0) {
					_concProgress = 1.0;
					_concStep = ConcStep::PourBack;
				}
			} else {
				_concCrust = m::Max(0.0, _concCrust - a_dt * 0.3);
				_concFoam = m::Max(0.0, _concFoam - a_dt * 0.3);
			}
			return;
		}

		// ---- TUDO CONCLUÍDO ----
		if (_stage == RefineStage::Complete) {
			_temp = Lag(_temp, 0.1 + a_flame * 1.0, 5.0, a_dt);
			_dripRate = 0.0;
			return;
		}

		// ---- CICLO BASE (100% puro, com faixas de dificuldade por Tier) ----
		_thermalClock += a_dt;
		double thermalDrift = 0.0;
		if (_spec.tier >= 2 && a_flame > 0.05) {
			// Oscilação térmica suave em T2–T5: exige atenção sem destruir uma poção centralizada num único pico.
			const double amp = 0.015 + (_spec.tier - 2) * 0.008;
			thermalDrift = amp * (0.70 * std::sin(_thermalClock * 0.27) + 0.30 * std::sin(_thermalClock * 0.61 + 1.1));
		}
		_temp = Lag(_temp, m::Max(0.1, 0.1 + a_flame * 1.0 + thermalDrift), 5.0, a_dt);
		if (_temp > _scorchTemp) {
			_scorch += a_dt;
		}

		for (int i = 0; i < _baseCount; ++i) {
			Reagent& r = _r[i];
			if (r.order >= 0 && _temp >= kWarm) {
				// Dissolução realista (~10-15s): só acelera de fato quando a maior parte da dose já caiu na água
				const double rateMult = r.dosed >= 0.55 ? 1.0 : 0.20;
				r.dissolved = m::Min(1.0, r.dissolved + (a_dt * rateMult) / (10.5 + 5.0 * r.hardness));
			}
		}

		if (!_distilling) {
			if (_added > 0) {
				_heat.Add(_temp, a_dt);
			}
			if (AllIn() && _temp >= _simmerLo && _temp <= _distilTemp) {
				_steep = m::Min(1.0, _steep + a_dt / _steepDuration);
			}
			if (_head && AllIn() && _temp > _distilTemp) {
				_distilling = true;
			}
			_dripRate = 0.0;
			return;
		}

		const double tierSpeed = 1.0 + (_spec.tier >= 3 ? (_spec.tier - 2) * 0.08 : 0.0);
		_dripRate = _temp > _distilTemp ? (0.012 + (_temp - _distilTemp) / (1.0 - _distilTemp) * 0.06) * tierSpeed : 0.0;
		if (_dripRate <= 0.0 || _run >= 1.0) {
			return;
		}
		const double a = _run;
		const double b = m::Min(1.0, _run + _dripRate * a_dt);
		_run = b;

		const double drop = (b - a) * kDropsPerRun;
		_drip += drop;
		while (_drip >= 1.0) {
			_drip -= 1.0;
			++_drops;
			if (_vial) {
				++_dropsVial;
			}
		}
		if (_vial) {
			auto Part = [&](double a_lo, double a_hi) { return m::Max(0.0, m::Min(b, a_hi) - m::Max(a, a_lo)); };
			const double heads = Part(0.0, _heads), heart = Part(_heads, _tails), tails = Part(_tails, 1.0);
			_vHeads += heads;
			_vTails += tails;
			if (_temp > _scorchTemp) {
				_vSmeared += heart;
			} else {
				_vHeart += heart;
			}
		}

		// Ao concluir a destilação base, guarda o resultado base e inicia a etapa pós-poção (se houver refino)
		if (_run >= 1.0 && !_baseDone) {
			_baseDone = true;
			_baseCut = ComputeCurrentCut(_heads, _tails, 2.5, _baseCutWhy);
			if (HasAnyRefinement()) {
				AdvanceRefineStage();
			} else {
				_stage = RefineStage::Complete;
			}
		}
	}

	int Flask::TakeDrops(int& a_intoVial)
	{
		const int n = _drops;
		a_intoVial = _dropsVial;
		_drops = _dropsVial = 0;
		return n;
	}

	Result Flask::Score(double a_maxBonus, double a_failedPenalty) const
	{
		if (_spec.psychedelic) {
			Line   lines[7]{};
			double w[7]{ 0.9, 1.2, 1.3, 1.3, 1.3, 1.3, 1.6 };

			// 0. Moagem da Raiz de Nirn Carmesim (tolerância fina T5)
			double gSum = 0.0;
			int    gN = 0;
			const char* gWhy = "Each one ground just right";
			double gWorst = 2.0;
			for (int i = 0; i < _baseCount; ++i) {
				if (!_r[i].grind) {
					continue;
				}
				const double s = _r[i].GrindScore(_grindTol);
				gSum += s;
				++gN;
				if (s < gWorst) {
					gWorst = s;
					gWhy = _r[i].GrindVerdict(_grindTol);
				}
			}
			const double grindScore = gN > 0 ? (gSum / gN) : 1.0;
			lines[0] = { "The grind", gWhy, grindScore };

			// 1. Estação 1 (Fase I): Ressonância dos 3 prismas lunares
			const double syncFrac = _psyTuneTime > 0.5 ? m::Clamp(_psySyncTime / _psyTuneTime, 0.0, 1.0) : 0.0;
			const double prismScore = _psyStep >= PsyStep::DualFusion
				? m::Clamp(0.32 + syncFrac * 0.68 - _psyOverpressure * 0.14, 0.0, 1.0)
				: m::Clamp(_psyResonance * 0.35, 0.0, 0.35);
			lines[1] = { "Prism resonance", _psyOverpressure > 2.0 ? "Chamber overpressurized" : (prismScore >= 0.85 ? "Harmonic lunar resonance" : (prismScore >= 0.55 ? "Drifting prism alignment" : "Out of lunar phase")), prismScore };

			// 2. Estação 1 (Fase II): Fusão Dual Carmesim x Lunar
			const double dualFrac = _dualTime > 0.5 ? m::Clamp(_dualInZone / _dualTime, 0.0, 1.0) : 0.0;
			const double dualScore = _psyStep >= PsyStep::EclipseCycle
				? m::Clamp(0.24 + dualFrac * 0.76 - _dualBurn * 0.22, 0.0, 1.0)
				: m::Clamp(_dualProgress * 0.30, 0.0, 0.30);
			const char* dualWhy = _dualBurn >= 2.2 ? "Scorched or coagulated in fusion" :
				dualScore >= 0.85 ? "Perfect Crimson-Lunar fusion" :
				dualScore >= 0.55 ? "Uneven dual balance" : "Fusion collapsed";
			lines[2] = { "Dual fusion", dualWhy, dualScore };

			// 3. Estação 1 (Fase III): 3 Pulsos do Ciclo Lunar (Eclipse)
			const double eclipseScore = _eclipseHits >= 3
				? m::Clamp(1.0 - _eclipseMisses * 0.28, 0.0, 1.0)
				: m::Clamp(_eclipseHits * 0.20, 0.0, 0.50);
			const char* eclWhy = _eclipseMisses >= 3 ? "Lunar eclipse shattered" :
				_eclipseMisses == 0 && _eclipseHits >= 3 ? "Flawless eclipse capture" :
				_eclipseHits >= 3 ? "Mistimed lunar pulses" : "Eclipse incomplete";
			lines[3] = { "Eclipse pulses", eclWhy, eclipseScore };

			// 4. Estação 2: Centrífuga Alquímica (rotação + freio suave)
			const double centFrac = _centSpinTime > 0.5 ? m::Clamp(_centInZone / _centSpinTime, 0.0, 1.0) : 0.0;
			const double centScore = _psyStep >= PsyStep::VacuumLoad
				? m::Clamp(0.25 + centFrac * 0.75 - _centOverspeed * 0.14 - _centJolt * 0.24 - _centBrakeWaste * 0.16, 0.0, 1.0)
				: m::Clamp(_centProgress * 0.35, 0.0, 0.35);
			const char* centWhy = _centJolt >= 1.8 ? "Hard braking remixed the ash" :
				_centOverspeed >= 2.0 ? "Spun too fast: vortex muddied" :
				centScore >= 0.85 ? "Clean centrifugal separation" :
				centScore >= 0.55 ? "Slight ash residue left" : "Incomplete separation";
			lines[4] = { "Centrifuge", centWhy, centScore };

			// 5. Estação 3: Aparato Alquímico de Vácuo (pistão + sangria + manômetro)
			const double vacFrac = _vacTime > 0.5 ? m::Clamp(_vacInZone / _vacTime, 0.0, 1.0) : 0.0;
			const double vacScore = _psyStep >= PsyStep::Done
				? m::Clamp(0.25 + vacFrac * 0.75 - _vacOxidize * 0.13 - _vacImplode * 0.36, 0.0, 1.0)
				: m::Clamp(_vacProgress * 0.35, 0.0, 0.35);
			const char* vacWhy = _vacImplode >= 2.2 ? "Vacuum imploded the crystal" :
				_vacOxidize >= 2.8 ? "Air leaked in and oxidized" :
				vacScore >= 0.85 ? "Pure vacuum crystallization" :
				vacScore >= 0.55 ? "Unsteady vacuum seal" : "Vacuum incomplete";
			lines[5] = { "Vacuum seal", vacWhy, vacScore };

			// 6. Condensação/Cristalização final (linha chave)
			const bool hardFail = (_psyStep != PsyStep::Done) || (_psyOverpressure >= 3.2) || (_dualBurn >= 3.5) ||
				(_eclipseMisses >= 3) || (_centJolt >= 2.8) || (_vacImplode >= 2.2);
			const double subScore = hardFail ? 0.15 : 1.0;
			lines[6] = { "Lunar sublimation", hardFail ? "Essence collapsed into dregs" : "Crystallized psychedelic essence", subScore };

			Result res = Grade(lines, w, 7, 6, a_maxBonus, a_failedPenalty, _failThreshold, _masterThreshold);
			if (hardFail) {
				res.rank = Rank::Failed;
				res.bonus = RankBonus(res.rank, a_maxBonus, a_failedPenalty);
			}
			return res;
		}

		Line   lines[10];
		double w[10] = { 1.0, 1.0, -1.0, -1.0, 1.0, 0.8, 1.4, -1.0, -1.0, -1.0 };

		double grind = 0.0, paste = 0.0, dose = 0.0, worstG = 2.0, worstP = 2.0;
		int    worstGAt = 0, worstPAt = 0, ground = 0, pasted = 0;
		for (int i = 0; i < _baseCount; ++i) {
			dose += _r[i].DoseScore();
			if (!_r[i].grind) {
				continue;
			}
			const double g = _r[i].GrindScore(_grindTol);
			if (_r[i].paste || _r[i].chop) {
				paste += g;
				++pasted;
				if (g < worstP) {
					worstP = g;
					worstPAt = i;
				}
			} else {
				grind += g;
				++ground;
				if (g < worstG) {
					worstG = g;
					worstGAt = i;
				}
			}
		}
		grind = ground ? grind / ground : 1.0;
		paste = pasted ? paste / pasted : 1.0;
		if (!ground) {
			w[0] = -1.0;
		}
		if (!pasted) {
			w[1] = -1.0;
		}
		if ((ground > 0 || pasted > 0) && _baseCount >= 2) {
			w[3] = 0.85;  // Ordem e espera da dissolução contam para alcançar Master/Perfeita
		}
		dose = _baseCount ? dose / _baseCount : 0.0;
		lines[0] = { "The grind", grind >= 0.9 ? "Each one ground just right" : _r[worstGAt].GrindVerdict(_grindTol), grind };
		lines[1] = { "The paste", paste >= 0.9 ? "Mashed to a smooth paste" : _r[worstPAt].GrindVerdict(_grindTol), paste };

		bool over = false, under = false;
		for (int i = 0; i < _baseCount; ++i) {
			over |= _r[i].dosed > 1.15;
			under |= _r[i].dosed < 0.85;
		}
		lines[2] = { "The measure", dose >= 0.95 ? "Measured to the grain" : (over && !under ? "A heavy hand" : (under && !over ? "Too little of some" : "Uneven measures")), dose };

		int pairs = 0, right = 0, timely = 0, added = 0;
		bool anyEarly = false;
		bool anyCold = false;
		for (int i = 0; i < _baseCount; ++i) {
			anyEarly |= _r[i].early;
			anyCold |= _r[i].cold;
		}
		for (int k = 0; k < _baseCount; ++k) {
			const Reagent* cur = nullptr;
			const Reagent* prev = nullptr;
			for (int i = 0; i < _baseCount; ++i) {
				if (_r[i].order == k) {
					cur = &_r[i];
				} else if (_r[i].order == k - 1) {
					prev = &_r[i];
				}
			}
			if (!cur) {
				continue;
			}
			++added;
			if (!cur->early && !cur->cold) {
				++timely;
			}
			if (prev) {
				++pairs;
				// Compara por faixa de dureza (Duro >= Médio >= Macio): ingredientes da mesma faixa empatam sem penalidade
				if (HardnessTier(prev->hardness) >= HardnessTier(cur->hardness)) {
					++right;
				}
			}
		}
		const double orderScore = pairs ? static_cast<double>(right) / pairs : 1.0;
		const double timing = added ? static_cast<double>(timely) / added : 0.0;
		double order = added ? orderScore * 0.5 + timing * 0.5 : 0.0;
		if (anyEarly || anyCold || orderScore < 0.99) {
			order = m::Min(order, 0.55);
		}
		const char*  orderWhy = "Each in its turn";
		if (orderScore < 0.99) {
			orderWhy = "Soft before hard";
		} else if (timing < 0.99) {
			orderWhy = anyCold ? "Into cold water" : "Rushed in together";
		}
		lines[3] = { "The order", orderWhy, order };

		double heat = m::Max(0.0, _heat.Score() - _scorch * 0.04);
		lines[4] = { "The heat", _scorch > 1.0 ? "Boiled too hard" : _heat.Verdict(), heat };

		lines[5] = { "The steep", _steep >= 0.95 ? "Steeped through" : (_steep >= 0.6 ? "Not quite steeped" : "Hardly steeped"), _steep };

		const char* cutWhy = _baseCutWhy;
		double cut = _baseDone ? _baseCut : ComputeCurrentCut(_heads, _tails, 2.5, cutWhy);
		lines[6] = { "The distillate", cutWhy, cut };

		// Avaliação das etapas pós-poção (isoladas do ciclo base)
		double processFloor = 1.0;
		if (_spec.stabilize) {
			const double stabScore = _stabDone
				? m::Clamp(_stabHeat.Score() * 0.78 + _stabProgress * 0.22 - _stabShock * 0.08 - _stabFreeze * 0.08, 0.0, 1.0)
				: m::Clamp(_stabProgress * 0.35, 0.0, 0.35);
			const char* stabWhy = !_stabDone ? "Unstable infusion" :
				_stabShock > 1.2 ? "Thermal shock during stabilization" :
				_stabFreeze > 1.2 ? "Crystallized in the ice bath" :
				stabScore >= 0.85 ? "Steady thermal balance" :
				stabScore >= 0.55 ? "Slight thermal drift" : "Unstable infusion";
			lines[7] = { "Stabilization", stabWhy, stabScore };
			w[7] = 1.2;
			processFloor = m::Min(processFloor, stabScore);
		}
		if (_spec.purify) {
			const double purScore = _purifyDone ? _purifyScore : 0.0;
			const char* purWhy = !_purifyDone ? "Purification not completed" :
				_purifyOverheat > 1.0 ? "Filtered too fast: impurities passed" :
				purScore >= 0.85 ? "Crystal-clear filtration" :
				purScore >= 0.55 ? "Trace impurities left" : "Clouded purification";
			lines[8] = { "Purification", purWhy, purScore };
			w[8] = 1.3;
			processFloor = m::Min(processFloor, purScore);
		}
		if (_spec.concentrate) {
			double rgPart = 1.0;
			if (_reagentIdx >= 0 && _reagentIdx < _n) {
				rgPart = _r[_reagentIdx].GrindScore(_grindTol) * 0.6 + _r[_reagentIdx].DoseScore() * 0.4;
			}
			const double heatPart = _concHeat.time > 0.0 ? _concHeat.Score() : 0.0;
			const double stirPart = _stirTime > 0.0 ? m::Clamp(_stirInZone / _stirTime, 0.0, 1.0) : 0.0;
			const double concScore = _concDone
				? m::Clamp(rgPart * 0.25 + heatPart * 0.35 + stirPart * 0.40 - _concScorch * 0.06 - _concOverStir * 0.04, 0.0, 1.0)
				: m::Clamp(_concProgress * 0.30, 0.0, 0.30);
			const char* concWhy = !_concDone ? "Not reduced enough" :
				_concScorch > 1.2 ? "Scorched during reduction" :
				_concOverStir > 1.8 ? "Foamed from frantic stirring" :
				concScore >= 0.85 ? "Clean thermal reduction" : "Uneven reduction";
			lines[9] = { "Concentration", concWhy, concScore };
			w[9] = 1.2;
			processFloor = m::Min(processFloor, concScore);
		}

		Result res = Grade(lines, w, 10, 6, a_maxBonus, a_failedPenalty, _failThreshold, _masterThreshold);
		if (res.rank == Rank::Master && (anyEarly || anyCold || (w[3] > 0.0 && orderScore < 0.99))) {
			res.rank = Rank::Expert;
			res.bonus = RankBonus(res.rank, a_maxBonus, a_failedPenalty);
		}
		if (HasAnyRefinement() && processFloor < 0.35) {
			res.rank = Rank::Failed;
			res.bonus = RankBonus(res.rank, a_maxBonus, a_failedPenalty);
		}
		return res;
	}
}
