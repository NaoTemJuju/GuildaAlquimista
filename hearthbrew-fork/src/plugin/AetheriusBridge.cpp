// Hearthbrew (Aetherius Fork) - bridge SKSE ModCallbackEvent <-> SkyMP Client
// Copyright (C) 2026 evodube / Aetherius Lore. GPL-3.0 (LICENSE.txt).
#include "AetheriusBridge.h"

#include "Brew.h"

#include <nlohmann/json.hpp>

namespace AetheriusBridge
{
	namespace
	{
		using Json = nlohmann::json;

		constexpr std::string_view kStartEvent  = "AetheriusAlchemy.StartMinigame";
		constexpr std::string_view kCancelEvent = "AetheriusAlchemy.CancelMinigame";
		constexpr const char*      kResultEvent = "AetheriusAlchemy.MinigameResult";

		class MinigameEventSink final : public RE::BSTEventSink<SKSE::ModCallbackEvent>
		{
		public:
			RE::BSEventNotifyControl ProcessEvent(
				const SKSE::ModCallbackEvent* a_event,
				RE::BSTEventSource<SKSE::ModCallbackEvent>*) override
			{
				if (!a_event) {
					return RE::BSEventNotifyControl::kContinue;
				}
				const std::string_view evName = a_event->eventName.c_str() ? a_event->eventName.c_str() : "";
				if (evName == kCancelEvent) {
					const std::string reason = a_event->strArg.c_str() && *a_event->strArg.c_str() ? a_event->strArg.c_str() : "cancelled_by_client";
					if (auto* tasks = SKSE::GetTaskInterface()) {
						tasks->AddTask([reason]() {
							Brew::CancelAetheriusSession(reason.c_str());
						});
					}
					return RE::BSEventNotifyControl::kContinue;
				}
				if (evName != kStartEvent) {
					return RE::BSEventNotifyControl::kContinue;
				}

				const char* raw = a_event->strArg.c_str();
				auto parsed = Json::parse(raw ? raw : "", nullptr, false);
				if (parsed.is_discarded() || !parsed.is_object()) {
					spdlog::warn("[AetheriusBridge] Payload JSON invalido em {}", kStartEvent);
					return RE::BSEventNotifyControl::kContinue;
				}

				Session s;
				s.sessionId    = parsed.value("sessionId", "");
				s.token        = parsed.value("token", "");
				s.productName  = parsed.value("productName", "Poção Alquímica");
				s.formulaMode  = parsed.value("formulaMode", "");
				s.incompatible = parsed.value("incompatible", false);
				s.poison       = parsed.value("poison", false);
				s.tier        = std::clamp(parsed.value("tier", 1), 1, 5);
				s.operations  = std::clamp(parsed.value("operations", 1), 1, 5);
				s.bottleType  = parsed.value("bottleType", "normal");

				if (parsed.contains("processes") && parsed["processes"].is_object()) {
					const auto& pr = parsed["processes"];
					s.stabilize   = pr.value("stabilize", false);
					s.purify      = pr.value("purify", false);
					s.concentrate = pr.value("concentrate", false);
				}

				if (parsed.contains("reagent") && parsed["reagent"].is_object()) {
					const auto& rg = parsed["reagent"];
					s.reagent.plugin      = rg.value("plugin", "");
					s.reagent.localFormId = rg.value("localFormId", std::uint32_t{ 0 });
					s.reagent.name        = rg.value("name", "");
					s.hasReagent          = !s.reagent.name.empty();
				}

				if (parsed.contains("ingredients") && parsed["ingredients"].is_array()) {
					for (const auto& item : parsed["ingredients"]) {
						if (!item.is_object()) {
							continue;
						}
						IngredientRef ref;
						ref.plugin      = item.value("plugin", "");
						ref.localFormId = item.value("localFormId", std::uint32_t{ 0 });
						ref.name        = item.value("name", "Ingrediente");
						if (!ref.name.empty()) {
							s.ingredients.push_back(std::move(ref));
						}
					}
				}

				if (s.sessionId.empty() || s.ingredients.size() < 2) {
					spdlog::warn("[AetheriusBridge] Sessao incompleta: id='{}', ings={}", s.sessionId, s.ingredients.size());
					return RE::BSEventNotifyControl::kContinue;
				}

				spdlog::info("[AetheriusBridge] Iniciando sessao {} ('{}', T{}, ops={}, stab={}, pur={}, conc={}, ings={})",
					s.sessionId, s.productName, s.tier, s.operations, s.stabilize, s.purify, s.concentrate, s.ingredients.size());

				if (auto* tasks = SKSE::GetTaskInterface()) {
					tasks->AddTask([session = std::move(s)]() {
						Brew::StartAetheriusSession(session);
					});
				}
				return RE::BSEventNotifyControl::kContinue;
			}
		};

		MinigameEventSink g_sink;
		bool              g_registered = false;
	}

	void Register()
	{
		if (g_registered) {
			return;
		}
		if (auto* src = SKSE::GetModCallbackEventSource()) {
			src->AddEventSink(&g_sink);
			g_registered = true;
			spdlog::info("[AetheriusBridge] Listener ModEvent registrado ({}, {})", kStartEvent, kCancelEvent);
		} else {
			spdlog::error("[AetheriusBridge] ModCallbackEventSource indisponivel!");
		}
	}

	void SendResult(const Session& a_session, bool a_completed, bool a_cancelled, const hb::Result& a_result, std::int64_t a_elapsedMs, const std::string& a_cancelReason)
	{
		auto* src = SKSE::GetModCallbackEventSource();
		if (!src) {
			spdlog::error("[AetheriusBridge] Nao foi possivel enviar {}: source nulo", kResultEvent);
			return;
		}

		Json out;
		out["sessionId"] = a_session.sessionId;
		out["token"]     = a_session.token;
		out["completed"] = a_completed;
		out["cancelled"] = a_cancelled;
		out["rank"]      = a_cancelled ? "Cancelled" : hb::RankName(a_result.rank);
		out["quality"]   = a_result.quality;
		out["elapsedMs"] = a_elapsedMs;
		out["tier"]      = a_session.tier;
		if (!a_cancelReason.empty()) {
			out["reason"] = a_cancelReason;
		}

		Json lines = Json::array();
		for (int i = 0; i < a_result.count; ++i) {
			lines.push_back({
				{ "label", a_result.lines[i].label ? a_result.lines[i].label : "" },
				{ "verdict", a_result.lines[i].verdict ? a_result.lines[i].verdict : "" },
				{ "score", a_result.lines[i].score }
			});
		}
		out["lines"] = std::move(lines);

		const std::string payload = out.dump();
		SKSE::ModCallbackEvent ev{};
		ev.eventName = kResultEvent;
		ev.strArg    = payload.c_str();
		ev.numArg    = static_cast<float>(a_result.quality);
		ev.sender    = RE::PlayerCharacter::GetSingleton();
		src->SendEvent(&ev);

		spdlog::info("[AetheriusBridge] {} enviado (session={}, completed={}, cancelled={}, rank={}, quality={:.2f}, elapsed={}ms)",
			kResultEvent, a_session.sessionId, a_completed, a_cancelled,
			a_cancelled ? "Cancelled" : hb::RankName(a_result.rank), a_result.quality, a_elapsedMs);
	}
}
