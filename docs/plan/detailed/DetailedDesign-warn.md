# DetailedDesign-warn — 動いている間の警告の音

spec [Spec-safety.md](../spec/Spec-safety.md) §6（2026-12-10 ユーザー決定。`HD-1` の例外）の実装。パケットは [-packets.md](DetailedDesign-packets.md) 段階 23 `WP-LIFT-25`。
受け口は th-system が決めたもの（th-system [DetailedDesign-names.md](../../../../th-system/docs/plan/detailed/DetailedDesign-names.md) §6.2 の末尾「腕・昇降機の音の口」。th `d831833a`）。th 側の受け口は 2026-12-10 に実機へ入った（[ImplementationPlan.md](../ImplementationPlan.md) §6 の行 19）。
**2026-12-10 に、動き出す前の 2 秒の待機をユーザー決定で取り消した。昇降機はすぐ動き出し、動いている間だけ鳴らす。**

## 1. 形

| 項目 | 決めたこと |
| --- | --- |
| 判定の置き場 | `lift_core` の `LiftWarn`（新規。`lift_warn.h/.cpp`。Arduino.h を include しない）。`LiftController` が持ち、`step` が毎周期呼ぶ |
| 送り・受け | `main.cpp`（`WiFiUDP`。1 つのソケットで送り、返事も同じソケットで受ける） |
| JSON の作り・読み | `cmd_codec` に `warn_encode`・`warn_reply_decode`（native で試験する） |
| 送り先 | `LIFT_WARN_HOST`（既定 `"192.168.5.1"`）・`LIFT_WARN_PORT`（既定 8767）。`config.h` に既定を置き、`secrets.h` に同じ名前の `#define` があればそちらを使う（AP の名前と同じく、置き換えはコードを直さずに済ませる。spec §6） |

## 2. `LiftWarn`（判定）

### 2.1 鳴らすか

`void LiftWarn::update(bool want, uint32_t now_ms)`。`want` は「安全の判定まで通って、いまモータを回す」（今の `step` の `moving` と同じ式: 持ち主がいる・`decided.reason == NONE`・向きが UP/DOWN で指令と同じ）。

| `want` | 段 |
| --- | --- |
| 真 | `RUN`（偽から真になった時刻を、§2.2 の猶予の起点に覚える） |
| 偽 | `OFF` |

- **鳴らすか（`sound_on()`）は段が `RUN` であること。**
- **`LiftWarn` はモータへの出力に一切関わらない**（待たせない・止めない）。返事（鳴っているか）も動きに効かせない（spec §6）。

### 2.2 鳴っているか（画面に出すだけ）

`void LiftWarn::on_reply(const WarnReply& r, uint32_t now_ms)`。`src` が `lift` のものだけ受ける。

| 条件（`sound_on()` の間だけ判定する） | `audible` | `reason` |
| --- | --- | --- |
| 鳴らし始めてから `LIFT_WARN_REPLY_GRACE_MS`（600。**仮**）未満で、まだ `playing: true` を受けていない | `WAIT` | `""` |
| 最後に受けた返事が `LIFT_WARN_REPLY_STALE_MS`（600。**仮**）以内で `playing: true` | `OK` | `""` |
| 最後に受けた返事が `LIFT_WARN_REPLY_STALE_MS` 以内で `playing: false` | `NO` | 返事の `reason`（空なら `not_playing`） |
| 上のどれでもない（返事が来ない・古い） | `NO` | `no_reply` |
| `sound_on()` が偽 | `NONE` | `""` |

## 3. `LiftController` への組み込み

- `step` で、今の `moving` を決めたあとに `warn_.update(moving, now_ms)` を呼ぶ。**`moving` の式とモータへの出力は変えない。**
- `updating_` の枝（ファームの更新中）でも `warn_.update(false, now_ms)` を呼び、鳴らすのをやめる。
- `on_warn_reply(const WarnReply&, uint32_t now_ms)` を足し、`warn_.on_reply` へ渡す。
- `warn_sound_on()` を足す（`main.cpp` が送るかを決めるのに使う）。

## 4. state に足すもの

`/ws/ui`・`/ws/module` の `state` に `warn` を足す（上部モジュールにも、鳴っているかを見せる）。

```json
"warn": {"on": true, "audible": "no", "reason": "no_reply"}
```

| キー | 値 |
| --- | --- |
| `on` | 鳴らすよう頼んでいるか（`sound_on()`） |
| `audible` | `none` ／ `wait` ／ `ok` ／ `no`（§2.2） |
| `reason` | `audible` が `no` のときの理由（`no_reply`・`not_playing`・`muted`・`preempted`・`no_audio`。th の返事の値はそのまま通す〈長さは 15 文字で切る〉）。ほかは `""` |

`LIFT_STATE_TEXT_MAX` に収まることを試験で確かめる（最大の state に `warn` を足して測る）。

## 5. 送り方（`main.cpp`）

| 時 | 送るもの |
| --- | --- |
| `warn_sound_on()` が真の間 | `{"src":"lift","on":true,"seq":n}` を **`LIFT_WARN_SEND_MS`（100）ごと**（th の求めは 5 Hz 以上） |
| 真 → 偽に替わった | `{"src":"lift","on":false,"seq":n}` をその周期から **3 回**（`LIFT_WARN_SEND_MS` ごと）。そのあとは送らない |
| WiFi が繋がっていない | 送らない（返事が来ないので画面には `no_reply` が出る） |

- `seq` は送るたびに 1 増やす（起動からの通し）。
- 返事は毎 `loop()` で `parsePacket()` が空になるまで読み、`warn_reply_decode` が通ったものを `on_warn_reply` へ渡す。送り元のアドレスは確かめない（同じ AP の中だけ）。
- 送れなかった（`beginPacket`・`endPacket` が偽）ときは何もしない。動きは変えない。
- `env:esp32dev_manual`（組み立て用）には入れない。

## 6. 昇降部の画面

| `state.warn` | 出すもの |
| --- | --- |
| `audible: no` | 「警告の音が鳴りません（理由）。昇降機はそのまま動きます」。理由の文言: `no_reply`＝機体のスピーカーから返事がありません・`muted`＝機体の画面で音が切られています・`preempted`＝ほかの音を鳴らしています・`no_audio`＝機体で音を出せません・`not_playing`＝鳴っていません |
| それ以外 | 出さない |

置き場は、止めた理由を出す欄の近く（配置は実装管理担当が決める。エージェントは既存の欄に文を出すだけでよい）。`warn` が無い state（古いファーム）では何も出さない。

## 7. 名前

| 名前 | 置き場 | 値 |
| --- | --- | --- |
| `LIFT_WARN_REPLY_GRACE_MS`・`LIFT_WARN_REPLY_STALE_MS` | `lift_core` | 600・600（仮） |
| `LIFT_WARN_SEND_MS` | `config.h` | 100 |
| `LIFT_WARN_OFF_REPEAT` | `config.h` | 3 |
| `LIFT_WARN_HOST`・`LIFT_WARN_PORT` | `config.h`（`secrets.h` で上書き可） | `"192.168.5.1"`・8767 |
| `LiftWarn`・`WarnPhase`・`WarnAudible`・`WarnReply` | `lift_core/lift_warn.h` | |
| `warn` | `state` のキー | §4 |

## 8. 互換と波及

- 動き出しは遅れない。上部モジュール（カメラモジュール・fk-system・ss-system）とアームの制御器から見て変わるのは、`state.warn` が増えることだけ。
- 古い画面は `warn` を読まないので、鳴らないことが出ないだけ。
