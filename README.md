# preview-host（別オリジンプレビュー配信ホスト）

browser-ide の「フォルダをプレビュー配信」を、IDEとは別オリジンで実行するための
最小構成。Service Worker + コントローラページの静的サイト（GitHub Pages配信）に、
前段のCloudflare Worker（`worker.js`）でCOEP/CORPヘッダを付ける。

## 目的: Safariでプレビューホストを使えるようにする

IDE（`https://staticode.f5.si/`）はcross-origin isolation下で動き、
WebKit（Safari）ではCOEPが `require-corp` になる。この場合、別オリジンの
iframe（隠しコントローラ、プレビュー表示）は、埋め込まれる文書自身が

- `Cross-Origin-Embedder-Policy: require-corp`
- `Cross-Origin-Resource-Policy: cross-origin`（またはsame-site）

を返さないとブロックされる。Chromium/Firefoxは `credentialless` 属性で
回避できるが、Safariはcredentialless未対応のため、ヘッダの無い現行構成では
Safariでプレビューホストが使用不可だった。GitHub Pagesはカスタムヘッダを
設定できないため、前段のCloudflare Workerが実ヘッダを付ける。
将来CircuitJS1等の別オリジンiframe埋め込みサイトを作る場合も、
同じ構成（前段WorkerでCOEP/CORP付加）を流用できる。

## なぜ別オリジンか

同一オリジン版（IDE本体のSWが `./preview/<id>/` を配信）では、配信コンテンツの
JSがIDEと同一オリジンで動くため、ワークスペース（IndexedDB）やIDEのDOMへ
アクセスできてしまう。別ドメイン（`swprev.staticode.f5.si`）に置けば
ブラウザの同一オリジンポリシーで隔離される。

注意: `aokpc.github.io` 配下の別リポジトリは同一オリジンなので隔離にならない。
カスタムドメイン（サブドメインでよい）が必要。

## 構成

```
ブラウザ
  └─ swprev.staticode.f5.si（Cloudflareゾーン staticode.f5.si）
       DNS: CNAME swprev -> aokpc.github.io（プロキシ有効・橙雲）
       Workerルート swprev.staticode.f5.si/* → worker.js（ヘッダ付加）
         └─ fetch(request) → オリジン GitHub Pages
              （Hostはswprev.staticode.f5.siのまま。Pagesはカスタム
                ドメインとして認識する。Workerへは再入しない）
```

- 静的サイト本体（`index.html` / `controller.js` / `sw.js` / `mime.js` /
  `config.js` / `CNAME`）は従来どおりGitHub Pagesが配信する。
  `_headers` はCloudflare Pages配信時のみ有効（GitHub Pagesでは無視）
- `worker.js` / `wrangler.toml` も同じリポジトリ直下に置く
  （Pagesからも公開されるが秘密情報は含まない）
- プレビューコンテンツ本体（`/preview/<セッションID>/...`）はSWが
  Cache Storageから配信し、Workerを通らない。SWが付けるヘッダは
  UAで切り替える: WebKit系は `COEP: require-corp`、それ以外は
  `COEP: credentialless`（どちらも `CORP: cross-origin`）。
  WebKitではプレビュー内のCORP/CORS無しクロスオリジン資源が
  ブロックされる（同一オリジン版と同じ制約）

### Workerが付けるヘッダ

| ヘッダ | 値 | 対象 |
|---|---|---|
| `Cross-Origin-Resource-Policy` | `cross-origin` | 全応答 |
| `Cross-Origin-Embedder-Policy` | `require-corp` | 全応答（文書以外では無視される） |
| `Cache-Control` | `no-cache` | `/`、`*.html`、`*.js`（古いindex/swの残留防止。再検証はETagで304） |

- COOPは付けない（openerが切れ、新規タブ取り込みの通知・referrer前提の
  流れを壊し得る。iframe埋め込み判定にも不要）
- コントローラ文書は同一オリジンのスクリプトしか読まないため、
  COEP: require-corpで塞がれない。SW登録・postMessage同期にも影響しない
- SW未登録時に `/preview/...` へ来た場合のPages 404文書にもヘッダが付くため、
  埋め込み判定でブロックされず404が表示される
- 条件付きリクエストとRangeは透過する。エッジキャッシュは使わない
  （`cacheEverything: false`）

### 方式選定（Transform Rules等との比較）

