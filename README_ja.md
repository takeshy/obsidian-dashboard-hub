# Dashboard Hub

[English](README.md) | [日本語](README_ja.md)

Dashboard Hubは、Obsidian Bases、ファイル、Kanban、Calendar、Timeline、Webページ、
読書メモ、暗号化ファイルを1つの画面にまとめるプラグインです。Kanbanカードの移動や
メモの保存など、対応する操作を日付ごとのMarkdownへ記録することもできます。

![Kanban、Calendar、Timelineウィジェットを配置したDashboard Hub](docs/images/dashboard-overview.png)

AIアカウント、APIキー、外部データベースがなくても動作します。

## アクティビティTimeline

Timelineには直接投稿でき、タグ、Wikiリンク、ピン留め、フィルター、画像添付を使えます。
モバイルでは投稿欄の外をタップしても、同じウィジェットで同じTimelineを開いている間は **下書きを再開** から本文・画像・返信先を復元できます。投稿欄の × を押すか、別のTimelineに切り替えると下書きを破棄します。
投稿の **返信** からスレッドで会話できます。返信は日付をまたいでも同じスレッドにまとまり、折りたたみ表示できます。
AI Hubを連携して `@ai 質問内容` と投稿・返信すると、AIがスレッドの会話を参考に返信します。
AI返信は通常のMarkdownとして保存されます。生成に失敗しても質問は残り、**AIに質問 / 再試行** で再実行できます。
AI Hubの標準テキストモデルを使い、Vault全体ではなくスレッドの本文をAIへ渡します。
次の操作は自動記録にも対応しています。

| 操作 | Timelineに記録される内容 |
| --- | --- |
| Kanbanカードを別の列へ移動 | ボード名、ノートへのリンク、`変更前の状態` → `変更後の状態` |
| Calendarの予定日を変更 | 予定の概要、`変更前の日付` → `変更後の日付` |
| 読書メモを作成・編集・削除 | 操作、元文書へのリンク、引用を含むメモ |
| 自分で投稿を書く | メモ、取り組んでいること、考えを変えた理由など、書いた内容そのもの |

![Calendarの予定と自動記録された読書メモを表示するTimeline](docs/images/dashboard-timeline.png)

記録先は `<Base directory>/Timeline/<name>/YYYY-MM-DD.md` で、1日1ファイルです。
Calendarは指定したTimelineの予定と投稿を月表示します。メモ、Kanban、Calendarの
自動記録先は、設定の **Activity Timeline name** で変更できます。初期値は `Timeline` です。
Calendarでは、ウィジェットを開いている間、入力途中の予定と時刻を日付ごとに保持します。元の日付に戻ると入力を再開できます。

### Blueskyへ投稿

