// Leaves one of our own windows out of screen capture on macOS.
//
// NSWindowSharingNone (Electron's setContentProtection) is reported to be ignored by ScreenCaptureKit
// on some versions from macOS 15.4 on (electron#48258). Chromium moved to CGSSetWindowCaptureExcludeShape for the same reason
// (chromium-review 5982882); Electron has not, so Glance calls it here.
//
// The call is undocumented, so symbols are looked up at runtime and a missing one is reported to JS.
// A 0 return is not proof: it is also returned for windows that do not exist. After a macOS update,
// check with a real screen recording.
#include <CoreGraphics/CoreGraphics.h>
#include <dlfcn.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// The few stable Node-API declarations needed, so building does not depend on Node's headers.
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
extern int napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern int napi_get_value_uint32(napi_env, napi_value, uint32_t *);
extern int napi_get_value_bool(napi_env, napi_value, bool *);
extern int napi_create_int32(napi_env, int32_t, napi_value *);
extern int napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
extern int napi_set_named_property(napi_env, napi_value, const char *, napi_value);

typedef int (*MainConnectionFn)(void);
typedef CFTypeRef (*RegionCreateFn)(CGRect);
typedef int (*SetExcludeShapeFn)(int connection, uint32_t window, CFTypeRef region);

static int32_t set_excluded(uint32_t window_id, bool excluded) {
  MainConnectionFn main_connection = (MainConnectionFn)dlsym(RTLD_DEFAULT, "CGSMainConnectionID");
  RegionCreateFn region_create = (RegionCreateFn)dlsym(RTLD_DEFAULT, "CGRegionCreateWithRect");
  SetExcludeShapeFn set_shape = (SetExcludeShapeFn)dlsym(RTLD_DEFAULT, "CGSSetWindowCaptureExcludeShape");
  if (!main_connection || !region_create || !set_shape) return -1;

  // Larger than any window, so the popup stays covered as it grows with the answer.
  CFTypeRef region = excluded ? region_create(CGRectMake(0, 0, 10000, 10000)) : NULL;
  int32_t err = set_shape(main_connection(), window_id, region);
  if (region) CFRelease(region);
  return err;
}

// setExcluded(windowId: number, excluded: boolean) => 0 on success
static napi_value SetExcluded(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2], result;
  uint32_t window_id = 0;
  bool excluded = false;
  int32_t err = -2;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) == 0 && argc == 2 &&
      napi_get_value_uint32(env, argv[0], &window_id) == 0 &&
      napi_get_value_bool(env, argv[1], &excluded) == 0) {
    err = set_excluded(window_id, excluded);
  }
  napi_create_int32(env, err, &result);
  return result;
}

__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value fn;
  napi_create_function(env, "setExcluded", (size_t)-1, SetExcluded, NULL, &fn);
  napi_set_named_property(env, exports, "setExcluded", fn);
  return exports;
}
