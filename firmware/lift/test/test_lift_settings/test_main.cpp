// Unity の試験（env:native）。lift_settings の検証と JSON。
// 規則は docs/plan/detailed/DetailedDesign-protocol.md §3。
#include <unity.h>

#include <cstring>
#include <string>

#include "lift_settings.h"

namespace {

LiftSettings defaults() { return LiftSettings(); }

}  // namespace

void test_defaults_are_valid() {
  TEST_ASSERT_TRUE(validate_lift_settings(defaults()));
  TEST_ASSERT_EQUAL_INT(LIFT_MOTOR_MAX_PCT_DEFAULT, defaults().motor_max_pct);
  // WP-LIFT-20: 速さの絶対上限 255・既定 {10, 200, 100}（spec Spec-ui §2）
  TEST_ASSERT_EQUAL_INT(255, LIFT_SPEED_ABS_MAX_MM_S);
  TEST_ASSERT_EQUAL_INT(10, defaults().up.min_mm_s);
  TEST_ASSERT_EQUAL_INT(200, defaults().up.max_mm_s);
  TEST_ASSERT_EQUAL_INT(100, defaults().up.init_mm_s);
  TEST_ASSERT_EQUAL_INT(10, defaults().down.min_mm_s);
  TEST_ASSERT_EQUAL_INT(200, defaults().down.max_mm_s);
  TEST_ASSERT_EQUAL_INT(100, defaults().down.init_mm_s);
}

void test_min_above_init_is_rejected() {
  LiftSettings settings = defaults();
  settings.up.min_mm_s = 50;
  settings.up.init_mm_s = 30;
  TEST_ASSERT_FALSE(validate_lift_settings(settings));
}

void test_init_above_max_is_rejected() {
  LiftSettings settings = defaults();
  settings.down.init_mm_s = 201;
  TEST_ASSERT_FALSE(validate_lift_settings(settings));
}

void test_min_above_max_is_rejected() {
  LiftSettings settings = defaults();
  settings.up.min_mm_s = 61;
  settings.up.max_mm_s = 60;
  TEST_ASSERT_FALSE(validate_lift_settings(settings));
}

void test_out_of_range_is_rejected() {
  LiftSettings settings = defaults();
  settings.up.min_mm_s = -1;
  TEST_ASSERT_FALSE(validate_lift_settings(settings));
  settings = defaults();
  settings.down.max_mm_s = LIFT_SPEED_ABS_MAX_MM_S + 1;
  TEST_ASSERT_FALSE(validate_lift_settings(settings));
}

void test_motor_max_pct_out_of_range_is_rejected() {
  LiftSettings settings = defaults();
  settings.motor_max_pct = LIFT_MOTOR_MAX_PCT_MIN - 1;  // 9
  TEST_ASSERT_FALSE(validate_lift_settings(settings));
  settings = defaults();
  settings.motor_max_pct = LIFT_DUTY_ABS_MAX_PCT + 1;  // 101
  TEST_ASSERT_FALSE(validate_lift_settings(settings));
  settings = defaults();
  settings.motor_max_pct = LIFT_MOTOR_MAX_PCT_MIN;
  TEST_ASSERT_TRUE(validate_lift_settings(settings));
  settings.motor_max_pct = LIFT_DUTY_ABS_MAX_PCT;
  TEST_ASSERT_TRUE(validate_lift_settings(settings));
}

void test_boundary_values_are_accepted() {
  LiftSettings settings;
  settings.up.min_mm_s = 0;
  settings.up.max_mm_s = LIFT_SPEED_ABS_MAX_MM_S;
  settings.up.init_mm_s = 0;
  settings.down.min_mm_s = 0;
  settings.down.max_mm_s = LIFT_SPEED_ABS_MAX_MM_S;
  settings.down.init_mm_s = 100;
  TEST_ASSERT_TRUE(validate_lift_settings(settings));
}

void test_from_json_round_trip() {
  const char* text = "{\"lift_up\":{\"min\":10,\"max\":60,\"init\":30},"
                     "\"lift_down\":{\"min\":5,\"max\":50,\"init\":20},"
                     "\"motor_max_pct\":50}";
  LiftSettings settings;
  TEST_ASSERT_TRUE(lift_settings_from_json(text, &settings));
  TEST_ASSERT_EQUAL_INT(10, settings.up.min_mm_s);
  TEST_ASSERT_EQUAL_INT(60, settings.up.max_mm_s);
  TEST_ASSERT_EQUAL_INT(30, settings.up.init_mm_s);
  TEST_ASSERT_EQUAL_INT(5, settings.down.min_mm_s);
  TEST_ASSERT_EQUAL_INT(50, settings.down.max_mm_s);
  TEST_ASSERT_EQUAL_INT(20, settings.down.init_mm_s);
  TEST_ASSERT_EQUAL_INT(50, settings.motor_max_pct);

  char json[256];
  TEST_ASSERT_GREATER_THAN(0, lift_settings_to_json(settings, json, sizeof(json)));
  LiftSettings back;
  TEST_ASSERT_TRUE(lift_settings_from_json(json, &back));
  TEST_ASSERT_EQUAL_INT(10, back.up.min_mm_s);
  TEST_ASSERT_EQUAL_INT(20, back.down.init_mm_s);
  TEST_ASSERT_EQUAL_INT(50, back.motor_max_pct);
}

