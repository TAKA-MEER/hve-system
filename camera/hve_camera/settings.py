"""設定の検証・読み込み・保存。

[DetailedDesign-protocol.md](../../docs/plan/detailed/DetailedDesign-protocol.md) §4。
画面の設定画面と設定 API が使う。検証の規則:

- 4 項目（`lift_up`・`lift_down`・`pitch`・`yaw`）すべてが揃う
- `min ≦ init ≦ max`
- `lift_*` は 0〜`LIFT_SPEED_ABS_MAX_MM_S`（255）[mm/s] の整数・`pitch` / `yaw` は 0 超〜`axis_speed_abs_max_dps`
- `motor_max_pct`（`PUT` では必須。10〜100 の整数。真偽値は不可。spec
  [Spec-ui.md](../../docs/plan/spec/Spec-ui.md) §2.1）
- `ceiling_standalone`（**無くてもよい**。あれば真偽値。単体の操作でも天井で止めるか。spec §2.2。
  無いのは `WP-CAM-11` より前の呼び出し・昇降部が対応していないとき。昇降部は無ければ今の値を保つ）
- `ceiling_margin_mm`（**無くてもよい**。あれば `CEILING_MARGIN_MM_MIN`〜`CEILING_MARGIN_MM_MAX` の整数。
  天井の閾値。spec §2.3。無いときの扱いは `ceiling_standalone` と同じ）

**ピッチ・ヨーはここで保存、昇降は昇降部へ中継する**（v2）。
そのため読み書きは軸を絞れる（`axes`）。`PUT` の検証は 4 軸＋`motor_max_pct` のまま。
`motor_max_pct` の持ち主は昇降部なので、自分の保存（`axes=OWN_AXES`）には含めない。
保存は**一時ファイルに書いてから置き換える。**書き込み途中の電源断で壊れたファイルを
読ませないため（[DetailedDesign-protocol.md](../../docs/plan/detailed/DetailedDesign-protocol.md) §3）。
"""

from __future__ import annotations

import copy
import json
import os
import tempfile
from pathlib import Path
from typing import Any, Mapping

from hve_camera.params import load_params

#: 速度を設定できる軸。protocol §3。
_SPEED_AXES = ("lift_up", "lift_down", "pitch", "yaw")

#: 1 つの軸が持つ値。
_SPEED_FIELDS = ("min", "max", "init")

#: 昇降の速さの絶対範囲の上限 [mm/s]。protocol §3。names §5 `LIFT_SPEED_ABS_MAX_MM_S`。
_LIFT_SPEED_ABS_MAX_MM_S = 255

#: 0 を含める（0 以上でよい）軸。昇降の 2 軸（目標の速さ [mm/s] の整数）。
_LIFT_SPEED_AXES = ("lift_up", "lift_down")

#: 0 以下の速度はだめ（protocol §3「`pitch` / `yaw` は 0 超」）軸。
_POSITIVE_ONLY_AXES = ("pitch", "yaw")

#: ファイルが無い・壊れているときの既定値。protocol §3 の例の値。**仮**（names §5）。
_DEFAULT_SETTINGS: dict[str, dict[str, float]] = {
    "lift_up": {"min": 10, "max": 200, "init": 100},
    "lift_down": {"min": 10, "max": 200, "init": 100},
    "pitch": {"min": 1, "max": 30, "init": 10},
    "yaw": {"min": 1, "max": 30, "init": 10},
}


#: 自分で保存する軸（ピッチ・ヨー）。昇降の 2 軸は昇降部へ中継する（protocol §4）。
OWN_AXES = ("pitch", "yaw")

#: 昇降部へ中継する軸（昇降の 2 軸）。
LIFT_AXES = ("lift_up", "lift_down")

#: モータへの出力の上限 [%] の項目名（protocol §3・spec Spec-ui §2.1）。
MOTOR_MAX_PCT_KEY = "motor_max_pct"

#: モータへの出力の上限の既定値 [%]（spec §2.1）。
MOTOR_MAX_PCT_DEFAULT = 50

