import Capacitor
import UIKit

extension SilverhandNavigationController {
  // MARK: - Bars & Appearance

  /// Transparent bar chrome lets each page's own theme canvas (`--bg-base`) show
  /// seamlessly behind the Liquid Glass capsules instead of UIKit's default dark
  /// bar fill and bottom hairline on pushed inline-title pages.
  static func configureTransparentNavigationBar(_ bar: UINavigationBar) {
    let appearance = UINavigationBarAppearance()
    appearance.configureWithTransparentBackground()
    bar.standardAppearance = appearance
    bar.scrollEdgeAppearance = appearance
    bar.compactAppearance = appearance
    if #available(iOS 15.0, *) {
      bar.compactScrollEdgeAppearance = appearance
    }
  }

  /// Matches the active theme's `--bg-base` so `UIScrollEdgeEffect` captures
  /// the page canvas rather than dark-mode `.systemBackground` (`#000000`).
  var currentSurfaceBackgroundColor: UIColor {
    model.darkTheme
      ? UIColor(red: 26.0 / 255.0, green: 29.0 / 255.0, blue: 33.0 / 255.0, alpha: 1)
      : .systemBackground
  }

  func applyChromeStyle() {
    let darkTheme = model.darkTheme
    var dark = darkTheme
    if let state = titlebar.state, verticalBarEdge == nil {
      dark = dark || state.dark
    }
    if let applied = appliedStyle, applied == (darkTheme, dark) {
      return
    }
    appliedStyle = (darkTheme, dark)
    overrideUserInterfaceStyle = darkTheme ? .dark : .light
    tabController.overrideUserInterfaceStyle = darkTheme ? .dark : .light
    navigationBar.overrideUserInterfaceStyle = dark ? .dark : .unspecified
    for case let childStack as UINavigationController in tabController.viewControllers ?? [] {
      childStack.navigationBar.overrideUserInterfaceStyle = dark ? .dark : .unspecified
    }
    let surface = currentSurfaceBackgroundColor
    view.backgroundColor = surface
    tabController.view.backgroundColor = surface
    content?.view.backgroundColor = surface
    if let web = content?.webView {
      web.backgroundColor = surface
      web.underPageBackgroundColor = surface
      web.scrollView.backgroundColor = surface
    }
    for slot in bootstrapSlots {
      slot.surfaceBackgroundColor = surface
    }
    for map in tabSlots {
      for slot in map.values {
        slot.surfaceBackgroundColor = surface
      }
    }
    setNeedsStatusBarAppearanceUpdate()
  }

  func trackPageArea() {
    guard let sides = pageAreaSides, let pageView = topSlot(in: selectedTabIndex)?.view else {
      return
    }
    let area = pageView.convert(pageView.bounds.inset(by: pageView.safeAreaInsets), to: view)
    let left = max(area.minX, view.safeAreaInsets.left)
    let right = max(view.bounds.maxX - area.maxX, view.safeAreaInsets.right)
    guard sides.left.constant != left || sides.right.constant != -right else {
      return
    }
    sides.left.constant = left
    sides.right.constant = -right
  }

  func setPageBar(_ state: PageBarState?, pageKey: String?) {
    if let pageKey, !pageKey.isEmpty {
      let targetSlot = slot(forPageId: pageKey, preferredTab: selectedTabIndex)
      targetSlot.pageBar.state = state
      targetSlot.hasSyncedPageBar = true
    } else {
      pageBar.state = state
      if pageKey == nil && state == nil {
        for tabIndex in 0..<tabSlots.count {
          for slot in tabSlots[tabIndex].values {
            slot.pageBar.state = nil
            slot.hasSyncedPageBar = false
          }
        }
      }
    }
    applyBars()
    if state == nil {
      pruneUnusedSlots()
    }
    if let coordinator = transitionCoordinator, !pendingTransitionBarRefresh {
      pendingTransitionBarRefresh = true
      coordinator.animate(alongsideTransition: nil) { [weak self] context in
        guard let self else {
          return
        }
        self.pendingTransitionBarRefresh = false
        guard !context.isCancelled else {
          return
        }
        self.applyBars()
        self.navigationBar.setNeedsLayout()
        self.navigationBar.layoutIfNeeded()
        self.publishBarMetrics()
      }
    }
    observeContentScroll()
  }

  func applyBars() {
    applyChromeStyle()

    if verticalBarEdge != nil {
      if !isNavigationBarHidden {
        setNavigationBarHidden(true, animated: false)
      }
      if let childStack = childNavigationStack(at: selectedTabIndex) {
        let stackSlots = (childStack.viewControllers as? [PageSlotController]) ?? []
        for (index, slot) in stackSlots.enumerated() {
          applySlotBars(slot, item: slot.navigationItem, stackIndex: index)
        }
        let topSlot = stackSlots.last
        let topHasBar: Bool
        if titlebar.state != nil {
          topHasBar = true
        } else if let topSlot {
          if topSlot.effectiveBarState(fallback: pageBar.state) != nil {
            topHasBar = true
          } else if model.compactLayout && !model.session.isEmpty && !topSlot.hasSyncedPageBar {
            topHasBar = true
          } else {
            topHasBar = false
          }
        } else {
          topHasBar = pageBar.state != nil
        }
        // Beside the vertical bar, UIKit projects `.verticalPreferred` bar items
        // from the active child stack's navigation bar into the side bar.
        let hideChildBar = !topHasBar || model.blocked
        if childStack.isNavigationBarHidden != hideChildBar {
          childStack.setNavigationBarHidden(hideChildBar, animated: false)
        }
        childStack.navigationBar.isHidden = hideChildBar
      }
      updateInteractivePopState()
      publishBarMetrics()
      return
    }

    if let childStack = childNavigationStack(at: selectedTabIndex) {
      if !childStack.isNavigationBarHidden {
        childStack.setNavigationBarHidden(true, animated: false)
      }
      childStack.navigationBar.isHidden = true
    }

    let rootSlot = childNavigationStack(at: selectedTabIndex)?.topViewController as? PageSlotController
    if let rootSlot {
      applySlotBars(rootSlot, item: tabController.navigationItem, stackIndex: 0)
    }

    let detailSlots = viewControllers.dropFirst().compactMap { $0 as? PageSlotController }
    for (offset, detailSlot) in detailSlots.enumerated() {
      applySlotBars(detailSlot, item: detailSlot.navigationItem, stackIndex: offset + 1)
    }

    let visibleTopSlot = detailSlots.last ?? rootSlot
    let topHasBar: Bool
    if titlebar.state != nil {
      // Wide iPad layout has no horizontal navigation bar: primary nav + search
      // + sidebar toggle live in the left NavRail, freeing the top 56pt strip.
      topHasBar = false
    } else if let visibleTopSlot {
      if visibleTopSlot.effectiveBarState(fallback: pageBar.state) != nil {
        topHasBar = true
      } else if model.compactLayout && !model.session.isEmpty && !visibleTopSlot.hasSyncedPageBar {
        topHasBar = true
      } else {
        topHasBar = false
      }
    } else {
      topHasBar = pageBar.state != nil
    }

    let hideNavigationBar = !topHasBar || model.blocked
    if isNavigationBarHidden != hideNavigationBar {
      if let coordinator = transitionCoordinator {
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
          self?.applyBars()
        }
      } else {
        setNavigationBarHidden(hideNavigationBar, animated: false)
      }
    }
    if transitionCoordinator == nil && !isNavigationBarHidden {
      navigationBar.layoutIfNeeded()
    }
    updateInteractivePopState()
    publishBarMetrics()
  }

  func applySlotBars(
    _ slot: PageSlotController,
    item: UINavigationItem,
    stackIndex: Int
  ) {
    let vertical = verticalBarEdge != nil
    let enabled = !model.blocked

    if titlebar.state != nil {
      let bar = slot.activePageBar(fallback: pageBar)
      bar.invalidate()
      bar.accessory.removeFromSuperview()
      clearNavigationItem(item)
      if vertical {
        titlebar.apply(to: item, width: view.bounds.width, vertical: true, enabled: enabled)
      }
      return
    }

    let bar = slot.activePageBar(fallback: pageBar)
    if let state = slot.effectiveBarState(fallback: pageBar.state) {
      let itemId = ObjectIdentifier(item)
      let barId = ObjectIdentifier(bar)
      if lastBarOwnerByItem[itemId] != barId {
        bar.invalidate()
        lastBarOwnerByItem[itemId] = barId
      }
      let usesSystemBack =
        model.compactLayout
        && !vertical
        && stackIndex > 0
        && !model.leaveGuarded
        && !model.blocked
        && state.back != nil
      bar.apply(to: item, vertical: vertical, enabled: enabled, usesSystemBack: usesSystemBack)
      placeAccessory(bar.accessory, hasPageBar: true, in: slot)
      return
    }

    bar.invalidate()
    bar.accessory.removeFromSuperview()
    let preservePendingSystemBack =
      model.compactLayout
      && !vertical
      && stackIndex > 0
      && !model.leaveGuarded
      && !model.blocked
      && !slot.hasSyncedPageBar
    clearNavigationItem(item, hidesBackButton: !preservePendingSystemBack)
  }

  private func clearNavigationItem(
    _ item: UINavigationItem,
    hidesBackButton: Bool = true
  ) {
    lastBarOwnerByItem.removeValue(forKey: ObjectIdentifier(item))
    item.titleView = nil
    item.title = nil
    item.hidesBackButton = hidesBackButton
    item.leftBarButtonItems = nil
    item.rightBarButtonItems = nil
    if #available(iOS 16.0, *) {
      item.trailingItemGroups = []
    }
    if #available(iOS 26.0, *) {
      item.subtitle = nil
    }
    item.largeTitleDisplayMode = .never
  }

  private func placeAccessory(
    _ accessory: PageAccessory,
    hasPageBar: Bool,
    in slot: PageSlotController
  ) {
    guard hasPageBar, accessory.height > 0, !model.blocked else {
      accessory.removeFromSuperview()
      return
    }
    if accessory.superview !== slot.view {
      slot.view.addSubview(accessory)
      accessory.rebuildGlass()
    }
    restackOverlays(in: slot)
    layoutAccessory(in: slot)
  }

  func layoutAccessory(in slot: PageSlotController) {
    let accessory = slot.activePageBar(fallback: pageBar).accessory
    guard accessory.superview === slot.view, accessory.height > 0 else {
      return
    }
    // Beside the vertical bar there is no horizontal navigation bar above the page;
    // the accessory itself draws the title strip starting at `verticalBarTop`.
    let top = verticalBarEdge != nil ? verticalBarTop : currentNavigationBarBottom()
    let sides = slot.view.safeAreaInsets
    let width = max(0, slot.view.bounds.width - sides.left - sides.right)
    accessory.frame = CGRect(x: sides.left, y: top, width: width, height: accessory.height)
  }

  func currentNavigationBarBottom() -> CGFloat {
    if titlebar.state != nil {
      // Wide iOS renders no horizontal navigation bar: both open Duo and iPad
      // clear the top safe area by 10pt so NavRail, ChatList, and rounded WebView
      // panels align along the exact same horizontal top edge.
      return view.safeAreaInsets.top + 10
    }
    if verticalBarEdge != nil {
      return verticalBarTop + PageAccessory.titleHeight
    }
    if !isNavigationBarHidden && navigationBar.frame.maxY > 0 {
      navigationBarHeight = navigationBar.frame.height
      return navigationBar.frame.maxY
    }
    return view.safeAreaInsets.top + navigationBarHeight
  }

  func topClearance(for slot: PageSlotController) -> CGFloat {
    let accessoryHeight = slot.activeAccessoryHeight(fallback: pageBar)
    if verticalBarEdge != nil && titlebar.state == nil {
      // `PageAccessory.height` already includes `PageAccessory.titleHeight` on Duo;
      // adding it to `currentNavigationBarBottom()` would double-count 44pt.
      return accessoryHeight > 0 ? verticalBarTop + accessoryHeight : currentNavigationBarBottom()
    }
    return currentNavigationBarBottom() + accessoryHeight
  }

  /// Distance from the bottom of `slot.view` to the top edge of the floating
  /// tab bar, so the bottom of a scrollable native list clears the tab bar.
  func bottomClearance(for slot: PageSlotController) -> CGFloat {
    let safeBottom = max(slot.view.safeAreaInsets.bottom, view.safeAreaInsets.bottom)
    guard verticalBarEdge == nil, !isRootTabBarHidden else {
      return safeBottom
    }
    let tabBar = tabController.tabBar
    if tabBar.window != nil && slot.view.window != nil && tabBar.bounds.height > 0 {
      let barRect = tabBar.convert(tabBar.bounds, to: slot.view)
      let fromBottom = slot.view.bounds.maxY - barRect.minY
      if fromBottom.isFinite && fromBottom > 0 {
        return max(fromBottom, safeBottom)
      }
    }
    let fallbackHeight = max(tabBar.frame.height, tabBar.bounds.height)
    return max(fallbackHeight + safeBottom, safeBottom)
  }

  /// Distance from the bottom of the navigation controller's root view to the
  /// top edge of the active bottom chrome (tab bar, composer, or selection bar),
  /// so bottom-floating overlays like `releaseNotice` always clear it.
  func releaseNoticeBottomClearance() -> CGFloat {
    var clearance = view.safeAreaInsets.bottom
    if verticalBarEdge == nil && !isRootTabBarHidden {
      let tabBar = tabController.tabBar
      if tabBar.window != nil && tabBar.bounds.height > 0 {
        let barRect = tabBar.convert(tabBar.bounds, to: view)
        let fromBottom = view.bounds.maxY - barRect.minY
        if fromBottom.isFinite && fromBottom > 0 {
          clearance = max(clearance, fromBottom)
        }
      } else {
        let fallbackHeight = max(tabBar.frame.height, tabBar.bounds.height)
        clearance = max(clearance, fallbackHeight + view.safeAreaInsets.bottom)
      }
    }
    if let activeSlot = topSlot(in: selectedTabIndex) {
      for composer in composers.values
      where composer.superview === activeSlot.view && !composer.isHidden
        && composer.window != nil && composer.bounds.height > 0
      {
        let rect = composer.convert(composer.bounds, to: view)
        let fromBottom = view.bounds.maxY - rect.minY
        if fromBottom.isFinite && fromBottom > 0 {
          clearance = max(clearance, fromBottom)
        }
      }
      for bar in selectionBars.values
      where bar.superview === activeSlot.view && !bar.isHidden
        && bar.window != nil && bar.bounds.height > 0
      {
        let rect = bar.convert(bar.bounds, to: view)
        let fromBottom = view.bounds.maxY - rect.minY
        if fromBottom.isFinite && fromBottom > 0 {
          clearance = max(clearance, fromBottom)
        }
      }
    }
    return clearance
  }

  func syncReleaseNoticeLayout() {
    releaseNotice.setBottom(releaseNoticeBottomClearance())
    releaseNotice.setSuppressed(editingComposer != nil || model.blocked)
  }

  func publishBarMetrics() {
    let bottom = currentNavigationBarBottom()
    lastPublishedBarBottom = bottom
    content?.publishBarMetrics(
      bottom: bottom,
      tabs: PageAccessory.tabsHeight,
      vertical: verticalBarEdge != nil
    )

    let activeSlot = topSlot(in: selectedTabIndex)
    barsBottom = activeSlot.map(topClearance(for:)) ?? bottom
    toast.setTop(barsBottom)
    syncReleaseNoticeLayout()

    for surface in allOverlaySurfaces {
      if let ownerSlot = ownerSlot(forOverlayView: surface, key: surface.overlayKey) {
        surface.applySlotClearance(
          top: topClearance(for: ownerSlot),
          bottom: bottomClearance(for: ownerSlot)
        )
      } else {
        surface.applySlotClearance(top: barsBottom, bottom: 0)
      }
    }
  }

  func hideBar(_ hidden: Bool, animated: Bool) {
    if #available(iOS 18.0, *) {
      if tabController.isTabBarHidden != hidden {
        tabController.setTabBarHidden(hidden, animated: animated)
      }
    } else if tabController.tabBar.isHidden != hidden {
      tabController.tabBar.isHidden = hidden
    }
  }

  func updateTabBarVisibility() {
    if model.blocked {
      hideBar(true, animated: false)
      return
    }
    if verticalBarEdge != nil {
      hideBar(false, animated: false)
      return
    }
    if !model.compactLayout {
      hideBar(true, animated: false)
      return
    }
    if let rootSlot = childNavigationStack(at: selectedTabIndex)?.topViewController as? PageSlotController,
      rootSlot.hasRecordedTabBarVisibility
    {
      hideBar(!rootSlot.showsTabBar, animated: false)
      return
    }
    hideBar(!visible, animated: false)
  }

  func updateInteractivePopState() {
    for case let childStack as UINavigationController in tabController.viewControllers ?? [] {
      childStack.interactivePopGestureRecognizer?.isEnabled = false
      if #available(iOS 26.0, *) {
        childStack.interactiveContentPopGestureRecognizer?.isEnabled = false
      }
    }
    if #available(iOS 26.0, *) {
      interactiveContentPopGestureRecognizer?.isEnabled = false
    }
    guard let popGesture = interactivePopGestureRecognizer else {
      return
    }
    let isGestureActive = popGesture.state == .began || popGesture.state == .changed
    if isGestureActive || transitionCoordinator?.isInteractive == true {
      return
    }
    popGesture.isEnabled =
      currentTopology == .compactHorizontal
      && !model.blocked
      && !model.leaveGuarded
      && viewControllers.count > 1
  }

  // MARK: - Duo Vertical Bar & Scroll Edge Observation

  var verticalBarEdge: NSDirectionalRectEdge? {
    tabController.traitCollection.tabBarEdge
  }

  var verticalBarTop: CGFloat {
    var top = view.safeAreaInsets.top
    if #available(iOS 26.0, *) {
      top = max(top, view.edgeInsets(for: .safeArea(cornerAdaptation: .vertical)).top)
    }
    return top + 4
  }

  func observeContentScroll() {
    guard let host = topSlot(in: selectedTabIndex) else {
      return
    }
    let isAtTabRoot = viewControllers.count <= 1 && verticalBarEdge == nil
    let currentTabBarVisible: Bool
    if verticalBarEdge != nil {
      currentTabBarVisible = !model.blocked
    } else if !model.compactLayout || !isAtTabRoot {
      currentTabBarVisible = false
    } else if let rootSlot = childNavigationStack(at: selectedTabIndex)?.topViewController as? PageSlotController,
      rootSlot.hasRecordedTabBarVisibility
    {
      currentTabBarVisible = rootSlot.showsTabBar && !model.blocked
    } else {
      currentTabBarVisible = visible && !model.blocked
    }
    bindScrollForSlot(host, isAtTabRoot: isAtTabRoot, currentTabBarVisible: currentTabBarVisible)
  }

  func bindScrollForSlot(
    _ host: PageSlotController,
    isAtTabRoot: Bool,
    currentTabBarVisible: Bool
  ) {
    let surface = slotSurface(in: host)
    scrollEdgeBinder.bind(
      for: host,
      tabController: tabController,
      webRootScrollView: webRootScrollView,
      nativeScroller: surface?.isHidden == false ? surface?.scrollView : nil,
      nativeDrivesTopBar: surface?.drivesTopBar ?? true,
      hasTitlebar: titlebar.state != nil,
      slotBarState: host.effectiveBarState(fallback: pageBar.state),
      isAtTabRoot: isAtTabRoot,
      currentTabBarVisible: currentTabBarVisible,
      accessory: host.activePageBar(fallback: pageBar).accessory
    )
  }

  // MARK: - Tab Items, Badges & Push Bar Seeds

  func applyLocale() {
    for (childStack, title) in zip(tabController.viewControllers ?? [], NativeCopy.tabTitles) {
      childStack.tabBarItem.title = title
    }
  }

  func badges(_ call: CAPPluginCall) {
    guard let owner = call.getString("session"), !model.isInvalidated(owner) else {
      return
    }
    pendingBadges = (owner, NativeNavigationModel.tabNames.prefix(3).map { call.getBool($0) == true })
    applyBadges()
  }

  func applyBadges() {
    guard let pendingBadges, pendingBadges.session == model.session else {
      return
    }
    for (index, value) in pendingBadges.values.enumerated() {
      setDot(value, at: index)
    }
  }

  func setDot(_ shown: Bool, at index: Int) {
    guard let item = tabController.viewControllers?[index].tabBarItem else {
      return
    }
    let titles = ["Chats", "Activity", "Tasks"]
    guard index < titles.count else {
      return
    }
    let image = UIImage(named: "Navigation" + titles[index])
    let selected = UIImage(named: "Navigation" + titles[index] + "Selected")
    item.image = shown ? image.map(Self.dotted) : image
    item.selectedImage = shown ? selected.map(Self.dotted) : selected
  }

  private static func dotted(_ glyph: UIImage) -> UIImage {
    let size = CGSize(width: 24, height: 24)
    let center = CGPoint(x: size.width - 4, y: 4)
    let asset = UIImageAsset()
    for style in [UIUserInterfaceStyle.light, .dark] {
      let traits = UITraitCollection(userInterfaceStyle: style)
      let rendered = UIGraphicsImageRenderer(size: size).image { context in
        glyph.withTintColor(UIColor.label.resolvedColor(with: traits), renderingMode: .alwaysOriginal)
          .draw(in: CGRect(origin: .zero, size: size))
        let cg = context.cgContext
        cg.setBlendMode(.clear)
        cg.fillEllipse(in: CGRect(x: center.x - 6, y: center.y - 6, width: 12, height: 12))
        cg.setBlendMode(.normal)
        UIColor.systemRed.resolvedColor(with: traits).setFill()
        cg.fillEllipse(in: CGRect(x: center.x - 4, y: center.y - 4, width: 8, height: 8))
      }
      .withRenderingMode(.alwaysOriginal)
      asset.register(
        rendered,
        with: UITraitCollection(traitsFrom: [
          traits,
          UITraitCollection(displayScale: rendered.scale),
        ])
      )
    }
    return asset.image(with: UITraitCollection.current)
  }

  func setAvatar(_ image: UIImage?) {
    guard let item = tabController.viewControllers?[3].tabBarItem else {
      return
    }
    guard let image else {
      item.image = UIImage(named: "NavigationMe")
      item.selectedImage = UIImage(named: "NavigationMeSelected")
      return
    }
    let avatar = Self.circularTabImage(image)
    item.image = avatar
    item.selectedImage = avatar
  }

  private static func circularTabImage(_ image: UIImage) -> UIImage {
    let side: CGFloat = 26
    let bounds = CGRect(x: 0, y: 0, width: side, height: side)
    let rendered = UIGraphicsImageRenderer(size: bounds.size).image { _ in
      UIBezierPath(ovalIn: bounds).addClip()
      let scale = max(side / image.size.width, side / image.size.height)
      let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
      image.draw(
        in: CGRect(
          x: bounds.midX - size.width / 2,
          y: bounds.midY - size.height / 2,
          width: size.width,
          height: size.height
        )
      )
    }
    return rendered.withRenderingMode(.alwaysOriginal)
  }

  /// Frame-0 header seed for static pushed routes so titles appear immediately
  /// during the native push transition before web mounts and syncs `pageBar`.
  static func staticPushBarSeed(forUrl url: String) -> PageBarState? {
    let withoutFragment =
      url.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first
      ?? Substring(url)
    let parts = withoutFragment.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
    let path = String(parts[0])
    var queryValues: [String: String] = [:]
    if parts.count > 1 {
      for pair in parts[1].split(separator: "&") {
        let kv = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
        guard let key = kv.first, !key.isEmpty else { continue }
        let rawValue = kv.count > 1 ? String(kv[1]) : ""
        queryValues[String(key)] = rawValue.removingPercentEncoding ?? rawValue
      }
    }

    let title: String?
    switch path {
    case "/chat/saved":
      title = NativeCopy.saved
    case "/chat/search":
      title = NativeCopy.search
    case "/members":
      title = NativeCopy.members
    case "/computers":
      title = queryValues["computer"] != nil ? nil : NativeCopy.computers
    case "/settings":
      if let section = queryValues["settingsSection"] {
        title = NativeCopy.settingsSection(section)
      } else {
        title = NativeCopy.settings
      }
    default:
      title = nil
    }
    guard let title else {
      return nil
    }
    return PageBarState(
      title: title,
      subtitle: nil,
      titleAction: nil,
      titleIcon: nil,
      largeTitle: false,
      back: NativeCopy.back,
      actions: [],
      overflow: nil,
      tabs: nil,
      addTabs: nil
    )
  }
}
