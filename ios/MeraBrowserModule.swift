// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

import ExpoModulesCore

public class MeraBrowserModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MeraBrowser")

    OnCreate {
      Task { @MainActor in await Containers.retryPending() }
    }

    Function("capabilities") { () -> [String: Bool] in
      ["siteContainers": Containers.supported, "allFramesAtStart": true, "isolatedWorld": true]
    }

    AsyncFunction("sweep") { (keep: [String], promise: Promise) in
      Task { @MainActor in promise.resolve(["deferred": await Containers.sweep(keep)]) }
    }

    AsyncFunction("wipeSite") { (siteKey: String, promise: Promise) in
      Task { @MainActor in promise.resolve(["deferred": await Containers.wipeSite(siteKey)]) }
    }

    AsyncFunction("wipeAll") { (promise: Promise) in
      Task { @MainActor in
        await Containers.wipeAll()
        promise.resolve()
      }
    }

    View(MeraBrowserView.self) {
      Events("onNavigation", "onMessage", "onExternalUrl", "onPopupBlocked", "onLoadError")

      Prop("source") { (view, source: [String: Any]?) in
        view.pendingURL = (source?["url"] as? String).flatMap(URL.init(string:))
      }
      Prop("container") { (view, container: [String: Any]?) in view.container = container }
      Prop("translateScript") { (view, script: String?) in view.translateScript = script }
      Prop("consentScript") { (view, script: String?) in view.consentScript = script }
      Prop("denyScript") { (view, script: String?) in view.denyScript = script }
      Prop("protections") { (view, p: [String: Bool]?) in view.protections = p ?? [:] }
      Prop("handoffHosts") { (view, hosts: [String]?) in view.handoffHosts = hosts ?? [] }

      OnViewDidUpdateProps { view in view.propsUpdated() }

      AsyncFunction("goBack") { (view: MeraBrowserView) in view.navigate { $0.goBack() } }.runOnQueue(.main)
      AsyncFunction("goForward") { (view: MeraBrowserView) in view.navigate { $0.goForward() } }.runOnQueue(.main)
      AsyncFunction("reload") { (view: MeraBrowserView) in view.navigate { $0.reload() } }.runOnQueue(.main)
      AsyncFunction("stopLoading") { (view: MeraBrowserView) in view.webView?.stopLoading() }.runOnQueue(.main)
      AsyncFunction("reply") { (view: MeraBrowserView, replyId: String, data: String) in
        view.reply(replyId, data)
      }.runOnQueue(.main)
      AsyncFunction("evaluateInPage") { (view: MeraBrowserView, js: String) in
        view.evaluateInPage(js)
      }.runOnQueue(.main)
    }
  }
}
