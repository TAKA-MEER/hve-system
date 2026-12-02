"""`HardwareBase` の偽物（偽物のモード `--fake` と、試験の呼び出し側を縛るため）。

[DetailedDesign.md](../../../docs/plan/detailed/DetailedDesign.md) §4.2・`DD-2`。
**出た値を全部記録する**ので、試験は「サーボに何を出したか」「ヨーを止めたか」を
確かめられる。**天井の読み値だけは外から差し替えられる**（`set_ceiling`・
`freeze_ceiling`）ので、上昇の許可が振れる経路を機器なしで試せる。

時計は外から渡す（`ControlLoop` と同じもの）。天井の読み値の `at_ms` は
**測ったときの時計**なので、試験は時計を進めるだけで「古い読み値」を作れる。
"""

from __future__ import annotations

from typing import Callable

from hve_camera.ceiling import CeilingReading, CeilingStatus
from hve_camera.hw.base import POWER_ACTIVE, POWER_MODES, HardwareBase

#: 時計の型。`Callable[[], float]`。ms を返す。
Clock = Callable[[], float]

#: 偽の白線の中心の累計（起動から左へ 60° 相当。[-yaw-home.md](../../../docs/plan/detailed/DetailedDesign-yaw-home.md) §5）
FAKE_YAW_LINE_CENTER_HS = 683
#: 偽の白線の幅の累計（15° 相当）
FAKE_YAW_LINE_WIDTH_HS = 171
#: 偽の白線の A0 の生の値（白のとき・白でないとき）
FAKE_YAW_LINE_RAW_WHITE = 800
FAKE_YAW_LINE_RAW_DARK = 200


