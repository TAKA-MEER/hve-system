#include "lift_settings.h"

#include <ArduinoJson.h>

namespace {

bool axis_ok(const LiftAxisSettings& axis) {
  if (axis.min_mm_s < 0 || axis.min_mm_s > LIFT_SPEED_ABS_MAX_MM_S) {
    return false;
  }
  if (axis.max_mm_s < 0 || axis.max_mm_s > LIFT_SPEED_ABS_MAX_MM_S) {
    return false;
  }
  if (axis.init_mm_s < 0 || axis.init_mm_s > LIFT_SPEED_ABS_MAX_MM_S) {
    return false;
  }
  return axis.min_mm_s <= axis.init_mm_s && axis.init_mm_s <= axis.max_mm_s;
}

bool read_axis(JsonObject obj, const char* key, LiftAxisSettings* out) {
  if (!obj[key].is<JsonObject>()) {
    return false;
  }
  JsonObject axis = obj[key].as<JsonObject>();
  if (!axis["min"].is<int>() || !axis["max"].is<int>() || !axis["init"].is<int>()) {
    return false;
  }
  out->min_mm_s = axis["min"].as<int>();
  out->max_mm_s = axis["max"].as<int>();
  out->init_mm_s = axis["init"].as<int>();
  return true;
}

void write_axis(JsonObject obj, const char* key, const LiftAxisSettings& axis) {
  JsonObject child = obj[key].to<JsonObject>();
  child["min"] = axis.min_mm_s;
  child["max"] = axis.max_mm_s;
  child["init"] = axis.init_mm_s;
}

}  // namespace

bool validate_lift_settings(const LiftSettings& settings) {
  if (settings.motor_max_pct < LIFT_MOTOR_MAX_PCT_MIN ||
      settings.motor_max_pct > LIFT_DUTY_ABS_MAX_PCT) {
    return false;
  }
  if (settings.ceiling_margin_mm < CEILING_MARGIN_MM_MIN ||
      settings.ceiling_margin_mm > CEILING_MARGIN_MM_MAX) {
    return false;
  }
  if (settings.camera_base_mm < CAMERA_BASE_MM_MIN ||
      settings.camera_base_mm > CAMERA_BASE_MM_MAX) {
    return false;
  }
  if (settings.camera_top_mm < CAMERA_TOP_MM_MIN ||
      settings.camera_top_mm > CAMERA_TOP_MM_MAX) {
    return false;
  }
  if (lift_settings_top_mm(settings) < LIFT_TOP_MM_MIN) {
    return false;
  }
  return axis_ok(settings.up) && axis_ok(settings.down);
}

