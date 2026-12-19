# Drive撮影

スマホで写真を撮ると、あらかじめ指定した Google ドライブのフォルダへ自動保存する PWA（ホーム画面に追加して使うアプリ）。

## セットアップ（初回のみ）

### 1. Google OAuth クライアントIDを作る
1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトを作成
2. 「APIとサービス」→「ライブラリ」→ **Google Drive API** を有効化
3. 「OAuth 同意画面」→ 外部 → 自分のメールを「テストユーザー」に追加
4. 「認証情報」→「認証情報を作成」→ **OAuthクライアントID**（種類: ウェブアプリケーション）
5. 「承認済みの JavaScript 生成元」に、アプリを公開するURL（例 `https://<user>.github.io`）を追加
6. 発行された `...apps.googleusercontent.com` をコピー

### 2. 公開（HTTPS 必須。カメラ利用のため）
GitHub Pages など任意の静的ホスティングにこのフォルダをそのまま置く。

### 3. スマホで設定
1. URLを開き、iPhone は「共有→ホーム画面に追加」、Android は「インストール」
2. ⚙ でクライアントIDを入力し、「保存先 Drive フォルダ」ボタンから Drive のフォルダを選択
   （マイドライブ／共有アイテムを階層でたどれ、新規フォルダも作成可。`config.js` の `CLIENT_ID` は初期値になります）
3. シャッターを押す → 初回のみ Google ログイン → 以後は撮影すると自動でフォルダへ保存

## 補足
- スコープは `drive`（既存フォルダへ書き込むため）。個人利用・テストモード想定。
- カメラが使えない場合は 📁 ボタンで標準カメラアプリから撮影できます。
- 失敗した写真は一覧の「再送」ボタンで再アップロードできます。
- ローカル確認: `python3 -m http.server 8000` → `http://localhost:8000`（localhost はHTTPSなしでも動作）
