// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
package news.mera.browser

import android.app.Dialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Message
import android.os.SystemClock
import android.view.Gravity
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.TextView
import androidx.webkit.ProfileStore
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

// Gives pages one call, __meraPost(channel, data) -> Promise, over the meraBridge message listener.
// The envelope carries a sequence number so the host's reply finds its promise; unanswered ones resolve to null.
private const val SHIM = "(function(){if(window.__meraPost||!window.meraBridge)return;var p={},n=0;" +
  "meraBridge.onmessage=function(e){var m;try{m=JSON.parse(e.data)}catch(x){return}if(!m||typeof m!=='object')return;var r=p[m.seq];" +
  "if(r){delete p[m.seq];r(m.data===undefined?null:m.data)}};" +
  "window.__meraPost=function(c,d){return new Promise(function(res){var s=++n;p[s]=res;" +
  "setTimeout(function(){if(p[s]){delete p[s];res(null)}},60000);" +
  "meraBridge.postMessage(JSON.stringify({seq:s,channel:c,data:d}))})}})();\n"

private const val REPLY_TTL_MS = 60_000L
private const val TAP_WINDOW_MS = 3_000L
private const val DIALOG_CHAIN = 3
private const val DIALOG_GAP_MS = 1_000L
private const val CRASH_CAP = 2
private const val CRASH_WINDOW_MS = 60_000L

// Dialogs asked within DIALOG_GAP_MS of the last one's dismissal chain; after DIALOG_CHAIN the rest are cancelled unseen.
// A slow reader cannot slip under a wall-clock window. Only the reader's own navigation resets it.
private class DialogCap {
  private var chain = 0
  private var end = 0L
  fun reset() { chain = 0; end = 0L }
  fun dismissed() { end = SystemClock.uptimeMillis() }
  fun allow(): Boolean {
    val now = SystemClock.uptimeMillis()
    if (chain < DIALOG_CHAIN && now - end > DIALOG_GAP_MS) chain = 0
    if (chain >= DIALOG_CHAIN) { end = now; return false }
    chain++
    return true
  }
}

