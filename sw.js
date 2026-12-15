/* プレビューホストのService Worker。
 * ./preview/<セッションID>/... をCache Storage（controller.jsが格納）から配信する。
 * IDEオリジンとは別オリジンなので、配信コンテンツのJSはIDE側の
 * IndexedDB（ワークスペース）やDOMへアクセスできない。
 * ただしセッション同士は同一オリジン（このホスト）を共有するため、
 * セッション間の隔離は無い。完全な隔離にはセッションごとの
 * サブドメイン（ワイルドカードDNS+証明書）が必要。 */
importScripts('./mime.js')

// checkJs用にServiceWorkerGlobalScopeとして扱う
const swSelf =
  /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self))

swSelf.addEventListener('install', (event) => {
  event.waitUntil(swSelf.skipWaiting())
})

swSelf.addEventListener('activate', (event) => {
  event.waitUntil(swSelf.clients.claim())
})

// Safari（WebKit）はCOEP credentialless未対応で、IDE側は
// require-corpになる。親がrequire-corpの場合、埋め込まれる文書も
// COEP: require-corp + CORPを返さないとブロックされるため、
// WebKit系UAではrequire-corpにする（iOSのChrome/Firefoxも
// エンジンはWebKitのため同じ扱い。判定はIDE本体の
// coi-serviceworker.jsと揃える）。
// Chromium/Firefoxはcredentiallessを維持し、プレビューコンテンツが
// CORP無しのクロスオリジン資源（CDN画像等）を読めるようにする。
// WebKitではその分、CORP/CORSの無いクロスオリジン資源は
// プレビュー内でもブロックされる（同一オリジン版と同じ制約）。
const IS_WEBKIT =
  /AppleWebKit/.test(swSelf.navigator.userAgent) &&
  !/Chrome|Chromium|Edg\//.test(swSelf.navigator.userAgent)
const COEP_VALUE = IS_WEBKIT ? 'require-corp' : 'credentialless'

function previewHeaders(contentType, request) {
  const headers = {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Cross-Origin-Embedder-Policy': COEP_VALUE,
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Content-Type-Options': 'nosniff'
  }
  // COOPは新規タブ（トップレベル）時のみ。iframe埋め込み時に付けると
  // sandbox化されたWebview内iframe等でブロックされる
  if (request && request.destination === 'document') {
    headers['Cross-Origin-Opener-Policy'] = 'same-origin'
  }
  return headers
}

// エラーページへ埋め込む文字列（リクエストパス等）のHTMLエスケープ。
// 未エスケープだと /preview/<id>/<script>... のようなパスで
// このオリジン上の反射XSSになる
function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function errorPage(status, title, detail, request) {
  const body =
    '<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8">' +
    '<title>' + status + ' ' + escapeHtml(title) + '</title></head><body>' +
    '<h1>' + status + ' ' + escapeHtml(title) + '</h1><p>' +
    escapeHtml(detail) + '</p></body></html>'
  return new Response(body, {
    status,
    headers: previewHeaders('text/html; charset=utf-8', request)
  })
}

function livereloadSnippet(id) {
  return (
    '<script>(function(){if(!("BroadcastChannel" in window))return;' +
    'var ch=new BroadcastChannel("browser-ide-preview");' +
    'ch.onmessage=function(e){if(e.data&&e.data.type==="changed"&&e.data.id===' +
    // idはURL由来。JSON文字列内でも </script> 等で抜けられないよう < を潰す
    JSON.stringify(id).replace(/</g, '\\u003c') +
    '){location.reload();}};})();</' +
    'script>'
  )
}

async function servePreview(request, id, relPath) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return errorPage(405, 'Method Not Allowed', 'プレビュー配信はGET/HEADのみ対応です。', request)
  }
  const cache = await caches.open('browser-ide-preview-' + id)
  const base = new URL('preview/' + id + '/', swSelf.registration.scope)
  let path = relPath
  let cached = path === '' ? undefined : await cache.match(new URL(path, base).href)
  if (!cached) {
    // ディレクトリ指定なら index.html を試す
    const indexPath = path === '' || path.endsWith('/') ? path + 'index.html' : path + '/index.html'
    const indexCached = await cache.match(new URL(indexPath, base).href)
    if (indexCached) {
      if (path !== '' && !path.endsWith('/')) {
        return new Response(null, {
          status: 301,
          headers: {
            ...previewHeaders('text/plain; charset=utf-8', request),
            Location: new URL(path + '/', base).href
          }
        })
      }
      cached = indexCached
      path = indexPath
    }
  }
  if (!cached) {
    return errorPage(
      404,
      'Not Found',
      'ファイルが見つかりません: ' + relPath +
        '（IDEでプレビュー配信を開始し直すと再同期されます）',
      request
    )
  }
  const contentType = cached.headers.get('Content-Type') || PreviewMime.of(path)
  /** @type {ArrayBuffer | Uint8Array<ArrayBuffer>} */
  let body = await cached.arrayBuffer()
  if (contentType.startsWith('text/html')) {
    const html = new TextDecoder().decode(body)
    const snippet = livereloadSnippet(id)
    const injected = html.includes('</body>')
      ? html.replace('</body>', snippet + '</body>')
      : html + snippet
    body = new TextEncoder().encode(injected)
  }
  const headers = previewHeaders(contentType, request)
  const total = body.byteLength
  const range = request.headers.get('range')
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (match) {
      const start =
        match[1] === '' ? Math.max(0, total - Number(match[2])) : Number(match[1])
      const end =
        match[2] === '' || match[1] === ''
          ? total - 1
          : Math.min(Number(match[2]), total - 1)
      if (start <= end && start < total) {
        headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + total
        headers['Content-Length'] = String(end - start + 1)
        headers['Accept-Ranges'] = 'bytes'
        return new Response(request.method === 'HEAD' ? null : body.slice(start, end + 1), {
          status: 206,
          headers
        })
      }
    }
  }
  headers['Content-Length'] = String(total)
  headers['Accept-Ranges'] = 'bytes'
  return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers })
}

swSelf.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== swSelf.location.origin) return
  const scopePath = new URL(swSelf.registration.scope).pathname
  if (!url.pathname.startsWith(scopePath + 'preview/')) {
    // コントローラページ等はSWでは横取りしない。埋め込みに必要な
    // COEP: require-corp / CORP: cross-origin は前段のCloudflare
    // Worker（worker.js）が実ヘッダで付ける。Safariは
    // credentialless属性が使えないため、この実ヘッダが無いと
    // IDEの隠しiframeからコントローラを読めない。
    return
  }
  const rest = url.pathname.slice(scopePath.length + 'preview/'.length)
  const slash = rest.indexOf('/')
  const id = slash === -1 ? rest : rest.slice(0, slash)
  if (slash === -1) {
    event.respondWith(
      Promise.resolve(
        new Response(null, {
          status: 301,
          headers: { Location: scopePath + 'preview/' + id + '/' }
        })
      )
    )
    return
  }
  const relPath = decodeURIComponent(rest.slice(slash + 1))
  // トラバーサル防止（Cache Storageのキー照合自体は安全だが明示的に弾く）
  if (relPath.split('/').includes('..')) {
    event.respondWith(Promise.resolve(errorPage(404, 'Not Found', '不正なパスです。', event.request)))
    return
  }
  event.respondWith(servePreview(event.request, id, relPath))
})
