import SilverhandNative
import UIKit

extension SilverhandNavigationController: UIGestureRecognizerDelegate {
  // MARK: - Content Hosting & Overlay Z-Order

  func ownerSlot(forOverlayView overlay: UIView, key: String) -> PageSlotController? {
    if let pageId = PageSlotKey.pageId(from: key), let found = existingSlot(forPageId: pageId) {
      return found
    }
    for tabIndex in 0..<bootstrapSlots.count where bootstrapSlots[tabIndex].view === overlay.superview {
      return bootstrapSlots[tabIndex]
    }
    return topSlot(in: selectedTabIndex)
  }

  func dismissWebKeyboard() {
    content?.view.endEditing(true)
    content?.webView?.evaluateJavaScript(
      "if (document.activeElement instanceof HTMLElement) { document.activeElement.blur(); }",
      completionHandler: nil
    )
  }

  func attachContent(to slot: PageSlotController) {
    if let content {
      if content.parent !== slot {
        // Resign any outgoing Web input before moving WKWebView across slots;
        // otherwise re-inserting it into the window flashes the keyboard back up.
        dismissWebKeyboard()
        content.willMove(toParent: nil)
        content.view.removeFromSuperview()
        content.removeFromParent()
        slot.addChild(content)
        content.view.frame = slot.view.bounds
        content.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        slot.view.insertSubview(content.view, at: 0)
        content.didMove(toParent: slot)
      }
    } else if let standaloneContentView, standaloneContentView.superview !== slot.view {
      standaloneContentView.removeFromSuperview()
      standaloneContentView.frame = slot.view.bounds
      standaloneContentView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      slot.view.insertSubview(standaloneContentView, at: 0)
    }
    contentHostSlot = slot
    // Unscoped docked sidebars (`key = "chat-list"`) and the iPad native rail
    // persist across wide-layout page switches so they stay alive with no flicker.
    // Reparent them beside `WKWebView` into the newly active slot in the same frame.
    let anchorView =
      slot.webSnapshotView ?? (contentHostSlot === slot ? activeContentView : nil)
    if let navRail, navRail.superview !== slot.view {
      navRail.install(in: slot.view, aboveView: anchorView)
    }
    for (key, list) in chatLists
    where PageSlotKey.pageId(from: key) == nil && list.isDocked {
      if list.superview !== slot.view {
        list.install(in: slot.view, aboveView: anchorView)
      }
    }
    syncSplitDivider(in: slot)
    restackOverlays(in: slot)
  }

  @discardableResult
  func mountSlotSurface(_ surface: any NativeSlotSurface, forKey key: String) -> PageSlotController? {
    guard let targetSlot = slotForOverlayKey(key) else {
      return nil
    }
    let bounds = slotContainerBounds(for: selectedTabIndex)
    if targetSlot.view.bounds.width <= 0 && bounds.width > 0 && bounds.height > 0 {
      targetSlot.view.frame = bounds
    }
    let anchorView =
      targetSlot.webSnapshotView ?? (contentHostSlot === targetSlot ? activeContentView : nil)
    surface.install(in: targetSlot.view, aboveView: anchorView)
    return targetSlot
  }

  func restackOverlays(in slot: PageSlotController) {
    let hostedView = activeContentView
    if contentHostSlot === slot && hostedView.superview === slot.view {
      slot.view.sendSubviewToBack(hostedView)
    }
    if let snapshot = slot.webSnapshotView, snapshot.superview === slot.view {
      if hostedView.superview === slot.view {
        slot.view.insertSubview(snapshot, aboveSubview: hostedView)
      } else {
        slot.view.sendSubviewToBack(snapshot)
      }
    }

    let mountedSurfaces = allOverlaySurfaces.filter { $0.superview === slot.view }
    let bringSurfaces = { (band: SlotOverlayBand) in
      for surface in mountedSurfaces where surface.overlayBand == band {
        surface.bringOverlayToFront(in: slot.view)
      }
    }

    bringSurfaces(.baseSurface)
    bringSurfaces(.hiddenStream)
    bringSurfaces(.visibleStream)

    if chatListSplitDivider.superview === slot.view {
      slot.view.bringSubviewToFront(chatListSplitDivider)
    }
    for paneDivider in splitDividerCoordinator.paneDividers.values
    where paneDivider.superview === slot.view {
      slot.view.bringSubviewToFront(paneDivider)
    }
    let accessory = slot.activePageBar(fallback: pageBar).accessory
    if accessory.superview === slot.view {
      slot.view.bringSubviewToFront(accessory)
    }
    bringSurfaces(.pageAccessory)

    bringSurfaces(.composer)

    if cutoutCoordinator.shadowView.superview === slot.view {
      slot.view.bringSubviewToFront(cutoutCoordinator.shadowView)
    }
    syncMessageStreamHeaderClearances(in: slot)
  }

