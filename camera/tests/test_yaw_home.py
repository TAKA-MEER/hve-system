"""ヨーの原点取り（`WP-CAM-19`）の試験。**呼び出し側を通して**縛る。

- 偽の UNO（`FakeHardware`）で起動から自分で回って `yaw_home: DONE`・白線の中間で `yaw_deg ≈ 0`
  になるまでを通しの試験（`Rig` で `main` のアプリ経路）
- 変異 1〜12 を `control.py`・`app.py` を通る経路で縛る（純関数の単体だけで済ませない）

白線の偽物（`fake_hw.py`): 中心 683 半ステップ（左へ 60°）、幅 171（15°）。
探す速さは既定 10 deg/s、1 周期 100 ms で約 1°進む。
"""

from __future__ import annotations

from typing import Any

from hve_camera.aim import YawTracker
from hve_camera.ceiling import CeilingReading, CeilingStatus
from hve_camera.control import ControlLoop
from hve_camera.hw.base import HardwareBase
from hve_camera.hw.fake_hw import FakeHardware
from hve_camera.hw.fake_lift import FakeLift
from hve_camera.uno_link import parse_io_line
from tests.cam_support import PARAMS, SETTINGS, ManualClock, RecordingVideoZoom
from tests.test_app import Rig
from tests.test_uno_hw import FakeSerial, make_hw

#: 試験の 1 周 4096 半ステップ。1 半ステップは約 0.088°
HS_PER_DEG = 4096 / 360


class Loop:
    """`ControlLoop` と偽物をまとめる（`yaw_tracker` つき。ヨーの向きを数える）。"""

    def __init__(self, params_overrides: dict | None = None) -> None:
        self.clock = ManualClock()
        self.hw = FakeHardware(self.clock)
        self.hw.set_steady_ceiling(CeilingStatus.MEASURED, 2000)
        self.lift = FakeLift(self.clock)
        self.params = dict(PARAMS)
        if params_overrides:
            self.params.update(params_overrides)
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

    async def run_until(self, predicate, steps: int = 500) -> int:
        for count in range(steps):
            if predicate():
                return count
            await self.step()
        raise AssertionError("条件が %d 周期のあいだ成り立たなかった" % steps)

    async def prime_searching(self) -> None:
        """1 回目は行が来る前に `PAUSED`（`IO_LOST`）になるので、`SEARCHING` まで回す。"""
        await self.step()  # 1 回目は行が来る前で `PAUSED`。少なくとも 1 回回してから見る
        await self.run_until(lambda: self.loop.yaw_home.state == "SEARCHING", steps=40)


def drive_count(hw: FakeHardware) -> int:
    return sum(1 for item in hw.yaw_history if item is not None)


# --- `uno_link` の新しい行 ---------------------------------------------------------------------


def test_parse_extended_y_and_w_lines() -> None:
    assert parse_io_line("Y 1200 -340 1 800") == ("Y", 1200, -340, 1, 800)
    assert parse_io_line("Y 1200 -340 0 200") == ("Y", 1200, -340, 0, 200)
    assert parse_io_line("Y 1200 -340") == ("Y", 1200, -340), "3 欄は従来どおり"
    assert parse_io_line("W 1200 1 340") == ("W", 1200, 1, 340)
    assert parse_io_line("W 1200 0 -340") == ("W", 1200, 0, -340)


def test_parse_extended_lines_rejects_bad_shapes() -> None:
    assert parse_io_line("Y 1200 -340 2 800") is None, "wl は 0 か 1"
    assert parse_io_line("Y 1200 -340 1 1024") is None, "raw は 0〜1023"
    assert parse_io_line("Y 1200 -340 1") is None, "4 欄は無い"
    assert parse_io_line("W 1200 1") is None
    assert parse_io_line("W 1200 3 340") is None


# --- 通し（アプリを通る）-----------------------------------------------------------------------


