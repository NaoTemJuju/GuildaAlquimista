#include "Runtime.h"
#include <RE/A/AlchemyItem.h>
#include <RE/B/BGSCreatedObjectManager.h>
#include <RE/E/EffectSetting.h>
#include <RE/M/MagicCaster.h>
#include <RE/S/SendHUDMessage.h>

#include <algorithm>
#include <cctype>
#include <mutex>
#include <unordered_map>
#include <unordered_set>

namespace GA {
Config config;
RE::TESObjectACTI* workbench{};
RE::TESBoundObject* portableKit{};

namespace {
RE::TESForm* ResolveFormKey(std::string_view key)
{
    const auto parsed = Bridge::ParseFormKey(key);
    if (!parsed) return nullptr;
    auto* handler = RE::TESDataHandler::GetSingleton();
    return handler ? handler->LookupForm(parsed->localFormId, parsed->pluginName) : nullptr;
}

template <class T>
struct CreatedObjectPolicy {
    static void Acquire(T* ptr)
    {
        if (!ptr) return;
        auto* mgr = RE::BGSCreatedObjectManager::GetSingleton();
        if (mgr && ptr->IsDynamicForm() && ptr->Is(RE::FormType::AlchemyItem)) {
            using Fn = void (*)(RE::BGSCreatedObjectManager*, RE::AlchemyItem*);
            static REL::Relocation<Fn> incRef{RELOCATION_ID(35268, 36170)};
            incRef(mgr, static_cast<RE::AlchemyItem*>(ptr));
        }
    }