  // MARK: - Overlay Cutouts

  func setOverlayCutouts(_ next: [OverlayCutout]) {
    guard cutoutCoordinator.setCutouts(next) else {
      return
    }
    applyOverlayCutouts()
  }

  func applyOverlayCutouts() {
    let coordinateView: UIView = content?.webView ?? content?.view ?? contentHostSlot?.view ?? view
    cutoutCoordinator.apply(
      blocked: model.blocked,
      coordinateView: coordinateView,
      surfaces: allOverlaySurfaces,
      divider: chatListSplitDivider,
      hostSlot: contentHostSlot ?? topSlot(in: selectedTabIndex),
      onShadowMounted: { [weak self] slot in
        self?.restackOverlays(in: slot)
      }
    )
  }

  // MARK: - Split Divider

  func syncSplitDivider(in slot: PageSlotController) {
    splitDividerCoordinator.sync(
      in: slot,
      chatLists: chatLists,
      publishReserved: publishNativeSidebarReserved
    )
  }

  func syncSplitDividerVisibility() {
    splitDividerCoordinator.syncVisibility(
      chatLists: chatLists,
      publishReserved: publishNativeSidebarReserved
    )
  }

  func publishNativeSidebarReserved(width: CGFloat, gap: CGFloat) {
    let reservedPx = Int(round(width + gap))
    let widthPx = Int(round(width))
    content?.webView?.evaluateJavaScript(
      "window.__silverhandSetNativeSidebarReserved?.(\(reservedPx), \(widthPx));",
      completionHandler: nil
    )
  }

  func publishNativeSidebarDragging(_ dragging: Bool) {
    content?.webView?.evaluateJavaScript(
      "window.__silverhandSetNativeSidebarDragging?.(\(dragging ? "true" : "false"));",
      completionHandler: nil
    )
  }

  func publishNativePaneWidth(paneKey: String, widthPx: Int, done: Bool) {
    guard let data = try? JSONEncoder().encode(paneKey),
      let encodedKey = String(data: data, encoding: .utf8)
    else {
      return
    }
    content?.webView?.evaluateJavaScript(
      "window.__silverhandSetNativePaneWidth?.(\(encodedKey), \(widthPx), \(done ? "true" : "false"));",
      completionHandler: nil
    )
  }

  func syncPaneDividers(in slot: PageSlotController) {
    splitDividerCoordinator.syncPaneDividers(
      in: slot,
      channelHeaders: channelHeaders,
      onDragBegin: { [weak self] paneKey in
        self?.beginPaneSplitDrag(paneKey: paneKey)
      },
      onDragChange: { [weak self] paneKey, dx in
        self?.updatePaneSplitDrag(paneKey: paneKey, translationX: dx)
      },
      onDragEnd: { [weak self] paneKey, cancelled in
        self?.endPaneSplitDrag(paneKey: paneKey, cancelled: cancelled)
      }
    )
  }

  func beginPaneSplitDrag(paneKey: String) {
    splitDividerCoordinator.beginPaneDrag(
      paneKey: paneKey,
      messageStreams: messageStreams,
      composers: composers,
      selectionBars: selectionBars,
      channelHeaders: channelHeaders
    )
  }

  func updatePaneSplitDrag(paneKey: String, translationX: CGFloat) {
    splitDividerCoordinator.updatePaneDrag(
      paneKey: paneKey,
      translationX: translationX,
      publishPaneWidth: publishNativePaneWidth
    )
  }

  func endPaneSplitDrag(paneKey: String, cancelled: Bool) {
    splitDividerCoordinator.endPaneDrag(
      paneKey: paneKey,
      cancelled: cancelled,
      publishPaneWidth: publishNativePaneWidth
    )
  }

  private func hasVisiblePrimaryChannelHeader(in slot: PageSlotController, excluding key: String? = nil) -> Bool {
    channelHeaders.values.contains { header in
      header.superview === slot.view && header.key != key && !header.isHidden
        && !header.isSidePaneHeader && header.state?.visible == true
    }
  }

