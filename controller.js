/* プレビューホストのコントローラ。
 *
 * IDE（別オリジン）から隠しiframeで読み込まれ、postMessageで受け取った
 * ファイル群をこのオリジンのCache Storageへ格納する。配信はsw.jsが行う。
 * ライブリロードはBroadcastChannelでプレビューページへ通知する
 * （sw.jsがHTMLに注入するスクリプトが受け取る）。
 *
 * メッセージプロトコル（IDE -> controller）:
 *   {type:'preview-sync',   id, files:[{path, data:ArrayBuffer}]}
 *   {type:'preview-update', id, path, data:ArrayBuffer|null}  null=削除
 *   {type:'preview-stop',   id}
 * 応答（controller -> IDE）:
 *   {type:'preview-controller-ready'}
 *   {type:'<元のtype>-ack', id, error?}
 *
 * 新規タブ用インポート（#import=）の受け入れ条件:
 * URLフラグメント自体には送信元情報が無いため、無条件に取り込むと
 * 第三者が作ったリンクを開くだけでこのドメイン上に任意コンテンツを
 * 配置でき、既存セッションも上書きできてしまう。そのため
 *   - document.referrerのオリジンがallowedParentsに含まれる場合のみ
 *     自動取り込みする（正規フローはIDEからのwindow.openで、既定の
 *     Referrer-Policyではクロスオリジンでもオリジンだけは送られる。
 *     この場合のみペイロードのセッションIDをそのまま使う＝自分の
 *     セッションの更新として上書きを許可する）
 *   - それ以外（referrer無し・未知オリジン）は自動取り込みせず、
 *     内容を表示してユーザーの明示的な確認を待つ。確認した場合も
 *     ペイロードのIDは使わず新規セッションIDへ取り込むため、
 *     既存セッションを上書きできない
 * referrerがブラウザ設定等で落とされた場合も、確認を挟むだけで
 * 正規フローは継続できる。
 */
