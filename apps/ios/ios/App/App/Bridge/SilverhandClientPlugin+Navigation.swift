import Capacitor
import SilverhandNative
import UIKit

extension SilverhandClientPlugin {
  @MainActor var navigationHost: SilverhandNavigationController? {
    if let webController = bridge?.viewController as? SilverhandViewController,
      let owner = webController.ownerNavigationController
    {
      return owner
    }
    var controller: UIViewController? = bridge?.viewController
    while let current = controller {
      if let host = current as? SilverhandNavigationController {
        return host
      }
      controller = current.parent
    }
    if let windowRoot = bridge?.viewController?.view.window?.rootViewController
      as? SilverhandNavigationController
    {
      return windowRoot
    }
    return nil
  }

  @MainActor func bindNavigationEvents(to host: SilverhandNavigationController) {
    host.onNavigationEvent = { [weak self] event in
      self?.notifyListeners("navigation", data: event)
    }
    host.onComposerEvent = { [weak self] event in
      self?.notifyListeners("composer", data: event)
    }
    host.onSelectionBarEvent = { [weak self] event in
      self?.notifyListeners("selectionBar", data: event)
    }
    host.onMessageStreamEvent = { [weak self] event in
      self?.notifyListeners("messageStream", data: event)
    }
    host.onChatListEvent = { [weak self] event in
      self?.notifyListeners("chatList", data: event)
    }
    host.onMePageEvent = { [weak self] event in
      self?.notifyListeners("mePage", data: event)
    }
    host.onNavRailEvent = { [weak self] event in
      self?.notifyListeners("navRail", data: event)
    }
    host.onChannelHeaderEvent = { [weak self] event in
      self?.notifyListeners("channelHeader", data: event)
    }
    host.onPageBarEvent = { [weak self] event in
      self?.notifyListeners("pageBar", data: event)
    }
  }

  private func syncJSONSurface<State: Decodable>(
    _ type: State.Type,
    from call: CAPPluginCall,
    invalidMessage: String,
    apply: @escaping @MainActor (SilverhandNavigationController, State) -> Void
  ) {
    guard let state = decodeJSON(type, from: call) else {
      call.reject(invalidMessage)
      return
    }
    onMain {
      guard let host = self.navigationHost else {
        call.reject("Navigation host is unavailable")
        return
      }
      self.bindNavigationEvents(to: host)
      self.ensureMediaDownload()
      apply(host, state)
      call.resolve()
    }
  }

  // MARK: - Slot Surfaces (Message Stream, Chat List, Me Page)

  @objc public func messageStreamLayout(_ call: CAPPluginCall) {
    guard let key = call.getString("key"), let visible = call.getBool("visible") else {
      call.reject("Invalid message stream layout")
      return
    }
    let frame = call.getObject("frame").flatMap { rect -> StreamFrame? in
      guard let left = rect["left"] as? Double,
        let top = rect["top"] as? Double,
        let width = rect["width"] as? Double,
        let height = rect["height"] as? Double
      else {
        return nil
      }
      let cornerRadius = (rect["cornerRadius"] as? NSNumber)?.doubleValue
      return StreamFrame(
        left: left, top: top, width: width, height: height, cornerRadius: cornerRadius)
    }
    let state = MessageStreamLayoutState(key: key, frame: frame, visible: visible)
    onMain {
      guard let host = self.navigationHost else {
        call.reject("Navigation host is unavailable")
        return
      }
      self.bindNavigationEvents(to: host)
      let revision = host.applyMessageStreamLayout(state)
      call.resolve(["revision": revision])
    }
  }

  @objc public func messageStreamSync(_ call: CAPPluginCall) {
    guard let patch = decodeJSON(MessageStreamSync.self, from: call) else {
      call.reject("Invalid message stream patch")
      return
    }
    onMain {
      if let host = self.navigationHost {
        self.bindNavigationEvents(to: host)
        self.ensureMediaDownload()
        if host.applyMessageStreamContent(patch) {
          call.resolve(["revision": patch.revision])
          return
        }
      }
      call.resolve(["resync": true])
    }
  }

