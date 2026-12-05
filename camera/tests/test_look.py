"""`look` と視点リセット（`ControlLoop` への組み込み）の試験。**呼び出し側を通して**縛る。

[-ui-th.md](../../docs/plan/detailed/DetailedDesign-ui-th.md) §2・§3。アプリ（WS）を通る通しの試験は
`test_look_view_reset.py` の後半。ここでは `ControlLoop.look()`・`start_view_reset()` を呼ぶ経路で縛る。
"""

from __future__ import annotations

from typing import Any

from hve_camera.aim import YawTracker
from hve_camera.ceiling import CeilingStatus
from hve_camera.control import ControlLoop
from hve_camera.hw.fake_hw import FakeHardware
from hve_camera.hw.fake_lift import FakeLift
from tests.cam_support import PARAMS, SETTINGS, ManualClock, RecordingVideoZoom


class Loop:
    """`ControlLoop` と偽物をまとめる（`yaw_tracker` つき。ヨーの向きを数える）。"""

    def __init__(self) -> None:
        self.clock = ManualClock()
        self.hw = FakeHardware(self.clock)
        self.hw.set_steady_ceiling(CeilingStatus.MEASURED, 2000)
        self.lift = FakeLift(self.clock)
        self.params = dict(PARAMS)
        self.tracker = YawTracker(self.hw, self.params)
        self.loop = ControlLoop(
            self.hw,
            self.lift,
            settings=SETTINGS,
            params=self.params,
            clock=self.clock,
            video_zoom=RecordingVideoZoom(),
            fake=True,
            yaw_tracker=self.tracker,
        )
        assert self.loop.yaw_home is not None

    async def step(self, ms: float = 100) -> Any:
        self.clock.advance(ms)
        await self.loop.step()
        self.lift._step(self.clock())  # noqa: SLF001 - 試験用の priming
        return self.loop.build_state(1)

    async def run_until(self, predicate, steps: int = 600) -> int:
        for count in range(steps):
            if predicate():
                return count
            await self.step()
        raise AssertionError("条件が %d 周期のあいだ成り立たなかった" % steps)

    async def prime_done(self) -> None:
        """起動から自分で回って `DONE`（原点が分かる）に進める。"""
        await self.step()
        await self.run_until(lambda: self.loop.yaw_home.state == "DONE")


# --- look -------------------------------------------------------------------------------------


async def test_look_drives_both_axes_and_shows_in_state() -> None:
    rig = Loop()
    assert rig.loop.look(5, 10) is True
    state = await rig.step()
    assert rig.hw.yaw_running
    assert state["look"] == {"yaw_dps": 5.0, "pitch_dps": 10.0}
    assert rig.loop.pitch_deg == 1.0, "ピッチは 10 deg/s × 100 ms"
    rig.loop.release_look()
    state = await rig.step()
    assert not rig.hw.yaw_running
    assert state["look"] == {"yaw_dps": 0.0, "pitch_dps": 0.0}


async def test_look_is_clamped_only_at_the_max() -> None:
    """変異 2 の芯。下限に丸めると小さく倒したのに下限で動く。上限に丸めなければ速く回る。"""
    rig = Loop()
    rig.loop.look(100, 0)  # ヨーの上限 30
    await rig.step()
    assert abs(rig.hw.yaw_steps_per_s - 30 * 4096 / 360) < 1e-6, "設定の上限に丸める"
    rig.loop.look(0.5, 0)  # 下限（1）より小さい。丸めない
    await rig.step()
    assert abs(rig.hw.yaw_steps_per_s - 0.5 * 4096 / 360) < 1e-6, "下限に丸めない"


async def test_look_ignores_non_numbers_and_non_finite() -> None:
    rig = Loop()
    assert rig.loop.look("fast", 0) is False
    assert rig.loop.look(float("nan"), 0) is False
    assert rig.loop.look(float("inf"), 0) is False
    assert rig.loop.look(True, 0) is False
    rig.loop.look(5, 0)
    assert rig.loop.look("x", 0) is False
    state = await rig.step()
    assert state["look"]["yaw_dps"] == 5.0, "無視した値は前の値を残す"