void test_from_json_rejects_missing_motor_max_pct() {
  LiftSettings settings;
  // motor_max_pct が無い古い形は通さない（全体が既定値になる。protocol §3）
  TEST_ASSERT_FALSE(
      lift_settings_from_json("{\"lift_up\":{\"min\":10,\"max\":60,\"init\":30},"
                              "\"lift_down\":{\"min\":5,\"max\":50,\"init\":20}}",
                              &settings));
  // 9・101 は通さない
  TEST_ASSERT_FALSE(
      lift_settings_from_json("{\"lift_up\":{\"min\":10,\"max\":60,\"init\":30},"
                              "\"lift_down\":{\"min\":5,\"max\":50,\"init\":20},"
                              "\"motor_max_pct\":9}",
                              &settings));
  TEST_ASSERT_FALSE(
      lift_settings_from_json("{\"lift_up\":{\"min\":10,\"max\":60,\"init\":30},"
                              "\"lift_down\":{\"min\":5,\"max\":50,\"init\":20},"
                              "\"motor_max_pct\":101}",
                              &settings));
  // 整数でないものも通さない
  TEST_ASSERT_FALSE(
      lift_settings_from_json("{\"lift_up\":{\"min\":10,\"max\":60,\"init\":30},"
                              "\"lift_down\":{\"min\":5,\"max\":50,\"init\":20},"
                              "\"motor_max_pct\":\"50\"}",
                              &settings));
  TEST_ASSERT_FALSE(
      lift_settings_from_json("{\"lift_up\":{\"min\":10,\"max\":60,\"init\":30},"
                              "\"lift_down\":{\"min\":5,\"max\":50,\"init\":20},"
                              "\"motor_max_pct\":true}",
                              &settings));
}

void test_from_json_rejects_broken_input() {
  LiftSettings settings;
  TEST_ASSERT_FALSE(lift_settings_from_json("{", &settings));
  TEST_ASSERT_FALSE(lift_settings_from_json(nullptr, &settings));
  // 軸が欠けている
  TEST_ASSERT_FALSE(lift_settings_from_json("{\"lift_up\":{\"min\":10,\"max\":60,\"init\":30}}",
                                            &settings));
  // 型が違う
  TEST_ASSERT_FALSE(
      lift_settings_from_json("{\"lift_up\":{\"min\":\"10\",\"max\":60,\"init\":30},"
                              "\"lift_down\":{\"min\":5,\"max\":50,\"init\":20}}",
                              &settings));
  // 検証に通らない値は読めても受け付けない
  TEST_ASSERT_FALSE(
      lift_settings_from_json("{\"lift_up\":{\"min\":50,\"max\":60,\"init\":30},"
                              "\"lift_down\":{\"min\":5,\"max\":50,\"init\":20}}",
                              &settings));
}

void test_to_json_reports_zero_when_buffer_is_short() {
  char json[8];
  TEST_ASSERT_EQUAL_INT(0, lift_settings_to_json(defaults(), json, sizeof(json)));
}

// --- ceiling_standalone（2026-11-06。protocol §3）---

namespace {
const char* kBodyWithoutStandalone =
    "{\"lift_up\":{\"min\":5,\"max\":50,\"init\":20},"
    "\"lift_down\":{\"min\":6,\"max\":55,\"init\":25},\"motor_max_pct\":40}";

std::string body_with_standalone(const char* value_json) {
  return std::string("{\"lift_up\":{\"min\":5,\"max\":50,\"init\":20},"
                     "\"lift_down\":{\"min\":6,\"max\":55,\"init\":25},"
                     "\"motor_max_pct\":40,\"ceiling_standalone\":") +
         value_json + "}";
}
}  // namespace

void test_ceiling_standalone_default_is_true() {
  TEST_ASSERT_TRUE(LIFT_CEILING_STANDALONE_DEFAULT);
  TEST_ASSERT_TRUE(LiftSettings().ceiling_standalone);
}

// 変異 8: 欠けた形（このファームより前に NVS に保存した形）で全体が既定値になる・false で読む
void test_saved_without_standalone_reads_true_and_keeps_other_items() {
  bool using_defaults = true;
  const LiftSettings s = lift_settings_from_saved(kBodyWithoutStandalone, &using_defaults);
  TEST_ASSERT_FALSE(using_defaults);
  TEST_ASSERT_TRUE(s.ceiling_standalone);
  TEST_ASSERT_EQUAL_INT(5, s.up.min_mm_s);
  TEST_ASSERT_EQUAL_INT(25, s.down.init_mm_s);
  TEST_ASSERT_EQUAL_INT(40, s.motor_max_pct);
}

