# kaito-abema デプロイ手順（Render / Vercel / GAS）

## 1. Render

リポジトリ直下に `render.yaml` を配置済みです。

1. GitHub にリポジトリを push
2. Render で **New + → Blueprint** を選択してリポジトリを接続（または Web Service を手動作成）
3. 手動作成時の設定:
   - **Build Command**: `npm ci --include=dev && npm run build:render`
   - **Start Command**: `npm run start:render`
   - **Health Check Path**: `/api/health`
   - **Environment Variables**: `NODE_ENV=production`（任意で `ABEMA_TOKEN`）

## 2. Vercel

リポジトリ直下に `vercel.json` と `api/index.js` を配置済みです。

1. GitHub にリポジトリを push
2. Vercel で **Add New → Project** を選択してリポジトリをインポート
3. `vercel.json` の設定（`buildCommand: npm run build:vercel`, `outputDirectory: dist`, `/api/*` → `/api/index`）が自動適用されます
4. 任意で Environment Variables に `ABEMA_TOKEN` を設定して Deploy

## 3. Google Apps Script (GAS)

`gas/` フォルダに以下を生成済みです（表記・UI・機能・デザインは本体と完全同一）:

- `gas/Code.gs`
- `gas/index.html`（React + Tailwind + HLS.js を単一ファイル化し、`google.script.run` へ自動接続）
- `gas/appsscript.json`

再ビルドコマンド:

```bash
npm run build:gas
```

デプロイ手順:

1. https://script.google.com/ で新しいプロジェクトを作成
2. `コード.gs` の内容を `gas/Code.gs` に置き換え
3. **ファイルを追加 → HTML** でファイル名を `index` にし、`gas/index.html` の内容を貼り付け
4. 任意: プロジェクト設定で **「appsscript.json」マニフェストファイルをエディタで表示する** を有効にし、`gas/appsscript.json` の内容に置き換え
5. 任意: スクリプト プロパティに `ABEMA_TOKEN` を追加（VODキーワード検索・詳細取得用）
6. **デプロイ → 新しいデプロイ → 種類: ウェブアプリ**（実行ユーザー: 自分 / アクセスできるユーザー: 全員）でデプロイ

※ GAS版も外部のChoco-Abemaサーバー等は一切使用しません。
