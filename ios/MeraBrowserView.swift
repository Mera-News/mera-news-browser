// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

import ExpoModulesCore
import WebKit

/// Holds the handler without retaining the view (the content controller retains its handlers).
private final class Relay: NSObject, WKScriptMessageHandlerWithReply {
  weak var owner: MeraBrowserView?
  let channel: String
  init(owner: MeraBrowserView, channel: String) {
    self.owner = owner
    self.channel = channel
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                             replyHandler: @escaping (Any?, String?) -> Void) {
    guard let owner else { return replyHandler(nil, nil) }
    owner.receive(message, channel: channel, reply: replyHandler)
  }
}

/// Records when a tap last ended without moving; WebKit gives no gesture flag for window.open or downloads.
/// A scroll or drag never counts, and a stamp is used once.
private final class TouchStamp: UIGestureRecognizer, UIGestureRecognizerDelegate {
  private var last = Date.distantPast
  private var start = CGPoint.zero
  override init(target: Any?, action: Selector?) {
    super.init(target: target, action: action)
    delegate = self
    cancelsTouchesInView = false
  }
  /// True while a tap that ended in the last 3 s is unused; does not use it.
  var isFresh: Bool { Date().timeIntervalSince(last) < 3 }
  /// True once for a tap that ended in the last 3 s.
  func consume() -> Bool {
    defer { last = .distantPast }
    return Date().timeIntervalSince(last) < 3
  }
  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    start = touches.first?.location(in: view) ?? .zero
  }
  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let p = touches.first?.location(in: view) else { return }
    if hypot(p.x - start.x, p.y - start.y) > 10 { state = .failed }
  }
  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    last = Date()
    state = .failed
  }
  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }
  func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith o: UIGestureRecognizer) -> Bool { true }
}

private final class PopupController: UIViewController {
  let web: WKWebView
  private var urlObserver: NSKeyValueObservation?
  /// blob: shows the host inside it; about:blank and other host-less URLs show the opener's host.
  private static func address(_ url: URL?, opener: String) -> String {
    if let h = url?.host, !h.isEmpty { return h }
    if url?.scheme == "blob", let s = url?.absoluteString.dropFirst(5), let h = URL(string: String(s))?.host { return h }
    return opener
  }
  init(web: WKWebView, opener: String) {
    self.web = web
    super.init(nibName: nil, bundle: nil)
    // The address is the real host of the current URL, never a title the page chose.
    urlObserver = web.observe(\.url, options: [.initial, .new]) { [weak self] w, _ in self?.title = Self.address(w.url, opener: opener) }
  }
  required init?(coder: NSCoder) { fatalError() }
  override func loadView() { view = web }
}

public final class MeraBrowserView: ExpoView, WKNavigationDelegate, WKUIDelegate {
  let onNavigation = EventDispatcher()
  let onMessage = EventDispatcher()
  let onExternalUrl = EventDispatcher()
  let onPopupBlocked = EventDispatcher()
  let onLoadError = EventDispatcher()

  var pendingURL: URL?
  var container: [String: Any]?
  var translateScript: String?
  var consentScript: String?
  var denyScript: String?
  var handoffHosts: [String] = []
  /// permissions, motionSensors, dialogLimit, httpsUpgrade; a missing key is on.
  var protections: [String: Bool] = [:]
  // Snapshot taken when the web view is built, so a later prop change waits for the next view.
  private var builtProtections: [String: Bool] = [:]
  private func on(_ key: String) -> Bool { builtProtections[key] ?? true }
  private(set) var webView: WKWebView?

  private static let world = WKContentWorld.world(name: "mera")
  private static let schemes: Set<String> = ["http", "https", "about", "blob", "data"]
  private var loadedURL: URL?
  private var containerId: String?
  private var observers: [NSKeyValueObservation] = []
  private var pending: [String: (Any?, String?) -> Void] = [:]
  private let touch = TouchStamp(target: nil, action: nil)
  /// Dialogs shown back to back (each within a second of the last one's dismissal) on this page.
  private var dialogChain = 0
  private var dialogEnd = Date.distantPast
  private var crashes: [String: [Date]] = [:]
  /// Main-frame http URLs we are retrying as https, by host, until that load ends.
  private var upgrading: [String: URL] = [:]
  /// Hosts that failed over https this session and stay on http.
  private static var httpHosts: Set<String> = []
  private static let tlsFailures: Set<Int> = [
    NSURLErrorSecureConnectionFailed, NSURLErrorServerCertificateHasBadDate, NSURLErrorServerCertificateUntrusted,
    NSURLErrorServerCertificateHasUnknownRoot, NSURLErrorServerCertificateNotYetValid, NSURLErrorClientCertificateRejected,
    NSURLErrorCannotConnectToHost, NSURLErrorTimedOut, NSURLErrorNetworkConnectionLost,
  ]

