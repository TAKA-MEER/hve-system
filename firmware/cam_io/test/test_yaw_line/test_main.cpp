// Unity の試験（env:native）。YawLine の判定（DetailedDesign-yaw-home.md §1）。
// ヒステリシス・白さの向き・起動直後の扱い・端の累計を縛る。
#include <unity.h>

#include "yaw_line.h"

namespace {

// 既定は config.h の仮値（YAW_LINE_WHITE_HIGH=true・ON=600・OFF=400）と同じ
YawLine make_line() { return YawLine(true, 600, 400); }

}  // namespace

void test_first_call_never_produces_edge_when_white() {
  YawLine line = make_line();
  TEST_ASSERT_FALSE(line.update(1023, 100));
  TEST_ASSERT_TRUE(line.white());
  TEST_ASSERT_EQUAL_INT32(100, line.edge_hs());
}

void test_first_call_never_produces_edge_when_not_white() {
  YawLine line = make_line();
  TEST_ASSERT_FALSE(line.update(0, -50));
  TEST_ASSERT_FALSE(line.white());
}

void test_enters_white_at_on_threshold() {
  YawLine line = make_line();
  line.update(0, 0);
  TEST_ASSERT_FALSE(line.update(599, 10));
  TEST_ASSERT_FALSE(line.white());
  TEST_ASSERT_TRUE(line.update(600, 123));
  TEST_ASSERT_TRUE(line.white());
  TEST_ASSERT_EQUAL_INT32(123, line.edge_hs());
}

void test_stays_white_between_thresholds() {
  YawLine line = make_line();
  line.update(0, 0);
  line.update(600, 10);
  TEST_ASSERT_FALSE(line.update(500, 20));
  TEST_ASSERT_TRUE(line.white());
  TEST_ASSERT_FALSE(line.update(401, 30));
  TEST_ASSERT_TRUE(line.white());
}

void test_leaves_white_at_off_threshold() {
  YawLine line = make_line();
  line.update(0, 0);
  line.update(600, 10);
  TEST_ASSERT_TRUE(line.update(400, 200));
  TEST_ASSERT_FALSE(line.white());
  TEST_ASSERT_EQUAL_INT32(200, line.edge_hs());
}

void test_stays_not_white_between_thresholds() {
  YawLine line = make_line();
  line.update(0, 0);
  TEST_ASSERT_FALSE(line.update(500, 10));
  TEST_ASSERT_FALSE(line.white());
}

void test_edge_hs_is_from_edge_call_not_previous_call() {
  YawLine line = make_line();
  line.update(0, 100);
  line.update(0, 200);
  TEST_ASSERT_TRUE(line.update(1023, 123));
  TEST_ASSERT_EQUAL_INT32(123, line.edge_hs());
  line.update(1023, 300);
  TEST_ASSERT_TRUE(line.update(0, 456));
  TEST_ASSERT_EQUAL_INT32(456, line.edge_hs());
}

void test_whiteness_is_inverted_when_white_high_is_false() {
  YawLine line(false, 600, 400);
  TEST_ASSERT_FALSE(line.update(1023, 0));
  TEST_ASSERT_FALSE(line.white());
  // 生の値が低いほど白さが高い（1023 − raw）
  TEST_ASSERT_TRUE(line.update(0, 77));
  TEST_ASSERT_TRUE(line.white());
  TEST_ASSERT_EQUAL_INT32(77, line.edge_hs());
  TEST_ASSERT_TRUE(line.update(1023, 88));
  TEST_ASSERT_FALSE(line.white());
  TEST_ASSERT_EQUAL_INT32(88, line.edge_hs());
}

void test_hysteresis_between_thresholds_on_inverted_side() {
  YawLine line(false, 600, 400);
  line.update(1023, 0);
  line.update(0, 10);
  TEST_ASSERT_FALSE(line.update(500, 20));
  TEST_ASSERT_TRUE(line.white());
}

