// 昇降部の判定（純関数）。Arduino.h は include しない（docs/plan/detailed/DetailedDesign-names.md §1）。
// 規則は docs/plan/detailed/DetailedDesign.md §4.1 の表の順。定数の値は DetailedDesign-names.md §5.1。
#pragma once

#include <cstdint>

#include "ceiling_check.h"  // StopReason・CeilingReport・CEILING_*
#include "lift_warn.h"     // WarnInfo（state.warn）

// 方向（DetailedDesign-protocol.md §2.1 の値 up / down / stop）
enum class LiftDir : uint8_t {
  STOP = 0,
  UP = 1,
  DOWN = 2,
};

// 判定に使う定数（DetailedDesign-names.md §5.1）
constexpr uint32_t LIFT_CMD_TIMEOUT_MS = 600;  // 持ち主の hold が途絶えたら止まるまでの時間
constexpr uint32_t HEIGHT_STALE_MS = 600;      // 高さを「読めない」とみなすまでの時間（仮値）
constexpr int LIFT_TOP_MM = 845;               // 上端の閾値 [mm]（仮。2026-12-11 にカメラの高さで床から 3300 mm〈下端 2455 ＋ 845〉にして 1145 から。-1 にすると未設定: 判定 #6 をしない・#2a）
// 上端の検知の有効（W-1 は 2026-10-28 に解いた）。state.top_detect の元で、判定 #4・#6 は常に行う
constexpr bool LIFT_TOP_DETECT_ENABLED = true;
constexpr int LIFT_MAX_RUN_PCT = 150;           // 連続駆動の上限 = 全行程の何 % を進んだとみなしたら止めるか [%]（仮。#4b）
constexpr int LIFT_STROKE_FALLBACK_MM = 945;    // LIFT_TOP_MM が未設定（-1）のとき #8 が使う全行程 [mm]（仮。2026-12-11 に上端の閾値 845 ＋ 100 mm にして 1245 から）
constexpr int LIFT_DUTY_ABS_MAX_PCT = 100;      // デューティの絶対上限 [%]。% ⇔ PWM の換算の基準（モータ保護の上限ではない）
constexpr int LIFT_DUTY_ABS_MAX_PERMILLE = 1000;  // デューティの絶対上限 [‰]。SpeedLoop の出力・motor_set・motor_duty_to_pwm の単位（DetailedDesign.md §4.1.2）
constexpr int LIFT_MOTOR_MAX_PCT_DEFAULT = 50;  // モータへの出力の上限の既定値 [%]（定格 12 V ÷ 電源 24 V。Spec-ui §2.1）
constexpr int LIFT_MOTOR_MAX_PCT_MIN = 10;      // モータへの出力の上限の下限 [%]（同上。上限は LIFT_DUTY_ABS_MAX_PCT）
constexpr int LIFT_SPEED_ABS_MAX_MM_S = 255;    // 速さの絶対上限 [mm/s]（spec Spec-ui §2。昇降機の限界の実測を踏まえた確定値）
constexpr uint32_t LIFT_ARM_LINK_TIMEOUT_MS = 1000;  // 最後の arm からこれだけ届かなければアームの制御器と通信できない（仮。#4e）
constexpr uint32_t LIFT_STALL_MS = 500;         // 出力しているのに進まなければ止めるまでの時間（仮）
// 止めずに済む進行方向への最小の進みは hal_core.h の LIFT_STALL_MIN_UM /
// LIFT_STALL_MIN_COUNTS（µm で決めて LIFT_UM_PER_COUNT で割る。#8a）

// goto で目標の高さに「着いた」とみなす幅 [mm]（仮。spec H-M6。偽の昇降部と同じ値）
constexpr int LIFT_GOTO_TOL_MM = 10;

// state.goto.status（protocol-modules §3）
enum class GotoStatus : uint8_t {
  MOVING = 0,
  ARRIVED,
  NOT_ARRIVED,
};

// state.goto（最後の goto。次の goto まで残す。起動してから無ければ present が偽 = null）
struct GotoInfo {
  bool present = false;
  char by[32] = {};  // 送った接続の name（名前が無ければ anon-<接続番号>）
  int press = 0;
  int target_mm = 0;
  GotoStatus status = GotoStatus::NOT_ARRIVED;
  StopReason reason = StopReason::NONE;
};

// 上部モジュールの役割・人か自動か（hello の role / operator。
// DetailedDesign-protocol-modules.md §1.1）
enum class ModuleRole : uint8_t {
  CONTROL = 0,   // 昇降を命じる
  OBSERVE = 1,   // 状態を読むだけ（命令は捨てる）
  ARM = 2,       // アームの制御器（測定機構。昇降を命じ、arm を送る。1 本だけ。protocol-arm §2）
};