void test_saved_false_is_kept_and_true_is_kept() {
  bool using_defaults = true;
  LiftSettings s = lift_settings_from_saved(body_with_standalone("false").c_str(), &using_defaults);
  TEST_ASSERT_FALSE(using_defaults);
  TEST_ASSERT_FALSE(s.ceiling_standalone);
  TEST_ASSERT_EQUAL_INT(40, s.motor_max_pct);
  s = lift_settings_from_saved(body_with_standalone("true").c_str(), &using_defaults);
  TEST_ASSERT_TRUE(s.ceiling_standalone);
}

void test_saved_missing_or_broken_uses_defaults() {
  bool using_defaults = false;
  LiftSettings s = lift_settings_from_saved(nullptr, &using_defaults);
  TEST_ASSERT_TRUE(using_defaults);
  TEST_ASSERT_TRUE(s.ceiling_standalone);
  using_defaults = false;
  lift_settings_from_saved("", &using_defaults);
  TEST_ASSERT_TRUE(using_defaults);
  using_defaults = false;
  s = lift_settings_from_saved("{broken", &using_defaults);
  TEST_ASSERT_TRUE(using_defaults);
  TEST_ASSERT_EQUAL_INT(LIFT_MOTOR_MAX_PCT_DEFAULT, s.motor_max_pct);
}

// 変異 9: ceiling_standalone の無い PUT で、保存してある false が true に戻る
void test_put_without_standalone_keeps_current_value() {
  LiftSettings current;
  current.ceiling_standalone = false;
  LiftSettings out;
  TEST_ASSERT_TRUE(lift_settings_from_put(kBodyWithoutStandalone, current, &out));
  TEST_ASSERT_FALSE(out.ceiling_standalone);
  TEST_ASSERT_EQUAL_INT(40, out.motor_max_pct);
  current.ceiling_standalone = true;
  TEST_ASSERT_TRUE(lift_settings_from_put(kBodyWithoutStandalone, current, &out));
  TEST_ASSERT_TRUE(out.ceiling_standalone);
}

void test_put_with_standalone_overrides_current_value() {
  LiftSettings current;
  current.ceiling_standalone = true;
  LiftSettings out;
  TEST_ASSERT_TRUE(lift_settings_from_put(body_with_standalone("false").c_str(), current, &out));
  TEST_ASSERT_FALSE(out.ceiling_standalone);
  current.ceiling_standalone = false;
  TEST_ASSERT_TRUE(lift_settings_from_put(body_with_standalone("true").c_str(), current, &out));
  TEST_ASSERT_TRUE(out.ceiling_standalone);
}

void test_standalone_that_is_not_boolean_is_rejected() {
  LiftSettings current;
  LiftSettings out;
  TEST_ASSERT_FALSE(lift_settings_from_put(body_with_standalone("\"yes\"").c_str(), current, &out));
  TEST_ASSERT_FALSE(lift_settings_from_put(body_with_standalone("1").c_str(), current, &out));
  TEST_ASSERT_FALSE(lift_settings_from_put(body_with_standalone("null").c_str(), current, &out));
  TEST_ASSERT_FALSE(lift_settings_from_put(body_with_standalone("{}").c_str(), current, &out));
  TEST_ASSERT_FALSE(lift_settings_from_json(body_with_standalone("\"false\"").c_str(), &out));
}

void test_to_json_writes_standalone_and_round_trips() {
  LiftSettings settings;
  settings.ceiling_standalone = false;
  char json[256];
  TEST_ASSERT_GREATER_THAN(0, lift_settings_to_json(settings, json, sizeof(json)));
  TEST_ASSERT_NOT_NULL(std::strstr(json, "\"ceiling_standalone\":false"));
  LiftSettings back;
  TEST_ASSERT_TRUE(lift_settings_from_json(json, &back));
  TEST_ASSERT_FALSE(back.ceiling_standalone);
  settings.ceiling_standalone = true;
  lift_settings_to_json(settings, json, sizeof(json));
  TEST_ASSERT_NOT_NULL(std::strstr(json, "\"ceiling_standalone\":true"));
}

// --- ceiling_margin_mm（2026-11-06。protocol §3。WP-LIFT-16）---

namespace {
std::string body_with_margin(const char* value_json) {
  return std::string("{\"lift_up\":{\"min\":5,\"max\":50,\"init\":20},"
                     "\"lift_down\":{\"min\":6,\"max\":55,\"init\":25},"
                     "\"motor_max_pct\":40,\"ceiling_margin_mm\":") +
         value_json + "}";
}
}  // namespace

void test_ceiling_margin_default_and_range() {
  TEST_ASSERT_EQUAL_INT(500, LiftSettings().ceiling_margin_mm);
  TEST_ASSERT_TRUE(validate_lift_settings(LiftSettings()));
  LiftSettings s;
  s.ceiling_margin_mm = CEILING_MARGIN_MM_MIN;
  TEST_ASSERT_TRUE(validate_lift_settings(s));
  s.ceiling_margin_mm = CEILING_MARGIN_MM_MAX;
  TEST_ASSERT_TRUE(validate_lift_settings(s));
  s.ceiling_margin_mm = CEILING_MARGIN_MM_MIN - 1;
  TEST_ASSERT_FALSE(validate_lift_settings(s));
  s.ceiling_margin_mm = CEILING_MARGIN_MM_MAX + 1;
  TEST_ASSERT_FALSE(validate_lift_settings(s));
}

