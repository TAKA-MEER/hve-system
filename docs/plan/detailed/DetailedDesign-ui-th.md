# 画面を th-system に合わせる・スティック・視点リセット・床からの高さ（2026-12-05）

spec [Spec-ui.md](../spec/Spec-ui.md) §0.1（見た目と並び）・§1.4（視点リセット）・§1.7（高さの表し方）・§1.8（カメラの向きの操作）・§2（下端でのカメラの高さ・カメラの操作）を実装できる形に落とす。
見た目は spec の [mockup/index.html](../spec/mockup/index.html) が正。作業パケットは [-packets.md](DetailedDesign-packets.md) 段階 20（`WP-LIFT-22`・`WP-CAM-21`・`WP-UI-09`・`WP-LIFTUI-09`）。

## 0. 結論

| 所 | 形 |
| --- | --- |
| 画面の配置と見た目（`index.html`・`style.css`） | **実装管理担当（Opus）が作る**（2026-12-05 ユーザー指示「画面配置等のデザインは Opus が行う」）。spec のモックアップの CSS をそのまま移し、要素の `id` を §1.3 の表で固定する |
| 画面の動き（`app.js`・`settings.js`） | 実装エージェント。新しい配置の要素へつなぎ直す（§1） |
| カメラの向きの操作 | 画面 → カメラモジュールに **`look`**（2 軸の速さ。送り続ける）を足す（§2）。UNO は変えない（`M` 行はピッチの目標角とヨーの速さを別々に持つので、2 軸を同時に無段階で動かせる） |
| 視点リセット | 画面 → カメラモジュールに **`view_reset`** を足す。`YawHome` に「前へ向ける」を足す（§3） |
| 下端でのカメラの高さ | **昇降部の設定 `camera_base_mm`**（既定 2455。2026-12-07 に 1800 から）。カメラモジュールは中継する。高さを床からに直すのは画面だけ（§4） |
| 端末ごとの設定 | ブラウザの `localStorage`（§5） |

## 1. 画面（両方）

### 1.1 骨格

| 項目 | 形 |
| --- | --- |
| 固定の大きさ | `#stage`（`position:fixed; inset:0`・黒地・中央寄せ）の中に `#app`（横長 1280×720・縦長 960×1280。`portrait` クラスで切り替え）。`transform: scale(k)`、`k = min(画面の幅 ÷ W, 画面の高さ ÷ H)`。**向きは `innerWidth < innerHeight` で縦長**。`resize` で計り直す |
| ポインタの座標 | 拡大しているので、スティックの倒した量などは `getBoundingClientRect()` を `k` で割って論理 px に直す（モックアップの `move()` と同じ） |
| 部品 | モックアップの `#hdr`（`row1`・`row2`。右下は `padding-right` で空けるだけで何も置かない）・`#body`・`.screen`・`.opbar`・`.run`（`.lcol`＋`.rcol`）・`.lookchange`。CSS はモックアップの `<style>` から**モックアップ専用（`#mockbar`）を除いてそのまま**使う |
| 外部の読み込み | しない（ロゴは th-system と同じ PNG を data URI で埋め込む） |
| 押せないボタン | `.dis`（塗りを外す）＋ `data-why`。押したら `.why` の吹き出しをボタンのすぐ上に約 2.5 秒（モックアップの `showWhy`）。**押している間だけ動くボタンも、押せないときは `pointerdown` で吹き出しを出して何も送らない** |
| 点滅 | `prefers-reduced-motion: no-preference` のときだけ（モックアップの CSS のまま） |

### 1.2 ヘッダへの写し方

**状態の札**（上から最初に当てはまったもの。無ければ出さない）:

| 条件 | 札 | 色 |
| --- | --- | --- |
| カメラモジュールの画面で WS が切れている（`state` が `ui_state_timeout_ms` 届かない） | 状態不明 | 黄（`warn`） |
| 昇降部の画面で WS が切れている | 状態不明 | 黄 |
| 自分の「目標の高さへ」「下端へ」が動いている | 目標の高さへ移動中／下端へ移動中 | 緑（`go`） |
| `lift.owner` が自分（カメラモジュールの画面: `module` で `owner_name` が自分〈`hve-cam`〉かつ自分の端末が押している／昇降部の画面: `ui` で自分が押している）で `dir` が `up`／`down` | 上昇中／下降中 | 緑 |
| `owner` が `button` | 物理ボタンで操作中 | 中立 |
| `owner` が `ui`（カメラモジュールの画面から見て） | 昇降部の画面が操作中 | 中立 |
| `owner` が `module` で `owner_name` が自分以外（fk・ss） | その上部モジュールの `busy_label`（無ければ名前）。fk なら「測定操作中」 | 中立 |
| 別の端末が動かしている（カメラモジュールの画面で `owner_name` が自分だが、自分の端末は押していない） | 別の端末が操作中 | 中立 |
| `view_reset.status` が `MOVING`（カメラモジュールの画面） | 視点を戻しています | 中立 |
| `power.mode` が省電力（カメラモジュールの画面） | 省電力中 | 中立 |

**下段**（左から並べる。正常なら何も出さない）:

| 種類 | 条件 | 文 | 地 |
| --- | --- | --- | --- |
| 切断 | カメラモジュールの画面で WS が切れている／昇降部の画面で WS が切れている | カメラモジュールと切断／昇降部と切断 | 赤（`em`）／黄 |
| 異常（最初に当てはまった 1 つ） | `lift.link` が `lost` | 昇降部と切断 | 黄（`ab`。注意の印つき） |
| 〃 | `reason` が `IO_LOST` | Arduino 応答なし | 黄 |
| 〃 | `arm.link` が偽で確認待ち（`ARM_LINK`） | 測定機構と通信できない | 黄 |
| 〃 | `ceiling.status` が `READ_ERROR`（カメラモジュールの画面） | 天井の距離が測れない | 黄 |
| 〃 | `yaw_home` が `FAILED`／`NO_SENSOR` | ヨーの原点が見つからない／原点のセンサが読めない | 黄 |
| 直近の異常 | 上の異常が消えてから `recent_fault_ms`（180000）の間、ほかに異常が無ければ | 直近の異常：〈文〉 hh:mm:ss | 灰（`past`） |
| 上端の検知なし | `lift.top_detect` が偽 | 上端の検知なし | 黄で 1 Hz 点滅（`blink`）。異常と並べて出す |

**偽物のモード**: `state.fake` が真なら `#app` に `dev`（上段の帯が茶）と札「偽物のモード」（`#devPill`）。昇降部の画面は偽の昇降部のとき（今の判定のまま）。

### 1.3 要素の `id`（実装管理担当が `index.html` で作り、`app.js` がつなぐ）

