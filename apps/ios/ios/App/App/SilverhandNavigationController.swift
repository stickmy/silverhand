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

// Shared navigation authority stays in the web store; UIKit projects each Tab's
// compact history onto a real `UINavigationController` stack of
// `PageSlotController` instances so push, pop, interactive left-edge back,
// `UINavigationBar` item morphing, and `hidesBottomBarWhenPushed` horizontal
// Tab Bar motion run natively on CoreAnimation.
//
// In regular width (iPad or unfolded iPhone Duo), the active Tab's
// `UINavigationController` projects `[activeSlot]` hosting the multi-pane
// canvas while preserving deeper `PageSlotController` instances across folds.
@MainActor
final class SilverhandNavigationController:
  UITabBarController,
  UITabBarControllerDelegate,
  UINavigationControllerDelegate,
  UIGestureRecognizerDelegate
{
  private static let pushStageCeilingSeconds: TimeInterval = 0.14
  private static let snapshotHandoffDelaySeconds: TimeInterval = 0.22
  private static let snapshotHandoffFadeSeconds: TimeInterval = 0.10
  private static let nativePopSnapshotFallbackSeconds: TimeInterval = 0.50

  private struct StagedPush {
    let tabIndex: Int
    let desiredIds: [String]
    let targetSlot: PageSlotController
    let workItem: DispatchWorkItem
  }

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
  private var pendingTransitionBarRefreshSlots = Set<ObjectIdentifier>()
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
  private var stagedPush: StagedPush?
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
      let placeholder = UIView()
      placeholder.backgroundColor = .systemBackground
      self.standaloneContentView = placeholder
    }
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  var currentContentHostSlot: PageSlotController? {
    contentHostSlot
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
    pageBar.onEvent = { [weak self] event in
      self?.onPageBarEvent?(event)
    }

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
    viewControllers = glyphs.enumerated().map { index, glyph in
      let rootSlot = bootstrapSlots[index]
      let stack = SlotNavigationController(rootViewController: rootSlot)
      stack.delegate = self
      stack.onDidLayout = { [weak self] laidOutStack in
        guard let self, laidOutStack === self.selectedViewController else {
          return
        }
        let slots = (laidOutStack.viewControllers as? [PageSlotController]) ?? []
        for slot in slots {
          self.layoutAccessory(in: slot, stack: laidOutStack)
        }
        self.publishBarMetrics(in: laidOutStack)
      }
      stack.setNavigationBarHidden(true, animated: false)
      stack.navigationBar.prefersLargeTitles = true
      stack.interactivePopGestureRecognizer?.isEnabled = false
      if #available(iOS 26.0, *) {
        stack.interactiveContentPopGestureRecognizer?.isEnabled = false
      }
      stack.tabBarItem = UITabBarItem(
        title: labels[index],
        image: UIImage(named: "Navigation" + glyph),
        selectedImage: UIImage(named: "Navigation" + glyph + "Selected")
      )
      stack.tabBarItem.tag = index
      return stack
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
    slot.pageBar.onEvent = { [weak self] event in
      self?.onPageBarEvent?(event)
    }
    slot.onDidLayout = { [weak self] laidOutSlot in
      guard let self, let stack = laidOutSlot.navigationController else {
        return
      }
      self.layoutAccessory(in: laidOutSlot, stack: stack)
    }
    return slot
  }

  func navigationStack(at index: Int) -> UINavigationController? {
    guard let controllers = viewControllers, index >= 0, index < controllers.count else {
      return nil
    }
    return controllers[index] as? UINavigationController
  }

  func topSlot(in index: Int) -> PageSlotController? {
    if let staged = stagedPush, staged.tabIndex == index {
      return staged.targetSlot
    }
    return navigationStack(at: index)?.topViewController as? PageSlotController
  }

  func slot(forPageId pageId: String, preferredTab: Int? = nil) -> PageSlotController {
    let fallbackTab = preferredTab ?? selectedIndex
    if pageId.isEmpty {
      let clamped = min(max(fallbackTab, 0), max(0, bootstrapSlots.count - 1))
      return bootstrapSlots[clamped]
    }
    for tabIndex in 0..<tabSlots.count {
      if let existing = tabSlots[tabIndex][pageId] {
        if let preferredTab, preferredTab != tabIndex,
          existing.navigationController == nil
        {
          tabSlots[tabIndex][pageId] = nil
          tabSlots[preferredTab][pageId] = existing
        }
        return existing
      }
    }
    let targetTab = min(max(fallbackTab, 0), tabSlots.count - 1)
    let created = makeSlot(pageId: pageId)
    let initialBounds = navigationViewBounds(for: targetTab)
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
      return topSlot(in: selectedIndex)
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
      return slot(forPageId: pageId, preferredTab: selectedIndex)
    }
    return topSlot(in: selectedIndex)
  }

  private func navigationViewBounds(for tabIndex: Int) -> CGRect {
    if let stack = navigationStack(at: tabIndex), stack.view.bounds.width > 0 {
      return stack.view.bounds
    }
    return view.bounds
  }

  private func pruneUnusedSlots() {
    for tabIndex in 0..<tabSlots.count {
      let activeControllers = Set(
        (navigationStack(at: tabIndex)?.viewControllers ?? []).map(ObjectIdentifier.init)
      )
      let stackedIds = Set(tabStackIds[tabIndex])
      for (pageId, candidate) in tabSlots[tabIndex] {
        if pageId == activePageId {
          continue
        }
        if stackedIds.contains(pageId) {
          continue
        }
        if activeControllers.contains(ObjectIdentifier(candidate)) {
          continue
        }
        if stagedPush?.targetSlot === candidate {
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
  override var childForPreferredVerticalBarBehavior: UIViewController? { nil }

  private var darkTheme = false
  private var appliedStyle: (shell: Bool, bars: Bool)?

  override var childForStatusBarStyle: UIViewController? { nil }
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
        updateTabBarVisibility()
      }
    }
    applyBars()
    trackPageArea()
    for composer in composers.values {
      composer.publishMetrics()
    }
  }

  private func trackPageArea() {
    guard let sides = pageAreaSides, let pageView = topSlot(in: selectedIndex)?.view else {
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
    var updatedSlot: PageSlotController?
    if let pageKey, !pageKey.isEmpty {
      let targetSlot = slot(forPageId: pageKey, preferredTab: selectedIndex)
      targetSlot.pageBar.state = state
      targetSlot.hasSyncedPageBar = true
      updatedSlot = targetSlot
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
    if let updatedSlot,
      let stack = selectedViewController as? UINavigationController,
      let coordinator = stack.transitionCoordinator,
      stack.viewControllers.contains(where: { $0 === updatedSlot })
    {
      schedulePostTransitionBarRefresh(
        for: updatedSlot,
        on: stack,
        coordinator: coordinator
      )
    }
    checkStagedPushReadiness()
    observeContentScroll()
  }

  func applyBars() {
    guard let stack = selectedViewController as? UINavigationController else {
      return
    }
    let stackSlots = (stack.viewControllers as? [PageSlotController]) ?? []
    for (index, slot) in stackSlots.enumerated() {
      applySlotBars(slot, stackIndex: index, in: stack)
    }
    if let staged = stagedPush,
      staged.tabIndex == selectedIndex,
      !stackSlots.contains(where: { $0 === staged.targetSlot })
    {
      applySlotBars(staged.targetSlot, stackIndex: stackSlots.count, in: stack)
    }

    applyChromeStyle()

    let visibleTopSlot = (stack.topViewController as? PageSlotController) ?? stackSlots.last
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
    if stack.isNavigationBarHidden != hideNavigationBar {
      if let coordinator = stack.transitionCoordinator {
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
          self?.applyBars()
        }
      } else {
        stack.setNavigationBarHidden(hideNavigationBar, animated: false)
      }
    }
    if stack.transitionCoordinator == nil && !stack.isNavigationBarHidden {
      stack.navigationBar.layoutIfNeeded()
    }
    updateInteractivePopState(in: stack)
    publishBarMetrics(in: stack)
  }

  private func applySlotBars(
    _ slot: PageSlotController,
    stackIndex: Int,
    in stack: UINavigationController
  ) {
    let item = slot.navigationItem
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
      placeAccessory(bar.accessory, hasPageBar: true, in: slot, stack: stack)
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
    in slot: PageSlotController,
    stack: UINavigationController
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
    layoutAccessory(in: slot, stack: stack)
  }

  private func layoutAccessory(in slot: PageSlotController, stack: UINavigationController) {
    let accessory = slot.activePageBar(fallback: pageBar).accessory
    guard accessory.superview === slot.view, accessory.height > 0 else {
      return
    }
    let top = navigationBarBottom(in: stack)
    let sides = slot.view.safeAreaInsets
    let width = max(0, slot.view.bounds.width - sides.left - sides.right)
    accessory.frame = CGRect(
      x: sides.left,
      y: top,
      width: width,
      height: accessory.height
    )
  }

  private func navigationBarBottom(in stack: UINavigationController) -> CGFloat {
    if verticalBarEdge != nil && titlebar.state != nil {
      return view.safeAreaInsets.top + 10
    }
    if verticalBarEdge != nil {
      return verticalBarTop + PageAccessory.titleHeight
    }
    if !stack.isNavigationBarHidden && stack.navigationBar.frame.maxY > 0 {
      navigationBarHeight = stack.navigationBar.frame.height
      return stack.navigationBar.frame.maxY
    }
    return view.safeAreaInsets.top + navigationBarHeight
  }

  private func topClearance(
    for slot: PageSlotController,
    in stack: UINavigationController
  ) -> CGFloat {
    let base = navigationBarBottom(in: stack)
    return base + slot.activeAccessoryHeight(fallback: pageBar)
  }

  private func publishBarMetrics(in stack: UINavigationController) {
    let bottom = navigationBarBottom(in: stack)
    lastPublishedBarBottom = bottom
    content?.publishBarMetrics(
      bottom: bottom,
      tabs: PageAccessory.tabsHeight,
      vertical: verticalBarEdge != nil
    )

    let activeSlot = topSlot(in: selectedIndex)
    if let activeSlot {
      barsBottom = topClearance(for: activeSlot, in: stack)
    } else {
      barsBottom = bottom
    }
    toast.setTop(barsBottom)

    for (key, composer) in composers {
      if let ownerSlot = ownerSlot(forOverlayView: composer, key: key) {
        let ownerStack = ownerSlot.navigationController ?? stack
        composer.topLimit = topClearance(for: ownerSlot, in: ownerStack)
      } else {
        composer.topLimit = barsBottom
      }
    }
    for (key, stream) in messageStreams where !stream.isHidden {
      if let ownerSlot = ownerSlot(forOverlayView: stream, key: key) {
        let ownerStack = ownerSlot.navigationController ?? stack
        stream.setTopClearance(topClearance(for: ownerSlot, in: ownerStack))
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
    return topSlot(in: selectedIndex)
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
    for case let other as UINavigationController in viewControllers ?? [] {
      other.navigationBar.overrideUserInterfaceStyle = dark ? .dark : .unspecified
    }
    setNeedsStatusBarAppearanceUpdate()
  }

  private func hideBar(_ hidden: Bool, animated: Bool) {
    if #available(iOS 18.0, *) {
      if isTabBarHidden != hidden {
        setTabBarHidden(hidden, animated: animated)
      }
    } else if tabBar.isHidden != hidden {
      tabBar.isHidden = hidden
    }
  }

  private func updateTabBarVisibility(animated: Bool = false) {
    let canAnimate =
      animated
      && view.window != nil
      && !UIAccessibility.isReduceMotionEnabled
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
    if let stack = selectedViewController as? UINavigationController,
      let topSlot = (stack.topViewController as? PageSlotController)
        ?? (stack.viewControllers.last as? PageSlotController),
      topSlot.hasRecordedTabBarVisibility
    {
      hideBar(!topSlot.showsTabBar, animated: canAnimate)
      return
    }
    hideBar(!visible, animated: canAnimate)
  }

  private func updateInteractivePopState(in stack: UINavigationController) {
    if #available(iOS 26.0, *) {
      stack.interactiveContentPopGestureRecognizer?.isEnabled = false
    }
    guard let popGesture = stack.interactivePopGestureRecognizer else {
      return
    }
    // UIKit pops the top view controller from `stack.viewControllers` on the
    // first frame of an interactive left-edge swipe (`viewControllers.count`
    // drops from 2 to 1 while `transitionCoordinator.isInteractive` is true).
    // Disabling `popGesture` while the interactive gesture is active forces
    // UIKit to cancel the swipe immediately.
    let isGestureActive =
      popGesture.state == .began
      || popGesture.state == .changed
    let isInteractiveTransition = stack.transitionCoordinator?.isInteractive == true
    if isGestureActive || isInteractiveTransition {
      return
    }
    let canSystemPop =
      compactLayout
      && verticalBarEdge == nil
      && !blocked
      && !leaveGuarded
      && stack.viewControllers.count > 1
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

    let targetTab = names.firstIndex(of: input.tab) ?? selectedIndex
    if selectedIndex != targetTab {
      cancelStagedPush()
      selectedIndex = targetTab
    }
    syncedTab = selectedIndex

    reconcileStack(
      forTab: targetTab,
      previousTab: previousTab,
      pageId: input.page,
      stackIds: input.stack,
      showsTabBar: input.visible
    )

    updateTabBarVisibility()
    applyBars()
    view.layoutIfNeeded()
    pruneUnusedSlots()
    observeContentScroll()
    return verticalBarEdge == nil ? max(tabBar.frame.height, tabBar.bounds.height) : 0
  }

  private func reconcileStack(
    forTab tabIndex: Int,
    previousTab: Int,
    pageId: String,
    stackIds: [String],
    showsTabBar: Bool
  ) {
    guard let stack = navigationStack(at: tabIndex) else {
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
        if id == pageId {
          resolved.showsTabBar = showsTabBar
          resolved.hasRecordedTabBarVisibility = true
        } else if index == 0 && !resolved.hasRecordedTabBarVisibility {
          resolved.showsTabBar = true
          resolved.hasRecordedTabBarVisibility = true
        }
        return resolved
      }
    }

    let desiredSlots: [PageSlotController]
    if compactLayout {
      desiredSlots = fullStackSlots
    } else {
      let activeSlot = fullStackSlots.last ?? bootstrapSlots[tabIndex]
      desiredSlots = [activeSlot]
    }

    // Never set `hidesBottomBarWhenPushed = true`: in iOS 26/27 UIKit,
    // `UINavigationController`'s legacy bottom-bar hide transition container
    // suppresses `UIScrollEdgeEffect` (`topEdgeEffect` behind `UINavigationBar`)
    // until ~110ms after push completion (~0.49s total). Driving visibility via
    // `UITabBarController.setTabBarHidden(_:animated:)` keeps top scroll-edge
    // Liquid Glass blur active from the first frame of the push slide.
    for candidate in desiredSlots {
      candidate.hidesBottomBarWhenPushed = false
    }

    if let staged = stagedPush {
      if staged.tabIndex == tabIndex && staged.desiredIds == normalizedIds && compactLayout {
        checkStagedPushReadiness()
        return
      }
      cancelStagedPush()
    }

    let isSelectedTab = tabIndex == selectedIndex
    let currentSlots = (stack.viewControllers as? [PageSlotController]) ?? []
    if currentSlots.count == desiredSlots.count && zip(currentSlots, desiredSlots).allSatisfy({ $0 === $1 }) {
      recordCommittedStack(in: stack, tabIndex: tabIndex)
      if isSelectedTab, let top = desiredSlots.last {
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

    if let coordinator = stack.transitionCoordinator {
      if isSelectedTab {
        scheduleDeferredReconcile(
          forTab: tabIndex,
          on: stack,
          coordinator: coordinator
        )
      }
      return
    }

    let canAnimateWithinTab =
      compactLayout
      && isSelectedTab
      && tabIndex == previousTab
      && view.window != nil
      && !UIAccessibility.isReduceMotionEnabled

    // Single-step push (`[P0, ...] -> [P0, ..., Pn]`).
    let isSinglePush =
      desiredSlots.count == currentSlots.count + 1
      && zip(currentSlots, desiredSlots.dropLast()).allSatisfy({ $0 === $1 })
    if canAnimateWithinTab, isSinglePush, let outgoing = currentSlots.last, let incoming = desiredSlots.last {
      if contentHostSlot === outgoing && !hasVisibleScreenStream(in: outgoing) {
        if outgoing.hasPendingSnapshotHandoff {
          outgoing.cancelSnapshotCleanup()
        } else {
          outgoing.captureWebSnapshot(from: activeContentView)
        }
        restackOverlays(in: outgoing)
      }
      incoming.clearWebSnapshot()
      let bounds = navigationViewBounds(for: tabIndex)
      if bounds.width > 0 && bounds.height > 0 {
        incoming.view.frame = bounds
      }
      applySlotBars(incoming, stackIndex: desiredSlots.count - 1, in: stack)
      incoming.view.layoutIfNeeded()

      if isSlotReadyForPush(incoming) {
        performPush(incoming, tabIndex: tabIndex, on: stack)
      } else {
        stagePush(
          incoming,
          tabIndex: tabIndex,
          desiredIds: normalizedIds,
          on: stack
        )
      }
      return
    }

    // Programmatic single/multi-step pop to an ancestor on the stack.
    let isAncestorPop =
      !desiredSlots.isEmpty
      && desiredSlots.count < currentSlots.count
      && zip(currentSlots.prefix(desiredSlots.count), desiredSlots).allSatisfy({ $0 === $1 })
    if canAnimateWithinTab, isAncestorPop, let leaving = currentSlots.last, let landing = desiredSlots.last {
      if contentHostSlot === leaving && !hasVisibleScreenStream(in: leaving) {
        leaving.captureWebSnapshot(from: activeContentView)
      }
      attachContent(to: landing)
      landing.clearWebSnapshot(
        afterDelay: Self.snapshotHandoffDelaySeconds,
        fadeDuration: Self.snapshotHandoffFadeSeconds
      )
      isReconcilingStack = true
      stack.popToViewController(landing, animated: true)
      recordCommittedStack(in: stack, tabIndex: tabIndex)
      isReconcilingStack = false
      updateTabBarVisibility(animated: true)
      return
    }

    for (index, candidate) in desiredSlots.enumerated() {
      applySlotBars(candidate, stackIndex: index, in: stack)
    }

    // Non-animated reconciliation (initial mount, Tab restore, root replace,
    // multi-push jump, or Duo compact <-> regular projection).
    if let currentHost = contentHostSlot,
      currentHost !== desiredSlots.last,
      fullStackSlots.contains(where: { $0 === currentHost }),
      !hasVisibleScreenStream(in: currentHost)
    {
      currentHost.captureWebSnapshot(from: activeContentView)
    }
    if isSelectedTab, let targetHost = desiredSlots.last {
      targetHost.clearWebSnapshot()
      attachContent(to: targetHost)
    }
    isReconcilingStack = true
    UIView.performWithoutAnimation {
      stack.setViewControllers(desiredSlots, animated: false)
    }
    recordCommittedStack(in: stack, tabIndex: tabIndex)
    isReconcilingStack = false
  }

  private func isSlotReadyForPush(_ slot: PageSlotController) -> Bool {
    let hasBarReady =
      slot.hasSyncedPageBar
      || slot.effectiveBarState(fallback: pageBar.state) != nil
    guard hasBarReady else {
      return false
    }
    let pendingStream = messageStreams.values.contains { stream in
      stream.superview === slot.view
        && stream.layoutFrame == nil
        && stream.streamVisible
        && stream.hasTheme
        && !stream.store.order.isEmpty
        && !stream.hasCommittedRows
    }
    return !pendingStream
  }

  private func recordCommittedStack(in stack: UINavigationController, tabIndex: Int) {
    guard tabIndex >= 0, tabIndex < committedStackIds.count else {
      return
    }
    committedStackIds[tabIndex] = stack.viewControllers.compactMap { controller -> String? in
      guard let slot = controller as? PageSlotController, !slot.pageId.isEmpty else {
        return nil
      }
      return slot.pageId
    }
  }

  private func scheduleDeferredReconcile(
    forTab tabIndex: Int,
    on stack: UINavigationController,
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
      guard tabIndex == self.selectedIndex else {
        return
      }
      let desiredIds = self.tabStackIds[tabIndex]
      let targetPage = desiredIds.last ?? self.activePageId
      self.reconcileStack(
        forTab: tabIndex,
        previousTab: self.selectedIndex,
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

  private func schedulePostTransitionBarRefresh(
    for slot: PageSlotController,
    on stack: UINavigationController,
    coordinator: UIViewControllerTransitionCoordinator
  ) {
    let identifier = ObjectIdentifier(slot)
    guard !pendingTransitionBarRefreshSlots.contains(identifier) else {
      return
    }
    pendingTransitionBarRefreshSlots.insert(identifier)
    coordinator.animate(alongsideTransition: nil) { [weak self, weak slot, weak stack] context in
      guard let self else {
        return
      }
      self.pendingTransitionBarRefreshSlots.remove(identifier)
      guard !context.isCancelled,
        let slot,
        let stack,
        stack === self.selectedViewController
      else {
        return
      }
      self.applyBars()
      stack.navigationBar.setNeedsLayout()
      stack.navigationBar.layoutIfNeeded()
      self.publishBarMetrics(in: stack)
    }
  }

  private func stagePush(
    _ targetSlot: PageSlotController,
    tabIndex: Int,
    desiredIds: [String],
    on stack: UINavigationController
  ) {
    cancelStagedPush()
    let item = DispatchWorkItem { [weak self] in
      guard let self, let staged = self.stagedPush, staged.targetSlot === targetSlot else {
        return
      }
      self.stagedPush = nil
      guard staged.tabIndex == self.selectedIndex,
        let currentStack = self.navigationStack(at: staged.tabIndex)
      else {
        return
      }
      self.performPush(targetSlot, tabIndex: staged.tabIndex, on: currentStack)
    }
    stagedPush = StagedPush(
      tabIndex: tabIndex,
      desiredIds: desiredIds,
      targetSlot: targetSlot,
      workItem: item
    )
    DispatchQueue.main.asyncAfter(
      deadline: .now() + Self.pushStageCeilingSeconds,
      execute: item
    )
  }

  private func checkStagedPushReadiness() {
    guard let staged = stagedPush else {
      return
    }
    guard staged.tabIndex == selectedIndex else {
      cancelStagedPush()
      return
    }
    guard isSlotReadyForPush(staged.targetSlot) else {
      return
    }
    staged.workItem.cancel()
    stagedPush = nil
    guard let stack = navigationStack(at: staged.tabIndex) else {
      return
    }
    performPush(staged.targetSlot, tabIndex: staged.tabIndex, on: stack)
  }

  private func cancelStagedPush() {
    stagedPush?.workItem.cancel()
    stagedPush = nil
  }

  private func performPush(
    _ slot: PageSlotController,
    tabIndex: Int,
    on stack: UINavigationController
  ) {
    guard !stack.viewControllers.contains(where: { $0 === slot }) else {
      return
    }
    if let coordinator = stack.transitionCoordinator {
      scheduleDeferredReconcile(
        forTab: tabIndex,
        on: stack,
        coordinator: coordinator
      )
      return
    }
    if tabIndex == selectedIndex {
      attachContent(to: slot)
    }
    applySlotBars(slot, stackIndex: stack.viewControllers.count, in: stack)
    slot.view.layoutIfNeeded()
    if #available(iOS 26.0, *), tabIndex == selectedIndex {
      let slotShowsTabBar: Bool
      if compactLayout && verticalBarEdge == nil {
        slotShowsTabBar = slot.hasRecordedTabBarVisibility ? slot.showsTabBar : false
      } else {
        slotShowsTabBar = visible
      }
      bindContentScroll(for: slot, currentTabBarVisible: slotShowsTabBar && !blocked)
    }
    isReconcilingStack = true
    stack.pushViewController(slot, animated: true)
    recordCommittedStack(in: stack, tabIndex: tabIndex)
    isReconcilingStack = false
    updateTabBarVisibility(animated: true)
    applyBars()
    observeContentScroll()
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
    guard navigationController === selectedViewController,
      let targetSlot = viewController as? PageSlotController
    else {
      return
    }
    if let coordinator = navigationController.transitionCoordinator {
      if coordinator.isInteractive {
        coordinator.notifyWhenInteractionChanges { [weak self] context in
          if !context.isCancelled {
            self?.updateTabBarVisibility(animated: true)
          }
        }
        coordinator.animate(alongsideTransition: nil) { [weak self] context in
          self?.updateTabBarVisibility(animated: !context.isCancelled)
        }
      } else if targetSlot.hasRecordedTabBarVisibility {
        updateTabBarVisibility(animated: animated)
      }
    }
  }

  func navigationController(
    _ navigationController: UINavigationController,
    didShow viewController: UIViewController,
    animated: Bool
  ) {
    guard navigationController === selectedViewController,
      let landedSlot = viewController as? PageSlotController
    else {
      return
    }
    guard stagedPush == nil else {
      return
    }

    attachContent(to: landedSlot)

    let currentIds = navigationController.viewControllers.compactMap { controller -> String? in
      guard let slot = controller as? PageSlotController, !slot.pageId.isEmpty else {
        return nil
      }
      return slot.pageId
    }
    let committedIds = committedStackIds[selectedIndex]
    let isNativePop =
      !currentIds.isEmpty
      && currentIds.count < committedIds.count
      && Array(committedIds.prefix(currentIds.count)) == currentIds

    if landedSlot.webSnapshotView != nil {
      // On a native pop, keep `webSnapshotView` covering the reattached WebView
      // until JS commits `popTo`, echoes `syncNavigation`, and WebKit finishes
      // committing its reparented layer tree (~60-150ms), avoiding a post-pop
      // blank flash while allowing touches straight through (`isUserInteractionEnabled == false`).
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
      committedStackIds[selectedIndex] = currentIds
      activePageId = landedSlot.pageId
      tabStackIds[selectedIndex] = currentIds
      if !session.isEmpty {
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

  // MARK: - Duo Vertical Bar & Scroll Edge Observation

  var verticalBarEdge: NSDirectionalRectEdge? {
    traitCollection.tabBarEdge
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
    let currentTabBarVisible: Bool
    if let stack = selectedViewController as? UINavigationController,
      let top = stack.topViewController as? PageSlotController,
      compactLayout && verticalBarEdge == nil && top.hasRecordedTabBarVisibility
    {
      currentTabBarVisible = top.showsTabBar && !blocked
    } else {
      currentTabBarVisible = visible && !blocked
    }
    tabBarMinimizeBehavior = currentTabBarVisible ? .onScrollDown : .never

    let host = topSlot(in: selectedIndex)
    if let host {
      bindContentScroll(for: host, currentTabBarVisible: currentTabBarVisible)
    }
    for delay in [0.05, 0.6] {
      DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
        guard let self,
          let host,
          host === self.topSlot(in: self.selectedIndex)
        else {
          return
        }
        self.bindContentScroll(for: host, currentTabBarVisible: currentTabBarVisible)
      }
    }
  }

  @available(iOS 26.0, *)
  private func bindContentScroll(
    for host: PageSlotController,
    currentTabBarVisible: Bool
  ) {
    let root = content?.webView?.scrollView
    let activeStream = messageStreams.values.first { stream in
      stream.superview === host.view
        && stream.layoutFrame == nil
        && stream.streamVisible
        && !stream.isHidden
    }
    let scroller: UIScrollView? = activeStream?.collectionView ?? root.flatMap(mainScroller(in:))
    host.setContentScrollView(currentTabBarVisible ? scroller : nil, for: .bottom)

    let slotBarState = host.effectiveBarState(fallback: pageBar.state)
    let hasPageBar = titlebar.state == nil && slotBarState != nil
    let clearTopEdge =
      titlebar.state != nil
      || slotBarState.map { $0.backdrop || ($0.largeTitle && $0.back == nil) } ?? false
    host.setContentScrollView(hasPageBar ? scroller : nil, for: .top)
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
    for (stack, title) in zip(viewControllers ?? [], NativeCopy.tabTitles) {
      stack.tabBarItem.title = title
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
    guard let item = viewControllers?[index].tabBarItem else {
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
    cancelStagedPush()
    session = ""
    pendingBadges = nil
    pageBar.state = nil
    for index in 0..<bootstrapSlots.count {
      bootstrapSlots[index].pageBar.state = nil
      bootstrapSlots[index].showsTabBar = false
      bootstrapSlots[index].hasRecordedTabBarVisibility = false
      bootstrapSlots[index].hasSyncedPageBar = false
      bootstrapSlots[index].clearWebSnapshot()
      if let stack = navigationStack(at: index) {
        isReconcilingStack = true
        UIView.performWithoutAnimation {
          stack.setViewControllers([bootstrapSlots[index]], animated: false)
        }
        isReconcilingStack = false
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
    pendingTransitionBarRefreshSlots.removeAll()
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
    if let targetSlot = slotForOverlayKey(state.key) {
      composer.install(in: targetSlot.view, area: targetSlot.view.safeAreaLayoutGuide)
      if let stack = targetSlot.navigationController ?? (selectedViewController as? UINavigationController) {
        composer.topLimit = topClearance(for: targetSlot, in: stack)
      }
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
      let bounds = navigationViewBounds(for: selectedIndex)
      if targetSlot.view.bounds.width <= 0 && bounds.width > 0 && bounds.height > 0 {
        targetSlot.view.frame = bounds
      }
      let anchorView = targetSlot.webSnapshotView ?? (contentHostSlot === targetSlot ? activeContentView : nil)
      stream.install(in: targetSlot.view, aboveView: anchorView)
      restackOverlays(in: targetSlot)
      if stream.bounds.width <= 0 {
        targetSlot.view.layoutIfNeeded()
      }
      if state.visible,
        let stack = targetSlot.navigationController ?? (selectedViewController as? UINavigationController)
      {
        stream.setTopClearance(topClearance(for: targetSlot, in: stack))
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
    checkStagedPushReadiness()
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
      self?.checkStagedPushReadiness()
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
    guard index != selectedIndex, let host = topSlot(in: index) else {
      return false
    }
    cancelStagedPush()
    attachContent(to: host)
    return true
  }

  func setAvatar(_ image: UIImage?) {
    guard let item = viewControllers?[3].tabBarItem else {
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