async def test_boots_and_finds_the_white_line_itself() -> None:
    """偽の UNO で起動から自分で回って `DONE`・白線の中間で `yaw_deg` が 0（`aim_yaw_tol_deg` 以内）。"""
    rig = Rig()
    await rig.start()
    try:
        state = await rig.pump()
        # 1 回目は Arduino の行が来る前で `PAUSED`。`SEARCHING` まで回す（探している）
        for _ in range(30):
            state = await rig.pump()
            if state["yaw_home"] == "SEARCHING":
                break
        assert state["yaw_home"] == "SEARCHING"
        assert state["yaw_zeroed"] is False and state["yaw_deg"] is None
        for _ in range(200):
            state = await rig.pump()
            if state["yaw_home"] == "DONE":
                break
        assert state["yaw_home"] == "DONE"
        assert state["yaw_zeroed"] is True
        # `DONE` した瞬間は出た端（中間から +7.5°）。白線の中間に戻ると向きは 0 になる:
        # 入った端を原点にしたら中間は +7.5° ずれて誤差が `aim_yaw_tol_deg` を超える（変異 1）
        ui = await rig.browser()
        import asyncio as _aio
        # `hold_timeout_ms`（400 ms）を超える前に押し直しつつ、中間まで戻る
        for _ in range(12):
            await ui.send_json({"t": "hold", "axis": "yaw_right", "speed": 10})
            await _aio.sleep(0.02)
            for _ in range(3):
                state = await rig.pump()
            if abs(state["yaw_deg"]) <= rig.params["aim_yaw_tol_deg"]:
                break
        await ui.send_json({"t": "release"})
        assert abs(state["yaw_deg"]) <= rig.params["aim_yaw_tol_deg"]
    finally:
        await rig.stop()


async def test_screen_steers_yaw_while_searching_then_resumes() -> None:
    """変異 3・4（画面）: 画面がヨーを押したら原点探しは `PAUSED`（画面の指令が勝つ）。

    離したら `yaw_home_resume_ms` のあとに探し直す（待たずに探し直す変異も赤）。
    """
    rig = Rig()
    await rig.start()
    try:
        for _ in range(30):
            await rig.pump()
            if rig.camera.control.yaw_home.state == "SEARCHING":
                break
        assert rig.camera.control.yaw_home.state == "SEARCHING"
        ui = await rig.browser()
        await ui.send_json({"t": "hold", "axis": "yaw_left", "speed": 10})
        import asyncio as _aio
        await _aio.sleep(0.05)
        await rig.pump()
        assert rig.camera.control.yaw_home.state == "PAUSED"
        assert rig.hw.yaw_running, "画面の指令が偽の UNO に届く（探す指令で上書きされない）"
        await ui.send_json({"t": "release"})
        await _aio.sleep(0.05)
        # 離してから `hold_timeout_ms`（画面の hold の途切れ）＋ `yaw_home_resume_ms` までは探さない
        for _ in range(5):
            await rig.pump()
            assert rig.camera.control.yaw_home.state == "PAUSED"
        for _ in range(20):
            state = await rig.pump()
            if state["yaw_home"] == "SEARCHING":
                break
        assert state["yaw_home"] == "SEARCHING"
        assert rig.hw.yaw_running
    finally:
        await rig.stop()


async def test_searching_does_not_touch_idle_but_marks_motion() -> None:
    """変異 10: 探す指令で `touch()` しない（省電力の判定が進む）・`mark_motion` は呼ぶ（静止の時刻が進む）。"""
    rig = Rig()
    rig.params["idle_save_ms"] = 500
    await rig.start()
    try:
        motion_before = rig.camera.control.motion_at_ms
        for _ in range(12):
            await rig.pump()
        # 操作が無いので省電力に入る（探す指令が `touch()` していたら入らない）
        assert rig.camera.power_mode() == "saving"
        assert rig.camera.control.motion_at_ms > motion_before
    finally:
        await rig.stop()


# --- 制御ループを通る（変異 1〜12 の各論）----------------------------------------------------------