#: モータへの出力の上限の下限 [%]・上限 [%]（spec §2.1。上限は昇降部の `LIFT_DUTY_ABS_MAX_PCT`）。
MOTOR_MAX_PCT_MIN = 10
MOTOR_MAX_PCT_MAX = 100

#: 単体の操作でも天井で止めるか（真偽値）の項目名（protocol §3。spec Spec-ui §2.2）。
CEILING_STANDALONE_KEY = "ceiling_standalone"

#: 天井の閾値 [mm] の項目名・既定値・範囲（protocol §3。spec Spec-ui §2.3。整数のみ）。
CEILING_MARGIN_MM_KEY = "ceiling_margin_mm"
CEILING_MARGIN_MM_DEFAULT = 500
CEILING_MARGIN_MM_MIN = 150
CEILING_MARGIN_MM_MAX = 3000

#: 下端でのカメラの高さ [mm] の項目名・既定値・範囲（[-ui-th.md](../../docs/plan/detailed/DetailedDesign-ui-th.md) §4。
#: 判定には使わない（表示だけ）。昇降部の設定。整数のみ。
CAMERA_BASE_MM_KEY = "camera_base_mm"
CAMERA_BASE_MM_DEFAULT = 2455
CAMERA_BASE_MM_MIN = 0
CAMERA_BASE_MM_MAX = 5000

#: 上端でのカメラの高さ [mm] の項目名・既定値・範囲（床から。0〜6000 の整数。昇降部の設定）。
#: camera_base_mm と合わせて、差は 100 mm 以上（protocol §3）。
CAMERA_TOP_MM_KEY = "camera_top_mm"
CAMERA_TOP_MM_DEFAULT = 3300
CAMERA_TOP_MM_MIN = 0
CAMERA_TOP_MM_MAX = 6000
CAMERA_TOP_DIFF_MIN_MM = 100

#: ヨーの白線のしきい値の設定の項目名・既定値・範囲（[-yaw-home.md](../../docs/plan/detailed/DetailedDesign-yaw-home.md) §8）。
YAW_LINE_KEY = "yaw_line"
YAW_LINE_DEFAULT = {"on_raw": 600, "off_raw": 400}
YAW_LINE_MIN = 0
YAW_LINE_MAX = 1023


def validate_settings(
    data: Any,
    params: Mapping[str, Any] | None = None,
    *,
    axes: tuple = _SPEED_AXES,
) -> list[str]:
    """設定の検証。**通らなかった理由の一覧**を返す（空のリスト = 問題なし）。

    `axes` を絞るとその軸だけを見る（自分の 2 軸の保存用）。`PUT` の検証は 4 軸＋`motor_max_pct` のまま。
    `motor_max_pct` は自分の保存（`axes=OWN_AXES`）のときだけ見ない（持ち主は昇降部）。
    """
    if params is None:
        params = load_params()
    if not isinstance(data, dict):
        return [f"設定はオブジェクトでない（{type(data).__name__}）"]

    errors: list[str] = []
    for axis in axes:
        entry = data.get(axis)
        if not isinstance(entry, dict):
            errors.append(f"{axis}: min/max/init のオブジェクトが無い")
            continue

        values: dict[str, float] = {}
        for field in _SPEED_FIELDS:
            if field not in entry:
                errors.append(f"{axis}.{field}: 無い")
            elif not _is_number(entry[field]):
                errors.append(f"{axis}.{field}: 数値でない")
            else:
                values[field] = float(entry[field])
        if len(values) != len(_SPEED_FIELDS):
            continue

        _check_order(axis, values, errors)
        _check_range(axis, values, params, errors)

    if set(axes) != set(OWN_AXES):
        _check_motor_max_pct(data, errors)
        _check_ceiling_standalone(data, errors)
        _check_ceiling_margin_mm(data, errors)
        _check_camera_base_mm(data, errors)
        _check_camera_top_mm(data, errors)

    return errors


