// UART の行の読み取り（M・R）・組み立て（C・Y・B）（DetailedDesign-protocol.md §5）。
// 読めない行は捨てる（false・0 を返し、呼び出し側は生存確認を延ばさない）。
// Arduino.h は include しない（DetailedDesign-names.md §1）。
#pragma once

// avr-gcc には C++ 標準ライブラリのヘッダが無いので C のヘッダだけを使う。
#include <stdint.h>

// UART の速さ [bps]（DetailedDesign-names.md §5.4）。UnitV2 の io_baud と揃える。
// 115200 は 16 bit の int に収まらない（AVR の int は 16 bit）ので int32_t
constexpr int32_t IO_BAUD = 115200;
// 1 行の長さの上限（DetailedDesign-protocol.md §5）。`M 65535 -1800 -680` が 20 文字
constexpr unsigned int IO_LINE_MAX = 32;

// UnitV2 からの指令（DetailedDesign-protocol.md §5 の M 行）。
// seq はログ用で判定には使わない。範囲外の値もここでは受け付け、丸めは IoController の役
struct IoCmd {
  uint16_t seq = 0;       // 0〜65535 で一周する連番
  int32_t pitch_ddeg = 0;  // ピッチの目標角 [0.1°]。未丸めの値が入るので 16 bit の int では足りない
  int32_t yaw_hsps = 0;   // ヨーの半ステップの速さ [1 秒あたり]（符号が向き。0 で止める）
};

// AVR（int が 16 bit）でも値・幅が変わらないこと。uno のビルドで縛る
static_assert(IO_BAUD == 115200, "IO_BAUD must hold 115200");
static_assert(sizeof(IoCmd::seq) == 2, "seq must be 16 bits");
static_assert(sizeof(IoCmd::pitch_ddeg) == 4, "pitch_ddeg must be 32 bits");
static_assert(sizeof(IoCmd::yaw_hsps) == 4, "yaw_hsps must be 32 bits");

// M 行を読む。読めたら true。読めなければ out を 0 にして false を返す
bool parse_m_line(const char* line, IoCmd* out);

// R 行（外力を抜く。DetailedDesign-power.md §2）を読む。読めたら true で seq を入れる。
// 読めなければ seq を 0 にして false を返す
bool parse_r_line(const char* line, uint16_t* out_seq);

// L 行（ヨーの白線のしきい値。DetailedDesign-yaw-home.md §8）を読む。
// 形は `L <on_raw> <off_raw>`。0〜1023 の整数 2 つで、同じ値・範囲外・欄の
// 過不足は読めない（false。読めなければ両方を 0 にする）
bool parse_l_line(const char* line, int* on_raw, int* off_raw);

// C 行（天井の測定 1 回）を作る。書き込んだ文字数（終端なし）を返す。
// バッファが足りない・IO_LINE_MAX を超える・fw が読めないときは 0
unsigned int format_c_line(uint32_t uno_ms, int st, int cm, char* out, unsigned int out_size);
// Y 行（ヨーの半ステップの累計。DetailedDesign-yaw-home.md §2）を out に作る。
// wl は今の白線の状態（1＝白・0＝白でない）、raw は今の A0 の生の値（0〜1023）。
// C 行と同じ規則（足りない・長すぎるときは 0）
unsigned int format_y_line(uint32_t uno_ms, int32_t yaw_hs, int wl, int raw, char* out,
                          unsigned int out_size);
// W 行（白線の端。DetailedDesign-yaw-home.md §2）を out に作る。wl は変わったあとの状態、
// yaw_hs は変わった瞬間の累計。同じ規則
unsigned int format_w_line(uint32_t uno_ms, int wl, int32_t yaw_hs, char* out, unsigned int out_size);
unsigned int format_b_line(uint32_t uno_ms, const char* fw, char* out, unsigned int out_size);
