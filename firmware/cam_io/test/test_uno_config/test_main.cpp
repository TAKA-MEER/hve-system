// src/config.h の UNO の設定の縛り（DetailedDesign-names.md §5.4・旧版の実機確認）。
// 値そのものではなく性質を縛る（隣り合うコイルを順に・中性点なし・1 本ずつ切り替え）。
// 旧版は隣り合わないコイルを混ぜた並びで唸るだけで回らなかった（2026-09-29 実機）。
// ホストで回すため Arduino.h を含まない config.h を相対で読む。
#include <unity.h>

#include "../../src/config.h"
#include "../../src/servo_pwm.h"
#include "io_controller.h"

void test_half_step_sequence_has_eight_phases() {
  TEST_ASSERT_EQUAL_UINT(8, sizeof(YAW_HALF_STEP_SEQUENCE) / sizeof(YAW_HALF_STEP_SEQUENCE[0]));
}

void test_half_step_sequence_never_goes_through_neutral() {
  for (unsigned int i = 0; i < 8; ++i) {
    TEST_ASSERT_NOT_EQUAL_MESSAGE(0, YAW_HALF_STEP_SEQUENCE[i], "中性点は使わない");
  }
}

void test_half_step_sequence_energises_adjacent_coils_in_order() {
  // 偶数番目は 1 本、奇数番目は前後の隣り合う 2 本（IN1 → IN1+IN2 → IN2 → …）
  for (unsigned int pos = 0; pos < 8; ++pos) {
    const uint8_t pattern = YAW_HALF_STEP_SEQUENCE[pos];
    if (pos % 2 == 0) {
      TEST_ASSERT_EQUAL_UINT8_MESSAGE(static_cast<uint8_t>(1u << (pos / 2)), pattern,
                                      "偶数番目は 1 本のコイル");
    } else {
      const unsigned int first = (pos - 1) / 2;
      const unsigned int second = (first + 1) % 4;
      TEST_ASSERT_EQUAL_UINT8_MESSAGE(
          static_cast<uint8_t>((1u << first) | (1u << second)), pattern,
          "奇数番目は隣り合う 2 本のコイル");
    }
  }
}

void test_half_step_sequence_changes_one_coil_at_a_time() {
  // 隣の相へ進むたびに変わるコイルは 1 本だけ（一周して先頭へ戻るところも同じ）
  for (unsigned int pos = 0; pos < 8; ++pos) {
    const uint8_t now = YAW_HALF_STEP_SEQUENCE[pos];
    const uint8_t next = YAW_HALF_STEP_SEQUENCE[(pos + 1) % 8];
    unsigned int changed = 0;
    for (unsigned int bit = 0; bit < 4; ++bit) {
      if (((now ^ next) >> bit) & 1u) {
        ++changed;
      }
    }
    TEST_ASSERT_EQUAL_UINT_MESSAGE(1, changed, "切り替わるコイルは 1 本だけ");
  }
}

void test_yaw_pins_match_portd_upper_bits() {
  // hal_uno は D4〜D7 を PORTD の上位 4bit として直接叩く。下位ビットと順番がずれると誤配線
  TEST_ASSERT_EQUAL_UINT8(4, YAW_PINS[0]);
  TEST_ASSERT_EQUAL_UINT8(5, YAW_PINS[1]);
  TEST_ASSERT_EQUAL_UINT8(6, YAW_PINS[2]);
  TEST_ASSERT_EQUAL_UINT8(7, YAW_PINS[3]);
}

void test_servo_pulse_at_both_pitch_limits_stays_inside() {
  // ピッチの両端（PITCH_MIN_DEG〜MAX_DEG＝±60°）のパルスが MIN〜MAX の中に入る関係。
  // 仮値のどれかだけを変えて食い違うと、サーボに範囲外のパルスが出る
  const int a = SERVO_PULSE_CENTER_US + (SERVO_PITCH_UP_SIGN * PITCH_MIN_DEG * SERVO_US_PER_DEG) / 10;
  const int b = SERVO_PULSE_CENTER_US + (SERVO_PITCH_UP_SIGN * PITCH_MAX_DEG * SERVO_US_PER_DEG) / 10;
  const int lo = a < b ? a : b;
  const int hi = a < b ? b : a;
  TEST_ASSERT_TRUE_MESSAGE(lo >= SERVO_PULSE_MIN_US, "短い側のパルスが MIN を割らない");
  TEST_ASSERT_TRUE_MESSAGE(hi <= SERVO_PULSE_MAX_US, "長い側のパルスが MAX を超えない");
  TEST_ASSERT_TRUE_MESSAGE(SERVO_PULSE_MIN_US < SERVO_PULSE_CENTER_US, "MIN < 中央");
  TEST_ASSERT_TRUE_MESSAGE(SERVO_PULSE_CENTER_US < SERVO_PULSE_MAX_US, "中央 < MAX");
}

void test_servo_pwm_period_is_20ms() {
  // 分周 8（0.5µs/カウント）で TOP+1 カウント＝20 ms（50 Hz）
  TEST_ASSERT_EQUAL_INT32(20000, (static_cast<int32_t>(SERVO_PWM_TOP) + 1) / SERVO_PWM_TICKS_PER_US);
}