def load_settings(
    path: str | os.PathLike[str] | None = None,
    params: Mapping[str, Any] | None = None,
    *,
    axes: tuple = _SPEED_AXES,
) -> tuple[dict[str, dict[str, float]], bool]:
    """設定を読み込んで `(設定, 既定値で動いているか)` を返す。

    ファイルが無い・壊れている・検証を通らないときは、既定値と「既定値で動いている」印。
    `axes` を絞るとその軸だけを返す（旧版の 4 軸ファイルが残っていても絞った分だけ）。
    """
    if params is None:
        params = load_params()
    target = _target_path(path, params)

    try:
        with target.open(encoding="utf-8") as fp:
            data = json.load(fp)
    except (OSError, ValueError):  # ValueError に JSON の読み違い（json.JSONDecodeError）も入る
        return _default_settings(axes), True

    if validate_settings(data, params, axes=axes):
        return _default_settings(axes), True
    return {axis: data[axis] for axis in axes}, False


def save_settings(
    data: Any,
    path: str | os.PathLike[str] | None = None,
    params: Mapping[str, Any] | None = None,
    *,
    axes: tuple = _SPEED_AXES,
) -> None:
    """検証を通る設定だけを原子的に保存する。通らないものは**保存しない**。

    一時ファイルに書いてから `os.replace` で置き換える。途中で失敗しても元のファイルは残る。
    通らない設定は `ValueError`（メッセージに理由の一覧）。
    `axes` を絞るとその軸だけを検証・保存する（自分の 2 軸用）。
    """
    if params is None:
        params = load_params()
    errors = validate_settings(data, params, axes=axes)
    if errors:
        raise ValueError("; ".join(errors))

    target = _target_path(path, params)
    target.parent.mkdir(parents=True, exist_ok=True)
    body: dict[str, Any] = {axis: data[axis] for axis in axes}
    # 速度の保存でしきい値を消さない（同じファイルで互いに消さない。yaw-home §8）
    existing = _read_existing(target)
    if existing is not None and YAW_LINE_KEY in existing:
        body[YAW_LINE_KEY] = existing[YAW_LINE_KEY]
    payload = json.dumps(body, ensure_ascii=False, indent=2) + "\n"

    fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fp:
            fp.write(payload)
            fp.flush()
            os.fsync(fp.fileno())
        os.replace(tmp_name, target)
    except BaseException:
        _unlink_quietly(tmp_name)
        raise


def validate_yaw_line(data: Any) -> list[str]:
    """ヨーの白線のしきい値（`{"on_raw":…, "off_raw":…}`）の検証。**通らなかった理由の一覧**を返す。"""
    if not isinstance(data, dict):
        return [f"設定はオブジェクトでない（{type(data).__name__}）"]
    errors: list[str] = []
    values: dict[str, int] = {}
    for field in ("on_raw", "off_raw"):
        if field not in data:
            errors.append(f"{field}: 無い")
        elif isinstance(data[field], bool) or not isinstance(data[field], int):
            errors.append(f"{field}: 整数でない")
        else:
            values[field] = int(data[field])
            if not YAW_LINE_MIN <= values[field] <= YAW_LINE_MAX:
                errors.append(f"{field}: {YAW_LINE_MIN}〜{YAW_LINE_MAX} の整数にしてください")
    if len(values) == 2 and values["on_raw"] == values["off_raw"]:
        errors.append("on_raw と off_raw は同じ値ではだめ")
    return errors


def load_yaw_line(
    path: str | os.PathLike[str] | None = None,
    params: Mapping[str, Any] | None = None,
) -> tuple[dict[str, int], bool]:
    """しきい値を読みて `(値, 既定値で動いているか)` を返す。無い・壊れている・通らないときは既定。"""
    if params is None:
        params = load_params()
    try:
        target = _target_path(path, params)
    except KeyError:
        return dict(YAW_LINE_DEFAULT), True
    try:
        with target.open(encoding="utf-8") as fp:
            data = json.load(fp)
    except (OSError, ValueError):
        return dict(YAW_LINE_DEFAULT), True
    if not isinstance(data, dict) or validate_yaw_line(data.get(YAW_LINE_KEY)):
        return dict(YAW_LINE_DEFAULT), True
    entry = data[YAW_LINE_KEY]
    return {"on_raw": int(entry["on_raw"]), "off_raw": int(entry["off_raw"])}, False