namespace {

// top_from_base_if_missing: camera_top_mm が無いとき、既定値でなく
// 「読んだ camera_base_mm + LIFT_TOP_MM」にする（NVS の移行用。protocol §3）。
// PUT ではいまの値を保つため偽にする。
bool lift_settings_from_json_impl(const char* text, LiftSettings* out,
                                  bool ceiling_standalone_if_missing,
                                  int ceiling_margin_mm_if_missing,
                                  int camera_base_mm_if_missing, int camera_top_mm_if_missing,
                                  bool top_from_base_if_missing) {
  *out = LiftSettings();
  if (text == nullptr) {
    return false;
  }
  JsonDocument doc;
  if (deserializeJson(doc, text) != DeserializationError::Ok) {
    return false;
  }
  JsonObject obj = doc.as<JsonObject>();
  if (obj.isNull()) {
    return false;
  }
  LiftSettings parsed;
  if (!read_axis(obj, "lift_up", &parsed.up) || !read_axis(obj, "lift_down", &parsed.down)) {
    return false;
  }
  // motor_max_pct は必須。欠けた・整数でない・範囲外は通さない。
  // 真偽値は ArduinoJson で int として読めるので除く
  if (!obj["motor_max_pct"].is<int>() || obj["motor_max_pct"].is<bool>()) {
    return false;
  }
  parsed.motor_max_pct = obj["motor_max_pct"].as<int>();
  // ceiling_standalone は欠けていてもよい（古い形・古いカメラモジュールからの PUT）。
  // あるのに真偽値でなければ誤り
  if (!obj["ceiling_standalone"].is<JsonVariantConst>()) {
    parsed.ceiling_standalone = ceiling_standalone_if_missing;
  } else if (obj["ceiling_standalone"].is<bool>()) {
    parsed.ceiling_standalone = obj["ceiling_standalone"].as<bool>();
  } else {
    return false;
  }
  // ceiling_margin_mm も欠けていてもよい。あるのに整数でなければ誤り（真偽値は除く）。
  // 範囲は validate_lift_settings が見る
  if (!obj["ceiling_margin_mm"].is<JsonVariantConst>()) {
    parsed.ceiling_margin_mm = ceiling_margin_mm_if_missing;
  } else if (obj["ceiling_margin_mm"].is<int>() && !obj["ceiling_margin_mm"].is<bool>()) {
    parsed.ceiling_margin_mm = obj["ceiling_margin_mm"].as<int>();
  } else {
    return false;
  }
  // camera_base_mm も欠けていてもよい（ceiling_margin_mm と同じ）。あるのに整数でなければ誤り
  if (!obj["camera_base_mm"].is<JsonVariantConst>()) {
    parsed.camera_base_mm = camera_base_mm_if_missing;
  } else if (obj["camera_base_mm"].is<int>() && !obj["camera_base_mm"].is<bool>()) {
    parsed.camera_base_mm = obj["camera_base_mm"].as<int>();
  } else {
    return false;
  }
  // camera_top_mm も欠けていてもよい（ceiling_margin_mm と同じ）。あるのに整数でなければ誤り
  if (!obj["camera_top_mm"].is<JsonVariantConst>()) {
    parsed.camera_top_mm =
        top_from_base_if_missing ? parsed.camera_base_mm + LIFT_TOP_MM : camera_top_mm_if_missing;
  } else if (obj["camera_top_mm"].is<int>() && !obj["camera_top_mm"].is<bool>()) {
    parsed.camera_top_mm = obj["camera_top_mm"].as<int>();
  } else {
    return false;
  }
  if (!validate_lift_settings(parsed)) {
    return false;
  }
  *out = parsed;
  return true;
}

}  // namespace

bool lift_settings_from_json(const char* text, LiftSettings* out,
                             bool ceiling_standalone_if_missing,
                             int ceiling_margin_mm_if_missing, int camera_base_mm_if_missing,
                             int camera_top_mm_if_missing) {
  return lift_settings_from_json_impl(text, out, ceiling_standalone_if_missing,
                                      ceiling_margin_mm_if_missing, camera_base_mm_if_missing,
                                      camera_top_mm_if_missing, false);
}

size_t lift_settings_to_json(const LiftSettings& settings, char* out, size_t out_size) {
  if (out == nullptr || out_size == 0) {
    return 0;
  }
  JsonDocument doc;
  JsonObject obj = doc.to<JsonObject>();
  write_axis(obj, "lift_up", settings.up);
  write_axis(obj, "lift_down", settings.down);
  obj["motor_max_pct"] = settings.motor_max_pct;
  obj["ceiling_standalone"] = settings.ceiling_standalone;
  obj["ceiling_margin_mm"] = settings.ceiling_margin_mm;
  obj["camera_base_mm"] = settings.camera_base_mm;
  obj["camera_top_mm"] = settings.camera_top_mm;
  const size_t needed = measureJson(doc);
  if (needed >= out_size) {
    return 0;
  }
  return serializeJson(doc, out, out_size);
}

bool lift_settings_from_put(const char* text, const LiftSettings& current, LiftSettings* out) {
  return lift_settings_from_json_impl(text, out, current.ceiling_standalone,
                                      current.ceiling_margin_mm, current.camera_base_mm,
                                      current.camera_top_mm, false);
}

LiftSettings lift_settings_from_saved(const char* saved, bool* using_defaults) {
  LiftSettings parsed;
  if (saved != nullptr && saved[0] != '\0' &&
      lift_settings_from_json_impl(saved, &parsed, LIFT_CEILING_STANDALONE_DEFAULT,
                                   CEILING_MARGIN_MM_DEFAULT, CAMERA_BASE_MM_DEFAULT,
                                   CAMERA_TOP_MM_DEFAULT, true)) {
    if (using_defaults != nullptr) {
      *using_defaults = false;
    }
    return parsed;
  }
  if (using_defaults != nullptr) {
    *using_defaults = true;
  }
  return LiftSettings();
}
