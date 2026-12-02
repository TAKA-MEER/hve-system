// Arduino UNO の実物（DetailedDesign.md §4.5・DetailedDesign-protocol.md §5・DetailedDesign-yaw-home.md §1・§2）。
// Serial（D0/D1・IO_BAUD）で M 行・R 行を受けて IoController へ、SRF02 の測定ごとに C 行・Y 行、
// 起動時に B 行を出す。loop のたびに A0（ヨーの白線）を読んで端なら W 行をすぐ送る。
// 組み立てて呼ぶだけで、判定（途絶・丸め）は IoController に任せる。
// Serial にデバッグの出力を出さない（UnitV2 へ流れる）。
#include <Arduino.h>
#include <avr/wdt.h>

#include "config.h"
#include "hal_uno.h"
#include "io_codec.h"
#include "io_controller.h"
#include "io_core_version.h"
#include "yaw_line.h"

namespace {

// B 行の fw（DetailedDesign-names.md §2。hve_cam_io の名と io_core の版を一緒に出す）
constexpr char kFwName[] = "hve_cam_io-";

HalUno g_hal;
IoController g_controller(&g_hal);
YawLine g_yaw_line(YAW_LINE_WHITE_HIGH, YAW_LINE_ON_RAW, YAW_LINE_OFF_RAW);
int g_yaw_line_raw = 0;

char g_line[IO_LINE_MAX + 1];
unsigned int g_len = 0;
bool g_discard = false;  // 長すぎる行・壊れた行の残りを \n まで捨てている間

void send_text(const char* s, unsigned int n) {
  Serial.write(reinterpret_cast<const uint8_t*>(s), n);
  Serial.write('\n');
}

void send_boot(uint32_t now_ms) {
  char fw[IO_LINE_MAX + 1];
  fw[0] = '\0';
  unsigned int pos = 0;
  for (const char* p = kFwName; *p != '\0' && pos + 1 < sizeof(fw); ++p) {
    fw[pos++] = *p;
  }
  for (const char* p = io_core_version(); *p != '\0' && pos + 1 < sizeof(fw); ++p) {
    fw[pos++] = *p;
  }
  fw[pos] = '\0';
  char buf[IO_LINE_MAX + 1];
  const unsigned int n = format_b_line(now_ms, fw, buf, sizeof(buf));
  if (n > 0) {
    send_text(buf, n);
  }
}

// 溜まった 1 行を渡す。読めない行は捨てる（生存確認を延ばさない）
void feed_line(char* line, uint32_t now_ms) {
  // 末尾の \r（\r\n で送る相手のため）を 1 つだけ落とす。途中にある \r は壊れた行
  unsigned int len = 0;
  while (line[len] != '\0') {
    ++len;
  }
  if (len > 0 && line[len - 1] == '\r') {
    line[len - 1] = '\0';
    --len;
  }
  for (unsigned int i = 0; i < len; ++i) {
    if (line[i] == '\r') {
      return;
    }
  }
  IoCmd cmd;
  if (parse_m_line(line, &cmd)) {
    g_controller.on_command(cmd, now_ms);
    return;
  }
  uint16_t relax_seq = 0;
  if (parse_r_line(line, &relax_seq)) {
    g_controller.on_relax(relax_seq, now_ms);
    return;
  }
  int on_raw = 0;
  int off_raw = 0;
  if (parse_l_line(line, &on_raw, &off_raw)) {
    // 向きは on > off で決める（白で値が上がるなら white_high 真）。白さのしきい値に
    // 直す: 上がるならそのまま、下がるなら 1023 − 値（DetailedDesign-yaw-home.md §8）
    const bool white_high = on_raw > off_raw;
    const int on_white = white_high ? on_raw : 1023 - on_raw;
    const int off_white = white_high ? off_raw : 1023 - off_raw;
    g_yaw_line.configure(white_high, on_white, off_white);
  }
}

// loop のたびに A0 を読み、白線の端なら W 行をすぐ送る（DetailedDesign-yaw-home.md §1・§2）
void poll_yaw_line(uint32_t now_ms) {
  g_yaw_line_raw = analogRead(YAW_LINE_PIN);
  if (g_yaw_line.update(g_yaw_line_raw, g_controller.yaw_hs())) {
    char buf[IO_LINE_MAX + 1];
    const unsigned int n =
        format_w_line(now_ms, g_yaw_line.white() ? 1 : 0, g_yaw_line.edge_hs(), buf, sizeof(buf));
    if (n > 0) {
      send_text(buf, n);
    }
  }
}

void poll_serial(uint32_t now_ms) {
  while (Serial.available() > 0) {
    const int c = Serial.read();
    if (c < 0) {
      break;
    }
    if (c == '\n') {
      if (!g_discard) {
        g_line[g_len] = '\0';
        feed_line(g_line, now_ms);
      }
      g_len = 0;
      g_discard = false;
      continue;
    }
    if (g_discard) {
      continue;
    }
    if (g_len < IO_LINE_MAX) {
      g_line[g_len++] = static_cast<char>(c);
    } else {
      // IO_LINE_MAX を超えた行は読めない行。残りを \n まで捨てる
      g_discard = true;
    }
  }
}

}  // namespace

void setup() {
  Serial.begin(IO_BAUD);
  g_hal.begin();
  send_boot(millis());
  wdt_enable(IO_WDT_TIMEOUT);
}

void loop() {
  const uint32_t now_ms = millis();
  poll_serial(now_ms);
  g_controller.tick(now_ms);
  poll_yaw_line(now_ms);
  int st = 1;
  int cm = 0;
  if (g_hal.srf02_poll(now_ms, &st, &cm)) {
    char buf[IO_LINE_MAX + 1];
    const unsigned int n = format_c_line(now_ms, st, cm, buf, sizeof(buf));
    if (n > 0) {
      send_text(buf, n);
    }
    // Y 行は C 行と同じ周期で送る（ヨーの半ステップの累計と今の白線の状態・A0 の生の値）
    const unsigned int ny = g_controller.format_y(now_ms, g_yaw_line.white() ? 1 : 0, g_yaw_line_raw, buf, sizeof(buf));
    if (ny > 0) {
      send_text(buf, ny);
    }
  }
  wdt_reset();
}
