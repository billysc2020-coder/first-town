# フォトアップローダー (PWA)

スマホで撮影/選択した写真を、Google ドライブの指定フォルダへアップロードするアプリです。
サーバー不要の静的サイトで、ホーム画面に追加するとアプリとして使えます。

## セットアップ

### 1. OAuth クライアントIDを作る(1回だけ)
1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクト作成
2. 「APIとサービス」→「ライブラリ」→ **Google Drive API** を有効化
3. 「OAuth同意画面」→ 外部 → 自分のGoogleアカウントを「テストユーザー」に追加
4. 「認証情報」→「OAuthクライアントIDを作成」→ **ウェブアプリケーション**
   - 承認済みの JavaScript 生成元に、このアプリを公開するURL(例 `https://<ユーザー名>.github.io`)を追加
5. 発行された クライアントID を `config.js` の `CLIENT_ID` に貼る(またはアプリの「設定」で入力)

### 2. HTTPSで公開する
`photo-uploader/` フォルダをそのまま GitHub Pages / Netlify / Cloudflare Pages などに置きます。
(ローカル確認: `python3 -m http.server 8080` → `http://localhost:8080`)

### 3. スマホで開く
URLを開き「ホーム画面に追加」。初回アップロード時にGoogleログインの許可画面が出ます。

## 仕様
- 📸 撮影 / 🖼 ギャラリー複数選択 → 一括アップロード(進捗表示、失敗分の再送可)
- 保存先フォルダID: `1k92XoilLgMt_wJXaQ_4RHCjKEqkgptgO`(`config.js` または設定画面で変更可)
- ファイル名: `撮影日時_元ファイル名`
- スコープ: `drive`(既存フォルダへの書き込みに必要。`drive.file` では既存フォルダに入れられません)