  @objc public func messageStreamRemove(_ call: CAPPluginCall) {
    let key = call.getString("key")
    onMain {
      self.navigationHost?.removeMessageStream(key: key)
      call.resolve()
    }
  }

  @objc public func chatListSync(_ call: CAPPluginCall) {
    syncJSONSurface(
      ChatListState.self,
      from: call,
      invalidMessage: "Invalid chat list state"
    ) { host, state in
      host.applyChatList(state)
    }
  }

  @objc public func chatListRemove(_ call: CAPPluginCall) {
    let key = call.getString("key")
    onMain {
      self.navigationHost?.removeChatList(key: key)
      call.resolve()
    }
  }

  @objc public func mePageSync(_ call: CAPPluginCall) {
    syncJSONSurface(
      MePageState.self,
      from: call,
      invalidMessage: "Invalid Me page state"
    ) { host, state in
      host.applyMePage(state)
    }
  }

  @objc public func mePageRemove(_ call: CAPPluginCall) {
    let key = call.getString("key")
    onMain {
      self.navigationHost?.removeMePage(key: key)
      call.resolve()
    }
  }

  @objc public func navRailSync(_ call: CAPPluginCall) {
    syncJSONSurface(
      NavRailState.self,
      from: call,
      invalidMessage: "Invalid nav rail state"
    ) { host, state in
      host.applyNavRail(state)
    }
  }

  @objc public func navRailRemove(_ call: CAPPluginCall) {
    onMain {
      self.navigationHost?.removeNavRail()
      call.resolve()
    }
  }

  @objc public func channelHeaderSync(_ call: CAPPluginCall) {
    syncJSONSurface(
      ChannelHeaderState.self,
      from: call,
      invalidMessage: "Invalid channel header state"
    ) { host, state in
      host.applyChannelHeader(state)
    }
  }

  @objc public func channelHeaderRemove(_ call: CAPPluginCall) {
    let key = call.getString("key")
    onMain {
      self.navigationHost?.removeChannelHeader(key: key)
      call.resolve()
    }
  }

  // MARK: - Navigation, Chrome & Cutouts

  @objc public func setLocale(_ call: CAPPluginCall) {
    Task { @MainActor in
      if NativeCopy.set(call.getString("locale")) {
        navigationHost?.applyLocale()
      }
      call.resolve()
    }
  }

  @objc public func navigationBadges(_ call: CAPPluginCall) {
    onMain {
      self.navigationHost?.badges(call)
      call.resolve()
    }
  }

  @objc public func overlayCutouts(_ call: CAPPluginCall) {
    let raw = call.getArray("cutouts") as? [JSObject] ?? []
    let cutouts: [OverlayCutout] = raw.compactMap { item in
      guard let left = item["left"] as? Double,
        let top = item["top"] as? Double,
        let width = item["width"] as? Double,
        let height = item["height"] as? Double,
        width > 0, height > 0
      else {
        return nil
      }
      let radius = item["radius"] as? Double ?? 0
      return OverlayCutout(
        rect: CGRect(x: left, y: top, width: width, height: height),
        radius: CGFloat(max(0, radius))
      )
    }
    onMain {
      self.navigationHost?.setOverlayCutouts(cutouts)
      call.resolve()
    }
  }

  @objc public func navigationCommand(_ call: CAPPluginCall) {
    onMain {
      guard let host = self.navigationHost else {
        call.reject("Native navigation host unavailable")
        return
      }
      self.bindNavigationEvents(to: host)
      if let snapshot = host.command(call) {
        call.resolve(["snapshot": snapshot])
      } else {
        call.resolve([:])
      }
    }
  }

