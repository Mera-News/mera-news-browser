// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
package news.mera.browser

import android.os.Handler
import android.os.Looper
import android.webkit.WebStorage
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

internal class SourceProp : Record {
  @Field var url: String = ""
}

internal class ContainerProp : Record {
  @Field var kind: String = "ephemeral"
  @Field var siteKey: String? = null
}

class MeraBrowserModule : Module() {
  private val ctx get() = requireNotNull(appContext.reactContext) { "No React context" }

  override fun definition() = ModuleDefinition {
    Name("MeraBrowser")

    // Runs before any view can be created, so profiles left from the last run are free to delete.
    // ProfileStore is main-thread only; the post is queued before the JS bundle can render a view.
    OnCreate {
      appContext.reactContext?.let { c -> Handler(Looper.getMainLooper()).post { Containers.retryPending(c) } }
    }

    Function("capabilities") {
      mapOf(
        "siteContainers" to Containers.supportsProfiles,
        "allFramesAtStart" to WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT),
        "isolatedWorld" to false,
      )
    }

    AsyncFunction("sweep") { keep: List<String> ->
      mapOf("deferred" to Containers.sweep(ctx, keep.map { Containers.containerId(it) }.toSet()))
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("wipeSite") { siteKey: String ->
      val deferred = if (Containers.supportsProfiles) {
        Containers.delete(ctx, listOf(Containers.containerId(siteKey))) > 0
      } else {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
          WebStorageCompat.deleteBrowsingDataForSite(WebStorage.getInstance(), siteKey, { it.run() }, {})
        }
        false
      }
      mapOf("deferred" to deferred)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("wipeAll") {
      Containers.sweep(ctx, emptySet())
      Containers.clearDefaultStore()
    }.runOnQueue(Queues.MAIN)

    View(MeraBrowserView::class) {
      Events("onNavigation", "onMessage", "onExternalUrl", "onPopupBlocked", "onLoadError")

      Prop("source") { view: MeraBrowserView, source: SourceProp -> view.url = source.url }
      Prop("container") { view: MeraBrowserView, c: ContainerProp -> view.container = c }
      Prop("translateScript") { view: MeraBrowserView, s: String? -> view.translateScript = s }
      Prop("consentScript") { view: MeraBrowserView, s: String? -> view.consentScript = s }
      Prop("denyScript") { view: MeraBrowserView, s: String? -> view.denyScript = s }
      Prop("protections") { view: MeraBrowserView, p: Map<String, Boolean>? -> view.protections = p ?: emptyMap() }
      Prop("handoffHosts") { view: MeraBrowserView, h: List<String> -> view.handoffHosts = h.map { it.lowercase() } }

      OnViewDidUpdateProps { view: MeraBrowserView -> view.propsDidUpdate() }
      OnViewDestroys { view: MeraBrowserView -> view.destroyBrowser() }

      AsyncFunction("goBack") { view: MeraBrowserView -> view.web?.let { if (it.canGoBack()) { view.userNavigated(); it.goBack() } } }.runOnQueue(Queues.MAIN)
      AsyncFunction("goForward") { view: MeraBrowserView -> view.web?.let { if (it.canGoForward()) { view.userNavigated(); it.goForward() } } }.runOnQueue(Queues.MAIN)
      AsyncFunction("reload") { view: MeraBrowserView -> view.reloadPage() }.runOnQueue(Queues.MAIN)
      AsyncFunction("stopLoading") { view: MeraBrowserView -> view.web?.stopLoading() }.runOnQueue(Queues.MAIN)
      AsyncFunction("reply") { view: MeraBrowserView, replyId: String, data: String -> view.reply(replyId, data) }.runOnQueue(Queues.MAIN)
      AsyncFunction("evaluateInPage") { view: MeraBrowserView, js: String -> view.web?.evaluateJavascript(js, null) }.runOnQueue(Queues.MAIN)
    }
  }
}