  private func isSidePaneGeometry(frameLeft: CGFloat, in slot: PageSlotController) -> Bool {
    channelHeaders.values.contains { header in
      guard header.superview === slot.view, !header.isHidden, !header.isSidePaneHeader,
        let left = header.currentFrameLeft, let width = header.currentFrameWidth
      else { return false }
      return frameLeft >= left + width - 16
    }
  }

  func beginSplitDividerDrag() {
    publishNativeSidebarDragging(true)
    splitDividerCoordinator.beginDrag(
      chatLists: chatLists,
      messageStreams: messageStreams,
      composers: composers,
      selectionBars: selectionBars,
      channelHeaders: channelHeaders
    )
  }

  func updateSplitDividerDrag(translationX: CGFloat) {
    splitDividerCoordinator.updateDrag(
      translationX: translationX,
      publishReserved: publishNativeSidebarReserved
    )
  }

  func endSplitDividerDrag(cancelled: Bool) {
    splitDividerCoordinator.endDrag(
      cancelled: cancelled,
      publishReserved: publishNativeSidebarReserved,
      onResize: { [weak self] key, width in
        self?.onChatListEvent?([
          "kind": "resize",
          "key": key,
          "width": width,
        ])
      }
    )
    publishNativeSidebarDragging(false)
  }

  // MARK: - Composer Gestures

  var editingComposer: ComposerView? {
    composers.values.first { $0.isEditing }
  }

  @objc func pageTapped() {
    editingComposer?.endEditing()
  }

  func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    guard recognizer === pageTap else {
      return true
    }
    guard let composer = editingComposer else {
      return false
    }
    let referenceView = composer.superview ?? view!
    return composer.endsEditing(at: recognizer.location(in: referenceView))
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool {
    true
  }

  @objc func pageTouched(_ touch: UILongPressGestureRecognizer) {
    switch touch.state {
    case .began:
      if let composer = editingComposer {
        let referenceView = composer.superview ?? view!
        composer.holdFocus(true, at: touch.location(in: referenceView))
      }
    case .ended, .cancelled, .failed:
      for composer in composers.values {
        composer.holdFocus(false, at: .zero)
      }
    default:
      break
    }
  }

  // MARK: - Notices

  func showBanner(_ notice: BannerNotice) {
    banner.show(notice, in: view, area: pageArea)
  }

  func showToast(_ notice: ToastNotice) {
    toast.show(notice, in: view, area: pageArea, top: barsBottom)
  }

  func showReleaseNotice(_ notice: ReleaseNotice) {
    releaseNotice.setSuppressed(editingComposer != nil || model.blocked)
    releaseNotice.show(notice, in: view, area: pageArea, bottom: releaseNoticeBottomClearance())
    if !banner.isHidden && banner.superview === view {
      view.bringSubviewToFront(banner)
    }
    if !toast.isHidden && toast.superview === view {
      view.bringSubviewToFront(toast)
    }
  }

  // MARK: - Composer

  func showComposer(_ state: ComposerState) {
    if pageTap.view == nil, let web = content?.webView {
      web.addGestureRecognizer(pageTap)
      web.addGestureRecognizer(pageTouch)
    }
    let ownerPageId = PageSlotKey.pageId(from: state.key)
    if state.frame == nil {
      for (key, other) in composers where key != state.key {
        if other.state?.frame == nil && PageSlotKey.pageId(from: key) == ownerPageId {
          other.remove()
          composers[key] = nil
        }
      }
    }

    let isNewComposer = composers[state.key] == nil
    let composer = composers[state.key] ?? makeComposer()
    composers[state.key] = composer
    if let targetSlot = slotForOverlayKey(state.key) {
      let reparented = composer.superview !== targetSlot.view
      let bounds = slotContainerBounds(for: selectedTabIndex)
      if targetSlot.view.bounds.width <= 0 && bounds.width > 0 && bounds.height > 0 {
        targetSlot.view.frame = bounds
      }
      composer.install(in: targetSlot.view, area: targetSlot.view.safeAreaLayoutGuide)
      composer.topLimit = topClearance(for: targetSlot)
      composer.setSteppedAside(isComposerSteppedAside(forKey: state.key))
      composer.setBlocked(model.blocked)
      composer.apply(state)
      if isNewComposer || reparented {
        restackOverlays(in: targetSlot)
      }
      if isNewComposer, let frame = state.frame,
        isSidePaneGeometry(frameLeft: frame.left, in: targetSlot)
      {
        composer.animateSidePaneEntrance(slideWidth: frame.width)
      }
    } else {
      composer.install(in: view, area: pageArea)
      composer.setBlocked(model.blocked)
      composer.setSteppedAside(isComposerSteppedAside(forKey: state.key))
      composer.apply(state)
    }
    if cutoutCoordinator.hasCutouts {
      applyOverlayCutouts()
    }
    syncReleaseNoticeLayout()
  }