void test_servo_pitch_up_sign_is_reversed_on_this_module() {
  // 2026-10-27 の組み上げで、パルスを増やすとカメラが下を向いた（+1 では上下が逆）
  TEST_ASSERT_EQUAL_INT(-1, SERVO_PITCH_UP_SIGN);
}

void test_servo_ocr1a_known_values() {
  // SERVO_PITCH_UP_SIGN＝-1: 上向き（+）ほどパルスが短い
  TEST_ASSERT_EQUAL_UINT16(3000, servo_ocr1a_from_ddeg(0));      // 1500µs
  TEST_ASSERT_EQUAL_UINT16(2400, servo_ocr1a_from_ddeg(300));    // +30° → 1200µs
  TEST_ASSERT_EQUAL_UINT16(3600, servo_ocr1a_from_ddeg(-300));   // -30° → 1800µs
  TEST_ASSERT_EQUAL_UINT16(1800, servo_ocr1a_from_ddeg(600));    // +60° → 900µs（下限）
  TEST_ASSERT_EQUAL_UINT16(4200, servo_ocr1a_from_ddeg(-600));   // -60° → 2100µs（上限）
}

void test_servo_ocr1a_clamps_outside_range() {
  TEST_ASSERT_EQUAL_UINT16(SERVO_PULSE_MIN_US * SERVO_PWM_TICKS_PER_US, servo_ocr1a_from_ddeg(30000));
  TEST_ASSERT_EQUAL_UINT16(SERVO_PULSE_MAX_US * SERVO_PWM_TICKS_PER_US, servo_ocr1a_from_ddeg(-30000));
  TEST_ASSERT_EQUAL_UINT16(SERVO_PULSE_MIN_US * SERVO_PWM_TICKS_PER_US, servo_ocr1a_from_ddeg(32767));
  TEST_ASSERT_EQUAL_UINT16(SERVO_PULSE_MAX_US * SERVO_PWM_TICKS_PER_US, servo_ocr1a_from_ddeg(-32768));
}

void test_servo_ocr1a_always_within_top_and_monotonic() {
  // 上向き（+）ほどパルスが短い（SERVO_PITCH_UP_SIGN＝-1）ので、角度に対して増えない
  uint16_t prev = SERVO_PWM_TOP;
  for (int d = -2000; d <= 2000; d += 5) {
    const uint16_t v = servo_ocr1a_from_ddeg(d);
    TEST_ASSERT_TRUE(v < SERVO_PWM_TOP);
    TEST_ASSERT_TRUE(v >= SERVO_PULSE_MIN_US * SERVO_PWM_TICKS_PER_US);
    TEST_ASSERT_TRUE(v <= SERVO_PULSE_MAX_US * SERVO_PWM_TICKS_PER_US);
    TEST_ASSERT_TRUE(v <= prev);
    prev = v;
  }
}

void test_servo_ocr1a_from_us_never_exceeds_top() {
  TEST_ASSERT_EQUAL_UINT16(SERVO_PWM_TOP, servo_ocr1a_from_us(30000));
  TEST_ASSERT_EQUAL_UINT16(0, servo_ocr1a_from_us(-5));
}

void test_srf02_addr_is_this_unit() {
  TEST_ASSERT_EQUAL_UINT8_MESSAGE(0x72, SRF02_ADDR, "この個体は 0x72（工場出荷 0x70 ではない）");
}

void test_yaw_line_pin_is_a0() {
  // Arduino の A0 はピン番号 14（Arduino.h を含まないので番号で縛る）
  TEST_ASSERT_EQUAL_UINT8(14, YAW_LINE_PIN);
}

void test_yaw_line_thresholds_order() {
  // ヒステリシスには ON > OFF が要る（仮値 600 / 400）
  TEST_ASSERT_TRUE(YAW_LINE_ON_RAW > YAW_LINE_OFF_RAW);
  TEST_ASSERT_EQUAL_INT(600, YAW_LINE_ON_RAW);
  TEST_ASSERT_EQUAL_INT(400, YAW_LINE_OFF_RAW);
  TEST_ASSERT_TRUE(YAW_LINE_WHITE_HIGH);
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_half_step_sequence_has_eight_phases);
  RUN_TEST(test_half_step_sequence_never_goes_through_neutral);
  RUN_TEST(test_half_step_sequence_energises_adjacent_coils_in_order);
  RUN_TEST(test_half_step_sequence_changes_one_coil_at_a_time);
  RUN_TEST(test_yaw_pins_match_portd_upper_bits);
  RUN_TEST(test_servo_pulse_at_both_pitch_limits_stays_inside);
  RUN_TEST(test_servo_pwm_period_is_20ms);
  RUN_TEST(test_servo_pitch_up_sign_is_reversed_on_this_module);
  RUN_TEST(test_servo_ocr1a_known_values);
  RUN_TEST(test_servo_ocr1a_clamps_outside_range);
  RUN_TEST(test_servo_ocr1a_always_within_top_and_monotonic);
  RUN_TEST(test_servo_ocr1a_from_us_never_exceeds_top);
  RUN_TEST(test_srf02_addr_is_this_unit);
  RUN_TEST(test_yaw_line_pin_is_a0);
  RUN_TEST(test_yaw_line_thresholds_order);
  return UNITY_END();
}
