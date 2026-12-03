// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

import CryptoKit
import WebKit

/// Per-site data stores. Only container ids are ever stored or compared, never site keys.
@MainActor
enum Containers {
  nonisolated static var supported: Bool {
    if #available(iOS 17.0, *) { return true }
    return false
  }

  private static var live: [String: Int] = [:]
  private static let defaults = UserDefaults(suiteName: "news.mera.browser.containers") ?? .standard
  private static let pendingKey = "pendingDeletion"

  private static var pending: Set<String> {
    get { Set(defaults.stringArray(forKey: pendingKey) ?? []) }
    set { defaults.set(Array(newValue), forKey: pendingKey) }
  }

  nonisolated static func containerId(_ siteKey: String) -> String {
    var b = Array(SHA256.hash(data: Data(("mera-news-browser:v1:" + siteKey).utf8)).prefix(16))
    b[6] = (b[6] & 0x0f) | 0x50
    b[8] = (b[8] & 0x3f) | 0x80
    let u = UUID(uuid: (b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]))
    return u.uuidString.lowercased()
  }

  static func retain(_ id: String) { live[id, default: 0] += 1 }

  static func release(_ id: String) {
    let n = (live[id] ?? 1) - 1
    live[id] = n > 0 ? n : nil
    if n <= 0, pending.contains(id) { Task { await retryPending() } }
  }

  /// WebKit's static store calls (allDataStoreIdentifiers, remove(forIdentifier:)) assume WebKit is
  /// initialised; before any WKWebView or store exists they crash on a null main RunLoop (iOS 26).
  /// The default store's accessor runs WebKit's initialisation.
  private static func initWebKit() { _ = WKWebsiteDataStore.default() }

  /// Removes one store unless a view uses it; failures stay in the pending list.
  private static func remove(_ id: String) async {
    guard #available(iOS 17.0, *) else { return }
    initWebKit()
    guard live[id] == nil else { pending.insert(id); return }
    guard let uuid = UUID(uuidString: id) else { pending.remove(id); return }
    do {
      try await WKWebsiteDataStore.remove(forIdentifier: uuid)
      pending.remove(id)
    } catch {
      pending.insert(id)
    }
  }

  static func retryPending() async {
    for id in pending { await remove(id) }
  }

  /// Returns the number of deletions still waiting.
  static func sweep(_ keepSiteKeys: [String]) async -> Int {
    guard #available(iOS 17.0, *) else { return 0 }
    initWebKit()
    let keep = Set(keepSiteKeys.map(containerId))
    pending.subtract(keep)
    for uuid in await WKWebsiteDataStore.allDataStoreIdentifiers {
      let id = uuid.uuidString.lowercased()
      if isOurs(uuid), !keep.contains(id) { await remove(id) }
    }
    await retryPending()
    return pending.count
  }

  /// True only for ids containerId produces (UUID version 5, RFC 4122 variant); other stores belong to the host app.
  private static func isOurs(_ uuid: UUID) -> Bool {
    let b = uuid.uuid
    return (b.6 >> 4) == 5 && (b.8 >> 6) == 0b10
  }

  /// Returns true when the deletion has to wait.
  static func wipeSite(_ siteKey: String) async -> Bool {
    if #available(iOS 17.0, *) {
      let id = containerId(siteKey)
      await remove(id)
      return pending.contains(id)
    }
    let store = WKWebsiteDataStore.default()
    let records = await store.dataRecords(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes())
    let mine = records.filter { $0.displayName == siteKey || $0.displayName.hasSuffix("." + siteKey) }
    await store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), for: mine)
    return false
  }

  static func wipeAll() async {
    if #available(iOS 17.0, *) {
      initWebKit()
      for uuid in await WKWebsiteDataStore.allDataStoreIdentifiers where isOurs(uuid) { await remove(uuid.uuidString.lowercased()) }
      await retryPending()
    }
    await WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
  }

  static func store(for container: [String: Any]?) -> (store: WKWebsiteDataStore, id: String?) {
    guard container?["kind"] as? String == "site", let key = container?["siteKey"] as? String else {
      return (.nonPersistent(), nil)
    }
    if #available(iOS 17.0, *) {
      let id = containerId(key)
      return (WKWebsiteDataStore(forIdentifier: UUID(uuidString: id)!), id)
    }
    return (.default(), nil)
  }
}