  deinit {
    pending.values.forEach { $0(nil, nil) }
    if let id = containerId { Task { @MainActor in Containers.release(id) } }
  }

  override public func layoutSubviews() {
    super.layoutSubviews()
    webView?.frame = bounds
  }

  func propsUpdated() {
    let web = webView ?? makeWebView()
    if let url = pendingURL, url != loadedURL {
      loadedURL = url
      web.load(URLRequest(url: url))
    }
  }

  /// Document-start shim, then the script. `handler` is bound at injection so page code cannot swap it.
  private func shim(_ handler: String, _ script: String) -> String {
    """
    (function(){var h=window.webkit.messageHandlers.\(handler),n=0;
    window.__meraPost=function(c,d){return h.postMessage(JSON.stringify({seq:++n,channel:c,data:d})).then(function(r){
    if(r==null)return null;var p=JSON.parse(r);return p&&typeof p==='object'&&'seq' in p?p.data:p;});};})();
    \(script)
    """
  }

  private func makeWebView() -> WKWebView {
    builtProtections = protections
    let (store, id) = Containers.store(for: container)
    containerId = id
    if let id { Containers.retain(id) }

    let config = WKWebViewConfiguration()
    config.websiteDataStore = store
    config.allowsInlineMediaPlayback = true
    let ucc = config.userContentController
    if let s = translateScript {
      ucc.addUserScript(WKUserScript(source: shim("meraPage", s), injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Self.world))
      ucc.addScriptMessageHandler(Relay(owner: self, channel: "page"), contentWorld: Self.world, name: "meraPage")
    }
    if let s = consentScript {
      ucc.addUserScript(WKUserScript(source: shim("meraConsent", s), injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page))
      ucc.addScriptMessageHandler(Relay(owner: self, channel: "consent"), contentWorld: .page, name: "meraConsent")
    }

    // Location, camera and microphone stay off whatever the other scripts are doing.
    if let s = denyScript {
      ucc.addUserScript(WKUserScript(source: s, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page))
    }

    let web = WKWebView(frame: bounds, configuration: config)
    web.navigationDelegate = self
    web.uiDelegate = self
    web.addGestureRecognizer(touch)
    observers = [
      web.observe(\.url) { [weak self] _, _ in self?.emitNavigation() },
      web.observe(\.title) { [weak self] _, _ in self?.emitNavigation() },
      web.observe(\.isLoading) { [weak self] _, _ in self?.emitNavigation() },
      web.observe(\.estimatedProgress) { [weak self] _, _ in self?.emitNavigation() },
      web.observe(\.canGoBack) { [weak self] _, _ in self?.emitNavigation() },
      web.observe(\.canGoForward) { [weak self] _, _ in self?.emitNavigation() },
    ]
    addSubview(web)
    webView = web
    return web
  }

  private func emitNavigation() {
    guard let web = webView else { return }
    onNavigation([
      "url": web.url?.absoluteString ?? "",
      "title": web.title ?? "",
      "loading": web.isLoading,
      "progress": web.estimatedProgress,
      "canGoBack": web.canGoBack,
      "canGoForward": web.canGoForward,
    ])
  }

  // MARK: Messages

  fileprivate func receive(_ message: WKScriptMessage, channel: String, reply: @escaping (Any?, String?) -> Void) {
    guard let data = message.body as? String, pending.count < 256 else { return reply(nil, nil) }
    // A popup shares this handler; its walker must not replace the main page's document id.
    if channel == "page" && message.webView !== webView { return reply(nil, nil) }
    let id = UUID().uuidString
    pending[id] = reply
    DispatchQueue.main.asyncAfter(deadline: .now() + 60) { [weak self] in
      self?.pending.removeValue(forKey: id)?(nil, nil)
    }
    let o = message.frameInfo.securityOrigin
    let port = o.port > 0 ? ":\(o.port)" : ""
    onMessage([
      "channel": channel,
      "data": data,
      "origin": "\(o.protocol)://\(o.host)\(port)",
      "isMainFrame": message.frameInfo.isMainFrame,
      "replyId": id,
    ])
  }

  func reply(_ replyId: String, _ data: String) {
    pending.removeValue(forKey: replyId)?(data, nil)
  }