// 変異 4: 検証が 149・3001・小数・文字列・真偽値を通す
void test_margin_out_of_range_or_wrong_type_is_rejected() {
  LiftSettings current;
  LiftSettings out;
  TEST_ASSERT_TRUE(lift_settings_from_put(body_with_margin("150").c_str(), current, &out));
  TEST_ASSERT_EQUAL_INT(150, out.ceiling_margin_mm);
  TEST_ASSERT_TRUE(lift_settings_from_put(body_with_margin("3000").c_str(), current, &out));
  TEST_ASSERT_EQUAL_INT(3000, out.ceiling_margin_mm);
  const char* bad[] = {"149", "3001", "0", "-500", "500.5", "\"500\"", "true", "false", "null", "[]", "{}"};
  for (const char* value : bad) {
    TEST_ASSERT_FALSE_MESSAGE(lift_settings_from_put(body_with_margin(value).c_str(), current, &out),
                              value);
    TEST_ASSERT_FALSE_MESSAGE(lift_settings_from_json(body_with_margin(value).c_str(), &out), value);
  }
}

// 変異 5: NVS に欄が無いと全体が既定値になる・500 以外で読む
void test_saved_without_margin_reads_500_and_keeps_other_items() {
  bool using_defaults = true;
  const LiftSettings s = lift_settings_from_saved(kBodyWithoutStandalone, &using_defaults);
  TEST_ASSERT_FALSE(using_defaults);
  TEST_ASSERT_EQUAL_INT(500, s.ceiling_margin_mm);
  TEST_ASSERT_EQUAL_INT(5, s.up.min_mm_s);
  TEST_ASSERT_EQUAL_INT(40, s.motor_max_pct);
}

void test_saved_margin_is_kept_and_bad_saved_margin_uses_defaults() {
  bool using_defaults = true;
  LiftSettings s = lift_settings_from_saved(body_with_margin("1000").c_str(), &using_defaults);
  TEST_ASSERT_FALSE(using_defaults);
  TEST_ASSERT_EQUAL_INT(1000, s.ceiling_margin_mm);
  TEST_ASSERT_EQUAL_INT(40, s.motor_max_pct);
  s = lift_settings_from_saved(body_with_margin("100").c_str(), &using_defaults);
  TEST_ASSERT_TRUE(using_defaults);
  TEST_ASSERT_EQUAL_INT(500, s.ceiling_margin_mm);
  TEST_ASSERT_EQUAL_INT(LIFT_MOTOR_MAX_PCT_DEFAULT, s.motor_max_pct);
}

// 変異 6: 欄の無い PUT で、保存してある 1000 が 500 に戻る
void test_put_without_margin_keeps_current_value() {
  LiftSettings current;
  current.ceiling_margin_mm = 1000;
  current.ceiling_standalone = false;
  LiftSettings out;
  TEST_ASSERT_TRUE(lift_settings_from_put(kBodyWithoutStandalone, current, &out));
  TEST_ASSERT_EQUAL_INT(1000, out.ceiling_margin_mm);
  TEST_ASSERT_FALSE(out.ceiling_standalone);
  TEST_ASSERT_EQUAL_INT(40, out.motor_max_pct);
}

void test_put_with_margin_overrides_current_value() {
  LiftSettings current;
  current.ceiling_margin_mm = 1000;
  LiftSettings out;
  TEST_ASSERT_TRUE(lift_settings_from_put(body_with_margin("700").c_str(), current, &out));
  TEST_ASSERT_EQUAL_INT(700, out.ceiling_margin_mm);
}

// 変異 7: 範囲の外の PUT で、ほかの項目だけ保存される（全体を拒否する。out は既定のまま）
void test_put_with_bad_margin_rejects_whole_body() {
  LiftSettings current;
  current.ceiling_margin_mm = 1000;
  LiftSettings out;
  out.motor_max_pct = 77;
  TEST_ASSERT_FALSE(lift_settings_from_put(body_with_margin("3001").c_str(), current, &out));
  // 部分的に読んだ値（motor_max_pct 40 など）を out に残さない
  TEST_ASSERT_EQUAL_INT(LIFT_MOTOR_MAX_PCT_DEFAULT, out.motor_max_pct);
  TEST_ASSERT_EQUAL_INT(10, out.up.min_mm_s);  // 既定値（LiftAxisSettings）
}

void test_to_json_writes_margin_and_round_trips() {
  LiftSettings settings;
  settings.ceiling_margin_mm = 1234;
  char json[256];
  TEST_ASSERT_GREATER_THAN(0, lift_settings_to_json(settings, json, sizeof(json)));
  TEST_ASSERT_NOT_NULL(std::strstr(json, "\"ceiling_margin_mm\":1234"));
  LiftSettings back;
  TEST_ASSERT_TRUE(lift_settings_from_json(json, &back));
  TEST_ASSERT_EQUAL_INT(1234, back.ceiling_margin_mm);
  // 最悪の長さでも main.cpp の 256 バイトの書き出し先に入る
  settings.up = {100, 100, 100};
  settings.down = {100, 100, 100};
  settings.motor_max_pct = 100;
  settings.ceiling_margin_mm = 3000;
  TEST_ASSERT_GREATER_THAN(0, lift_settings_to_json(settings, json, sizeof(json)));
}

