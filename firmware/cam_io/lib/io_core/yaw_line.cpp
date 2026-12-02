// YawLine（DetailedDesign-yaw-home.md §1）。白さ＝ white_high が真なら raw、偽なら 1023 − raw。
// 白でない状態で白さが ON 以上になったら白、白の状態で白さが OFF 以下になったら白でない。
// 間の値では変えない（ヒステリシス）。
#include "yaw_line.h"

YawLine::YawLine(bool white_high, int on_raw, int off_raw)
    : white_high_(white_high), on_raw_(on_raw), off_raw_(off_raw), white_(false), started_(false), edge_hs_(0) {}

void YawLine::configure(bool white_high, int on_raw, int off_raw) {
  // しきい値だけ替える。white_・started_・edge_hs_ は保つ（替えた瞬間に端を出さない）
  white_high_ = white_high;
  on_raw_ = on_raw;
  off_raw_ = off_raw;
}

void YawLine::configure_raw(int on_raw, int off_raw) {
  // L の生の値から向きと白さのしきい値を決める（DetailedDesign-yaw-home.md §8）。
  // on > off なら白で値が上がる（white_high 真）。下がるなら白さ = 1023 − raw なので
  // しきい値も 1023 − 値に直す
  const bool white_high = on_raw > off_raw;
  const int on_white = white_high ? on_raw : 1023 - on_raw;
  const int off_white = white_high ? off_raw : 1023 - off_raw;
  configure(white_high, on_white, off_white);
}

bool YawLine::update(int raw, int32_t yaw_hs) {
  const int whiteness = white_high_ ? raw : 1023 - raw;
  if (!started_) {
    // 起動直後の最初の 1 回は今の状態を決めるだけで端にしない
    started_ = true;
    white_ = whiteness >= on_raw_;
    edge_hs_ = yaw_hs;
    return false;
  }
  if (!white_) {
    if (whiteness >= on_raw_) {
      white_ = true;
      edge_hs_ = yaw_hs;
      return true;
    }
    return false;
  }
  if (whiteness <= off_raw_) {
    white_ = false;
    edge_hs_ = yaw_hs;
    return true;
  }
  return false;
}

bool YawLine::white() const { return white_; }

int32_t YawLine::edge_hs() const { return edge_hs_; }