- **Workerルート（採用）**: ヘッダ付加をgit管理でき（apt-proxyと同じ運用）、
  パス別のCache-Controlや将来のLocation書き換え等のロジックも持てる。
  リクエスト数はWorkers無料枠（1日10万程度）を消費するが、対象は
  コントローラと静的ファイルのみで少量
- Transform Rules（Response Header）: コード不要だが設定がダッシュボード
  のみに残りgit管理できない。パス条件は付けられるが、キャッシュ制御や
  将来の埋め込みサイトへの流用（コード共有）がしにくい。
  どちらもプロキシ有効化が前提なのは同じ
- Cloudflare Pagesへ移行 + `_headers`: ヘッダは付けられるが配信基盤の
  移行そのものが作業になる。pages.dev移行準備として `_headers` は
  追加済みで、Pages化手順は後述「Cloudflare Pages（pages.dev）への
  移行手順」に置く。GitHub Pagesでは `_headers` は無視されるため、
  現行配信（前段Worker方式）には影響しない

## 仕組み

1. IDEが設定 `browser-ide.preview.hostUrl`（既定 `https://swprev.staticode.f5.si/`）
   を読んで、このホストの `index.html` を隠しiframeで読み込む
   （Chromium/Firefoxはcredentialless属性付き。SafariはWorkerの実ヘッダで
   require-corp下でも読み込める）
2. コントローラ（controller.js）がSW（sw.js）を登録し、準備完了をIDEへ通知
3. IDEがフォルダのファイル群をpostMessageで送り、コントローラが
   Cache Storage（`browser-ide-preview-<セッションID>`）へ格納
4. プレビューURL `https://swprev.staticode.f5.si/preview/<セッションID>/` を
   SWがCache Storageから配信（index.html既定、MIME正確、404、Range対応）
5. ライブリロード: IDEが変更ファイルを送ってキャッシュを更新し、
   BroadcastChannelでプレビューページ（SWがHTMLに注入するスクリプト）へ
   通知して再読み込みさせる（パネル表示のみ）
6. 新規タブ表示: credentiallessパーティションのキャッシュはトップレベルから
   見えないため、IDEがファイル群をURLフラグメントでコントローラへ渡し、
   通常パーティションへ取り込んでからプレビューへ遷移する（合計700KBまで）

## デプロイ手順

アカウント側の操作は運用者が行う。順序が重要（Workerを先に置き、
最後にプロキシを有効化する。逆だとヘッダ無しのままCloudflare経由になる
時間が生じるだけで致命的ではないが、確認がしにくい）。

### 1. Workerをデプロイ（apt-proxyと同じGit連携）

Cloudflareダッシュボード → Workers & Pages → 作成 → Workerを
GitHubリポジトリ `aokpc/code-static-prev-host` と連携する:

- 本番ブランチ: `main`
- ルートディレクトリ: `/`
- ビルドコマンド: 空
- デプロイコマンド: `npx wrangler deploy`

`wrangler.toml` のルート定義（`swprev.staticode.f5.si/*`）でデプロイされる。
DNSがまだDNS-onlyの間はルートは発火せず、現行配信に影響しない。
wranglerを直接使う場合も同じで、`npx wrangler login && npx wrangler deploy`。

### 2. SSL/TLSモードをFullにする

Cloudflareダッシュボード → `staticode.f5.si` ゾーン → SSL/TLS →
暗号化モードを **Full** にする（Full (strict) にしない。理由は後述の
証明書更新の注意）。このゾーンでプロキシ有効なのはswprevのみのため、
IDE（DNS-only）とapt-proxy（Workerカスタムドメイン）には影響しない。

### 3. DNSレコードをプロキシ有効（橙雲）にする

`staticode.f5.si` ゾーン → DNS → `swprev` のCNAME
（`aokpc.github.io` 向き）のプロキシ状態を **プロキシ済み（橙雲）** にする。
DNS-only（灰雲）のままではトラフィックがCloudflareを通らず、
WorkerルートもTransform Rulesも発火しない。

切り戻しは灰雲に戻すだけ（Workerルートは無効化され、従来配信に戻る。
ただしSafariでは再び使えなくなる）。

### 証明書更新の注意（GitHub Pagesカスタムドメイン）

プロキシ有効化で公開DNSがCloudflareのIPを返すようになると、GitHub側の
ドメイン確認（DNSチェック）が失敗し、Pagesのカスタムドメイン証明書
（Let's Encrypt、約90日）の自動更新が止まる場合がある。Enforce HTTPSが
無効化されることもある。対策:

- ブラウザ向け証明書はCloudflareが発行・更新するため、利用者側のHTTPSは
  継続する。問題になるのはCloudflare→Pages間のオリジン証明書だけ
- SSL/TLSモード **Full** はオリジン証明書を検証しない（期限切れでも
  暗号化して接続する）ため、更新が止まっても配信は継続する。
  Full (strict) だと期限切れ時点で526エラーになる
- 定期的にGitHubリポジトリの Settings → Pages で証明書状態を確認する。
  更新が止まって気になる場合は、代替形態（後述）への移行を検討する

### 代替形態: Workerカスタムドメイン + プロジェクトPages中継

GitHub Pagesのカスタムドメイン自体をやめ、swprevをWorkerカスタム
ドメイン（CloudflareがDNSと証明書を管理）にして、オリジンを
プロジェクトPagesのパスへ中継する形態。証明書更新問題が消える代わりに
切り替え作業と短時間の停止がある:

1. このリポジトリの `CNAME` を削除してpushし、Pagesのカスタムドメインを
   解除する（`https://aokpc.github.io/code-static-prev-host/` で
   配信されるようになる。CNAMEがある間はこのURLがカスタムドメインへ
   リダイレクトされ中継が循環する）
2. `wrangler.toml` の `ORIGIN_BASE` を
   `https://aokpc.github.io/code-static-prev-host` にし、routesを
   `{ pattern = "swprev.staticode.f5.si", custom_domain = true }` に変える
   （worker.jsがパス中継とLocation書き戻しを行う）
3. Cloudflare DNSの既存 `swprev` CNAMEレコードを削除してから
   Workerを再デプロイする（カスタムドメインは既存レコードと競合する）

## Cloudflare Pages（pages.dev）への移行手順

教育機関フィルタリング対策として、プレビューを
`<preview-project>.pages.dev`（IDE本体とは別のCloudflare Pages
プロジェクト＝別オリジン）で配信する形態。コード側の準備
（`_headers`、旧版用オリジンの許可）は済んでおり、残りは
アカウント側のプロジェクト作成と、IDE本体のpages.devオリジン確定後の
許可追加である。現行のGitHub Pages + 前段Worker配信と併存でき、
IDE既定値（`browser-ide.preview.hostUrl`）の切り替えは実機確認後に
別途行う（それまでは設定上書きでのみpages.dev版を使う）。

### 1. Pagesプロジェクトを作成（Connect to Git）

Cloudflareダッシュボード → Workers & Pages → 作成 → Pages →
Connect to Git で `aokpc/code-static-prev-host` を接続する:

- 本番ブランチ: `main`
- ルートディレクトリ: `/`
- ビルドコマンド: 空（ビルドなし。静的ファイルのみ）
- ビルド出力ディレクトリ: `/`（リポジトリルート）

プロジェクト名は全アカウントで一意で、URL
`https://<preview-project>.pages.dev/` は作成時に確定する。
`worker.js` / `wrangler.toml` も出力ルートに含まれるためPagesから
公開されるが、秘密情報は含まない（GitHub Pages配信時と同じ）。

### 2. ヘッダは `_headers` で代替する

Pagesでは前段Workerを通らないため、リポジトリ直下の `_headers` が
静的ファイル応答に同じヘッダを付ける:

```
/*
  Cross-Origin-Resource-Policy: cross-origin
  Cross-Origin-Embedder-Policy: require-corp

/*.html
  Cache-Control: no-cache

/*.js
  Cache-Control: no-cache
```

- コントローラ文書（index.html）とsw.js自体の応答にCOEP/CORPが
  付くことが必須条件で、`_headers` はそれを満たす
- プレビューSWが合成する `/preview/<id>/...` 応答は `_headers` の
  対象外だが、sw.js自身がCOEP/CORPを付けるため問題ない
- COOPは付けない（前段Worker方式と同じ理由）
- GitHub Pagesでは `_headers` は無視されるため、併存中も現行配信に
  影響しない

### 3. allowedParentsへIDEのpages.devオリジンを追加

`config.js` の `allowedParents` に、IDE本体のPagesプロジェクト名
確定後 `https://<ide-project>.pages.dev` を追加する
（追加箇所はconfig.jsのコメントにも明記）。
旧版（GitHub Pages凍結版）用の `https://aokpc.github.io` は
追加済み。`https://staticode.f5.si` は前段Worker削除に伴い
除去済み（2026-12-16）。localhostは開発用に残す。

