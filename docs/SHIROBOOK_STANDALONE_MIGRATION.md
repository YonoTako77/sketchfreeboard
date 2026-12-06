# ShiroBook 独立リポジトリ切り分け・移行ガイド

ShiroBoard リポジトリから **ShiroBook** を完全独立した GitHub リポジトリ・別 URL・独立 PWA として立ち上げるための運用手順書です。

---

## 1. 新規 GitHub リポジトリの作成と初期プッシュ

ローカル環境で現行 ShiroBoard リポジトリの最新 `main` を新規リポジトリ（例: `shirobook`）へ複製します。

```bash
# 1. GitHub 上で空の新規リポジトリ（例: shirobook）を作成（README/.gitignore なし）

# 2. 現行リポジトリから作業コピーを作成して新リポジトリへプッシュ
git clone --single-branch --branch main https://github.com/<YOUR_USER>/<SHIROBOARD_REPO>.git shirobook-standalone
cd shirobook-standalone
git remote set-url origin https://github.com/<YOUR_USER>/shirobook.git
git push -u origin main
```

### GitHub Pages の有効化
1. 新リポジトリ（`shirobook`）の **Settings → Pages** を開く。
2. **Build and deployment → Source** を **GitHub Actions** に変更する。

---

## 2. 別チャットへの接続と独立化プロンプト

新しい AI Studio チャットを作成し、手順 1 で作成した **`shirobook` リポジトリを接続** したうえで、以下の要件を指示して独立化を完了します。

```text
このリポジトリは ShiroBoard から複製した「独立版 ShiroBook」専用リポジトリです。
以下の要件で完全独立アプリ・独立PWAへリファクタリングしてください。

1. ShiroBook専用化と不要コード整理
- アプリモード分岐（#/board vs #/sketchbook、appMode、ShiroBoard切替ボタン、移行ガイドモーダル）を撤去し、起動時から常にShiroBook単体で動作させる。
- 無限ボード専用UI・ロジック（BoardLibraryDrawer、BoardResolutionModal、無限ボード用タイルDB操作、無限ボード書き出しなど）を削除し、軽量化する。
- 描画エンジン、ブラシスタジオ、カスタムブラシ、最大50レイヤー、選択範囲、画像トリミング、グラデーション、定規、ショートカット（ペンキーによるカスタムブラシ往復復帰を含む）、OSフォルダ直結/OPFS保存、ページ一覧、PDF印刷、.shirobook 入出力はすべて保持する。

2. ストレージ名前空間の完全分離（同一ドメインGitHub Pages衝突防止）
- カスタムブラシ＆フォルダ用に独立した軽量IndexedDB（DB名: shirobook-app-db）を新設し、shiroboard-offline-db への依存を完全に切る。
- ShiroBook用ストレージ識別子を以下に更新する：
  - FSハンドルDB: shirobook-app-fs-handles
  - フォールバックDB: shirobook-app-fallback-db
  - OPFSワークスペース: shirobook-app-workspace
- localStorage キーをすべて shirobook-* プレフィックスへ変更する（dock-pos / dock-brush-folder / stylus-only / global-pressure / tool-profiles / history-limit / ruler-settings / shortcuts / custom-gradients / gradient-settings）。

3. 旧ShiroBoardからの設定＆カスタムブラシ互換インポート
- .shirobrush のインポートを維持しつつ、旧ShiroBoardで書き出した .shiroboard バックアップファイルを選択した場合に「カスタムブラシ・フォルダ・ショートカット・筆圧カーブ・カスタムグラデーション・ツールプロファイル」のみを選択的にインポートできる設定移行モーダルを用意する（無限ボード本体は無視）。

4. 専用PWAブランド・アイコン・設定刷新
- ShiroBook専用のモノクローム幾何学アイコン（見開き／綴じ背モチーフ）を新規作成し、public/icon.svg、apple-touch-icon.png (180x180)、pwa-192x192.png、pwa-512x512.png、セーフゾーン12〜15%付き pwa-maskable-512x512.png を生成・差し替える。
- vite.config.ts の manifest（name: 'ShiroBook — スケッチブック', short_name: 'ShiroBook', id: base, start_url: base, scope: base）と workbox（cacheId: 'shirobook-pwa', runtimeCaching の cacheName を shirobook-* へ分離, cleanupOutdatedCaches/clientsClaim/skipWaiting 維持）を更新する。
- index.html、metadata.json、package.json、.github/workflows/deploy-pages.yml の名称・説明をすべて ShiroBook 専用へ更新する。
- PWAInstallButton を ShiroBook 向けに確認し、npm run lint と npm run build がエラーゼロで通ることを検証する。
```

---

## 3. 現行 ShiroBoard 側への新 URL 反映

独立版 ShiroBook の公開 URL（例: `https://<YOUR_USER>.github.io/shirobook/`）が確定したら、**現行 ShiroBoard リポジトリ側** で以下を設定します。

1. ShiroBoard リポジトリの **Settings → Secrets and variables → Actions → Variables** を開く。
2. **New repository variable** を作成する：
   - Name: `VITE_SHIROBOOK_URL`
   - Value: `https://<YOUR_USER>.github.io/shirobook/`
3. **Actions → Deploy ShiroBoard to GitHub Pages → Run workflow** で再デプロイする。

これにより、現行 ShiroBoard のドックメニューと旧 ShiroBook 画面に「独立版 ShiroBook を開く」リンクと移行バナーが自動で有効化されます。

---

## 4. 移行後の動作確認チェックリスト

- [ ] macOS Chrome / iPad Safari で **ShiroBoard と ShiroBook を両方 PWA インストール** し、別アイコン・別アプリとして並存起動できる
- [ ] 片方でショートカットやドック位置を変更しても、もう片方の設定に影響しない（同一オリジン分離）
- [ ] OS フォルダ連携ユーザー：新 ShiroBook で既存ローカルフォルダを選択し全冊子が開く
- [ ] ブラウザ保存ユーザー：旧 ShiroBook の「移行ガイド」から `.shirobook` と `.shirobrush` / 設定バックアップを書き出し、新 ShiroBook で取り込める
- [ ] 機内モード（オフライン）でも ShiroBook 単体で起動・描画・保存できる

---

## 5. 将来の仕上げ（任意・移行完了後）

すべての既存冊子と設定を新 ShiroBook へ移し終えたら、現行 ShiroBoard リポジトリから旧 `#/sketchbook` 関連コードを削除し、`VITE_SHIROBOOK_URL` への外部リンクのみを残すクリーンアップを行えます。
