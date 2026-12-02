// Unity の試験（env:native）。UART の行の読み取り・組み立て。
// 読めない行は捨てる（false・0。捨てないと生存確認が延びて止まらなくなる）。
// DetailedDesign-protocol.md §5。
#include <unity.h>

#include <cstring>

#include "io_codec.h"

namespace {

// 読めない行は 0 にして false（＝ M 0 0 0 として受け付けない）
void assert_dropped(const char* line) {
  IoCmd cmd;
  cmd.seq = 999;
  cmd.pitch_ddeg = 999;
  cmd.yaw_hsps = 999;
  TEST_ASSERT_FALSE(parse_m_line(line, &cmd));
  TEST_ASSERT_EQUAL_UINT(0, cmd.seq);
  TEST_ASSERT_EQUAL_INT(0, cmd.pitch_ddeg);
  TEST_ASSERT_EQUAL_INT32(0, cmd.yaw_hsps);
}

}  // namespace

// --- M 行の正常系 ---

void test_parse_valid_zero_command() {
  IoCmd cmd;
  TEST_ASSERT_TRUE(parse_m_line("M 0 0 0", &cmd));
  TEST_ASSERT_EQUAL_UINT(0, cmd.seq);
  TEST_ASSERT_EQUAL_INT(0, cmd.pitch_ddeg);
  TEST_ASSERT_EQUAL_INT32(0, cmd.yaw_hsps);
}

void test_parse_valid_command() {
  IoCmd cmd;
  TEST_ASSERT_TRUE(parse_m_line("M 12 200 100", &cmd));
  TEST_ASSERT_EQUAL_UINT(12, cmd.seq);
  TEST_ASSERT_EQUAL_INT(200, cmd.pitch_ddeg);
  TEST_ASSERT_EQUAL_INT32(100, cmd.yaw_hsps);
}

void test_parse_accepts_out_of_range_values_for_controller_to_clamp() {
  // 範囲外の値はここでは受け付け、丸めは IoController の役（M の例の値）
  IoCmd cmd;
  TEST_ASSERT_TRUE(parse_m_line("M 65535 -1800 -680", &cmd));
  TEST_ASSERT_EQUAL_UINT(65535, cmd.seq);
  TEST_ASSERT_EQUAL_INT(-1800, cmd.pitch_ddeg);
  TEST_ASSERT_EQUAL_INT32(-680, cmd.yaw_hsps);
}

void test_parse_keeps_values_beyond_16bit_int() {
  // AVR の int は 16 bit。100000 を int に詰めると切り詰められて符号が反転しうる
  // ので、IoCmd は幅の決まった型で持ち、ここでは切り詰めずに受け付ける
  IoCmd cmd;
  TEST_ASSERT_TRUE(parse_m_line("M 0 100000 0", &cmd));
  TEST_ASSERT_EQUAL_INT32(100000, cmd.pitch_ddeg);
  TEST_ASSERT_TRUE(parse_m_line("M 0 -100000 0", &cmd));
  TEST_ASSERT_EQUAL_INT32(-100000, cmd.pitch_ddeg);
}

void test_io_baud_holds_115200() {
  // 115200 は 16 bit の int に収まらない。AVR での切り詰めを縛る
  TEST_ASSERT_EQUAL_INT32(115200, IO_BAUD);
}

// --- 読めない行は捨てる ---

void test_drops_wrong_head_or_field_count() {
  assert_dropped("");
  assert_dropped("X 1 2 3");
  assert_dropped("m 1 2 3");
  assert_dropped("M 1 2");
  assert_dropped("M 1 2 3 4");
  assert_dropped("M 1");
  assert_dropped("M");
}

void test_drops_non_integer_fields() {
  assert_dropped("M a b c");
  assert_dropped("M 1.5 2 3");
  assert_dropped("M 1 2.0 3");
  assert_dropped("M 1 2 x");
  assert_dropped("M 1  2 3");  // 空白 2 つ
  assert_dropped("M 1 2 3 ");  // 末尾の空白
  assert_dropped(" M 1 2 3");  // 先頭の空白
  assert_dropped("M 1 2 3\n");
}

void test_drops_out_of_range_seq() {
  assert_dropped("M -1 0 0");
  assert_dropped("M 65536 0 0");
  assert_dropped("M 9999999999 0 0");
}

void test_drops_null_and_too_long_line() {
  assert_dropped(nullptr);
  // 33 文字（IO_LINE_MAX を超える）
  assert_dropped("M 65535 -1800 -680 extra padding!!");
  char long_line[64];
  std::memset(long_line, 'M', sizeof(long_line) - 1);
  long_line[sizeof(long_line) - 1] = '\0';
  assert_dropped(long_line);
}

// --- R 行（力を抜く。DetailedDesign-power.md §2） ---