// --- camera_base_mm（2026-12-05。protocol §3。WP-LIFT-22）---

namespace {
std::string body_with_camera_base(const char* value_json) {
  return std::string("{\"lift_up\":{\"min\":5,\"max\":50,\"init\":20},"
                     "\"lift_down\":{\"min\":6,\"max\":55,\"init\":25},"
                     "\"motor_max_pct\":40,\"camera_base_mm\":") +
         value_json + "}";
}
}  // namespace

void test_camera_base_default_and_range() {
  TEST_ASSERT_EQUAL_INT(2455, LiftSettings().camera_base_mm);
  TEST_ASSERT_EQUAL_INT(2455, CAMERA_BASE_MM_DEFAULT);  // 2026-12-07 に下端を 655 mm 上げて 1800 から
  TEST_ASSERT_EQUAL_INT(0, CAMERA_BASE_MM_MIN);
  TEST_ASSERT_EQUAL_INT(5000, CAMERA_BASE_MM_MAX);
  TEST_ASSERT_TRUE(validate_lift_settings(LiftSettings()));
  LiftSettings s;
  s.camera_base_mm = CAMERA_BASE_MM_MIN;
  TEST_ASSERT_TRUE(validate_lift_settings(s));
  s.camera_base_mm = CAMERA_BASE_MM_MAX;
  s.camera_top_mm = CAMERA_BASE_MM_MAX + LIFT_TOP_MM_MIN;  // 差 100 ちょうど（範囲の試験なので上端も合わせる）
  TEST_ASSERT_TRUE(validate_lift_settings(s));
  s.camera_base_mm = CAMERA_BASE_MM_MIN - 1;
  TEST_ASSERT_FALSE(validate_lift_settings(s));
  s.camera_base_mm = CAMERA_BASE_MM_MAX + 1;
  TEST_ASSERT_FALSE(validate_lift_settings(s));
}

// 変異 3: 範囲の外（-1・5001）・整数でない（1800.5・"1800"・true）を受け付ける
void test_camera_base_out_of_range_or_wrong_type_is_rejected() {
  LiftSettings current;
  current.camera_top_mm = CAMERA_BASE_MM_MAX + LIFT_TOP_MM_MIN;  // 下端 5000 でも差が 100 以上になるよう合わせる
  LiftSettings out;
  TEST_ASSERT_TRUE(lift_settings_from_put(body_with_camera_base("0").c_str(), current, &out));
  TEST_ASSERT_EQUAL_INT(0, out.camera_base_mm);
  TEST_ASSERT_TRUE(lift_settings_from_put(body_with_camera_base("5000").c_str(), current, &out));
  TEST_ASSERT_EQUAL_INT(5000, out.camera_base_mm);
  const char* bad[] = {"-1", "5001", "1800.5", "\"1800\"", "true", "false", "null", "[]", "{}"};
  for (const char* value : bad) {
    TEST_ASSERT_FALSE_MESSAGE(
        lift_settings_from_put(body_with_camera_base(value).c_str(), current, &out), value);
    TEST_ASSERT_FALSE_MESSAGE(lift_settings_from_json(body_with_camera_base(value).c_str(), &out),
                              value);
  }
}

// 変異 1: NVS に欄が無いと全体が既定値になる（using_defaults を立てる・速さが戻る）・既定（2455）以外で読む
void test_saved_without_camera_base_reads_default_and_keeps_other_items() {
  bool using_defaults = true;
  const LiftSettings s = lift_settings_from_saved(kBodyWithoutStandalone, &using_defaults);
  TEST_ASSERT_FALSE(using_defaults);
  TEST_ASSERT_EQUAL_INT(2455, s.camera_base_mm);
  TEST_ASSERT_EQUAL_INT(5, s.up.min_mm_s);
  TEST_ASSERT_EQUAL_INT(25, s.down.init_mm_s);
  TEST_ASSERT_EQUAL_INT(40, s.motor_max_pct);
}

void test_saved_camera_base_is_kept_and_bad_saved_camera_base_uses_defaults() {
  bool using_defaults = true;
  LiftSettings s = lift_settings_from_saved(body_with_camera_base("2400").c_str(), &using_defaults);
  TEST_ASSERT_FALSE(using_defaults);
  TEST_ASSERT_EQUAL_INT(2400, s.camera_base_mm);
  TEST_ASSERT_EQUAL_INT(40, s.motor_max_pct);
  s = lift_settings_from_saved(body_with_camera_base("5001").c_str(), &using_defaults);
  TEST_ASSERT_TRUE(using_defaults);
  TEST_ASSERT_EQUAL_INT(2455, s.camera_base_mm);
  TEST_ASSERT_EQUAL_INT(LIFT_MOTOR_MAX_PCT_DEFAULT, s.motor_max_pct);
}