async def test_look_times_out_like_a_hold() -> None:
    """変異 1 の芯。`hold_timeout_ms` 来なければ 0 とみなす。"""
    rig = Loop()
    rig.loop.look(10, 0)
    await rig.step()
    assert rig.hw.yaw_running
    state = await rig.step(500)  # 400 ms を超えた
    assert not rig.hw.yaw_running, "途切れたら止まる"
    assert state["look"] == {"yaw_dps": 0.0, "pitch_dps": 0.0}


async def test_look_and_lift_hold_run_together() -> None:
    """変異 3 の芯。昇降の `hold` が `look` を消さない／`look` が昇降を消さない。"""
    rig = Loop()
    await rig.step()
    rig.loop.look(10, 0)  # 先に `look`
    rig.loop.hold("lift_up", 30)  # あとから昇降の `hold`
    await rig.step()
    assert rig.lift.hold_history, "昇降の `hold` を送る"
    assert rig.hw.yaw_running, "ヨーは `look` で回る"
    await rig.step()
    assert len(rig.lift.hold_history) == 2
    assert rig.hw.yaw_running
    rig.loop.release()
    await rig.step()
    assert rig.lift.release_history, "昇降は止める"
    assert not rig.hw.yaw_running, "`release` で `look` も 0（ss が持ち主になるため）"


async def test_look_yaw_wins_over_an_active_yaw_hold() -> None:
    """優先（[-ui-th.md](../../docs/plan/detailed/DetailedDesign-ui-th.md) §2）。ヨーの `hold` が効いている間に `look`（0 でない）を送ると `look` の向き・速さで回る。"""
    rig = Loop()
    rig.loop.hold("yaw_left", 10)  # 左・10 deg/s
    await rig.step()
    assert rig.hw.yaw_direction == "left"
    assert abs(rig.hw.yaw_steps_per_s - 10 * 4096 / 360) < 1e-6
    rig.loop.look(-20, 0)  # 右・20 deg/s
    await rig.step()
    assert rig.hw.yaw_direction == "right", "`look` の向きで回る"
    assert abs(rig.hw.yaw_steps_per_s - 20 * 4096 / 360) < 1e-6, "`look` の速さで回る"


async def test_look_pitch_wins_over_an_active_pitch_hold() -> None:
    """ピッチも同じ。`hold` が下へ押している間に `look`（正）を送ると `look` の速さで上へ動く。"""
    rig = Loop()
    rig.loop.hold("pitch_down", 10)
    await rig.step()
    assert rig.loop.pitch_deg < 0.0
    rig.loop.look(0, 20)
    await rig.step()
    assert rig.loop.pitch_deg > 0.0, "`look` のピッチで上へ動く"
    assert rig.hw.pitch_history[-1] > 0.0


async def test_look_pitch_releases_with_backlash() -> None:
    """変異 5 の芯。`look` のピッチが 0 になったら `ui_release`（片寄せ）する。"""
    rig = Loop()
    rig.loop.look(0, 10)
    for _ in range(3):
        await rig.step()
    assert rig.hw.pitch_history == [1.0, 2.0, 3.0], rig.hw.pitch_history
    rig.loop.release_look()
    await rig.step()  # 離した。最後の向き（増える向き）が逆なので行き過ぎて戻る
    assert rig.hw.pitch_history[-1] == 6.0, rig.hw.pitch_history
    assert rig.loop.pitch_deg == 3.0
    for _ in range(5):
        await rig.step()
    assert rig.hw.pitch_history[-1] == 3.0


async def test_look_pitch_timeout_also_releases() -> None:
    """途切れでも片寄せする（`release_look` と同じ）。"""
    rig = Loop()
    rig.loop.look(0, 10)
    await rig.step()
    await rig.step(500)  # `hold_timeout_ms` を超えた
    assert rig.hw.pitch_history[-1] != 1.0 or rig.loop.pitch_deg == 1.0