async def test_search_starts_paused_and_needs_resume_delay() -> None:
    """変異 4: 操作が終わっても `yaw_home_resume_ms` を待たずに探し直さない。"""
    item = Loop()
    await item.prime_searching()
    item.loop.hold("yaw_left", 10)
    await item.step()
    assert item.loop.yaw_home.state == "PAUSED"
    item.loop.release()
    # 離した直後（`yaw_home_resume_ms` 未満）は探さない
    for _ in range(5):
        await item.step()
        assert item.loop.yaw_home.state == "PAUSED"
        assert not item.hw.yaw_running or (
            item.hw.yaw_history and item.hw.yaw_history[-1] is None
        ), "待っている間は回さない"
    for _ in range(20):
        await item.step()
        if item.loop.yaw_home.state == "SEARCHING":
            break
    assert item.loop.yaw_home.state == "SEARCHING"
    assert item.hw.yaw_running


async def test_screen_yaw_right_wins_over_searching_with_its_own_speed() -> None:
    """探している最中に画面のヨー（逆向き・画面の速さ）を押したら、探す指令ではなく画面の指令が偽の UNO へ出る。

    優先は画面 → ss の `aim` → 原点探し。探す向き（左）・探す速さ（`yaw_home_dps`）で回していたら変異。
    """
    item = Loop()
    await item.prime_searching()
    # 探し始めは左・`yaw_home_dps`（10 deg/s）で回っている
    search_steps = 10 * 4096 / 360
    item.loop.hold("yaw_right", 30)
    await item.step()
    assert item.loop.yaw_home.state == "PAUSED"
    last = item.hw.yaw_history[-1]
    assert last is not None and last[1] == "right", "画面の向き（右）で回す（探す向きは左）"
    assert abs(last[0] - 30 * 4096 / 360) < 1, "画面の速さ（30 deg/s）で回す"
    assert abs(last[0] - search_steps) > 100, "探す速さ（`yaw_home_dps`）ではない"
    item.loop.release()


async def test_uno_hw_collects_white_line_edges_and_line_state() -> None:
    """実物の UNO の読み取りが `W` の端を捨てない（変異で `append` を `pass` にすると赤）。

    `take_yaw_line_edges()` が `(wl, hs, epoch)` を順に返して空になること、`B` のあとは捨てられていること、
    5 欄 `Y` で `yaw_line()`／`yaw_line_raw()` が読め、3 欄 `Y` で `None` になること。
    """
    clock = ManualClock(start_ms=10000.0)
    serial = FakeSerial()
    hw = make_hw(clock, serial)
    try:
        serial.feed("W 1000 1 340\n")
        serial.feed("W 1100 0 510\n")
        await hw.read_ceiling()  # 受信バッファを全部読み出す
        assert hw.take_yaw_line_edges() == [(True, 340, 0), (False, 510, 0)]
        assert hw.take_yaw_line_edges() == [], "取り出したら空になる"

        # `B`（再起動）の前の端は捨てる。`B` のあとの端は新しい世代の epoch で積む
        serial.feed("W 1200 1 100\n")
        serial.feed("B 1300 hve_cam_io\n")
        await hw.read_ceiling()
        assert hw.yaw_epoch() == 1
        assert hw.take_yaw_line_edges() == [], "`B` の前の端は捨てる"
        serial.feed("W 1400 0 50\n")
        await hw.read_ceiling()
        assert hw.take_yaw_line_edges() == [(False, 50, 1)]

        # 5 欄 `Y` で白線を読む。3 欄 `Y` が来たら `None` に戻る
        serial.feed("Y 1500 -340 1 800\n")
        await hw.read_ceiling()
        assert hw.yaw_line() is True
        assert hw.yaw_line_raw() == 800
        serial.feed("Y 1600 -340 0 200\n")
        await hw.read_ceiling()
        assert hw.yaw_line() is False
        assert hw.yaw_line_raw() == 200
        serial.feed("Y 1700 -340\n")
        await hw.read_ceiling()
        assert hw.yaw_line() is None
        assert hw.yaw_line_raw() is None
    finally:
        await hw.close()


