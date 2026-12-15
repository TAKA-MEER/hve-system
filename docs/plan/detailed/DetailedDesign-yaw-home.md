# ヨーの原点取り（2026-12-01）

spec [Spec-ui.md](../spec/Spec-ui.md) §1.4（原点取り・自動で原点を取る・探している途中の操作・見つからないとき・視点リセット・通るたびに直す・省電力の間）と
[Spec-power.md](../spec/Spec-power.md) §1 を実装できる形に落とす。作業パケットは [-packets.md](DetailedDesign-packets.md) 段階 18（`WP-IO-05`・`WP-CAM-19`・`WP-UI-07`）。

## 0. 結論

| 所 | 形 |
| --- | --- |
| センサ | ホワイトラインセンサ（アナログ）を **UNO の A0** につなぐ（[-hardware.md](DetailedDesign-hardware.md) §2.2） |
| 白線かの判定 | **UNO がヒステリシス付きのしきい値で判定する**（§1）。しきい値は仮で、実機で A0 の生の値を見て決める |
| 端の位置 | **UNO が、白線に入った・出た瞬間のヨーの半ステップの累計を `W` 行ですぐ送る**（§2）。`Y` 行の周期（約 70 ms）で見ると、10 deg/s で 0.7° 粗くなるため |
| 原点の計算 | `hve_camera` が、入った累計と出た累計の**中間**に `yaw_home_offset_deg` を足した所を 0° にする（§3） |
| 探す | `hve_camera` が、向きが分からない間、**画面・ss のヨーが回していなければ**、`yaw_home_dps` で一方向に回す（§4）。見つけたらそこで止める |
| 通るたびに直す | 原点を取ったあとも、入って出た組が来るたびに原点を置き直す（§3）。幅が範囲の外なら捨てる（白線の上で引き返したときを含む） |

## 1. UNO の判定（`YawLine`。`io_core`）

| 項目 | 形 |
| --- | --- |
| 読み方 | `loop()` のたびに `analogRead(YAW_LINE_PIN)`（0〜1023）。読むたびに `YawLine::update(raw, yaw_hs)` |
| 白さ | `YAW_LINE_WHITE_HIGH` が真なら `raw`、偽なら `1023 − raw` を「白さ」とする（センサの向きで逆になるため） |
| ヒステリシス | 白でない状態で、白さが `YAW_LINE_ON_RAW` 以上になったら白。白の状態で、白さが `YAW_LINE_OFF_RAW` 以下になったら白でない。間の値では変えない |
| 端 | 状態が変わった呼び出しで、`update` は「端あり」を返し、そのときの `yaw_hs`（呼び出し側が渡す累計）を覚える。`main.cpp` はすぐ `W` 行を送る |
| 起動直後 | 最初の 1 回の `update` で今の状態を決め、**端にはしない**（起動時に白線の上にいたときの偽の端を出さない） |
| `R` 行で止めている間 | 判定は続ける（止まっているので端は出ない。手で回されたら出る。`hve_camera` は省電力の間は使わない） |

累計は Timer2 の割り込みで増えるので、`yaw_hs_total()` は今までどおり割り込みを止めて読む。`loop()` の 1 周（I2C を含め数 ms）の遅れは、10 deg/s で 0.1° 未満。

## 2. UART の行（[-protocol.md](DetailedDesign-protocol.md) §5）

| 行 | 形 | 意味 |
| --- | --- | --- |
| `Y`（拡張） | `Y <uno_ms> <yaw_hs> <wl> <raw>` | `wl`: いまの白線の状態（`1`＝白・`0`＝白でない）。`raw`: いまの A0 の生の値（0〜1023。しきい値を実機で決めるため）。最長 `Y 4294967295 -2147483648 1 1023` で 31 文字（`IO_LINE_MAX` 32 に収まる） |
| **`W`**（新） | `W <uno_ms> <wl> <yaw_hs>` | **白線の端。**`wl` は変わったあとの状態（`1`＝入った・`0`＝出た）、`yaw_hs` は変わった瞬間の累計。端のたびに 1 行 |

