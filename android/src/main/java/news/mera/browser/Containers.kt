// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
package news.mera.browser

import android.content.Context
import android.webkit.CookieManager
import android.webkit.WebStorage
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewFeature
import java.security.MessageDigest

// Site data lives in one WebView profile per site: "mnb-<container id>". Only opaque ids are ever stored.
internal object Containers {
  private const val PREFIX = "mnb-"
  const val TMP = "tmp"
  private const val PREFS = "mera_browser_containers"
  private const val PENDING = "pending"

  // Profiles a WebView was bound to in this process. The platform refuses to delete a profile in use,
  // and cannot tell us when a destroyed WebView released it, so these wait for the next process.
  private val loaded = HashSet<String>()

  private var ephemeralLive = 0

  @Synchronized fun ephemeralOpened() { ephemeralLive++ }

  /** True when this was the last live ephemeral view, so the shared profile may be cleared. */
  @Synchronized fun ephemeralClosed(): Boolean { ephemeralLive = maxOf(0, ephemeralLive - 1); return ephemeralLive == 0 }

  val supportsProfiles get() = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

  fun containerId(siteKey: String): String {
    val h = MessageDigest.getInstance("SHA-256").digest("mera-news-browser:v1:$siteKey".toByteArray(Charsets.UTF_8))
    h[6] = ((h[6].toInt() and 0x0f) or 0x50).toByte()
    h[8] = ((h[8].toInt() and 0x3f) or 0x80).toByte()
    val x = h.take(16).joinToString("") { "%02x".format(it) }
    return "${x.substring(0, 8)}-${x.substring(8, 12)}-${x.substring(12, 16)}-${x.substring(16, 20)}-${x.substring(20)}"
  }

  fun profileName(id: String) = PREFIX + id

  // A wipe deferred for this profile already emptied it; reopening the site must not get the new data deleted at next start.
  @Synchronized
  fun markLoaded(ctx: Context, id: String) {
    loaded.add(id)
    if (id == TMP) return
    val pending = prefs(ctx).getStringSet(PENDING, emptySet()) ?: return
    if (id in pending) prefs(ctx).edit().putStringSet(PENDING, HashSet(pending).also { it.remove(id) }).apply()
  }

  private fun prefs(ctx: Context) = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** Deletes the profiles now where the platform allows it; returns how many had to wait. */
  @Synchronized
  fun delete(ctx: Context, ids: Collection<String>): Int {
    val pending = HashSet(prefs(ctx).getStringSet(PENDING, emptySet()) ?: emptySet())
    var deferred = 0
    val store = if (supportsProfiles) ProfileStore.getInstance() else null
    for (id in ids) {
      val name = profileName(id)
      val done = store != null && if (id in loaded) {
        // Empty it now so the data is gone even though the profile itself waits.
        store.getProfile(name)?.let { it.cookieManager.removeAllCookies(null); it.webStorage.deleteAllData() }
        false
      } else {
        try { store.deleteProfile(name); true } catch (e: IllegalStateException) { false }
      }
      if (done) pending.remove(id) else { pending.add(id); deferred++ }
    }
    prefs(ctx).edit().putStringSet(PENDING, pending).apply()
    return deferred
  }

  /** Module start: runs before any view exists, so nothing is loaded yet. */
  fun retryPending(ctx: Context) {
    val pending = prefs(ctx).getStringSet(PENDING, emptySet()) ?: emptySet()
    delete(ctx, pending + TMP)
  }

  /** Deletes every profile of ours whose id is not in keepIds, the ephemeral one included. */
  fun sweep(ctx: Context, keepIds: Set<String>): Int {
    if (!supportsProfiles) return 0
    val ids = ProfileStore.getInstance().allProfileNames
      .filter { it.startsWith(PREFIX) }.map { it.removePrefix(PREFIX) }.filter { it !in keepIds }
    return delete(ctx, ids)
  }

  fun clearDefaultStore() {
    CookieManager.getInstance().removeAllCookies(null)
    WebStorage.getInstance().deleteAllData()
  }
}
