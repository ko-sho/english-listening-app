# AGENTS.md — 英語リスニング学習アプリ（静的版）

このファイルは、このプロジェクトを引き継ぐエージェント（Muse / 別AI / 人間）向けの正典ドキュメント。
作業前に必ず通読すること。仕様の詳細は `~/workspace/goals/goal/files/english-learning-app-spec-v0.1.md`（Muse側の作業仕様書）も参照。

## 1. 目的と学習設計の正典

個人（輿石翔）専用の英語リスニング学習アプリ。通勤中、iPhone Safari、片手操作、1回15〜20分を想定。
一覧ビューアではなく、学習法を画面遷移で強制する「学習する場所」であることが存在理由。朝のチャット配信は「届く場所」として併存する。

学習設計の正典は X 記事「Learn Anything So Fast People Think You're Cheating」（msclz、2026-11-30）の7ステップ。
要約と機能対応（アプリ内「学習パターン」画面にも同じ対応を表示している）:

| # | 原則（要約） | アプリの機能 |
|---|---|---|
| 1 | スキルと正直な判定者を1つ選ぶ | 対象はリスニングのみ。判定者は対訳と耳での自己評価。称賛・ストリーク等の甘い演出はしない |
| 2 | 退屈な基礎から始める | 再利用率の高い塊だけを扱う。「今日出会う単語」は区間ごとに少数 |
| 3 | 勉強する前にまずやってみる | ステップ1は字幕なし視聴。視聴前表現・訳はステップ1の前に**絶対に出さない** |
| 4 | 短く学び、全部閉じて思い出す | 最終視聴後に「思い出し確認」（テキスト全隠し→塊リストと照合）。落とした塊が次回の重点 |
| 5 | その日のうちに訂正を受ける | 答え合わせと自己評価は同セッションで完結。評価しないと区間は完了にならない |
| 6 | 忘れる直前に戻る | 再会ラダー 1→3→7→14日→卒業（自己評価で昇降）。期限分はキューの先頭。古いものと新しいものを混ぜる |
| 7 | 時間ではなく訂正の回数を数える | 進歩指標は**訂正カウント**（半分／置いていかれた区間が後日改善した数＋落とした塊を再会で拾えた数）。学習時間・連続日数は数えない |

その他の不変条件:
- 自己評価は3択（拾えた／半分／置いていかれた）。ラダー規則: 新規区間の初回再会は3日後。拾えた=1段上げ、半分=同段維持、置いていかれた=1段下げ（最低1日）。
- 終了時の「わからなかった語」記録（2026-12-10）: 自己評価の直後に、その区間の塊・単語をチップで並べ、意味がわからなかったものを任意で選ぶステップを挟む（自由入力なし、未選択で終えてよい）。選んだものはセッションと区間レコードの `unknownWords` に保存され、同期対象。落とした塊（聞き取りの弱点）とは混ぜない。
- 再開時の事前表示（ステップ0、2026-12-10）: 前回記録のある区間を開いたときは、再生前に「前回落とした塊」と「前回わからなかった語」をラベルを分けて表示する。再生はボタン操作で初めて始める（この間はポスター表示のみで loadVideoById しない）。「まずそのまま再生」でリストを見ずに進むこともできる。前回記録がなければ従来通り即ステップ1。
- 「今日は軽くする」トグル: その日は再会分のみ（なければ最短1区間）。ペナルティなし。
- 文の英文は、字幕キャッシュのある区間では YouTube 英語字幕の**全文**、ない区間では対訳mdの**抜粋**。UIは区間ごとに表示文言を切り替える（`fullSubtitles`）。文の時刻は概略。訳・語注は対訳md由来のみで、字幕文に訳を創作しない。
- セリフ・訳・単語を創作・補完しない。データは実ソースからの機械変換のみ。

## 2. アーキテクチャ全体図