# --- 視点リセット（制御ループ側） ------------------------------------------------------------------


async def test_view_reset_from_done_returns_to_zero() -> None:
    """`DONE` から視点リセット。白線を通り抜けて置き直し、0° で止まる。"""
    rig = Loop()
    await rig.prime_done()
    assert rig.loop.yaw_home.rehomed_count >= 1
    rig.loop.start_view_reset()
    await rig.run_until(lambda: rig.loop.view_reset_state() and rig.loop.view_reset_state()["status"] == "DONE")
    state = rig.loop.build_state(1)
    assert state["view_reset"] == {"status": "DONE", "rehomed": True}
    assert abs(rig.tracker.deg()) <= rig.params["aim_yaw_tol_deg"], rig.tracker.deg()


async def test_view_reset_from_unknown_searches_and_faces_forward() -> None:
    """原点の前から押す。探して前へ向ける。"""
    rig = Loop()
    await rig.step()  # 行が来る前
    rig.loop.start_view_reset()
    assert rig.loop.view_reset_state()["status"] == "MOVING"
    await rig.run_until(
        lambda: rig.loop.view_reset_state() and rig.loop.view_reset_state()["status"] == "DONE",
        steps=800,
    )
    state = rig.loop.build_state(1)
    assert state["view_reset"] == {"status": "DONE", "rehomed": True}
    assert abs(rig.tracker.deg()) <= rig.params["aim_yaw_tol_deg"]


async def test_look_cancels_the_view_reset() -> None:
    """変異 4（制御側）の芯。`look`（0 でない軸）で視点リセットはやめる。"""
    rig = Loop()
    rig.loop.start_view_reset()
    rig.loop.look(5, 0)
    state = await rig.step()
    assert state["view_reset"]["status"] == "CANCELLED"


async def test_yaw_or_pitch_hold_cancels_the_view_reset() -> None:
    rig = Loop()
    rig.loop.start_view_reset()
    rig.loop.hold("yaw_left", 10)
    state = await rig.step()
    assert state["view_reset"]["status"] == "CANCELLED"


async def test_lift_hold_does_not_cancel_the_view_reset() -> None:
    """変異 12 の芯。昇降ではやめない。"""
    rig = Loop()
    rig.loop.start_view_reset()
    rig.loop.hold("lift_up", 30)
    state = await rig.step()
    assert state["view_reset"]["status"] == "MOVING"
    assert rig.lift.hold_history, "昇降は動く"


async def test_view_reset_restarts() -> None:
    """前の視点リセットが動いていれば始め直す。"""
    rig = Loop()
    rig.loop.start_view_reset()
    rig.loop.start_view_reset()
    state = await rig.step()
    assert state["view_reset"]["status"] == "MOVING"


async def test_view_reset_from_inside_goes_out_first_through_the_loop() -> None:
    """変異 8 の芯（呼び出し側で縛る）。`DONE` 直後は白線の内側。まず反対側（左）へ回ってから通る。"""
    rig = Loop()
    await rig.prime_done()
    rig.loop.hold("yaw_right", 10)  # 白線の中心（0°）へ戻す
    await rig.step()
    await rig.step()
    rig.loop.release()
    rig.loop.start_view_reset()
    await rig.step()
    assert rig.hw.yaw_direction == "left", "先に外（左）へ出る"
    await rig.run_until(lambda: rig.loop.view_reset_state()["status"] == "DONE")
    assert rig.loop.view_reset_state() == {"status": "DONE", "rehomed": True}


async def test_zoom_does_not_cancel_the_view_reset() -> None:
    """変異 12 の芯。倍率ではやめない。"""
    rig = Loop()
    rig.loop.start_view_reset()
    await rig.loop.set_zoom(2)
    state = await rig.step()
    assert state["view_reset"]["status"] == "MOVING"
    assert state["zoom"] == 2.0