void test_parse_valid_r_line() {
  uint16_t seq = 999;
  TEST_ASSERT_TRUE(parse_r_line("R 0", &seq));
  TEST_ASSERT_EQUAL_UINT(0, seq);
  TEST_ASSERT_TRUE(parse_r_line("R 65535", &seq));
  TEST_ASSERT_EQUAL_UINT(65535, seq);
  TEST_ASSERT_TRUE(parse_r_line("R 12", &seq));
  TEST_ASSERT_EQUAL_UINT(12, seq);
}

void test_parse_r_line_drops_unreadable_lines() {
  const char* dropped[] = {
      "R", "R x", "R 1 2", "R 1 ", " R 1", "R  1", "R -1", "R 65536",
      "R 1\n", "r 1", "M 1 0 0", "R 9999999999", nullptr,
  };
  for (const char* line : dropped) {
    uint16_t seq = 999;
    TEST_ASSERT_FALSE(parse_r_line(line, &seq));
    TEST_ASSERT_EQUAL_UINT(0, seq);
  }
  char long_line[64];
  std::memset(long_line, 'R', sizeof(long_line) - 1);
  long_line[sizeof(long_line) - 1] = '\0';
  uint16_t seq = 999;
  TEST_ASSERT_FALSE(parse_r_line(long_line, &seq));
  TEST_ASSERT_EQUAL_UINT(0, seq);
}

// --- C 行の組み立て ---