**互換**: `hve_camera` は 3 つの欄の `Y`（古い UNO）も読み、そのときは白線を「読めない」として原点を探さない（`yaw_home` が `NO_SENSOR`）。古い `hve_camera` は 5 欄の `Y` と `W` を捨てる（`Y` の欄の数で読まないため、**向きも読めなくなる**）。→ **`WP-IO-05` と `WP-CAM-19` は揃えて実機に入れる。**

**`W` を取りこぼしたとき**: UART は順番を保つので、ある端の `W` はそれより後の `Y` より先に届く。`hve_camera` は `W` から追った状態と `Y` の `wl` が食い違ったら、端を取りこぼしたとみなして入った端の記録を捨て、`Y` の `wl` に合わせる。

## 3. 原点の計算（`hve_camera`。`camera/hve_camera/yaw_home.py`）

| 項目 | 形 |
| --- | --- |
| 組 | 入った端（`wl=1`）の累計 `a` を覚え、次の出た端（`wl=0`）の累計 `b` で組にする。入った端の記録が無い出た端（探し始めに白線の上にいた・取りこぼした）は捨てる |
| 幅の確かめ | 幅 `\|b − a\|` を角度に直し、`yaw_home_width_min_deg` 以上 `yaw_home_width_max_deg` 以下なら使う。外なら捨てる（白線の上で引き返すと幅はほぼ 0 になるので、ここで捨てる） |
| 原点 | 中間 `c = (a + b) / 2`。原点の累計 ＝ `c − yaw_home_offset_deg × yaw_steps_per_rev ÷ 360 × YAW_SIGN`（`yaw_home_offset_deg` は白線の中間の向き。機体の前から測り、正が左。既定 0） |
| 置き方 | `YawTracker.set_origin_hs(…, epoch)` で置く。端の `yaw_hs` と同じ UNO の起動（`yaw_epoch`）のものだけ使う |
| 通るたびに直す | 原点を取ったあとも同じ規則で組を作り、置き直す。**置き直した量**（前の原点で数えた中間の向き − `yaw_home_offset_deg` を -180〜180 に収めたもの）を `yaw_home_shift_deg` として `state` に出し、ログに書く（脱調でどれだけずれたかを実機で見るため） |
| 向きによる差 | ヒステリシス・ギアの遊びで、右回りと左回りで中間が少しずれる（受け入れる）。ログに回った向きを書く。実機で大きければ向きごとの補正を足す（あとで） |

## 4. 探す（`YawHome` の状態）

`hve_camera` の制御の周期（`Control.step`）ごとに判定する。ヨーの指令の優先は **画面の押している軸 → ss の `aim` → 原点探し → 止める**（`control.py` の `_step_axes`）。

| 状態（`state.yaw_home`） | 入るとき | ヨー |
| --- | --- | --- |
| `DONE` | 原点を置いた | 探さない |
| `SEARCHING` | 向きが分からない（起動・UNO の再起動〈`yaw_epoch` が変わる〉・取り直し）かつ下の止める条件が無い。`PAUSED` から `yaw_home_resume_ms` 経った | `yaw_home_dps` で `yaw_home_sign` の向き（+1＝左）に回す |
| `PAUSED` | 探している間に、画面がヨーを押した・ss の `aim` がヨーを回した。**または**省電力（`power` が `SAVE`）・Arduino から行が来ない（`io` が `lost`） | 探さない（操作の指令はそのまま通る）。止める条件が全部消えてから `yaw_home_resume_ms` 経ったら `SEARCHING` |
| `FAILED` | `SEARCHING` で回した量（その回の `SEARCHING` に入ってからの累計の動き）が `yaw_home_max_travel_deg` を超えた | 止める。**自分では探し直さない**。取り直しで `SEARCHING` |
| `NO_SENSOR` | `Y` 行に `wl` が無い（古い UNO） | 探さない。新しい形の `Y` が来たら `SEARCHING` |