| 画面 | `id`・クラス | 中身 |
| --- | --- | --- |
| 共通 | `#screenName`・`#statePill`（`data-tone`）・`#devPill`・`#faultBox`・`#body`・`#scMain`（操作の画面）・`#scSet`（設定の画面）・`#setBack` | ヘッダ・画面の切り替え |
| カメラ | `#openSettings`・`#liftLink`（昇降部の画面を新しいタブで開く。`lift.lift_ip` が無ければ押せない） | 左上の操作バー |
| カメラ | `#video`・`#videoImage`（`<img>`）・`#guide`・`#osd`（`#osdP`・`#osdY`・`#osdZ`・`#osdHome`）・`#nosig`・`#band`（止めた理由・着きました。`.ok` で中立）・`#snapBtn`・`#guideBtn`・`#zIn`・`#zOut`・`#zLvl`（1 倍に戻す）・`#snapshot`（`#snapImage`・`#snapClose`）・`#powerCover` | 映像 |
| 両方 | `#height`（床からの高さ）・`#ceilGap`（カメラの画面だけ）・`#gotoTarget`・`#gotoStop`・`#gotoGo`（トグルの 2 つ）・`#gotoBottom`・`.hold[data-axis=lift_up]`・`.hold[data-axis=lift_down]`・`#gauge`（`.fill`・`.ceil`）・`#sUp`・`#sDown`（とその `output`） | 昇降 |
| カメラ | `#stickWrap`・`#stick`・`#knob`・`#stickVal`・`#pad`（`.hold[data-axis=pitch_up]` など 4 つ）・`#padC`・`#sPitch`・`#sYaw`・`#viewReset` | カメラの向き |
| 昇降部 | `#liftFig`（大きな高さの図）・`#stPos`（下端からの位置）・`#stBottom`・`#stModule`・`#stArm`・`#stCeil`（天井を使うか） | 主表示 |
| 設定 | `#secList`（`button[data-sec]`）・`.pane[data-pane]`（`speed`・`ceil`・`yaw`〈カメラだけ〉・`ctl`〈カメラだけ〉・`height`・`conn`）・各欄の入力・各区分の `.save`・`#stErr` | 設定 |
| 昇降部 | `#armConfirm`（ヘッダの下だけを覆う窓）・`#acOk` | 測定機構の確認 |

**今の表示の置き場**（無くさない）:

| 今 | 新しい置き場 |
| --- | --- |
| ヘッダのバッジ（昇降部・天井・端末・仮値・上端・持ち主・昇降部の画面・リンク・偽物・接続切れ） | §1.2（ヘッダ）・`#ceilGap`・設定の「端末と接続」（端末の数・昇降部の画面の数・持ち主・昇降部の場所・仮値の一覧）・`#liftLink` |
| 停止理由の帯・「着きました」・着かなかった理由 | `#band` |
| 映像の OSD（高さ・ピッチ・ヨー・原点を探しています） | `#osd`（高さは右列の `#height` へ移すので OSD から外す。ヨーは `—` を含め今の出し方） |
| 昇降のカードの状態（上昇中 ○ mm/s〈測定 ○〉） | 札（§1.2）と、測った速さは `#height` の下の小さい文字 |
| 設定の重ねる窓 | 設定の画面（区分ごとに「保存」。速度・出力の上限・天井は今の `PUT /api/settings` 1 回にまとめて送ってよい。白線は今の `PUT /api/yaw_line`） |

### 1.4 「停止する │ 目標の高さへ」のトグル

| 状態 | `#gotoStop` | `#gotoGo` |
| --- | --- | --- |
| 自分の「目標の高さへ」「下端へ」が動いている | 押せる（黒で塗る。押すと今の「停止」と同じ） | 押せない（理由「移動中です」） |
| 止まっている | 押せない（「止めるものがありません」） | 入れた値が範囲内でいまの高さと違い、その向きに動けるなら押せる（緑で塗り、ゆっくり明滅） |

入力欄は床からの mm。範囲は `camera_base_mm` 〜 `camera_top_mm`（2026-12-16。取れないときは `camera_base_mm + 845`。§4）。**押せるかの判定は入力欄の今の値で毎回計算する**（2026-12-04 の案モックアップで、直前の「下端へ」の目標で判定して下端で押せなかった不具合を直した）。

## 2. `look`（画面 → カメラモジュール。WS `/ws`）

```json
{"t":"look","yaw_dps":-4.2,"pitch_dps":1.5}
```