  /// Host-driven navigation is the reader's, so it starts the dialog cap over.
  func navigate(_ go: (WKWebView) -> Void) {
    guard let web = webView else { return }
    resetDialogs()
    go(web)
  }

  func evaluateInPage(_ js: String) {
    webView?.evaluateJavaScript(js, in: nil, in: Self.world) { _ in }
  }

  // MARK: Navigation

  private func isHandoff(_ host: String) -> Bool {
    let h = host.lowercased()
    return handoffHosts.contains { p in
      let p = p.lowercased()
      return p.hasPrefix("*.") ? h.hasSuffix(String(p.dropFirst())) : h == p
    }
  }

  public func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                      decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = action.request.url else { return decisionHandler(.allow) }
    let mainFrame = action.targetFrame?.isMainFrame ?? true
    let scheme = url.scheme?.lowercased() ?? ""
    if !Self.schemes.contains(scheme) {
      if mainFrame { external(webView, url, "scheme") }
      return decisionHandler(.cancel)
    }
    if mainFrame, let host = url.host, isHandoff(host) {
      external(webView, url, "handoff")
      return decisionHandler(.cancel)
    }
    // The reader's own tap or form starts a fresh page, so the dialog cap starts over; a page's own reload does not.
    if mainFrame, webView === self.webView, [.linkActivated, .formSubmitted].contains(action.navigationType), touch.isFresh {
      resetDialogs()
    }
    // WebKit may already refuse a page-made top-level data: load; this makes it certain. Downloads, our own load, reload and history stay.
    if mainFrame, scheme == "data", url != loadedURL, !action.shouldPerformDownload,
       [.linkActivated, .formSubmitted, .other].contains(action.navigationType) {
      return decisionHandler(.cancel)
    }
    // https sent the reader back to http: the site wants http, so stop upgrading it.
    if on("httpsUpgrade"), action.targetFrame?.isMainFrame == true, scheme == "http", webView === self.webView, let host = url.host?.lowercased(), upgrading[host] != nil {
      Self.httpHosts.insert(host)
      upgrading[host] = nil
      return decisionHandler(.allow)
    }
    // Only a top-level GET to a host that has not failed over https; frames and subresources are WebKit's business.
    // History and reload stay as they are, so Back can never be pushed forward again.
    if on("httpsUpgrade"), action.targetFrame?.isMainFrame == true, scheme == "http", action.request.httpMethod == "GET", webView === self.webView,
       ![.backForward, .reload].contains(action.navigationType),
       let host = url.host?.lowercased(), !Self.httpHosts.contains(host), upgrading[host] == nil,
       var c = URLComponents(url: url, resolvingAgainstBaseURL: false) {
      c.scheme = "https"
      if let https = c.url {
        upgrading[host] = url
        DispatchQueue.main.async { webView.load(URLRequest(url: https)) }
        return decisionHandler(.cancel)
      }
    }
    decisionHandler(.allow)
  }

  private func stamp(_ web: WKWebView) -> TouchStamp {
    web.gestureRecognizers?.compactMap { $0 as? TouchStamp }.first ?? touch
  }

  private func external(_ web: WKWebView, _ url: URL, _ reason: String) {
    let tap = stamp(web).consume()
    onExternalUrl(["url": url.absoluteString, "reason": reason, "userGesture": tap])
  }

  private func resetDialogs() {
    dialogChain = 0
    dialogEnd = .distantPast
  }

  public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    upgrading.removeAll()
  }

  public func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                      decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")
    if !response.canShowMIMEType || disposition?.lowercased().hasPrefix("attachment") == true {
      if response.isForMainFrame, let url = response.response.url {
        external(webView, url, "download")
      }
      return decisionHandler(.cancel)
    }
    decisionHandler(.allow)
  }

  public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    fail(webView, error)
  }

  public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    fail(webView, error)
  }

  private func fail(_ webView: WKWebView, _ error: Error) {
    guard webView === self.webView else { return }
    let e = error as NSError
    // -999 is a cancelled load; WebKit 102 is the load we cancelled for a download, handoff or upgrade. Neither ends an upgrade.
    if (e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled) || (e.domain == "WebKitErrorDomain" && e.code == 102) { return }
    let failed = (e.userInfo[NSURLErrorFailingURLErrorKey] as? URL) ?? webView.url
    if failed?.scheme == "https", let host = failed?.host?.lowercased(), let http = upgrading[host],
       e.domain == NSURLErrorDomain, Self.tlsFailures.contains(e.code) {
      Self.httpHosts.insert(host)
      upgrading[host] = nil
      webView.load(URLRequest(url: http))
      return
    }
    if let host = failed?.host?.lowercased() { upgrading[host] = nil }
    let url = (e.userInfo[NSURLErrorFailingURLErrorKey] as? URL) ?? webView.url
    onLoadError(["url": url?.absoluteString ?? "", "code": e.code, "description": e.localizedDescription])
  }

  public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    // At most two reloads per URL per minute, then the host gets a load error instead of a crash loop.
    let key = (webView.url ?? loadedURL)?.host ?? "" // by host: a page that rewrites its own URL cannot dodge the cap
    let recent = (crashes[key] ?? []).filter { Date().timeIntervalSince($0) < 60 }
    crashes[key] = recent + [Date()]
    if recent.count < 2 { webView.reload(); return }
    if webView === self.webView {
      onLoadError(["url": (webView.url ?? loadedURL)?.absoluteString ?? "", "code": 0, "description": "The page stopped responding."])
    }
  }

  // MARK: Popups and panels

  private func topController() -> UIViewController? {
    var top = window?.rootViewController
    while let next = top?.presentedViewController { top = next }
    return top
  }

  public func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                      for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    // shortcut: WebKit exposes no user-gesture flag, so a tap that ended in the last 3 s stands in for one.
    let gesture = action.navigationType == .linkActivated || stamp(webView).consume()
    guard gesture, let top = topController() else {
      onPopupBlocked(["url": action.request.url?.absoluteString ?? ""])
      return nil
    }
    let child = WKWebView(frame: .zero, configuration: configuration)
    child.navigationDelegate = self
    child.uiDelegate = self
    child.addGestureRecognizer(TouchStamp(target: nil, action: nil))
    let popup = PopupController(web: child, opener: webView.url?.host ?? "")
    popup.navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak popup] _ in
      popup?.dismiss(animated: true)
    })
    top.present(UINavigationController(rootViewController: popup), animated: true)
    return child
  }

  // Without these a site would raise a system prompt naming the host app. iOS only: motion sensors are denied too.
  @available(iOS 15.0, *)
  public func webView(_ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin,
                      initiatedByFrame frame: WKFrameInfo, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
    decisionHandler(on("motionSensors") ? .deny : .prompt)
  }

  @available(iOS 15.0, *)
  public func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                      initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                      decisionHandler: @escaping (WKPermissionDecision) -> Void) {
    decisionHandler(on("permissions") ? .deny : .prompt)
  }

  public func webViewDidClose(_ webView: WKWebView) {
    var r: UIResponder? = webView
    while let cur = r {
      if let popup = cur as? PopupController { popup.dismiss(animated: true); return }
      r = cur.next
    }
  }

  private func panel(_ webView: WKWebView, frame: WKFrameInfo, message: String, field: String? = nil,
                     actions: [(String, UIAlertAction.Style, (String?) -> Void)], cancelled: @escaping () -> Void) {
    // Dialogs asked within a second of the last one's dismissal chain; after 3 the rest finish as cancel unseen,
    // whoever asks. A slow reader cannot slip under a wall-clock window, and only the reader's own navigation resets it.
    if dialogChain < 3, Date().timeIntervalSince(dialogEnd) > 1 { dialogChain = 0 }
    if on("dialogLimit"), dialogChain >= 3 {
      dialogEnd = Date()
      return cancelled()
    }
    guard let top = topController(), !top.isBeingDismissed, !top.isBeingPresented else { return cancelled() }
    dialogChain += 1
    let alert = UIAlertController(title: frame.securityOrigin.host, message: message, preferredStyle: .alert)
    if let field { alert.addTextField { $0.text = field } }
    for (title, style, done) in actions {
      alert.addAction(UIAlertAction(title: title, style: style) { [weak self] _ in
        self?.dialogEnd = Date()
        done(alert.textFields?.first?.text)
      })
    }
    top.present(alert, animated: true)
    if alert.presentingViewController == nil { cancelled() }
  }

  public func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                      initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
    panel(webView, frame: frame, message: message, actions: [("OK", .default, { _ in completionHandler() })], cancelled: completionHandler)
  }

  public func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                      initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
    panel(webView, frame: frame, message: message,
          actions: [("Cancel", .cancel, { _ in completionHandler(false) }), ("OK", .default, { _ in completionHandler(true) })],
          cancelled: { completionHandler(false) })
  }

  public func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                      initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
    panel(webView, frame: frame, message: prompt, field: defaultText ?? "",
          actions: [("Cancel", .cancel, { _ in completionHandler(nil) }), ("OK", .default, { completionHandler($0) })],
          cancelled: { completionHandler(nil) })
  }
}
