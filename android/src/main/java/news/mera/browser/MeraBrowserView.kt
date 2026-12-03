// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
package news.mera.browser

import android.app.Dialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Message
import android.view.Gravity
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
import android.widget.FrameLayout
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
  internal var handoffHosts: List<String> = emptyList()

  internal var web: WebView? = null
  private var loadedUrl: String? = null
  private var loading = false
  private var progress = 0.0
  private var ephemeralHost: String? = null
  private var ephemeralCounted = false
  private val popups = ArrayList<Pair<Dialog, WebView>>()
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
    if (target != loadedUrl) {
      loadedUrl = target
      // loadUrl skips shouldOverrideUrlLoading, so the same rules apply here.
      val uri = Uri.parse(target)
      val scheme = uri.scheme?.lowercase()
      if (scheme != "http" && scheme != "https") { onExternalUrl(mapOf("url" to target, "reason" to "scheme")); return }
      if (isHandedOff(uri.host)) { onExternalUrl(mapOf("url" to target, "reason" to "handoff")); return }
      web?.loadUrl(target)
    }
  }

  private fun buildWebView(main: Boolean): WebView {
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
      domStorageEnabled = true
      allowFileAccess = false
      allowContentAccess = false
      setSupportMultipleWindows(true)
      javaScriptCanOpenWindowsAutomatically = true // onCreateWindow blocks and reports the ones without a gesture
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
    }
    w.webViewClient = Client(main)
    w.webChromeClient = Chrome(main)
    w.setDownloadListener { u, _, _, _, _ -> onExternalUrl(mapOf("url" to u, "reason" to "download")) }
    installScripts(w, main)
    return w
  }

  private fun installScripts(w: WebView, main: Boolean) {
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
      pageStartScripts = listOfNotNull(consent, translate)
    }
  }

  private var pageStartScripts: List<String> = emptyList()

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

  private inner class Client(private val main: Boolean) : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
      val uri = request.url
      val scheme = uri.scheme?.lowercase()
      if (scheme == "http" || scheme == "https") {
        if (request.isForMainFrame && isHandedOff(uri.host)) {
          onExternalUrl(mapOf("url" to uri.toString(), "reason" to "handoff"))
          return true
        }
        return false
      }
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
      onExternalUrl(mapOf("url" to uri.toString(), "reason" to "scheme"))
      return true
    }

    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
      if (!main) return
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
      if (main) emitNavigation()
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
      view.destroy()
      web = null
      loadedUrl = null
      onLoadError(mapOf("url" to u, "code" to -1, "description" to "The page stopped working"))
      propsDidUpdate()
      return true
    }
  }

  private inner class Chrome(private val main: Boolean) : WebChromeClient() {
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
      if (!isUserGesture || activity == null) {
        onPopupBlocked(mapOf("url" to (view.hitTestResult.extra ?: "")))
        return false
      }
      val child = buildWebView(main = false)
      val dialog = Dialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
      val frame = FrameLayout(activity)
      frame.addView(child, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
      val close = Button(activity).apply { text = "Close"; setOnClickListener { closePopup(dialog, child) } }
      frame.addView(close, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END))
      child.webChromeClient = object : WebChromeClient() {
        override fun onCloseWindow(window: WebView) = closePopup(dialog, child)
      }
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
    (child.parent as? ViewGroup)?.removeView(child)
    child.destroy()
  }

  internal fun destroyBrowser() {
    popups.toList().forEach { closePopup(it.first, it.second) }
    replies.clear()
    val w = web ?: return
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