```
[Muse側の日次ジョブ] 毎朝の配信で生成
  delivered-videos.md / 対訳md (your_files/english-bilingual/) / vocab-log.md
        │  tools/fetch-subtitles.py で YouTube 英語字幕を取得（.cache/subtitles/、ローカルのみ）
        │  tools/build-data.mjs で変換＋字幕マージ（訳・語注は対訳mdから移す）
        ▼
  data.json ──push──► [GitHub: ko-sho/english-listening-app (Public)]
                            │ GitHub Pages（main / ルートから自動公開）
                            ▼
                     https://ko-sho.github.io/english-listening-app/
                            │ fetch(data.json) 相対パス
                            ▼
  [iPhone Safari 等] index.html（単一ファイル SPA）
        ├─ 進捗の正: IndexedDB (ela-db / kv ストア) ← localStorage は使わない
        └─ 同期（任意）: スナップショットを別リポジトリへ push/pull
              [GitHub: {username}/english-listening-app-data (Private)] / progress.json
              認証: fine-grained PAT。アプリは保持しない（下記 §6）
```

- アプリは完全静的。サーバー・DB・ビルド工程なし。`index.html` 1ファイル（CSS/JSインライン）＋ `data.json`。
- パスはすべて相対（サブパス `/english-listening-app/` 配下で動くこと）。
- ピンチズーム抑止を入れている（viewport の `maximum-scale=1, user-scalable=no`、gesturestart/gesturechange の preventDefault、`touch-action: manipulation`）。ただし Safari タブでは iOS 10 以降 user-scalable=no が無視されるため完全には止められず、主対象はホーム画面アプリ（standalone）での利用。

## 3. なぜ Muse Space 版を諦めたか（経緯・実証拠）

同等アプリを Muse Space（slug: ying-yu-risuninguxue-xi）として先に作ったが、YouTube 埋め込みが再生できず撤退した。
ユーザー本人が Windows Chrome のコンソールで取得した実証拠:

- Space は origin が `'null'` になるサンドボックス化 iframe 内で動作し、YouTube 埋め込みとの postMessage 照合が失敗する
  （`The target origin provided ('https://www.youtube.com') does not match the recipient window's origin ('null')`）。
- `caches` も sandbox（allow-same-origin なし）のため SecurityError。
- 素の埋め込みに戻してもプレイヤーは真っ黒のまま。同じ Safari でトップレベルの通常ページ（他サイトの埋め込みサンプル）は正常再生できたため、原因はホスト構造側と切り分け済み。
- Muse チームへ broken-behavior フィードバック送信済み（subject: spaces-youtube-embed、2026-12-01、ユーザー承認済み）。

教訓: プレイヤー側の工夫（overlay / shield / facade / postMessage 制御など5世代試した）では解決しない構造問題だった。
**静的版ではプレイヤーに余計な仕掛けを足さないこと**（§8 禁止事項）。

## 4. リポジトリ構成とデプロイ手順

公開リポジトリ: `ko-sho/english-listening-app`（Public、GitHub Pages 有効化済み、main ブランチ／ルートから公開）。
サイト: https://ko-sho.github.io/english-listening-app/ （稼働確認済み）

このフォルダ（english-listening-app-build/）がそのままリポジトリのルート構成になる:

```
index.html      アプリ本体（単一ファイル）
data.json       生成済み学習データ（tools/build-data.mjs の出力）
AGENTS.md       本ファイル
MANIFEST.md     納品記録（件数・検証結果・未検証事項）
tools/          build-data.mjs / check-data.mjs / smoke-test.mjs
```

デプロイ手順:
1. このフォルダの内容をリポジトリのルートに配置する。
2. `main` へ push する → GitHub Pages が自動で再公開する（数分）。
3. 公開後、iPhone Safari でサイトを開き、最初の1区間がアプリ内再生できるか実機確認する（この確認だけは自動化できない）。

版スタンプのルール（必須）: index.html または data.json を変更するコミットでは、index.html 内の `APP_VERSION` と `version.json` の `version` を同じ新しいスタンプ（`YYYYMMDD-HHMM` 形式）に更新し、version.json を同一コミットに含めること。アプリは起動時に version.json を no-store で取得して自前の APP_VERSION と比較し、違えば「新しいバージョンがあります／更新する」バナーを出す（端末側キャッシュによる版ズレの検知用）。設定画面にも現在の APP_VERSION を表示する。smoke-test が両者の一致を検証する。

## 5. 日次データ更新の手順

