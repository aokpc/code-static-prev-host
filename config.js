/* プレビューホスト設定。デプロイ前に自分の環境に合わせて編集すること。
 *
 * allowedParents: ファイル同期を受け付けるIDEのオリジン一覧。
 * ここに無いオリジンからのpostMessageは無視し、#import= の自動取り込みも
 * document.referrerのオリジンがここに含まれる場合のみ行う（第三者が
 * このドメイン上に任意コンテンツをホストできないようにするため）。
 * IDEをカスタムドメインで配信する場合はそのオリジンも追加する。
 *
 * pages.dev移行: IDE本体のCloudflare Pagesプロジェクトは
 * `code-static`（https://code-static.pages.dev）に確定し、その
 * オリジンを下のallowedParentsに追加済み（2026-12-16）。
 * 併存期間中はstaticode.f5.siとlocalhostは残し、staticode.f5.siは
 * ゾーン廃止時に外す。https://aokpc.github.io は旧版（GitHub Pages
 * 凍結版）からも使えるよう残す。
 *
 * localhost:5173 / 127.0.0.1:5173 はローカル開発（vite dev）用に残す。
 * ポートまで含めた完全一致のため、同一ポートで動く別アプリが
 * ユーザーのブラウザからこのホストへ同期指示を送れる点は残るが、
 * 対象はローカルで起動した開発サーバに限られる。本番のみで使う
 * デプロイではこの2行を外すこと。 */
var PreviewHostConfig = {
  allowedParents: [
    'https://staticode.f5.si',
    'https://aokpc.github.io',
    'https://code-static.pages.dev',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ]
}