async def test_searching_sleeps_while_power_saving() -> None:
    """変異 5: 省電力の間は探さない。"""
    item = Loop()
    await item.prime_searching()
    before = drive_count(item.hw)
    await item.hw.set_power_mode("saving", 0.0)
    await item.step()
    assert item.loop.yaw_home.state == "PAUSED"
    assert drive_count(item.hw) == before


async def test_failed_after_max_travel_and_never_retries_itself() -> None:
    """変異 6: `yaw_home_max_travel_deg` を超えたら `FAILED`。自分で探し直さない。"""
    item = Loop({"yaw_home_max_travel_deg": 10})
    await item.step()
    await item.run_until(lambda: item.loop.yaw_home.state == "FAILED")
    before = drive_count(item.hw)
    for _ in range(5):
        await item.step()
    assert item.loop.yaw_home.state == "FAILED"
    assert drive_count(item.hw) == before, "自分で探し直さない"
    assert item.tracker.zeroed() is False


async def test_done_recentres_on_every_pass_of_the_line() -> None:
    """変異 7: `DONE` のあと白線を通っても原点を置き直す（置き直した量が `shift_deg` に残る）。"""
    item = Loop()
    await item.run_until(lambda: item.loop.yaw_home.state == "DONE")
    assert item.tracker.zeroed()
    deg_at_done = item.tracker.deg()
    # 白線をもう一周する（左へ回し続け。120 周期 × 3° でちょうど一周）
    for _ in range(120):
        item.loop.hold("yaw_left", 30)
        await item.step()
    item.loop.release()
    await item.step()
    assert item.loop.yaw_home is not None
    assert item.loop.yaw_home.shift_deg is not None, "通るたびに置き直す（変異 7 は None のまま）"
    assert abs(item.tracker.deg() - deg_at_done) <= 4.0, "もう一周した位置でも向きが同じ（原点が中間に残る）"


async def test_uno_reboot_restarts_the_search() -> None:
    """変異 8: UNO の再起動（`yaw_epoch`）で探し直す。"""
    item = Loop()
    await item.run_until(lambda: item.loop.yaw_home.state == "DONE")
    assert item.tracker.zeroed()
    item.hw.reboot_uno()
    await item.step()
    assert item.loop.yaw_home.state == "SEARCHING"
    assert item.tracker.zeroed() is False
    assert item.hw.yaw_running, "再起動で探し直す（変異 8 は回らない）"


async def test_failed_then_uno_reboot_searches_and_finds_the_line() -> None:
    """`FAILED` のあとの UNO の再起動でも、向きが分からない間は自分で探す（Spec-ui §1.4・-yaw-home.md §4）。

    `FAILED` のままにしていると、再起動で探し直さない（変異）。`NO_SENSOR` のみ再起動で解かない。
    """
    item = Loop({"yaw_home_max_travel_deg": 10})
    await item.step()
    await item.run_until(lambda: item.loop.yaw_home.state == "FAILED")
    drives_at_failed = drive_count(item.hw)
    item.hw.reboot_uno()
    await item.step()
    assert item.loop.yaw_home.state == "SEARCHING", "再起動で `FAILED` から探し直す"
    assert item.hw.yaw_running
    assert drive_count(item.hw) > drives_at_failed, "再起動のあと自分で回る"
    # 探し直したあとは `FAILED` にした上限では届かないので、通常の上限に戻して `DONE` まで通す
    item.params["yaw_home_max_travel_deg"] = 420
    await item.run_until(lambda: item.loop.yaw_home.state == "DONE")
    assert item.tracker.zeroed() is True
    # `DONE` した瞬間は出た端（中間から半幅）。中間に戻ると向きは 0 になる
    for _ in range(8):
        item.loop.hold("yaw_right", 10)
        await item.step()
    item.loop.release()
    assert abs(item.tracker.deg()) <= item.params["aim_yaw_tol_deg"]


async def test_rejected_width_pair_never_places_the_origin() -> None:
    """変異 2: 幅の確かめをしない（狭い線の組で原点を置く）→ 狭い線では原点が着かない。"""
    item = Loop()
    # 幅約 1.8°（`yaw_home_width_min_deg` 未満）の線に替える
    item.hw._line_width_hs = 20.0  # noqa: SLF001 - 試験で幅を狭める
    await item.step()
    await item.run_until(lambda: item.loop.yaw_home.state == "FAILED", steps=700)
    assert item.tracker.zeroed() is False