運用形態（2026-12-02本人決定）: この手順は毎朝の配信cron（`english-listening-daily-video`）の末尾に組み込まれ、配信の後処理として自動実行される。取り込みが失敗しても配信自体は止めない（字幕取得の失敗は字幕なしで取り込む劣化扱い、build-data／ハーネスの失敗時はコミットせず配信メッセージに1行で明記）。手動で更新する場合も同じ手順を踏む。
将来の方向性（2026-12-02本人意向、未実施）: 取り込みが数日安定したら、チャットの朝配信は全文形式（動画紹介・表現・対訳md添付）をやめて結果報告だけの薄い形にし、学習内容の置き場はアプリ側に寄せる。実装は本人の別途指示で進める。

前提: Muse 側の毎朝配信（cron `english-listening-daily-video`）が、その日の対訳md・配信履歴・単語ログを更新していること。

1. Muse 側で当日分の対訳md（`~/workspace/your_files/english-bilingual/english-bilingual-YYYY-MM-DD.md`）、
   `delivered-videos.md`、`vocab-log.md` が最新であることを確認する。
2. `python3 tools/fetch-subtitles.py` を実行し、英語字幕のキャッシュ（`.cache/subtitles/<videoId>.json`）を更新する。
   未取得の動画だけが対象（成功は恒久キャッシュ、失敗は24時間再試行しない）。キャッシュはローカルのみでリポジトリに入れない。
   取得方式は youtubei player API（ANDROID文脈）→ 署名付き timedtext を `fmt=json3` で取得（詳細はスクリプト冒頭の経緯メモ）。
   出口IPへのレート制限（LOGIN_REQUIRED）が断続的に返るため、スクリプトは指数バックオフで再試行する。急いで連打しないこと。
3. `node tools/build-data.mjs` を実行し、`data.json` を再生成する（標準出力に件数サマリが出る）。
   字幕キャッシュのある区間は字幕文で全文化され、対訳mdの訳・語注はマッチした字幕文へ移る（移せなかった対訳文は `mdOnly` フラグ付きで残る。アプリでは「字幕に一致なし（実在未確認）」と表示し、カード表示の自動切替からは外す。2026-12-01 に、対訳md由来の文が実際の字幕に存在しない実例を確認したための措置）。
4. `node tools/check-data.mjs` で、訳・語注が対訳mdから1件も失われていないこと等の突き合わせが全 PASS であることを確認する。
5. `node tools/smoke-test.mjs` でスモークチェックが全 PASS であることを確認する。
6. `data.json`（と、必要なら `index.html` / `tools/`）をリポジトリへ push する。Pages が自動公開する。

注意: build-data.mjs は対訳mdのある日を正とし、配信履歴側の同日分は使わない。対訳mdのない古い日（〜2026-11-18）は配信履歴から文なし区間として補完される（字幕が取れれば文は付く）。

メタ情報（タイトル日本語訳・動画の一言解説・区間の話題）: `tools/meta-extra.json`（{videos: {videoId: {titleJa, about}}, segments: {segmentId: {topic}}}）があれば build-data が data.json にマージし、アプリのリストに表示される（メタのない区間は表示を省略）。内容はタイトルと字幕に基づいて書くこと（創作禁止）。日次取り込みでの自動生成は配信cron（`english-listening-daily-video`）の取り込み手順に組み込み済み（2026-12-06）。過去分の一括バックフィルはしない（2026-12-06 本人決定）ため、メタの収録範囲は 2026-12-01 以降が基本（同じ動画の再配信区間には動画メタが効く）。

## 6. 同期プロトコル（progress.json）

- ローカルの正は IndexedDB。同期はそのスナップショットの push/pull であり、リアルタイム同期ではない。
- 同期先: `{username}/english-listening-app-data`（Private）の `progress.json` 1ファイル。設定画面で owner/repo の上書きが可能（任意）。
- 認証（ユーザー決定）: **トークンはアプリ側に保存しない。**
  - 設定画面の `<form>`（username フィールド `autocomplete="username"`、token フィールド `type="password" autocomplete="current-password"`）で入力する。
  - ブラウザのパスワード保存・自動入力に委ねる。再訪時は自動入力で1タップが前提。
  - トークンはセッション中メモリにのみ保持し、ページを閉じたら消える。IndexedDB・localStorage・同期ファイルのどこにも書かない。
  - 必要スコープ: fine-grained personal access token、対象リポジトリ限定、**Contents: Read and write**。
  - 未ログイン時は完全オフライン動作（同期なし）でよい。