enum class ModuleOperator : uint8_t {
  HUMAN = 0,  // 人が操作する画面の中継（カメラモジュール）
  AUTO = 1,   // 自分で判断して動かす（fk・ss）
};

// state.ceiling.standalone（単体の操作の天井。protocol-modules §2.5。2026-11-06）
enum class StandaloneCeiling : uint8_t {
  USE = 0,      // 新しい値があり、設定も入。その値で止める
  SETTING_OFF,  // 設定 ceiling_standalone が切
  NO_SOURCE,    // 出どころが無い・どれも古い。天井を使わない（CEILING_STALE にしない）
};

// state.modules に並べる接続の数。config.h の LIFT_MODULE_MAX_CONN と同じ値に保つ
// （main.cpp の static_assert で確かめる。2026-11-05）
constexpr int LIFT_MODULE_LIST_MAX = 6;

// LiftController・LiftArbiter が覚える接続の数。画面（LIFT_UI_CLIENTS_MAX）＋上部モジュール
// （LIFT_MODULE_MAX_CONN）＋物理ボタン 1 が入る数。config.h の 2 つの値との関係は
// main.cpp の static_assert で確かめる（lift_core は config.h を include できないため）
constexpr int LIFT_CONN_SLOTS = 4 + LIFT_MODULE_LIST_MAX + 1;

// state.modules の 1 要素（DetailedDesign-protocol-modules.md §3）
struct ModuleInfo {
  char name[32] = {};
  ModuleRole role = ModuleRole::CONTROL;
  ModuleOperator op = ModuleOperator::HUMAN;
  bool ceiling_sensor = true;
  char busy_label[49] = {};  // 空なら無し（UTF-8 で最大 48 バイト）
  char ip[64] = {};
  char fw[16] = {};
};

// null / false / true の 3 値（state.arm の欄・arm の out。protocol-arm §4・§7）
enum class ArmTri : uint8_t {
  NUL = 0,  // 分からない（JSON の null）
  NO,       // false
  YES,      // true
};

// state.arm（protocol-arm §7 の表。測定機構。どれも null なら ArmTri::NUL・confirm は 0）
struct ArmInfo {
  ArmTri attached = ArmTri::NUL;  // アームの制御器と通信できて、付いているとみなしているか
  ArmTri link = ArmTri::NUL;      // いま通信できているか
  int confirm = 0;                // #4e の確認待ちの番号（1 から。0 は確認待ちでない = null）
  ArmTri out = ArmTri::NUL;       // 腕が格納位置にないか（NVS に書いたあとの値だけ）
};

// 昇降部からカメラ部へ返す状態（DetailedDesign-protocol.md §2.2）
struct LiftState {
  int seq = 0;                  // 送出ごとの連番
  LiftDir dir = LiftDir::STOP;  // 指令ではなく、実際にモータへ出している方向
  int duty = 0;                 // 実際にモータへ出しているデューティ [%]（内部は ‰・送るのは四捨五入した %）
  int speed = 0;                // 目標の速さ [mm/s]
  int speed_meas = 0;           // エンコーダで測った速さ [mm/s]（上向きが正）
  StopReason reason = StopReason::NONE;
  bool bottom = false;
  int height_mm = 0;
  bool height_ok = false;  // 読み値が有効で、HEIGHT_STALE_MS 以内か（表示用）
  bool top_detect = false;  // 上端の検知が有効か（LIFT_TOP_MM が未設定の -1 のときは false）
  // 持ち主の最後の hold に載っていた天井の値（古さは受け取ってからの経過を足したもの）
  bool ceiling_used = false;  // 持ち主の命令に天井の値を使っているか
  bool ceiling_present = false;  // 天井の値があるか（無いとき state の ceiling は null）
  CeilingStatus ceiling_status = CeilingStatus::MISSING;
  int ceiling_mm = 0;
  uint32_t ceiling_age_ms = 0;
  bool ceiling_ok = false;  // ceiling_check() の結果
  StopReason ceiling_reason = StopReason::CEILING_STALE;
  // 天井の値を送ってきた接続の名前（判定に使った値。無ければ空）
  char ceiling_from[32] = {};
  // いま単体の操作（画面・物理ボタン）で上げたら天井を使うか。持ち主が誰でも毎周期決める
  StandaloneCeiling ceiling_standalone = StandaloneCeiling::NO_SOURCE;
  // 持ち主（いなければ has_owner が偽。種類は lift_arbiter.h の ConnKind）
  bool has_owner = false;
  uint8_t owner_kind = 0;  // 0 = UI（画面）・1 = MODULE（上部モジュール）・2 = BUTTON（物理ボタン）・3 = ARM（アームの制御器）
  char owner_name[32] = {};  // owner が module・arm のときの接続の名前（それ以外は空）
  ModuleOperator owner_operator = ModuleOperator::HUMAN;  // has_owner のときだけ意味を持つ
  bool homed = false;        // 原点を取ったか（電源を入れてから一度下端に着いたか）
  int ui_clients = 0;        // /ws/ui に繋いでいる画面の数
  // 繋がっている上部モジュールの一覧（observe を含む。今の module を置き換える）
  ModuleInfo modules[LIFT_MODULE_LIST_MAX] = {};
  int module_count = 0;
  uint32_t cmd_age_ms = 0;
  GotoInfo goto_info;  // state.goto（C++ の予約語を避けた名前）
  ArmInfo arm;         // state.arm（測定機構。WP-LIFT-18）
  WarnInfo warn;       // state.warn（警告の音。WP-LIFT-25）
};

