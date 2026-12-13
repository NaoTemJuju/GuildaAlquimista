#include <frida-gum.h>
#include <mutex>

namespace GA::Detail {
bool InstallReplaceHook(void* targetFn, void* replacementFn, void** origFn, int* outStatus)
{
    static std::once_flag initFlag;
    std::call_once(initFlag, []() {
        gum_init_embedded();
    });

    GumInterceptor* interceptor = gum_interceptor_obtain();
    if (!interceptor) {
        if (outStatus) *outStatus = -99;
        return false;
    }

    gum_interceptor_begin_transaction(interceptor);
    const GumReplaceReturn status = gum_interceptor_replace(
        interceptor,
        targetFn,
        replacementFn,
        nullptr,
        origFn);
    gum_interceptor_end_transaction(interceptor);

    if (outStatus) *outStatus = static_cast<int>(status);
    return status == GUM_REPLACE_OK;
}
}