def save_yaw_line(
    data: Any,
    path: str | os.PathLike[str] | None = None,
    params: Mapping[str, Any] | None = None,
) -> None:
    """しきい値だけを原子的に保存する。通らないものは**保存しない**（`ValueError`）。速度の設定は消さない。"""
    if params is None:
        params = load_params()
    errors = validate_yaw_line(data)
    if errors:
        raise ValueError("; ".join(errors))
    target = _target_path(path, params)
    target.parent.mkdir(parents=True, exist_ok=True)
    body: dict[str, Any] = {}
    existing = _read_existing(target)
    if existing is not None:
        for axis in _SPEED_AXES:
            if axis in existing:
                body[axis] = existing[axis]
    body[YAW_LINE_KEY] = {"on_raw": int(data["on_raw"]), "off_raw": int(data["off_raw"])}
    payload = json.dumps(body, ensure_ascii=False, indent=2) + "\n"
    fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fp:
            fp.write(payload)
            fp.flush()
            os.fsync(fp.fileno())
        os.replace(tmp_name, target)
    except BaseException:
        _unlink_quietly(tmp_name)
        raise


def _read_existing(target: Path) -> dict[str, Any] | None:
    """既存の保存ファイルの辞書（読めなければ `None`）。互いに消さないための読み戻し用。"""
    try:
        with target.open(encoding="utf-8") as fp:
            data = json.load(fp)
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _default_settings(axes: tuple = _SPEED_AXES) -> dict[str, dict[str, float]]:
    """既定値のコピーを返す（戻った辞書を書き換えても `_DEFAULT_SETTINGS` を壊さない）。"""
    return {axis: copy.deepcopy(_DEFAULT_SETTINGS[axis]) for axis in axes}


def _target_path(
    path: str | os.PathLike[str] | None,
    params: Mapping[str, Any],
) -> Path:
    """保存先。引数を優先し、無ければ `settings_path` を使う。試験は一時ディレクトリを渡す。"""
    raw = path if path is not None else params["settings_path"]
    return Path(raw).expanduser()


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _check_order(axis: str, values: Mapping[str, float], errors: list[str]) -> None:
    if values["min"] > values["init"]:
        errors.append(f"{axis}: min が init より大きい")
    if values["init"] > values["max"]:
        errors.append(f"{axis}: init が max より大きい")


def _check_range(
    axis: str,
    values: Mapping[str, float],
    params: Mapping[str, Any],
    errors: list[str],
) -> None:
    if axis in _LIFT_SPEED_AXES:
        high = float(_LIFT_SPEED_ABS_MAX_MM_S)
        low_inclusive = True
    elif axis in _POSITIVE_ONLY_AXES:
        high = float(params["axis_speed_abs_max_dps"])
        low_inclusive = False
    else:  # _SPEED_AXES を増やしたときにここを直すよう、黙って通さない
        raise ValueError(f"速度の規則が無い軸: {axis}")

    for field in _SPEED_FIELDS:
        value = values[field]
        if (value < 0) or (value == 0 and not low_inclusive):
            errors.append(f"{axis}.{field}: 下限を満たさない（{value:g}）")
        if value > high:
            errors.append(f"{axis}.{field}: {high:g} より大きい（{value:g}）")
        if axis in _LIFT_SPEED_AXES and value != int(value):
            errors.append(f"{axis}.{field}: 整数でない（{value:g}）")


def _check_motor_max_pct(data: Mapping[str, Any], errors: list[str]) -> None:
    """`motor_max_pct`（10〜100 の整数。真偽値は不可。`PUT` では必須）を見る。"""
    value = data.get(MOTOR_MAX_PCT_KEY)
    if value is None:
        errors.append(f"{MOTOR_MAX_PCT_KEY}: 無い")
        return
    if isinstance(value, bool) or not isinstance(value, int):
        errors.append(f"{MOTOR_MAX_PCT_KEY}: 整数でない")
        return
    if not MOTOR_MAX_PCT_MIN <= value <= MOTOR_MAX_PCT_MAX:
        errors.append(
            f"{MOTOR_MAX_PCT_KEY}: {MOTOR_MAX_PCT_MIN}〜{MOTOR_MAX_PCT_MAX} の整数にしてください"
        )