    static void Release(T* ptr)
    {
        if (!ptr) return;
        auto* mgr = RE::BGSCreatedObjectManager::GetSingleton();
        if (mgr && ptr->IsDynamicForm() && ptr->Is(RE::FormType::AlchemyItem)) {
            using Fn = void (*)(RE::BGSCreatedObjectManager*, RE::AlchemyItem*);
            static REL::Relocation<Fn> decRef{RELOCATION_ID(35269, 36171)};
            decRef(mgr, static_cast<RE::AlchemyItem*>(ptr));
        }
    }
};

using CreatedPotionPtr = RE::BSTSmartPointer<RE::AlchemyItem, CreatedObjectPolicy>;

std::array<CreatedPotionPtr, 8> g_recentCraftedForms{};
std::size_t g_recentCraftedCursor{0};

void RetainTransientForm(const CreatedPotionPtr& ref)
{
    g_recentCraftedForms[g_recentCraftedCursor % g_recentCraftedForms.size()] = ref;
    g_recentCraftedCursor += 1;
}

bool ApplyCraftedSpecNow(const Json& spec)
{
    auto* player = RE::PlayerCharacter::GetSingleton();
    auto* manager = RE::BGSCreatedObjectManager::GetSingleton();
    auto* handler = RE::TESDataHandler::GetSingleton();
    if (!player || !manager || !handler) return false;
    if (!spec.contains("effects") || !spec["effects"].is_array()) return false;

    RE::BSTArray<RE::Effect> effects;
    for (const auto& item : spec["effects"]) {
        if (!item.is_object()) continue;
        const std::string plugin = item.value("plugin", "");
        const std::uint32_t localId = item.value("localFormId", std::uint32_t{0});
        if (plugin.empty() || localId == 0) continue;
        auto* mgef = handler->LookupForm<RE::EffectSetting>(localId, plugin);
        if (!mgef) {
            logga::warn("ApplyCrafted: MGEF nao encontrado {:06X} em {}", localId, plugin);
            continue;
        }
        const float mag = item.value("magnitude", 0.0f);
        const std::uint32_t dur = item.value("duration", std::uint32_t{0});
        const std::uint32_t area = item.value("area", std::uint32_t{0});
        effects.emplace_back();
        auto& eff = effects.back();
        eff.baseEffect = mgef;
        eff.effectItem.magnitude = mag;
        eff.effectItem.duration = dur;
        eff.effectItem.area = area;
        const float magFactor = mag > 1.0f ? mag : 1.0f;
        const float durFactor = dur > 0 ? static_cast<float>(dur) / 10.0f : 1.0f;
        eff.cost = mgef->data.baseCost * std::pow(magFactor * durFactor, 1.1f);
    }
    if (effects.empty()) return false;

    const std::string name = spec.value("name", "");
    const bool isPoison = spec.value("poison", false);

    if (isPoison) {
        CreatedPotionPtr created;
        using AddPoisonFunction = void (*)(
            RE::BGSCreatedObjectManager*,
            CreatedPotionPtr&,
            RE::BSTArray<RE::Effect>&);
        static REL::Relocation<AddPoisonFunction> addPoison{RELOCATION_ID(35266, 36168)};
        addPoison(manager, created, effects);
        auto* product = created.get();
        if (!product) return false;
        if (!name.empty()) product->SetFullName(name.c_str());

        auto* entry = player->GetEquippedEntryData(false);
        if (!entry || !entry->object || !entry->object->IsWeapon()) {
            entry = player->GetEquippedEntryData(true);
        }
        if (!entry || !entry->object || !entry->object->IsWeapon()) {
            RE::SendHUDMessage::ShowHUDMessage("Empunhe uma arma para aplicar o veneno.");
            return false;
        }
        RetainTransientForm(created);
        entry->PoisonObject(product, 1);
        const std::string msg = "Veneno aplicado: " + (name.empty() ? std::string("Veneno") : name);
        RE::SendHUDMessage::ShowHUDMessage(msg.c_str());
        logga::info("ApplyCrafted poison OK ({} efeitos, FormID={:08X}, arma={}).",
            effects.size(), product->GetFormID(), entry->object->GetName());
        return true;
    }

    CreatedPotionPtr created;
    using AddPotionFunction = void (*)(
        RE::BGSCreatedObjectManager*,
        CreatedPotionPtr&,
        RE::BSTArray<RE::Effect>&);
    static REL::Relocation<AddPotionFunction> addPotion{RELOCATION_ID(35265, 36167)};
    addPotion(manager, created, effects);
    auto* product = created.get();
    if (!product) return false;
    if (!name.empty()) product->SetFullName(name.c_str());
    RetainTransientForm(created);
    if (auto* caster = player->GetMagicCaster(RE::MagicSystem::CastingSource::kInstant)) {
        caster->CastSpellImmediate(product, false, player, 1.0f, false, 0.0f, player);
        logga::info("ApplyCrafted potion OK via CastSpellImmediate ({} efeitos, FormID={:08X}, nome={}).",
            effects.size(), product->GetFormID(), name);
        return true;
    }
    const bool drank = player->DrinkPotion(product, nullptr);
    logga::info("ApplyCrafted potion fallback DrinkPotion ({} efeitos, FormID={:08X}, drank={}).",
        effects.size(), product->GetFormID(), drank);
    return drank;
}

class CraftedPotionSink final : public RE::BSTEventSink<SKSE::ModCallbackEvent> {
public:
    RE::BSEventNotifyControl ProcessEvent(
        const SKSE::ModCallbackEvent* event,
        RE::BSTEventSource<SKSE::ModCallbackEvent>*) override
    {
        if (!event || event->eventName != "AetheriusAlchemy.ApplyCrafted") {
            return RE::BSEventNotifyControl::kContinue;
        }
        auto parsed = Json::parse(event->strArg.c_str(), nullptr, false);
        if (parsed.is_discarded() || !parsed.is_object()) {
            logga::warn("ApplyCrafted: payload JSON invalido.");
            return RE::BSEventNotifyControl::kContinue;
        }
        if (auto* tasks = SKSE::GetTaskInterface()) {
            tasks->AddTask([spec = std::move(parsed)]() {
                ApplyCraftedSpecNow(spec);
            });
        }
        return RE::BSEventNotifyControl::kContinue;
    }
};

CraftedPotionSink g_craftedPotionSink;

std::mutex g_toxicityMutex;
std::unordered_map<std::string, int> g_effectTiers;
std::unordered_set<std::string> g_ignoredItems{"guildalchemy.esp|000811", "dawnguard.esm|018ef3"};
std::unordered_map<std::string, int> g_itemTierOverrides{
    {"guildalchemy.esp|00081e", 5},
    {"guildalchemy.esp|000831", 5},
};
std::unordered_map<std::string, int> g_craftedPotionTiers;
int g_unknownEffectTier{5};

std::string AsciiToLower(std::string_view input)
{
    std::string out;
    out.reserve(input.size());
    for (unsigned char ch : input) {
        out.push_back(static_cast<char>(std::tolower(ch)));
    }
    return out;
}

std::string NormalizeStableKey(std::string_view raw)
{
    if (const auto parsed = Bridge::ParseFormKey(raw)) {
        return AsciiToLower(parsed->ToStableString());
    }
    return AsciiToLower(raw);
}

std::string NormalizePotionName(std::string_view name)
{
    while (!name.empty() && std::isspace(static_cast<unsigned char>(name.front()))) {
        name.remove_prefix(1);
    }
    while (!name.empty() && std::isspace(static_cast<unsigned char>(name.back()))) {
        name.remove_suffix(1);
    }
    if (name.size() > 120) {
        name = name.substr(0, 120);
    }
    return std::string(name);
}

std::optional<std::string> GetNormalizedFormKey(const RE::TESForm* form)
{
    if (!form) return std::nullopt;
    if (const auto* file = form->GetFile(0)) {
        Bridge::FormKey fk{std::string(file->GetFilename()), form->GetLocalFormID()};
        return AsciiToLower(fk.ToStableString());
    }
    return std::nullopt;
}

class ToxicitySyncSink final : public RE::BSTEventSink<SKSE::ModCallbackEvent> {
public:
    RE::BSEventNotifyControl ProcessEvent(
        const SKSE::ModCallbackEvent* event,
        RE::BSTEventSource<SKSE::ModCallbackEvent>*) override
    {
        if (!event || event->eventName != "AetheriusAlchemy.SyncToxicityMap") {
            return RE::BSEventNotifyControl::kContinue;
        }
        auto parsed = Json::parse(event->strArg.c_str(), nullptr, false);
        if (parsed.is_discarded() || !parsed.is_object()) {
            logga::warn("SyncToxicityMap: payload JSON invalido.");
            return RE::BSEventNotifyControl::kContinue;
        }
        std::lock_guard<std::mutex> lock(g_toxicityMutex);
        if (parsed.value("reset", false)) {
            g_craftedPotionTiers.clear();
        }
        if (parsed.contains("items") && parsed["items"].is_array()) {
            std::size_t applied = 0;
            for (const auto& entry : parsed["items"]) {
                if (!entry.is_object()) continue;
                const auto rawKey = entry.value("k", std::string{});
                const auto rawName = entry.value("n", std::string{});
                const int rawTier = entry.value("t", 0);
                if (rawKey.empty() || rawName.empty() || rawTier < 1 || rawTier > 5) continue;
                const auto normKey = NormalizeStableKey(rawKey);
                const auto normName = NormalizePotionName(rawName);
                if (normKey.empty() || normName.empty()) continue;
                g_craftedPotionTiers[normKey + "|" + normName] = std::clamp(rawTier, 1, 5);
                applied++;
            }
            logga::debug("SyncToxicityMap: {} entrada(s) sincronizada(s) (total {}).", applied, g_craftedPotionTiers.size());
        }
        return RE::BSEventNotifyControl::kContinue;
    }
};

ToxicitySyncSink g_toxicitySyncSink;
}

bool LoadConfig()
{
    try {
        std::ifstream file("Data/SKSE/Plugins/GuildAlchemy.json");
        if (!file) {
            logga::warn("GuildAlchemy.json ausente; usando configuracao padrao da ponte de bancada.");
            return true;
        }
        file >> config.document;
        config.debug = config.document.value("debug", false);
        config.interceptAllAlchemyBenches = config.document.value("interceptAllAlchemyBenches", true);
        if (config.document.contains("workbench") && config.document["workbench"].is_string()) {
            config.workbenchKey = config.document["workbench"].get<std::string>();
        } else if (config.document.contains("forms") && config.document["forms"].is_object()) {
            config.workbenchKey = config.document["forms"].value("workbench", config.workbenchKey);
        }
        if (config.document.contains("portableKit") && config.document["portableKit"].is_string()) {
            config.portableKitKey = config.document["portableKit"].get<std::string>();
        } else if (config.document.contains("forms") && config.document["forms"].is_object()) {
            config.portableKitKey = config.document["forms"].value("portableKit", config.portableKitKey);
        }
        config.activationEvent = config.document.value("activationEvent", config.activationEvent);
        if (config.activationEvent.empty() || config.activationEvent.size() > 64) {
            throw std::runtime_error("activationEvent invalido");
        }
        config.portableKitEvent = config.document.value("portableKitEvent", config.portableKitEvent);
        if (config.portableKitEvent.empty() || config.portableKitEvent.size() > 64) {
            throw std::runtime_error("portableKitEvent invalido");
        }
        spdlog::set_level(config.debug ? spdlog::level::debug : spdlog::level::info);
        return true;
    } catch (const std::exception& error) {
        logga::error("Config: {}", error.what());
        return false;
    }
}

bool ResolveForms()
{
    auto* kitBase = ResolveFormKey(config.portableKitKey);
    portableKit = kitBase ? kitBase->As<RE::TESBoundObject>() : nullptr;
    if (portableKit) {
        logga::info("Kit alquimico portatil resolvido: {:08X} ({}).", portableKit->GetFormID(), config.portableKitKey);
    } else {
        logga::warn("Kit alquimico portatil '{}' nao encontrado; atalho MISC no inventario ficara inativo.", config.portableKitKey);
    }

    auto* base = ResolveFormKey(config.workbenchKey);
    workbench = base ? base->As<RE::TESObjectACTI>() : nullptr;
    if (workbench) {
        logga::info("Bancada ACTI opcional resolvida: {:08X} ({}).", workbench->GetFormID(), config.workbenchKey);
    } else if (!config.interceptAllAlchemyBenches) {
        logga::warn("Bancada ACTI '{}' nao encontrada e interceptAllAlchemyBenches=false; ativacao fisica ficara inativa.", config.workbenchKey);
        return false;
    } else {
        logga::info("Interceptacao global de bancadas de alquimia (FURN WBDT kAlchemy) habilitada sem necessidade de ESP.");
    }
    return true;
}

void RegisterCraftedPotionSink()
{
    static bool registered = false;
    if (registered) return;
    if (auto* src = SKSE::GetModCallbackEventSource()) {
        src->AddEventSink(&g_craftedPotionSink);
        registered = true;
        logga::info("Listener ModEvent AetheriusAlchemy.ApplyCrafted registrado.");
    }
}

bool LoadToxicityTiers()
{
    std::lock_guard<std::mutex> lock(g_toxicityMutex);
    g_effectTiers.clear();
    g_ignoredItems = {"guildalchemy.esp|000811", "dawnguard.esm|018ef3"};
    g_itemTierOverrides = {
        {"guildalchemy.esp|00081e", 5},
        {"guildalchemy.esp|000831", 5},
    };
    g_unknownEffectTier = 5;

    try {
        std::ifstream file("Data/SKSE/Plugins/GuildAlchemy_Tiers.json");
        if (!file) {
            logga::warn("GuildAlchemy_Tiers.json ausente; usando overrides padrao e fallback tier 5.");
            return false;
        }
        Json doc;
        file >> doc;
        g_unknownEffectTier = std::clamp(doc.value("unknownEffectTier", 5), 1, 5);
        if (doc.contains("ignoreItems") && doc["ignoreItems"].is_array()) {
            for (const auto& item : doc["ignoreItems"]) {
                if (item.is_string()) {
                    const auto norm = NormalizeStableKey(item.get<std::string>());
                    if (!norm.empty()) g_ignoredItems.insert(norm);
                }
            }
        }
        if (doc.contains("itemTierOverrides") && doc["itemTierOverrides"].is_object()) {
            for (const auto& [k, v] : doc["itemTierOverrides"].items()) {
                if (!v.is_number_integer()) continue;
                const auto norm = NormalizeStableKey(k);
                if (!norm.empty()) {
                    g_itemTierOverrides[norm] = std::clamp(v.get<int>(), 1, 5);
                }
            }
        }
        if (doc.contains("effects") && doc["effects"].is_object()) {
            for (const auto& [k, v] : doc["effects"].items()) {
                if (!v.is_number_integer()) continue;
                const auto norm = NormalizeStableKey(k);
                if (!norm.empty()) {
                    g_effectTiers[norm] = std::clamp(v.get<int>(), 1, 5);
                }
            }
        }
        logga::info("GuildAlchemy_Tiers.json carregado ({} efeitos, {} overrides, {} ignorados).",
            g_effectTiers.size(), g_itemTierOverrides.size(), g_ignoredItems.size());
        return true;
    } catch (const std::exception& error) {
        logga::error("GuildAlchemy_Tiers.json invalido: {}", error.what());
        return false;
    }
}

void RegisterToxicitySyncSink()
{
    static bool registered = false;
    if (registered) return;
    if (auto* src = SKSE::GetModCallbackEventSource()) {
        src->AddEventSink(&g_toxicitySyncSink);
        registered = true;
        logga::info("Listener ModEvent AetheriusAlchemy.SyncToxicityMap registrado.");
    }
}

std::optional<int> ResolvePotionToxicityTier(const RE::TESForm* form, const char* displayName)
{
    if (!form) return std::nullopt;
    const auto* alch = form->As<RE::AlchemyItem>();
    if (!alch || alch->IsPoison() || alch->IsFood() || alch->effects.empty()) {
        return std::nullopt;
    }

    const auto itemKey = GetNormalizedFormKey(alch);
    std::lock_guard<std::mutex> lock(g_toxicityMutex);

    if (itemKey) {
        if (g_ignoredItems.contains(*itemKey)) {
            return std::nullopt;
        }
        if (const auto ovIt = g_itemTierOverrides.find(*itemKey); ovIt != g_itemTierOverrides.end()) {
            return ovIt->second;
        }
        if (displayName && *displayName) {
            const auto normName = NormalizePotionName(displayName);
            if (!normName.empty()) {
                const auto craftedKey = *itemKey + "|" + normName;
                if (const auto cIt = g_craftedPotionTiers.find(craftedKey); cIt != g_craftedPotionTiers.end()) {
                    return cIt->second;
                }
            }
        }
    }

    int maxTier = 0;
    for (const auto* eff : alch->effects) {
        if (!eff || !eff->baseEffect) continue;
        const auto mgefKey = GetNormalizedFormKey(eff->baseEffect);
        int tier = g_unknownEffectTier;
        if (mgefKey) {
            if (const auto eIt = g_effectTiers.find(*mgefKey); eIt != g_effectTiers.end()) {
                tier = eIt->second;
            }
        }
        if (tier > maxTier) {
            maxTier = tier;
        }
    }

    if (maxTier <= 0) {
        return std::nullopt;
    }
    return std::clamp(maxTier, 1, 5);
}
}