  private func makeComposer() -> ComposerView {
    let composer = ComposerView()
    composer.onEvent = { [weak self] event in
      if event["kind"] as? String == "metrics",
        let key = event["key"] as? String,
        let reserve = event["reserve"] as? CGFloat
      {
        self?.messageStreams[key]?.updateBottomClearance(reserve, animated: false)
        self?.syncReleaseNoticeLayout()
      }
      self?.onComposerEvent?(event)
    }
    composer.presenter = self
    composer.topLimit = barsBottom
    return composer
  }

  func removeComposer(key: String?) {
    for (candidate, composer) in composers where key == nil || candidate == key {
      composers[candidate] = nil
      if key != nil,
        let frame = composer.state?.frame,
        let slot = ownerSlot(forOverlayView: composer, key: candidate),
        composer.superview === slot.view,
        !composer.isHidden,
        isSidePaneGeometry(frameLeft: frame.left, in: slot)
      {
        composer.animateSidePaneExit(slideWidth: max(frame.width, 320)) {
          composer.remove()
        }
      } else {
        composer.remove()
      }
    }
    pruneUnusedSlots()
    syncReleaseNoticeLayout()
  }

  func setComposerText(key: String, text: String, caret: Int, focus: Bool) {
    composers[key]?.setText(key: key, text: text, caret: caret, focus: focus)
  }

  // MARK: - Message Stream

  @discardableResult
  func applyMessageStreamLayout(_ state: MessageStreamLayoutState) -> Int {
    let isNewStream = messageStreams[state.key] == nil
    let stream = messageStreams[state.key] ?? makeMessageStream(key: state.key)
    let wasVisible = stream.streamVisible && !stream.isHidden
    let previousSuperview = stream.superview
    messageStreams[state.key] = stream

    if let targetSlot = mountSlotSurface(stream, forKey: state.key) {
      if isNewStream || previousSuperview !== targetSlot.view || wasVisible != state.visible {
        restackOverlays(in: targetSlot)
      }
      if stream.bounds.width <= 0 {
        targetSlot.view.layoutIfNeeded()
      }
      if state.visible {
        stream.setTopClearance(topClearance(for: targetSlot))
      }
    }

    stream.setBlocked(model.blocked)
    stream.applyLayout(state)
    if let targetSlot = ownerSlot(forOverlayView: stream, key: state.key) {
      syncMessageStreamHeaderClearances(in: targetSlot)
      if isNewStream, state.visible, let frame = state.frame,
        isSidePaneGeometry(frameLeft: CGFloat(frame.left), in: targetSlot)
      {
        stream.animateSidePaneEntrance(slideWidth: CGFloat(frame.width))
      }
    }

    if state.visible {
      composers[state.key]?.publishMetrics()
      if state.frame == nil {
        observeContentScroll()
      }
    }
    if cutoutCoordinator.hasCutouts {
      applyOverlayCutouts()
    }
    return stream.store.revision
  }

  func applyMessageStreamContent(_ patch: MessageStreamSync) -> Bool {
    let stream: MessageStreamView
    if let existing = messageStreams[patch.key] {
      stream = existing
    } else {
      let created = makeMessageStream(key: patch.key)
      messageStreams[patch.key] = created
      stream = created
    }
    let applied = stream.applyContent(patch)
    if applied {
      dismissLaunchCurtain()
    }
    return applied
  }

