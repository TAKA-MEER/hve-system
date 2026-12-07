// Unity の試験（env:native）。WP-LIFT-23 の LiftController の更新の受け付けを縛る。
// 偽 HAL を通してモータへ実際に出た値を確かめる（DetailedDesign.md DD-2）。
#include <unity.h>

#include "fake_hal.h"
#include "lift_controller.h"

namespace {

ConnId ui(int id) {
  ConnId conn;
  conn.id = id;
  conn.kind = ConnKind::UI;
  return conn;
}

ConnId button_conn(int id) {
  ConnId conn;
  conn.id = id;
  conn.kind = ConnKind::BUTTON;
  return conn;
}

HoldMsg up_hold(int press, int speed = 40) {
  HoldMsg hold;
  hold.press = press;
  hold.dir = LiftDir::UP;
  hold.speed = speed;
  hold.has_ceiling = false;
  return hold;
}

GotoMsg goto_msg(int press, int target_mm = 1000, int speed = 40) {
  GotoMsg go;
  go.press = press;
  go.target_mm = target_mm;
  go.speed = speed;
  go.has_ceiling = false;
  return go;
}

void setUp() {}
void tearDown() {}

// 止まっている・持ち主がいないときは更新してよい
void test_update_allowed_when_stopped_and_no_owner() {
  FakeHal hal;
  LiftController ctrl(&hal, LIFT_TOP_MM);
  hal.set_height(500, true, 0);
  ctrl.step(0);
  TEST_ASSERT_TRUE(ctrl.update_allowed(0));
}

HoldMsg down_hold(int press) {
  HoldMsg hold;
  hold.press = press;
  hold.dir = LiftDir::DOWN;
  hold.speed = 40;
  hold.has_ceiling = false;
  return hold;
}

// 持ち主がいる間は更新してはいけない（画面の hold）。モータへの出力が 0 のときで縛る
// （下端スイッチで止まっているのに持ち主は残っている）
void test_update_not_allowed_while_ui_hold_owner() {
  FakeHal hal;
  LiftController ctrl(&hal, LIFT_TOP_MM);
  hal.set_height(500, true, 0);
  hal.set_bottom(true);
  ctrl.on_hold(ui(1), down_hold(1), 0);
  ctrl.step(0);
  TEST_ASSERT_FALSE(hal.motor_moving());
  TEST_ASSERT_FALSE(ctrl.update_allowed(0));
}

// 物理ボタンを押している間は更新してはいけない（ConnKind::BUTTON の持ち主）。
// モータへの出力が 0 のときで縛る（下端で止まっているのに持ち主は残っている）
void test_update_not_allowed_while_button_pressed() {
  FakeHal hal;
  LiftController ctrl(&hal, LIFT_TOP_MM);
  hal.set_height(500, true, 0);
  hal.set_bottom(true);
  ctrl.on_hold(button_conn(-1), down_hold(1), 0);
  ctrl.step(0);
  TEST_ASSERT_FALSE(hal.motor_moving());
  TEST_ASSERT_FALSE(ctrl.update_allowed(0));
}

// 止まったが持ち主がいる間は更新してはいけない（下端スイッチで止まっている hold のまま）
void test_update_not_allowed_when_stopped_but_owner_remains() {
  FakeHal hal;
  LiftController ctrl(&hal, LIFT_TOP_MM);
  hal.set_height(500, true, 0);
  hal.set_bottom(true);
  HoldMsg hold;
  hold.press = 1;
  hold.dir = LiftDir::DOWN;
  hold.speed = 40;
  hold.has_ceiling = false;
  ctrl.on_hold(ui(1), hold, 0);
  const LiftState state = ctrl.step(0);
  TEST_ASSERT_FALSE(hal.motor_moving());
  TEST_ASSERT_TRUE(state.has_owner);
  TEST_ASSERT_FALSE(ctrl.update_allowed(0));
}

// goto の実行中は更新してはいけない。持ち主の hold が途絶えたあとでも
// goto が生きている間は断る（update_allowed(now) の timeout を確かめる）
void test_update_not_allowed_while_goto_live() {
  FakeHal hal;
  LiftController ctrl(&hal, LIFT_TOP_MM);
  hal.set_height(500, true, 0);
  ctrl.on_goto(ui(1), goto_msg(1), 0);
  ctrl.step(0);
  TEST_ASSERT_FALSE(ctrl.update_allowed(0));
  // 持ち主の hold が途絶える時刻を過ぎても、goto の記録は step が片付けるまでは生きている
  TEST_ASSERT_FALSE(ctrl.update_allowed(10000));
}

// 直近の step のモータへの出力が 0 でない間は更新してはいけない。
// release で持ち主が無くなっても、次の step で停止を出すまでは断る
void test_update_not_allowed_while_last_step_output_was_nonzero() {
  FakeHal hal;
  LiftController ctrl(&hal, LIFT_TOP_MM);
  hal.set_height(500, true, 0);
  ctrl.on_hold(ui(1), up_hold(1), 0);
  ctrl.step(0);
  TEST_ASSERT_TRUE(hal.motor_moving());
  ctrl.on_release(ui(1), 1);
  TEST_ASSERT_FALSE(ctrl.update_allowed(0));
  ctrl.step(100);
  TEST_ASSERT_FALSE(hal.motor_moving());
  TEST_ASSERT_TRUE(ctrl.update_allowed(100));
}

// goto が生きていてモータへの出力が 0 の間も更新してはいけない
// （下端スイッチで止まっている goto。持ち主の hold が途絶えたあとでも断る）
void test_update_not_allowed_while_goto_live_and_motor_stopped() {
  FakeHal hal;
  LiftController ctrl(&hal, LIFT_TOP_MM);
  hal.set_height(500, true, 0);
  hal.set_bottom(true);
  ctrl.on_goto(ui(1), goto_msg(1, 0), 0);
  ctrl.step(0);
  TEST_ASSERT_FALSE(hal.motor_moving());
  TEST_ASSERT_FALSE(ctrl.update_allowed(0));
  TEST_ASSERT_FALSE(ctrl.update_allowed(10000));
}

// begin_update のあとは on_hold を無視し、step はモータへ停止を出す
void test_begin_update_ignores_hold_and_step_stops_motor() {
  FakeHal hal;
  LiftController ctrl(&hal, LIFT_TOP_MM);
  hal.set_height(500, true, 0);
  ctrl.on_hold(ui(1), up_hold(1), 0);
  ctrl.step(0);
  TEST_ASSERT_TRUE(hal.motor_moving());
  ctrl.begin_update();
  ctrl.step(100);
  TEST_ASSERT_FALSE(hal.motor_moving());
  TEST_ASSERT_EQUAL_INT(static_cast<int>(LiftDir::STOP), static_cast<int>(hal.motor_dir()));
  TEST_ASSERT_EQUAL_INT(0, hal.motor_duty());
  // 失敗して戻ったあとも、更新の間に来た hold は効かせない
  ctrl.end_update();
  ctrl.step(200);
  TEST_ASSERT_FALSE(hal.motor_moving());
  TEST_ASSERT_FALSE(ctrl.state().has_owner);
}

// begin_update のあとは on_hold を無視する（持ち主がいない状態から始める）
void test_begin_update_ignores_hold_without_prior_owner() {
  FakeHal hal;
  LiftController ctrl(&hal, LIFT_TOP_MM);
  hal.set_height(500, true, 0);
  ctrl.step(0);
  ctrl.begin_update();
  ctrl.step(100);
  ctrl.on_hold(ui(1), up_hold(1), 100);
  TEST_ASSERT_TRUE(ctrl.update_allowed(100));
  ctrl.end_update();
  ctrl.step(200);
  TEST_ASSERT_FALSE(hal.motor_moving());
  TEST_ASSERT_FALSE(ctrl.state().has_owner);
}

// begin_update のあとは on_goto を無視する
void test_begin_update_ignores_goto() {
  FakeHal hal;
  LiftController ctrl(&hal, LIFT_TOP_MM);
  hal.set_height(500, true, 0);
  ctrl.step(0);
  ctrl.begin_update();
  ctrl.on_goto(ui(1), goto_msg(1), 100);
  TEST_ASSERT_TRUE(ctrl.update_allowed(100));
  ctrl.step(100);
  TEST_ASSERT_FALSE(hal.motor_moving());
  TEST_ASSERT_FALSE(ctrl.state().has_owner);
  // 失敗して戻ったあとも、更新の間に来た goto は効かせない
  ctrl.end_update();
  ctrl.step(200);
  TEST_ASSERT_FALSE(hal.motor_moving());
  TEST_ASSERT_FALSE(ctrl.state().has_owner);
}

// begin_update のあとは on_arm_confirm を無視する（#4e の止めを解かない）
void test_begin_update_ignores_arm_confirm() {
  FakeHal hal;
  LiftController ctrl(&hal, LIFT_TOP_MM);
  hal.set_height(500, true, 0);
  ctrl.restore_arm_out_latched(true);
  const LiftState before = ctrl.step(0);
  TEST_ASSERT_EQUAL_INT(static_cast<int>(StopReason::ARM_LINK), static_cast<int>(before.reason));
  TEST_ASSERT_EQUAL_INT(1, before.arm.confirm);
  ctrl.begin_update();
  ArmConfirmMsg confirm;
  confirm.stop = 1;
  TEST_ASSERT_FALSE(ctrl.on_arm_confirm(ui(1), confirm));
  ctrl.end_update();
  const LiftState after = ctrl.step(100);
  TEST_ASSERT_EQUAL_INT(static_cast<int>(StopReason::ARM_LINK), static_cast<int>(after.reason));
}

// end_update のあと、更新前の持ち主の hold が残っていて動き出してはいけない
void test_end_update_clears_previous_owner_hold() {
  FakeHal hal;
  LiftController ctrl(&hal, LIFT_TOP_MM);
  hal.set_height(500, true, 0);
  ctrl.on_hold(ui(1), up_hold(1), 0);
  ctrl.step(0);
  TEST_ASSERT_TRUE(hal.motor_moving());
  ctrl.begin_update();
  ctrl.step(100);
  ctrl.end_update();
  ctrl.step(200);
  TEST_ASSERT_FALSE(hal.motor_moving());
  TEST_ASSERT_FALSE(ctrl.state().has_owner);
}

// end_update のあと、更新の間に来た hold でも動き出してはいけない
// （同じ press を押し続けていても、最初の step で動き出さない）
void test_end_update_does_not_move_on_hold_received_during_update() {
  FakeHal hal;
  LiftController ctrl(&hal, LIFT_TOP_MM);
  hal.set_height(500, true, 0);
  ctrl.step(0);
  ctrl.begin_update();
  ctrl.on_hold(ui(1), up_hold(1), 100);
  ctrl.step(100);
  ctrl.end_update();
  ctrl.step(200);
  TEST_ASSERT_FALSE(hal.motor_moving());
  TEST_ASSERT_FALSE(ctrl.state().has_owner);
}

}  // namespace

int main(int argc, char** argv) {
  UNITY_BEGIN();
  RUN_TEST(test_update_allowed_when_stopped_and_no_owner);
  RUN_TEST(test_update_not_allowed_while_ui_hold_owner);
  RUN_TEST(test_update_not_allowed_while_button_pressed);
  RUN_TEST(test_update_not_allowed_when_stopped_but_owner_remains);
  RUN_TEST(test_update_not_allowed_while_goto_live);
  RUN_TEST(test_update_not_allowed_while_goto_live_and_motor_stopped);
  RUN_TEST(test_update_not_allowed_while_last_step_output_was_nonzero);
  RUN_TEST(test_begin_update_ignores_hold_and_step_stops_motor);
  RUN_TEST(test_begin_update_ignores_hold_without_prior_owner);
  RUN_TEST(test_begin_update_ignores_goto);
  RUN_TEST(test_begin_update_ignores_arm_confirm);
  RUN_TEST(test_end_update_clears_previous_owner_hold);
  RUN_TEST(test_end_update_does_not_move_on_hold_received_during_update);
  return UNITY_END();
}