void test_repeated_values_produce_no_edge() {
  YawLine line = make_line();
  line.update(0, 0);
  TEST_ASSERT_FALSE(line.update(0, 10));
  TEST_ASSERT_TRUE(line.update(1023, 20));
  // 1 回目は出るが、ここでは出たあとの 2 回目は出ない
  TEST_ASSERT_FALSE(line.update(1023, 30));
}

// --- configure（しきい値だけ替え、白の状態・started は保つ。DetailedDesign-yaw-home.md §8） ---

void test_configure_keeps_white_state_without_edge() {
  YawLine line = make_line();
  line.update(0, 0);
  TEST_ASSERT_TRUE(line.update(600, 10));
  TEST_ASSERT_TRUE(line.white());
  // しきい値を替えても、いまの白の状態は保つ（替えた瞬間に端は出ない）
  line.configure(true, 900, 800);
  TEST_ASSERT_TRUE(line.white());
  // started が保たれているので、次の update は端になりうる
  // （started が戻っていたら最初の 1 回は端にならず、ここは false になる）
  TEST_ASSERT_TRUE(line.update(600, 20));
  TEST_ASSERT_FALSE(line.white());
  TEST_ASSERT_EQUAL_INT32(20, line.edge_hs());
}

void test_configure_keeps_not_white_state_and_started() {
  YawLine line = make_line();
  line.update(0, 0);
  TEST_ASSERT_FALSE(line.white());
  line.configure(true, 500, 300);
  TEST_ASSERT_FALSE(line.white());
  TEST_ASSERT_TRUE(line.update(500, 33));
  TEST_ASSERT_TRUE(line.white());
  TEST_ASSERT_EQUAL_INT32(33, line.edge_hs());
}

void test_configure_before_start_still_no_edge_on_first_update() {
  YawLine line = make_line();
  // まだ update していない間に configure しても、最初の 1 回は端にしない
  line.configure(true, 500, 300);
  TEST_ASSERT_FALSE(line.update(1023, 44));
  TEST_ASSERT_TRUE(line.white());
}

void test_configure_changes_thresholds() {
  YawLine line = make_line();
  line.update(0, 0);
  line.configure(true, 900, 800);
  TEST_ASSERT_FALSE(line.update(600, 10));
  TEST_ASSERT_FALSE(line.white());
  TEST_ASSERT_TRUE(line.update(900, 20));
  TEST_ASSERT_TRUE(line.white());
}

void test_on_less_than_off_reverses_direction() {
  // L 400 600（on < off）: 白で値が下がるので white_high=false。configure_raw は
  // 白さのしきい値に直す（on_white=1023−400=623・off_white=1023−600=423）
  YawLine line = make_line();
  line.configure_raw(400, 600);
  // 生の値が低いほど白さが高い（白さ = 1023 − raw）
  TEST_ASSERT_FALSE(line.update(600, 0));
  TEST_ASSERT_FALSE(line.white());
  // raw=400 で白さ 623（on_white）に達したら白に入る
  TEST_ASSERT_TRUE(line.update(400, 55));
  TEST_ASSERT_TRUE(line.white());
  TEST_ASSERT_EQUAL_INT32(55, line.edge_hs());
  // raw=600 で白さ 423（off_white）に落ちたら白でなくなる
  TEST_ASSERT_TRUE(line.update(600, 66));
  TEST_ASSERT_FALSE(line.white());
  TEST_ASSERT_EQUAL_INT32(66, line.edge_hs());
}

void test_white_falling_uses_1023_minus_value_at_boundaries() {
  // on=400・off=600 のとき、白さは 1023 − raw。境界は raw=400（白さ 623）・raw=600（白さ 423）
  YawLine line = make_line();
  line.configure_raw(400, 600);
  TEST_ASSERT_FALSE(line.update(401, 0));
  TEST_ASSERT_FALSE(line.white());
  TEST_ASSERT_TRUE(line.update(400, 10));
  TEST_ASSERT_TRUE(line.white());
  TEST_ASSERT_FALSE(line.update(599, 20));
  TEST_ASSERT_TRUE(line.white());
  TEST_ASSERT_TRUE(line.update(600, 30));
  TEST_ASSERT_FALSE(line.white());
}