// 判定の入力。全部「外界から受け取った値」だけで、状態を持たない。
struct LiftDecideInput {
  // 測定機構の #4e が立っているか（呼び出し側が持つ。立っていれば持ち主・向きに関わらず止める。表 0）
  bool arm_link_stop = false;
  bool has_cmd = false;  // 持ち主がいるか（いないときは owner_empty_reason で止める）
  StopReason owner_empty_reason = StopReason::CMD_TIMEOUT;  // 持ち主がいないときの停止理由
  LiftDir dir = LiftDir::STOP;  // 持ち主の命令の方向
  int speed_mm_s = 0;           // 持ち主の命令の速さ [mm/s]
  bool stalled = false;         // 出力しているのにエンコーダが進んでいない（#8a。呼び出し側が数える）
  CeilingReport ceiling;        // 持ち主の最後の hold に載っていた天井の値
  bool connection_has_sensor = true;  // 持ち主の接続が距離計を持つか
  int ceiling_margin_mm = CEILING_MARGIN_MM_DEFAULT;  // 天井の閾値 [mm]（設定 ceiling_margin_mm）
  uint32_t now_ms = 0;
  bool bottom_pressed = false;
  int height_mm = 0;
  bool height_ok = false;         // センサの読み値そのものの有効性（鮮度ではない）
  uint32_t height_at_ms = 0;      // その読み値を得た時刻
  int top_mm = LIFT_TOP_MM;       // 上端の閾値。-1 は未設定
  uint32_t run_travel_um = 0;     // 現在の方向について、実際にモータを回した間に目標の速さで進んだとみなした距離 [µm]
};

// 連続駆動の上限 [µm]（表 8）。全行程は top_mm（0 以上）または LIFT_STROKE_FALLBACK_MM（-1）
constexpr uint32_t lift_max_run_um(int top_mm) {
  return static_cast<uint32_t>(top_mm >= 0 ? top_mm : LIFT_STROKE_FALLBACK_MM) * 10u *
         static_cast<uint32_t>(LIFT_MAX_RUN_PCT);
}

struct LiftDecideResult {
  LiftDir dir = LiftDir::STOP;
  int speed_mm_s = 0;  // 目標の速さ [mm/s]。デューティは SpeedLoop が決める
  StopReason reason = StopReason::NONE;
};

// 経過時間（ms）を数える**唯一の**関数（DetailedDesign-names.md §1）。
//
// millis() は約 49.7 日で一周して 0 に戻るので、int64 に広げてから引くと、
// 一周をまたいだ直後に経過時間が巨大な負の値になり、ウォッチドッグも高さの
// 鮮度も効かなくなる（指令が途絶えても止まらない）。
//
// そのため uint32 のまま（2^32 を法として）引き算してから int32 に直す。
// こうすると一周をまたいでも正しい経過時間が出る。割り込みや WS のタスクが
// now より少し新しい時刻を書いた場合は小さな負の値になるので、誤停止しない。
int32_t elapsed_ms(uint32_t now_ms, uint32_t then_ms);

// 高さの読み値が HEIGHT_STALE_MS 以内か（= 上昇してよい高さか）。
// lift_decide の表 4 と LiftController の state.height_ok がここだけを共有する。
bool height_is_fresh(uint32_t now_ms, uint32_t height_at_ms);

// DetailedDesign.md §4.1 の表の順に、最初に当たったもので止める。
LiftDecideResult lift_decide(const LiftDecideInput& in);
