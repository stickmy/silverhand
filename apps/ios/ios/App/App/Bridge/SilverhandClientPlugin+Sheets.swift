import Capacitor
import SilverhandNative
import UIKit

extension SilverhandClientPlugin {
  private func presentJSONSheet<State: Decodable>(
    _ type: State.Type,
    from call: CAPPluginCall,
    invalidMessage: String,
    presentError: String,
    show: @escaping @MainActor (State, UIViewController) -> Bool
  ) {
    guard let state = decodeJSON(type, from: call) else {
      call.reject(invalidMessage)
      return
    }
    onMain {
      guard let host = self.bridge?.viewController, host.view.window != nil,
        show(state, host)
      else {
        call.reject(presentError)
        return
      }
      call.resolve()
    }
  }

  // MARK: - Files & Context Menu

  @objc func saveAttachment(_ call: CAPPluginCall) {
    Task { @MainActor in
      guard let encoded = call.getString("base64"), let bytes = Data(base64Encoded: encoded),
        let filename = call.getString("filename"),
        let host = self.bridge?.viewController, host.view.window != nil,
        host.presentedViewController == nil
      else {
        call.reject("Unable to present file saving")
        return
      }
      do {
        let picker = try AttachmentExportController(bytes: bytes, filename: filename) { completed in
          call.resolve(["completed": completed])
        }
        host.present(picker, animated: true)
      } catch { call.reject(error.localizedDescription) }
    }
  }

  @objc func contextMenuAvailable(_ call: CAPPluginCall) {
    call.resolve(["available": SilverhandContextMenu.isAvailable])
  }

  @objc func contextMenuShow(_ call: CAPPluginCall) {
    let menu = call.getObject("menu") ?? [:]
    let point = menu["point"] as? JSObject ?? [:]
    let request = ContextMenuRequest(
      point: CGPoint(x: point["x"] as? Double ?? 0, y: point["y"] as? Double ?? 0),
      reactions: (menu["reactions"] as? JSArray ?? []).compactMap { value in
        guard let item = value as? JSObject, let emoji = item["emoji"] as? String else { return nil }
        return (emoji, item["label"] as? String ?? emoji)
      },
      sections: ContextMenuItem.sections(menu["sections"]))
    Task { @MainActor in
      guard let web = self.bridge?.webView else {
        call.reject("Unable to present the menu")
        return
      }
      let shown = SilverhandContextMenu.present(request, over: web) { choice in
        switch choice {
        case .item(let id): call.resolve(["choice": ["kind": "item", "id": id]])
        case .react(let emoji): call.resolve(["choice": ["kind": "react", "emoji": emoji]])
        case nil: call.resolve([:])
        }
      }
      if !shown { call.reject("Unable to present the menu") }
    }
  }

  // MARK: - Sheets & Dialogs

  @objc func authScreenShow(_ call: CAPPluginCall) {
    guard let state = call.getObject("state").flatMap(AuthScreenState.init) else {
      call.reject("Missing sign-in screen state")
      return
    }
    onMain {
      guard let root = self.navigationHost ?? self.bridge?.viewController, root.view.window != nil
      else {
        call.reject("Unable to present the sign-in screen")
        return
      }
      self.authScreen.show(state, from: root)
      self.navigationHost?.dismissLaunchCurtain(animated: false)
      call.resolve()
    }
  }

  @objc func authScreenHide(_ call: CAPPluginCall) {
    onMain {
      self.authScreen.hide()
      call.resolve()
    }
  }

  @objc func filterSheetShow(_ call: CAPPluginCall) {
    guard let state = call.getObject("state").flatMap(FilterSheetState.init) else {
      call.reject("Missing filter sheet state")
      return
    }
    onMain {
      guard let host = self.bridge?.viewController, host.view.window != nil,
        self.filterSheet.show(state, from: host)
      else {
        call.reject("Unable to present the filters")
        return
      }
      call.resolve()
    }
  }

  @objc func filterSheetHide(_ call: CAPPluginCall) {
    onMain {
      self.filterSheet.hide()
      call.resolve()
    }
  }

