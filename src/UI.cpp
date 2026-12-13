#include "Runtime.h"

#include <chrono>

namespace GA {
namespace Detail {
bool InstallReplaceHook(void* targetFn, void* replacementFn, void** origFn, int* outStatus);
}

namespace {
bool sinkRegistered{};
bool menuSinkRegistered{};
bool portableKitHookInstalled{};
bool itemCardHookInstalled{};
std::chrono::steady_clock::time_point suppressCraftingUntil{};

using SetItemFn = void (*)(RE::ItemCard*, const RE::InventoryEntryData*, bool);
using SetFormFn = void (*)(RE::ItemCard*, const RE::TESForm*);

SetItemFn g_origSetItem{nullptr};
SetFormFn g_origSetForm{nullptr};
thread_local int g_itemCardSetItemDepth{0};

const char* ToxicityLabelForTier(int tier)
{
    switch (tier) {
    case 1: return "Toxicidade: Leve";
    case 2: return "Toxicidade: Moderada";
    case 3: return "Toxicidade: Alta";
    case 4: return "Toxicidade: Severa";
    default: return "Toxicidade: Extrema";
    }
}

void AppendToxicityToItemCard(RE::ItemCard* itemCard, const RE::TESForm* form, const char* displayName)
{
    if (!itemCard || !itemCard->view || !itemCard->obj.IsObject() || !form) return;
    const auto tier = ResolvePotionToxicityTier(form, displayName);
    if (!tier) return;

    RE::GFxValue effectsVal;
    std::string current;
    if (itemCard->obj.GetMember("effects", &effectsVal) && effectsVal.IsString() && effectsVal.GetString()) {
        current = effectsVal.GetString();
    }
    if (current.find("Toxicidade:") != std::string::npos) {
        return;
    }

    std::string updated = std::move(current);
    if (!updated.empty() && updated.back() != '\n') {
        updated.push_back('\n');
    }
    updated += ToxicityLabelForTier(*tier);

    RE::GFxValue nextVal;
    itemCard->view->CreateString(&nextVal, updated.c_str());
    itemCard->obj.SetMember("effects", nextVal);
}

void AppendWeaponPoisonToItemCard(RE::ItemCard* itemCard, const RE::InventoryEntryData* item)
{
    if (!itemCard || !itemCard->view || !itemCard->obj.IsObject() || !item || !item->object) return;
    if (!item->object->IsWeapon() || !item->extraLists) return;

    RE::ExtraPoison* foundPoison = nullptr;
    for (auto* xList : *item->extraLists) {
        if (!xList) continue;
        if (auto* xp = xList->GetByType<RE::ExtraPoison>(); xp && xp->poison && xp->count > 0) {
            foundPoison = xp;
            break;
        }
    }
    if (!foundPoison || !foundPoison->poison || foundPoison->count == 0) return;

    const char* rawName = foundPoison->poison->GetName();
    std::string poisonName = (rawName && rawName[0]) ? rawName : "Veneno";
    const auto charges = foundPoison->count;
    std::string line = "Veneno: " + poisonName + " (" + std::to_string(charges) + (charges == 1 ? " golpe)" : " golpes)");

    RE::GFxValue effectsVal;
    std::string current;
    if (itemCard->obj.GetMember("effects", &effectsVal) && effectsVal.IsString() && effectsVal.GetString()) {
        current = effectsVal.GetString();
    }
    if (current.find("Veneno:") != std::string::npos) {
        return;
    }

    std::string updated = std::move(current);
    if (!updated.empty() && updated.back() != '\n') {
        updated.push_back('\n');
    }
    updated += line;

    RE::GFxValue nextVal;
    itemCard->view->CreateString(&nextVal, updated.c_str());
    itemCard->obj.SetMember("effects", nextVal);
}

void HookSetItem(RE::ItemCard* a_this, const RE::InventoryEntryData* a_item, bool a_ignoreStolen)
{
    struct DepthGuard {
        DepthGuard() { ++g_itemCardSetItemDepth; }
        ~DepthGuard() { --g_itemCardSetItemDepth; }
    } guard;

    if (g_origSetItem) {
        g_origSetItem(a_this, a_item, a_ignoreStolen);
    }
    if (!a_item) return;
    const auto* form = a_item->object;
    const char* displayName = const_cast<RE::InventoryEntryData*>(a_item)->GetDisplayName();
    AppendToxicityToItemCard(a_this, form, displayName);
    AppendWeaponPoisonToItemCard(a_this, a_item);
}

void HookSetForm(RE::ItemCard* a_this, const RE::TESForm* a_form)
{
    if (g_origSetForm) {
        g_origSetForm(a_this, a_form);
    }
    if (g_itemCardSetItemDepth > 0 || !a_form) return;
    AppendToxicityToItemCard(a_this, a_form, nullptr);
}

using EquipObjectFn = void (*)(
    RE::ActorEquipManager*,
    RE::Actor*,
    RE::TESBoundObject*,
    RE::ExtraDataList*,
    std::uint32_t,
    const RE::BGSEquipSlot*,
    bool,
    bool,
    bool,
    bool);

EquipObjectFn g_origEquipObject{nullptr};

void CloseInventoryMenusNow()
{
    auto* ui = RE::UI::GetSingleton();
    auto* queue = RE::UIMessageQueue::GetSingleton();
    if (!ui || !queue) return;
    if (ui->IsMenuOpen(RE::InventoryMenu::MENU_NAME)) {
        queue->AddMessage(RE::InventoryMenu::MENU_NAME, RE::UI_MESSAGE_TYPE::kHide, nullptr);
    }
    if (ui->IsMenuOpen(RE::FavoritesMenu::MENU_NAME)) {
        queue->AddMessage(RE::FavoritesMenu::MENU_NAME, RE::UI_MESSAGE_TYPE::kHide, nullptr);
    }
}

void NotifyPortableKitActivated()
{
    auto* source = SKSE::GetModCallbackEventSource();
    if (!source) {
        logga::warn("ModCallbackEventSource indisponivel; nao foi possivel notificar ativacao do kit portatil.");
        return;
    }
    std::string stableKey = config.portableKitKey;
    if (const auto parsed = Bridge::ParseFormKey(config.portableKitKey)) {
        stableKey = parsed->ToStableString();
    }
    const auto payload = Bridge::BuildActivationPayload(stableKey, 0);

    SKSE::ModCallbackEvent modEvent{};
    modEvent.eventName = config.portableKitEvent.c_str();
    modEvent.strArg = payload.c_str();
    modEvent.numArg = 0.0F;
    modEvent.sender = RE::PlayerCharacter::GetSingleton();
    source->SendEvent(&modEvent);

    logga::debug("ModCallbackEvent '{}' enviado: {}", config.portableKitEvent, payload);
}

void HookEquipObject(
    RE::ActorEquipManager* a_this,
    RE::Actor* a_actor,
    RE::TESBoundObject* a_object,
    RE::ExtraDataList* a_extraData,
    std::uint32_t a_count,
    const RE::BGSEquipSlot* a_slot,
    bool a_queueEquip,
    bool a_forceEquip,
    bool a_playSounds,
    bool a_applyNow)
{
    if (a_actor && a_actor->IsPlayerRef() && a_object && portableKit &&
        a_object->GetFormID() == portableKit->GetFormID()) {
        logga::debug("EquipObject interceptado para kit alquimico portatil ({:08X}).", a_object->GetFormID());
        if (auto* tasks = SKSE::GetTaskInterface()) {
            tasks->AddTask([]() {
                CloseInventoryMenusNow();
                NotifyPortableKitActivated();
            });
        } else {
            CloseInventoryMenusNow();
            NotifyPortableKitActivated();
        }
        return;
    }

    if (g_origEquipObject) {
        g_origEquipObject(a_this, a_actor, a_object, a_extraData, a_count, a_slot,
            a_queueEquip, a_forceEquip, a_playSounds, a_applyNow);
    }
}

void CloseVanillaCraftingMenu()
{
    auto* ui = RE::UI::GetSingleton();
    if (!ui || !ui->IsMenuOpen(RE::CraftingMenu::MENU_NAME)) return;
    if (auto* queue = RE::UIMessageQueue::GetSingleton()) {
        queue->AddMessage(RE::CraftingMenu::MENU_NAME, RE::UI_MESSAGE_TYPE::kHide, nullptr);
    }
    logga::debug("Crafting Menu vanilla fechado pela ponte GuildAlchemy.");
}

bool IsAlchemyWorkbench(RE::TESBoundObject* base)
{
    if (!base) return false;
    if (workbench && base == workbench) return true;
    if (!config.interceptAllAlchemyBenches) return false;
    if (const auto* furn = base->As<RE::TESFurniture>()) {
        const auto type = furn->workBenchData.benchType.get();
        return type == RE::TESFurniture::WorkBenchData::BenchType::kAlchemy ||
               type == RE::TESFurniture::WorkBenchData::BenchType::kAlchemyExperiment;
    }
    return false;
}

void NotifyClientAdapter(RE::TESObjectREFR* target)
{
    if (!target) return;
    auto* source = SKSE::GetModCallbackEventSource();
    if (!source) {
        logga::warn("ModCallbackEventSource indisponivel; nao foi possivel notificar abertura da bancada.");
        return;
    }
    const auto* base = target->GetBaseObject();
    std::string stableKey = config.workbenchKey;
    if (base && (!workbench || base != workbench)) {
        if (const auto* file = base->GetFile(0)) {
            Bridge::FormKey fk{std::string(file->GetFilename()), base->GetLocalFormID()};
            stableKey = fk.ToStableString();
        }
    } else if (const auto parsed = Bridge::ParseFormKey(config.workbenchKey)) {
        stableKey = parsed->ToStableString();
    }
    const auto payload = Bridge::BuildActivationPayload(stableKey, target->GetFormID());

    SKSE::ModCallbackEvent modEvent{};
    modEvent.eventName = config.activationEvent.c_str();
    modEvent.strArg = payload.c_str();
    modEvent.numArg = 0.0F;
    modEvent.sender = target;
    source->SendEvent(&modEvent);

    suppressCraftingUntil = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    CloseVanillaCraftingMenu();

    logga::debug("ModCallbackEvent '{}' enviado: {}", config.activationEvent, payload);
}

class CraftingMenuGuard final : public RE::BSTEventSink<RE::MenuOpenCloseEvent> {
public:
    RE::BSEventNotifyControl ProcessEvent(const RE::MenuOpenCloseEvent* event,
        RE::BSTEventSource<RE::MenuOpenCloseEvent>*) override
    {
        if (event && event->opening && event->menuName == RE::CraftingMenu::MENU_NAME &&
            std::chrono::steady_clock::now() <= suppressCraftingUntil) {
            if (auto* queue = RE::UIMessageQueue::GetSingleton()) {
                queue->AddMessage(RE::CraftingMenu::MENU_NAME, RE::UI_MESSAGE_TYPE::kHide, nullptr);
            }
            logga::debug("Crafting Menu vanilla interceptado na abertura e ocultado.");
        }
        return RE::BSEventNotifyControl::kContinue;
    }
};

CraftingMenuGuard craftingMenuGuard;

class ActivationSink final : public RE::BSTEventSink<RE::TESActivateEvent> {
public:
    RE::BSEventNotifyControl ProcessEvent(const RE::TESActivateEvent* event,
        RE::BSTEventSource<RE::TESActivateEvent>*) override
    {
        auto* player = RE::PlayerCharacter::GetSingleton();
        if (event && event->objectActivated && event->actionRef.get() == player &&
            IsAlchemyWorkbench(event->objectActivated->GetBaseObject())) {
            NotifyClientAdapter(event->objectActivated.get());
        }
        return RE::BSEventNotifyControl::kContinue;
    }
};

ActivationSink activationSink;
}

void RegisterActivationSink()
{
    if (!sinkRegistered) {
        if (auto* source = RE::ScriptEventSourceHolder::GetSingleton()) {
            source->AddEventSink<RE::TESActivateEvent>(std::addressof(activationSink));
            sinkRegistered = true;
            logga::info("Listener de ativacao de bancadas de alquimia registrado (somente sinalizacao ao shell AetheriusUI).");
        }
    }
    if (!menuSinkRegistered) {
        if (auto* ui = RE::UI::GetSingleton()) {
            ui->AddEventSink<RE::MenuOpenCloseEvent>(std::addressof(craftingMenuGuard));
            menuSinkRegistered = true;
            logga::info("Filtro de Crafting Menu vanilla registrado para bancadas de alquimia.");
        }
    }
}

void InstallPortableKitHook()
{
    if (portableKitHookInstalled || !portableKit) return;
    static REL::Relocation<std::uintptr_t> target{RELOCATION_ID(37938, 38894)};
    const auto addr = target.address();
    if (!addr) {
        logga::error("Endereco de ActorEquipManager::EquipObject indisponivel; hook do kit portatil nao instalado.");
        return;
    }
    int status = 0;
    void* origPtr = nullptr;
    if (Detail::InstallReplaceHook(
            reinterpret_cast<void*>(addr),
            reinterpret_cast<void*>(&HookEquipObject),
            &origPtr,
            &status) &&
        origPtr) {
        g_origEquipObject = reinterpret_cast<EquipObjectFn>(origPtr);
        portableKitHookInstalled = true;
        logga::info("Hook Frida Gum em ActorEquipManager::EquipObject instalado ({:016X} -> orig {:016X}) para kit portatil {:08X}.",
            addr, reinterpret_cast<std::uintptr_t>(origPtr), portableKit->GetFormID());
    } else {
        g_origEquipObject = nullptr;
        const auto* bytes = reinterpret_cast<const std::uint8_t*>(addr);
        logga::error("gum_interceptor_replace falhou (status={}) em {:016X} [bytes: {:02X} {:02X} {:02X} {:02X} {:02X} {:02X} {:02X} {:02X}].",
            status, addr, bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7]);
    }
}

