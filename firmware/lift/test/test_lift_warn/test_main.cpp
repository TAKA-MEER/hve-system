// Unity の試験（env:native）。LiftWarn の段と鳴っているかの判定（DetailedDesign-warn.md。2026-12-10 改定）。
// 動き出す前の待機は無い: update(true) の最初の周期から RUN で、返事の有無に依らず真を返す。
#include <unity.h>

#include <cstring>

#include "lift_warn.h"

namespace {

WarnReply reply(bool playing, const char* reason = "") {
  WarnReply r;
  r.playing = playing;
  std::strncpy(r.reason, reason, sizeof(r.reason) - 1);
  return r;
}

void assert_phase(WarnPhase expected, const LiftWarn& warn) {
  TEST_ASSERT_EQUAL_INT(static_cast<int>(expected), static_cast<int>(warn.phase()));
}

void assert_audible(WarnAudible expected, const LiftWarn& warn, uint32_t now_ms) {
  TEST_ASSERT_EQUAL_INT(static_cast<int>(expected), static_cast<int>(warn.audible(now_ms)));
}

}  // namespace

void test_update_true_is_run_from_the_first_cycle() {
  LiftWarn warn;
  TEST_ASSERT_FALSE(warn.update(false, 0));
  assert_phase(WarnPhase::OFF, warn);
  TEST_ASSERT_FALSE(warn.sound_on());
  // 待機は無い。最初の周期から鳴らすよう頼み、真を返す（呼び出し側の出力は遅れない）
  TEST_ASSERT_TRUE(warn.update(true, 1000));
  assert_phase(WarnPhase::RUN, warn);
  TEST_ASSERT_TRUE(warn.sound_on());
  TEST_ASSERT_TRUE(warn.update(true, 1001));
}

void test_update_false_returns_to_off() {
  LiftWarn warn;
  TEST_ASSERT_TRUE(warn.update(true, 0));
  TEST_ASSERT_FALSE(warn.update(false, 100));  // 止まったら OFF（変異 3・4）
  assert_phase(WarnPhase::OFF, warn);
  TEST_ASSERT_FALSE(warn.sound_on());
  assert_audible(WarnAudible::NONE, warn, 100);
  // 押し直したらまた RUN（待機は無い）
  TEST_ASSERT_TRUE(warn.update(true, 200));
  assert_phase(WarnPhase::RUN, warn);
}

void test_update_one_false_cycle_turns_off() {
  LiftWarn warn;
  TEST_ASSERT_TRUE(warn.update(true, 0));
  TEST_ASSERT_FALSE(warn.update(false, 100));  // 1 周期でも偽になれば OFF
  assert_phase(WarnPhase::OFF, warn);
  TEST_ASSERT_TRUE(warn.update(true, 200));
}

void test_reply_does_not_gate_update() {
  // 返事が無くても・playing: false でも update は真のまま（変異 1・2）
  LiftWarn warn;
  TEST_ASSERT_TRUE(warn.update(true, 0));
  TEST_ASSERT_TRUE(warn.update(true, 1000));  // 返事なし
  warn.on_reply(reply(false, "muted"), 1100);
  TEST_ASSERT_TRUE(warn.update(true, 1200));
  assert_phase(WarnPhase::RUN, warn);
}

void test_audible_wait_during_grace_without_playing_true() {
  LiftWarn warn;
  assert_audible(WarnAudible::NONE, warn, 0);
  TEST_ASSERT_EQUAL_STRING("", warn.reason(0));
  TEST_ASSERT_TRUE(warn.update(true, 0));
  assert_audible(WarnAudible::WAIT, warn, 0);
  assert_audible(WarnAudible::WAIT, warn, 599);
  TEST_ASSERT_EQUAL_STRING("", warn.reason(599));
  // 猶予を過ぎて返事が無ければ no_reply
  assert_audible(WarnAudible::NO, warn, 600);
  TEST_ASSERT_EQUAL_STRING("no_reply", warn.reason(600));
}