// 変異 2: 欄の無い PUT で、保存してある 2400 が既定に戻る
void test_put_without_camera_base_keeps_current_value() {
  LiftSettings current;
  current.camera_base_mm = 2400;
  current.ceiling_margin_mm = 1000;
  LiftSettings out;
  TEST_ASSERT_TRUE(lift_settings_from_put(kBodyWithoutStandalone, current, &out));
  TEST_ASSERT_EQUAL_INT(2400, out.camera_base_mm);
  TEST_ASSERT_EQUAL_INT(1000, out.ceiling_margin_mm);
  TEST_ASSERT_EQUAL_INT(40, out.motor_max_pct);
}

void test_put_with_camera_base_overrides_current_value() {
  LiftSettings current;
  current.camera_base_mm = 2400;
  LiftSettings out;
  TEST_ASSERT_TRUE(lift_settings_from_put(body_with_camera_base("900").c_str(), current, &out));
  TEST_ASSERT_EQUAL_INT(900, out.camera_base_mm);
}

// 変異 4: 範囲の外の PUT で、ほかの項目だけ保存される（全体を拒否する。out は既定のまま）
void test_put_with_bad_camera_base_rejects_whole_body() {
  LiftSettings current;
  current.camera_base_mm = 2400;
  LiftSettings out;
  out.motor_max_pct = 77;
  TEST_ASSERT_FALSE(lift_settings_from_put(body_with_camera_base("5001").c_str(), current, &out));
  // 部分的に読んだ値（motor_max_pct 40 など）を out に残さない
  TEST_ASSERT_EQUAL_INT(LIFT_MOTOR_MAX_PCT_DEFAULT, out.motor_max_pct);
  TEST_ASSERT_EQUAL_INT(10, out.up.min_mm_s);  // 既定値（LiftAxisSettings）
}

// 変異 5: GET に載せない（to_json が camera_base_mm を出さない）
void test_to_json_writes_camera_base_and_round_trips() {
  LiftSettings settings;
  settings.camera_base_mm = 2400;
  char json[256];
  TEST_ASSERT_GREATER_THAN(0, lift_settings_to_json(settings, json, sizeof(json)));
  TEST_ASSERT_NOT_NULL(std::strstr(json, "\"camera_base_mm\":2400"));
  LiftSettings back;
  TEST_ASSERT_TRUE(lift_settings_from_json(json, &back));
  TEST_ASSERT_EQUAL_INT(2400, back.camera_base_mm);
  // 最悪の長さでも main.cpp の 256 バイトの書き出し先に入る
  settings.up = {255, 255, 100};
  settings.down = {100, 255, 255};
  settings.motor_max_pct = 100;
  settings.ceiling_margin_mm = 3000;
  settings.camera_base_mm = 5000;
  settings.camera_top_mm = 6000;
  char json256[256];
  TEST_ASSERT_GREATER_THAN(0, lift_settings_to_json(settings, json256, sizeof(json256)));
}

// --- camera_top_mm（2026-12-16。protocol §3。WP-LIFT-27）---

namespace {
std::string body_with_camera_top(const char* value_json) {
  return std::string("{\"lift_up\":{\"min\":5,\"max\":50,\"init\":20},"
                     "\"lift_down\":{\"min\":6,\"max\":55,\"init\":25},"
                     "\"motor_max_pct\":40,\"camera_top_mm\":") +
         value_json + "}";
}
}  // namespace

void test_camera_top_default_and_threshold() {
  TEST_ASSERT_EQUAL_INT(3300, LiftSettings().camera_top_mm);
  TEST_ASSERT_EQUAL_INT(3300, CAMERA_TOP_MM_DEFAULT);
  TEST_ASSERT_EQUAL_INT(0, CAMERA_TOP_MM_MIN);
  TEST_ASSERT_EQUAL_INT(6000, CAMERA_TOP_MM_MAX);
  TEST_ASSERT_EQUAL_INT(845, lift_settings_top_mm(LiftSettings()));  // 3300 − 2455
  TEST_ASSERT_TRUE(validate_lift_settings(LiftSettings()));
  // 下端だけを変えても床からの上端は動かさない（閾値がその分変わる）
  LiftSettings s;
  s.camera_base_mm = 1800;
  TEST_ASSERT_EQUAL_INT(1500, lift_settings_top_mm(s));
  TEST_ASSERT_TRUE(validate_lift_settings(s));
}

