# docs/plan/spec — 仕様書（v2）

昇降機・上部カメラ制御システムの**完成形の正本**。

**2026-10-06 に、使用できる機器が増えたため設計から見直したのが v2**（2026-10-20 に `main` へマージ。実装も v2 に入れ替わった）。
**旧版（v1）は [archive/v1/spec/](../archive/v1/spec/README.md) に移した。**旧版は v2 を書くための材料で、**正本ではない**。

コード（`camera/`・`firmware/`・`tools/`）のコメントにある `docs/plan/spec/`・`docs/plan/detailed/` への参照は、**v2（ここ）を指す**
（旧版を指すときは `docs/plan/archive/v1/…` と書く）。

---

## 1. 位置づけ

| 文書 | 役割 |
| --- | --- |
| **`docs/plan/spec/`（ここ）** | **完成形の正本。**何が・どう振る舞うべきか。**確定した方針はここが正** |
| `docs/plan/detailed/` | **詳細設計書。**ノード名・トピック名・ピン・ファイル構成・アルゴリズム・作業パケット |
| `docs/plan/archive/v1/` | 旧版の spec・detailed。**参照のみ** |
| `CLAUDE.md`（リポジトリ直下） | 作業のしかた・環境の癖・コードの不変ルール |
| `docs/plan/`（上記以外） | **未確定の検討メモ。**`spec/` を上書きしない |

方針を変えるときは `CLAUDE.md`「方針変更時のルール」に従い、**コードを触る前にここを更新する。**

### 1.1 書かないもの

本設計書は**詳細設計の入力**である。ノード名・トピック名・ピン番号・フレーム形式・ライブラリ・
ファイル構成・実装技術・アルゴリズムの実装方法は書かない（`detailed/` の役割）。
書くのは「**何が・どう振る舞うべきか**」と「**どういう値が要るか**」だけである。

### 1.2 どこに何が書いてあるか

| 知りたいこと | 見る文書 |
| --- | --- |
| 対象・目標・範囲・構成 | [Spec.md](Spec.md) |
| **何が決まっていないか** | [Spec-open.md](Spec-open.md) §2 |
| 旧版で決めたこと・分かったこと | [archive/v1/spec/Spec-open.md](../archive/v1/spec/Spec-open.md) |
| 先行試作・外部資料 | [source/README.md](../source/README.md) |
| 名前・ピン・メッセージ・作業パケット | [詳細設計書](../detailed/README.md) |
| いま省略・バイパスしている安全の項目 | [EXCEPTION-LEDGER.md](../EXCEPTION-LEDGER.md)（spec は特例が無いときの姿を書く） |
| 実装と実機確認の進み具合 | [ImplementationPlan.md](../ImplementationPlan.md) §4・§6 |

---

## 2. ファイル構成

| ファイル | 内容 | 状態 |
| --- | --- | --- |
| **[Spec.md](Spec.md)** | **本体。**対象・用語・目標・設計思想・全体構成・目次 | 更新中 |
| **[Spec-open.md](Spec-open.md)** | **未確定事項・決定の記録・旧版からの引き継ぎ** | 更新中 |
| [Spec-module.md](Spec-module.md) | 昇降部と上部モジュールの取り決め | 更新中 |
| [Spec-safety.md](Spec-safety.md) | 上下端と天井（検知手段・止め方）・非常停止・ファームの更新・警告の音 | 更新中（上端の検知は 2026-10-28 に実装済み） |
| [Spec-ui.md](Spec-ui.md) | 操作画面（カメラモジュールの画面・昇降部の画面） | 更新中 |
| [Spec-power.md](Spec-power.md) | カメラモジュールの電池と外し忘れ（無操作で省電力・電源断） | 2026-11-10 |
| [mockup/index.html](mockup/index.html) | 画面の見た目（カメラモジュールの画面と昇降部の画面。[GitHub Pages](https://taka-meer.github.io/hve-system/plan/spec/mockup/) で開ける） | 2026-12-05 に th-system に合わせた形へ置き換えた |

新しい領域の詳細ファイル（`Spec-<領域>.md`）は、書く内容ができた時点で足す。
`docs/plan/README.md` の運用ルール（本体は結論と表だけ・200 行超で分割）に従う。