| 項目 | 形 |
| --- | --- |
| 送る | スティックに触れている間・十字のボタンを押している間、`ui_hold_period_ms`（100 ms）ごと。**値は画面で計算した符号つきの速さ [deg/s]**。`yaw_dps` は正が左（`aim` と同じ）、`pitch_dps` は正が上（カメラが上を向く）。**ピッチの上下を逆にする設定は画面で符号を返してから送る**（カメラモジュールは知らない） |
| スティックの速さ | 倒した量 `x`（中心から半径に対する割合。-1〜1。半径を超えたら半径に丸める）を軸ごとに `curve(x) = sign(x) × max(0, (abs(x) − look_deadzone) ÷ (1 − look_deadzone))^look_exp` に通し、そのスライダーの値（設定の下限〜上限）を掛ける。`look_deadzone` 0.12・`look_exp` 1.6（仮。画面の定数） |
| 十字 | 押している 1 軸だけ、スライダーの値で送る（もう一方は 0） |
| 離した | `{"t":"release_look"}` を 1 回送る（来なくても `hold_timeout_ms` で止まる） |
| カメラモジュールの受け方 | `ControlLoop.look(yaw_dps, pitch_dps, owner)`。**昇降の `hold`・`lift_goto` とは別に持つ**（昇降を押しながらスティックを使える）。数値でない・有限でない値は無視。各軸の大きさを設定の**上限**に丸める（下限には丸めない。無段階のため） |
| 鮮度 | 最後の `look` から `hold_timeout_ms` 来なければ 0 とみなす（今の `hold` と同じ） |
| 優先 | ヨーの指令は **画面の `look`（0 でない）→ 画面のヨーの `hold`（古い画面）→ ss の `aim` → 視点リセット → 原点探し → 止める**。ピッチは `look` の `pitch_dps` が 0 でない間 `pitch_step` で目標角を動かし（`ui_follow`）、0 になったら（または途切れたら）`ui_release`（今のボタンを離したときと同じ片寄せ） |
| 最後の操作が勝つ | 別の端末の `look` はそのまま置き換える。`look`（0 でない軸がある）を受けたら、**ss の `aim` は `PREEMPTED`**（今の画面のヨー・ピッチの `hold` と同じ）、**視点リセットはやめる**（§3）。原点探しは `PAUSED`（今のヨーの `hold` と同じ） |
| 省電力・静止画 | `touch()` に数える。目標が動いたら `mark_motion` |
| 古い `hold` のピッチ・ヨー | 受け付けたまま残す（古い画面のため）。新しい画面は送らない |
| `state` | `look: {"yaw_dps","pitch_dps"}`（効いている値。途切れていれば 0）を足す（試験と表示のため） |

## 3. 視点リセット（`view_reset`）

画面の WS の **`{"t":"view_reset"}`**（今の `yaw_rehome` は画面から送らなくなる。受け付けは残す）。**`/ws/module` からは受けない。**

**受けたとき**: 倍率を 1 にする（`set_zoom(1)`）・ピッチの目標角を 0 にする（`set_pitch_target(0)`。片寄せは今の `aim` と同じに効く）・ヨーは下の状態機械を始める。`touch()`・`mark_motion`・ss が持ち主なら `PREEMPTED`。前の視点リセットが動いていれば始め直す。

**ヨーの状態機械**（`camera/hve_camera/view_reset.py` の `ViewReset`。時刻・入力を引数で受ける純粋な形にする。`YawHome` と並べて `Control.step` で回す）:

| 段 | 入るとき | ヨー | 次へ |
| --- | --- | --- | --- |
| `PREPARE` | 向きが分かっている（`yaw_home` が `DONE`）。`d` = 0° へ近い向き（`yaw` が正なら右〈負〉へ、負なら左〈正〉へ。0 ちょうどなら左）。**いまの向きが白線の範囲 `±(w/2 + view_reset_margin_deg)` の中なら、先に反対側の `−d × (w/2 + view_reset_margin_deg)` へ回す**（白線の外から入るため）。`w` は最後に原点を取ったときの白線の幅（無ければ `yaw_home_width_max_deg`） | `view_reset_yaw_dps` でその点へ | 着いたら `PASS` |
| `PASS` | — | `d` の向きに回し続ける | **原点の組ができた（`YawHome` が置き直した）あと、0° から `d` の側へ `view_reset_margin_deg` 進んだら** `RETURN`（`rehomed` を真に）。**0° を `d` の側へ `view_reset_pass_max_deg` 越えても組ができなければ**、原点を捨てて `SEARCH` |
| `SEARCH` | 向きが分からない（原点の前・`FAILED`）か、`PASS` で見つからなかった | `YawHome` を `SEARCHING` にして今の原点探しに任せる（`FAILED` も解く） | `YawHome` が `DONE` になったら `RETURN`（`rehomed` 真）。`FAILED` になったら終わり（`FAILED`） |
| `RETURN` | — | 0° へ近い向きに `view_reset_yaw_dps` | 0° から `aim_yaw_tol_deg` 以内で止めて `DONE` |