def _check_ceiling_standalone(data: Mapping[str, Any], errors: list[str]) -> None:
    """`ceiling_standalone`（真偽値。**無くてもよい**）を見る。0・1・"yes" などは通さない。"""
    if CEILING_STANDALONE_KEY not in data:
        return
    if not isinstance(data[CEILING_STANDALONE_KEY], bool):
        errors.append(f"{CEILING_STANDALONE_KEY}: 真偽値にしてください")


def _check_ceiling_margin_mm(data: Mapping[str, Any], errors: list[str]) -> None:
    """`ceiling_margin_mm`（150〜3000 の整数。**無くてもよい**）を見る。真偽値・小数・文字列は通さない。"""
    if CEILING_MARGIN_MM_KEY not in data:
        return
    value = data[CEILING_MARGIN_MM_KEY]
    if isinstance(value, bool) or not isinstance(value, int):
        errors.append(f"{CEILING_MARGIN_MM_KEY}: 整数にしてください")
        return
    if not CEILING_MARGIN_MM_MIN <= value <= CEILING_MARGIN_MM_MAX:
        errors.append(
            f"{CEILING_MARGIN_MM_KEY}: {CEILING_MARGIN_MM_MIN}〜{CEILING_MARGIN_MM_MAX} mm の整数にしてください"
        )


def _check_camera_base_mm(data: Mapping[str, Any], errors: list[str]) -> None:
    """`camera_base_mm`（0〜5000 の整数。**無くてもよい**）を見る。真偽値・小数・文字列は通さない。"""
    if CAMERA_BASE_MM_KEY not in data:
        return
    value = data[CAMERA_BASE_MM_KEY]
    if isinstance(value, bool) or not isinstance(value, int):
        errors.append(f"{CAMERA_BASE_MM_KEY}: 整数にしてください")
        return
    if not CAMERA_BASE_MM_MIN <= value <= CAMERA_BASE_MM_MAX:
        errors.append(
            f"{CAMERA_BASE_MM_KEY}: {CAMERA_BASE_MM_MIN}〜{CAMERA_BASE_MM_MAX} mm の整数にしてください"
        )


def _check_camera_top_mm(data: Mapping[str, Any], errors: list[str]) -> None:
    """`camera_top_mm`（0〜6000 の整数。**無くてもよい**）を見る。真偽値・小数・文字列は通さない。

    差（上端 − 下端）は、本文に両方の高さがあるときだけ 100 mm 以上を見る。
    片方だけなら昇降部の返事に従う（詳細設計 ui-th §4）ため、ここでは突き合わせない。
    """
    if CAMERA_TOP_MM_KEY not in data:
        return
    value = data[CAMERA_TOP_MM_KEY]
    if isinstance(value, bool) or not isinstance(value, int):
        errors.append(f"{CAMERA_TOP_MM_KEY}: 整数にしてください")
        return
    if not CAMERA_TOP_MM_MIN <= value <= CAMERA_TOP_MM_MAX:
        errors.append(
            f"{CAMERA_TOP_MM_KEY}: {CAMERA_TOP_MM_MIN}〜{CAMERA_TOP_MM_MAX} mm の整数にしてください"
        )
        return
    if CAMERA_BASE_MM_KEY not in data:
        return
    base = data[CAMERA_BASE_MM_KEY]
    if isinstance(base, bool) or not isinstance(base, int):
        return  # 下端の側の誤りはそちらで出す
    if not CAMERA_BASE_MM_MIN <= base <= CAMERA_BASE_MM_MAX:
        return
    if value - base < CAMERA_TOP_DIFF_MIN_MM:
        errors.append(
            f"{CAMERA_TOP_MM_KEY}: 下端から {CAMERA_TOP_DIFF_MIN_MM} mm 以上にしてください"
        )


def _unlink_quietly(name: str | os.PathLike[str]) -> None:
    try:
        os.unlink(name)
    except OSError:
        pass