  @objc public func navigationDidCommitPage(_ call: CAPPluginCall) {
    let session = call.getString("session") ?? ""
    let revision = call.getInt("revision") ?? 0
    let pageId = call.getString("pageId") ?? ""
    onMain {
      self.navigationHost?.didCommitPage(session: session, revision: revision, pageId: pageId)
      call.resolve()
    }
  }

  @objc public func navigationAvatar(_ call: CAPPluginCall) {
    let image = call.getString("base64").flatMap { Data(base64Encoded: $0) }.flatMap(UIImage.init)
    onMain {
      self.navigationHost?.setAvatar(image)
      call.resolve()
    }
  }

  @objc public func navigationReset(_ call: CAPPluginCall) {
    let sessionId = call.getString("session") ?? ""
    onMain {
      self.navigationHost?.reset(session: sessionId)
      call.resolve()
    }
  }

  @objc public func titlebar(_ call: CAPPluginCall) {
    let state = call.getObject("state").map { state in
      TitlebarState(
        sidebar: (state["sidebar"] as? JSObject).map {
          .init(shown: $0["shown"] as? Bool ?? false, label: $0["label"] as? String ?? "")
        },
        status: state["status"] as? String,
        searchPlaceholder: state["searchPlaceholder"] as? String ?? "",
        searchShortcut: state["searchShortcut"] as? String ?? "",
        dark: state["dark"] as? Bool ?? false,
        actions: (state["actions"] as? JSArray ?? []).compactMap { value in
          guard let item = value as? JSObject, let id = item["id"] as? String else { return nil }
          return BarAction(
            id: id, label: item["label"] as? String ?? "",
            accessibilityLabel: item["accessibilityLabel"] as? String,
            icon: item["icon"] as? String ?? "",
            selected: item["selected"] as? Bool ?? false, dot: item["dot"] as? Bool ?? false)
        })
    }
    onMain {
      if let host = self.navigationHost {
        host.titlebar.state = state
        host.titlebar.onEvent = { [weak self] event in
          self?.notifyListeners("titlebar", data: event)
        }
        host.applyBars()
        host.observeContentScroll()
      }
      call.resolve()
    }
  }

  @objc public func titlebarEndSearch(_ call: CAPPluginCall) {
    let clear = call.getBool("clear") ?? false
    onMain {
      self.navigationHost?.titlebar.endSearch(clear: clear)
      call.resolve()
    }
  }

  @objc public func pageBar(_ call: CAPPluginCall) {
    func action(_ value: Any) -> BarAction? {
      guard let item = value as? JSObject, let id = item["id"] as? String else { return nil }
      return BarAction(
        id: id, label: item["label"] as? String ?? "",
        accessibilityLabel: item["accessibilityLabel"] as? String,
        icon: item["icon"] as? String ?? "",
        selected: item["selected"] as? Bool ?? false, dot: item["dot"] as? Bool ?? false,
        destructive: item["destructive"] as? Bool ?? false,
        primary: item["primary"] as? Bool ?? false)
    }
    let pageKey = call.getString("pageKey")
    let state = call.getObject("state").map { state in
      PageBarState(
        title: state["title"] as? String ?? "",
        subtitle: state["subtitle"] as? String,
        titleAction: state["titleAction"] as? String,
        titleIcon: (state["titleIcon"] as? JSObject).flatMap { icon in
          (icon["glyph"] as? String).map(PageBarTitleIcon.glyph)
            ?? (icon["image"] as? String).map(PageBarTitleIcon.image)
        },
        backdrop: state["backdrop"] as? Bool ?? false,
        largeTitle: state["largeTitle"] as? Bool ?? false,
        back: state["back"] as? String,
        actions: (state["actions"] as? JSArray ?? []).map { ($0 as? JSArray ?? []).compactMap(action) }
          .filter { !$0.isEmpty },
        overflow: (state["overflow"] as? JSObject).map {
          BarAction(
            id: "more", label: $0["label"] as? String ?? "", icon: $0["icon"] as? String ?? "",
            selected: false, dot: false)
        },
        tabs: (state["tabs"] as? JSArray)?.compactMap { tab in
          action(tab).map {
            PageBarTab(item: $0, closeLabel: (tab as? JSObject)?["closeLabel"] as? String)
          }
        },
        addTabs: (state["addTabs"] as? JSObject).map {
          PageBarAddMenu(
            label: $0["label"] as? String ?? "",
            items: ($0["items"] as? JSArray ?? []).compactMap(action))
        })
    }
    onMain {
      if let host = self.navigationHost {
        self.bindNavigationEvents(to: host)
        host.setPageBar(state, pageKey: pageKey)
      }
      call.resolve()
    }
  }

