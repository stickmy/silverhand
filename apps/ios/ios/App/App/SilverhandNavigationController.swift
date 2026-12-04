import Capacitor
import SilverhandNative
import UIKit

@MainActor
enum NavigationItemStyle {
  static let font = UIFont.systemFont(ofSize: 12, weight: .medium)
}

struct NavigationSyncInput {
  let session: String
  let key: String
  let page: String
  let stack: [String]
  let compact: Bool
  let leaveGuarded: Bool
  let tab: String
  let blocked: Bool
  let modalVersion: Int
  let visible: Bool
  let dark: Bool
}

@MainActor
final class SlotNavigationController: UINavigationController {
  var onDidLayout: ((SlotNavigationController) -> Void)?

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    onDidLayout?(self)
  }
}

@MainActor
final class SilverhandTabBarController: UITabBarController {
  @available(iOS 27.1, *)
  override var childForPreferredVerticalBarBehavior: UIViewController? {
    nil
  }

  override var childForStatusBarStyle: UIViewController? {
    nil
  }
}

// Shared navigation authority stays in the web store.
//
// Container topology:
// - Compact horizontal (iPhone / folded iPhone Duo): `SilverhandNavigationController`
//   is the outer `UINavigationController`, rooted at `tabController` (`viewControllers[0]`),
//   which hosts the 4 Tab root `PageSlotController`s. Secondary pages (Channel, Thread,
//   Search, Profile, Settings) push directly onto `SilverhandNavigationController` above
//   `tabController` (`[tabController, slot1, slot2, ...]`), so `UITabBar` naturally
//   travels with `tabController` on push and interactive swipe-back without triggering
//   `hidesBottomBarWhenPushed` scroll-edge suppression or `setTabBarHidden` overlays.
// - Regular width / unfolded iPhone Duo (`verticalBarEdge != nil`): outer stack stays at
//   `[tabController]`, and the selected child `SlotNavigationController` hosts `[activeSlot]`
//   so Duo's vertical floating bar merges `activeSlot.navigationItem.trailingItemGroups`.
@MainActor
final class SilverhandNavigationController:
  UINavigationController,
  UITabBarControllerDelegate,
  UINavigationControllerDelegate,
  UIGestureRecognizerDelegate
{
  private static let snapshotHandoffDelaySeconds: TimeInterval = 0.22
  private static let snapshotHandoffFadeSeconds: TimeInterval = 0.10
  private static let nativePopSnapshotFallbackSeconds: TimeInterval = 0.50

  let tabController = SilverhandTabBarController()
  let content: SilverhandViewController?
  private let standaloneContentView: UIView?
  private weak var contentHostSlot: PageSlotController?
  let titlebar = Titlebar()
  /// Fallback page bar for unscoped callers before a `pageKey` is established.
  let pageBar = PageBar()
  var onPageBarEvent: (([String: Any]) -> Void)?
  /// One per pane showing a conversation, by `<pageId>::<draftKey>`.
  private(set) var composers: [String: ComposerView] = [:]
  var onComposerEvent: (([String: Any]) -> Void)?
  /// Native UIKit message stream per conversation pane, paired with `composers[key]`.
  private(set) var messageStreams: [String: MessageStreamView] = [:]
  var onMessageStreamEvent: (([String: Any]) -> Void)?
  let banner = BannerView()
  let toast = ToastView()
  /// Where the active page's bars end in the root view; a toast hangs just below.
  private var barsBottom: CGFloat = 0
  let selectionBar = SelectionBarView()
  var onIntent: (([String: Any]) -> Void)?

  /// The selected page's horizontal safe area for root-level overlays (banner, toast).
  private let pageArea = UILayoutGuide()
  private var pageAreaSides: (left: NSLayoutConstraint, right: NSLayoutConstraint)?

  // Shared navigation state, as last synced from the web store.
  private let names = ["chat", "activity", "tasks", "me"]
  private var bootstrapSlots: [PageSlotController] = []
  private var tabSlots: [[String: PageSlotController]] = Array(repeating: [:], count: 4)
  private var tabStackIds: [[String]] = Array(repeating: [], count: 4)
  private var committedStackIds: [[String]] = Array(repeating: [], count: 4)
  private var deferredReconcileTabs = Set<Int>()
  private var pendingTransitionBarRefresh = false
  private var pendingNativePopPageId: String?
  private var pendingNativePopFallback: DispatchWorkItem?
  private weak var outgoingPopWebScroller: UIScrollView?
  private var scrollObserveGeneration: UInt64 = 0
  private var session = ""
  private var entryKey = ""
  private var activePageId = ""
  private var compactLayout = true
  private var leaveGuarded = false
  private var syncedTab = 0
  private var invalidatedSessions = Set<String>()
  private var pendingBadges: (session: String, values: [Bool])?
  private var modalVersion = 0
  private var blocked = false
  private var requestedVisible = false
  private var isReconcilingStack = false
  private(set) var lastPublishedBarBottom: CGFloat = 0

  // Tab bar presence. A vertical bar stays on every page: it holds its place
  // beside the camera as the device folds, and never costs content height.
  private var barEdge: NSDirectionalRectEdge?
  private var visible: Bool {
    requestedVisible || verticalBarEdge != nil
  }
  /// The navigation bar's extent below the safe area, as last shown.
  private lazy var navigationBarHeight = UINavigationBar().sizeThatFits(view.bounds.size).height

  init(loadsWebContent: Bool = true) {
    if loadsWebContent {
      self.content = SilverhandViewController()
      self.standaloneContentView = nil
    } else {
      self.content = nil
      let placeholder = UIScrollView()
      placeholder.backgroundColor = .systemBackground
      self.standaloneContentView = placeholder
    }
    super.init(rootViewController: tabController)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  var selectedTabIndex: Int {
    get {
      tabController.selectedIndex
    }
    set {
      tabController.selectedIndex = newValue
    }
  }

  var isRootTabBarHidden: Bool {
    if #available(iOS 18.0, *) {
      return tabController.isTabBarHidden
    }
    return tabController.tabBar.isHidden
  }

  var currentContentHostSlot: PageSlotController? {
    contentHostSlot
  }

  var webRootScrollView: UIScrollView? {
    content?.webView?.scrollView ?? (standaloneContentView as? UIScrollView)
  }

  func hasPendingDeferredReconcile(forTab tabIndex: Int) -> Bool {
    deferredReconcileTabs.contains(tabIndex)
  }

  private var activeContentView: UIView {
    if let content {
      return content.view
    }
    return standaloneContentView!
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    content?.ownerNavigationController = self
    delegate = self
    setNavigationBarHidden(true, animated: false)
    navigationBar.prefersLargeTitles = true
    interactivePopGestureRecognizer?.isEnabled = false
    if #available(iOS 26.0, *) {
      interactiveContentPopGestureRecognizer?.isEnabled = false
    }

    tabController.delegate = self
    pageBar.onEvent = { [weak self] event in
      self?.onPageBarEvent?(event)
    }

    let tabBar = tabController.tabBar
    tabBar.tintColor = .label
    tabBar.unselectedItemTintColor = .label
    let appearance = tabBar.standardAppearance.copy()
    let layouts = [
      appearance.stackedLayoutAppearance,
      appearance.inlineLayoutAppearance,
      appearance.compactInlineLayoutAppearance,
    ]
    for layout in layouts {
      for itemState in [layout.normal, layout.selected] {
        itemState.titleTextAttributes = [
          .font: NavigationItemStyle.font,
          .foregroundColor: UIColor.label,
        ]
        itemState.iconColor = .label
      }
    }
    tabBar.standardAppearance = appearance
    tabBar.scrollEdgeAppearance = appearance

    let glyphs = ["Chats", "Activity", "Tasks", "Me"]
    let labels = NativeCopy.tabTitles
    bootstrapSlots = (0..<glyphs.count).map { _ in
      makeSlot(pageId: "")
    }
    tabController.viewControllers = glyphs.enumerated().map { index, glyph in
      let rootSlot = bootstrapSlots[index]
      let childStack = SlotNavigationController(rootViewController: rootSlot)
      childStack.delegate = self
      childStack.onDidLayout = { [weak self] laidOutStack in
        guard let self, laidOutStack === self.tabController.selectedViewController else {
          return
        }
        let slots = (laidOutStack.viewControllers as? [PageSlotController]) ?? []
        for slot in slots {
          self.layoutAccessory(in: slot)
        }
        self.publishBarMetrics()
      }
      childStack.setNavigationBarHidden(true, animated: false)
      childStack.interactivePopGestureRecognizer?.isEnabled = false
      if #available(iOS 26.0, *) {
        childStack.interactiveContentPopGestureRecognizer?.isEnabled = false
      }
      childStack.tabBarItem = UITabBarItem(
        title: labels[index],
        image: UIImage(named: "Navigation" + glyph),
        selectedImage: UIImage(named: "Navigation" + glyph + "Selected")
      )
      childStack.tabBarItem.tag = index
      return childStack
    }
    if let first = topSlot(in: 0) {
      attachContent(to: first)
    }

    view.addLayoutGuide(pageArea)
    let left = pageArea.leftAnchor.constraint(equalTo: view.leftAnchor)
    let right = pageArea.rightAnchor.constraint(equalTo: view.rightAnchor)
    pageAreaSides = (left, right)
    NSLayoutConstraint.activate([
      left,
      right,
      pageArea.topAnchor.constraint(equalTo: view.topAnchor),
      pageArea.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    hideBar(true, animated: false)
  }

  // MARK: - Slots & Stack Projection

  private func makeSlot(pageId: String) -> PageSlotController {
    let slot = PageSlotController(pageId: pageId)
    slot.pageBar.onEvent = { [weak self] event in
      self?.onPageBarEvent?(event)
    }
    slot.onDidLayout = { [weak self] laidOutSlot in
      self?.layoutAccessory(in: laidOutSlot)
    }
    return slot
  }

  func childNavigationStack(at index: Int) -> UINavigationController? {
    guard let controllers = tabController.viewControllers,
      index >= 0,
      index < controllers.count
    else {
      return nil
    }
    return controllers[index] as? UINavigationController
  }

  /// The `UINavigationController` executing compact push/pop transitions in the current bar topology.
  var activePushNavigationController: UINavigationController {
    if verticalBarEdge != nil, let childStack = childNavigationStack(at: selectedTabIndex) {
      return childStack
    }
    return self
  }

  /// Active `PageSlotController` chain projected for `tabIndex` (root + any pushed compact details).
  func activeSlots(in index: Int) -> [PageSlotController] {
    let childSlots = (childNavigationStack(at: index)?.viewControllers as? [PageSlotController]) ?? []
    if index == selectedTabIndex && compactLayout && verticalBarEdge == nil {
      let detailSlots = viewControllers.dropFirst().compactMap { $0 as? PageSlotController }
      return childSlots + detailSlots
    }
    return childSlots
  }

  func topSlot(in index: Int) -> PageSlotController? {
    activeSlots(in: index).last
  }

  func slot(forPageId pageId: String, preferredTab: Int? = nil) -> PageSlotController {
    let fallbackTab = preferredTab ?? selectedTabIndex
    if pageId.isEmpty {
      let clamped = min(max(fallbackTab, 0), max(0, bootstrapSlots.count - 1))
      return bootstrapSlots[clamped]
    }
    for tabIndex in 0..<tabSlots.count {
      if let existing = tabSlots[tabIndex][pageId] {
        if let preferredTab,
          preferredTab != tabIndex,
          existing.parent == nil
        {
          tabSlots[tabIndex][pageId] = nil
          tabSlots[preferredTab][pageId] = existing
        }
        return existing
      }
    }
    let targetTab = min(max(fallbackTab, 0), tabSlots.count - 1)
    let created = makeSlot(pageId: pageId)
    let initialBounds = slotContainerBounds(for: targetTab)
    if initialBounds.width > 0 && initialBounds.height > 0 {
      created.view.frame = initialBounds
    }
    tabSlots[targetTab][pageId] = created
    return created
  }

  func hasSlot(forPageId pageId: String) -> Bool {
    existingSlot(forPageId: pageId) != nil
  }

  private func existingSlot(forPageId pageId: String) -> PageSlotController? {
    guard !pageId.isEmpty else {
      return topSlot(in: selectedTabIndex)
    }
    for tabIndex in 0..<tabSlots.count {
      if let found = tabSlots[tabIndex][pageId] {
        return found
      }
    }
    return nil
  }

  private func slotForOverlayKey(_ key: String) -> PageSlotController? {
    if let pageId = PageSlotKey.pageId(from: key) {
      return slot(forPageId: pageId, preferredTab: selectedTabIndex)
    }
    return topSlot(in: selectedTabIndex)
  }

  private func slotContainerBounds(for tabIndex: Int) -> CGRect {
    if view.bounds.width > 0 && view.bounds.height > 0 {
      return view.bounds
    }
    if let childStack = childNavigationStack(at: tabIndex), childStack.view.bounds.width > 0 {
      return childStack.view.bounds
    }
    return view.bounds
  }

  private func pruneUnusedSlots() {
    let outerMounted = Set(viewControllers.map(ObjectIdentifier.init))
    for tabIndex in 0..<tabSlots.count {
      let childMounted = Set(
        (childNavigationStack(at: tabIndex)?.viewControllers ?? []).map(ObjectIdentifier.init)
      )
      let stackedIds = Set(tabStackIds[tabIndex])
      for (pageId, candidate) in tabSlots[tabIndex] {
        if pageId == activePageId {
          continue
        }
        if stackedIds.contains(pageId) {
          continue
        }
        let identifier = ObjectIdentifier(candidate)
        if outerMounted.contains(identifier) || childMounted.contains(identifier) {
          continue
        }
        if candidate.pageBar.state != nil {
          continue
        }
        if hasMountedOverlays(in: candidate) {
          continue
        }
        candidate.clearWebSnapshot()
        tabSlots[tabIndex][pageId] = nil
      }
    }
  }

  private func hasMountedOverlays(in slot: PageSlotController) -> Bool {
    let hasStream = messageStreams.values.contains { stream in
      stream.superview === slot.view
    }
    if hasStream {
      return true
    }
    let hasComposer = composers.values.contains { composer in
      composer.superview === slot.view
    }
    return hasComposer
  }

  private func hasVisibleScreenStream(in slot: PageSlotController) -> Bool {
    messageStreams.values.contains { stream in
      stream.superview === slot.view && stream.layoutFrame == nil && stream.streamVisible
    }
  }

  // MARK: - Bars & Appearance

  @available(iOS 27.1, *)
  override var childForPreferredVerticalBarBehavior: UIViewController? {
    nil
  }

  private var darkTheme = false
  private var appliedStyle: (shell: Bool, bars: Bool)?

  override var childForStatusBarStyle: UIViewController? {
    nil
  }

  override var preferredStatusBarStyle: UIStatusBarStyle {
    appliedStyle?.bars == true ? .lightContent : .darkContent
  }

  override var keyCommands: [UIKeyCommand]? {
    guard let state = titlebar.state, !blocked else {
      return nil
    }
    return [
      UIKeyCommand(
        title: state.searchShortcut,
        action: #selector(focusSearch),
        input: "k",
        modifierFlags: .command
      )
    ]
  }

  @objc private func focusSearch() {
    titlebar.focusSearch()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    if verticalBarEdge != barEdge {
      barEdge = verticalBarEdge
      if !session.isEmpty {
        reconcileActiveTabForBarEdgeChange()
        updateTabBarVisibility()
      }
    }
    for slot in activeSlots(in: selectedTabIndex) {
      layoutAccessory(in: slot)
    }
    applyBars()
    trackPageArea()
    let bottomSafeArea = view.window?.safeAreaInsets.bottom ?? view.safeAreaInsets.bottom
    for composer in composers.values {
      composer.fallbackBottomSafeArea = bottomSafeArea
      composer.publishMetrics()
    }
  }

  private func reconcileActiveTabForBarEdgeChange() {
    let desiredIds = tabStackIds[selectedTabIndex]
    let targetPage = desiredIds.last ?? activePageId
    reconcileStack(
      forTab: selectedTabIndex,
      previousTab: selectedTabIndex,
      pageId: targetPage,
      stackIds: desiredIds,
      showsTabBar: requestedVisible
    )
  }

  private func trackPageArea() {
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
          applySlotBars(
            slot,
            item: slot.navigationItem,
            stackIndex: index
          )
        }
      }
      updateInteractivePopState()
      publishBarMetrics()
      return
    }

    let rootSlot = childNavigationStack(at: selectedTabIndex)?.topViewController as? PageSlotController
    if let rootSlot {
      applySlotBars(
        rootSlot,
        item: tabController.navigationItem,
        stackIndex: 0
      )
    }

    let detailSlots = viewControllers.dropFirst().compactMap { $0 as? PageSlotController }
    for (offset, detailSlot) in detailSlots.enumerated() {
      applySlotBars(
        detailSlot,
        item: detailSlot.navigationItem,
        stackIndex: offset + 1
      )
    }

    let visibleTopSlot = detailSlots.last ?? rootSlot
    let topHasBar: Bool
    if titlebar.state != nil {
      topHasBar = true
    } else if let visibleTopSlot {
      if visibleTopSlot.effectiveBarState(fallback: pageBar.state) != nil {
        topHasBar = true
      } else if compactLayout && !session.isEmpty && !visibleTopSlot.hasSyncedPageBar {
        topHasBar = true
      } else {
        topHasBar = false
      }
    } else {
      topHasBar = pageBar.state != nil
    }

    let hideNavigationBar = !topHasBar || blocked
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

  private func applySlotBars(
    _ slot: PageSlotController,
    item: UINavigationItem,
    stackIndex: Int
  ) {
    let vertical = verticalBarEdge != nil
    let enabled = !blocked

    if titlebar.state != nil {
      let bar = slot.activePageBar(fallback: pageBar)
      bar.invalidate()
      bar.accessory.removeFromSuperview()
      clearNavigationItem(item)
      titlebar.apply(
        to: item,
        width: view.bounds.width,
        vertical: vertical,
        enabled: enabled
      )
      return
    }

    let bar = slot.activePageBar(fallback: pageBar)
    if let state = slot.effectiveBarState(fallback: pageBar.state) {
      let usesSystemBack =
        compactLayout
        && !vertical
        && stackIndex > 0
        && !leaveGuarded
        && state.back != nil
      bar.apply(
        to: item,
        vertical: vertical,
        enabled: enabled,
        usesSystemBack: usesSystemBack
      )
      placeAccessory(bar.accessory, hasPageBar: true, in: slot)
      return
    }

    bar.invalidate()
    bar.accessory.removeFromSuperview()
    let preservePendingSystemBack =
      compactLayout
      && !vertical
      && stackIndex > 0
      && !leaveGuarded
      && !slot.hasSyncedPageBar
    clearNavigationItem(item, hidesBackButton: !preservePendingSystemBack)
  }

  private func clearNavigationItem(
    _ item: UINavigationItem,
    hidesBackButton: Bool = true
  ) {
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
    guard hasPageBar, accessory.height > 0, !blocked else {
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

  private func layoutAccessory(in slot: PageSlotController) {
    let accessory = slot.activePageBar(fallback: pageBar).accessory
    guard accessory.superview === slot.view, accessory.height > 0 else {
      return
    }
    let top = currentNavigationBarBottom()
    let sides = slot.view.safeAreaInsets
    let width = max(0, slot.view.bounds.width - sides.left - sides.right)
    accessory.frame = CGRect(
      x: sides.left,
      y: top,
      width: width,
      height: accessory.height
    )
  }

  private func currentNavigationBarBottom() -> CGFloat {
    if verticalBarEdge != nil && titlebar.state != nil {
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

  private func topClearance(for slot: PageSlotController) -> CGFloat {
    let base = currentNavigationBarBottom()
    return base + slot.activeAccessoryHeight(fallback: pageBar)
  }

  private func publishBarMetrics() {
    let bottom = currentNavigationBarBottom()
    lastPublishedBarBottom = bottom
    content?.publishBarMetrics(
      bottom: bottom,
      tabs: PageAccessory.tabsHeight,
      vertical: verticalBarEdge != nil
    )

    let activeSlot = topSlot(in: selectedTabIndex)
    if let activeSlot {
      barsBottom = topClearance(for: activeSlot)
    } else {
      barsBottom = bottom
    }
    toast.setTop(barsBottom)

    for (key, composer) in composers {
      if let ownerSlot = ownerSlot(forOverlayView: composer, key: key) {
        composer.topLimit = topClearance(for: ownerSlot)
      } else {
        composer.topLimit = barsBottom
      }
    }
    for (key, stream) in messageStreams where !stream.isHidden {
      if let ownerSlot = ownerSlot(forOverlayView: stream, key: key) {
        stream.setTopClearance(topClearance(for: ownerSlot))
      } else {
        stream.setTopClearance(barsBottom)
      }
    }
  }

  private func ownerSlot(forOverlayView overlay: UIView, key: String) -> PageSlotController? {
    if let pageId = PageSlotKey.pageId(from: key), let found = existingSlot(forPageId: pageId) {
      return found
    }
    for tabIndex in 0..<bootstrapSlots.count {
      if bootstrapSlots[tabIndex].view === overlay.superview {
        return bootstrapSlots[tabIndex]
      }
    }
    return topSlot(in: selectedTabIndex)
  }

  // MARK: - Content Hosting & Overlay Z-Order

  private func attachContent(to slot: PageSlotController) {
    if let content {
      if content.parent !== slot {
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
    restackOverlays(in: slot)
  }

  private func restackOverlays(in slot: PageSlotController) {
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
    let slotStreams = messageStreams.values.filter { $0.superview === slot.view }
    for stream in slotStreams where !stream.streamVisible {
      slot.view.bringSubviewToFront(stream)
    }
    for stream in slotStreams where stream.streamVisible {
      slot.view.bringSubviewToFront(stream)
    }
    let accessory = slot.activePageBar(fallback: pageBar).accessory
    if accessory.superview === slot.view {
      slot.view.bringSubviewToFront(accessory)
    }
    for composer in composers.values where composer.superview === slot.view {
      composer.bringOverlayToFront()
    }
    if selectionBar.superview === slot.view {
      slot.view.bringSubviewToFront(selectionBar)
    }
  }

  private func applyChromeStyle() {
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
    setNeedsStatusBarAppearanceUpdate()
  }

  private func hideBar(_ hidden: Bool, animated: Bool) {
    if #available(iOS 18.0, *) {
      if tabController.isTabBarHidden != hidden {
        tabController.setTabBarHidden(hidden, animated: animated)
      }
    } else if tabController.tabBar.isHidden != hidden {
      tabController.tabBar.isHidden = hidden
    }
  }

  /// Controls `tabController`'s own root Tab Bar presence.
  ///
  /// When compact detail pages are pushed onto `self` (`viewControllers.count > 1`),
  /// `tabController` is buried behind the pushed `PageSlotController`s and its Tab Bar
  /// stays mounted inside `tabController` so push and interactive swipe-back slide it
  /// horizontally with the root list without vertical `setTabBarHidden` morphing.
  private func updateTabBarVisibility() {
    if blocked {
      hideBar(true, animated: false)
      return
    }
    if verticalBarEdge != nil {
      hideBar(false, animated: false)
      return
    }
    if !compactLayout {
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

  private func updateInteractivePopState() {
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
    let isGestureActive =
      popGesture.state == .began
      || popGesture.state == .changed
    let isInteractiveTransition = transitionCoordinator?.isInteractive == true
    if isGestureActive || isInteractiveTransition {
      return
    }
    let canSystemPop =
      compactLayout
      && verticalBarEdge == nil
      && !blocked
      && !leaveGuarded
      && viewControllers.count > 1
    popGesture.isEnabled = canSystemPop
  }

  // MARK: - Shared Navigation Sync & Stack Reconciliation

  func sync(_ call: CAPPluginCall) -> CGFloat {
    let rawStack =
      call.getArray("stack", String.self)
      ?? call.getArray("stack")?.compactMap { $0 as? String }
      ?? []
    let input = NavigationSyncInput(
      session: call.getString("session") ?? "",
      key: call.getString("key") ?? "",
      page: call.getString("page") ?? "",
      stack: rawStack,
      compact: call.getBool("compact") ?? true,
      leaveGuarded: call.getBool("leaveGuarded") ?? false,
      tab: call.getString("tab") ?? "",
      blocked: call.getBool("blocked") ?? false,
      modalVersion: call.getInt("modalVersion") ?? 0,
      visible: call.getBool("visible") ?? false,
      dark: call.getBool("dark") ?? false
    )
    return syncNavigation(input)
  }

  @discardableResult
  func syncNavigation(_ input: NavigationSyncInput) -> CGFloat {
    let nextSession = input.session
    guard !nextSession.isEmpty, !invalidatedSessions.contains(nextSession) else {
      return 0
    }
    if session != nextSession {
      session = nextSession
      for index in 0..<3 {
        setDot(false, at: index)
      }
    }
    applyBadges()

    let previousTab = syncedTab
    clearPendingNativePop()
    entryKey = input.key
    activePageId = input.page
    compactLayout = input.compact
    leaveGuarded = input.leaveGuarded
    modalVersion = input.modalVersion
    blocked = input.blocked
    requestedVisible = input.visible
    darkTheme = input.dark
    applyChromeStyle()

    if blocked {
      presentedViewController?.dismiss(animated: false)
      banner.dismiss()
    }
    for composer in composers.values {
      composer.setBlocked(blocked)
    }
    for stream in messageStreams.values {
      stream.setBlocked(blocked)
    }
    selectionBar.isHidden = blocked

    let targetTab = names.firstIndex(of: input.tab) ?? selectedTabIndex
    if selectedTabIndex != targetTab {
      selectedTabIndex = targetTab
    }
    syncedTab = selectedTabIndex

    reconcileStack(
      forTab: targetTab,
      previousTab: previousTab,
      pageId: input.page,
      stackIds: input.stack,
      showsTabBar: input.visible
    )

    updateTabBarVisibility()
    applyBars()
    if transitionCoordinator == nil {
      view.layoutIfNeeded()
    }
    pruneUnusedSlots()
    observeContentScroll()
    let tabBar = tabController.tabBar
    return verticalBarEdge == nil ? max(tabBar.frame.height, tabBar.bounds.height) : 0
  }

  private func reconcileStack(
    forTab tabIndex: Int,
    previousTab: Int,
    pageId: String,
    stackIds: [String],
    showsTabBar: Bool
  ) {
    guard let childStack = childNavigationStack(at: tabIndex) else {
      return
    }

    let normalizedIds: [String]
    if !stackIds.isEmpty {
      normalizedIds = stackIds
    } else if !pageId.isEmpty {
      normalizedIds = [pageId]
    } else {
      normalizedIds = []
    }
    tabStackIds[tabIndex] = normalizedIds

    let fullStackSlots: [PageSlotController]
    if normalizedIds.isEmpty {
      let fallback = bootstrapSlots[tabIndex]
      fallback.showsTabBar = showsTabBar
      fallback.hasRecordedTabBarVisibility = true
      fullStackSlots = [fallback]
    } else {
      fullStackSlots = normalizedIds.enumerated().map { index, id in
        let resolved = slot(forPageId: id, preferredTab: tabIndex)
        if normalizedIds.count == 1 && id == pageId {
          resolved.showsTabBar = showsTabBar
          resolved.hasRecordedTabBarVisibility = true
        } else if index == 0 {
          if !resolved.hasRecordedTabBarVisibility {
            resolved.showsTabBar = true
            resolved.hasRecordedTabBarVisibility = true
          }
        } else {
          resolved.showsTabBar = false
          resolved.hasRecordedTabBarVisibility = true
        }
        return resolved
      }
    }

    for candidate in fullStackSlots {
      candidate.hidesBottomBarWhenPushed = false
    }

    let isSelectedTab = tabIndex == selectedTabIndex

    if !compactLayout {
      let activeSlot = fullStackSlots.last ?? bootstrapSlots[tabIndex]
      if isSelectedTab && viewControllers.count > 1 {
        isReconcilingStack = true
        UIView.performWithoutAnimation {
          setViewControllers([tabController], animated: false)
        }
        isReconcilingStack = false
      }
      let currentChildSlots = (childStack.viewControllers as? [PageSlotController]) ?? []
      let alreadyMatches =
        currentChildSlots.count == 1
        && currentChildSlots.first === activeSlot
      if !alreadyMatches {
        if let currentHost = contentHostSlot,
          currentHost !== activeSlot,
          fullStackSlots.contains(where: { $0 === currentHost }),
          !hasVisibleScreenStream(in: currentHost)
        {
          currentHost.captureWebSnapshot(from: activeContentView)
        }
        UIView.performWithoutAnimation {
          childStack.setViewControllers([activeSlot], animated: false)
        }
      }
      if isSelectedTab {
        activeSlot.clearWebSnapshot()
        attachContent(to: activeSlot)
      }
      recordCommittedStack(tabIndex: tabIndex)
      return
    }

    if verticalBarEdge != nil {
      if isSelectedTab && viewControllers.count > 1 {
        isReconcilingStack = true
        UIView.performWithoutAnimation {
          setViewControllers([tabController], animated: false)
        }
        isReconcilingStack = false
      }
      reconcileVerticalBarCompactStack(
        childStack: childStack,
        tabIndex: tabIndex,
        previousTab: previousTab,
        fullStackSlots: fullStackSlots,
        isSelectedTab: isSelectedTab
      )
      return
    }

    // Compact horizontal mode: `rootSlot` lives inside `tabController`'s `childStack`;
    // `detailSlots` push onto `self` above `tabController`.
    let rootSlot = fullStackSlots.first ?? bootstrapSlots[tabIndex]
    let detailSlots = Array(fullStackSlots.dropFirst())

    if tabIndex == previousTab, let coordinator = transitionCoordinator {
      if isSelectedTab {
        scheduleDeferredReconcile(forTab: tabIndex, coordinator: coordinator)
      }
      return
    }

    let currentChildSlots = (childStack.viewControllers as? [PageSlotController]) ?? []
    let childMatchesRoot =
      currentChildSlots.count == 1
      && currentChildSlots.first === rootSlot

    guard isSelectedTab else {
      if !childMatchesRoot {
        UIView.performWithoutAnimation {
          childStack.setViewControllers([rootSlot], animated: false)
        }
      }
      return
    }

    let desiredOuter: [UIViewController] = [tabController] + detailSlots
    let currentOuter = viewControllers
    let outerMatches =
      currentOuter.count == desiredOuter.count
      && zip(currentOuter, desiredOuter).allSatisfy({ $0 === $1 })

    if childMatchesRoot && outerMatches {
      recordCommittedStack(tabIndex: tabIndex)
      let topVisual = detailSlots.last ?? rootSlot
      attachContent(to: topVisual)
      if topVisual.webSnapshotView != nil {
        topVisual.clearWebSnapshot(
          afterDelay: Self.snapshotHandoffDelaySeconds,
          fadeDuration: Self.snapshotHandoffFadeSeconds
        )
      }
      return
    }

    // Ensure `rootSlot` is installed in `childStack` before mutating outer `viewControllers`
    // (handling root replacements or refolding from Duo regular `[p2]` back to `[p0] + [p1, p2]`).
    if !childMatchesRoot {
      if let previousChildTop = currentChildSlots.last,
        previousChildTop !== rootSlot,
        detailSlots.contains(where: { $0 === previousChildTop })
      {
        // Detach `previousChildTop` from `childStack` first so outer `self` can adopt it cleanly.
        UIView.performWithoutAnimation {
          childStack.setViewControllers([rootSlot], animated: false)
        }
      } else {
        if let currentHost = contentHostSlot,
          currentHost !== (detailSlots.last ?? rootSlot),
          fullStackSlots.contains(where: { $0 === currentHost }),
          !hasVisibleScreenStream(in: currentHost)
        {
          currentHost.captureWebSnapshot(from: activeContentView)
        }
        UIView.performWithoutAnimation {
          childStack.setViewControllers([rootSlot], animated: false)
        }
      }
    }

    let canAnimateWithinTab =
      tabIndex == previousTab
      && view.window != nil
      && !UIAccessibility.isReduceMotionEnabled

    // Single-step push (`[tabController, ...] -> [tabController, ..., Pn]`).
    let isSinglePush =
      desiredOuter.count == currentOuter.count + 1
      && zip(currentOuter, desiredOuter.dropLast()).allSatisfy({ $0 === $1 })
    if canAnimateWithinTab, isSinglePush, let incoming = detailSlots.last {
      outgoingPopWebScroller = nil
      let outgoing = (currentOuter.last as? PageSlotController) ?? rootSlot
      if contentHostSlot === outgoing && !hasVisibleScreenStream(in: outgoing) {
        if outgoing.hasPendingSnapshotHandoff {
          outgoing.cancelSnapshotCleanup()
        } else {
          outgoing.captureWebSnapshot(from: activeContentView)
        }
        restackOverlays(in: outgoing)
      }
      incoming.clearWebSnapshot()
      let bounds = slotContainerBounds(for: tabIndex)
      if bounds.width > 0 && bounds.height > 0 {
        incoming.view.frame = bounds
      }
      attachContent(to: incoming)
      applySlotBars(
        rootSlot,
        item: tabController.navigationItem,
        stackIndex: 0
      )
      applySlotBars(
        incoming,
        item: incoming.navigationItem,
        stackIndex: detailSlots.count
      )
      incoming.view.layoutIfNeeded()
      if #available(iOS 26.0, *) {
        bindContentScroll(for: incoming, isAtTabRoot: false, currentTabBarVisible: false)
      }
      isReconcilingStack = true
      pushViewController(incoming, animated: true)
      recordCommittedStack(tabIndex: tabIndex)
      isReconcilingStack = false
      return
    }

    // Programmatic single/multi-step pop to an ancestor (`[tabController, ..., Pk]`).
    let isAncestorPop =
      !desiredOuter.isEmpty
      && desiredOuter.count < currentOuter.count
      && zip(currentOuter.prefix(desiredOuter.count), desiredOuter).allSatisfy({ $0 === $1 })
    if canAnimateWithinTab, isAncestorPop, let landingController = desiredOuter.last {
      outgoingPopWebScroller = currentWebMainScroller()
      let leaving = currentOuter.last as? PageSlotController
      let landingVisual = (landingController as? PageSlotController) ?? rootSlot
      if let leaving,
        contentHostSlot === leaving,
        !hasVisibleScreenStream(in: leaving)
      {
        leaving.captureWebSnapshot(from: activeContentView)
      }
      attachContent(to: landingVisual)
      landingVisual.clearWebSnapshot(
        afterDelay: Self.snapshotHandoffDelaySeconds,
        fadeDuration: Self.snapshotHandoffFadeSeconds
      )
      isReconcilingStack = true
      popToViewController(landingController, animated: true)
      recordCommittedStack(tabIndex: tabIndex)
      isReconcilingStack = false
      return
    }

    // Non-animated reconciliation (initial mount, Tab switch, root replace, multi-push, or Duo refold).
    applySlotBars(
      rootSlot,
      item: tabController.navigationItem,
      stackIndex: 0
    )
    for (offset, candidate) in detailSlots.enumerated() {
      applySlotBars(
        candidate,
        item: candidate.navigationItem,
        stackIndex: offset + 1
      )
    }

    let targetHost = detailSlots.last ?? rootSlot
    if let currentHost = contentHostSlot,
      currentHost !== targetHost,
      fullStackSlots.contains(where: { $0 === currentHost }),
      !hasVisibleScreenStream(in: currentHost)
    {
      currentHost.captureWebSnapshot(from: activeContentView)
    }
    targetHost.clearWebSnapshot()
    attachContent(to: targetHost)

    isReconcilingStack = true
    UIView.performWithoutAnimation {
      setViewControllers(desiredOuter, animated: false)
    }
    recordCommittedStack(tabIndex: tabIndex)
    isReconcilingStack = false
  }

  private func reconcileVerticalBarCompactStack(
    childStack: UINavigationController,
    tabIndex: Int,
    previousTab: Int,
    fullStackSlots: [PageSlotController],
    isSelectedTab: Bool
  ) {
    let currentChildSlots = (childStack.viewControllers as? [PageSlotController]) ?? []
    if currentChildSlots.count == fullStackSlots.count
      && zip(currentChildSlots, fullStackSlots).allSatisfy({ $0 === $1 })
    {
      recordCommittedStack(tabIndex: tabIndex)
      if isSelectedTab, let top = fullStackSlots.last {
        attachContent(to: top)
        if top.webSnapshotView != nil {
          top.clearWebSnapshot(
            afterDelay: Self.snapshotHandoffDelaySeconds,
            fadeDuration: Self.snapshotHandoffFadeSeconds
          )
        }
      }
      return
    }

    if let coordinator = childStack.transitionCoordinator {
      if isSelectedTab {
        scheduleDeferredReconcile(forTab: tabIndex, coordinator: coordinator)
      }
      return
    }

    let canAnimateWithinTab =
      isSelectedTab
      && tabIndex == previousTab
      && view.window != nil
      && !UIAccessibility.isReduceMotionEnabled

    let isSinglePush =
      fullStackSlots.count == currentChildSlots.count + 1
      && zip(currentChildSlots, fullStackSlots.dropLast()).allSatisfy({ $0 === $1 })
    if canAnimateWithinTab,
      isSinglePush,
      let outgoing = currentChildSlots.last,
      let incoming = fullStackSlots.last
    {
      outgoingPopWebScroller = nil
      if contentHostSlot === outgoing && !hasVisibleScreenStream(in: outgoing) {
        outgoing.captureWebSnapshot(from: activeContentView)
        restackOverlays(in: outgoing)
      }
      incoming.clearWebSnapshot()
      attachContent(to: incoming)
      applySlotBars(incoming, item: incoming.navigationItem, stackIndex: fullStackSlots.count - 1)
      incoming.view.layoutIfNeeded()
      isReconcilingStack = true
      childStack.pushViewController(incoming, animated: true)
      recordCommittedStack(tabIndex: tabIndex)
      isReconcilingStack = false
      return
    }

    let isAncestorPop =
      !fullStackSlots.isEmpty
      && fullStackSlots.count < currentChildSlots.count
      && zip(currentChildSlots.prefix(fullStackSlots.count), fullStackSlots).allSatisfy({ $0 === $1 })
    if canAnimateWithinTab,
      isAncestorPop,
      let leaving = currentChildSlots.last,
      let landing = fullStackSlots.last
    {
      outgoingPopWebScroller = currentWebMainScroller()
      if contentHostSlot === leaving && !hasVisibleScreenStream(in: leaving) {
        leaving.captureWebSnapshot(from: activeContentView)
      }
      attachContent(to: landing)
      landing.clearWebSnapshot(
        afterDelay: Self.snapshotHandoffDelaySeconds,
        fadeDuration: Self.snapshotHandoffFadeSeconds
      )
      isReconcilingStack = true
      childStack.popToViewController(landing, animated: true)
      recordCommittedStack(tabIndex: tabIndex)
      isReconcilingStack = false
      return
    }

    for (index, candidate) in fullStackSlots.enumerated() {
      applySlotBars(candidate, item: candidate.navigationItem, stackIndex: index)
    }
    if let currentHost = contentHostSlot,
      currentHost !== fullStackSlots.last,
      fullStackSlots.contains(where: { $0 === currentHost }),
      !hasVisibleScreenStream(in: currentHost)
    {
      currentHost.captureWebSnapshot(from: activeContentView)
    }
    if isSelectedTab, let targetHost = fullStackSlots.last {
      targetHost.clearWebSnapshot()
      attachContent(to: targetHost)
    }
    isReconcilingStack = true
    UIView.performWithoutAnimation {
      childStack.setViewControllers(fullStackSlots, animated: false)
    }
    recordCommittedStack(tabIndex: tabIndex)
    isReconcilingStack = false
  }

  private func recordCommittedStack(tabIndex: Int) {
    guard tabIndex >= 0, tabIndex < committedStackIds.count else {
      return
    }
    committedStackIds[tabIndex] = activeSlots(in: tabIndex).compactMap { slot -> String? in
      slot.pageId.isEmpty ? nil : slot.pageId
    }
  }

  private func scheduleDeferredReconcile(
    forTab tabIndex: Int,
    coordinator: UIViewControllerTransitionCoordinator
  ) {
    guard !deferredReconcileTabs.contains(tabIndex) else {
      return
    }
    deferredReconcileTabs.insert(tabIndex)
    coordinator.animate(alongsideTransition: nil) { [weak self] _ in
      guard let self else {
        return
      }
      self.deferredReconcileTabs.remove(tabIndex)
      guard tabIndex == self.selectedTabIndex else {
        return
      }
      let desiredIds = self.tabStackIds[tabIndex]
      let targetPage = desiredIds.last ?? self.activePageId
      self.reconcileStack(
        forTab: tabIndex,
        previousTab: self.selectedTabIndex,
        pageId: targetPage,
        stackIds: desiredIds,
        showsTabBar: self.requestedVisible
      )
      self.updateTabBarVisibility()
      self.applyBars()
      self.pruneUnusedSlots()
      self.observeContentScroll()
    }
  }

  // MARK: - UINavigationControllerDelegate

  func navigationController(
    _ navigationController: UINavigationController,
    willShow viewController: UIViewController,
    animated: Bool
  ) {
    if animated {
      editingComposer?.endEditing()
    }
  }

  func navigationController(
    _ navigationController: UINavigationController,
    didShow viewController: UIViewController,
    animated: Bool
  ) {
    let selectedChildStack = childNavigationStack(at: selectedTabIndex)
    guard navigationController === self || navigationController === selectedChildStack else {
      return
    }
    if navigationController === selectedChildStack && verticalBarEdge == nil {
      return
    }
    let landedSlot: PageSlotController?
    if viewController === tabController {
      landedSlot = selectedChildStack?.topViewController as? PageSlotController
    } else {
      landedSlot = viewController as? PageSlotController
    }
    guard let landedSlot, landedSlot === topSlot(in: selectedTabIndex) else {
      return
    }

    attachContent(to: landedSlot)

    let currentIds = activeSlots(in: selectedTabIndex).compactMap { slot -> String? in
      slot.pageId.isEmpty ? nil : slot.pageId
    }
    let committedIds = committedStackIds[selectedTabIndex]
    let isNativePop =
      !currentIds.isEmpty
      && currentIds.count < committedIds.count
      && Array(committedIds.prefix(currentIds.count)) == currentIds

    if landedSlot.webSnapshotView != nil {
      let fallbackDelay: TimeInterval = isNativePop
        ? Self.nativePopSnapshotFallbackSeconds
        : Self.snapshotHandoffDelaySeconds
      landedSlot.clearWebSnapshot(
        afterDelay: fallbackDelay,
        fadeDuration: Self.snapshotHandoffFadeSeconds
      )
    }

    if !isReconcilingStack,
      compactLayout,
      !landedSlot.pageId.isEmpty,
      isNativePop
    {
      committedStackIds[selectedTabIndex] = currentIds
      activePageId = landedSlot.pageId
      tabStackIds[selectedTabIndex] = currentIds
      if !session.isEmpty {
        outgoingPopWebScroller = currentWebMainScroller()
        if content?.webView != nil || !(webRootScrollView?.subviews.isEmpty ?? true) {
          armPendingNativePop(to: landedSlot.pageId)
        }
        onIntent?([
          "session": session,
          "modalVersion": modalVersion,
          "kind": "popTo",
          "target": landedSlot.pageId,
        ])
      }
    }

    updateTabBarVisibility()
    applyBars()
    pruneUnusedSlots()
    observeContentScroll()
  }

  private func armPendingNativePop(to pageId: String) {
    pendingNativePopFallback?.cancel()
    pendingNativePopPageId = pageId
    let fallback = DispatchWorkItem { [weak self] in
      guard let self, self.pendingNativePopPageId == pageId else {
        return
      }
      self.pendingNativePopPageId = nil
      self.pendingNativePopFallback = nil
      self.outgoingPopWebScroller = nil
      self.observeContentScroll()
    }
    pendingNativePopFallback = fallback
    DispatchQueue.main.asyncAfter(
      deadline: .now() + Self.nativePopSnapshotFallbackSeconds,
      execute: fallback
    )
  }

  private func clearPendingNativePop() {
    pendingNativePopFallback?.cancel()
    pendingNativePopFallback = nil
    pendingNativePopPageId = nil
  }

  private func currentWebMainScroller() -> UIScrollView? {
    guard let root = webRootScrollView else {
      return nil
    }
    return mainScroller(in: root)
  }

  // MARK: - Duo Vertical Bar & Scroll Edge Observation

  var verticalBarEdge: NSDirectionalRectEdge? {
    tabController.traitCollection.tabBarEdge
  }

  private var verticalBarTop: CGFloat {
    var top = view.safeAreaInsets.top
    if #available(iOS 26.0, *) {
      top = max(top, view.edgeInsets(for: .safeArea(cornerAdaptation: .vertical)).top)
    }
    return top + 4
  }

  func observeContentScroll() {
    guard #available(iOS 26.0, *) else {
      return
    }
    let isAtTabRoot = viewControllers.count <= 1 && verticalBarEdge == nil
    let currentTabBarVisible: Bool
    if verticalBarEdge != nil {
      currentTabBarVisible = !blocked
    } else if !compactLayout {
      currentTabBarVisible = false
    } else if !isAtTabRoot {
      currentTabBarVisible = false
    } else if let rootSlot = childNavigationStack(at: selectedTabIndex)?.topViewController as? PageSlotController,
      rootSlot.hasRecordedTabBarVisibility
    {
      currentTabBarVisible = rootSlot.showsTabBar && !blocked
    } else {
      currentTabBarVisible = visible && !blocked
    }
    tabController.tabBarMinimizeBehavior = currentTabBarVisible ? .onScrollDown : .never
    guard pendingNativePopPageId == nil else {
      return
    }

    scrollObserveGeneration &+= 1
    let generation = scrollObserveGeneration
    let host = topSlot(in: selectedTabIndex)
    if let host {
      bindContentScroll(
        for: host,
        isAtTabRoot: isAtTabRoot,
        currentTabBarVisible: currentTabBarVisible
      )
    }
    for delay in [0.02, 0.05, 0.12, 0.35, 0.6] {
      DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
        guard let self,
          self.scrollObserveGeneration == generation,
          self.pendingNativePopPageId == nil,
          let host,
          host === self.topSlot(in: self.selectedTabIndex)
        else {
          return
        }
        let stillAtRoot = self.viewControllers.count <= 1 && self.verticalBarEdge == nil
        self.bindContentScroll(
          for: host,
          isAtTabRoot: stillAtRoot,
          currentTabBarVisible: currentTabBarVisible
        )
      }
    }
  }

  @available(iOS 26.0, *)
  private func bindContentScroll(
    for host: PageSlotController,
    isAtTabRoot: Bool,
    currentTabBarVisible: Bool
  ) {
    let root = webRootScrollView
    let activeStream = messageStreams.values.first { stream in
      stream.superview === host.view
        && stream.layoutFrame == nil
        && stream.streamVisible
        && !stream.isHidden
    }
    let webScroller = root.flatMap(mainScroller(in:))
    if activeStream == nil {
      if let outgoing = outgoingPopWebScroller, webScroller === outgoing {
        return
      }
      outgoingPopWebScroller = nil
      if webScroller == nil && host.lastBoundWebScroller && host.webSnapshotView != nil {
        return
      }
      host.lastBoundWebScroller = webScroller != nil
    } else {
      outgoingPopWebScroller = nil
    }
    let scroller: UIScrollView? = activeStream?.collectionView ?? webScroller

    let slotBarState = host.effectiveBarState(fallback: pageBar.state)
    let hasPageBar = titlebar.state == nil && slotBarState != nil
    let clearTopEdge =
      titlebar.state != nil
      || slotBarState.map { $0.backdrop || ($0.largeTitle && $0.back == nil) } ?? false

    if isAtTabRoot {
      host.setContentScrollView(nil, for: .top)
      host.setContentScrollView(nil, for: .bottom)
      tabController.setContentScrollView(hasPageBar ? scroller : nil, for: .top)
      tabController.setContentScrollView(currentTabBarVisible ? scroller : nil, for: .bottom)
    } else {
      host.setContentScrollView(hasPageBar ? scroller : nil, for: .top)
      host.setContentScrollView(currentTabBarVisible ? scroller : nil, for: .bottom)
    }

    for targetView in [root, scroller].compactMap({ $0 }) {
      targetView.topEdgeEffect.isHidden = clearTopEdge
    }
    host.activePageBar(fallback: pageBar).accessory.observe(hasPageBar ? scroller : nil)
  }

  private func mainScroller(in root: UIScrollView) -> UIScrollView? {
    var best: UIScrollView?
    var bestArea: CGFloat = 0
    var stack: [UIView] = root.subviews
    while let next = stack.popLast() {
      guard !next.isHidden, next.alpha > 0.01 else {
        continue
      }
      stack.append(contentsOf: next.subviews)
      guard let scroller = next as? UIScrollView,
        scroller.window != nil,
        scroller.contentSize.height > scroller.bounds.height + 1
      else {
        continue
      }
      let area = scroller.bounds.width * scroller.bounds.height
      if area > bestArea {
        best = scroller
        bestArea = area
      }
    }
    return best
  }

  func invalidate() {
    if !session.isEmpty {
      invalidatedSessions.insert(session)
    }
    reset(session: session)
    removeComposer(key: nil)
    removeMessageStream(key: nil)
    removeSelectionBar(key: nil)
    banner.dismiss()
    toast.dismiss()
  }

  // MARK: - Tab Items

  func applyLocale() {
    for (childStack, title) in zip(tabController.viewControllers ?? [], NativeCopy.tabTitles) {
      childStack.tabBarItem.title = title
    }
  }

  func badges(_ call: CAPPluginCall) {
    guard let owner = call.getString("session"), !invalidatedSessions.contains(owner) else {
      return
    }
    pendingBadges = (owner, names.prefix(3).map { call.getBool($0) == true })
    applyBadges()
  }

  private func applyBadges() {
    guard let pendingBadges, pendingBadges.session == session else {
      return
    }
    for (index, value) in pendingBadges.values.enumerated() {
      setDot(value, at: index)
    }
  }

  private func setDot(_ shown: Bool, at index: Int) {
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

  // MARK: - Session

  func reset(session expected: String) {
    guard expected == session else {
      return
    }
    session = ""
    pendingBadges = nil
    pageBar.state = nil
    isReconcilingStack = true
    UIView.performWithoutAnimation {
      setViewControllers([tabController], animated: false)
    }
    isReconcilingStack = false
    for index in 0..<bootstrapSlots.count {
      bootstrapSlots[index].pageBar.state = nil
      bootstrapSlots[index].showsTabBar = false
      bootstrapSlots[index].hasRecordedTabBarVisibility = false
      bootstrapSlots[index].hasSyncedPageBar = false
      bootstrapSlots[index].lastBoundWebScroller = false
      bootstrapSlots[index].clearWebSnapshot()
      if let childStack = childNavigationStack(at: index) {
        UIView.performWithoutAnimation {
          childStack.setViewControllers([bootstrapSlots[index]], animated: false)
        }
      }
    }
    for index in 0..<tabSlots.count {
      for slot in tabSlots[index].values {
        slot.clearWebSnapshot()
      }
      tabSlots[index].removeAll()
      tabStackIds[index].removeAll()
      committedStackIds[index].removeAll()
    }
    deferredReconcileTabs.removeAll()
    pendingTransitionBarRefresh = false
    clearPendingNativePop()
    outgoingPopWebScroller = nil
    scrollObserveGeneration &+= 1
    if let first = bootstrapSlots.first {
      attachContent(to: first)
    }
    for index in 0..<3 {
      setDot(false, at: index)
    }
    entryKey = ""
    activePageId = ""
    compactLayout = true
    leaveGuarded = false
    requestedVisible = false
    blocked = false
    applyBars()
    hideBar(true, animated: false)
    if !(presentedViewController is AuthWelcomeController) {
      presentedViewController?.dismiss(animated: false)
    }
  }

  // MARK: - Composer, Message Stream & Overlays

  private lazy var pageTap: UITapGestureRecognizer = {
    let tap = UITapGestureRecognizer(target: self, action: #selector(pageTapped))
    tap.delegate = self
    return tap
  }()

  private var editingComposer: ComposerView? {
    composers.values.first { $0.isEditing }
  }

  @objc private func pageTapped() {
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

  private lazy var pageTouch: UILongPressGestureRecognizer = {
    let touch = UILongPressGestureRecognizer(target: self, action: #selector(pageTouched(_:)))
    touch.minimumPressDuration = 0
    touch.cancelsTouchesInView = false
    touch.delaysTouchesEnded = false
    touch.delegate = self
    return touch
  }()

  @objc private func pageTouched(_ touch: UILongPressGestureRecognizer) {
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

  func showBanner(_ notice: BannerNotice) {
    banner.show(notice, in: view, area: pageArea)
  }

  func showToast(_ notice: ToastNotice) {
    toast.show(notice, in: view, area: pageArea, top: barsBottom)
  }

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

    let composer = composers[state.key] ?? makeComposer()
    composers[state.key] = composer
    composer.fallbackBottomSafeArea = view.window?.safeAreaInsets.bottom ?? view.safeAreaInsets.bottom
    if let targetSlot = slotForOverlayKey(state.key) {
      let bounds = slotContainerBounds(for: selectedTabIndex)
      if targetSlot.view.bounds.width <= 0 && bounds.width > 0 && bounds.height > 0 {
        targetSlot.view.frame = bounds
      }
      composer.install(in: targetSlot.view, area: targetSlot.view.safeAreaLayoutGuide)
      composer.topLimit = topClearance(for: targetSlot)
      let selectionStepsAside =
        selectionBar.state != nil
        && PageSlotKey.pageId(from: selectionBar.state?.key ?? "") == ownerPageId
      composer.setSteppedAside(selectionStepsAside)
      composer.setBlocked(blocked)
      composer.apply(state)
      restackOverlays(in: targetSlot)
    } else {
      composer.install(in: view, area: pageArea)
      composer.setBlocked(blocked)
      composer.setSteppedAside(selectionBar.state != nil)
      composer.apply(state)
    }
  }

  private func makeComposer() -> ComposerView {
    let composer = ComposerView()
    composer.onEvent = { [weak self] event in
      if event["kind"] as? String == "metrics",
        let key = event["key"] as? String,
        let reserve = event["reserve"] as? CGFloat
      {
        self?.messageStreams[key]?.updateBottomClearance(reserve, animated: false)
      }
      self?.onComposerEvent?(event)
    }
    composer.presenter = self
    composer.topLimit = barsBottom
    return composer
  }

  @discardableResult
  func applyMessageStreamLayout(_ state: MessageStreamLayoutState) -> Int {
    let stream = messageStreams[state.key] ?? makeMessageStream(key: state.key)
    messageStreams[state.key] = stream

    if let targetSlot = slotForOverlayKey(state.key) {
      let bounds = slotContainerBounds(for: selectedTabIndex)
      if targetSlot.view.bounds.width <= 0 && bounds.width > 0 && bounds.height > 0 {
        targetSlot.view.frame = bounds
      }
      let anchorView = targetSlot.webSnapshotView ?? (contentHostSlot === targetSlot ? activeContentView : nil)
      stream.install(in: targetSlot.view, aboveView: anchorView)
      restackOverlays(in: targetSlot)
      if stream.bounds.width <= 0 {
        targetSlot.view.layoutIfNeeded()
      }
      if state.visible {
        stream.setTopClearance(topClearance(for: targetSlot))
      }
    }

    stream.setBlocked(blocked)
    stream.applyLayout(state)

    if state.visible {
      composers[state.key]?.publishMetrics()
      if state.frame == nil {
        observeContentScroll()
      }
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
    return stream.applyContent(patch)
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
      stream.remove()
      messageStreams[candidate] = nil
    }
    pruneUnusedSlots()
  }

  func removeComposer(key: String?) {
    for (candidate, composer) in composers where key == nil || candidate == key {
      composer.remove()
      composers[candidate] = nil
    }
    pruneUnusedSlots()
  }

  func setComposerText(key: String, text: String, caret: Int, focus: Bool) {
    composers[key]?.setText(key: key, text: text, caret: caret, focus: focus)
  }

  func showSelectionBar(_ state: SelectionBarState) {
    let ownerPageId = PageSlotKey.pageId(from: state.key)
    if let targetSlot = slotForOverlayKey(state.key) {
      selectionBar.install(in: targetSlot.view, area: targetSlot.view.safeAreaLayoutGuide)
      selectionBar.isHidden = blocked
      selectionBar.apply(state)
      restackOverlays(in: targetSlot)
    } else {
      selectionBar.install(in: view, area: pageArea)
      selectionBar.isHidden = blocked
      selectionBar.apply(state)
    }
    for (key, composer) in composers {
      let samePage = ownerPageId == nil || PageSlotKey.pageId(from: key) == ownerPageId
      if samePage {
        composer.setSteppedAside(true)
      }
    }
  }

  func removeSelectionBar(key: String?) {
    guard selectionBar.state != nil, key == nil || selectionBar.state?.key == key else {
      return
    }
    selectionBar.remove()
    for composer in composers.values {
      composer.setSteppedAside(false)
    }
  }

  func tabBarController(
    _ tabBarController: UITabBarController,
    shouldSelect viewController: UIViewController
  ) -> Bool {
    guard !session.isEmpty, !blocked else {
      return false
    }
    let index = viewController.tabBarItem.tag
    onIntent?([
      "session": session,
      "modalVersion": modalVersion,
      "kind": "tab",
      "target": names[index],
    ])
    guard index != selectedTabIndex, let host = topSlot(in: index) else {
      return false
    }
    attachContent(to: host)
    return true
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
}
