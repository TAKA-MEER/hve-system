"""ハードウェアの抽象（[DetailedDesign.md](../../../docs/plan/detailed/DetailedDesign.md) §4.2）。

ここで扱うのは 3 つだけ。

- **ピッチのサーボ**（SG90）: 角度を出すだけ。目標角への計算は `axes.py` 側の仕事
- **ヨーのステッピング**（28BYJ-48/ULN2003）: 1 秒あたりの半ステップ数と向きで回す・止める
- **天井の距離計**（SRF02・I2C）: 距離を 1 回測って `CeilingReading` で返す

**判定はここに持たせない。**天井の許可は `ceiling.py`、上下端は昇降部側
（spec [Spec-safety.md](../../../docs/plan/spec/Spec-safety.md) §2・`DD-4`）がやる。
中層の `control.py` がこの抽象だけを触れば、偽物と実物で同じ経路を通る（`DD-2`）。

**`read_ceiling()` は「1 回測る」ことしかしない。**新しい測定が無いときは `None` を返す。
中身の `control.py` が最後の読み値を保持し、`ceiling_stale_ms` を超えたら古いまま扱う
（[DetailedDesign.md](../../../docs/plan/detailed/DetailedDesign.md) §3）。
"""

from __future__ import annotations

from abc import ABC, abstractmethod

from hve_camera.ceiling import CeilingReading


#: 外し忘れの省電力の段階（[-power.md](../../../docs/plan/detailed/DetailedDesign-power.md) §1）。
POWER_ACTIVE = "active"
POWER_SETTLING = "settling"
POWER_SAVING = "saving"
POWER_MODES = (POWER_ACTIVE, POWER_SETTLING, POWER_SAVING)


class PowerBase(ABC):
    """機体の無線と電源断の口（実物は `power_hw.py`、偽物は `fake_power.py`）。"""

    @abstractmethod
    def wlan_up(self) -> bool:
        """機体の無線（`wlan0`）が AP につながっているか。読めなければ偽。"""

    @abstractmethod
    def poweroff(self) -> None:
        """カメラモジュールの電源を切る。**偽物は呼んでも何も切らない。**"""


class HardwareBase(ABC):
    """ピッチ・ヨー・天井の読み値を外へ出す口。"""

    @abstractmethod
    async def read_ceiling(self) -> CeilingReading | None:
        """天井の距離を 1 回測って返す。

        `MEASURED` なら距離を入れる。I2C で読めなかったときは `READ_ERROR`。
        **新しい測定が無いときは `None`**（呼び出し側が最後の読み値を保持する）。
        """

    @abstractmethod
    async def set_pitch(self, angle_deg: float) -> None:
        """ピッチのサーボへ角度を出す。"""

    @abstractmethod
    async def drive_yaw(self, steps_per_s: float, direction: str) -> None:
        """ヨーを 1 秒あたりの半ステップ数（`yaw_step_rate` の戻り値）と向きで回す。"""

    @abstractmethod
    async def stop_yaw(self) -> None:
        """ヨーを止める。**止めている間はコイルの電流を切る**（spec [Spec-safety.md](../../../docs/plan/spec/Spec-safety.md) §2）"""

    @abstractmethod
    async def set_power_mode(self, mode: str, pitch_deg: float) -> None:
        """外し忘れの省電力の段階を切り替える（`POWER_ACTIVE`・`POWER_SETTLING`・`POWER_SAVING`）。

        - `POWER_ACTIVE`: ふつう。ピッチは軸の目標角（`set_pitch` で置いた値）で送る
        - `POWER_SETTLING`: ピッチを `pitch_deg`（倒れてもよい角度）へ動かす。軸の目標角は書き換えない
        - `POWER_SAVING`: ピッチの力を抜き、ヨーを止める（UART では `M` の代わりに `R` を送る）
        """

    def yaw_hs_total(self) -> int | None:
        """ヨーの半ステップの累計（UNO の `Y` 行。符号つき。**正は `drive_yaw` の `left`**）。まだ 1 行も来ていない・再起動の直後は `None`。"""
        return None

    def yaw_line(self) -> bool | None:
        """いまの白線の状態（`True`＝白）。白線を読めない（古い `Y` 行・まだ 1 行も来ていない）ときは `None`。"""
        return None

    def yaw_line_raw(self) -> int | None:
        """いまの A0 の生の値（0〜1023）。読めないときは `None`。"""
        return None

    def take_yaw_line_edges(self) -> list:
        """積んだ白線の端 `[(wl, yaw_hs, epoch)]` を取り出して空にする。**`wl` は変わったあとの状態。**"""
        return []

    def set_yaw_line_thresholds(self, on_raw: int, off_raw: int) -> None:
        """ヨーの白線のしきい値（`on_raw`・`off_raw`）を UNO へ渡す。既定は覚えるだけ（実物は送る）。"""
        return None

    def yaw_epoch(self) -> int:
        """UNO の再起動（`B` 行）を受けた回数。**変わったら累計の数え始めが変わった**（ヨーの原点を捨てる）。"""
        return 0

    def get_power_mode(self) -> str:
        """いまの省電力の段階（`POWER_ACTIVE`・`POWER_SETTLING`・`POWER_SAVING`）。片寄せの「向きが分からない」検知に使う。"""
        return POWER_ACTIVE

    async def close(self) -> None:
        """ハードウェアを片付ける。当面は何もしない（実物は `WP-CAM-03`）。"""
