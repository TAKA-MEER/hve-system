// 指令を受け、ウォッチドッグと丸めをして、その結果をハードウェアへ出すところ。
// DetailedDesign.md §4.5 の IoController。ハードウェアは io_hal.h の抽象を通す。
// 途絶えたときはヨーを止めてコイルの電流を切り、ピッチはパルスを止めずその角度で保つ
// （DetailedDesign.md §3.4・DetailedDesign-hardware.md §2.4）。
// ただし R 行を受けたら力を抜き（サーボのパルスを止める）、次の M 行まで止めたままにする
// （DetailedDesign-power.md §2）。
#pragma once

// avr-gcc には C++ 標準ライブラリのヘッダが無いので C のヘッダだけを使う。
#include <stdint.h>

#include "io_codec.h"
#include "io_hal.h"

// 指令が途絶えたとみなすまでの時間 [ms]（仮。io_cmd_period_ms の 6 倍）
constexpr uint32_t IO_CMD_TIMEOUT_MS = 300;
// ヨーの速さの上限 [半ステップ毎秒]（axis_speed_abs_max_dps と揃える。60 deg/s 相当）
constexpr int32_t YAW_HSPS_ABS_MAX = 680;
// ピッチの可動範囲 [°]（仮。UnitV2 側の -60〜45 を下回らない 2 つ目の守り）
constexpr int PITCH_MIN_DEG = -60;
constexpr int PITCH_MAX_DEG = 60;
// 起動時・再起動時に向く角度 [°]（正面・水平。サーボの性質で一気に動く）
constexpr int PITCH_INITIAL_DEG = 0;

class IoController {
 public:
  explicit IoController(IoHal* hal);

  // UnitV2 からの指令を受ける。読めない行はここへ渡さない（捨てると途絶えて止まる）
  void on_command(const IoCmd& cmd, uint32_t now_ms);

  // R 行（力を抜く）を受けた。ピッチのパルスを止め、ヨーを止める。
  // 次の on_command まで抜いたまま（途絶えても戻らない）
  void on_relax(uint16_t seq, uint32_t now_ms);

  // 判定して、その結果をハードウェアへ出す。指令をそのまま流さないこと
  void tick(uint32_t now_ms);

  // ヨーを回した半ステップの累計（io_hal.h の yaw_hs_total）
  int32_t yaw_hs() { return hal_->yaw_hs_total(); }

  // Y 行（DetailedDesign-protocol.md §5・DetailedDesign-yaw-home.md §2）を out に作る。
  // wl は今の白線の状態（1＝白・0＝白でない）、raw は今の A0 の生の値。文字数（終端なし）を返す。作れなければ 0
  unsigned int format_y(uint32_t uno_ms, int wl, int raw, char* out, unsigned int out_size);

 private:
  IoHal* hal_;
  bool has_cmd_;
  int pitch_ddeg_;      // 丸め済みの目標角 [0.1°]
  int32_t yaw_hsps_;    // 丸め済みの速さ [半ステップ毎秒]
  uint32_t cmd_at_ms_;  // 最後の指令を受けた時刻
  bool relaxed_;        // R 行で力を抜いた状態（次の M 行で解ける）
};