// 変異 3: 差 99 を通す／ちょうど 100 を拒む
void test_camera_top_diff_must_be_at_least_100() {
  LiftSettings s;  // 下端 2455
  s.camera_top_mm = 2455 + 99;
  TEST_ASSERT_FALSE(validate_lift_settings(s));
  s.camera_top_mm = 2455 + LIFT_TOP_MM_MIN;  // ちょうど 100
  TEST_ASSERT_TRUE(validate_lift_settings(s));
  TEST_ASSERT_EQUAL_INT(100, lift_settings_top_mm(s));
  s.camera_top_mm = CAMERA_TOP_MM_MIN;
  TEST_ASSERT_FALSE(validate_lift_settings(s));
  s = LiftSettings();
  s.camera_top_mm = CAMERA_TOP_MM_MAX;
  TEST_ASSERT_TRUE(validate_lift_settings(s));
  s.camera_top_mm = CAMERA_TOP_MM_MAX + 1;
  TEST_ASSERT_FALSE(validate_lift_settings(s));
  // PUT で上端だけ送ったときは今の下端と合わせて見る
  LiftSettings current;
  current.camera_base_mm = 2000;
  current.camera_top_mm = 4000;
  LiftSettings out;
  TEST_ASSERT_FALSE(lift_settings_from_put(body_with_camera_top("2099").c_str(), current, &out));
  TEST_ASSERT_TRUE(lift_settings_from_put(body_with_camera_top("2100").c_str(), current, &out));
  TEST_ASSERT_EQUAL_INT(2100, out.camera_top_mm);
  // PUT で下端だけ送ったときも今の上端と合わせて見る
  current.camera_top_mm = 3300;
  current.camera_base_mm = 2455;
  TEST_ASSERT_FALSE(
      lift_settings_from_put(body_with_camera_base("3201").c_str(), current, &out));  // 差 99
  TEST_ASSERT_TRUE(lift_settings_from_put(body_with_camera_base("3200").c_str(), current, &out));
}

void test_camera_top_out_of_range_or_wrong_type_is_rejected() {
  LiftSettings current;
  LiftSettings out;
  LiftSettings low;
  low.camera_base_mm = 0;
  low.camera_top_mm = 0;  // 差の判定用に今の値を 0 に合わせる（0 は範囲の下限）
  TEST_ASSERT_TRUE(lift_settings_from_put(body_with_camera_top("100").c_str(), low, &out));
  TEST_ASSERT_EQUAL_INT(100, out.camera_top_mm);
  // 今の下端（既定 2455）との差が 100 未満の 0 は今の値と合わせて拒否される
  TEST_ASSERT_FALSE(lift_settings_from_put(body_with_camera_top("0").c_str(), current, &out));
  TEST_ASSERT_TRUE(lift_settings_from_put(body_with_camera_top("6000").c_str(), current, &out));
  TEST_ASSERT_EQUAL_INT(6000, out.camera_top_mm);
  const char* bad[] = {"-1", "6001", "3300.5", "\"3300\"", "true", "false", "null", "[]", "{}"};
  for (const char* value : bad) {
    TEST_ASSERT_FALSE_MESSAGE(
        lift_settings_from_put(body_with_camera_top(value).c_str(), current, &out), value);
    TEST_ASSERT_FALSE_MESSAGE(lift_settings_from_json(body_with_camera_top(value).c_str(), &out),
                              value);
  }
}

// 変異 4: NVS に camera_top_mm が無いとき 3300 と読む（保存済みの下端 1800 なら 2645）
void test_saved_without_camera_top_reads_base_plus_845_and_keeps_other_items() {
  bool using_defaults = true;
  // 下端 1800 だけ保存してある古い形
  LiftSettings s = lift_settings_from_saved(body_with_camera_base("1800").c_str(), &using_defaults);
  TEST_ASSERT_FALSE(using_defaults);
  TEST_ASSERT_EQUAL_INT(1800, s.camera_base_mm);
  TEST_ASSERT_EQUAL_INT(2645, s.camera_top_mm);  // 1800 + 845
  TEST_ASSERT_EQUAL_INT(845, lift_settings_top_mm(s));
  TEST_ASSERT_EQUAL_INT(5, s.up.min_mm_s);
  TEST_ASSERT_EQUAL_INT(40, s.motor_max_pct);
  // 下端も上端も無い古い形は既定の組（2455 / 3300）で読む
  s = lift_settings_from_saved(kBodyWithoutStandalone, &using_defaults);
  TEST_ASSERT_FALSE(using_defaults);
  TEST_ASSERT_EQUAL_INT(2455, s.camera_base_mm);
  TEST_ASSERT_EQUAL_INT(3300, s.camera_top_mm);
}

void test_saved_camera_top_is_kept_and_bad_saved_camera_top_uses_defaults() {
  bool using_defaults = true;
  LiftSettings s = lift_settings_from_saved(body_with_camera_top("4000").c_str(), &using_defaults);
  TEST_ASSERT_FALSE(using_defaults);
  TEST_ASSERT_EQUAL_INT(4000, s.camera_top_mm);
  TEST_ASSERT_EQUAL_INT(40, s.motor_max_pct);
  // 差が 100 未満の保存済みは全体が既定値になる
  s = lift_settings_from_saved(body_with_camera_top("2500").c_str(), &using_defaults);
  TEST_ASSERT_TRUE(using_defaults);
  TEST_ASSERT_EQUAL_INT(3300, s.camera_top_mm);
  TEST_ASSERT_EQUAL_INT(LIFT_MOTOR_MAX_PCT_DEFAULT, s.motor_max_pct);
}

// 変異 5: PUT に camera_top_mm が無いとき既定（3300）へ戻す
void test_put_without_camera_top_keeps_current_value() {
  LiftSettings current;
  current.camera_top_mm = 4000;
  current.camera_base_mm = 2400;
  LiftSettings out;
  TEST_ASSERT_TRUE(lift_settings_from_put(kBodyWithoutStandalone, current, &out));
  TEST_ASSERT_EQUAL_INT(4000, out.camera_top_mm);
  TEST_ASSERT_EQUAL_INT(2400, out.camera_base_mm);
  TEST_ASSERT_EQUAL_INT(40, out.motor_max_pct);
}

