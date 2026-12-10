// 動いている間の警告の音の判定（docs/plan/detailed/DetailedDesign-warn.md。2026-12-10 改定: 動き出す前の待機は無い）。
// spec Spec-safety.md §6。Arduino.h は include しない。モータへの出力は遅らせない・止めない。
#pragma once

#include <cstddef>
#include <cstdint>

constexpr uint32_t LIFT_WARN_REPLY_GRACE_MS = 600;    // **仮**（鳴らし始めの猶予）
constexpr uint32_t LIFT_WARN_REPLY_STALE_MS = 600;    // **仮**（返事が新しいとみなす時間）

// 段（OFF = 鳴らしていない、RUN = 鳴らすよう頼んでいる）
enum class WarnPhase : uint8_t {
  OFF = 0,
  RUN,
};

// 鳴っているか（画面に出すだけ。動きには効かせない。state.warn.audible の none / wait / ok / no）
enum class WarnAudible : uint8_t {
  NONE = 0,
  WAIT,
  OK,
  NO,
};

// th のラズパイからの返事。reason は 15 文字で切る（state.warn.reason の上限に合わせる）。
struct WarnReply {
  bool playing = false;
  int seq = 0;
  char cue[32] = {};
  char reason[16] = {};
};

// state.warn（{"on": bool, "audible": ..., "reason": ""}）
struct WarnInfo {
  bool on = false;  // 鳴らすよう頼んでいるか（sound_on()）
  WarnAudible audible = WarnAudible::NONE;
  char reason[16] = {};  // audible が no のときの理由。ほかは ""
};

class LiftWarn {
 public:
  // 時間は試験で渡せるようにする（本番の既定は上の定数）
  explicit LiftWarn(uint32_t reply_grace_ms = LIFT_WARN_REPLY_GRACE_MS,
                    uint32_t reply_stale_ms = LIFT_WARN_REPLY_STALE_MS)
      : grace_ms_(reply_grace_ms), stale_ms_(reply_stale_ms) {}

  // 毎周期呼ぶ。want が真なら RUN（鳴らす）、偽なら OFF。戻り値は want のまま
  // （モータへの出力を遅らせない。呼び出し側は moving に使わないこと）
  bool update(bool want, uint32_t now_ms);

  // 返事を受ける（playing / reason だけ覚える）。src の確かさは warn_reply_decode が見る
  void on_reply(const WarnReply& reply, uint32_t now_ms);

  WarnPhase phase() const { return phase_; }
  bool sound_on() const { return phase_ == WarnPhase::RUN; }

  // 鳴っているか（画面に出すだけ）
  WarnAudible audible(uint32_t now_ms) const;
  // audible が no のときの理由（no_reply・not_playing・返事の reason）。ほかは ""
  const char* reason(uint32_t now_ms) const;

  // state.warn に載せる形にまとめる
  WarnInfo info(uint32_t now_ms) const;

 private:
  void clear_reply();

  uint32_t grace_ms_;
  uint32_t stale_ms_;
  WarnPhase phase_ = WarnPhase::OFF;
  uint32_t started_at_ms_ = 0;  // 鳴らし始めた（OFF → RUN）時刻
  bool has_reply_ = false;      // いまの鳴らし始めのあと返事を受けたか
  bool ever_playing_ = false;   // いまの鳴らし始めのあと playing: true を受けたか
  WarnReply last_reply_{};
  uint32_t last_reply_at_ms_ = 0;
};
