# english-listening-app

英語リスニング学習アプリ（GitHub Pages版）。

**サイト:** https://ko-sho.github.io/english-listening-app/

## 学習の流れ

字幕なしで聞く → 対訳をタップで開示して確認 → 字幕なしで聞き直し → 思い出し確認 → 3択の自己評価（拾えた／半分／置いていかれた）。
再会の間隔は 1 → 3 → 7 → 14 日のラダーで、進捗の指標は学習時間ではなく「訂正カウント」。

## 構成

- `index.html` — アプリ本体（単一ファイル）
- `data.json` — 学習データ。Muse側の毎朝配信・対訳ファイル・単語ログから `tools/build-data.mjs` で生成
- `tools/` — データ生成と検証ハーネス（check-data / smoke-test）
- `AGENTS.md` — 設計の正典と引き継ぎドキュメント（アーキテクチャ、同期プロトコル、日次更新手順）

## 進捗データ

- 端末の IndexedDB に保存される。
- 任意で、プライベートリポジトリ `ko-sho/english-listening-app-data` の `progress.json` と同期して端末間で引き継げる。
- 同期用の GitHub トークンはアプリに保存しない。入力フォーム経由でブラウザのパスワード保存機能に任せ、セッション中だけメモリに保持する。