  // MARK: - Composer, Selection Bar & Notices

  @objc public func composerSync(_ call: CAPPluginCall) {
    guard let state = call.getObject("state"), let key = state["key"] as? String else {
      call.reject("Missing composer state")
      return
    }
    let next = ComposerState(
      key: key,
      placeholder: state["placeholder"] as? String ?? "",
      enabled: state["enabled"] as? Bool ?? false,
      canSend: state["canSend"] as? Bool ?? false,
      sendLabel: state["sendLabel"] as? String ?? "",
      addLabel: state["addLabel"] as? String ?? "",
      secondaryAction: (state["secondaryAction"] as? JSObject).flatMap { action in
        guard let id = action["id"] as? String else { return nil }
        return ComposerSecondaryAction(
          id: id,
          label: action["label"] as? String ?? "",
          icon: action["icon"] as? String ?? "",
          enabled: action["enabled"] as? Bool ?? false
        )
      },
      accessoryHeight: CGFloat(state["accessoryHeight"] as? Double ?? 0),
      add: (state["add"] as? JSArray ?? []).compactMap { value in
        guard let item = value as? JSObject, let id = item["id"] as? String else { return nil }
        return ComposerMenuItem(
          id: id, label: item["label"] as? String ?? "", icon: item["icon"] as? String ?? "",
          pick: item["pick"] as? String)
      },
      picker: (state["picker"] as? JSObject).map { picker in
        ComposerPicker(
          rows: (picker["rows"] as? JSArray ?? []).compactMap { value in
            guard let row = value as? JSObject, let id = row["id"] as? String,
              let icon = row["icon"] as? JSObject
            else { return nil }
            let face: ComposerPickerRow.Icon =
              (icon["image"] as? String).map { .image($0) }
              ?? .glyph(icon["glyph"] as? String ?? "", ground: icon["ground"] as? Bool ?? false)
            return ComposerPickerRow(
              id: id, title: row["title"] as? String ?? "", handle: row["handle"] as? String,
              detail: row["detail"] as? String, section: row["section"] as? String, icon: face,
              dimmed: row["dimmed"] as? Bool ?? false)
          },
          footer: picker["footer"] as? String)
      },
      activity: (state["activity"] as? JSObject).flatMap { activity in
        guard let id = activity["id"] as? String else { return nil }
        return ComposerActivity(
          id: id,
          faces: (activity["faces"] as? JSArray ?? []).compactMap { value in
            guard let icon = value as? JSObject else { return nil }
            return (icon["image"] as? String).map { .image($0) }
              ?? .glyph(icon["glyph"] as? String ?? "", ground: icon["ground"] as? Bool ?? false)
          },
          title: activity["title"] as? String ?? "", detail: activity["detail"] as? String ?? "",
          label: activity["label"] as? String ?? "", since: activity["since"] as? Double ?? 0,
          agents: (activity["agents"] as? JSArray ?? []).compactMap { value in
            guard let agent = value as? JSObject, let id = agent["id"] as? String,
              let icon = agent["face"] as? JSObject
            else { return nil }
            return ComposerActivity.Agent(
              id: id,
              face: (icon["image"] as? String).map { .image($0) }
                ?? .glyph(icon["glyph"] as? String ?? "", ground: icon["ground"] as? Bool ?? false),
              title: agent["title"] as? String ?? "", detail: agent["detail"] as? String ?? "",
              since: agent["since"] as? Double ?? 0)
          })
      },
      attachments: (state["attachments"] as? JSArray ?? []).compactMap { value in
        guard let item = value as? JSObject, let id = item["id"] as? String else { return nil }
        let rawState = item["state"] as? String ?? "done"
        let isImage = item["isImage"] as? Bool ?? false
        let rawMediaKind = item["mediaKind"] as? String ?? ""
        let mediaKind =
          ComposerAttachment.MediaKind(rawValue: rawMediaKind) ?? (isImage ? .image : .file)
        return ComposerAttachment(
          id: id,
          filename: item["filename"] as? String ?? "",
          sizeLabel: item["sizeLabel"] as? String,
          label: item["label"] as? String,
          state: ComposerAttachment.State(rawValue: rawState) ?? .done,
          error: item["error"] as? String,
          preview: item["preview"] as? String,
          isImage: isImage,
          mediaKind: mediaKind,
          canPreview: item["canPreview"] as? Bool ?? false,
          canInsertLabel: item["canInsertLabel"] as? Bool ?? false,
          canRemove: item["canRemove"] as? Bool ?? true,
          removeLabel: item["removeLabel"] as? String ?? "",
          previewLabel: item["previewLabel"] as? String,
          insertLabel: item["insertLabel"] as? String
        )
      },
      quote: (state["quote"] as? JSObject).flatMap { quote in
        guard let messageId = quote["messageId"] as? String else {
          return nil
        }
        return ComposerQuotePreview(
          messageId: messageId,
          authorName: quote["authorName"] as? String ?? "",
          authorAvatarPath: quote["authorAvatarPath"] as? String,
          authorInitial: quote["authorInitial"] as? String ?? "?",
          excerpt: quote["excerpt"] as? String ?? "",
          cancelLabel: quote["cancelLabel"] as? String ?? ""
        )
      },
      join: (state["join"] as? JSObject).flatMap { join in
        guard let label = join["label"] as? String else {
          return nil
        }
        return ComposerJoinState(
          label: label,
          busy: join["busy"] as? Bool ?? false
        )
      },
      frame: (state["frame"] as? JSObject).map {
        ComposerFrame(
          left: CGFloat($0["left"] as? Double ?? 0), width: CGFloat($0["width"] as? Double ?? 0),
          bottom: CGFloat($0["bottom"] as? Double ?? 0))
      },
      maxAttachmentBytes: (state["maxAttachmentBytes"] as? NSNumber)?.intValue)
    onMain {
      self.navigationHost?.showComposer(next)
      call.resolve()
    }
  }