  private func makeMessageStream(key: String) -> MessageStreamView {
    let stream = MessageStreamView(key: key)
    stream.onEvent = { [weak self] event in
      self?.onMessageStreamEvent?(event)
    }
    stream.onCommitRows = { [weak self] in
      self?.observeContentScroll()
    }
    stream.onTapBackground = { [weak self] pointInWindow in
      guard let self, let composer = self.editingComposer else {
        return
      }
      let referenceView = composer.superview ?? self.view!
      let point = referenceView.convert(pointInWindow, from: nil)
      if composer.endsEditing(at: point) {
        composer.endEditing()
      }
    }
    stream.presenter = self
    return stream
  }

  func removeMessageStream(key: String?) {
    for (candidate, stream) in messageStreams where key == nil || candidate == key {
      messageStreams[candidate] = nil
      if key != nil,
        let frame = stream.layoutFrame,
        let slot = ownerSlot(forOverlayView: stream, key: candidate),
        stream.superview === slot.view,
        !stream.isHidden,
        isSidePaneGeometry(frameLeft: CGFloat(frame.left), in: slot)
      {
        stream.animateSidePaneExit(slideWidth: max(CGFloat(frame.width), 320)) {
          stream.remove()
        }
      } else {
        stream.remove()
      }
    }
    pruneUnusedSlots()
  }

  // MARK: - Chat List

  func applyChatList(_ state: ChatListState) {
    let existing = chatLists[state.key]
    let previousDock = existing?.layoutDock
    let wasDockedVisible =
      splitDividerCoordinator.activeSidebarToggleTarget
      ?? ((existing?.isDocked == true) && (existing?.isHidden == false))

    let list = existing ?? makeChatList(key: state.key)
    chatLists[state.key] = list

    let sameHost = existing != nil && list.superview != nil
    let targetSlot = mountSlotSurface(list, forKey: state.key)
    if let targetSlot {
      list.setTopClearance(topClearance(for: targetSlot))
      list.setBottomClearance(bottomClearance(for: targetSlot))
    }

    let nextDockedVisible =
      state.dock != nil && state.visible && (state.dock?.visible ?? false) && !model.blocked
    var animatedToggle = false
    if sameHost, let targetSlot, list.superview === targetSlot.view,
      previousDock != nil, let nextDock = state.dock,
      wasDockedVisible != nextDockedVisible
    {
      animatedToggle = splitDividerCoordinator.animateSidebarToggle(
        list: list,
        targetVisible: nextDockedVisible,
        dock: nextDock,
        in: targetSlot.view,
        messageStreams: messageStreams,
        composers: composers,
        selectionBars: selectionBars,
        channelHeaders: channelHeaders
      )
    }

    list.setBlocked(model.blocked)
    list.apply(state)
    if let targetSlot {
      if !animatedToggle {
        syncSplitDivider(in: targetSlot)
      }
      restackOverlays(in: targetSlot)
    } else if !animatedToggle {
      syncSplitDividerVisibility()
    }
    if state.dock == nil {
      observeContentScroll()
    } else if let dock = state.dock, dock.visible, abs(list.liveDockWidth - CGFloat(dock.width)) > 0.5,
      !splitDividerCoordinator.isDragging
    {
      publishNativeSidebarReserved(width: list.liveDockWidth, gap: CGFloat(dock.gap))
    }
    if cutoutCoordinator.hasCutouts {
      applyOverlayCutouts()
    }
    if state.visible {
      dismissLaunchCurtain()
    }
  }

  private func makeChatList(key: String) -> ChatListView {
    let list = ChatListView(key: key)
    list.onEvent = { [weak self] event in
      self?.onChatListEvent?(event)
    }
    list.onOpenSeed = { [weak self] seed in
      self?.pendingPushBarSeed = seed
    }
    return list
  }

  /// Test hook: registers a source-row seed ahead of the next push command.
  func seedNextPushBar(_ seed: ChatListOpenSeed) {
    pendingPushBarSeed = seed
  }

  func removeChatList(key: String?) {
    for (candidate, list) in chatLists where key == nil || candidate == key {
      splitDividerCoordinator.cancelIfDragging(
        list: list,
        publishReserved: publishNativeSidebarReserved
      )
      list.remove()
      chatLists[candidate] = nil
    }
    if !chatLists.values.contains(where: { $0.isDocked }) {
      splitDividerCoordinator.remove()
    }
    pruneUnusedSlots()
  }

  // MARK: - Me Page