| 項目 | 形 |
| --- | --- |
| 見つけた | `SEARCHING` の間に §3 の組ができたら原点を置き、`DONE` にしてヨーを止める（原点へは戻らない。spec） |
| 操作の間に通った | `PAUSED` の間（人・ss が回している）に組ができても原点を置き、`DONE` にする（§3 の「通るたびに直す」と同じ規則） |
| 取り直し | 画面の WS の **`{"t":"yaw_rehome"}`**（**2026-12-05 から画面は送らず、「視点リセット」`view_reset` に置き換えた**。[-ui-th.md](DetailedDesign-ui-th.md) §3。受け付けは残す）。原点を捨て（`yaw_zeroed: false`・`yaw_deg: null`）、`FAILED` も解いて `SEARCHING` から始める。`touch()`・`mark_motion`・ss が持ち主なら `PREEMPTED`（今の `yaw_zero` と同じ扱い）。**`/ws/module` からは受けない** |
| 偽物の裏口 | `POST /api/fake` の `yaw_zero: true` は残す（fk-system のシミュレーションが使う。[DetailedDesign.md](DetailedDesign.md) §4.8）。いまの向きを 0° にして `DONE` にする |
| 画面の WS の `yaw_zero` | **受けない**（画面のボタンは無くした）。古い画面が送っても、知らない種類として捨てる |
| 操作に数えない | 原点探しの指令では `touch()` を呼ばない。**`mark_motion` は呼ぶ**（向きが動いている間の静止画を ss が捨てられるように。`X-Still-Ms`） |
| ss の `aim` | 向きが分からない間の `yaw_deg` は今までどおり `YAW_UNKNOWN`。ピッチだけの `aim` は探すのを止めない |

## 5. 偽物のモード（`fake_hw.py`）

偽の UNO に白線を持たせる: 累計 `FAKE_YAW_LINE_CENTER_HS`（起動から左へ 60° 相当）を中心に幅 `FAKE_YAW_LINE_WIDTH_HS`（15° 相当）。累計を `yaw_steps_per_rev` で一周させた位置で判定し、`_integrate_yaw` で入った・出た瞬間の累計（線形に補間した境目の値）を端として積む。`reboot_uno()` で積んだ端を捨てる。ヒステリシスは持たない。偽物で起動すると、自分で回って原点を取る。

## 6. 名前（[-names.md](DetailedDesign-names.md)）

| 名前 | 置き場 | 値 | 出どころ |
| --- | --- | --- | --- |
| `YAW_LINE_PIN` | `cam_io/src/config.h` | A0 | ユーザー（2026-12-01） |
| `YAW_LINE_WHITE_HIGH` | `config.h` | `true` | **仮**（白で値が上がるか。実機で `Y` の `raw` を見て決める） |
| `YAW_LINE_ON_RAW` / `YAW_LINE_OFF_RAW` | `config.h` | 600 / 400 | **仮**（`L` 行を受けるまでの白さのしきい値。§8） |
| `YawLine::configure` / `YawLine::configure_raw(on_raw, off_raw)` / `parse_l_line` | `io_core` | — | §8。**`L` の生の値から向き・白さのしきい値への換算は `configure_raw`（ホスト試験で縛る）。`main.cpp` は呼ぶだけ**（2026-12-02 `WP-IO-06` の指摘） |
| `yaw_line_send_period_ms` | `params.toml` | 1000 | §8（`L` を送る周期） |
| `yaw_line`（設定）・`on_raw`・`off_raw` / `GET`・`PUT /api/yaw_line` | `settings_path`・`app.py` | 600 / 400 | §8 |
| `hw.set_yaw_line_thresholds(on_raw, off_raw)` | `hw/base.py` | — | §8（`uno_hw` は送る値を置き換えて次の周期で送る・偽物は判定に使わず覚えるだけ） |
| `YawLine`（`update`・`white()`・`edge_hs()`） | `io_core/yaw_line.{h,cpp}` | — | §1。しきい値は `main.cpp` が `config.h` の値をコンストラクタで渡す（`WP-IO-05`） |
| `format_w_line` | `io_codec.h` | — | §2 |
| `yaw_home_dps` | `params.toml` | 10 | **仮**（探す速さ。設定のヨーの初期値の既定と同じ） |
| `yaw_home_sign` | `params.toml` | 1 | **仮**（探す向き。+1＝左） |
| `yaw_home_offset_deg` | `params.toml` | 0 | spec（中間＝機体の前。取り付けのずれを直すとき実機で決める） |
| `yaw_home_width_min_deg` / `yaw_home_width_max_deg` | `params.toml` | 2 / 60 | **仮**（白線の幅として受け付ける範囲。実機） |
| `yaw_home_max_travel_deg` | `params.toml` | 420 | **仮**（1 周より少し多く。spec） |
| `yaw_home_resume_ms` | `params.toml` | 1000 | **仮**（操作・省電力・途切れが終わってから探し直すまで） |
| `YawHome` | `camera/hve_camera/yaw_home.py` | — | §3・§4 |
| `yaw_home` / `yaw_home_shift_deg` | `state`（画面・`/ws/module`） | `DONE`・`SEARCHING`・`PAUSED`・`FAILED`・`NO_SENSOR` ／ 数か `null` | §3・§4 |
| `yaw_line` / `yaw_line_raw` | 画面の `state` だけ | `true`・`false`・`null` ／ 0〜1023 か `null` | 実機で確かめるため（設定画面か状態の欄に出す） |
| `yaw_rehome` | 画面の WS | — | §4 |
| `FAKE_YAW_LINE_CENTER_HS` / `FAKE_YAW_LINE_WIDTH_HS` | `fake_hw.py` の定数 | 683 / 171 | §5 |
| `hw.yaw_line()` / `hw.yaw_line_raw()` / `hw.take_yaw_line_edges()` | `hw/base.py` | 今の `wl`（`None`＝読めない）／ 今の A0 の生の値（`None`＝読めない）／ 積んだ端 `[(wl, yaw_hs, epoch)]` を取り出して空にする | §2・§3 |