void test_put_with_camera_top_overrides_current_value() {
  LiftSettings current;
  current.camera_top_mm = 4000;
  LiftSettings out;
  TEST_ASSERT_TRUE(lift_settings_from_put(body_with_camera_top("3500").c_str(), current, &out));
  TEST_ASSERT_EQUAL_INT(3500, out.camera_top_mm);
}

void test_put_with_bad_camera_top_rejects_whole_body() {
  LiftSettings current;
  LiftSettings out;
  out.motor_max_pct = 77;
  TEST_ASSERT_FALSE(lift_settings_from_put(body_with_camera_top("6001").c_str(), current, &out));
  TEST_ASSERT_EQUAL_INT(LIFT_MOTOR_MAX_PCT_DEFAULT, out.motor_max_pct);
  TEST_ASSERT_EQUAL_INT(3300, out.camera_top_mm);
}

void test_to_json_writes_camera_top_and_round_trips() {
  LiftSettings settings;
  settings.camera_top_mm = 4000;
  char json[256];
  TEST_ASSERT_GREATER_THAN(0, lift_settings_to_json(settings, json, sizeof(json)));
  TEST_ASSERT_NOT_NULL(std::strstr(json, "\"camera_top_mm\":4000"));
  LiftSettings back;
  TEST_ASSERT_TRUE(lift_settings_from_json(json, &back));
  TEST_ASSERT_EQUAL_INT(4000, back.camera_top_mm);
}

int main(int /*argc*/, char** /*argv*/) {
  UNITY_BEGIN();

  RUN_TEST(test_defaults_are_valid);
  RUN_TEST(test_min_above_init_is_rejected);
  RUN_TEST(test_init_above_max_is_rejected);
  RUN_TEST(test_min_above_max_is_rejected);
  RUN_TEST(test_out_of_range_is_rejected);
  RUN_TEST(test_motor_max_pct_out_of_range_is_rejected);
  RUN_TEST(test_boundary_values_are_accepted);
  RUN_TEST(test_from_json_round_trip);
  RUN_TEST(test_from_json_rejects_missing_motor_max_pct);
  RUN_TEST(test_from_json_rejects_broken_input);
  RUN_TEST(test_to_json_reports_zero_when_buffer_is_short);
  RUN_TEST(test_ceiling_standalone_default_is_true);
  RUN_TEST(test_saved_without_standalone_reads_true_and_keeps_other_items);
  RUN_TEST(test_saved_false_is_kept_and_true_is_kept);
  RUN_TEST(test_saved_missing_or_broken_uses_defaults);
  RUN_TEST(test_put_without_standalone_keeps_current_value);
  RUN_TEST(test_put_with_standalone_overrides_current_value);
  RUN_TEST(test_standalone_that_is_not_boolean_is_rejected);
  RUN_TEST(test_to_json_writes_standalone_and_round_trips);
  RUN_TEST(test_ceiling_margin_default_and_range);
  RUN_TEST(test_margin_out_of_range_or_wrong_type_is_rejected);
  RUN_TEST(test_saved_without_margin_reads_500_and_keeps_other_items);
  RUN_TEST(test_saved_margin_is_kept_and_bad_saved_margin_uses_defaults);
  RUN_TEST(test_put_without_margin_keeps_current_value);
  RUN_TEST(test_put_with_margin_overrides_current_value);
  RUN_TEST(test_put_with_bad_margin_rejects_whole_body);
  RUN_TEST(test_to_json_writes_margin_and_round_trips);
  RUN_TEST(test_camera_base_default_and_range);
  RUN_TEST(test_camera_base_out_of_range_or_wrong_type_is_rejected);
  RUN_TEST(test_saved_without_camera_base_reads_default_and_keeps_other_items);
  RUN_TEST(test_saved_camera_base_is_kept_and_bad_saved_camera_base_uses_defaults);
  RUN_TEST(test_put_without_camera_base_keeps_current_value);
  RUN_TEST(test_put_with_camera_base_overrides_current_value);
  RUN_TEST(test_put_with_bad_camera_base_rejects_whole_body);
  RUN_TEST(test_to_json_writes_camera_base_and_round_trips);
  RUN_TEST(test_camera_top_default_and_threshold);
  RUN_TEST(test_camera_top_diff_must_be_at_least_100);
  RUN_TEST(test_camera_top_out_of_range_or_wrong_type_is_rejected);
  RUN_TEST(test_saved_without_camera_top_reads_base_plus_845_and_keeps_other_items);
  RUN_TEST(test_saved_camera_top_is_kept_and_bad_saved_camera_top_uses_defaults);
  RUN_TEST(test_put_without_camera_top_keeps_current_value);
  RUN_TEST(test_put_with_camera_top_overrides_current_value);
  RUN_TEST(test_put_with_bad_camera_top_rejects_whole_body);
  RUN_TEST(test_to_json_writes_camera_top_and_round_trips);

  return UNITY_END();
}