| 項目 | 形 |
| --- | --- |
| やめる | 画面の `look`（0 でない軸）・ヨーかピッチの `hold`・ss の `aim`（ヨーを回す・ピッチを置く）・次の `view_reset`・`yaw_rehome` → `CANCELLED`。**昇降・倍率・静止画ではやめない**。省電力に入ったら `CANCELLED`。Arduino から行が来ない間は止めて待つ（`io_lost` が解けたら続ける） |
| 原点探しとの関係 | `PREPARE`・`PASS`・`RETURN` の間は `YawHome` の「探す」を止める（向きは分かっているので探さないが、念のため優先で上書きする）。`PASS` で白線を通り抜けたときの置き直しは今の `YawHome` の規則（組・幅の確かめ）そのまま |
| `state.view_reset` | `{"status":"MOVING"\|"DONE"\|"CANCELLED"\|"FAILED","rehomed":true\|false}` か `null`（まだ押していない）。次の `view_reset` まで残す |
| 画面 | `MOVING` の間は札「視点を戻しています」。**`DONE` で `rehomed` が真になったら、`#osdHome` に「原点を取り直しました」を 3 秒**（その画面が `MOVING` を見ていたときだけ。開き直した画面に出し直さない） |
| 偽物 | 偽の UNO の白線（[-yaw-home.md](DetailedDesign-yaw-home.md) §5）でそのまま動く |

## 4. 下端でのカメラの高さ（`camera_base_mm`）

| 所 | 形 |
| --- | --- |
| 昇降部の設定 | `GET`/`PUT /api/settings` の `camera_base_mm`（整数 mm。`CAMERA_BASE_MM_DEFAULT` 2455・`CAMERA_BASE_MM_MIN` 0〜`CAMERA_BASE_MM_MAX` 5000）。**`ceiling_margin_mm` と同じく欠けてもよい**（NVS に無い → 既定の 2455 として読み `using_defaults` にしない／`PUT` に無い → 今の値を保つ／整数でない・範囲外 → `400` でほかも保存しない）。2026-12-16 から上端の閾値の計算にも使う（`camera_top_mm`） |
| 偽の昇降部 2 つ（`tools/`） | 同じ形で持つ |
| カメラモジュール | `GET /api/settings` に昇降部の `camera_base_mm` を載せる（昇降部が返さなければ載せない）。`PUT` は昇降部が対応しているときだけ中継（`ceiling_margin_mm` と同じ扱い） |
| 画面 | 高さの表示 ＝ `camera_base_mm + height_mm`（`height_ok` が偽なら「読めない」）。目標の入力 − `camera_base_mm` を `target_mm` として送る。**設定が取れないときは 2455 で表示し**（2026-12-07 に 1800 から）、設定の「高さ」区分に「昇降部から取れない」と出す |

**上端でのカメラの高さ（`camera_top_mm`。2026-12-16。`WP-LIFT-27`。spec §2.5）**: 形・欠けたとき・検証は [-protocol.md](DetailedDesign-protocol.md) §3。

