// 動いている間の警告の音の判定（DetailedDesign-warn.md。2026-12-10 改定）。
#include "lift_warn.h"

#include <cstring>

#include "lift_decide.h"  // elapsed_ms（経過時間の唯一の関数）

bool LiftWarn::update(bool want, uint32_t now_ms) {
  if (!want) {
    phase_ = WarnPhase::OFF;
    clear_reply();
    return false;
  }
  if (phase_ == WarnPhase::OFF) {
    phase_ = WarnPhase::RUN;
    started_at_ms_ = now_ms;
    clear_reply();
  }
  return true;  // RUN（モータへの出力は呼び出し側が want で決める。ここでは遅らせない）
}

void LiftWarn::on_reply(const WarnReply& reply, uint32_t now_ms) {
  if (!sound_on()) {
    return;  // 鳴らしていないときの返事は覚えない（判定は sound_on の間だけ）
  }
  last_reply_ = reply;
  last_reply_at_ms_ = now_ms;
  has_reply_ = true;
  if (reply.playing) {
    ever_playing_ = true;
  }
}

WarnAudible LiftWarn::audible(uint32_t now_ms) const {
  if (!sound_on()) {
    return WarnAudible::NONE;
  }
  // 鳴らし始めてから猶予未満で、まだ playing: true を受けていない
  if (elapsed_ms(now_ms, started_at_ms_) < static_cast<int32_t>(grace_ms_) && !ever_playing_) {
    return WarnAudible::WAIT;
  }
  if (has_reply_) {
    const int32_t age = elapsed_ms(now_ms, last_reply_at_ms_);
    if (age >= 0 && static_cast<uint32_t>(age) <= stale_ms_) {
      return last_reply_.playing ? WarnAudible::OK : WarnAudible::NO;
    }
  }
  return WarnAudible::NO;  // 返事が来ない・古い
}

const char* LiftWarn::reason(uint32_t now_ms) const {
  if (audible(now_ms) != WarnAudible::NO) {
    return "";
  }
  if (has_reply_) {
    const int32_t age = elapsed_ms(now_ms, last_reply_at_ms_);
    if (age >= 0 && static_cast<uint32_t>(age) <= stale_ms_ && !last_reply_.playing) {
      return last_reply_.reason[0] != '\0' ? last_reply_.reason : "not_playing";
    }
  }
  return "no_reply";
}

WarnInfo LiftWarn::info(uint32_t now_ms) const {
  WarnInfo out;
  out.on = sound_on();
  out.audible = audible(now_ms);
  if (out.audible == WarnAudible::NO) {
    const char* text = reason(now_ms);
    std::strncpy(out.reason, text, sizeof(out.reason) - 1);
    out.reason[sizeof(out.reason) - 1] = '\0';
  }
  return out;
}

void LiftWarn::clear_reply() {
  has_reply_ = false;
  ever_playing_ = false;
  last_reply_ = WarnReply();
  last_reply_at_ms_ = 0;
}
