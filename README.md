# hve-system

th-system の走行部に載せて運ぶ**昇降機**と、その**上部カメラ**の制御システム。
配電盤の上部をカメラで確認するために、盤前に停止した機体の上でカメラを持ち上げ・向ける。

**いまの版は v2**（昇降部＝ESP32、カメラモジュール＝M5Stack UnitV2 ＋ Arduino UNO）。実機で動いていて、機能ごとに「実機確認済み」と「実機確認待ち」がある。進み具合は [docs/plan/ImplementationPlan.md](docs/plan/ImplementationPlan.md) §4・§6、次に実機で確かめることは [docs/試験項目.md](docs/試験項目.md)、実機の準備と動かし方は [docs/使い方.md](docs/使い方.md)。旧版（v1。ラズパイ 4）は [docs/plan/archive/v1/](docs/plan/archive/v1/spec/README.md) に記録だけ残す。

| 知りたいこと | 見る文書 |
| --- | --- |
| 何を作るのか・どう振る舞うべきか | [docs/plan/spec/README.md](docs/plan/spec/README.md)（完成形の正本） |
| 何が決まっていないか | [docs/plan/spec/Spec-open.md](docs/plan/spec/Spec-open.md) |
| どう実装するか | [docs/plan/detailed/README.md](docs/plan/detailed/README.md) |
| 実装の順番・進み具合 | [docs/plan/ImplementationPlan.md](docs/plan/ImplementationPlan.md) |
| 作業のしかた（人・AI 共通） | [CLAUDE.md](CLAUDE.md) |

関連リポジトリ（同じ `TM/` 配下）:

| リポジトリ | 関係 |
| --- | --- |
| `../th-system` | 移動システム。**この機体を運ぶ側。**機体の電源と無線 AP を共有するだけで、**通信はしない**（例外は、昇降機が動いている間の警告の音を th のラズパイに頼むことだけ） |
| `../fk-system` | 測定機能。上部モジュールとして昇降部に繋ぎ、**昇降機を動かす** |
| `../ss-system` | 画像認識。**昇降機とカメラの向きを動かし**、静止画を受け取る |
| `../dg-system` | 昇降部の状態を**読むだけ**の接続 |

先行試作（別リポジトリ。経緯の参照だけで、開発には要らない）: `../elevator-motor-control`（昇降モータ。ESP32 + MD10CR3）・`../esp32cam-test`（無線カメラ。不採用）。