class MeraBrowserView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onNavigation by EventDispatcher<Map<String, Any>>()
  private val onMessage by EventDispatcher<Map<String, Any>>()
  private val onExternalUrl by EventDispatcher<Map<String, Any>>()
  private val onPopupBlocked by EventDispatcher<Map<String, Any>>()
  private val onLoadError by EventDispatcher<Map<String, Any>>()

  override val shouldUseAndroidLayout = true

  internal var url: String? = null
  internal var container: ContainerProp? = null
  internal var translateScript: String? = null
  internal var consentScript: String? = null
  internal var denyScript: String? = null
  internal var handoffHosts: List<String> = emptyList()
  // permissions, motionSensors, dialogLimit, httpsUpgrade; a missing key is on. Only permissions and dialogLimit apply here.
  internal var protections: Map<String, Boolean> = emptyMap()
  // Snapshot taken when the main web view is built, so a later prop change waits for the next view.
  private var builtProtections: Map<String, Boolean> = emptyMap()
  private fun on(key: String) = builtProtections[key] ?: true

  internal var web: WebView? = null
  private var loadedUrl: String? = null
  private var loading = false
  private var progress = 0.0
  private var ephemeralHost: String? = null
  private var ephemeralCounted = false
  private val popups = ArrayList<Pair<Dialog, WebView>>()
  private val popupLabels = HashMap<WebView, TextView>()
  private val dialogCaps = HashMap<WebView, DialogCap>()
  private val crashes = HashMap<String, ArrayDeque<Long>>()
  private var resumeUrl: String? = null
  private var crashedUrl: String? = null // set once the automatic reload cap is hit, so the host's Retry can reopen it
  private var tapAt = 0L
  private var downX = 0f
  private var downY = 0f
  private var moved = false
  private val replies = ConcurrentHashMap<String, Pair<androidx.webkit.JavaScriptReplyProxy, Long>>()

  private val profileId: String?
    get() {
      val c = container ?: return null
      return if (c.kind == "site") Containers.containerId(c.siteKey ?: "") else Containers.TMP
    }

  internal fun propsDidUpdate() {
    val target = url ?: return
    if (web == null) {
      if (container == null) return
      web = buildWebView(main = true).also { addView(it, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)) }
      if (container?.kind != "site") {
        ephemeralHost = Uri.parse(target).host
        if (!ephemeralCounted) { ephemeralCounted = true; Containers.ephemeralOpened() }
      }
    }
    val resume = resumeUrl
    resumeUrl = null
    web?.let { dialogCaps[it]?.reset() } // a host-driven load is a reader navigation
    if (resume != null) {
      // Back from a renderer crash: reopen the page that died, not the entry url.
      loadedUrl = target
      web?.loadUrl(resume)
    } else if (target != loadedUrl) {
      crashedUrl = null
      loadedUrl = target
      // loadUrl skips shouldOverrideUrlLoading, so the same rules apply here.
      val uri = Uri.parse(target)
      val scheme = uri.scheme?.lowercase()
      if (scheme != "http" && scheme != "https") { onExternalUrl(mapOf("url" to target, "reason" to "scheme", "userGesture" to false)); return }
      if (isHandedOff(uri.host)) { onExternalUrl(mapOf("url" to target, "reason" to "handoff", "userGesture" to false)); return }
      web?.loadUrl(target)
    }
  }

  // The host's reload: a page whose renderer kept crashing has no WebView, so Retry rebuilds it. Not counted toward the crash cap.
  internal fun reloadPage() {
    val w = web
    val crashed = crashedUrl
    if (w == null || crashed != null) {
      resumeUrl = crashed ?: url
      crashedUrl = null
      loadedUrl = null
      propsDidUpdate()
    } else {
      dialogCaps[w]?.reset()
      w.reload()
    }
  }

  internal fun userNavigated() { web?.let { dialogCaps[it]?.reset() } }

  private fun buildWebView(main: Boolean): WebView {
    if (main) builtProtections = protections
    val w = WebView(context)
    // Must come before the first load; the popup shares the opener's profile so window.opener keeps working.
    profileId?.let {
      if (Containers.supportsProfiles) {
        WebViewCompat.setProfile(w, Containers.profileName(it))
        Containers.markLoaded(context, it)
      }
    }
    w.settings.apply {
      javaScriptEnabled = true
      setGeolocationEnabled(!on("permissions"))
      domStorageEnabled = true
      allowFileAccess = false
      allowContentAccess = false
      setSupportMultipleWindows(true)
      javaScriptCanOpenWindowsAutomatically = true // onCreateWindow blocks and reports the ones without a gesture
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
    }
    val cap = DialogCap()
    dialogCaps[w] = cap
    w.webViewClient = Client(main, cap)
    w.webChromeClient = Chrome(main, cap)
    w.setDownloadListener { u, _, _, _, _ -> onExternalUrl(mapOf("url" to u, "reason" to "download", "userGesture" to consumeTap())) }
    // Observes only; the page still gets every touch.
    val slop = ViewConfiguration.get(context).scaledTouchSlop
    w.setOnTouchListener { _, e ->
      when (e.actionMasked) {
        MotionEvent.ACTION_DOWN -> { downX = e.x; downY = e.y; moved = false; tapAt = 0 }
        MotionEvent.ACTION_MOVE -> if (Math.hypot((e.x - downX).toDouble(), (e.y - downY).toDouble()) > slop) moved = true
        MotionEvent.ACTION_UP -> if (!moved) tapAt = SystemClock.uptimeMillis()
        MotionEvent.ACTION_CANCEL -> tapAt = 0
      }
      false
    }
    installScripts(w, main)
    return w
  }

  private fun installScripts(w: WebView, main: Boolean) {
    val deny = denyScript
    // Runs without the message listener, so it comes before the early return below.
    val denyInPage = deny != null && !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
    if (deny != null && !denyInPage) WebViewCompat.addDocumentStartJavaScript(w, deny, setOf("*"))
    if (denyInPage && main) pageStartScripts = listOf(deny!!)
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
    WebViewCompat.addWebMessageListener(w, "meraBridge", setOf("*")) { _, message, origin, isMainFrame, proxy ->
      if (message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
      val data = message.data ?: return@addWebMessageListener
      val now = System.currentTimeMillis()
      replies.entries.removeAll { now - it.value.second > REPLY_TTL_MS }
      val id = UUID.randomUUID().toString()
      replies[id] = proxy to now
      // The envelope's own channel field is read by the TypeScript layer on Android.
      onMessage(mapOf("channel" to "page", "data" to data, "origin" to origin.toString(), "isMainFrame" to isMainFrame, "replyId" to id))
    }
    val consent = consentScript?.let { SHIM + it }
    // Every frame would run this; only the top document may translate.
    // A popup's top frame would pass the main-frame origin check and hijack the docId, so popups get consent only.
    val translate = translateScript?.takeIf { main }?.let { "if(window.top===window){" + SHIM + it + "\n}" }
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
      consent?.let { WebViewCompat.addDocumentStartJavaScript(w, it, setOf("*")) }
      translate?.let { WebViewCompat.addDocumentStartJavaScript(w, it, setOf("*")) }
    } else if (main) {
      pageStartScripts = listOfNotNull(deny, consent, translate)
    }
  }

  private var pageStartScripts: List<String> = emptyList()

  // A tap that ended without moving in the last TAP_WINDOW_MS counts once.
  private fun consumeTap(): Boolean {
    val ok = tapAt != 0L && SystemClock.uptimeMillis() - tapAt <= TAP_WINDOW_MS
    tapAt = 0
    return ok
  }

  internal fun reply(replyId: String, data: String) {
    val (proxy, _) = replies.remove(replyId) ?: return
    // The frame may be gone by now.
    try { proxy.postMessage(data) } catch (_: Exception) {}
  }

  private fun emitNavigation() {
    val w = web ?: return
    onNavigation(mapOf(
      "url" to (w.url ?: ""), "title" to (w.title ?: ""), "loading" to loading, "progress" to progress,
      "canGoBack" to w.canGoBack(), "canGoForward" to w.canGoForward(),
    ))
  }

  private fun isHandedOff(host: String?): Boolean {
    val h = host?.lowercase() ?: return false
    return handoffHosts.any { if (it.startsWith("*.")) h.endsWith(it.substring(1)) else h == it }
  }

  private fun openIntent(w: WebView, url: String): Boolean {
    val intent = try { Intent.parseUri(url, Intent.URI_INTENT_SCHEME) } catch (_: Exception) { return false }
    intent.addCategory(Intent.CATEGORY_BROWSABLE)
    intent.component = null
    intent.selector = null
    intent.flags = Intent.FLAG_ACTIVITY_NEW_TASK // drops any URI permission grants the link asked for
    try {
      context.startActivity(intent)
      return true
    } catch (_: ActivityNotFoundException) {
    } catch (_: SecurityException) {
    }
    val fallback = intent.getStringExtra("browser_fallback_url")
    if (fallback != null && (fallback.startsWith("https:") || fallback.startsWith("http:"))) {
      w.loadUrl(fallback)
      return true
    }
    return false
  }

  private inner class Client(private val main: Boolean, private val cap: DialogCap) : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
      val uri = request.url
      val scheme = uri.scheme?.lowercase()
      // Only reader-caused navigations reset the dialog cap; a page reloading itself must not.
      if (request.isForMainFrame && request.hasGesture()) cap.reset()
      if (scheme == "http" || scheme == "https") {
        if (request.isForMainFrame && isHandedOff(uri.host)) {
          onExternalUrl(mapOf("url" to uri.toString(), "reason" to "handoff", "userGesture" to request.hasGesture()))
          return true
        }
        return false
      }
      // A page that sends the top frame to a data: URL is a spoofing trick: cancel every main-frame data: navigation, in the main view and in popups.
      if (scheme == "data" && request.isForMainFrame) return true
      if (scheme == "about" || scheme == "blob" || scheme == "data") return false
      // A frame that is not the top document never gets to launch another app.
      if (!request.isForMainFrame) return true
      if (scheme == "intent") {
        if (request.hasGesture()) { if (openIntent(view, uri.toString())) return true }
        else {
          val fb = try { Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME).getStringExtra("browser_fallback_url") } catch (_: Exception) { null }
          if (fb != null && (fb.startsWith("https:") || fb.startsWith("http:"))) { view.loadUrl(fb); return true }
        }
      }
      onExternalUrl(mapOf("url" to uri.toString(), "reason" to "scheme", "userGesture" to request.hasGesture()))
      return true
    }

    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
      if (!main) { popupLabels[view]?.text = popupHost(view, url); return }
      loading = true
      progress = 0.0
      pageStartScripts.forEach { view.evaluateJavascript(it, null) }
      emitNavigation()
    }

    override fun onPageFinished(view: WebView, url: String?) {
      if (!main) return
      loading = false
      progress = 1.0
      emitNavigation()
    }

    override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
      if (main) emitNavigation() else popupLabels[view]?.text = popupHost(view, url)
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
      if (!main || !request.isForMainFrame) return
      onLoadError(mapOf("url" to request.url.toString(), "code" to error.errorCode, "description" to error.description.toString()))
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
      // The dead WebView must be removed and destroyed; the main one is rebuilt on the same profile.
      popups.firstOrNull { it.second === view }?.let { closePopup(it.first, it.second); return true }
      if (view !== web) return true
      val u = view.url ?: ""
      removeView(view)
      dialogCaps.remove(view)
      view.destroy()
      web = null
      val now = SystemClock.uptimeMillis()
      val recent = crashes.getOrPut(Uri.parse(u).host ?: u) { ArrayDeque() }
      while (recent.isNotEmpty() && now - recent.first() > CRASH_WINDOW_MS) recent.removeFirst()
      if (recent.size >= CRASH_CAP) {
        crashedUrl = u.ifEmpty { url }; loadedUrl = url
        onLoadError(mapOf("url" to u, "code" to -1, "description" to "The page stopped working")) // the host shows the error
        return true
      }
      recent.addLast(now)
      loadedUrl = null
      resumeUrl = u.ifEmpty { null }
      propsDidUpdate()
      return true
    }
  }

  private fun hostOf(url: String?): String = url?.let { Uri.parse(it).host } ?: ""

  // A URL with no host (about:blank, about:srcdoc) shows the opener's host, as Chrome shows the initiator.
  private fun popupHost(popup: WebView, url: String?): String {
    // A blob document belongs to the origin inside its URL, not to the opener.
    if (url?.startsWith("blob:") == true) hostOf(url.substring(5)).takeIf { it.isNotEmpty() }?.let { return it }
    return hostOf(url).ifEmpty { hostOf(web?.url) }
  }

  private inner class Chrome(private val main: Boolean, private val cap: DialogCap) : WebChromeClient() {
    internal var onClose: (() -> Unit)? = null

    override fun onCloseWindow(window: WebView) { onClose?.invoke() }

    // Past the chain a dialog is answered as cancelled without showing; under it our own dialog shows,
    // so its dismissal time is known.
    private fun ask(url: String?, message: String?, result: android.webkit.JsResult, field: String? = null, cancelable: Boolean = true): Boolean {
      val activity = appContext.currentActivity
      if (activity == null || (on("dialogLimit") && !cap.allow())) { result.cancel(); return true }
      val input = field?.let { android.widget.EditText(activity).apply { setText(it) } }
      var answered = false
      val b = android.app.AlertDialog.Builder(activity).setTitle(hostOf(url).ifEmpty { hostOf(web?.url) }).setMessage(message)
      input?.let { b.setView(it) }
      b.setPositiveButton(android.R.string.ok) { _, _ ->
        answered = true
        if (input != null) (result as android.webkit.JsPromptResult).confirm(input.text.toString()) else result.confirm()
      }
      if (cancelable) b.setNegativeButton(android.R.string.cancel, null)
      b.setOnDismissListener { cap.dismissed(); if (!answered) result.cancel() }
      b.show()
      return true
    }

    override fun onJsAlert(view: WebView, url: String?, message: String?, result: android.webkit.JsResult) = ask(url, message, result, cancelable = false)

    override fun onJsConfirm(view: WebView, url: String?, message: String?, result: android.webkit.JsResult) = ask(url, message, result)

    override fun onJsPrompt(view: WebView, url: String?, message: String?, defaultValue: String?, result: android.webkit.JsPromptResult) =
      ask(url, message, result, field = defaultValue ?: "")

    // Never trap the reader on a page.
    override fun onJsBeforeUnload(view: WebView, url: String?, message: String?, result: android.webkit.JsResult): Boolean {
      result.confirm()
      return true
    }

    // A reading browser never shares location, camera or microphone.
    override fun onGeolocationPermissionsShowPrompt(origin: String, callback: android.webkit.GeolocationPermissions.Callback) {
      if (on("permissions")) callback.invoke(origin, false, false) else super.onGeolocationPermissionsShowPrompt(origin, callback)
    }

    override fun onPermissionRequest(request: android.webkit.PermissionRequest) {
      if (on("permissions")) request.deny() else super.onPermissionRequest(request)
    }

    override fun onProgressChanged(view: WebView, newProgress: Int) {
      if (!main) return
      progress = newProgress / 100.0
      emitNavigation()
    }

    override fun onReceivedTitle(view: WebView, title: String?) {
      if (main) emitNavigation()
    }

    override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
      val activity = appContext.currentActivity
      if (!main) return false // a popup cannot open another
      if (!isUserGesture || activity == null) {
        onPopupBlocked(mapOf("url" to (view.hitTestResult.extra ?: "")))
        return false
      }
      val child = buildWebView(main = false)
      val dialog = Dialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
      // A solid bar above the page, so the page cannot draw over or hide the real address.
      val frame = android.widget.LinearLayout(activity).apply { orientation = android.widget.LinearLayout.VERTICAL }
      val bar = android.widget.LinearLayout(activity).apply {
        orientation = android.widget.LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setBackgroundColor(android.graphics.Color.rgb(32, 33, 36))
      }
      val label = TextView(activity).apply { setTextColor(android.graphics.Color.WHITE); textSize = 16f; setPadding(32, 24, 32, 24); maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END }
      bar.addView(label, android.widget.LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      val close = Button(activity).apply { text = "Close"; setOnClickListener { closePopup(dialog, child) } }
      bar.addView(close, android.widget.LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      frame.addView(bar, android.widget.LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      frame.addView(child, android.widget.LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
      popupLabels[child] = label
      (child.webChromeClient as Chrome).onClose = { closePopup(dialog, child) }
      dialog.setContentView(frame)
      dialog.setOnCancelListener { closePopup(dialog, child) }
      popups.add(dialog to child)
      dialog.show()
      (resultMsg.obj as WebView.WebViewTransport).webView = child
      resultMsg.sendToTarget()
      return true
    }
  }

  private fun closePopup(dialog: Dialog, child: WebView) {
    if (!popups.remove(dialog to child)) return
    dialog.dismiss()
    popupLabels.remove(child)
    dialogCaps.remove(child)
    (child.parent as? ViewGroup)?.removeView(child)
    child.destroy()
  }

  internal fun destroyBrowser() {
    popups.toList().forEach { closePopup(it.first, it.second) }
    replies.clear()
    val w = web ?: return
    dialogCaps.remove(w)
    web = null
    removeView(w)
    w.stopLoading()
    w.destroy()
    if (container?.kind == "site") return
    // The ephemeral profile is shared: wipe it only when the last ephemeral view goes.
    if (ephemeralCounted) {
      ephemeralCounted = false
      if (!Containers.ephemeralClosed()) return
    }
    // The profile itself goes at the next module start.
    if (Containers.supportsProfiles) {
      ProfileStore.getInstance().getProfile(Containers.profileName(Containers.TMP))?.let {
        it.cookieManager.removeAllCookies(null)
        it.webStorage.deleteAllData()
      }
    } else if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
      ephemeralHost?.let { WebStorageCompat.deleteBrowsingDataForSite(WebStorage.getInstance(), it, { r -> r.run() }, {}) }
      CookieManager.getInstance().flush()
    }
  }
}