  @objc func confirmDialogShow(_ call: CAPPluginCall) {
    guard let title = call.getString("title"),
      let confirmLabel = call.getString("confirmLabel"),
      let cancelLabel = call.getString("cancelLabel")
    else {
      call.reject("Missing confirm dialog fields")
      return
    }
    let message = call.getString("message")
    let destructive = call.getBool("destructive") ?? false
    onMain {
      guard let host = self.bridge?.viewController, host.view.window != nil else {
        call.resolve(["confirmed": false])
        return
      }
      SilverhandConfirmDialog.present(
        from: host,
        title: title,
        message: message,
        confirmLabel: confirmLabel,
        cancelLabel: cancelLabel,
        destructive: destructive
      ) { confirmed in
        call.resolve(["confirmed": confirmed])
      }
    }
  }

  @objc func createSheetShow(_ call: CAPPluginCall) {
    presentJSONSheet(
      CreateSheetState.self,
      from: call,
      invalidMessage: "Invalid create sheet state",
      presentError: "Unable to present create sheet"
    ) { state, host in
      self.createSheet.show(state, from: host)
    }
  }

  @objc func createSheetHide(_ call: CAPPluginCall) {
    onMain {
      self.createSheet.hide()
      call.resolve()
    }
  }

  @objc func projectSettingsSheetShow(_ call: CAPPluginCall) {
    presentJSONSheet(
      ProjectSettingsState.self,
      from: call,
      invalidMessage: "Invalid project settings state",
      presentError: "Unable to present project settings sheet"
    ) { state, host in
      self.projectSettingsSheet.show(state, from: host)
    }
  }

  @objc func projectSettingsSheetHide(_ call: CAPPluginCall) {
    onMain {
      self.projectSettingsSheet.hide()
      call.resolve()
    }
  }

  @objc func modalSheetShow(_ call: CAPPluginCall) {
    presentJSONSheet(
      ModalSheetState.self,
      from: call,
      invalidMessage: "Invalid modal sheet state",
      presentError: "Unable to present modal sheet"
    ) { state, host in
      self.modalSheet.show(state, from: host)
    }
  }

  @objc func modalSheetHide(_ call: CAPPluginCall) {
    onMain {
      self.modalSheet.hide()
      call.resolve()
    }
  }

  // MARK: - Media, Avatar & Text Previews

  @objc func avatarMakerEdit(_ call: CAPPluginCall) {
    let config = call.getObject("config") ?? [:]
    let parts = (config["parts"] as? [String: Any] ?? [:]).compactMapValues { $0 as? Int }
    let bg = config["bg"] as? Int ?? 0
    Task { @MainActor in
      guard let host = self.bridge?.viewController, host.view.window != nil,
        host.presentedViewController == nil
      else {
        call.reject("Unable to present the avatar editor")
        return
      }
      do {
        try SilverhandAvatarMaker.present(from: host, parts: parts, bg: bg) { result in
          guard let result else {
            call.resolve([:])
            return
          }
          call.resolve([
            "config": ["parts": result.config.parts, "bg": result.config.bg],
            "base64": result.png.base64EncodedString(),
          ])
        }
      } catch { call.reject(error.localizedDescription) }
    }
  }

  /// The image comes inline (`base64`), from a staged local handle (`nativeRef`),
  /// or as an attachment native downloads itself (`attachmentId`), so the sheet
  /// never waits on the page for full-resolution bytes.
  @objc func previewPng(_ call: CAPPluginCall) {
    Task { @MainActor in
      let inline = call.getString("base64").flatMap { Data(base64Encoded: $0) }
      let attachment = call.getString("attachmentId")
      let nativeRef = call.getString("nativeRef")
      guard inline != nil || attachment != nil || nativeRef != nil,
        let host = self.navigationHost ?? self.bridge?.viewController,
        host.view.window != nil,
        host.presentedViewController == nil
      else {
        call.reject("Unable to present the image preview")
        return
      }
      ImagePreviewController.present(
        title: call.getString("title") ?? "", shareLabel: call.getString("shareLabel") ?? "",
        closeLabel: call.getString("closeLabel") ?? "", from: host,
        load: {
          if let inline { return inline }
          if let nativeRef {
            guard let url = StagedUploadStore.shared.resolve(nativeRef) else {
              throw StagedUploadError.missingRef
            }
            return try await Task.detached(priority: .userInitiated) {
              try Data(contentsOf: url)
            }.value
          }
          let id = attachment?.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ""
          return try await self.client().download(path: "/api/attachments/\(id)")
        }
      ) { result in
        switch result {
        case .success(let shared): call.resolve(["shared": shared])
        case .failure(let error): call.reject(error.localizedDescription)
        }
      }
    }
  }

