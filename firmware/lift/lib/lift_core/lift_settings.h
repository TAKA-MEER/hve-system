// 昇降の速度の設定の検証と JSON（docs/plan/detailed/DetailedDesign-protocol.md §3）。
// Arduino.h は include しない（docs/plan/detailed/DetailedDesign-names.md §1）。
#pragma once

#include <cstddef>

#include "lift_decide.h"  // LIFT_SPEED_ABS_MAX_MM_S（検証の上限は判定と同じものを使う）

// 単体の操作（昇降部の画面・物理ボタン）でも天井で止めるかの既定（spec Ui §2.2）
constexpr bool LIFT_CEILING_STANDALONE_DEFAULT = true;

// 下端でのカメラの高さ [mm]（spec Spec-ui §2。WP-LIFT-22）。上端の閾値の計算にも使う（WP-LIFT-27）
constexpr int CAMERA_BASE_MM_DEFAULT = 2455;  // ユーザー（2026-12-07 に下端を 655 mm 上げたので 1800 から改めた）
constexpr int CAMERA_BASE_MM_MIN = 0;         // 範囲は提案
constexpr int CAMERA_BASE_MM_MAX = 5000;

// 上端でのカメラの高さ〈床から〉[mm]（spec Spec-ui §2.5。WP-LIFT-27）
constexpr int CAMERA_TOP_MM_DEFAULT = 3300;  // ユーザー（2026-12-16）
constexpr int CAMERA_TOP_MM_MIN = 0;         // 範囲は提案
constexpr int CAMERA_TOP_MM_MAX = 6000;
constexpr int LIFT_TOP_MM_MIN = 100;  // 上端は下端よりこの差以上高いこと [mm]（提案）
static_assert(CAMERA_TOP_MM_DEFAULT == CAMERA_BASE_MM_DEFAULT + LIFT_TOP_MM,
              "CAMERA_TOP_MM_DEFAULT は CAMERA_BASE_MM_DEFAULT + LIFT_TOP_MM と一致させる");

// 1 軸ぶんの下限・上限・初期値 [mm/s]
struct LiftAxisSettings {
  int min_mm_s = 10;
  int max_mm_s = 200;
  int init_mm_s = 100;
};

// 昇降の設定（DetailedDesign-names.md §1・既定値は §5.1）
struct LiftSettings {
  LiftAxisSettings up;
  LiftAxisSettings down;
  int motor_max_pct = LIFT_MOTOR_MAX_PCT_DEFAULT;  // モータへの出力の上限 [%]（Spec-ui §2.1）
  bool ceiling_standalone = LIFT_CEILING_STANDALONE_DEFAULT;  // 単体の操作でも天井で止めるか
  int ceiling_margin_mm = CEILING_MARGIN_MM_DEFAULT;  // 天井の閾値 [mm]（Spec-ui §2.3）
  int camera_base_mm = CAMERA_BASE_MM_DEFAULT;  // 下端でのカメラの高さ [mm]（Spec-ui §2）
  int camera_top_mm = CAMERA_TOP_MM_DEFAULT;    // 上端でのカメラの高さ〈床から〉[mm]（Spec-ui §2.5）
};

// 上端の閾値 [mm]（下端からの高さ）＝ camera_top_mm − camera_base_mm（protocol §3）
inline int lift_settings_top_mm(const LiftSettings& settings) {
  return settings.camera_top_mm - settings.camera_base_mm;
}

// 検証（protocol §3）: 3 項目が揃うのは構造体が保証する。
// min ≦ init ≦ max・0〜LIFT_SPEED_ABS_MAX_MM_S の整数、motor_max_pct は
// LIFT_MOTOR_MAX_PCT_MIN〜LIFT_DUTY_ABS_MAX_PCT の整数、ceiling_margin_mm は
// CEILING_MARGIN_MM_MIN〜CEILING_MARGIN_MM_MAX、camera_base_mm は
// CAMERA_BASE_MM_MIN〜CAMERA_BASE_MM_MAX、camera_top_mm は
// CAMERA_TOP_MM_MIN〜CAMERA_TOP_MM_MAX かつ差（camera_top_mm − camera_base_mm）が
// LIFT_TOP_MM_MIN 以上なら true
bool validate_lift_settings(const LiftSettings& settings);

// JSON ⇔ 構造体。形は {"lift_up":{"min":..,"max":..,"init":..},"lift_down":{...},"motor_max_pct":50,
// "ceiling_standalone":true,"ceiling_margin_mm":500,"camera_base_mm":2455,"camera_top_mm":3300}。読めない JSON・欠けた項目（motor_max_pct を含む）・型の違う値・
// 検証に通らない値は false。
// ceiling_standalone だけは欠けていてもよく、そのときは ceiling_standalone_if_missing を使う
// （ほかの項目は捨てない）。NVS は既定（true）、PUT は「いま保存している値」を渡す。
// 真偽値でない ceiling_standalone は false（検証の誤り）。
// ceiling_margin_mm も欠けていてもよく、そのときは ceiling_margin_mm_if_missing を使う
// （NVS は既定の 500、PUT は「いま保存している値」）。整数でない（小数・文字列・真偽値）・
// 範囲の外は false（検証の誤り）
// camera_base_mm も ceiling_margin_mm と同じ（NVS は既定の 2455、PUT は「いま保存している値」）
// camera_top_mm も同じ（NVS は既定の 3300（lift_settings_from_saved では保存済みの
// camera_base_mm + LIFT_TOP_MM）、PUT は「いま保存している値」）
bool lift_settings_from_json(const char* text, LiftSettings* out,
                             bool ceiling_standalone_if_missing = LIFT_CEILING_STANDALONE_DEFAULT,
                             int ceiling_margin_mm_if_missing = CEILING_MARGIN_MM_DEFAULT,
                             int camera_base_mm_if_missing = CAMERA_BASE_MM_DEFAULT,
                             int camera_top_mm_if_missing = CAMERA_TOP_MM_DEFAULT);

// PUT /api/settings 用の読み方。ceiling_standalone が本文に無ければ、いま保存している値
// （current.ceiling_standalone）を保つ（true に戻さない。古いカメラモジュールからの中継）。
// ceiling_margin_mm も同じ（current.ceiling_margin_mm を保つ）。camera_base_mm も同じ。
// camera_top_mm も同じ（current.camera_top_mm を保つ。既定に戻さない）
bool lift_settings_from_put(const char* text, const LiftSettings& current, LiftSettings* out);

// 起動時に NVS から読んだ文字列（無ければ nullptr か空）から設定を決める。
// 読めない・検証を通らないときは既定値にして *using_defaults を true にする
LiftSettings lift_settings_from_saved(const char* saved, bool* using_defaults);

// 書き込んだバイト数を返す（バッファが足りなければ 0）
size_t lift_settings_to_json(const LiftSettings& settings, char* out, size_t out_size);