  func applyMePage(_ state: MePageState) {
    let page = mePages[state.key] ?? makeMePage(key: state.key)
    mePages[state.key] = page

    if let targetSlot = mountSlotSurface(page, forKey: state.key) {
      page.setTopClearance(topClearance(for: targetSlot))
      page.setBottomClearance(bottomClearance(for: targetSlot))
      restackOverlays(in: targetSlot)
    }

    page.setBlocked(model.blocked)
    page.apply(state)
    observeContentScroll()
    if cutoutCoordinator.hasCutouts {
      applyOverlayCutouts()
    }
    dismissLaunchCurtain()
  }

  private func makeMePage(key: String) -> MePageView {
    let page = MePageView(key: key)
    page.onEvent = { [weak self] event in
      self?.onMePageEvent?(event)
    }
    return page
  }

  func removeMePage(key: String?) {
    for (candidate, page) in mePages where key == nil || candidate == key {
      page.remove()
      mePages[candidate] = nil
    }
    pruneUnusedSlots()
  }

  // MARK: - Nav Rail (iPad Wide Shell)

  func applyNavRail(_ state: NavRailState) {
    let rail = navRail ?? makeNavRail()
    navRail = rail

    if let targetSlot = contentHostSlot ?? topSlot(in: selectedTabIndex) {
      let bounds = slotContainerBounds(for: selectedTabIndex)
      if targetSlot.view.bounds.width <= 0 && bounds.width > 0 && bounds.height > 0 {
        targetSlot.view.frame = bounds
      }
      let anchorView =
        targetSlot.webSnapshotView ?? (contentHostSlot === targetSlot ? activeContentView : nil)
      rail.install(in: targetSlot.view, aboveView: anchorView)
      restackOverlays(in: targetSlot)
    }

    rail.setBlocked(model.blocked)
    rail.apply(state)
    if cutoutCoordinator.hasCutouts {
      applyOverlayCutouts()
    }
  }

  private func makeNavRail() -> NavRailView {
    let rail = NavRailView()
    rail.onEvent = { [weak self] event in
      self?.onNavRailEvent?(event)
    }
    return rail
  }

  func removeNavRail() {
    navRail?.remove()
    navRail = nil
  }

  // MARK: - Channel Header (iPad / Open Duo Wide Channel Shell)

  func applyChannelHeader(_ state: ChannelHeaderState) {
    let isNewHeader = channelHeaders[state.key] == nil
    let header = channelHeaders[state.key] ?? makeChannelHeader(key: state.key)
    let wasVisible = (header.state?.visible ?? false) && !header.isHidden
    let previousSuperview = header.superview
    channelHeaders[state.key] = header

    if let targetSlot = slotForOverlayKey(state.key) {
      let bounds = slotContainerBounds(for: selectedTabIndex)
      if targetSlot.view.bounds.width <= 0 && bounds.width > 0 && bounds.height > 0 {
        targetSlot.view.frame = bounds
      }
      let anchorView =
        targetSlot.webSnapshotView ?? (contentHostSlot === targetSlot ? activeContentView : nil)
      header.install(in: targetSlot.view, aboveView: anchorView)
    }

    header.setBlocked(model.blocked)
    header.apply(state)
    if let targetSlot = ownerSlot(forOverlayView: header, key: state.key) {
      syncMessageStreamHeaderClearances(in: targetSlot)
      syncPaneDividers(in: targetSlot)
      if isNewHeader || previousSuperview !== targetSlot.view || wasVisible != state.visible {
        restackOverlays(in: targetSlot)
      }
      if isNewHeader, state.visible, header.isSidePaneHeader,
        hasVisiblePrimaryChannelHeader(in: targetSlot, excluding: state.key)
      {
        header.animateSidePaneEntrance(slideWidth: CGFloat(state.frame.width))
      }
    }
    if cutoutCoordinator.hasCutouts {
      applyOverlayCutouts()
    }
  }

  private func makeChannelHeader(key: String) -> ChannelHeaderView {
    let header = ChannelHeaderView(key: key)
    header.presenter = self
    header.onEvent = { [weak self] event in
      self?.onChannelHeaderEvent?(event)
    }
    return header
  }