async def test_search_command_does_not_touch_and_marks_motion() -> None:
    """変異 10（制御ループ）: 探す指令で `touch()` を呼ばない（`touch` しないので省電力の判定はアプリの試験で縛る。

    ここでは `mark_motion` が静止の時刻を進めることを縛る。
    """
    item = Loop()
    await item.prime_searching()
    before = item.loop.motion_at_ms
    item.clock.advance(500)  # `io_lost_ms`（600）未満に留める
    await item.step()
    assert item.loop.motion_at_ms > before


class ScriptedHw(HardwareBase):
    """`W` の端を手で与える偽の UNO（変異 9）。

    `yaw_line` はスクリプトで変える。`take_yaw_line_edges` は詰んだ端を返す。
    """

    def __init__(self, clock) -> None:
        self._clock = clock
        self.hs = 0
        self.line = False
        self.raw = 200
        self.edges: list = []
        self.epoch = 0
        self.drives: list = []

    async def read_ceiling(self) -> CeilingReading:
        return CeilingReading(CeilingStatus.MEASURED, 2000, at_ms=self._clock())

    async def set_pitch(self, angle_deg: float) -> None:
        return None

    async def drive_yaw(self, steps_per_s: float, direction: str) -> None:
        self.drives.append((steps_per_s, direction))

    async def stop_yaw(self) -> None:
        return None

    async def set_power_mode(self, mode: str, pitch_deg: float) -> None:
        return None

    def yaw_hs_total(self):  # type: ignore[override]
        return self.hs

    def yaw_line(self):  # type: ignore[override]
        return self.line

    def yaw_line_raw(self):  # type: ignore[override]
        return self.raw

    def take_yaw_line_edges(self):  # type: ignore[override]
        edges, self.edges = self.edges, []
        return edges

    def yaw_epoch(self) -> int:
        return self.epoch


async def make_scripted_loop():
    clock = ManualClock()
    hw = ScriptedHw(clock)
    lift = FakeLift(clock)
    params = dict(PARAMS)
    tracker = YawTracker(hw, params)
    loop = ControlLoop(
        hw, lift, settings=SETTINGS, params=params, clock=clock,
        video_zoom=RecordingVideoZoom(), fake=True, yaw_tracker=tracker,
    )

    async def step() -> None:
        clock.advance(100)
        await loop.step()
        lift._step(clock())  # noqa: SLF001

    return clock, hw, tracker, loop, step


async def test_missed_edge_is_discarded_via_wl_mismatch() -> None:
    """変異 9: `W` を取りこぼしたとき（`Y` の `wl` と食い違う）に古い入った端で組を作らない。"""
    clock, hw, tracker, loop, step = await make_scripted_loop()
    for _ in range(40):
        await step()
        if loop.yaw_home.state == "SEARCHING":
            break
    assert loop.yaw_home.state == "SEARCHING"
    # 入った端（`W` は届く）
    hw.edges.append((True, 100, 0))
    hw.line = True
    hw.hs = 120
    await step()
    # 出た端の `W` は取りこぼす。`Y` の `wl` だけが 0 に変わる → 入った端の記録は捨てる
    hw.line = False
    hw.hs = 200
    await step()
    # あとで出た端が届いても、入った端の記録は無いので組にしない
    hw.edges.append((False, 300, 0))
    hw.hs = 300
    await step()
    assert tracker.zeroed() is False, "食い違った入った端で組を作った（変異 9）"
    assert loop.yaw_home.state != "DONE"
    # 対照: 正しく入って出たら原点が着く
    hw.edges.append((True, 400, 0))
    hw.line = True
    hw.hs = 400
    await step()
    hw.edges.append((False, 570, 0))
    hw.line = False
    hw.hs = 570
    await step()
    assert tracker.zeroed() is True
    assert loop.yaw_home.state == "DONE"