  @objc public func composerRemove(_ call: CAPPluginCall) {
    let key = call.getString("key")
    onMain {
      self.navigationHost?.removeComposer(key: key)
      call.resolve()
    }
  }

  @objc public func composerSetText(_ call: CAPPluginCall) {
    let key = call.getString("key") ?? ""
    let text = call.getString("text") ?? ""
    let caret = call.getInt("caret") ?? (text as NSString).length
    let focus = call.getBool("focus") ?? false
    Task { @MainActor in
      navigationHost?.setComposerText(key: key, text: text, caret: caret, focus: focus)
      call.resolve()
    }
  }

  @objc public func composerReleaseFiles(_ call: CAPPluginCall) {
    let refs = (call.getArray("refs") as? [String]) ?? []
    StagedUploadStore.shared.release(refs)
    call.resolve()
  }

  @objc public func selectionBarSync(_ call: CAPPluginCall) {
    guard let state = call.getObject("state"), let key = state["key"] as? String else {
      call.reject("Missing selection bar state")
      return
    }
    let frame = (state["frame"] as? JSObject).map {
      ComposerFrame(
        left: ($0["left"] as? NSNumber).map { CGFloat($0.doubleValue) } ?? 0,
        width: ($0["width"] as? NSNumber).map { CGFloat($0.doubleValue) } ?? 0,
        bottom: ($0["bottom"] as? NSNumber).map { CGFloat($0.doubleValue) } ?? 0
      )
    }
    let next = SelectionBarState(
      key: key, count: state["count"] as? String ?? "",
      cancelLabel: state["cancelLabel"] as? String ?? "",
      copyLabel: state["copyLabel"] as? String ?? "",
      saveLabel: state["saveLabel"] as? String ?? "",
      enabled: state["enabled"] as? Bool ?? false,
      busy: state["busy"] as? Bool ?? false,
      frame: frame)
    onMain {
      self.navigationHost?.showSelectionBar(next)
      call.resolve()
    }
  }

