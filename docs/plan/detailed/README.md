# docs/plan/detailed — 詳細設計書（v2）

[仕様書](../spec/README.md)（`docs/plan/spec/`）を入力とし、**実装できる形に落とした設計書。**

**本体は [DetailedDesign.md](DetailedDesign.md)**（2026-10-06 初版。以後、決まるたびに更新し、あとから足した機能は下の表の別ファイルに書く）。
旧版は [archive/v1/detailed/](../archive/v1/detailed/README.md)。コードのコメントにある `docs/plan/detailed/…` への参照は **v2（ここ）を指す**。

---

## 1. 位置づけ

| 文書 | 役割 |
| --- | --- |
| `docs/plan/spec/` | **完成形の正本。**確定した方針はここが正 |
| **`docs/plan/detailed/`（ここ）** | **詳細設計書。**ファイル構成・メッセージ・ピン・アルゴリズム・作業パケット |
| `docs/plan/archive/v1/` | 旧版。v2 で「旧版のまま」と書いた所はそちらを読む |

**仕様書を詳細設計書に合わせて書き換えることはしない。**仕様書が上流である。

## 2. ファイル構成

「実装済み」はコードに入っていること。実機で確かめたかは [ImplementationPlan.md](../ImplementationPlan.md) §4・§6 が正。

| ファイル | 内容 | 状態 |
| --- | --- | --- |
| **[DetailedDesign.md](DetailedDesign.md)** | **本体。**設計方針・全体構成・安全の取り決めの落とし方・部分ごとの設計・段階 | 更新中 |
| [DetailedDesign-names.md](DetailedDesign-names.md) | **名前辞書・仮値の一覧。**この文書に無い名前を実装で作ってはいけない | 更新中 |
| [DetailedDesign-protocol.md](DetailedDesign-protocol.md) | 通信・周期・メッセージ・設定 API・UART | 更新中 |
| [DetailedDesign-protocol-modules.md](DetailedDesign-protocol-modules.md) | 上部モジュールの複数対応（fk-system・ss-system が昇降部に繋ぐ口・`goto`・単体の操作の天井） | 実装済み（2026-11-05 に fk-system・ss-system が確かめた） |
| [DetailedDesign-protocol-arm.md](DetailedDesign-protocol-arm.md) | 昇降部とアームの制御器の取り決め（spec `H-M7`。#4e・確認ダイアログ・`H-X15`） | 実装済み（2026-11-17 に fk-system が確かめた） |
| [DetailedDesign-protocol-ss.md](DetailedDesign-protocol-ss.md) | カメラモジュールが ss-system に開く口（`aim`・ヨーの向き・静止画） | 実装済み（2026-11-16 に ss-system が確かめた） |
| [DetailedDesign-yaw-home.md](DetailedDesign-yaw-home.md) | ヨーの原点取り（白線のセンサ・`W` 行・自動で探す・通るたびに直す。spec Spec-ui §1.4） | 実装済み（2026-12-01） |
| [DetailedDesign-ui-th.md](DetailedDesign-ui-th.md) | 画面を th-system に合わせる（見た目・ヘッダの写し方）・スティックの `look`・視点リセット・下端でのカメラの高さ（spec Spec-ui §0.1・§1.4・§1.7・§1.8） | 実装済み（2026-12-05） |
| [DetailedDesign-ota.md](DetailedDesign-ota.md) | 昇降部のファームのネットワーク経由の更新（ArduinoOTA・停止中だけ受け付ける・更新の途中の扱い。spec Spec-safety §5） | 実装済み（2026-12-07） |
| [DetailedDesign-warn.md](DetailedDesign-warn.md) | 動いている間の警告の音（th のラズパイへ UDP・鳴らないことの表示。spec Spec-safety §6） | 実装済み（2026-12-10） |
| [DetailedDesign-power.md](DetailedDesign-power.md) | 外し忘れの省電力・電源断（spec [Spec-power.md](../spec/Spec-power.md)） | 実装済み（2026-11-10） |
| [DetailedDesign-hardware.md](DetailedDesign-hardware.md) | 機器・ピン・電源・UnitV2 の実機調査の結果 | 更新中 |
| [DetailedDesign-packets.md](DetailedDesign-packets.md) | **作業パケットと受け入れ条件**（渡した時点の記録。済んだものは書き換えない） | 更新中 |
| [DetailedDesign-open.md](DetailedDesign-open.md) | ユーザー判断待ちの提案・未確定・申し送り・レビュー指摘管理表 | 更新中 |

## 3. 実装者への 3 つの約束（旧版と同じ）

| # | 約束 |
| --- | --- |
| **1** | **担当パケットの「読む節」だけ読めば実装できる。**仕様書を読む必要はない |
| **2** | **名前を発明する必要がない。**必要な名前はすべて [-names.md](DetailedDesign-names.md) にある |
| **3** | **完了したかどうかを自分で判定できる。**受け入れ条件はすべて実行可能なコマンドになっている |

**この 3 つが崩れている箇所を見つけたら、実装を止めて設計書側を直す。**

## 4. 仕様書が更新されたとき

1. [-open.md](DetailedDesign-open.md) §3 の申し送り表を見直す
2. 変更に対応する詳細設計の節と、影響する作業パケットの受け入れ条件を直す
3. **仕様書を詳細設計書に合わせて書き換えることはしない**

## 5. レビュー

| 回 | 時期 | 観点 | 結果 |
| --- | --- | --- | --- |
| 1 回目 | 初版完成時（2026-10-06） | 安全・整合 ／ 実装可能性 | 6 件。すべて対応済みか対応しない＋理由（[-open.md](DetailedDesign-open.md) §4） |
