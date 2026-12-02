// ヨーの原点取りの白線の判定（DetailedDesign-yaw-home.md §1）。アナログの生の値を
// ヒステリシス付きのしきい値で白い・白でないに変え、状態が変わった呼び出しで端を出す。
// Arduino.h は include しない（DetailedDesign-names.md §1）。しきい値は config.h の
// YAW_LINE_* を main.cpp が渡す（io_core は実物のピンを知らない）。
#pragma once

// avr-gcc には C++ 標準ライブラリのヘッダが無いので C のヘッダだけを使う。
#include <stdint.h>

class YawLine {
 public:
  // white_high: 白で A0 の値が上がるか（白さの取り方）。on_raw / off_raw: 白さの
  // しきい値（config.h の YAW_LINE_ON_RAW / YAW_LINE_OFF_RAW）
  YawLine(bool white_high, int on_raw, int off_raw);

  // しきい値だけ替える（DetailedDesign-yaw-home.md §8）。白の状態（white_）と
  // started_ は保つので、替えた瞬間に端は出ない（次の update から新しいしきい値で判定）。
  // on_raw / off_raw は白さのしきい値（コンストラクタと同じ取り方）
  void configure(bool white_high, int on_raw, int off_raw);

  // L 行の生の値（on_raw / off_raw）から向きと白さのしきい値を決めて configure を呼ぶ
  // （DetailedDesign-yaw-home.md §6・§8）。on > off なら白で値が上がる（white_high 真）、
  // 下がるなら 1023 − 値に直す。main.cpp は呼ぶだけ（ホスト試験で縛る）
  void configure_raw(int on_raw, int off_raw);

  // 生の値 raw（0〜1023）と、そのときのヨーの半ステップの累計 yaw_hs を渡す。
  // 状態が変わった呼び出しだけ true を返し、そのときの yaw_hs を edge_hs() に覚える。
  // 起動直後の最初の 1 回は今の状態を決めるだけで端にしない（偽の端を出さない）。
  bool update(int raw, int32_t yaw_hs);

  // いまの状態（true＝白の上にいる）
  bool white() const;

  // 変わった瞬間の累計（update が true を返した呼び出しの yaw_hs）
  int32_t edge_hs() const;

 private:
  bool white_high_;
  int on_raw_;
  int off_raw_;
  bool white_;
  bool started_;
  int32_t edge_hs_;
};
