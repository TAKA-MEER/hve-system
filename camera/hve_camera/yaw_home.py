"""ヨーの原点を白線のセンサで自分で取る（`YawHome`）。

[DetailedDesign-yaw-home.md](../../docs/plan/detailed/DetailedDesign-yaw-home.md) §3・§4。
向きが分からない間、画面・ss のヨーの操作が無ければ `yaw_home_dps` で一方向に回して
白線を探し、入った累計と出た累計の中間に原点を置く。原点を取ったあとも白線の組が来るたびに
原点を置き直す（通るたびに直す）。

時刻・入力は引数で受ける。判定の本体はここ、回す指令を出すのは `control.py` の `_step_axes`
（画面 → ss の `aim` → 原点探し → 止める）で、探す指令では `touch()` を呼ばず `mark_motion()`
は呼ぶ。
"""

from __future__ import annotations

from typing import Any, Mapping, Optional

from hve_camera.aim import YAW_SIGN, YawTracker, wrap_deg
from hve_camera.hw.base import HardwareBase

#: `state.yaw_home` の値（[-yaw-home.md](../../docs/plan/detailed/DetailedDesign-yaw-home.md) §4 の表）。
DONE = "DONE"
SEARCHING = "SEARCHING"
PAUSED = "PAUSED"
FAILED = "FAILED"
NO_SENSOR = "NO_SENSOR"


