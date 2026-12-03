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

/// Records when a touch last began; a window.open soon after counts as user-initiated.
private final class TouchStamp: UIGestureRecognizer, UIGestureRecognizerDelegate {
  var last = Date.distantPast
  override init(target: Any?, action: Selector?) {
    super.init(target: target, action: action)
    delegate = self
    cancelsTouchesInView = false
  }
  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    last = Date()
    state = .failed
  }
  func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith o: UIGestureRecognizer) -> Bool { true }
}

private final class PopupController: UIViewController {
  let web: WKWebView
  private var titleObserver: NSKeyValueObservation?
  init(web: WKWebView) {
    self.web = web
    super.init(nibName: nil, bundle: nil)
    titleObserver = web.observe(\.title) { [weak self] w, _ in self?.title = w.title }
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
  var handoffHosts: [String] = []
  private(set) var webView: WKWebView?

  private static let world = WKContentWorld.world(name: "mera")
  private static let schemes: Set<String> = ["http", "https", "about", "blob", "data"]
  private var loadedURL: URL?
  private var containerId: String?
  private var observers: [NSKeyValueObservation] = []
  private var pending: [String: (Any?, String?) -> Void] = [:]
  private let touch = TouchStamp(target: nil, action: nil)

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
    if !Self.schemes.contains(url.scheme?.lowercased() ?? "") {
      if mainFrame { onExternalUrl(["url": url.absoluteString, "reason": "scheme"]) }
      return decisionHandler(.cancel)
    }
    if mainFrame, let host = url.host, isHandoff(host) {
      onExternalUrl(["url": url.absoluteString, "reason": "handoff"])
      return decisionHandler(.cancel)
    }
    decisionHandler(.allow)
  }

  public func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                      decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")
    if !response.canShowMIMEType || disposition?.lowercased().hasPrefix("attachment") == true {
      if response.isForMainFrame, let url = response.response.url {
        onExternalUrl(["url": url.absoluteString, "reason": "download"])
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
    // -999 is a cancelled load; WebKit 102 is the load we cancelled for a download or handoff.
    if (e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled) || (e.domain == "WebKitErrorDomain" && e.code == 102) { return }
    let url = (e.userInfo[NSURLErrorFailingURLErrorKey] as? URL) ?? webView.url
    onLoadError(["url": url?.absoluteString ?? "", "code": e.code, "description": e.localizedDescription])
  }

  public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    webView.reload()
  }

  // MARK: Popups and panels

  private func topController() -> UIViewController? {
    var top = window?.rootViewController
    while let next = top?.presentedViewController { top = next }
    return top
  }

  public func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                      for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    // shortcut: WebKit exposes no user-gesture flag, so a touch in the last 3 s stands in for one.
    let gesture = action.navigationType == .linkActivated || Date().timeIntervalSince(touch.last) < 3
    guard gesture, let top = topController() else {
      onPopupBlocked(["url": action.request.url?.absoluteString ?? ""])
      return nil
    }
    let child = WKWebView(frame: .zero, configuration: configuration)
    child.navigationDelegate = self
    child.uiDelegate = self
    let popup = PopupController(web: child)
    popup.navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak popup] _ in
      popup?.dismiss(animated: true)
    })
    top.present(UINavigationController(rootViewController: popup), animated: true)
    return child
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
    guard let top = topController(), !top.isBeingDismissed, !top.isBeingPresented else { return cancelled() }
    let alert = UIAlertController(title: frame.securityOrigin.host, message: message, preferredStyle: .alert)
    if let field { alert.addTextField { $0.text = field } }
    for (title, style, done) in actions {
      alert.addAction(UIAlertAction(title: title, style: style) { _ in done(alert.textFields?.first?.text) })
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
