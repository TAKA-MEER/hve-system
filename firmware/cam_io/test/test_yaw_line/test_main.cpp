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
  return UNITY_END();
}
