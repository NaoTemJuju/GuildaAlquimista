#pragma once
#include "PCH.h"
#include "BridgeProtocol.h"

namespace GA {
struct Config {
    Json document;
    bool debug{};
    bool interceptAllAlchemyBenches{true};
    std::string workbenchKey{"000800:GuildAlchemy.esp"};
    std::string activationEvent{"AetheriusAlchemy.WorkbenchActivated"};
    std::string portableKitKey{"00080F:GuildAlchemy.esp"};
    std::string portableKitEvent{"AetheriusAlchemy.PortableKitActivated"};
};

extern Config config;
extern RE::TESObjectACTI* workbench;
extern RE::TESBoundObject* portableKit;

bool LoadConfig();
bool LoadToxicityTiers();
bool ResolveForms();
void RegisterActivationSink();
void InstallPortableKitHook();
void InstallItemCardHook();
void RegisterCraftedPotionSink();
void RegisterToxicitySyncSink();
std::optional<int> ResolvePotionToxicityTier(const RE::TESForm* form, const char* displayName);
}