// --- configure_raw（L の生の値から向き・白さのしきい値を決める。DetailedDesign-yaw-home.md §8） ---

void test_configure_raw_white_high_uses_values_as_is() {
  // on > off: 白で値が上がる（white_high 真）。しきい値はそのまま
  YawLine line = make_line();
  line.configure_raw(600, 400);
  TEST_ASSERT_FALSE(line.update(599, 0));
  TEST_ASSERT_FALSE(line.white());
  TEST_ASSERT_TRUE(line.update(600, 10));
  TEST_ASSERT_TRUE(line.white());
  TEST_ASSERT_TRUE(line.update(400, 20));
  TEST_ASSERT_FALSE(line.white());
}

void test_configure_raw_keeps_white_state_and_started() {
  // configure を中で呼ぶので、白の状態・started は保たれる（替えた瞬間に端は出ない）
  YawLine line = make_line();
  line.update(0, 0);
  TEST_ASSERT_TRUE(line.update(600, 10));
  line.configure_raw(900, 800);
  TEST_ASSERT_TRUE(line.white());
  TEST_ASSERT_TRUE(line.update(600, 20));
  TEST_ASSERT_FALSE(line.white());
}

void test_configure_raw_boundary_white_high() {
  // on=1023・off=0: raw=1023 で白に入り、raw=0 で白でなくなる
  YawLine line = make_line();
  line.configure_raw(1023, 0);
  TEST_ASSERT_FALSE(line.update(1022, 0));
  TEST_ASSERT_FALSE(line.white());
  TEST_ASSERT_TRUE(line.update(1023, 10));
  TEST_ASSERT_TRUE(line.white());
  TEST_ASSERT_TRUE(line.update(0, 20));
  TEST_ASSERT_FALSE(line.white());
}

void test_configure_raw_boundary_white_low() {
  // on=0・off=1023: 白さ=1023−raw、しきい値は on_white=1023・off_white=0。
  // raw=0（白さ 1023）で白に入り、raw=1023（白さ 0）で白でなくなる
  YawLine line = make_line();
  line.configure_raw(0, 1023);
  TEST_ASSERT_FALSE(line.update(1, 0));
  TEST_ASSERT_FALSE(line.white());
  TEST_ASSERT_TRUE(line.update(0, 10));
  TEST_ASSERT_TRUE(line.white());
  TEST_ASSERT_TRUE(line.update(1023, 20));
  TEST_ASSERT_FALSE(line.white());
}

int main(int /*argc*/, char** /*argv*/) {
  UNITY_BEGIN();
  RUN_TEST(test_first_call_never_produces_edge_when_white);
  RUN_TEST(test_first_call_never_produces_edge_when_not_white);
  RUN_TEST(test_enters_white_at_on_threshold);
  RUN_TEST(test_stays_white_between_thresholds);
  RUN_TEST(test_leaves_white_at_off_threshold);
  RUN_TEST(test_stays_not_white_between_thresholds);
  RUN_TEST(test_edge_hs_is_from_edge_call_not_previous_call);
  RUN_TEST(test_whiteness_is_inverted_when_white_high_is_false);
  RUN_TEST(test_hysteresis_between_thresholds_on_inverted_side);
  RUN_TEST(test_repeated_values_produce_no_edge);
  RUN_TEST(test_configure_keeps_white_state_without_edge);
  RUN_TEST(test_configure_keeps_not_white_state_and_started);
  RUN_TEST(test_configure_before_start_still_no_edge_on_first_update);
  RUN_TEST(test_configure_changes_thresholds);
  RUN_TEST(test_on_less_than_off_reverses_direction);
  RUN_TEST(test_white_falling_uses_1023_minus_value_at_boundaries);
  RUN_TEST(test_configure_raw_white_high_uses_values_as_is);
  RUN_TEST(test_configure_raw_keeps_white_state_and_started);
  RUN_TEST(test_configure_raw_boundary_white_high);
  RUN_TEST(test_configure_raw_boundary_white_low);
  return UNITY_END();
}