void InstallItemCardHook()
{
    if (itemCardHookInstalled) return;
    static REL::Relocation<std::uintptr_t> setItemTarget{RELOCATION_ID(51019, 51897)};
    static REL::Relocation<std::uintptr_t> setFormTarget{RELOCATION_ID(51020, 51898)};

    int setItemStatus = 0;
    void* origSetItemPtr = nullptr;
    const auto setItemAddr = setItemTarget.address();
    bool setItemOk = false;
    if (setItemAddr && Detail::InstallReplaceHook(
            reinterpret_cast<void*>(setItemAddr),
            reinterpret_cast<void*>(&HookSetItem),
            &origSetItemPtr,
            &setItemStatus) &&
        origSetItemPtr) {
        g_origSetItem = reinterpret_cast<SetItemFn>(origSetItemPtr);
        setItemOk = true;
    } else {
        logga::error("Hook em ItemCard::SetItem falhou (status={}, addr={:016X}).", setItemStatus, setItemAddr);
    }

    int setFormStatus = 0;
    void* origSetFormPtr = nullptr;
    const auto setFormAddr = setFormTarget.address();
    bool setFormOk = false;
    if (setFormAddr && Detail::InstallReplaceHook(
            reinterpret_cast<void*>(setFormAddr),
            reinterpret_cast<void*>(&HookSetForm),
            &origSetFormPtr,
            &setFormStatus) &&
        origSetFormPtr) {
        g_origSetForm = reinterpret_cast<SetFormFn>(origSetFormPtr);
        setFormOk = true;
    } else {
        logga::error("Hook em ItemCard::SetForm falhou (status={}, addr={:016X}).", setFormStatus, setFormAddr);
    }

    itemCardHookInstalled = setItemOk || setFormOk;
    if (itemCardHookInstalled) {
        logga::info("Hooks ItemCard instalados (SetItem={:016X} ok={}, SetForm={:016X} ok={}).",
            setItemAddr, setItemOk, setFormAddr, setFormOk);
    }
}
}