void test_format_c_line() {
  char buf[IO_LINE_MAX + 1];
  TEST_ASSERT_EQUAL_UINT(7, format_c_line(0, 0, 0, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("C 0 0 0", buf);

  TEST_ASSERT_EQUAL_UINT(16, format_c_line(4294967295u, 1, 0, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("C 4294967295 1 0", buf);

  TEST_ASSERT_EQUAL_UINT(11, format_c_line(123, 0, 150, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("C 123 0 150", buf);
}

void test_format_y_line() {
  char buf[IO_LINE_MAX + 1];
  TEST_ASSERT_EQUAL_UINT(9, format_y_line(0, 0, 0, 0, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("Y 0 0 0 0", buf);
  TEST_ASSERT_EQUAL_UINT(16, format_y_line(123, -100, 1, 512, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("Y 123 -100 1 512", buf);
  TEST_ASSERT_EQUAL_UINT(14, format_y_line(123, -100, 0, 0, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("Y 123 -100 0 0", buf);
  // 最悪の長さ（uno_ms 10 桁・符号つき 32 bit の最小値・wl・raw 4 桁）が IO_LINE_MAX に収まる
  const unsigned int n = format_y_line(4294967295u, -2147483647 - 1, 1, 1023, buf, sizeof(buf));
  TEST_ASSERT_EQUAL_UINT(31, n);
  TEST_ASSERT_TRUE(n <= IO_LINE_MAX);
  TEST_ASSERT_EQUAL_STRING("Y 4294967295 -2147483648 1 1023", buf);
  TEST_ASSERT_EQUAL_UINT(30, format_y_line(4294967295u, 2147483647, 1, 1023, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("Y 4294967295 2147483647 1 1023", buf);
}

void test_format_y_line_reports_zero_when_buffer_is_short() {
  char buf[8];
  TEST_ASSERT_EQUAL_UINT(0, format_y_line(4294967295u, -1, 1, 1023, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_UINT(0, format_y_line(0, 0, 0, 0, nullptr, 0));
}

void test_format_w_line() {
  char buf[IO_LINE_MAX + 1];
  TEST_ASSERT_EQUAL_UINT(7, format_w_line(0, 0, 0, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("W 0 0 0", buf);
  TEST_ASSERT_EQUAL_UINT(11, format_w_line(123, 1, 456, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("W 123 1 456", buf);
  TEST_ASSERT_EQUAL_UINT(19, format_w_line(123, 1, -2147483647 - 1, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("W 123 1 -2147483648", buf);
}

void test_format_w_line_reports_zero_when_buffer_is_short() {
  char buf[8];
  buf[0] = 'x';
  TEST_ASSERT_EQUAL_UINT(0, format_w_line(4294967295u, 1, -1, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("", buf);
  TEST_ASSERT_EQUAL_UINT(0, format_w_line(0, 0, 0, nullptr, 0));
}

void test_format_c_line_reports_zero_when_buffer_is_short() {
  char buf[8];
  buf[0] = 'x';
  TEST_ASSERT_EQUAL_UINT(0, format_c_line(4294967295u, 1, 0, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("", buf);
  TEST_ASSERT_EQUAL_UINT(0, format_c_line(0, 0, 0, nullptr, 0));
}

// --- B 行の組み立て ---

void test_format_b_line() {
  char buf[IO_LINE_MAX + 1];
  TEST_ASSERT_EQUAL_UINT(9, format_b_line(0, "0.1.0", buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("B 0 0.1.0", buf);
}

void test_format_b_line_rejects_unreadable_fw() {
  char buf[IO_LINE_MAX + 1];
  TEST_ASSERT_EQUAL_UINT(0, format_b_line(0, nullptr, buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_UINT(0, format_b_line(0, "", buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_UINT(0, format_b_line(0, "has space", buf, sizeof(buf)));
  // IO_LINE_MAX を超える（B 0 ＋ 29 文字で 33 文字）
  TEST_ASSERT_EQUAL_UINT(0, format_b_line(0, "12345678901234567890123456789", buf, sizeof(buf)));
  char small[8];
  TEST_ASSERT_EQUAL_UINT(0, format_b_line(0, "0.1.0", small, sizeof(small)));
}

// --- L 行（白線のしきい値。DetailedDesign-yaw-home.md §8） ---

void test_parse_valid_l_line() {
  int on_raw = 999;
  int off_raw = 999;
  TEST_ASSERT_TRUE(parse_l_line("L 600 400", &on_raw, &off_raw));
  TEST_ASSERT_EQUAL_INT(600, on_raw);
  TEST_ASSERT_EQUAL_INT(400, off_raw);
  // on < off（白で値が下がる向き）も読める
  TEST_ASSERT_TRUE(parse_l_line("L 400 600", &on_raw, &off_raw));
  TEST_ASSERT_EQUAL_INT(400, on_raw);
  TEST_ASSERT_EQUAL_INT(600, off_raw);
}

void test_parse_l_line_boundaries() {
  int on_raw = 999;
  int off_raw = 999;
  TEST_ASSERT_TRUE(parse_l_line("L 0 1023", &on_raw, &off_raw));
  TEST_ASSERT_EQUAL_INT(0, on_raw);
  TEST_ASSERT_EQUAL_INT(1023, off_raw);
  TEST_ASSERT_TRUE(parse_l_line("L 1023 0", &on_raw, &off_raw));
  TEST_ASSERT_EQUAL_INT(1023, on_raw);
  TEST_ASSERT_EQUAL_INT(0, off_raw);
  TEST_ASSERT_TRUE(parse_l_line("L 1 0", &on_raw, &off_raw));
  TEST_ASSERT_EQUAL_INT(1, on_raw);
  TEST_ASSERT_EQUAL_INT(0, off_raw);
}

void test_parse_l_line_drops_unreadable_lines() {
  const char* dropped[] = {
      "L 600 600",  // 同じ値
      "L 0 0",      // 同じ値（境界でも同じは不可）
      "L 1023 1023",
      "L -1 400",   // 範囲外（下）
      "L 600 -1",
      "L 1024 400",  // 範囲外（上）
      "L 600 1024",
      "L 9999999999 400",
      "L 600",       // 欄の不足
      "L",
      "L 600 400 1",  // 欄の過剰
      "L 600 400 ",   // 末尾の空白
      "L  600 400",   // 空白 2 つ
      " L 600 400",   // 先頭の空白
      "L a b",
      "L 600.0 400",
      "L 600 400\n",
      "l 600 400",
      "M 600 400",
      nullptr,
  };
  for (const char* line : dropped) {
    int on_raw = 999;
    int off_raw = 999;
    TEST_ASSERT_FALSE(parse_l_line(line, &on_raw, &off_raw));
    TEST_ASSERT_EQUAL_INT(0, on_raw);
    TEST_ASSERT_EQUAL_INT(0, off_raw);
  }
  char long_line[64];
  std::memset(long_line, 'L', sizeof(long_line) - 1);
  long_line[sizeof(long_line) - 1] = '\0';
  int on_raw = 999;
  int off_raw = 999;
  TEST_ASSERT_FALSE(parse_l_line(long_line, &on_raw, &off_raw));
  TEST_ASSERT_EQUAL_INT(0, on_raw);
  TEST_ASSERT_EQUAL_INT(0, off_raw);
}

int main(int /*argc*/, char** /*argv*/) {
  UNITY_BEGIN();

  RUN_TEST(test_parse_valid_zero_command);
  RUN_TEST(test_parse_valid_command);
  RUN_TEST(test_parse_accepts_out_of_range_values_for_controller_to_clamp);
  RUN_TEST(test_parse_keeps_values_beyond_16bit_int);
  RUN_TEST(test_io_baud_holds_115200);

  RUN_TEST(test_drops_wrong_head_or_field_count);
  RUN_TEST(test_drops_non_integer_fields);
  RUN_TEST(test_drops_out_of_range_seq);
  RUN_TEST(test_drops_null_and_too_long_line);

  RUN_TEST(test_parse_valid_r_line);
  RUN_TEST(test_parse_r_line_drops_unreadable_lines);

  RUN_TEST(test_format_c_line);
  RUN_TEST(test_format_c_line_reports_zero_when_buffer_is_short);
  RUN_TEST(test_format_y_line);
  RUN_TEST(test_format_y_line_reports_zero_when_buffer_is_short);
  RUN_TEST(test_format_w_line);
  RUN_TEST(test_format_w_line_reports_zero_when_buffer_is_short);
  RUN_TEST(test_format_b_line);
  RUN_TEST(test_format_b_line_rejects_unreadable_fw);

  RUN_TEST(test_parse_valid_l_line);
  RUN_TEST(test_parse_l_line_boundaries);
  RUN_TEST(test_parse_l_line_drops_unreadable_lines);

  return UNITY_END();
}