- 手順:
  - 起動時ではなく、フォーム送信（同期有効化）時に pull する: Contents API `GET /repos/{owner}/{repo}/contents/progress.json`。
  - 進捗が変わったら debounce（3秒）して push する。push は「GET で最新 sha と中身を取得 → マージ → `PUT`（sha つき）」。sha 不一致（409/422）なら1回だけ再試行する。
  - 手動同期ボタン（設定画面「今すぐ同期」）も同じ push 経路。
- 競合ルール: **レコード単位で `updatedAt`（epoch ミリ秒）が新しい方を勝ち**とする。
  - `seg` / `drill` はキーごとに updatedAt 比較。`sessions` は追記専用なので id の和集合。`lightDay` は updatedAt 比較。
  - マージ実装は `Core.mergeStates`（index.html 内）。変更する場合は smoke-test のマージ検証も更新すること。
- 同期の状態・最終同期時刻は設定画面にだけ出す。学習画面（キュー／学習／ドリル／履歴）にトークンや同期の詳細を出さない。

## 7. スキーマ

### data.json（生成物。手で編集しない）

```jsonc
{
  "generatedAt": "ISO日時",
  "generator": "tools/build-data.mjs",
  "notes": ["データの前提（抜粋であること等）"],
  "segments": [{
    "id": "2026-12-01-D7vlRUuC9A0-0",   // {date}-{videoId}-{startSec}
    "date": "2026-12-01",
    "slot": "fighting-game",            // fighting-game|music|rotation|daily-conversation|main|other
    "slotLabel": "格ゲー",               // 表示用ラベル（配信時の枠名）
    "channel": "Sajam",                 // 配信履歴由来の区間は null のことがある
    "title": "...", "videoId": "D7vlRUuC9A0",
    "startSec": 0, "endSec": 120,       // 秒。概略
    "chapter": "Rules & Intro",         // なければ null
    "hasTranscript": true,              // 文が1件以上あるか（false = 文なし。ステップ2は「対訳なし」表示）
    "captionTrack": "asr",              // 字幕の出所: "manual" | "asr" | null（字幕マージなし）
    "fullSubtitles": true,              // 字幕で全文化された区間か（captionTrack があれば true）
    "sentences": [{ "tSec": 16, "en": "...", "ja": "...",   // ja は null あり（字幕文で対訳mdに対応文がないもの。訳は作らない）
                    "notes": [{ "text": "...", "meaning": "...", "dailyVocab": false }] }],
    "dailyVocab": [{ "text": "...", "meaning": "..." }],  // 語注の「今日出会う単語」印から抽出
    "source": "bilingual"               // bilingual|delivered
  }],
  "bonuses": [{ "date": "...", "videoId": "...", "title": "...", "label": "..." }],  // 長尺おまけ（学習対象外リンク）
  "vocab": [{
    "id": "v1", "date": "2026-11-10", "text": "grey life", "meaning": "...",
    "extraNote": "",                    // ログの継続行（ニュアンス追記）
    "sourceType": "video",              // video|chat|other
    "sourceVideoId": "g-N2gsky7qo",     // video のときのみ。それ以外は null（=「出典で聞く」を出さない）
    "sourceSec": 115,                   // ログに時刻があるときのみ。それ以外は null（区間開始で代替）
    "sourceLabel": "元の出典表記",
    "encounterCount": 1
  }]
}
```

### progress.json（同期スナップショット = IndexedDB の `state` キーの中身）

```jsonc
{
  "version": 1,
  "seg":   { "<segmentId>": { "rung": 0, "nextDue": "2026-12-02", "lastRating": "lost",
                              "lastDate": "2026-12-01", "missed": ["塊"], "unknownWords": ["語"], "prevMissed": [], "updatedAt": 1730000000000 } },
  "drill": { "<vocabId>":   { "rung": 0, "nextDue": "2026-12-04", "fmt": 1, "last": "got", "updatedAt": 1730000000000 } },
  "sessions": [{ "id": "s...", "segId": "...", "at": "ISO日時", "date": "2026-12-01",
                 "rating": "got|half|lost", "missed": ["塊"], "unknownWords": ["語"], "correctedChunks": 0, "improved": false }],
  "lightDay": { "date": "2026-12-01", "on": false, "updatedAt": 1730000000000 },
  "exportedAt": "ISO日時"   // push 時に付ける。マージ対象ではない
}
```

