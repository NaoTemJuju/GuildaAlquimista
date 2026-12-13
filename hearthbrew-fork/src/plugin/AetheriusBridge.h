// Hearthbrew (Aetherius Fork) - bridge SKSE ModCallbackEvent <-> SkyMP Client
// Copyright (C) 2026 evodube / Aetherius Lore. GPL-3.0 (LICENSE.txt).
#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "../sim/Lab.h"

namespace AetheriusBridge
{
	struct IngredientRef
	{
		std::string   plugin;
		std::uint32_t localFormId = 0;
		std::string   name;
	};

	struct Session
	{
		std::string                sessionId;
		std::string                token;
		std::string                productName;
		std::string                formulaMode;
		bool                       incompatible = false;
		bool                       poison = false;
		int                        tier = 1;
		int                        operations = 1;
		std::string                bottleType = "normal";
		bool                       stabilize = false;
		bool                       purify = false;
		bool                       concentrate = false;
		bool                       hasReagent = false;
		IngredientRef              reagent{};
		std::vector<IngredientRef> ingredients;
	};

	void Register();
	void SendResult(const Session& a_session, bool a_completed, bool a_cancelled, const hb::Result& a_result, std::int64_t a_elapsedMs, const std::string& a_cancelReason = "");
}