| 所 | 形 |
| --- | --- |
| 偽の昇降部（`tools/fake_lift_server.py`・`camera/hve_camera/hw/fake_lift.py`） | 設定から上端の閾値を求め、`goto` の範囲・連続駆動の上限に使う（固定の `LIFT_TOP_MM` は既定だけ） |
| カメラモジュール | `camera_base_mm` と同じ中継（昇降部が返したときだけ `GET` に載せる）。`PUT` に両方あるときだけ差を見る（片方だけなら昇降部の返事に従う） |
| 画面（2 つとも） | 「高さ」区分に下端の欄と並べて置く。欄の下に**「上端は下端から ○ mm」**（いま入れている 2 つの値から計算）と**「機械の上端より手前の値にする」**。差が 100 mm 未満なら保存できず理由を出す。目標の範囲（§1.7）と高さの図の満量は `camera_top_mm − camera_base_mm` |
| 取れないとき（古い昇降部） | 欄を無効にし「昇降部が対応していません」。`PUT` に載せない。範囲・満量は 845 |
| 保存 | 「高さ」区分の保存だけが 2 つの高さを載せる（速度・天井の保存では載せない）。**設定を開くたびに `GET /api/settings` で取り直し、取れるまで「高さ」は保存できない**（開いたままの古い画面から下端だけ直して保存すると、上端が古い値へ戻りうるため。取り直しに失敗したら保存できないまま理由を出す） |

## 5. 端末ごとの設定（カメラモジュールの画面）

| キー（`localStorage`） | 値 | 既定 |
| --- | --- | --- |
| `hve.camControl` | `stick` ／ `pad` | `stick` |
| `hve.pitchInvert` | `1` ／ `0` | `0` |

設定の「カメラの操作」区分で変えたら**すぐ効き**、保存ボタンは置かない（「この端末だけ・すぐ」と出す）。`localStorage` が使えないときは既定で動く。

## 6. 試験の作り替え

| 試験 | 直し方 |
| --- | --- |
| `camera/web/tests/check_noscroll_web.js`・`firmware/lift/web/tests/check_noscroll_lift.js` | spec の [mockup/check_noscroll.js](../spec/mockup/check_noscroll.js) と同じ考え（横長・縦長 × 状態 × 設定の区分。`#app` の中のはみ出し・カードの外・56 未満）に書き直す。端末の大きさの 17 通りはやめる |
| `browser_paths.js`（両方） | 要素の `id` を §1.3 に合わせて直す。試験の中身（何を確かめるか）は変えない。「ヨーの原点を取り直す」の試験 17 は視点リセットに書き換える |
| `web.test.js`（両方） | 純関数（床からの高さ・スティックの曲線・札と下段の選び方）の試験を足す |

## 7. 名前（[-names.md](DetailedDesign-names.md) に足す）

| 名前 | 置き場 | 値 | 出どころ |
| --- | --- | --- | --- |
| `look` / `release_look` | 画面の WS | — | §2 |
| `state.look` | 画面の `state` | `{"yaw_dps","pitch_dps"}` | §2 |
| `look_deadzone` / `look_exp` | `camera/web/app.js` の定数 | 0.12 / 1.6 | **仮**（実機で決める。spec §1.8） |
| `view_reset` | 画面の WS | — | §3 |
| `state.view_reset` | 画面の `state` | §3 | §3 |
| `ViewReset` | `camera/hve_camera/view_reset.py` | — | §3 |
| `view_reset_yaw_dps` | `params.toml` | 30 | **仮** |
| `view_reset_margin_deg` | `params.toml` | 3 | **仮**（白線を抜けてから余分に進む角度） |
| `view_reset_pass_max_deg` | `params.toml` | 40 | **仮**（0° を越えても白線が無いと諦めるまで。`yaw_home_width_max_deg` ÷ 2 ＋ 10） |
| `camera_base_mm` / `CAMERA_BASE_MM_DEFAULT` / `_MIN` / `_MAX` | 昇降部の設定・`firmware/lift` | 2455 / 0 / 5000 | spec §2（ユーザー。2026-12-07 に 1800 から。範囲は提案） |
| `recent_fault_ms` | 両方の画面の定数 | 180000 | th-system と同じ（約 3 分） |
| `hve.camControl` / `hve.pitchInvert` | `localStorage` | §5 | §5 |
