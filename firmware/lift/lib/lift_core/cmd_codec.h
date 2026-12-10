// JSON ⇔ hello・hold・release・ceiling・arm・arm_confirm・state（docs/plan/detailed/DetailedDesign-protocol-modules.md §1〜§3）。
// ArduinoJson は cpp 側だけで使う。
#pragma once

#include <cstddef>
#include <cstdint>

#include "lift_decide.h"  // LiftDir・LiftState・StopReason・Ceiling*・ModuleRole
#include "lift_warn.h"    // WarnReply・WarnInfo（警告の音）

// state を入れるバッファの大きさ。WP-LIFT-18 で、modules を上限まで並べ busy_label を
// 最大にし、state.arm も最大にした state を実際に作って測った長さ（1787 バイト）に、
// 余裕（約 1.3 倍）を持たせた値
// （test_cmd_codec の test_state_worst_case_fits_text_max。names.md §5.1）
constexpr size_t LIFT_STATE_TEXT_MAX = 2304;

// hello（/ws/module だけ。繋いだら 1 度）。
// 読めない hello は「ceiling_sensor: true」として扱う（protocol-modules §1.1）。
struct HelloMsg {
  bool has_sensor = true;
  bool sensor_explicit = false;  // ceiling_sensor を明示したか（天井の値の出どころにできるか。§2.3）
  ModuleRole role = ModuleRole::CONTROL;
  ModuleOperator op = ModuleOperator::HUMAN;
  char name[32] = {};
  char fw[16] = {};
  char busy_label[49] = {};  // 空なら無し（UTF-8 で 1〜48 バイト。超えたら切り詰めずに無し）
  char ip[64] = {};          // 接続元の IP。JSON には載らず、呼び出し側（main.cpp）が入れる
};

// t == "hello" のメッセージなら中身を読んで true。
// 読めないものは false を返すが、out は has_sensor = true のままにする
bool decode_hello(const char* text, HelloMsg* out);

// hold。ceiling が欠けている・読めない・知らない status・型の違う中身のときは
// hold を捨てず、has_ceiling を偽（status = MISSING）にして受け取る（protocol §2.1）。
// それ以外（読めない JSON・知らない t・press / dir / speed が読めない）は捨てて false。
// duty だけの hold は読めない hold として捨てる。
struct HoldMsg {
  int press = 0;
  LiftDir dir = LiftDir::STOP;
  int speed = 0;  // 目標の速さ [mm/s]（0 以上の整数）
  bool has_ceiling = false;
  CeilingReport ceiling;  // 受け取った時刻（received_at_ms）を stamped して返す
};

bool decode_hold(const char* text, HoldMsg* out, uint32_t received_at_ms);

// goto（目標の高さへの移動。protocol-modules §2.2）。press・target_mm・speed が読めなければ
// 捨てて false。ceiling の扱いは hold と同じ（欠けている・読めない → has_ceiling を偽）。
// target_mm の範囲の判定は受け付けのときに LiftController が行う（ここでは整数かだけ見る）
struct GotoMsg {
  int press = 0;
  int target_mm = 0;
  int speed = 0;  // 目標の速さ [mm/s]（0 以上の整数）
  bool has_ceiling = false;
  CeilingReport ceiling;
};

bool decode_goto(const char* text, GotoMsg* out, uint32_t received_at_ms);

// release。t == "release" で press が読めれば true
struct ReleaseMsg {
  int press = 0;
};

bool decode_release(const char* text, ReleaseMsg* out);

// arm（アームの制御器 → 昇降部。100 ms ごと。protocol-arm §4）。t == "arm" なら true。
// out は真偽値ならそれ、欠けている・null・型違いは ArmTri::NUL（捨てない。捨てると最後の false のまま
// 時間切れまで動ける）
struct ArmMsg {
  ArmTri out = ArmTri::NUL;
};

bool decode_arm(const char* text, ArmMsg* out);

// arm_confirm（昇降部の画面 → 昇降部。protocol-arm §7）。t == "arm_confirm" で stop が整数なら true
struct ArmConfirmMsg {
  int stop = 0;
};

bool decode_arm_confirm(const char* text, ArmConfirmMsg* out);

// ceiling（距離計を持つ上部モジュールが、止まっている間も送る。protocol-modules §2.3）。
// hold に載る ceiling と同じ中身。読めなければ false（前の値を使い続ける）
bool decode_ceiling(const char* text, CeilingReport* out, uint32_t received_at_ms);

// state を JSON にする。書き込んだバイト数を返す（バッファが足りなければ 0）。
// fw は lift_core_version() から入れる
size_t state_encode(const LiftState& state, char* out, size_t out_size);

// state の JSON を読む（往復を確かめるため）
bool state_decode(const char* text, LiftState* out);

// 警告の音の頼み（昇降部 → th のラズパイ。UTF-8 の JSON 1 つ。DetailedDesign-warn.md §5）。
// {"src":"lift","on":true,"seq":n} を作って書き込んだバイト数を返す（バッファ不足は 0）
size_t warn_encode(bool on, uint32_t seq, char* out, size_t out_size);

// 警告の音の返事を読む（ラズパイ → 昇降部）。src が "lift" で playing が真偽値のものだけ true。
// reason は 15 文字で切る（WarnReply::reason の大きさ）
bool warn_reply_decode(const char* text, WarnReply* out);