- `rung`: 0..3 がラダー段（間隔は [1,3,7,14] 日）、4 = 卒業（nextDue は null）。
- IndexedDB の他のキー: `syncMeta`（最終同期時刻・状態。認証情報は含まない）。**トークンのキーは存在しない**（§6）。

## 8. 禁止事項

- トークン・秘密情報をリポジトリ、コード、data.json、progress.json に書かない。同期ファイルに認証情報を含めない。
- 進捗の保存先を localStorage に戻さない（容量・構造化・保持の堅牢性のため IndexedDB が正。使えない環境ではメモリ内のみ＋画面通知が仕様）。
- YouTube プレイヤーに overlay / shield / facade / postMessage による再生制御などの仕掛けを足さない。素の埋め込み＋ IFrame API（playsinline=1、区間 start/end、文タップ seek、速度、ループ）が仕様。Space 版の失敗の二の舞を踏まない。
- 学習プレイヤーを区間ごとに生成・破棄しない。学習画面は常設レイヤー（`#study-layer`）に置き、プレイヤーは初回だけ生成して使い回し、閉じる操作は pause のみとする。iframe の DOM 内移動もしない（理由: WebKit は iframe の移動でリロードするため／実機で分単位の起動ストールを確認済み。経緯: `docs/decisions/2026-12-02-player-reuse.md`）。
- 設計判断の経緯は `docs/decisions/` に1件1ファイルで残す。AGENTS.md にはルールとリンクだけを書く。
- 学習データを創作・補完しない（セリフ、訳、語注、単語、時刻）。原ソースにないものは「なし」として扱う。
- ステップ1（字幕なし視聴）より前に訳・視聴前表現・単語を出す変更をしない（学習設計の正典 §1-3）。
- 進歩指標を学習時間・連続日数・ストリークに変えない。数えるのは訂正カウントのみ。

## 9. 検証ハーネス（tools/）

前提: Node.js（v24 で確認）。追加依存なし。

```bash
node tools/check-data.mjs   # data.json のスキーマ・件数を生成元ファイルと突き合わせ
node tools/smoke-test.mjs   # ローカルサーブ確認 + VM上でアプリを実行してスモークチェック
```

- check-data.mjs: 区間・文・単語のスキーマと、生成元（対訳md のセクション数・文ブロック数、単語ログの項目行数）との件数一致を検証する。
- smoke-test.mjs: python3 の http.server でサブパス配信を再現し、index.html のインラインスクリプトを Node VM（偽DOM・偽IndexedDB・偽YouTube API）で実行して、
  起動→キュー描画→学習フロー（ステップ1で訳が出ないこと、タップ開示、思い出し、評価、再会と訂正カウント）→ドリル1問→ラダー計算サンプル→同期マージ/base64 を検証する。
- **検証できないもの**: YouTube の実際の再生（この環境からは確認不能）。デプロイ後に実機（iPhone Safari）で1区間再生して初めて確認できる。MANIFEST.md の未検証事項を参照。
- **TZ注意（2026-12-05確認）**: このVMはUTCのため、朝7:30 JSTの実行時はUTCで前日になる。smoke-testの「キューに最新配信分が出る」は todayStr()（ローカル日付）で判定するため、`TZ=Asia/Tokyo node tools/smoke-test.mjs` で実行すること（付けないと前日扱いになり失敗する）。check-data / build-data は日付に依存しない。対訳mdの文ブロックは build-data の字幕文区切り（16秒／200文字／句読点）に合わせて分割すること。区切りと合わないと訳なし文が出て check-data が FAIL する（2026-12-05に2文で発生し、md側を分割して解消）。

## 10. STATUS（2026-12-02 時点）