class YawHome:
    """白線の組から原点を置く・探す状態を持つ。**回す・止める・`mark_motion` は呼び出し側の仕事。**"""

    def __init__(self, hw: HardwareBase, tracker: YawTracker, params: Mapping[str, Any]) -> None:
        self._hw = hw
        self._tracker = tracker
        self._params = params
        #: 今の状態（画面・`/ws/module` の `state.yaw_home`）
        self.state: str = SEARCHING
        self._steps_per_rev = float(params["yaw_steps_per_rev"])
        #: 入った端の累計（組の前半。まだ出た端が来ていない）。無ければ `None`
        self._entered_hs: Optional[int] = None
        #: `W` から追った最後の白線の状態（`Y` の `wl` と食い違うとき端を取りこぼしたとみなす）
        self._tracked_wl: Optional[bool] = None
        #: 最後に見た UNO の起動（`yaw_epoch`）
        self._epoch: Optional[int] = None
        #: 最後に原点を置き直した量 [°]（前の原点で数えた中間の向き − `yaw_home_offset_deg`）。まだ無ければ `None`
        self._last_shift_deg: Optional[float] = None
        #: 原点を置いた回数（視点リセットが「白線を通り抜けた」を見る。[-ui-th.md](../../docs/plan/detailed/DetailedDesign-ui-th.md) §3）
        self._rehomed_count = 0
        #: 最後に原点を取ったときの白線の幅 [°]（視点リセットの `PREPARE` が範囲を見る。無ければ `None`）
        self._last_width_deg: Optional[float] = None
        #: この回の `SEARCHING` に入ったときに見た累計（移動量の数え始め）
        self._search_from_hs: Optional[int] = None
        #: 止める条件が消えた時刻（消えてから `yaw_home_resume_ms` 経ったら `SEARCHING`）
        self._cleared_at_ms: Optional[float] = None

    @property
    def shift_deg(self) -> Optional[float]:
        """最後に原点を置き直した量 [°]（画面・`/ws/module` の `state.yaw_home_shift_deg`）。"""
        return self._last_shift_deg

    @property
    def rehomed_count(self) -> int:
        """原点を置いた回数（視点リセットが置き直しを数える）。"""
        return self._rehomed_count

    @property
    def last_width_deg(self) -> Optional[float]:
        """最後に原点を取ったときの白線の幅 [°]（まだ無ければ `None`）。"""
        return self._last_width_deg

    def rehome(self) -> None:
        """原点を捨てて `SEARCHING` から始める（画面の WS の `yaw_rehome`。`FAILED` も解く）。"""
        self.start_search()

    def start_search(self) -> None:
        """原点を捨てて探し始める（視点リセットの `SEARCH` から。`FAILED` も解く）。"""
        self._tracker.drop_origin()
        self._entered_hs = None
        self._tracked_wl = None
        self._search_from_hs = None
        self._cleared_at_ms = None
        self.state = SEARCHING

    def stop_search(self) -> None:
        """探すのを止める（視点リセットの `PREPARE`・`PASS`・`RETURN` の間。向きは分かっているので探さない）。"""
        if self.state == SEARCHING:
            self.state = PAUSED
            self._cleared_at_ms = None

    def note_zeroed(self) -> None:
        """原点を外から合わせた（`POST /api/fake` の `yaw_zero`）。`DONE` にする。"""
        self.state = DONE
        self._entered_hs = None
        self._search_from_hs = None
        self._cleared_at_ms = None

    def update(
        self,
        now_ms: float,
        yaw_hs: Optional[int],
        yaw_line: Optional[bool],
        edges: list,
        yaw_epoch: int,
        op_paused: bool,
        io_ok: bool,
        saving: bool,
    ) -> bool:
        """1 周期ぶんの判定。**回すべきなら `True`**（速さ・向きはパラメータから呼び出し側が決める）。

        `op_paused` は画面がヨーを押している・ss の `aim` がヨーを回していること。
        `saving` は省電力（`power` が `SAVE`）のこと。
        """
        now = float(now_ms)

        # UNO の再起動（`yaw_epoch` が変わる）。古い世代の端・原点は使わない
        if self._epoch is None:
            self._epoch = yaw_epoch
        elif yaw_epoch != self._epoch:
            self._epoch = yaw_epoch
            self._entered_hs = None
            self._tracked_wl = None
            self._search_from_hs = None
            self._cleared_at_ms = None
            # `FAILED` からも `SEARCHING` に戻る（向きが分からない間は自分で探す。Spec-ui §1.4・-yaw-home.md §4）。`NO_SENSOR` はそのまま
            if self.state != NO_SENSOR:
                self.state = SEARCHING

        # 白線が読めない（古い `Y` 行）なら `NO_SENSOR`。新しい形の `Y` が来たら `SEARCHING`
        if yaw_line is None:
            if self.state != NO_SENSOR:
                self.state = NO_SENSOR
                self._entered_hs = None
                self._search_from_hs = None
        elif self.state == NO_SENSOR:
            self.state = SEARCHING
            self._search_from_hs = None

        if yaw_line is not None:
            self._feed_edges(edges, yaw_epoch)
            self._align_wl(yaw_line)

        # 探している間の止める条件（操作・省電力・Arduino から行が来ない）→ `PAUSED`
        paused = bool(op_paused) or bool(saving) or not io_ok
        if self.state == SEARCHING:
            if paused:
                self.state = PAUSED
                self._cleared_at_ms = None
            else:
                self._check_max_travel(yaw_hs)
        elif self.state == PAUSED:
            if paused:
                self._cleared_at_ms = None
            else:
                if self._cleared_at_ms is None:
                    self._cleared_at_ms = now
                elif now - self._cleared_at_ms >= float(self._params["yaw_home_resume_ms"]):
                    self.state = SEARCHING
                    self._cleared_at_ms = None
                    self._search_from_hs = None

        return self.state == SEARCHING

    # --- 中身 ---------------------------------------------------------------------------------

    def _feed_edges(self, edges: list, epoch: int) -> None:
        """`W` の端で組を作る。古い世代の端・入った記録の無い出た端は捨てる。"""
        for wl, yaw_hs, edge_epoch in edges:
            if edge_epoch != self._epoch:
                continue
            self._tracked_wl = bool(wl)
            if bool(wl):
                self._entered_hs = int(yaw_hs)
                continue
            entered = self._entered_hs
            self._entered_hs = None
            if entered is None:
                continue
            self._accept_pair(entered, int(yaw_hs), epoch)

    def _align_wl(self, yaw_line: bool) -> None:
        """`W` から追った状態と `Y` の `wl` が食い違うとき（端を取りこぼした）、入った端の記録を捨てる。"""
        if self._tracked_wl is not None and bool(yaw_line) != self._tracked_wl:
            self._entered_hs = None
        self._tracked_wl = bool(yaw_line)

    def _accept_pair(self, entered_hs: int, exit_hs: int, epoch: int) -> None:
        """入った累計と出た累計で組を作り、幅の範囲内なら中間に原点を置く。"""
        if self.state == FAILED:
            return  # 自分では探し直さない（取り直しでだけ始める）
        width_deg = abs(exit_hs - entered_hs) * 360.0 / self._steps_per_rev
        low = float(self._params["yaw_home_width_min_deg"])
        high = float(self._params["yaw_home_width_max_deg"])
        if not low <= width_deg <= high:
            return  # 白線の上で引き返した組など。捨てる
        center = (entered_hs + exit_hs) / 2.0
        offset = float(self._params["yaw_home_offset_deg"])
        old_origin = self._tracker.origin_hs()
        if old_origin is not None:
            before = wrap_deg((center - old_origin) * 360.0 / self._steps_per_rev * YAW_SIGN)
            self._last_shift_deg = wrap_deg(before - offset)
        origin = center - offset * self._steps_per_rev / 360.0 * YAW_SIGN
        self._tracker.set_origin_hs(int(round(origin)), epoch)
        self.state = DONE
        self._rehomed_count += 1
        self._last_width_deg = width_deg
        self._search_from_hs = None
        self._cleared_at_ms = None

    def _check_max_travel(self, yaw_hs: Optional[int]) -> None:
        """`SEARCHING` で回した量が `yaw_home_max_travel_deg` を超えたら `FAILED`。"""
        if yaw_hs is None:
            return
        if self._search_from_hs is None:
            self._search_from_hs = int(yaw_hs)
            return
        travelled = abs(int(yaw_hs) - self._search_from_hs) * 360.0 / self._steps_per_rev
        if travelled > float(self._params["yaw_home_max_travel_deg"]):
            self.state = FAILED
            self._search_from_hs = None