  @objc public func selectionBarRemove(_ call: CAPPluginCall) {
    let key = call.getString("key")
    Task { @MainActor in
      navigationHost?.removeSelectionBar(key: key)
      call.resolve()
    }
  }

  @objc public func bannerShow(_ call: CAPPluginCall) {
    guard let id = call.getString("id"), let title = call.getString("title") else {
      call.reject("A banner needs an id and a title")
      return
    }
    let icon = call.getObject("icon").map { icon -> ComposerPickerRow.Icon in
      (icon["image"] as? String).map { .image($0) }
        ?? .glyph(icon["glyph"] as? String ?? "", ground: icon["ground"] as? Bool ?? false)
    }
    let notice = BannerNotice(
      id: id, title: title, subtitle: call.getString("subtitle"), body: call.getString("body"),
      icon: icon)
    Task { @MainActor [self] in
      if let host = navigationHost {
        host.banner.onEvent = { [weak self] event in self?.notifyListeners("banner", data: event) }
        host.showBanner(notice)
      }
      call.resolve()
    }
  }

  @objc public func toastShow(_ call: CAPPluginCall) {
    guard let id = call.getString("id"), let title = call.getString("title") else {
      call.reject("A toast needs an id and a title")
      return
    }
    let notice = ToastNotice(
      id: id, title: title,
      tone: ToastNotice.Tone(rawValue: call.getString("tone") ?? "") ?? .neutral,
      glyph: call.getString("glyph"),
      description: call.getString("description"), sticky: call.getBool("sticky") ?? false,
      action: call.getObject("action")?["label"] as? String)
    Task { @MainActor [self] in
      if let host = navigationHost {
        host.toast.onEvent = { [weak self] event in self?.notifyListeners("toast", data: event) }
        host.showToast(notice)
      }
      call.resolve()
    }
  }

  @objc public func toastDismiss(_ call: CAPPluginCall) {
    let id = call.getString("id")
    Task { @MainActor in
      navigationHost?.toast.dismiss(id: id)
      call.resolve()
    }
  }

  @objc public func releaseNoticeShow(_ call: CAPPluginCall) {
    guard let id = call.getString("id"),
      let title = call.getString("title"),
      let actionLabel = call.getString("actionLabel"),
      let dismissLabel = call.getString("dismissLabel")
    else {
      call.reject("A release notice needs an id, title, actionLabel, and dismissLabel")
      return
    }
    let notice = ReleaseNotice(
      id: id,
      glyph: call.getString("glyph"),
      title: title,
      actionLabel: actionLabel,
      dismissLabel: dismissLabel,
      accentColor: call.getString("accentColor")
    )
    Task { @MainActor [self] in
      if let host = navigationHost {
        host.releaseNotice.onEvent = { [weak self] event in
          self?.notifyListeners("releaseNotice", data: event)
        }
        host.showReleaseNotice(notice)
      }
      call.resolve()
    }
  }

  @objc public func releaseNoticeDismiss(_ call: CAPPluginCall) {
    let id = call.getString("id")
    Task { @MainActor in
      navigationHost?.releaseNotice.dismiss(id: id)
      call.resolve()
    }
  }
}