;(async function () {
  'use strict'
  var statusEl = document.getElementById('status')
  function setStatus(text) {
    if (statusEl) statusEl.textContent = text
  }

  if (!('serviceWorker' in navigator)) {
    setStatus('Service Worker非対応ブラウザです。')
    return
  }
  try {
    await navigator.serviceWorker.register('./sw.js')
    await navigator.serviceWorker.ready
  } catch (e) {
    setStatus('Service Worker登録に失敗: ' + e)
    return
  }
  setStatus('プレビューホスト稼働中。IDEから「フォルダをプレビュー配信」を実行してください。')

  function cacheName(id) {
    return 'browser-ide-preview-' + id
  }

  function fileUrl(id, path) {
    return new URL('preview/' + id + '/' + path, location.href).href
  }

  function normalizePath(path) {
    if (typeof path !== 'string') return null
    var parts = []
    var split = path.split('/')
    for (var i = 0; i < split.length; i++) {
      var part = split[i]
      if (part === '' || part === '.') continue
      if (part === '..') return null
      parts.push(part)
    }
    return parts.join('/')
  }

  // セッションIDはキャッシュ名とURLの一部になるため、形式を固定する
  // （IDE側の生成形式は英数字。確認経由の新規IDはUUIDも使う）
  function isValidSessionId(id) {
    return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id)
  }

  async function putFile(cache, id, path, data) {
    var rel = normalizePath(path)
    if (rel == null || rel === '') return
    await cache.put(
      fileUrl(id, rel),
      new Response(data, {
        headers: { 'Content-Type': PreviewMime.of(rel) }
      })
    )
  }

  // --- 新規タブ用インポート ---
  // IDEがファイル群をURLフラグメントで渡し、このオリジン（通常
  // パーティション）のCache Storageへ格納してプレビューへ遷移する。
  // credentialless iframe経由の同期は分離パーティションに入るため
  // トップレベルから見えず、クロスオリジンfetch/iframeもSW横取り・
  // COOPの制約で使えない。

  // IDE側の転送上限（prepareExternal）と同じ値。これを超える
  // ペイロードは正規フローでは来ないため拒否する
  var MAX_IMPORT_FILES = 2000
  var MAX_IMPORT_BYTES = 700 * 1024

  function decodeBase64(text) {
    var binary = atob(text)
    var bytes = new Uint8Array(binary.length)
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  }

  function parseImportPayload(encoded) {
    var payload = JSON.parse(
      new TextDecoder().decode(
        decodeBase64(encoded.replace(/-/g, '+').replace(/_/g, '/'))
      )
    )
    if (!payload || !isValidSessionId(payload.id)) {
      throw new Error('セッションIDが不正です')
    }
    if (!Array.isArray(payload.files) || payload.files.length > MAX_IMPORT_FILES) {
      throw new Error('ファイル一覧が不正です')
    }
    var files = []
    var total = 0
    for (var i = 0; i < payload.files.length; i++) {
      var entry = payload.files[i] || {}
      var rel = normalizePath(entry.path)
      if (rel == null || rel === '' || typeof entry.b64 !== 'string') {
        throw new Error('ファイルパスが不正です: ' + String(entry.path))
      }
      var bytes = decodeBase64(entry.b64)
      total += bytes.length
      if (total > MAX_IMPORT_BYTES) {
        throw new Error('合計サイズが上限（700KB）を超えています')
      }
      files.push({ path: rel, bytes: bytes })
    }
    return { id: payload.id, files: files, total: total }
  }

  async function importFiles(id, files) {
    await caches.delete(cacheName(id))
    var cache = await caches.open(cacheName(id))
    for (var i = 0; i < files.length; i++) {
      await cache.put(
        fileUrl(id, files[i].path),
        new Response(files[i].bytes, {
          headers: { 'Content-Type': PreviewMime.of(files[i].path) }
        })
      )
    }
  }

  async function freshSessionId() {
    for (var attempt = 0; attempt < 5; attempt++) {
      var id =
        window.crypto && typeof window.crypto.randomUUID === 'function'
          ? window.crypto.randomUUID()
          : Math.random().toString(36).slice(2, 10) +
            Math.random().toString(36).slice(2, 10)
      if (!(await caches.has(cacheName(id)))) return id
    }
    throw new Error('新規セッションIDを確保できませんでした')
  }

  function referrerOrigin() {
    if (!document.referrer) return null
    try {
      return new URL(document.referrer).origin
    } catch (e) {
      return null
    }
  }

  // 送信元を検証できないインポートの確認UI。ペイロード由来の文字列は
  // すべてtextContentで入れる（innerHTMLへ埋め込まない）
  function confirmImport(payload, origin) {
    return new Promise(function (resolve) {
      var box = document.createElement('div')
      box.style.cssText =
        'border:1px solid #c00;background:#fff5f5;padding:1rem;margin:1rem 0;max-width:44rem'
      var heading = document.createElement('h2')
      heading.textContent = 'プレビューの取り込み確認'
      var warning = document.createElement('p')
      warning.textContent =
        'このリンクの送信元（IDE）を確認できませんでした' +
        '（referrer: ' + (origin || 'なし') + '）。' +
        '取り込むと、以下のファイルがこのドメイン（' + location.origin + '）で' +
        '配信され、そのJavaScriptがこのオリジンで実行されます。' +
        '自分でIDEから開いた場合以外は取り込まないでください。' +
        '取り込む場合も既存セッションは上書きせず、新規セッションとして配置します。'
      var detail = document.createElement('pre')
      detail.style.cssText = 'white-space:pre-wrap;word-break:break-all'
      var shown = payload.files.slice(0, 20).map(function (f) {
        return f.path
      })
      detail.textContent =
        payload.files.length + ' ファイル / 合計 ' +
        Math.ceil(payload.total / 1024) + ' KB\n' +
        shown.join('\n') +
        (payload.files.length > shown.length
          ? '\n…他 ' + (payload.files.length - shown.length) + ' ファイル'
          : '')
      var accept = document.createElement('button')
      accept.type = 'button'
      accept.textContent = '新規セッションとして取り込む'
      var cancel = document.createElement('button')
      cancel.type = 'button'
      cancel.textContent = '取り込まない'
      cancel.style.marginLeft = '.5rem'
      accept.addEventListener('click', function () {
        box.remove()
        resolve(true)
      })
      cancel.addEventListener('click', function () {
        box.remove()
        resolve(false)
      })
      box.appendChild(heading)
      box.appendChild(warning)
      box.appendChild(detail)
      box.appendChild(accept)
      box.appendChild(cancel)
      document.body.appendChild(box)
    })
  }

  if (location.hash.startsWith('#import=') && window.parent === window) {
    var encoded = location.hash.slice('#import='.length)
    // ファイル内容そのものが入ったフラグメントをアドレスバー・履歴に
    // 残さない（取り込み失敗時はIDEから開き直す）
    try {
      history.replaceState(null, '', location.pathname + location.search)
    } catch (e) {
      /* replaceState不可でも取り込み自体は続ける */
    }
    try {
      var payload = parseImportPayload(encoded)
      var origin = referrerOrigin()
      if (origin && PreviewHostConfig.allowedParents.includes(origin)) {
        // IDEから開かれた正規フロー。自分のセッションの更新として
        // ペイロードのIDへそのまま取り込む
        setStatus('プレビューを取り込んでいます…')
        await importFiles(payload.id, payload.files)
        location.replace('preview/' + payload.id + '/')
        return
      }
      setStatus('送信元を確認できないプレビュー取り込みの確認待ちです。')
      if (await confirmImport(payload, origin)) {
        setStatus('プレビューを取り込んでいます…')
        var newId = await freshSessionId()
        await importFiles(newId, payload.files)
        location.replace('preview/' + newId + '/')
        return
      }
      setStatus('プレビューの取り込みを取り消しました。')
    } catch (e) {
      setStatus('プレビューの取り込みに失敗しました: ' + e)
    }
  }

  var channel =
    'BroadcastChannel' in window ? new BroadcastChannel('browser-ide-preview') : null

  var messageQueue = Promise.resolve()
  window.addEventListener('message', function (event) {
    // sync/update/stopを直列処理する（並行だとupdate後にsyncが
    // キャッシュを作り直して更新が消える等、順序が崩れる）
    messageQueue = messageQueue.then(function () {
      return handleMessage(event)
    })
  })

  async function handleMessage(event) {
    if (!PreviewHostConfig.allowedParents.includes(event.origin)) return
    // 同期指示は親（IDEに埋め込まれたコントローラiframe）からのみ受ける
    if (event.source !== window.parent) return
    var data = event.data || {}
    if (typeof data.type !== 'string' || !data.type.startsWith('preview-')) return
    var reply = function (error) {
      ;/** @type {Window} */ (event.source).postMessage(
        {
          type: data.type + '-ack',
          id: data.id,
          seq: typeof data.seq === 'number' ? data.seq : undefined,
          error: error || undefined
        },
        event.origin
      )
    }
    try {
      if (!isValidSessionId(data.id)) throw new Error('セッションIDが不正です')
      if (data.type === 'preview-sync') {
        if (!Array.isArray(data.files)) throw new Error('ファイル一覧が不正です')
        // IDE側上限（2000ファイル / 64MB）と揃えてキャッシュ溢れを防ぐ
        if (data.files.length > 2000) throw new Error('ファイル数が上限を超えています')
        var totalBytes = 0
        for (var j = 0; j < data.files.length; j++) {
          var d = data.files[j] && data.files[j].data
          totalBytes += d && typeof d.byteLength === 'number' ? d.byteLength : 0
          if (totalBytes > 64 * 1024 * 1024) {
            throw new Error('合計サイズが上限（64MB）を超えています')
          }
        }
        // セッションのキャッシュを作り直して全ファイルを格納
        await caches.delete(cacheName(data.id))
        var cache = await caches.open(cacheName(data.id))
        for (var i = 0; i < data.files.length; i++) {
          await putFile(cache, data.id, data.files[i].path, data.files[i].data)
        }
        setStatus('同期済み: preview/' + data.id + '/ (' + data.files.length + ' files)')
        reply()
      } else if (data.type === 'preview-update') {
        var updateCache = await caches.open(cacheName(data.id))
        var rel = normalizePath(data.path)
        if (
          data.data != null &&
          typeof data.data.byteLength === 'number' &&
          data.data.byteLength > 64 * 1024 * 1024
        ) {
          throw new Error('ファイルサイズが上限（64MB）を超えています')
        }
        if (rel != null && rel !== '') {
          if (data.data == null) await updateCache.delete(fileUrl(data.id, rel))
          else await putFile(updateCache, data.id, rel, data.data)
        }
        if (channel) channel.postMessage({ type: 'changed', id: data.id })
        reply()
      } else if (data.type === 'preview-stop') {
        await caches.delete(cacheName(data.id))
        reply()
      }
    } catch (e) {
      reply(String(e && e.message ? e.message : e))
    }
  }

  // 親（IDE）へ準備完了を通知。allowlistのうち該当するオリジンだけに届く。
  // コントローラ文書のCOEP/CORPは前段のCloudflare Workerが実ヘッダで
  // 付けるため、SW未登録の初回でもIDEの隠しiframeで読み込める
  // （Safari含む。Worker未デプロイの環境ではChromium/Firefoxの
  // credentialless属性頼みになり、Safariでは読み込めない）。
  var targets = []
  if (window.parent !== window) targets.push(window.parent)
  if (window.opener) targets.push(window.opener)
  for (var t = 0; t < targets.length; t++) {
    for (var i = 0; i < PreviewHostConfig.allowedParents.length; i++) {
      targets[t].postMessage(
        { type: 'preview-controller-ready' },
        PreviewHostConfig.allowedParents[i]
      )
    }
  }
})()