  @objc func sharePng(_ call: CAPPluginCall) {
    Task { @MainActor in
      guard let encoded = call.getString("base64"),
        let bytes = Data(base64Encoded: encoded),
        let image = UIImage(data: bytes),
        let host = self.navigationHost ?? self.bridge?.viewController,
        host.view.window != nil,
        host.presentedViewController == nil
      else {
        call.reject("Unable to present image sharing")
        return
      }

      // UIKit owns the image for the duration of sharing. No temporary file or
      // alternative file-picker lifecycle is introduced.
      let activity = UIActivityViewController(activityItems: [image], applicationActivities: nil)
      activity.completionWithItemsHandler = { _, completed, _, error in
        if let error { call.reject(error.localizedDescription) }
        else { call.resolve(["completed": completed]) }
      }
      if let popover = activity.popoverPresentationController {
        popover.sourceView = host.view
        popover.sourceRect = CGRect(x: host.view.bounds.midX, y: host.view.bounds.maxY - 1, width: 1, height: 1)
        popover.permittedArrowDirections = []
      }
      host.present(activity, animated: true)
    }
  }

  @objc public func messageStreamSelectText(_ call: CAPPluginCall) {
    let text = call.getString("text") ?? ""
    let title = call.getString("title") ?? ""
    let closeLabel = call.getString("closeLabel") ?? "Close"
    onMain {
      guard let host = self.navigationHost ?? self.bridge?.viewController,
        host.view.window != nil,
        host.presentedViewController == nil
      else {
        call.reject("Unable to present text selection")
        return
      }
      TextSelectionSheetController.present(text: text, title: title, closeLabel: closeLabel, from: host) {
        call.resolve()
      }
    }
  }

  @objc public func previewHtml(_ call: CAPPluginCall) {
    let html = call.getString("html") ?? ""
    let title = call.getString("title") ?? ""
    let closeLabel = call.getString("closeLabel") ?? "Close"
    let shareLabel = call.getString("shareLabel") ?? "Share"
    onMain {
      guard let host = self.navigationHost ?? self.bridge?.viewController,
        host.view.window != nil,
        host.presentedViewController == nil
      else {
        call.reject("Unable to present HTML preview")
        return
      }
      HtmlAttachmentPreviewController.present(
        html: html,
        title: title,
        closeLabel: closeLabel,
        shareLabel: shareLabel,
        from: host
      ) {
        call.resolve()
      }
    }
  }

  @objc public func previewArtifactUrl(_ call: CAPPluginCall) {
    guard
      let rawUrl = call.getString("url")?.trimmingCharacters(in: .whitespacesAndNewlines),
      let url = URL(string: rawUrl),
      let scheme = url.scheme?.lowercased(),
      scheme == "https" || scheme == "http"
    else {
      call.reject("Invalid artifact preview URL")
      return
    }
    let title = call.getString("title") ?? ""
    let closeLabel = call.getString("closeLabel") ?? "Close"
    onMain {
      guard let host = self.navigationHost ?? self.bridge?.viewController,
        host.view.window != nil,
        host.presentedViewController == nil
      else {
        call.reject("Unable to present artifact preview")
        return
      }
      ArtifactUrlPreviewController.present(
        url: url,
        title: title,
        closeLabel: closeLabel,
        from: host
      ) {
        call.resolve()
      }
    }
  }

  @objc public func previewMedia(_ call: CAPPluginCall) {
    guard let attachmentId = call.getString("attachmentId"), !attachmentId.isEmpty else {
      call.reject("Missing attachment id")
      return
    }
    onMain {
      guard let host = self.navigationHost ?? self.bridge?.viewController,
        host.view.window != nil,
        host.presentedViewController == nil
      else {
        call.reject("Unable to present media preview")
        return
      }
      do {
        let encoded =
          attachmentId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? attachmentId
        let request = try self.client().authorizedMediaRequest(path: "/api/attachments/\(encoded)")
        MediaPreviewController.present(request: request, from: host) {
          call.resolve()
        }
      } catch {
        call.reject(error.localizedDescription)
      }
    }
  }
}
