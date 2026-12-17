import Capacitor
import SilverhandNative
import UIKit

@MainActor
enum NavigationItemStyle {
  static let font = UIFont.systemFont(ofSize: 12, weight: .medium)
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

/// Option C native-owned navigation host for iOS.
///
/// `NativeNavigationModel` owns the 4 per-Tab page stacks and monotonic `revision`.
/// `NavigationStackReconciler` projects the active Tab onto UIKit across compact
/// horizontal (outer `UINavigationController` over `tabController`), Duo vertical-bar
/// (`childStack`), and regular width (single active slot). Web mirrors snapshots from
/// native, dispatches explicit commands for Web-initiated jumps, and confirms DOM paint
/// via `didCommitPage(session:revision:pageId:)` to drive timer-free snapshot handoff
/// and `SilverhandScrollEdgeBinder` observation.
@MainActor
final class SilverhandNavigationController:
  UINavigationController,
  UITabBarControllerDelegate,
  UINavigationControllerDelegate
{
  let tabController = SilverhandTabBarController()
  let content: SilverhandViewController?
  let standaloneContentView: UIView?
  weak var contentHostSlot: PageSlotController?
  let titlebar = Titlebar()
  /// Fallback page bar for unscoped callers before a `pageKey` is established.
  let pageBar = PageBar()
  var onPageBarEvent: (([String: Any]) -> Void)?

  /// One per pane showing a conversation, by `<pageId>::<draftKey>`.
  var composers: [String: ComposerView] = [:]
  var onComposerEvent: (([String: Any]) -> Void)?
  /// Native UIKit message stream per conversation pane, paired with `composers[key]`.
  var messageStreams: [String: MessageStreamView] = [:]
  var onMessageStreamEvent: (([String: Any]) -> Void)?
  /// The compact or wide-docked Chats list, by its overlay key.
  var chatLists: [String: ChatListView] = [:]
  var onChatListEvent: (([String: Any]) -> Void)?
  /// The native Me tab page, by its overlay key.
  var mePages: [String: MePageView] = [:]
  var onMePageEvent: (([String: Any]) -> Void)?
  /// Native iPad wide navigation rail hosted across wide slots.
  var navRail: NavRailView?
  var onNavRailEvent: (([String: Any]) -> Void)?
  /// Native wide channel / thread pane headers, by overlay key.
  var channelHeaders: [String: ChannelHeaderView] = [:]
  var onChannelHeaderEvent: (([String: Any]) -> Void)?

  let splitDividerCoordinator = SplitDividerCoordinator()
  var chatListSplitDivider: SilverhandSplitDividerView {
    splitDividerCoordinator.divider
  }
  let cutoutCoordinator = OverlayCutoutCoordinator()

  let banner = BannerView()
  let toast = ToastView()
  let releaseNotice = ReleaseNoticeView()
  private var launchCurtain: LaunchCurtainView?
  /// Where the active page's bars end in the root view; a toast hangs just below.
  var barsBottom: CGFloat = 0
  var selectionBars: [String: SelectionBarView] = [:]
  var onSelectionBarEvent: (([String: Any]) -> Void)?
  /// Emits `NativeNavigationEvent` (`snapshot` / `backBlocked`) to Web.
  var onNavigationEvent: (([String: Any]) -> Void)?

  /// The selected page's horizontal safe area for root-level overlays (banner, toast).
  let pageArea = UILayoutGuide()
  var pageAreaSides: (left: NSLayoutConstraint, right: NSLayoutConstraint)?

  private(set) var model = NativeNavigationModel()
  let scrollEdgeBinder = SilverhandScrollEdgeBinder()
  var bootstrapSlots: [PageSlotController] = []
  var tabSlots: [[String: PageSlotController]] = Array(repeating: [:], count: 4)
  var deferredReconcileTabs = Set<Int>()
  var pendingTransitionBarRefresh = false
  var pendingBadges: (session: String, values: [Bool])?
  var pendingPushBarSeed: ChatListOpenSeed?
  private var pendingTabSelectTransition: NativeNavigationTransition?
  /// Tracks which `PageBar` last wrote into each `UINavigationItem` (all 4 Tab
  /// root slots share `tabController.navigationItem` in compact horizontal mode).
  var lastBarOwnerByItem: [ObjectIdentifier: ObjectIdentifier] = [:]
  var isReconcilingStack = false
  var lastPublishedBarBottom: CGFloat = 0
  private var reportedTransitioning = false

  // Tab bar presence. A vertical bar stays on every page: it holds its place
  // beside the camera as the device folds, and never costs content height.
  var barEdge: NSDirectionalRectEdge?
  var visible: Bool {
    model.activeTabShowsBar || verticalBarEdge != nil
  }
  /// The navigation bar's extent below the safe area, as last shown.
  lazy var navigationBarHeight = UINavigationBar().sizeThatFits(view.bounds.size).height
  var appliedStyle: (shell: Bool, bars: Bool)?

  lazy var pageTap: UITapGestureRecognizer = {
    let tap = UITapGestureRecognizer(target: self, action: #selector(pageTapped))
    tap.delegate = self
    return tap
  }()

  lazy var pageTouch: UILongPressGestureRecognizer = {
    let touch = UILongPressGestureRecognizer(target: self, action: #selector(pageTouched(_:)))
    touch.minimumPressDuration = 0
    touch.cancelsTouchesInView = false
    touch.delaysTouchesEnded = false
    touch.delegate = self
    return touch
  }()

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
    get { tabController.selectedIndex }
    set { tabController.selectedIndex = newValue }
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

  var currentTopology: NavigationTopology {
    if !model.compactLayout {
      return .regular
    }
    return verticalBarEdge != nil ? .compactVerticalBar : .compactHorizontal
  }

  func hasPendingDeferredReconcile(forTab tabIndex: Int) -> Bool {
    deferredReconcileTabs.contains(tabIndex)
  }

  var isAwaitingWebCommit: Bool {
    scrollEdgeBinder.isAwaitingWebCommit
  }

  var activeContentView: UIView {
    if let content {
      return content.view
    }
    return standaloneContentView!
  }

  // MARK: - Unified Surface Registries

  var allSlotSurfaces: [any NativeSlotSurface] {
    var surfaces: [any NativeSlotSurface] = []
    surfaces.reserveCapacity(messageStreams.count + chatLists.count + mePages.count)
    for stream in messageStreams.values { surfaces.append(stream) }
    for list in chatLists.values { surfaces.append(list) }
    for page in mePages.values { surfaces.append(page) }
    return surfaces
  }

  var allOverlaySurfaces: [any NativeOverlaySurface] {
    var surfaces: [any NativeOverlaySurface] = []
    surfaces.reserveCapacity(
      chatLists.count + mePages.count + messageStreams.count + composers.count
        + selectionBars.count + channelHeaders.count + (navRail == nil ? 0 : 1)
    )
    if let navRail { surfaces.append(navRail) }
    for list in chatLists.values { surfaces.append(list) }
    for page in mePages.values { surfaces.append(page) }
    for stream in messageStreams.values { surfaces.append(stream) }
    for header in channelHeaders.values { surfaces.append(header) }
    for composer in composers.values { surfaces.append(composer) }
    for bar in selectionBars.values { surfaces.append(bar) }
    return surfaces
  }

  // MARK: - Lifecycle

  @available(iOS 27.1, *)
  override var childForPreferredVerticalBarBehavior: UIViewController? {
    nil
  }

  override var childForStatusBarStyle: UIViewController? {
    nil
  }

  override var preferredStatusBarStyle: UIStatusBarStyle {
    appliedStyle?.bars == true ? .lightContent : .darkContent
  }

  override var keyCommands: [UIKeyCommand]? {
    guard let state = titlebar.state, !model.blocked else {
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

  override func viewDidLoad() {
    super.viewDidLoad()
    content?.ownerNavigationController = self
    delegate = self
    setNavigationBarHidden(true, animated: false)
    navigationBar.prefersLargeTitles = true
    Self.configureTransparentNavigationBar(navigationBar)
    interactivePopGestureRecognizer?.isEnabled = false
    if #available(iOS 26.0, *) {
      interactiveContentPopGestureRecognizer?.isEnabled = false
    }

    tabController.delegate = self
    pageBar.onEvent = { [weak self] event in
      self?.onPageBarEvent?(event)
    }
    chatListSplitDivider.onDragBegin = { [weak self] in
      self?.beginSplitDividerDrag()
    }
    chatListSplitDivider.onDragChange = { [weak self] dx in
      self?.updateSplitDividerDrag(translationX: dx)
    }
    chatListSplitDivider.onDragEnd = { [weak self] cancelled in
      self?.endSplitDividerDrag(cancelled: cancelled)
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
      Self.configureTransparentNavigationBar(childStack.navigationBar)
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
    if content != nil {
      installLaunchCurtain()
    }
  }

  private func installLaunchCurtain() {
    guard launchCurtain == nil else { return }
    let curtain = LaunchCurtainView(frame: view.bounds)
    curtain.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    curtain.onDismissed = { [weak self] in
      self?.launchCurtain = nil
    }
    view.addSubview(curtain)
    launchCurtain = curtain
  }

  func dismissLaunchCurtain(animated: Bool = true) {
    launchCurtain?.dismiss(animated: animated)
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    if verticalBarEdge != barEdge {
      barEdge = verticalBarEdge
      if !model.session.isEmpty {
        reconcileTab(tabIndex: selectedTabIndex, transition: .unchanged, allowAnimation: false)
        updateTabBarVisibility()
      }
    }
    for slot in activeSlots(in: selectedTabIndex) {
      layoutAccessory(in: slot)
    }
    applyBars()
    trackPageArea()
    if !splitDividerCoordinator.isDragging {
      for list in chatLists.values where list.isDocked && !list.isHidden {
        if let dock = list.layoutDock, let clamped = list.clampDockWidthToHostIfNeeded() {
          publishNativeSidebarReserved(width: clamped, gap: CGFloat(dock.gap))
        }
      }
    }
    for composer in composers.values {
      composer.publishMetrics()
    }
    if cutoutCoordinator.hasCutouts {
      applyOverlayCutouts()
    }
    if let launchCurtain, launchCurtain.superview === view {
      view.bringSubviewToFront(launchCurtain)
    }
  }

  // MARK: - Slots

  private func makeSlot(pageId: String) -> PageSlotController {
    let slot = PageSlotController(pageId: pageId)
    slot.surfaceBackgroundColor = currentSurfaceBackgroundColor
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
    if index == selectedTabIndex && currentTopology == .compactHorizontal {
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
        if let preferredTab, preferredTab != tabIndex, existing.parent == nil {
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

  func existingSlot(forPageId pageId: String) -> PageSlotController? {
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

  func slotForOverlayKey(_ key: String) -> PageSlotController? {
    if let pageId = PageSlotKey.pageId(from: key) {
      return slot(forPageId: pageId, preferredTab: selectedTabIndex)
    }
    return topSlot(in: selectedTabIndex)
  }

  func slotContainerBounds(for tabIndex: Int) -> CGRect {
    if view.bounds.width > 0 && view.bounds.height > 0 {
      return view.bounds
    }
    if let childStack = childNavigationStack(at: tabIndex), childStack.view.bounds.width > 0 {
      return childStack.view.bounds
    }
    return view.bounds
  }

  func pruneUnusedSlots() {
    let outerMounted = Set(viewControllers.map(ObjectIdentifier.init))
    for tabIndex in 0..<tabSlots.count {
      let childMounted = Set(
        (childNavigationStack(at: tabIndex)?.viewControllers ?? []).map(ObjectIdentifier.init)
      )
      let stackedIds = Set(model.stacks[tabIndex].map(\.id))
      for (pageId, candidate) in tabSlots[tabIndex] {
        if pageId == model.activePageId || stackedIds.contains(pageId) {
          continue
        }
        let identifier = ObjectIdentifier(candidate)
        if outerMounted.contains(identifier) || childMounted.contains(identifier) {
          continue
        }
        if candidate.pageBar.state != nil || hasMountedOverlays(in: candidate) {
          continue
        }
        candidate.clearWebSnapshot()
        tabSlots[tabIndex][pageId] = nil
      }
    }
  }

  func hasMountedOverlays(in slot: PageSlotController) -> Bool {
    allOverlaySurfaces.contains { $0.superview === slot.view }
  }

  /// The native view drawing this slot's page in the web page's place: such a
  /// page needs no web snapshot, and its scroll view drives the bars.
  func slotSurface(in slot: PageSlotController) -> (any NativeSlotSurface)? {
    allSlotSurfaces.first { $0.superview === slot.view && $0.fillsSlot }
  }

  // MARK: - Option C Command & Commit API

  func currentSnapshot(transitioning overrideValue: Bool? = nil) -> NativeNavigationSnapshot {
    let tabBar = tabController.tabBar
    let height = verticalBarEdge == nil ? max(tabBar.frame.height, tabBar.bounds.height) : 0
    let isTransitioning = overrideValue ?? (activePushNavigationController.transitionCoordinator != nil)
    reportedTransitioning = isTransitioning
    return model.snapshot(tabBarHeight: height, transitioning: isTransitioning)
  }

  private func flushSettledTransitionIfNeeded() {
    guard reportedTransitioning, !model.session.isEmpty else {
      return
    }
    onNavigationEvent?([
      "kind": "snapshot",
      "snapshot": currentSnapshot(transitioning: false).toDictionary(),
    ])
  }

  func command(_ call: CAPPluginCall) -> [String: Any]? {
    guard let cmd = NativeNavigationCommand.parse(from: call) else {
      return nil
    }
    return handleCommand(cmd)?.toDictionary()
  }

  @discardableResult
  func handleCommand(_ command: NativeNavigationCommand) -> NativeNavigationSnapshot? {
    let previousSession = model.session
    let previousTab = model.activeTab
    guard let transition = model.apply(command) else {
      return nil
    }

    if previousSession != model.session {
      for index in 0..<3 {
        setDot(false, at: index)
      }
    }
    applyBadges()
    applyChromeStyle()
    applyBlockedState()

    if selectedTabIndex != model.activeTab {
      selectedTabIndex = model.activeTab
    }

    if transition == .pop {
      scrollEdgeBinder.recordOutgoingPopWebScroller(
        in: webRootScrollView,
        awaitingRevision: model.revision
      )
    } else if transition == .push || transition == .reset {
      scrollEdgeBinder.clearOutgoingPopGuard()
    }

    if (transition == .push || transition == .tabSwitch),
      model.stacks[model.activeTab].count > 1,
      let pushed = model.stacks[model.activeTab].last
    {
      let seededBar: PageBarState?
      if transition == .push, let seed = pendingPushBarSeed, pushed.url.contains(seed.conversationId) {
        seededBar = seed.bar
      } else {
        seededBar = Self.staticPushBarSeed(forUrl: pushed.url)
      }
      if let seededBar {
        let targetSlot = slot(forPageId: pushed.id, preferredTab: model.activeTab)
        if !targetSlot.hasSyncedPageBar && targetSlot.pageBar.state == nil {
          targetSlot.pageBar.state = seededBar
        }
      }
    }
    if transition != .unchanged {
      pendingPushBarSeed = nil
    }

    let allowAnimation =
      model.activeTab == previousTab
      && (transition == .push || transition == .pop)

    reconcileTab(
      tabIndex: model.activeTab,
      transition: transition,
      allowAnimation: allowAnimation
    )

    updateTabBarVisibility()
    applyBars()
    if transitionCoordinator == nil {
      view.layoutIfNeeded()
    }
    pruneUnusedSlots()
    observeContentScroll()
    if let activeCoordinator = activePushNavigationController.transitionCoordinator {
      activeCoordinator.animate(alongsideTransition: nil) { [weak self] _ in
        self?.flushSettledTransitionIfNeeded()
      }
    }
    return currentSnapshot()
  }

  func didCommitPage(session expectedSession: String, revision: Int, pageId: String) {
    guard !expectedSession.isEmpty, expectedSession == model.session else {
      return
    }
    scrollEdgeBinder.markWebPageCommitted(revision: revision)
    if let target = existingSlot(forPageId: pageId),
      target === topSlot(in: selectedTabIndex)
    {
      if target.webSnapshotView != nil {
        WebSnapshotHandoff.clear(slot: target, animated: true)
      }
      observeContentScroll()
    }
    dismissLaunchCurtain()
  }

  func applyBlockedState() {
    let isBlocked = model.blocked
    if isBlocked {
      presentedViewController?.dismiss(animated: false)
      banner.dismiss()
      releaseNotice.dismiss()
    }
    for surface in allOverlaySurfaces {
      surface.setBlocked(isBlocked)
    }
    syncSplitDividerVisibility()
    applyOverlayCutouts()
  }

  func reconcileTab(
    tabIndex: Int,
    transition: NativeNavigationTransition,
    allowAnimation: Bool
  ) {
    guard let childStack = childNavigationStack(at: tabIndex) else {
      return
    }
    let entries = model.stacks[tabIndex]
    let fullStackSlots: [PageSlotController]
    if entries.isEmpty {
      let fallback = bootstrapSlots[tabIndex]
      fallback.showsTabBar = model.activeTabShowsBar
      fallback.hasRecordedTabBarVisibility = true
      fullStackSlots = [fallback]
    } else {
      fullStackSlots = entries.enumerated().map { index, entry in
        let resolved = slot(forPageId: entry.id, preferredTab: tabIndex)
        resolved.showsTabBar = index == 0 ? entry.showsTabBar : false
        resolved.hasRecordedTabBarVisibility = true
        return resolved
      }
    }

    let context = NavigationStackReconcilerContext(
      outerStack: self,
      tabController: tabController,
      childStack: childStack,
      contentHostSlot: { [weak self] in self?.contentHostSlot },
      activeContentView: { [weak self] in self?.activeContentView ?? UIView() },
      hasNativeSurface: { [weak self] slot in
        self?.slotSurface(in: slot) != nil
      },
      slotContainerBounds: { [weak self] in
        self?.slotContainerBounds(for: tabIndex) ?? .zero
      },
      attachContent: { [weak self] slot in
        self?.attachContent(to: slot)
      },
      restackOverlays: { [weak self] slot in
        self?.restackOverlays(in: slot)
      },
      applyBarsForSlots: { [weak self] rootSlot, detailSlots in
        guard let self else { return }
        if self.verticalBarEdge != nil {
          let all = [rootSlot] + detailSlots
          for (idx, candidate) in all.enumerated() {
            self.applySlotBars(candidate, item: candidate.navigationItem, stackIndex: idx)
          }
        } else {
          self.applySlotBars(rootSlot, item: self.tabController.navigationItem, stackIndex: 0)
          for (offset, detail) in detailSlots.enumerated() {
            self.applySlotBars(detail, item: detail.navigationItem, stackIndex: offset + 1)
          }
        }
      },
      bindScrollForPushIncoming: { [weak self] incoming in
        self?.bindScrollForSlot(incoming, isAtTabRoot: false, currentTabBarVisible: false)
      },
      recordOutgoingPopWebScroller: { [weak self] in
        guard let self else { return }
        self.scrollEdgeBinder.recordOutgoingPopWebScroller(
          in: self.webRootScrollView,
          awaitingRevision: self.model.revision
        )
      },
      clearOutgoingPopWebScroller: { [weak self] in
        self?.scrollEdgeBinder.clearOutgoingPopGuard()
      },
      setReconciling: { [weak self] value in
        self?.isReconcilingStack = value
      },
      scheduleDeferredReconcile: { [weak self] coordinator in
        self?.scheduleDeferredReconcile(forTab: tabIndex, coordinator: coordinator)
      }
    )

    NavigationStackReconciler.reconcile(
      topology: currentTopology,
      slots: fullStackSlots,
      transition: transition,
      isSelectedTab: tabIndex == selectedTabIndex,
      allowAnimation: allowAnimation,
      context: context
    )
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
      self.reconcileTab(tabIndex: tabIndex, transition: .unchanged, allowAnimation: false)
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
      if transitionCoordinator?.isInteractive != true {
        dismissWebKeyboard()
      }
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
    let landedSlot: PageSlotController? =
      viewController === tabController
      ? selectedChildStack?.topViewController as? PageSlotController
      : viewController as? PageSlotController
    guard let landedSlot, landedSlot === topSlot(in: selectedTabIndex) else {
      return
    }

    attachContent(to: landedSlot)

    if !isReconcilingStack,
      model.compactLayout,
      model.commitNativePop(toPageId: landedSlot.pageId)
    {
      // Record outgoing Web scroller before Web switches DOM; released causally on `didCommitPage`.
      if slotSurface(in: landedSlot) == nil,
        content?.webView != nil || !(webRootScrollView?.subviews.isEmpty ?? true)
      {
        scrollEdgeBinder.recordOutgoingPopWebScroller(
          in: webRootScrollView,
          awaitingRevision: model.revision
        )
      }
      onNavigationEvent?([
        "kind": "snapshot",
        "snapshot": currentSnapshot(transitioning: false).toDictionary(),
      ])
    } else {
      flushSettledTransitionIfNeeded()
    }

    updateTabBarVisibility()
    applyBars()
    pruneUnusedSlots()
    observeContentScroll()
  }

  // MARK: - UITabBarControllerDelegate

  func tabBarController(
    _ tabBarController: UITabBarController,
    shouldSelect viewController: UIViewController
  ) -> Bool {
    guard !model.session.isEmpty, !model.blocked else {
      return false
    }
    if model.leaveGuarded {
      onNavigationEvent?([
        "kind": "backBlocked",
        "session": model.session,
        "pageId": model.activePageId,
      ])
      return false
    }
    let index = viewController.tabBarItem.tag
    guard let transition = model.commitNativeTabSelect(index: index) else {
      return false
    }
    if selectedTabIndex != model.activeTab {
      // Let UIKit perform the selection so iOS 26 runs its native Liquid Glass
      // sliding-lens transition on both the bottom bar and Duo vertical bar.
      pendingTabSelectTransition = transition
      return true
    }
    reconcileTab(
      tabIndex: model.activeTab,
      transition: transition,
      allowAnimation: transition == .pop
    )
    updateTabBarVisibility()
    applyBars()
    observeContentScroll()
    onNavigationEvent?([
      "kind": "snapshot",
      "snapshot": currentSnapshot().toDictionary(),
    ])
    return false
  }

  func tabBarController(
    _ tabBarController: UITabBarController,
    didSelect viewController: UIViewController
  ) {
    let transition = pendingTabSelectTransition ?? .tabSwitch
    pendingTabSelectTransition = nil
    reconcileTab(
      tabIndex: model.activeTab,
      transition: transition,
      allowAnimation: transition == .pop
    )
    updateTabBarVisibility()
    applyBars()
    observeContentScroll()
    onNavigationEvent?([
      "kind": "snapshot",
      "snapshot": currentSnapshot().toDictionary(),
    ])
  }

  // MARK: - Session

  func invalidate() {
    let currentSession = model.session
    model.invalidateCurrentSession()
    resetUIState(forSession: currentSession, force: true)
    removeComposer(key: nil)
    removeMessageStream(key: nil)
    removeChatList(key: nil)
    removeMePage(key: nil)
    removeNavRail()
    removeChannelHeader(key: nil)
    removeSelectionBar(key: nil)
    banner.dismiss()
    toast.dismiss()
    releaseNotice.dismiss()
  }

  func reset(session expected: String) {
    guard model.reset(session: expected) else {
      return
    }
    resetUIState(forSession: expected, force: false)
  }

  private func resetUIState(forSession _: String, force _: Bool) {
    pendingBadges = nil
    pendingPushBarSeed = nil
    pendingTabSelectTransition = nil
    reportedTransitioning = false
    cutoutCoordinator.clear()
    applyOverlayCutouts()
    lastBarOwnerByItem.removeAll()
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
    }
    deferredReconcileTabs.removeAll()
    pendingTransitionBarRefresh = false
    scrollEdgeBinder.clearOutgoingPopGuard()
    if let first = bootstrapSlots.first {
      attachContent(to: first)
    }
    for index in 0..<3 {
      setDot(false, at: index)
    }
    applyBars()
    hideBar(true, animated: false)
    if !(presentedViewController is AuthWelcomeController) {
      presentedViewController?.dismiss(animated: false)
    }
  }
}