## 7. 決めないもの

| もの | どこで |
| --- | --- |
| しきい値の値（設定で変える。§8）・白線の幅・探す速さ | 実機（設定画面の今の値を見る） |
| 右回り・左回りの中間の差を直すか | 実機（ログの `yaw_home_shift_deg` と回った向き） |
| 測った向きを画面に出すか | spec `H-A11`（いまは映像の上の OSD に出ている） |

## 8. しきい値を設定で変える（2026-12-02。spec [Spec-ui.md](../spec/Spec-ui.md) §2.4）

| 所 | 形 |
| --- | --- |
| 設定の値 | `yaw_line_on_raw`（白とみなす値）・`yaw_line_off_raw`（白でないとみなす値）。0〜1023 の整数・**同じ値は不可**。既定 600・400 |
| 向き | `on > off` なら白で値が上がる（`white_high` 真）、`on < off` なら下がる（偽）。UNO は §1 の「白さ」に直して使う: 白で上がるなら白さ＝`raw`・しきい値はそのまま、下がるなら白さ＝`1023 − raw`・しきい値も `1023 − 値` |
| 保存（カメラモジュール） | `settings_path` の JSON に **`yaw_line` のオブジェクト `{"on_raw":600,"off_raw":400}`** として足す（速度の 2 軸と同じファイル。**速度の保存で消さない・しきい値の保存で速度を消さない**）。無い・壊れているときは既定 |
| API | **`GET /api/yaw_line`** → `{"on_raw":600,"off_raw":400,"using_defaults":true}`。**`PUT /api/yaw_line`** `{"on_raw":…,"off_raw":…}` → 検証に通れば保存して `200`、通らなければ `400` と `errors`（保存しない）。**昇降部につながっていなくても使える**（`/api/settings` と別にする理由）。`PUT` は `touch()` を呼ぶ |
| UNO へ渡す | **新しい行 `L <on_raw> <off_raw>`**（UnitV2 → Arduino。[-protocol.md](DetailedDesign-protocol.md) §5）。`hve_camera` の送信スレッドが **`yaw_line_send_period_ms`（1000）ごと**と、保存した直後・`B` 行（UNO の再起動）を受けた直後に送る。省電力の `R` を送っている間も送る |
| UNO が受けたとき | 値が読めて同じでなければ `YawLine::configure(white_high, on, off)` で替える。**いまの白の状態は保つ**（替えた瞬間に端を出さない。次の `update` から新しいしきい値で判定）。読めない・同じ値の行は捨てる。受けるまでは `config.h` の `YAW_LINE_*` |
| 画面 | 設定画面に「ヨーの原点取りのセンサ」の欄: いまの値（`state.yaw_line_raw`）と白かどうか（`state.yaw_line`）を常に新しい値で出し、2 つの値の入力欄と、**この欄だけの保存ボタン**（`PUT /api/yaw_line`）。速度の保存（`PUT /api/settings`）とは別 |