void test_audible_ok_when_playing_true_is_fresh() {
  LiftWarn warn;
  TEST_ASSERT_TRUE(warn.update(true, 0));
  warn.on_reply(reply(true), 100);
  assert_audible(WarnAudible::OK, warn, 100);
  TEST_ASSERT_EQUAL_STRING("", warn.reason(100));
  assert_audible(WarnAudible::OK, warn, 700);
  // 600 ms を過ぎて古くなれば no_reply
  assert_audible(WarnAudible::NO, warn, 701);
  TEST_ASSERT_EQUAL_STRING("no_reply", warn.reason(701));
}

void test_audible_no_when_not_playing_with_reply_reason() {
  LiftWarn warn;
  TEST_ASSERT_TRUE(warn.update(true, 0));
  warn.on_reply(reply(false, "muted"), 700);
  assert_audible(WarnAudible::NO, warn, 700);
  TEST_ASSERT_EQUAL_STRING("muted", warn.reason(700));
  // reason が空なら not_playing
  warn.on_reply(reply(false, ""), 800);
  TEST_ASSERT_EQUAL_STRING("not_playing", warn.reason(800));
  // 古い返事は no_reply に戻る
  TEST_ASSERT_EQUAL_STRING("no_reply", warn.reason(1401));
}

void test_audible_stale_reply_falls_back_to_no_reply() {
  LiftWarn warn;
  TEST_ASSERT_TRUE(warn.update(true, 0));
  warn.on_reply(reply(true), 2000);
  assert_audible(WarnAudible::OK, warn, 2600);
  assert_audible(WarnAudible::NO, warn, 2601);
  TEST_ASSERT_EQUAL_STRING("no_reply", warn.reason(2601));
}

void test_reply_while_off_is_ignored_and_cleared_on_restart() {
  LiftWarn warn;
  warn.on_reply(reply(true), 0);  // OFF の間の返事は覚えない
  TEST_ASSERT_TRUE(warn.update(true, 100));
  assert_audible(WarnAudible::WAIT, warn, 100);
  warn.on_reply(reply(true), 200);
  assert_audible(WarnAudible::OK, warn, 200);
  TEST_ASSERT_FALSE(warn.update(false, 300));
  assert_audible(WarnAudible::NONE, warn, 300);
  // 再開したら返事の記憶も戻る（古い ok は引き継がない）
  TEST_ASSERT_TRUE(warn.update(true, 400));
  assert_audible(WarnAudible::WAIT, warn, 400);
}

void test_info_carries_on_audible_and_reason() {
  LiftWarn warn;
  WarnInfo off = warn.info(0);
  TEST_ASSERT_FALSE(off.on);
  TEST_ASSERT_EQUAL_INT(static_cast<int>(WarnAudible::NONE), static_cast<int>(off.audible));
  TEST_ASSERT_EQUAL_STRING("", off.reason);
  TEST_ASSERT_TRUE(warn.update(true, 0));
  WarnInfo on = warn.info(600);
  TEST_ASSERT_TRUE(on.on);
  TEST_ASSERT_EQUAL_INT(static_cast<int>(WarnAudible::NO), static_cast<int>(on.audible));
  TEST_ASSERT_EQUAL_STRING("no_reply", on.reason);
}

int main(int /*argc*/, char** /*argv*/) {
  UNITY_BEGIN();
  RUN_TEST(test_update_true_is_run_from_the_first_cycle);
  RUN_TEST(test_update_false_returns_to_off);
  RUN_TEST(test_update_one_false_cycle_turns_off);
  RUN_TEST(test_reply_does_not_gate_update);
  RUN_TEST(test_audible_wait_during_grace_without_playing_true);
  RUN_TEST(test_audible_ok_when_playing_true_is_fresh);
  RUN_TEST(test_audible_no_when_not_playing_with_reply_reason);
  RUN_TEST(test_audible_stale_reply_falls_back_to_no_reply);
  RUN_TEST(test_reply_while_off_is_ignored_and_cleared_on_restart);
  RUN_TEST(test_info_carries_on_audible_and_reason);
  return UNITY_END();
}