async def test_three_column_y_never_searches() -> None:
    """変異 12: 3 欄の `Y`（古い UNO）で探し始めない（`NO_SENSOR`）。"""
    import asyncio as aio

    from hve_camera.hw.uno_hw import UnoHardware

    clock = ManualClock()
    serial = FakeSerial()
    hw = UnoHardware(dict(PARAMS), clock, serial=serial)
    try:
        lift = FakeLift(clock)
        tracker = YawTracker(hw, dict(PARAMS))
        loop = ControlLoop(
            hw, lift, settings=SETTINGS, params=dict(PARAMS), clock=clock,
            video_zoom=RecordingVideoZoom(), fake=True, yaw_tracker=tracker,
        )
        serial.feed("C 1000 0 200\n")
        serial.feed("Y 1000 0\n")
        clock.advance(100)
        await loop.step()
        assert hw.yaw_line() is None, "3 欄の `Y` では白線が読めない"
        assert loop.yaw_home.state == "NO_SENSOR", "3 欄で探し始める（変異 12）"
        await aio.sleep(0.15)
        # 探さないので送る `M` 行のヨーは止めたまま
        m_lines = [line for line in serial.written if line.startswith(b"M ")]
        assert m_lines, "送るスレッドが `M` 行を送っている"
        for line in m_lines:
            assert line.decode("ascii").strip().split(" ")[3] == "0", line
    finally:
        await hw.close()


# --- 取り直し（アプリを通る。変異 11） --------------------------------------------------------


async def test_yaw_rehome_drops_origin_and_preempts_ss() -> None:
    """変異 11: `yaw_rehome` で原点を捨て、ss を `PREEMPTED` にする。"""
    rig = Rig(use_fake_lift=True)
    await rig.start()
    try:
        resp = await rig.client.post("/api/fake", json={"yaw_zero": True})
        assert resp.status == 200
        assert rig.camera.yaw.zeroed() is True
        ws = await rig.client.ws_connect("/ws/module")
        await ws.send_json({"t": "hello", "name": "ss", "role": "control", "operator": "auto"})
        import asyncio as _aio
        from tests.cam_support import wait_until as _wait
        await _wait(lambda: any(c.hello_seen for c in rig.camera.port.conns.values()))
        await ws.send_json({"t": "aim", "press": 1, "yaw_deg": 30})
        await _aio.sleep(0.05)
        await rig.pump()
        assert rig.camera.port.record["status"] == "MOVING"
        ui = await rig.browser()
        await ui.send_json({"t": "yaw_rehome"})
        await _wait(lambda: rig.camera.yaw.zeroed() is False)
        assert rig.camera.yaw.zeroed() is False, "取り直しで原点を捨てる（変異 11）"
        assert rig.camera.port.record["reason"] == "PREEMPTED"
        assert rig.camera.port.owner is None
        await rig.pump()
        assert rig.camera.control.yaw_home.state in ("SEARCHING", "PAUSED")
        await ws.close()
    finally:
        await rig.stop()


async def test_yaw_rehome_from_module_is_ignored() -> None:
    """変異 11: `/ws/module` から `yaw_rehome` を受け付けない。画面の WS の `yaw_zero` も受けない。"""
    rig = Rig(use_fake_lift=True)
    await rig.start()
    try:
        resp = await rig.client.post("/api/fake", json={"yaw_zero": True})
        assert resp.status == 200
        ws = await rig.client.ws_connect("/ws/module")
        await ws.send_json({"t": "hello", "name": "ss", "role": "control", "operator": "auto"})
        await ws.send_json({"t": "yaw_rehome"})
        await rig.pump()
        assert rig.camera.yaw.zeroed() is True, "module からは受け付けない"
        ui = await rig.browser()
        await ui.send_json({"t": "yaw_zero"})
        await rig.pump()
        # 画面の WS の `yaw_zero` は廃止。知らない種類として捨てる（原点はそのまま）
        assert rig.camera.yaw.zeroed() is True
        assert rig.camera.control.yaw_home.state == "DONE"
        await ws.close()
    finally:
        await rig.stop()
