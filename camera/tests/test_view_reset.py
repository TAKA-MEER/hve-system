"""視点リセット（`ViewReset`）の純関数の試験。[-ui-th.md](../../docs/plan/detailed/DetailedDesign-ui-th.md) §3。

呼び出し側（`ControlLoop`・`app.py`）で縛る通しの試験は `test_look_view_reset.py`。
ここでは段の移り変わりと速さの向きだけを縛る。
"""

from __future__ import annotations

from hve_camera.view_reset import PASS, PREPARE, RETURN, SEARCH, ViewReset
from tests.cam_support import PARAMS


def make() -> ViewReset:
    return ViewReset(PARAMS)


def test_start_from_90_deg_goes_prepare_then_pass_toward_zero() -> None:
    vr = make()
    vr.start(0, 90.0, 0)
    assert vr.stage == PREPARE and vr.active
    # 白線の範囲（幅 15° なら ±(7.5 + 3) = 10.5）の外。`d`（右・負）へ回ろうとする
    dps = vr.step(0, yaw_deg=90.0, yaw_home_state="DONE", io_ok=True, rehomed_count=0, width_deg=15.0)
    assert vr.stage == PASS
    assert dps is not None and dps < 0, "0° から右（負）へ回す"


def test_prepare_inside_the_line_first_goes_to_the_opposite_end() -> None:
    vr = make()
    vr.start(0, 5.0, 0)  # 正の側（左の内側）。`d` は右（負）。先に左（正）の端 10.5 へ
    dps = vr.step(0, yaw_deg=5.0, yaw_home_state="DONE", io_ok=True, rehomed_count=0, width_deg=15.0)
    assert vr.stage == PREPARE
    assert dps is not None and dps > 0, "反対側（左・正）へ回す"
    # 端に着いたら `PASS` へ
    dps = vr.step(0, yaw_deg=10.5, yaw_home_state="DONE", io_ok=True, rehomed_count=0, width_deg=15.0)
    assert vr.stage == PASS


def test_pass_waits_for_the_rehome_then_returns_and_stops_at_zero() -> None:
    vr = make()
    vr.start(0, 90.0, 0)
    vr.step(0, yaw_deg=90.0, yaw_home_state="DONE", io_ok=True, rehomed_count=0, width_deg=15.0)
    assert vr.stage == PASS
    # 置き直しが無い間は 0° を越えて `pass_max`（40）に達すると `SEARCH`
    dps = vr.step(0, yaw_deg=-45.0, yaw_home_state="DONE", io_ok=True, rehomed_count=0, width_deg=15.0)
    assert vr.stage == SEARCH and dps is None
    assert vr.take_wants_search() is True


def test_pass_with_rehome_goes_return_after_the_margin() -> None:
    vr = make()
    vr.start(0, 90.0, 0)
    vr.step(0, yaw_deg=90.0, yaw_home_state="DONE", io_ok=True, rehomed_count=0, width_deg=15.0)
    # 置き直し（数が変わった）のあと、0° を `d` 側へ余分（3°）に進んだら `RETURN`
    dps = vr.step(0, yaw_deg=-2.0, yaw_home_state="DONE", io_ok=True, rehomed_count=1, width_deg=15.0)
    assert vr.stage == PASS and vr.rehomed is True
    dps = vr.step(0, yaw_deg=-3.0, yaw_home_state="DONE", io_ok=True, rehomed_count=1, width_deg=15.0)
    assert vr.stage == RETURN
    assert dps is not None and dps > 0, "0° へ戻る（左）"
    dps = vr.step(0, yaw_deg=0.5, yaw_home_state="DONE", io_ok=True, rehomed_count=1, width_deg=15.0)
    assert vr.status == "DONE" and dps == 0.0
    assert vr.state_dict() == {"status": "DONE", "rehomed": True}


def test_search_waits_for_done_then_returns() -> None:
    vr = make()
    vr.start(0, None, 0)  # 向きが分からない
    assert vr.stage == SEARCH and vr.take_wants_search() is True
    dps = vr.step(0, yaw_deg=None, yaw_home_state="SEARCHING", io_ok=True, rehomed_count=0, width_deg=None)
    assert dps is None and vr.active
    dps = vr.step(0, yaw_deg=30.0, yaw_home_state="DONE", io_ok=True, rehomed_count=1, width_deg=15.0)
    assert vr.stage == RETURN and vr.rehomed is True
    dps = vr.step(0, yaw_deg=0.0, yaw_home_state="DONE", io_ok=True, rehomed_count=1, width_deg=15.0)
    assert vr.status == "DONE" and dps == 0.0


def test_search_failed_is_terminal() -> None:
    vr = make()
    vr.start(0, None, 0)
    dps = vr.step(0, yaw_deg=None, yaw_home_state="FAILED", io_ok=True, rehomed_count=0, width_deg=None)
    assert vr.status == "FAILED" and dps == 0.0
    assert not vr.active


def test_io_lost_waits_without_moving() -> None:
    vr = make()
    vr.start(0, 90.0, 0)
    dps = vr.step(0, yaw_deg=90.0, yaw_home_state="DONE", io_ok=False, rehomed_count=0, width_deg=15.0)
    assert dps == 0.0 and vr.active and vr.stage == PREPARE


def test_cancel_keeps_the_record() -> None:
    vr = make()
    vr.start(0, 90.0, 0)
    vr.cancel()
    assert vr.status == "CANCELLED"
    assert vr.state_dict() == {"status": "CANCELLED", "rehomed": False}
    assert vr.step(0, yaw_deg=90.0, yaw_home_state="DONE", io_ok=True, rehomed_count=0, width_deg=15.0) is None


def test_zero_yaw_uses_the_left_direction() -> None:
    vr = make()
    vr.start(0, 0.0, 0)  # 0 ちょうどなら左（正）
    dps = vr.step(0, yaw_deg=0.0, yaw_home_state="DONE", io_ok=True, rehomed_count=0, width_deg=15.0)
    assert dps is not None and dps < 0, "先に反対側（右・負）へ回す（`d` は左）"
