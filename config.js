/* プレビューホスト設定。デプロイ前に自分の環境に合わせて編集すること。
 *
 * allowedParents: ファイル同期を受け付けるIDEのオリジン一覧。
 * ここに無いオリジンからのpostMessageは無視し、#import= の自動取り込みも
 * document.referrerのオリジンがここに含まれる場合のみ行う（第三者が
 * このドメイン上に任意コンテンツをホストできないようにするため）。
 * IDEをカスタムドメインで配信する場合はそのオリジンも追加する。 */
var PreviewHostConfig = {
  allowedParents: [
    'https://staticode.f5.si',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ]
}
