/* プレビューホスト前段のCloudflare Worker（ヘッダ付加専用）。
 *
 * 目的: Safariでプレビューホストを使えるようにすること。
 * IDE（staticode.f5.si）はWebKitでCOEP: require-corpになるため、
 * 別オリジンのiframe（隠しコントローラ、プレビュー表示）は
 * 埋め込まれる文書自身が COEP: require-corp と
 * CORP: cross-origin（またはsame-site）を返さないとブロックされる。
 * Chromium/Firefoxはcredentialless属性で回避できるが、Safariは
 * credentialless未対応のため実ヘッダが必須。GitHub Pagesは
 * カスタムヘッダを設定できないので、このWorkerが前段で付ける。
 * 将来CircuitJS1等の別オリジンiframe埋め込みサイトを作る場合も
 * 同じ構成（前段WorkerでCOEP/CORP付加）を流用できる。
 *
 * 配置形態（既定）: Workerルート swprev.staticode.f5.si/* +
 * DNSのCNAME（swprev -> aokpc.github.io）をプロキシ有効（橙雲）に
 * する。DNS-only（灰雲）のままではトラフィックがCloudflareを
 * 通らないためWorkerルートは発火しない。
 * fetch(request) は同一ゾーンのオリジン（DNSレコードの指す
 * GitHub Pages）へ行き、Workerへは再入しない。Hostヘッダは
 * swprev.staticode.f5.si のまま渡るため、Pages側はカスタム
 * ドメインとして認識する。
 *
 * 代替形態: env.ORIGIN_BASE を設定すると、リクエストを
 * ORIGIN_BASE + パス へ中継し、Locationヘッダを書き戻す。
 * Workerカスタムドメインでswprev自体をWorkerに持たせ、
 * オリジンを https://aokpc.github.io/code-static-prev-host
 * （プロジェクトPagesのパス）にしたい場合用。その場合は
 * リポジトリのCNAME削除とPagesカスタムドメイン解除が必要
 * （CNAMEがあるとプロジェクトURLがカスタムドメインへ
 * リダイレクトされ、中継が循環する）。手順はREADME参照。
 *
 * 付けるヘッダ:
 * - Cross-Origin-Resource-Policy: cross-origin（全応答）
 * - Cross-Origin-Embedder-Policy: require-corp（全応答。
 *   文書以外では無視されるため一律で付ける。コントローラ文書は
 *   同一オリジンのスクリプトしか読まないので塞がれない。
 *   プレビューコンテンツ本体はSWが配信しWorkerを通らない。
 *   SW未登録時に /preview/... へ来た場合のPages 404文書にも
 *   付くため、埋め込み判定でブロックされず404が表示される）
 * - Cache-Control: no-cache（HTML/JSとルート。Pages既定の
 *   max-age=600で古いindex.htmlやsw.jsが残り、コントローラと
 *   SWの世代がずれるのを防ぐ。再検証はETagで304になる）
 * COOPは付けない（付けるとopenerが切れ、新規タブ取り込み時の
 * 準備完了通知やreferrer前提の流れを壊し得る。iframe埋め込み
 * 判定にもCOOPは不要）。
 */

function isFreshPath(pathname) {
  return (
    pathname === '/' ||
    pathname.endsWith('.html') ||
    pathname.endsWith('.js')
  )
}

function withHeaders(response, requestUrl) {
  const headers = new Headers(response.headers)
  headers.set('Cross-Origin-Resource-Policy', 'cross-origin')
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp')
  if (isFreshPath(requestUrl.pathname)) {
    headers.set('Cache-Control', 'no-cache')
  }
  // 304/204等はボディを持てないためnullで作り直す
  const nullBody = [101, 204, 205, 304].includes(response.status)
  return new Response(nullBody ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  })
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const originBase = env && env.ORIGIN_BASE ? String(env.ORIGIN_BASE).replace(/\/+$/, '') : ''

    let response
    if (originBase) {
      const originUrl = originBase + url.pathname + url.search
      response = await fetch(
        new Request(originUrl, request),
        // cfはCloudflare Workers固有オプション
        /** @type {RequestInit} */ ({
          redirect: 'manual',
          cf: { cacheEverything: false, cacheTtl: 0 }
        })
      )
      const location = response.headers.get('Location')
      if (location && location.startsWith(originBase)) {
        const headers = new Headers(response.headers)
        headers.set('Location', url.origin + location.slice(originBase.length))
        response = new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers
        })
      }
    } else {
      // エッジキャッシュに古いindex.html/sw.jsを残さない。
      // 条件付きリクエスト（If-None-Match等）とRangeはそのまま透過する
      response = await fetch(
        request,
        /** @type {RequestInit} */ ({
          cf: { cacheEverything: false, cacheTtl: 0 }
        })
      )
    }
    return withHeaders(response, url)
  }
}
