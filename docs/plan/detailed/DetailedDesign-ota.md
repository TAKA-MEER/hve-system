# DetailedDesign-ota — 昇降部のファームのネットワーク経由の更新

spec [Spec-safety.md](../spec/Spec-safety.md) §5（2026-12-07 ユーザー決定）の実装。パケットは [-packets.md](DetailedDesign-packets.md) 段階 21 `WP-LIFT-23`。

## 1. 形

| 項目 | 決めたこと |
| --- | --- |
| 方式 | **ArduinoOTA**（フレームワーク同梱。UDP の招待 → TCP で本体。MD5 で検査し、書き込みは使っていない側の app 領域） |
| PC 側 | `pio run -d firmware/lift -e esp32dev_ota -t upload`（`upload_protocol = espota`）。宛先は既定 `hve-lift.local`（`LIFT_MDNS_NAME`）。mDNS が引けないときは `--upload-port <IP>` |
| ポート | 3232（ArduinoOTA の既定。`LIFT_OTA_PORT`） |
| パスワード | **かけない**（spec §5。ユーザー決定） |
| 領域割り | `esp32dev` の既定のまま（app 2 つ・各 1.25 MB。2026-12-07 の `firmware.bin` は約 896 KB） |
| 失敗したとき | ArduinoOTA が書きかけを捨て、今の版のまま `loop()` へ戻る。起動領域は MD5 が合ってから切り替わる |

## 2. 受け付ける条件（停止中だけ）

**`ArduinoOTA.handle()` を、更新してよいときだけ呼ぶ。**呼ばなければ招待に答えないので、PC 側は `No response from the ESP` で失敗する（＝断る）。

更新してよい（`LiftController::update_allowed(now)`）は、次の**すべて**:

| # | 条件 |
| --- | --- |
| 1 | 操作の持ち主がいない（`LiftArbiter::owner()` が偽。画面・上部モジュール・アームの制御器・物理ボタンのどれも hold していない） |
| 2 | `goto` を実行中でない（`goto_live_` が偽） |
| 3 | 直近の `step` でモータへの出力が 0（向きが停止・デューティ 0） |

物理ボタンは `ConnKind::BUTTON` で持ち主になるので #1 に含まれる。

## 3. 更新の途中

`ArduinoOTA.handle()` は本体を受け終わるまで戻らない（約 10〜20 秒 `loop()` が止まる）。そのため:

| 時点 | すること |
| --- | --- |
| `onStart` | ① `controller.begin_update()`（以後 `on_hold`・`on_goto`・`on_arm_confirm` を無視し、`step` はモータへ停止を出す）② `controller.step(millis())` を 1 回呼んで**モータへ停止を出す** ③ `/ws/ui` へ `{"type":"update","phase":"start"}` を送る（`/ws/module` には送らない。上部モジュールからは通信が切れたのと同じに見える）④ シリアルへ `[ota] 更新を始めます` |
| `onEnd` | シリアルへ `[ota] 書き終えました。再起動します`。再起動は ArduinoOTA に任せる（`setRebootOnSuccess(true)`。既定） |
| `onError` | ① シリアルへ理由 ② **更新の途中に積まれたイベント（`take_pending_event`）を全部捨てる** ③ `controller.end_update()` ④ `/ws/ui` へ `{"type":"update","phase":"failed"}` |

**`begin_update` の間に来た操作は、失敗して戻ったあとも効かせない**（spec §5「新しい操作はすべて受け付けない」）。止まっていた間の hold は古いので、捨てても持ち主のタイムアウトで止まるのと同じ。

## 4. 始め方

- `ArduinoOTA.setHostname(LIFT_MDNS_NAME)`・`setPort(LIFT_OTA_PORT)`・`setMdnsEnabled(false)`（mDNS は `start_mdns()` が持つ。そこで `MDNS.enableArduino(LIFT_OTA_PORT, false)` を足し、`espota` が `hve-lift.local` を引けるようにする）
- `ArduinoOTA.begin()` は **WiFi に初めて繋がったとき 1 回**（`poll_wifi` の `start_mdns()` の隣）。SSID が無いとき（`secrets.h` 無し）は始めない
- `env:esp32dev_manual`（組み立て用）には入れない

## 5. 昇降部の画面

`{"type":"update","phase":"start"}` を受けたら、画面の上に「ファームを更新中です。終わると昇降部が再起動します」を出し、操作のボタンを無効にする。`failed` なら「更新に失敗しました（前の版のまま動いています）」を出して元に戻す。再起動のあとは通常の再接続で消える。

## 6. 名前

| 名前 | 置き場 | 値 |
| --- | --- | --- |
| `LIFT_OTA_PORT` | `config.h` | 3232 |
| `env:esp32dev_ota` | `platformio.ini` | `extends = env:esp32dev`・`upload_protocol = espota`・`upload_port = hve-lift.local` |
| `update` | `/ws/ui` の昇降部 → 画面のフレーム | `phase`: `start` ／ `failed` |