### 4. CNAMEは併存中残置する

`CNAME`（swprev.staticode.f5.si）はGitHub Pages併存中は残置する
（Pagesでは無視される）。完全移行後、旧URLを止める段階で
CNAME削除・Pagesカスタムドメイン解除・前段Worker
（preview-host-headers）と橙雲DNSの撤去を行う。

### 5. 動作確認（pages.dev版）

```sh
curl -sI https://<preview-project>.pages.dev/index.html
# cross-origin-embedder-policy: require-corp
# cross-origin-resource-policy: cross-origin
# cache-control: no-cache
# が付いていること

curl -sI https://<preview-project>.pages.dev/sw.js
# 上記に加え content-type がJavaScriptであること
```

その後、IDEの設定 `browser-ide.preview.hostUrl` を
`https://<preview-project>.pages.dev/` に上書きして、後述の
Safari実機確認・Chromium/Firefox回帰をpages.dev版でも行う。
既定値の切り替えはその確認後。

## 動作確認

デプロイ + プロキシ有効化後:

```sh
curl -sI https://swprev.staticode.f5.si/index.html
# cross-origin-embedder-policy: require-corp
# cross-origin-resource-policy: cross-origin
# cache-control: no-cache
# が付いていること（cf-cache-status等のCloudflareヘッダも付く）

curl -sI https://swprev.staticode.f5.si/sw.js
# 上記に加え content-type: application/javascript であること

curl -sI https://swprev.staticode.f5.si/preview/no-such-session/
# 404でもCOEP/CORPが付いていること
```

Safari実機確認（macOS Safari / iOS Safari）:

1. IDE（https://staticode.f5.si/）を開き、フォルダをプレビュー配信する。
   同一オリジン版へのフォールバック確認が出ず、別オリジン版で開始すること
2. プレビュータブに配信コンテンツが表示されること（真っ白・ブロック表示に
   ならないこと）
3. ファイルを保存するとライブリロードで反映されること
4. 「新規タブで開く」でプレビューが表示されること
5. 外部CDN資源（CORP/CORS無し）を使うページでは、その資源だけが
   ブロックされる場合がある（require-corpの制約。Chromiumでは表示される）

Chromium/Firefox回帰: 従来どおり別オリジン版で配信・表示・
ライブリロード・新規タブ表示ができること。

## 静的サイト側の設定

- `config.js` の `allowedParents` を自分のIDEオリジンに合わせる
  （既定: `https://staticode.f5.si`、旧版用の
  `https://aokpc.github.io`、ローカル開発用localhost。IDE本体の
  pages.devオリジンはプロジェクト名確定後に追加する。
  第三者がこのドメイン上に任意コンテンツをホストできないようにするため必須）
- IDE側の設定 `browser-ide.preview.hostUrl` の既定値は
  `https://swprev.staticode.f5.si/`。空にすると同一オリジン版を使う。
  接続できない場合はIDEが同一オリジン版へのフォールバックを確認する

## 隔離できること / できないこと

できる:
- 配信コンテンツのJSからIDEオリジンのIndexedDB（ワークスペース）・
  localStorage・DOM・Service Workerへのアクセスを遮断
- プレビュー側のCookie/ストレージをIDEと分離

できない:
- セッション同士の隔離: 全セッションがこのホストの同一オリジンを共有する
  ため、あるプレビューのJSは別セッションのCache Storage/ストレージを
  読み得る。完全隔離にはセッションごとのサブドメイン
  （ワイルドカードDNS + ワイルドカード証明書、Pages単体では不可）が必要
- ネットワーク送信の遮断: プレビューJSは外部へfetchできる
  （これは通常のWebページと同じ。CSPをSWで付ける拡張は可能だが未実装）
- ホスト自体の信頼性: このドメインで配信されるコンテンツは
  自分が同期したものだけ（allowlistで制限）だが、URLを知る人は
  誰でも閲覧できる。秘密情報を含むフォルダは配信しないこと

## 制約

- 同期はスナップショット方式（初回に全ファイル転送、以後は変更ファイルのみ）。
  上限は2000ファイル・合計64MB、`.git` / `node_modules` は除外
- IDEタブを閉じるとライブリロードは止まる。新規タブ表示は開いた時点の
  スナップショット（URLフラグメント転送、合計700KBまで）
- 未保存のエディタ変更は反映されない（保存時に同期）