class FakeHardware(HardwareBase):
    """記録だけするハードウェア。"""

    def __init__(self, clock: Clock) -> None:
        self._clock = clock
        #: 出したピッチの角度の履歴
        self.pitch_deg: float = 0.0
        self.pitch_history: list[float] = []
        #: 出したヨーの指令。`None` は `stop_yaw()`
        self.yaw_history: list[tuple[float, str] | None] = []
        #: 今ヨーが回っているか
        self.yaw_running: bool = False
        self.yaw_steps_per_s: float = 0.0
        self.yaw_direction: str | None = None
        #: 天井の「次の測定値」。`None` なら新しく測れない
        self._pending: CeilingReading | None = None
        #: 測った読み値の履歴
        self.ceiling_history: list[CeilingReading] = []
        #: 差し込みが無いとき毎回返す「いつもの読み値」（偽物のモードの起動用。試験は使わない）
        #: `:attr:`_steady_until_ms` は期限（`None` なら期限なし。起動時の `FAKE_CEILING_MM`）
        self._steady: tuple[CeilingStatus, int | None] | None = None
        self._steady_until_ms: float | None = None
        #: `True` の間は行が来ない（`POST /api/fake` の `io_lost`。`IO_LOST` を再現する）
        self._io_lost = False
        #: 外し忘れの省電力の段階と、そのとき渡されたピッチの角度（履歴つき）
        self.power_mode: str = POWER_ACTIVE
        self.power_pitch_deg: float = 0.0
        self.power_history: list[tuple[str, float]] = []
        self.closed = False
        #: 偽の UNO のヨーの累計（`Y` 行の元）。**速さに合わせて時計で進める**（符号は `left` が正）
        self._yaw_total = 0.0
        self._yaw_hsps = 0.0
        self._yaw_at_ms = clock()
        self._yaw_epoch = 0
        #: 偽の白線（中心・幅の累計）と、入った・出た瞬間の端
        self._line_center_hs = float(FAKE_YAW_LINE_CENTER_HS)
        self._line_width_hs = float(FAKE_YAW_LINE_WIDTH_HS)
        self._yaw_line_edges: list = []
        #: 受けた白線のしきい値（覚えるだけ。判定には使わない。yaw-home §8）
        self.yaw_line_on_raw = 600
        self.yaw_line_off_raw = 400
        self.yaw_line_history: list[tuple[int, int]] = []

    # --- 偽の UNO のヨーの累計 -------------------------------------------------------------------------

    def _line_on(self, total: float) -> bool:
        """累計 `total` の一周した位置が白線の上か（ヒステリシスは持たない）。"""
        period = 4096.0
        pos = total % period
        half = self._line_width_hs / 2.0
        start = (self._line_center_hs - half) % period
        end = (self._line_center_hs + half) % period
        if start <= end:
            return start <= pos <= end
        return pos >= start or pos <= end

    def _integrate_yaw(self) -> None:
        """前回から今までの時計の進みぶん、今の速さで累計を進める。白線の端は線形に補間した境目の値で積む。"""
        now = self._clock()
        previous = self._yaw_total
        self._yaw_total += self._yaw_hsps * (now - self._yaw_at_ms) / 1000.0
        self._yaw_at_ms = now
        self._note_line_crossing(previous, self._yaw_total)

    def _note_line_crossing(self, previous: float, current: float) -> None:
        """区間のまわりで白線の状態が変わった瞬間の累計を端として積む。"""
        if previous == current:
            return
        was = self._line_on(previous)
        is_now = self._line_on(current)
        if was == is_now:
            return
        period = 4096.0
        half = self._line_width_hs / 2.0
        lo = min(previous, current)
        hi = max(previous, current)
        # 区間の中の境目（中心 ± 半幅。周回ぶん足す）で、区間の内にいるものを順番に取る
        boundaries = []
        for base in (self._line_center_hs - half, self._line_center_hs + half):
            turn = int((lo - base) // period) - 1
            while base + turn * period <= hi:
                point = base + turn * period
                if lo <= point <= hi:
                    boundaries.append(point)
                turn += 1
        boundaries.sort(reverse=current < previous)
        for point in boundaries:
            self._yaw_line_edges.append((is_now, int(round(point)), self._yaw_epoch))
        if not boundaries:
            self._yaw_line_edges.append((is_now, int(round(current)), self._yaw_epoch))

    def yaw_hs_total(self) -> int | None:
        self._integrate_yaw()
        return int(round(self._yaw_total))

    def yaw_line(self) -> bool | None:
        """いまの白線の状態（偽物の白線では常に対応付く）。"""
        self._integrate_yaw()
        return self._line_on(self._yaw_total)

    def yaw_line_raw(self) -> int | None:
        """偽の A0 の生の値（白のときは高く・白でないときは低い）。"""
        return FAKE_YAW_LINE_RAW_WHITE if self._line_on(self._yaw_total) else FAKE_YAW_LINE_RAW_DARK

    def take_yaw_line_edges(self) -> list:
        """積んだ端を取り出して空にする。"""
        edges, self._yaw_line_edges = self._yaw_line_edges, []
        return edges

    def yaw_epoch(self) -> int:
        return self._yaw_epoch

    def set_yaw_line_thresholds(self, on_raw: int, off_raw: int) -> None:
        self.yaw_line_on_raw = int(on_raw)
        self.yaw_line_off_raw = int(off_raw)
        self.yaw_line_history.append((self.yaw_line_on_raw, self.yaw_line_off_raw))

    def get_power_mode(self) -> str:
        return self.power_mode

    def reboot_uno(self) -> None:
        """偽の UNO が再起動した（`B` 行を送った）ことにする。累計は 0 から数え直す。積んだ端は捨てる。"""
        self._yaw_total = 0.0
        self._yaw_hsps = 0.0
        self._yaw_at_ms = self._clock()
        self._yaw_epoch += 1
        self._yaw_line_edges = []

    # --- 外から天井の読み値を差し替える ----------------------------------------------------------

    def set_ceiling(self, status: CeilingStatus | str, distance_mm: int | None = None) -> None:
        """天井の「次の測定値」を差し込む。`read_ceiling()` を呼ぶと 1 回分だけ返る。"""
        self._pending = CeilingReading(CeilingStatus(status), distance_mm)

    def set_steady_ceiling(
        self, status: CeilingStatus | str, distance_mm: int | None = None, until_ms: float | None = None
    ) -> None:
        """**差し込みが無いとき、毎回この読み値を新しく測ったことにして返す。**

        偽物のモードを立ち上げただけで上昇できるようにする（1 回分の差し込みだと
        `ceiling_stale_ms` で古くなって「天井 値なし」に戻る）。`freeze_ceiling()` で止まる。
        `until_ms` を渡せば、その時刻を過ぎたら値を返さない（読み値が古くなり、昇降部へは
        `READ_ERROR` で届く。`None` は期限なし。外の描画サービスが与え続けるための期限は
        `POST /api/fake` の `ceiling.steady` が付ける）。
        """
        self._steady = (CeilingStatus(status), distance_mm)
        self._steady_until_ms = until_ms

    def freeze_ceiling(self) -> None:
        """以降新しい測定値を返さない（読み値が止まった・古い状態。spec §2 #4 を再現する）。"""
        self._pending = None
        self._steady = None
        self._steady_until_ms = None

    def set_io_lost(self, lost: bool) -> None:
        """Arduino から行が来ない状態にする・戻す（`POST /api/fake` の `io_lost`）。"""
        self._io_lost = bool(lost)
        if lost:
            self._pending = None
            self._steady = None
            self._steady_until_ms = None

    # --- HardwareBase -------------------------------------------------------------------------

    async def read_ceiling(self) -> CeilingReading | None:
        """差し込まれた測定値を 1 回返す。無いなら `None`（呼び出し側が保持する）。"""
        if self._io_lost:
            return None
        if self._pending is not None:
            status, distance_mm = self._pending.status, self._pending.distance_mm
            self._pending = None
        elif self._steady is not None:
            if self._steady_until_ms is not None and self._clock() > self._steady_until_ms:
                return None  # 期限切れ（与え続ける側が止まった）。呼び出し側が最後の読み値を古く見る
            status, distance_mm = self._steady
        else:
            return None
        reading = CeilingReading(status=status, distance_mm=distance_mm, at_ms=self._clock())
        self.ceiling_history.append(reading)
        return reading

    async def set_pitch(self, angle_deg: float) -> None:
        self.pitch_deg = float(angle_deg)
        self.pitch_history.append(self.pitch_deg)

    async def drive_yaw(self, steps_per_s: float, direction: str) -> None:
        self._integrate_yaw()
        self._yaw_hsps = float(steps_per_s) * (1.0 if direction == "left" else -1.0)
        self.yaw_steps_per_s = float(steps_per_s)
        self.yaw_direction = direction
        self.yaw_running = True
        self.yaw_history.append((self.yaw_steps_per_s, direction))

    async def stop_yaw(self) -> None:
        self._integrate_yaw()
        self._yaw_hsps = 0.0
        self.yaw_running = False
        self.yaw_steps_per_s = 0.0
        self.yaw_direction = None
        self.yaw_history.append(None)

    async def set_power_mode(self, mode: str, pitch_deg: float) -> None:
        if mode not in POWER_MODES:
            raise ValueError("知らない省電力の段階: %r" % (mode,))
        self.power_mode = mode
        self.power_pitch_deg = float(pitch_deg)
        self.power_history.append((mode, self.power_pitch_deg))

    async def close(self) -> None:
        self.closed = True