Timelineの投稿にある **Bluesky** ボタンから、そのスレッドを
[Bluesky](https://bsky.app) に公開できます。公開する投稿を選ぶと、投稿される形がその場で表示されます。
返信の順序、長文の分割、画像添付は自動で処理されます。コード・表・コールアウト・数式を含む投稿は、
投稿ごとに **画像** を選ぶと表示どおりの画像として公開できます（本文にはリンクだけが残ります）。設定の **Bluesky** をONにして、ハンドルと、
[Blueskyのアプリパスワードページ](https://bsky.app/settings/app-passwords) で作成した
アプリパスワードを設定画面で指定し、**接続確認** を押してください。確認に成功するとボタンが表示されます。パスワードはObsidianのシークレット
ストレージに保存され（Obsidian 1.11.4以降）、Blueskyでいつでも失効できます。

## Secret Manager

APIキーやトークンなどを `.encrypted` ファイルとして保存します。標準の保存先は
`Secrets/` です。名前や公開メタデータで検索でき、値のコピーと編集に対応しています。
入力したパスワードはセッション中だけメモリに保持します。

暗号化にはハイブリッド方式を使います。公開鍵があればパスワードなしで暗号化できますが、
復号にはパスワードで保護された秘密鍵が必要です。専用のパスワードマネージャーを
置き換えるものではありません。

## 読書メモ

FileウィジェットでPDF、EPUB、Markdownノートを開き、選択した文章を引用付きメモとして
保存できます。メモパネルを開くと保存範囲がハイライトされ、メモから引用元へ移動できます。
MemoListではファイル名・パス・メモ本文・引用文を横断検索できます。本文や引用の検索結果を選ぶと、該当するメモが強調表示されます。元文書が見つからない場合も、選択したメモファイルの内容を確認できます。メモの作成、編集、削除はTimelineにも記録されます。

![PDFからリンク付き読書メモを作成](docs/images/dashboard-memos.gif)

## ダッシュボードとレイアウト

ウィジェットは移動、リサイズ、最大化、個別設定が可能です。レイアウトのUndo・Redo、
行または列への均等配置にも対応しています。小さい画面向けのレイアウトは自動生成され、
変更内容は随時保存されます。

![ダッシュボード上のウィジェットを再配置](docs/images/dashboard-arrange.gif)

ダッシュボードはYAML形式の `.dashboard` ファイルです。ほかのVaultファイルと同様に、
内容の確認、バージョン管理、検索、バックアップができます。

## ウィジェット

| ウィジェット | ダッシュボードに追加される機能 |
| --- | --- |
| **Timeline** | 他のウィジェットによる自動記録と自分の投稿をまとめたアクティビティログ。タグ、Wikiリンク、ピン留め、フィルター、画像添付に対応します。 |
| **Calendar** | Timelineの予定とアクティビティを月間表示へまとめます。予定日の変更もTimelineへ記録します。 |
| **Kanban** | frontmatterのステータスでノートを分類します。Taskには期限、チェックリスト、説明、Vault内の添付ファイルを持たせられ、完了列への移動時に終了日を自動設定します。LLM連携中は自然文から複数Taskを作成できます。カードの移動は元ノートを更新し、変更を記録します。 |
| **Secret Manager** | パスワード保護された `.encrypted` ファイルを検索、解除、コピー、その場で編集できます。secretごとのメタデータにも対応します。 |
| **File** | Markdown、テキスト、HTML、画像、PDF、EPUB、コード、CSVなどを表示します。プレーンテキストは直接編集でき、PDF、EPUB、Markdownでは引用と結び付いたメモを作成できます。 |
| **MemoList** | 設定したBase directory以下に保存された読書メモの検索可能な一覧です。 |
| **Base** | Obsidian標準のBasesをテーブル、カード、リスト、カンバンで表示し、先頭ビューを編集できます。標準カンバンにはObsidian 1.14以降が必要です。 |
| **Web Embed** | 埋め込み可能なHTTPまたはHTTPSページを表示し、ブラウザーで開くリンクも提供します。 |
| **Workflow** | 連携したHubのWorkflowを実行し、MarkdownまたはHTMLの出力をダッシュボードへ保持します。 |

Kanban設定の **完了列** では、自動判定のほか、完了扱いにする列を1つ指定できます。**なし** を選ぶと、既存の完了日をそのまま残し、完了日を自動更新しません。
タスクの編集中に元ノートが変更された場合は、上書きを止めて入力内容を残します。読書メモも、同じメモが変更された場合に上書きを防ぎます。

既存のKanbanを標準Basesへ移行するには、Baseウィジェットを追加し、設定の「新しいBaseを作成 → Kanbanボードから作成」で`.kanban`ファイルを選択します。新しい`.base`を`<Base directory>/Bases`に作成し、既存のノート・フィルター・ステータス・列順序・表示フィールドを利用します。元の`.kanban`とノートは削除・変更しません。ダッシュボードに埋め込まれた旧形式のボードは、ダッシュボードを開くと`.kanban`へ変換されるため、その後コピーできます。移行したBaseを確認してから、旧Kanbanウィジェットを削除してください。

標準カンバンでは列の別名、カードの手動順序、本文プレビュー、専用タスク編集、Timeline・開始日・終了日の自動記録は引き継がれません。ノートの本文・チェックリスト・添付・既存の日付は残ります。未指定のステータス値は個別の列になります。コピー時点の列を保存するため、新しいステータス値の列は標準のGroupメニューで追加してください。グループ化するプロパティを変更すると、以前の列順序・表示指定は解除されます。

ランチャーからDashboard、Workflow、Timeline、Calendar、MemoList、Kanban、
Secret Managerを直接開けます。

![各アクティビティツールを直接開くDashboard Hubランチャー](docs/images/dashboard-launcher.png)

## はじめる

1. Dashboard Hubをインストールして有効にします。Obsidian 1.10.0以降が必要です。
2. リボンのロケットランチャーを開くか、コマンドパレットから
   **Dashboard Hub: Create dashboard** を実行します。
3. **Add widget** を選択して設定し、目的の場所へ移動またはリサイズします。

標準の **Base directory** は `Dashboards` です。プラグイン設定から変更できます。
新しいダッシュボードと関連ファイルは次の場所に保存されます。

```text
Dashboards/
├── *.dashboard             # YAML形式のダッシュボード定義
├── Bases/                  # Obsidianの.baseファイル
├── Kanbans/                # 再利用可能な.kanban定義
├── Memos/                  # 読書メモ
└── Timeline/<name>/        # 1日1ファイルのアクティビティログと添付ファイル
```

Secret Managerは標準では `Secrets/` 以下の `.encrypted` ファイルを使用します。
Base directoryを変更しても既存ファイルは移動されません。

インターフェースは英語、日本語、スペイン語、フランス語、中国語、韓国語、ポルトガル語、
イタリア語、ドイツ語に対応しています。

## オプション：AI機能を追加する

AI機能は任意です。Obsidianのコミュニティプラグインから、次のいずれかを追加できます。

**[Gemini Helper](https://github.com/takeshy/obsidian-gemini-helper)**、
**[Local LLM Hub](https://github.com/takeshy/obsidian-local-llm-hub)**、または
**[LLM Hub](https://github.com/takeshy/obsidian-llm-hub)**

連携プラグインはAIモデルを提供します。選択範囲や読書メモについての質問、Baseの
生成・編集、Timeline投稿の書き換え、Workflowの作成・編集・実行に利用できます。

Dashboard HubはBase directoryとアクティビティTimeline名を連携プラグインへ渡します。
日付を指定した質問では、履歴全体ではなく該当日のMarkdownファイルだけを読み取ります。

## ソースからインストール

```bash
npm install
npm run build
```

`main.js`、`manifest.json`、`styles.css` を次のディレクトリへコピーします。

```text
<your-vault>/.obsidian/plugins/dashboard-hub/
```

Obsidianを再読み込みし、コミュニティプラグインから **Dashboard Hub** を有効にします。

## 開発

```bash
npm test     # vitest
npm run build
```

## ライセンス

MIT