  func removeChannelHeader(key: String?) {
    var affectedSlots: [PageSlotController] = []
    for (candidate, header) in channelHeaders where key == nil || candidate == key {
      let slot = ownerSlot(forOverlayView: header, key: candidate)
      if let slot {
        affectedSlots.append(slot)
      }
      channelHeaders[candidate] = nil
      if key != nil, header.isSidePaneHeader, !header.isHidden, let slot,
        header.superview === slot.view,
        hasVisiblePrimaryChannelHeader(in: slot, excluding: candidate)
      {
        let slideWidth = max(header.bounds.width, CGFloat(header.state?.frame.width ?? 320))
        header.animateSidePaneExit(slideWidth: slideWidth) {
          header.remove()
        }
      } else {
        header.remove()
      }
    }
    for slot in affectedSlots {
      syncMessageStreamHeaderClearances(in: slot)
      syncPaneDividers(in: slot)
    }
    pruneUnusedSlots()
  }

  func syncMessageStreamHeaderClearances(in slot: PageSlotController) {
    let slotHeaders = channelHeaders.values.filter { $0.superview === slot.view }
    for stream in messageStreams.values where stream.superview === slot.view {
      guard let sFrame = stream.layoutFrame else {
        stream.setHeaderTopClearance(0)
        continue
      }
      let streamMidX = CGFloat(sFrame.left + sFrame.width / 2)
      let streamTop = CGFloat(sFrame.top)
      var clearance: CGFloat = 0
      for header in slotHeaders where !header.isHidden {
        guard let hState = header.state, hState.visible else { continue }
        let hLeft = CGFloat(hState.frame.left)
        let hRight = CGFloat(hState.frame.left + hState.frame.width)
        let hTop = CGFloat(hState.frame.top)
        let hBottom = CGFloat(hState.frame.top + hState.frame.height)
        if hLeft <= streamMidX && hRight >= streamMidX
          && hTop <= streamTop + 64 && hBottom > streamTop
        {
          clearance = max(clearance, hBottom - streamTop)
        }
      }
      stream.setHeaderTopClearance(clearance)
    }
  }

  // MARK: - Selection Bar

  private func isComposerSteppedAside(forKey composerKey: String) -> Bool {
    if selectionBars[composerKey] != nil {
      return true
    }
    let ownerPageId = PageSlotKey.pageId(from: composerKey)
    return selectionBars.values.contains { bar in
      guard let state = bar.state, state.frame == nil else {
        return false
      }
      return ownerPageId == nil || PageSlotKey.pageId(from: state.key) == ownerPageId
    }
  }

  private func syncComposersSteppedAside() {
    for (composerKey, composer) in composers {
      composer.setSteppedAside(isComposerSteppedAside(forKey: composerKey))
    }
  }

  private func makeSelectionBar() -> SelectionBarView {
    let bar = SelectionBarView()
    bar.onEvent = { [weak self] event in
      self?.onSelectionBarEvent?(event)
    }
    return bar
  }

  func showSelectionBar(_ state: SelectionBarState) {
    let ownerPageId = PageSlotKey.pageId(from: state.key)
    if state.frame == nil {
      for (key, other) in selectionBars where key != state.key {
        if other.state?.frame == nil && PageSlotKey.pageId(from: key) == ownerPageId {
          other.remove()
          selectionBars[key] = nil
        }
      }
    }

    let isNewBar = selectionBars[state.key] == nil
    let bar = selectionBars[state.key] ?? makeSelectionBar()
    selectionBars[state.key] = bar

    if let targetSlot = slotForOverlayKey(state.key) {
      let reparented = bar.superview !== targetSlot.view
      let bounds = slotContainerBounds(for: selectedTabIndex)
      if targetSlot.view.bounds.width <= 0 && bounds.width > 0 && bounds.height > 0 {
        targetSlot.view.frame = bounds
      }
      bar.install(in: targetSlot.view, area: targetSlot.view.safeAreaLayoutGuide)
      bar.setBlocked(model.blocked)
      bar.apply(state)
      if isNewBar || reparented {
        restackOverlays(in: targetSlot)
      }
    } else {
      bar.install(in: view, area: pageArea)
      bar.setBlocked(model.blocked)
      bar.apply(state)
    }

    syncComposersSteppedAside()
    if cutoutCoordinator.hasCutouts {
      applyOverlayCutouts()
    }
    syncReleaseNoticeLayout()
  }

  func removeSelectionBar(key: String?) {
    for (candidate, bar) in selectionBars where key == nil || candidate == key {
      selectionBars[candidate] = nil
      bar.remove()
    }
    syncComposersSteppedAside()
    if cutoutCoordinator.hasCutouts {
      applyOverlayCutouts()
    }
    syncReleaseNoticeLayout()
  }
}