完了:
- 静的版アプリ本体（index.html）と実データの data.json を生成し、ハーネス全 PASS。
- データ: 区間101件（対訳md由来44件、配信履歴のみ57）、文1,739件（全区間フル字幕化・全文化訳つき）、語注553件、単語173件、おまけ9件。
- 進捗保存は IndexedDB＋navigator.storage.persist() リクエスト実装済み。
- GitHub 同期（progress.json、メモリ内トークン＋フォーム認証）実装済み。同期先リポジトリ `ko-sho/english-listening-app-data` は作成済み。実トークンでの疎通も 2026-12-01 に実機で確認済み（設定画面に「同期済み」表示、最終同期 18:45）。これで実機未検証はゼロ。
- IndexedDB の永続化（storage.persist）は Safari タブでは「未許可」だったが、ホーム画面に追加して開くと「許可済み」になった（2026-12-01 本人確認）。
- YouTube 再生は 2026-12-01 にユーザー本人が実機（GitHub Pages版）で確認済み。
- UI改善（2026-12-01）：ボトムタブをアイコン＋短ラベル化し4タブ（キュー／ドリル／履歴／設定）に変更。学習パターンは今日のキューのヘッダの ⓘ アイコンから開く。「過去の配信から選ぶ」専用ビュー（配信日降順・20件/ページのページング、現ページのみ描画）を追加。ピンチズーム抑止（viewport＋gesturestart抑止＋touch-action。Safariタブでは完全には止められずホーム画面利用が主対象）。
- フル字幕化パイプライン（tools/fetch-subtitles.py → .cache/subtitles → build-data マージ）を実装済み。2026-12-02 のリトライ（検証run）で未取得 72動画すべて取得成功（bot判定 0 件、字幕なし 0 件）。区間は 101/101 がフル字幕（手動 2／自動 99）。訳付けも完了：対訳md由来は対訳mdへ文ブロックを追加して移行、配信履歴のみ由来は `tools/ja-extra.json`（{segmentId: [{tSec, en, ja}]}、build-data が字幕マージ後に tSec 照合で適用）を新設。check-data には「訳つき文数 = 対訳md文ブロック数 + ja-extra 適用数」と「フル字幕区間は全文化訳つき」の検証を追加済み。ハーネス全 PASS。なお 2026-12-01 時点ではこのVMの出口IPが YouTube の bot 判定（LOGIN_REQUIRED）を受け、字幕の一括取得は未完了だった。
- 公開リポジトリと Pages は用意済み。2026-12-01 に GitHub API 経由で単位コミット（index.html / data.json / tools/ / AGENTS.md・MANIFEST.md / README の5コミット）し、Pages への反映を確認済み（サイト・data.json とも 200、タイトル「英語リスニング学習」）。
- 同期先 Private リポジトリ `ko-sho/english-listening-app-data` は作成済み。
- 日次データ更新の自動化（2026-12-02）: 配信cronの末尾に §5 の取り込み手順（字幕取得→build-data→ハーネス→版スタンプ更新→単位コミット→Pages確認）を組み込み済み。同日朝に手動で 12/2 配信分を取り込み（区間97→101件、単語170→173件、コミット d49b675、Pages反映確認済み）。

残タスク:
- [x] デプロイ後、実機で YouTube 再生を確認する → 2026-12-01 にユーザー本人が GitHub Pages版でのブラウザ内再生を確認済み。
- [x] 同期用 fine-grained PAT（対象: english-listening-app-data、Contents: Read and write）で pull/push を実地確認する → 2026-12-01 実機で「同期済み」を確認済み。
- [x] フル字幕の一括取得（全101区間）。2026-12-01 は bot 判定で未完了だったが、2026-12-02 のリトライで 72/72 動画を取得し 101/101 区間がフル字幕化、訳付けも完了（全 1,739 文に訳つき）。
- [x] 日次更新の運用開始（§5）→ 2026-12-02 に配信cron（english-listening-daily-video）の末尾へ取り込み手順を組み込み、自動化済み。
- [x] プレイヤー起動ストールの解消（2026-12-02、版 20261202-1020 で実機確認済み・クローズ）: 現行形は常設レイヤー＋プレイヤー使い回し。読み込み中表示・preconnect・再読み込み導線・Referrer/origin 明示・nocookie ホスト生成を含む。経緯: `docs/decisions/2026-12-02-player-reuse.md`。
- [ ] （任意）Space 版のアプリ内取り込みジョブ・Space 自体の扱いは別途判断（本プロジェクトの対象外）。
