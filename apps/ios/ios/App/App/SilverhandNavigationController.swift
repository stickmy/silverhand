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

struct OverlayCutout: Equatable {
  let rect: CGRect
  let radius: CGFloat
}

@MainActor
private final class OverlayCutoutShadowView: UIView {
  private let maskLayer = CAShapeLayer()
  private var shadowLayers: [CALayer] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    backgroundColor = .clear
    maskLayer.fillRule = .evenOdd
    layer.mask = maskLayer
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  func apply(_ cutouts: [OverlayCutout], in coordinateView: UIView) {
    guard !cutouts.isEmpty, superview != nil, !bounds.isEmpty else {
      isHidden = true
      return
    }
    isHidden = false
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }

    while shadowLayers.count < cutouts.count {
      let shadow = CALayer()
      shadow.shadowColor = UIColor.black.cgColor
      shadow.shadowOpacity = 0.16
      shadow.shadowRadius = 18
      shadow.shadowOffset = CGSize(width: 0, height: 8)
      layer.addSublayer(shadow)
      shadowLayers.append(shadow)
    }
    while shadowLayers.count > cutouts.count {
      shadowLayers.removeLast().removeFromSuperlayer()
    }

    let inversePath = UIBezierPath(rect: bounds)
    for (index, cutout) in cutouts.enumerated() {
      let local = convert(cutout.rect, from: coordinateView)
      let radius = max(0, min(cutout.radius, min(local.width, local.height) / 2))
      let hole = UIBezierPath(roundedRect: local, cornerRadius: radius)
      inversePath.append(hole)
      let shadow = shadowLayers[index]
      shadow.frame = bounds
      shadow.shadowPath = hole.cgPath
    }
    maskLayer.frame = bounds
    maskLayer.path = inversePath.cgPath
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
  UINavigationControllerDelegate,
  UIGestureRecognizerDelegate
{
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
  /// The compact or wide-docked Chats list, by its overlay key.
  private(set) var chatLists: [String: ChatListView] = [:]
  let chatListSplitDivider = ChatListSplitDividerView()
  var onChatListEvent: (([String: Any]) -> Void)?
  /// The native Me tab page, by its overlay key.
  private(set) var mePages: [String: MePageView] = [:]
  var onMePageEvent: (([String: Any]) -> Void)?
  private struct ActiveSplitDrag {
    let list: ChatListView
    let dock: ChatListDock
    let startWidth: CGFloat
    let maxAllowed: CGFloat
    var hitBound: Int
    let streams: [MessageStreamView]
    let composers: [ComposerView]
  }
  private var activeSplitDrag: ActiveSplitDrag?
  private let splitBoundaryFeedback = UIImpactFeedbackGenerator(style: .light)
  let banner = BannerView()
  let toast = ToastView()
  /// Where the active page's bars end in the root view; a toast hangs just below.
  private var barsBottom: CGFloat = 0
  let selectionBar = SelectionBarView()
  private var overlayCutouts: [OverlayCutout] = []
  private let overlayCutoutShadowView = OverlayCutoutShadowView()
  /// Emits `NativeNavigationEvent` (`snapshot` / `backBlocked`) to Web.
  var onNavigationEvent: (([String: Any]) -> Void)?

  /// The selected page's horizontal safe area for root-level overlays (banner, toast).
  private let pageArea = UILayoutGuide()
  private var pageAreaSides: (left: NSLayoutConstraint, right: NSLayoutConstraint)?

  private(set) var model = NativeNavigationModel()
  private let scrollEdgeBinder = SilverhandScrollEdgeBinder()
  private var bootstrapSlots: [PageSlotController] = []
  private var tabSlots: [[String: PageSlotController]] = Array(repeating: [:], count: 4)
  private var deferredReconcileTabs = Set<Int>()
  private var pendingTransitionBarRefresh = false
  private var pendingBadges: (session: String, values: [Bool])?
  private var pendingPushBarSeed: ChatListOpenSeed?
  /// Tracks which `PageBar` last wrote into each `UINavigationItem` (all 4 Tab
  /// root slots share `tabController.navigationItem` in compact horizontal mode).
  private var lastBarOwnerByItem: [ObjectIdentifier: ObjectIdentifier] = [:]
  private var isReconcilingStack = false
  private(set) var lastPublishedBarBottom: CGFloat = 0

  // Tab bar presence. A vertical bar stays on every page: it holds its place
  // beside the camera as the device folds, and never costs content height.
  private var barEdge: NSDirectionalRectEdge?
  private var visible: Bool {
    model.activeTabShowsBar || verticalBarEdge != nil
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

  private func hasMountedOverlays(in slot: PageSlotController) -> Bool {
    messageStreams.values.contains { $0.superview === slot.view }
      || composers.values.contains { $0.superview === slot.view }
      || chatLists.values.contains { $0.superview === slot.view }
      || mePages.values.contains { $0.superview === slot.view }
  }

  /// The native view drawing this slot's page in the web page's place: such a
  /// page needs no web snapshot, and its scroll view drives the bars.
  private func slotSurface(in slot: PageSlotController) -> NativeSlotSurface? {
    let surfaces: [NativeSlotSurface] =
      Array(messageStreams.values) + Array(chatLists.values) + Array(mePages.values)
    return surfaces.first { $0.superview === slot.view && $0.fillsSlot }
  }

  // MARK: - Option C Command & Commit API

  func currentSnapshot() -> NativeNavigationSnapshot {
    let tabBar = tabController.tabBar
    let height = verticalBarEdge == nil ? max(tabBar.frame.height, tabBar.bounds.height) : 0
    return model.snapshot(tabBarHeight: height)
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
  }

  private func applyBlockedState() {
    let isBlocked = model.blocked
    if isBlocked {
      presentedViewController?.dismiss(animated: false)
      banner.dismiss()
    }
    for composer in composers.values {
      composer.setBlocked(isBlocked)
    }
    for stream in messageStreams.values {
      stream.setBlocked(isBlocked)
    }
    for list in chatLists.values {
      list.setBlocked(isBlocked)
    }
    for page in mePages.values {
      page.setBlocked(isBlocked)
    }
    syncSplitDividerVisibility()
    selectionBar.isHidden = isBlocked
    applyOverlayCutouts()
  }

  private func reconcileTab(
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

  // MARK: - Bars & Appearance

  /// Transparent bar chrome lets each page's own theme canvas (`--bg-base`) show
  /// seamlessly behind the Liquid Glass capsules instead of UIKit's default dark
  /// bar fill and bottom hairline on pushed inline-title pages.
  private static func configureTransparentNavigationBar(_ bar: UINavigationBar) {
    let appearance = UINavigationBarAppearance()
    appearance.configureWithTransparentBackground()
    bar.standardAppearance = appearance
    bar.scrollEdgeAppearance = appearance
    bar.compactAppearance = appearance
    if #available(iOS 15.0, *) {
      bar.compactScrollEdgeAppearance = appearance
    }
  }

  @available(iOS 27.1, *)
  override var childForPreferredVerticalBarBehavior: UIViewController? {
    nil
  }

  private var appliedStyle: (shell: Bool, bars: Bool)?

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
    if activeSplitDrag == nil {
      for list in chatLists.values where list.isDocked && !list.isHidden {
        if let dock = list.layoutDock, let clamped = list.clampDockWidthToHostIfNeeded() {
          publishNativeSidebarReserved(width: clamped, gap: CGFloat(dock.gap))
        }
      }
    }
    for composer in composers.values {
      composer.publishMetrics()
    }
    if !overlayCutouts.isEmpty {
      applyOverlayCutouts()
    }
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

  private func applySlotBars(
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

  private func layoutAccessory(in slot: PageSlotController) {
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

  private func currentNavigationBarBottom() -> CGFloat {
    if titlebar.state != nil {
      // Wide iOS renders no horizontal navigation bar: open Duo clears its
      // rounded corners; iPad clears the status bar / window controls plus
      // the symmetric 8pt outer frame padding.
      return view.safeAreaInsets.top + (verticalBarEdge != nil ? 10 : 8)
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
  private func bottomClearance(for slot: PageSlotController) -> CGFloat {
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

  private func publishBarMetrics() {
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
    for (key, list) in chatLists {
      if let ownerSlot = ownerSlot(forOverlayView: list, key: key) {
        list.setTopClearance(topClearance(for: ownerSlot))
        list.setBottomClearance(bottomClearance(for: ownerSlot))
      }
    }
    for (key, page) in mePages {
      if let ownerSlot = ownerSlot(forOverlayView: page, key: key) {
        page.setTopClearance(topClearance(for: ownerSlot))
        page.setBottomClearance(bottomClearance(for: ownerSlot))
      }
    }
  }

  private func ownerSlot(forOverlayView overlay: UIView, key: String) -> PageSlotController? {
    if let pageId = PageSlotKey.pageId(from: key), let found = existingSlot(forPageId: pageId) {
      return found
    }
    for tabIndex in 0..<bootstrapSlots.count where bootstrapSlots[tabIndex].view === overlay.superview {
      return bootstrapSlots[tabIndex]
    }
    return topSlot(in: selectedTabIndex)
  }

  // MARK: - Content Hosting & Overlay Z-Order

  private func dismissWebKeyboard() {
    content?.view.endEditing(true)
    content?.webView?.evaluateJavaScript(
      "if (document.activeElement instanceof HTMLElement) { document.activeElement.blur(); }",
      completionHandler: nil
    )
  }

  private func attachContent(to slot: PageSlotController) {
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
    // Unscoped docked sidebars (`key = "chat-list"`) persist across wide-layout
    // page switches so one ChatListView stays alive with its scroll offset and cells.
    // Reparent them beside `WKWebView` into the newly active slot in the same frame.
    for (key, list) in chatLists
    where PageSlotKey.pageId(from: key) == nil && list.isDocked {
      if list.superview !== slot.view {
        let anchorView =
          slot.webSnapshotView ?? (contentHostSlot === slot ? activeContentView : nil)
        list.install(in: slot.view, aboveView: anchorView)
      }
    }
    syncSplitDivider(in: slot)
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
    for list in chatLists.values where list.superview === slot.view {
      slot.view.bringSubviewToFront(list)
    }
    for page in mePages.values where page.superview === slot.view {
      slot.view.bringSubviewToFront(page)
    }
    let slotStreams = messageStreams.values.filter { $0.superview === slot.view }
    for stream in slotStreams where !stream.streamVisible {
      slot.view.bringSubviewToFront(stream)
    }
    for stream in slotStreams where stream.streamVisible {
      slot.view.bringSubviewToFront(stream)
    }
    if chatListSplitDivider.superview === slot.view {
      slot.view.bringSubviewToFront(chatListSplitDivider)
    }
    let accessory = slot.activePageBar(fallback: pageBar).accessory
    if accessory.superview === slot.view {
      slot.view.bringSubviewToFront(accessory)
    }
    for composer in composers.values where composer.superview === slot.view {
      composer.bringOverlayToFront()
    }
    if overlayCutoutShadowView.superview === slot.view {
      slot.view.bringSubviewToFront(overlayCutoutShadowView)
    }
    if selectionBar.superview === slot.view {
      slot.view.bringSubviewToFront(selectionBar)
    }
  }

  func setOverlayCutouts(_ next: [OverlayCutout]) {
    guard next != overlayCutouts else {
      return
    }
    overlayCutouts = next
    applyOverlayCutouts()
  }

  private func applyOverlayCutouts() {
    let activeCutouts = model.blocked ? [] : overlayCutouts
    let hasCutouts = !activeCutouts.isEmpty
    let coordinateView: UIView = content?.webView ?? content?.view ?? contentHostSlot?.view ?? view

    for list in chatLists.values {
      list.setCutoutsActive(hasCutouts)
      applyCutoutMask(activeCutouts, in: coordinateView, to: list)
    }
    for page in mePages.values {
      page.setCutoutsActive(hasCutouts)
      applyCutoutMask(activeCutouts, in: coordinateView, to: page)
    }
    chatListSplitDivider.isUserInteractionEnabled = !hasCutouts
    applyCutoutMask(activeCutouts, in: coordinateView, to: chatListSplitDivider)
    for stream in messageStreams.values {
      stream.setCutoutsActive(hasCutouts)
      applyCutoutMask(activeCutouts, in: coordinateView, to: stream)
    }
    for composer in composers.values {
      composer.setCutoutsActive(hasCutouts)
      applyCutoutMask(activeCutouts, in: coordinateView, to: composer)
    }

    if hasCutouts, let slot = contentHostSlot ?? topSlot(in: selectedTabIndex) {
      if overlayCutoutShadowView.superview !== slot.view {
        overlayCutoutShadowView.frame = slot.view.bounds
        overlayCutoutShadowView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        slot.view.addSubview(overlayCutoutShadowView)
        restackOverlays(in: slot)
      } else {
        overlayCutoutShadowView.frame = slot.view.bounds
      }
      overlayCutoutShadowView.apply(activeCutouts, in: coordinateView)
    } else {
      overlayCutoutShadowView.isHidden = true
      overlayCutoutShadowView.removeFromSuperview()
    }
  }

  private func applyCutoutMask(
    _ cutouts: [OverlayCutout],
    in coordinateView: UIView,
    to overlay: UIView
  ) {
    guard !cutouts.isEmpty, overlay.superview != nil, !overlay.bounds.isEmpty else {
      overlay.layer.mask = nil
      return
    }
    let fullPath = UIBezierPath(rect: overlay.bounds)
    var hasIntersection = false
    for cutout in cutouts {
      let local = overlay.convert(cutout.rect, from: coordinateView)
      if local.intersects(overlay.bounds) {
        hasIntersection = true
        let radius = max(0, min(cutout.radius, min(local.width, local.height) / 2))
        fullPath.append(UIBezierPath(roundedRect: local, cornerRadius: radius))
      }
    }
    guard hasIntersection else {
      overlay.layer.mask = nil
      return
    }
    let mask = (overlay.layer.mask as? CAShapeLayer) ?? CAShapeLayer()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    mask.frame = overlay.bounds
    mask.fillRule = .evenOdd
    mask.path = fullPath.cgPath
    overlay.layer.mask = mask
    CATransaction.commit()
  }

  /// Matches the active theme's `--bg-base` so `UIScrollEdgeEffect` captures
  /// the page canvas rather than dark-mode `.systemBackground` (`#000000`).
  private var currentSurfaceBackgroundColor: UIColor {
    model.darkTheme
      ? UIColor(red: 26.0 / 255.0, green: 29.0 / 255.0, blue: 33.0 / 255.0, alpha: 1)
      : .systemBackground
  }

  private func applyChromeStyle() {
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

  private func hideBar(_ hidden: Bool, animated: Bool) {
    if #available(iOS 18.0, *) {
      if tabController.isTabBarHidden != hidden {
        tabController.setTabBarHidden(hidden, animated: animated)
      }
    } else if tabController.tabBar.isHidden != hidden {
      tabController.tabBar.isHidden = hidden
    }
  }

  private func updateTabBarVisibility() {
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
        "snapshot": currentSnapshot().toDictionary(),
      ])
    }

    updateTabBarVisibility()
    applyBars()
    pruneUnusedSlots()
    observeContentScroll()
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

  private func bindScrollForSlot(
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

  func invalidate() {
    let currentSession = model.session
    model.invalidateCurrentSession()
    resetUIState(forSession: currentSession, force: true)
    removeComposer(key: nil)
    removeMessageStream(key: nil)
    removeChatList(key: nil)
    removeMePage(key: nil)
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
    guard let owner = call.getString("session"), !model.isInvalidated(owner) else {
      return
    }
    pendingBadges = (owner, NativeNavigationModel.tabNames.prefix(3).map { call.getBool($0) == true })
    applyBadges()
  }

  private func applyBadges() {
    guard let pendingBadges, pendingBadges.session == model.session else {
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
    guard model.reset(session: expected) else {
      return
    }
    resetUIState(forSession: expected, force: false)
  }

  private func resetUIState(forSession _: String, force _: Bool) {
    pendingBadges = nil
    pendingPushBarSeed = nil
    overlayCutouts = []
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
      composer.setBlocked(model.blocked)
      composer.apply(state)
      restackOverlays(in: targetSlot)
    } else {
      composer.install(in: view, area: pageArea)
      composer.setBlocked(model.blocked)
      composer.setSteppedAside(selectionBar.state != nil)
      composer.apply(state)
    }
    if !overlayCutouts.isEmpty {
      applyOverlayCutouts()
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
      let anchorView =
        targetSlot.webSnapshotView ?? (contentHostSlot === targetSlot ? activeContentView : nil)
      stream.install(in: targetSlot.view, aboveView: anchorView)
      restackOverlays(in: targetSlot)
      if stream.bounds.width <= 0 {
        targetSlot.view.layoutIfNeeded()
      }
      if state.visible {
        stream.setTopClearance(topClearance(for: targetSlot))
      }
    }

    stream.setBlocked(model.blocked)
    stream.applyLayout(state)

    if state.visible {
      composers[state.key]?.publishMetrics()
      if state.frame == nil {
        observeContentScroll()
      }
    }
    if !overlayCutouts.isEmpty {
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

  func applyChatList(_ state: ChatListState) {
    let list = chatLists[state.key] ?? makeChatList(key: state.key)
    chatLists[state.key] = list

    let targetSlot = slotForOverlayKey(state.key)
    if let targetSlot {
      let bounds = slotContainerBounds(for: selectedTabIndex)
      if targetSlot.view.bounds.width <= 0 && bounds.width > 0 && bounds.height > 0 {
        targetSlot.view.frame = bounds
      }
      let anchorView =
        targetSlot.webSnapshotView ?? (contentHostSlot === targetSlot ? activeContentView : nil)
      list.install(in: targetSlot.view, aboveView: anchorView)
      list.setTopClearance(topClearance(for: targetSlot))
      list.setBottomClearance(bottomClearance(for: targetSlot))
    }

    list.setBlocked(model.blocked)
    list.apply(state)
    if let targetSlot {
      syncSplitDivider(in: targetSlot)
      restackOverlays(in: targetSlot)
    } else {
      syncSplitDividerVisibility()
    }
    if state.dock == nil {
      observeContentScroll()
    } else if let dock = state.dock, dock.visible, abs(list.liveDockWidth - CGFloat(dock.width)) > 0.5,
      activeSplitDrag == nil
    {
      publishNativeSidebarReserved(width: list.liveDockWidth, gap: CGFloat(dock.gap))
    }
    if !overlayCutouts.isEmpty {
      applyOverlayCutouts()
    }
  }

  private func syncSplitDivider(in slot: PageSlotController) {
    if let list = chatLists.values.first(where: { $0.superview === slot.view && $0.isDocked }),
      let dock = list.layoutDock
    {
      chatListSplitDivider.install(in: slot.view, trailingOf: list, dock: dock)
      chatListSplitDivider.isHidden = list.isHidden
    } else if chatListSplitDivider.superview === slot.view {
      endSplitDividerDrag(cancelled: true)
      chatListSplitDivider.remove()
    }
  }

  private func syncSplitDividerVisibility() {
    if let list = chatLists.values.first(where: { $0.isDocked && $0.superview != nil }) {
      chatListSplitDivider.isHidden = list.isHidden
      if list.isHidden && activeSplitDrag != nil {
        endSplitDividerDrag(cancelled: true)
      }
    } else {
      chatListSplitDivider.isHidden = true
    }
  }

  private func publishNativeSidebarReserved(width: CGFloat, gap: CGFloat) {
    let reservedPx = Int(round(width + gap))
    let widthPx = Int(round(width))
    content?.webView?.evaluateJavaScript(
      "window.__silverhandSetNativeSidebarReserved?.(\(reservedPx), \(widthPx));",
      completionHandler: nil
    )
  }

  func beginSplitDividerDrag() {
    guard activeSplitDrag == nil,
      let list = chatLists.values.first(where: { $0.isDocked && !$0.isHidden }),
      let dock = list.layoutDock,
      let host = list.superview
    else {
      return
    }
    let startWidth = list.liveDockWidth
    let maxAllowed = list.maxAllowedDockWidth(for: dock, in: host)
    let listMaxX =
      list.frame.width > 0
      ? list.frame.maxX
      : (host.safeAreaInsets.left + CGFloat(dock.leading) + startWidth)
    let oldDetailLeading = listMaxX + CGFloat(dock.gap)

    var capturedStreams: [MessageStreamView] = []
    for stream in messageStreams.values
    where stream.superview === host && !stream.isHidden && stream.layoutFrame != nil {
      if let left = stream.currentFrameLeft, abs(left - oldDetailLeading) <= 8 {
        stream.beginLeadingEdgeDrag()
        capturedStreams.append(stream)
      }
    }
    var capturedComposers: [ComposerView] = []
    for composer in composers.values
    where composer.superview === host && !composer.isHidden && composer.state?.frame != nil {
      if let left = composer.currentFrameLeft, abs(left - oldDetailLeading) <= 8 {
        composer.beginLeadingEdgeDrag()
        capturedComposers.append(composer)
      }
    }
    splitBoundaryFeedback.prepare()
    activeSplitDrag = ActiveSplitDrag(
      list: list,
      dock: dock,
      startWidth: startWidth,
      maxAllowed: maxAllowed,
      hitBound: 0,
      streams: capturedStreams,
      composers: capturedComposers
    )
  }

  func updateSplitDividerDrag(translationX: CGFloat) {
    guard var drag = activeSplitDrag, let host = drag.list.superview else {
      return
    }
    let minW = CGFloat(drag.dock.minWidth)
    let raw = drag.startWidth + translationX
    let nextWidth = drag.list.setLiveDockWidth(raw)
    let boundState = raw <= minW ? -1 : (raw >= drag.maxAllowed ? 1 : 0)
    if boundState != 0 && boundState != drag.hitBound {
      splitBoundaryFeedback.impactOccurred(intensity: 0.45)
    }
    drag.hitBound = boundState
    activeSplitDrag = drag

    let delta = nextWidth - drag.startWidth
    for stream in drag.streams {
      stream.applyLeadingEdgeDrag(delta: delta)
    }
    for composer in drag.composers {
      composer.applyLeadingEdgeDrag(delta: delta)
    }
    host.layoutIfNeeded()
    publishNativeSidebarReserved(width: nextWidth, gap: CGFloat(drag.dock.gap))
  }

  func endSplitDividerDrag(cancelled: Bool) {
    guard let drag = activeSplitDrag else {
      return
    }
    activeSplitDrag = nil
    let finalWidth: CGFloat
    if cancelled {
      finalWidth = drag.list.setLiveDockWidth(drag.startWidth)
      for stream in drag.streams {
        stream.applyLeadingEdgeDrag(delta: 0)
      }
      for composer in drag.composers {
        composer.applyLeadingEdgeDrag(delta: 0)
      }
      drag.list.superview?.layoutIfNeeded()
      publishNativeSidebarReserved(width: finalWidth, gap: CGFloat(drag.dock.gap))
    } else {
      finalWidth = drag.list.liveDockWidth
    }
    for stream in drag.streams {
      stream.endLeadingEdgeDrag()
    }
    for composer in drag.composers {
      composer.endLeadingEdgeDrag()
    }
    if !cancelled {
      onChatListEvent?([
        "kind": "resize",
        "key": drag.list.key,
        "width": Int(round(finalWidth)),
      ])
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

  /// Frame-0 header seed for static pushed routes so titles appear immediately
  /// during the native push transition before web mounts and syncs `pageBar`.
  private static func staticPushBarSeed(forUrl url: String) -> PageBarState? {
    let withoutFragment =
      url.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first
      ?? Substring(url)
    let parts = withoutFragment.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
    let path = String(parts[0])
    let queryNames: Set<String>
    if parts.count > 1 {
      queryNames = Set(
        parts[1].split(separator: "&").compactMap { pair in
          pair.split(separator: "=", maxSplits: 1).first.map(String.init)
        }
      )
    } else {
      queryNames = []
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
      title = queryNames.contains("computer") ? nil : NativeCopy.computers
    case "/settings":
      title = queryNames.contains("settingsSection") ? nil : NativeCopy.settings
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

  func removeChatList(key: String?) {
    for (candidate, list) in chatLists where key == nil || candidate == key {
      if activeSplitDrag?.list === list {
        endSplitDividerDrag(cancelled: true)
      }
      list.remove()
      chatLists[candidate] = nil
    }
    if !chatLists.values.contains(where: { $0.isDocked }) {
      chatListSplitDivider.remove()
    }
    pruneUnusedSlots()
  }

  func applyMePage(_ state: MePageState) {
    let page = mePages[state.key] ?? makeMePage(key: state.key)
    mePages[state.key] = page

    if let targetSlot = slotForOverlayKey(state.key) {
      let bounds = slotContainerBounds(for: selectedTabIndex)
      if targetSlot.view.bounds.width <= 0 && bounds.width > 0 && bounds.height > 0 {
        targetSlot.view.frame = bounds
      }
      let anchorView =
        targetSlot.webSnapshotView ?? (contentHostSlot === targetSlot ? activeContentView : nil)
      page.install(in: targetSlot.view, aboveView: anchorView)
      page.setTopClearance(topClearance(for: targetSlot))
      page.setBottomClearance(bottomClearance(for: targetSlot))
      restackOverlays(in: targetSlot)
    }

    page.setBlocked(model.blocked)
    page.apply(state)
    observeContentScroll()
    if !overlayCutouts.isEmpty {
      applyOverlayCutouts()
    }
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
      selectionBar.isHidden = model.blocked
      selectionBar.apply(state)
      restackOverlays(in: targetSlot)
    } else {
      selectionBar.install(in: view, area: pageArea)
      selectionBar.isHidden = model.blocked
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
      selectedTabIndex = model.activeTab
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
