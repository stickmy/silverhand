import Capacitor
import SilverhandNative
import UIKit

@MainActor
enum NavigationItemStyle {
  static let font = UIFont.systemFont(ofSize: 12, weight: .medium)
}

// The web page owns navigation: history, the page stack, push and Back and
// their animation, and the edge swipe. UIKit draws chrome over it and reports
// what was tapped; it holds no navigation state of its own.
//
// Each tab is a navigation stack of one page, which hosts the one shared
// Capacitor controller while its tab is selected. The chrome follows the
// page's layout:
// - compact (iPhone): the tab bar, at the bottom; a page that declares its
//   header gets the navigation bar and a tab strip under it (`PageBar`);
// - compact on iPhone Duo: the tab bar stands on a side edge as the vertical
//   bar, and takes the page's Back and header actions (`PageBar`);
// - wide on iPad: no tab bar; the navigation bar is the window titlebar
//   (`Titlebar`) and the page shows its own rail;
// - wide on an open iPhone Duo: the vertical bar stays in place of the rail,
//   and takes the titlebar's search and sidebar toggle above its tabs; there
//   is no titlebar row.
//
// When the page on screen changes, its bars cross-fade as the page beneath
// them slides.
@MainActor
final class SilverhandNavigationController: UITabBarController, UITabBarControllerDelegate,
  UIGestureRecognizerDelegate
{
  let content = SilverhandViewController()
  let titlebar = Titlebar()
  let pageBar = PageBar()
  /// One per pane showing a conversation, by draft key.
  private(set) var composers: [String: ComposerView] = [:]
  var onComposerEvent: (([String: Any]) -> Void)?
  /// Native UIKit message stream per conversation pane, paired with `composers[key]`.
  private(set) var messageStreams: [String: MessageStreamView] = [:]
  var onMessageStreamEvent: (([String: Any]) -> Void)?
  private var composerTopLimit: CGFloat = 0
  let banner = BannerView()
  let toast = ToastView()
  /// Where the bars end, in the root view; a toast hangs just below.
  private var barsBottom: CGFloat = 0
  let selectionBar = SelectionBarView()
  var onIntent: (([String: Any]) -> Void)?
  /// The selected page's safe area, horizontally: overlays that float over
  /// the page (composer, selection bar, banner) keep inside it. The root
  /// view's own safe area misses a vertical bar beside the page, as in Split
  /// View on iPhone Duo, where the bar stands on the app's outer edge.
  private let pageArea = UILayoutGuide()
  private var pageAreaSides: (left: NSLayoutConstraint, right: NSLayoutConstraint)?

  // Shared navigation state, as last synced from the page.
  private let names = ["chat", "activity", "tasks", "me"]
  private var session = ""
  private var entryKey = ""
  /// The tab the last sync showed. A tap moves `selectedIndex` ahead of it.
  private var syncedTab = 0
  private var invalidatedSessions = Set<String>()
  private var pendingBadges: (session: String, values: [Bool])?
  private var modalVersion = 0
  private var blocked = false
  private var requestedVisible = false

  // Tab bar presence. A vertical bar stays on every page: it holds its place
  // beside the camera as the device folds, and never costs content height.
  private var barEdge: NSDirectionalRectEdge?
  private var visible: Bool { requestedVisible || verticalBarEdge != nil }
  private var appliedBars: AppliedBars?
  /// Snapshots of the leaving page's chrome during an interactive edge swipe:
  /// the shared navigation bar fades in place while the page's own accessory
  /// tab strip slides horizontally with the leaving page.
  private struct SwipeBarSnapshots {
    var navigationBar: UIView?
    var accessory: UIView?

    var isEmpty: Bool {
      navigationBar == nil && accessory == nil
    }

    mutating func removeAll() {
      navigationBar?.removeFromSuperview()
      accessory?.removeFromSuperview()
      navigationBar = nil
      accessory = nil
    }
  }

  private var swiping = SwipeBarSnapshots()
  private var swipeBarsHidden = false
  private var currentBackProgress: CGFloat?
  private var cancelSwipeAnimator: UIViewPropertyAnimator?
  /// Active compact PageStack push/back transition coordinating native streams and composers.
  private struct ActivePageTransition {
    let id: Int
    let kind: String
    let from: CGFloat
    let duration: TimeInterval
    let startTime: CFTimeInterval
    let outgoingStreamKeys: Set<String>
    let outgoingComposerKeys: Set<String>
    var isOptimisticSwipeCommit = false
    var animatedIncomingStreamKeys: Set<String> = []
    var animatedIncomingComposerKeys: Set<String> = []
    var overlay: UIView?
    var accessoryOverlay: UIView?
    var animator: UIViewPropertyAnimator?
  }
  private var transitionSeq = 0
  private var activeTransition: ActivePageTransition?
  /// The navigation bar's extent below the safe area, as last shown; the
  /// system bar's at first.
  private lazy var navigationBarHeight = UINavigationBar().sizeThatFits(view.bounds.size).height

  override func viewDidLoad() {
    super.viewDidLoad()
    delegate = self
    tabBar.tintColor = .label
    tabBar.unselectedItemTintColor = .label
    let appearance = tabBar.standardAppearance.copy()
    for layout in [appearance.stackedLayoutAppearance, appearance.inlineLayoutAppearance,
      appearance.compactInlineLayoutAppearance]
    {
      for state in [layout.normal, layout.selected] {
        state.titleTextAttributes = [.font: NavigationItemStyle.font, .foregroundColor: UIColor.label]
        state.iconColor = .label
      }
    }
    tabBar.standardAppearance = appearance
    tabBar.scrollEdgeAppearance = appearance
    // Asset names; the visible titles come from `NativeCopy`.
    let glyphs = ["Chats", "Activity", "Tasks", "Me"]
    let labels = NativeCopy.tabTitles
    // Each tab is a navigation stack of one page, whose navigation bar
    // carries the page's bars. Pages are pushed and popped in the web view.
    viewControllers = glyphs.enumerated().map { index, glyph in
      let stack = UINavigationController(rootViewController: PageHost())
      stack.setNavigationBarHidden(true, animated: false)
      stack.navigationBar.prefersLargeTitles = true
      stack.interactivePopGestureRecognizer?.isEnabled = false
      if #available(iOS 26.0, *) { stack.interactiveContentPopGestureRecognizer?.isEnabled = false }
      stack.tabBarItem = UITabBarItem(
        title: labels[index], image: UIImage(named: "Navigation" + glyph),
        selectedImage: UIImage(named: "Navigation" + glyph + "Selected"))
      stack.tabBarItem.tag = index
      return stack
    }
    if let first = page(0) { attachContent(to: first) }
    view.addLayoutGuide(pageArea)
    let left = pageArea.leftAnchor.constraint(equalTo: view.leftAnchor)
    let right = pageArea.rightAnchor.constraint(equalTo: view.rightAnchor)
    pageAreaSides = (left, right)
    NSLayoutConstraint.activate([
      left, right,
      pageArea.topAnchor.constraint(equalTo: view.topAnchor),
      pageArea.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    hideBar(true, animated: false)
  }

  // MARK: Bars

  @available(iOS 27.1, *)
  override var childForPreferredVerticalBarBehavior: UIViewController? { nil }

  /// The theme is dark (from the navigation state).
  private var darkTheme = false
  /// The applied appearance: the shell's (the theme's) and the navigation
  /// bars' (also dark over the wide layout's dark window frame). Unset until
  /// first applied, so a light theme pins light under a dark system.
  private var appliedStyle: (shell: Bool, bars: Bool)?

  override var childForStatusBarStyle: UIViewController? { nil }
  override var preferredStatusBarStyle: UIStatusBarStyle {
    appliedStyle?.bars == true ? .lightContent : .darkContent
  }

  override var keyCommands: [UIKeyCommand]? {
    guard let state = titlebar.state, !blocked else { return nil }
    return [
      UIKeyCommand(
        title: state.searchShortcut, action: #selector(focusSearch), input: "k",
        modifierFlags: .command)
    ]
  }

  @objc private func focusSearch() { titlebar.focusSearch() }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    if verticalBarEdge != barEdge {
      barEdge = verticalBarEdge
      if !session.isEmpty { hideBar(!visible || blocked, animated: false) }
    }
    applyBars()
    trackPageArea()
    for composer in composers.values { composer.publishMetrics() }
  }

  private func trackPageArea() {
    guard let sides = pageAreaSides, let pageView = page(selectedIndex)?.view else { return }
    let area = pageView.convert(pageView.bounds.inset(by: pageView.safeAreaInsets), to: view)
    let left = max(area.minX, view.safeAreaInsets.left)
    let right = max(view.bounds.maxX - area.maxX, view.safeAreaInsets.right)
    guard sides.left.constant != left || sides.right.constant != -right else { return }
    sides.left.constant = left
    sides.right.constant = -right
  }

  enum Bars: Equatable {
    case none
    case titlebar(TitlebarState)
    case page(PageBarState, vertical: Bool)
  }

  private struct AppliedBars: Equatable {
    let host: ObjectIdentifier
    let bars: Bars
    let width: CGFloat
    let enabled: Bool
    /// The bar's edge can settle a layout pass after the width does (Duo
    /// unfolding), so it must redraw the titlebar on its own.
    let vertical: Bool
  }

  /// What the selected page's navigation bar carries: the titlebar in the
  /// wide layout, else the page's declared header. The bar shows only while
  /// it carries one of them.
  private var bars: Bars {
    if let state = titlebar.state { return .titlebar(state) }
    if let state = pageBar.state { return .page(state, vertical: verticalBarEdge != nil) }
    return .none
  }

  func applyBars() {
    guard let stack = selectedViewController as? UINavigationController,
      let host = stack.topViewController
    else { return }
    let next = AppliedBars(
      host: ObjectIdentifier(host), bars: bars, width: view.bounds.width, enabled: !blocked,
      vertical: verticalBarEdge != nil)
    // Layout passes call this too; rebuilding unchanged items would restart
    // their glass animations.
    guard next != appliedBars else {
      place(next.bars, in: host, stack: stack)
      publishBarMetrics(in: stack)
      return
    }
    // Another page's bars cross-fade in: the bar appears, leaves, or names
    // another page. Changes within a page apply in place. This reads the bars
    // alone, which arrive apart from the navigation state.
    // One Tab root to another is a Tab switch, which swaps the page at once;
    // its bars do too (a fading glass button shows as a grey disc).
    let fade = appliedBars?.host == next.host && appliedBars.map {
      Self.page(of: $0.bars) != Self.page(of: next.bars)
        && !(Self.isTabRoot($0.bars) && Self.isTabRoot(next.bars))
    } == true && !UIAccessibility.isReduceMotionEnabled
    appliedBars = next
    defer { publishBarMetrics(in: stack) }
    // The old bars stay as images: the shared navigation bar cross-fades in
    // place, while the leaving page's accessory strip slides off with it.
    let leaving = fade ? (swiping.isEmpty ? snapshotBars(of: stack) : swiping) : SwipeBarSnapshots()
    if !fade {
      endSwipe()
    } else {
      swipeBarsHidden = false
    }
    swiping = SwipeBarSnapshots()
    draw(next.bars, on: host)
    applyChromeStyle()
    // A web modal's backdrop cannot cover native chrome, so the bars leave
    // while one is open.
    stack.setNavigationBarHidden(next.bars == .none || blocked, animated: false)
    stack.navigationBar.isHidden = stack.isNavigationBarHidden
    place(next.bars, in: host, stack: stack)
    guard fade else {
      return
    }
    pageBar.accessory.setSwipeHidden(false)
    let isBackTransition = activeTransition?.kind == "back"
    let transitionDuration = activeTransition.map { max(0.12, $0.duration) } ?? 0.25
    let arriving: [UIView] = [stack.navigationBar]
    for arrivingView in arriving {
      arrivingView.layer.opacity = 0
    }
    if let accessoryImage = leaving.accessory {
      let slideWidth = view.bounds.width
      let accessoryAnimator = UIViewPropertyAnimator(
        duration: transitionDuration,
        controlPoint1: CGPoint(x: 0.32, y: 0.72),
        controlPoint2: CGPoint(x: 0, y: 1)
      )
      accessoryAnimator.addAnimations {
        if isBackTransition {
          accessoryImage.transform = CGAffineTransform(translationX: slideWidth, y: 0)
        } else {
          accessoryImage.alpha = 0
        }
      }
      accessoryAnimator.addCompletion { _ in
        accessoryImage.removeFromSuperview()
      }
      accessoryAnimator.startAnimation()
    }
    UIView.animate(
      withDuration: min(0.25, transitionDuration),
      delay: 0,
      options: [.allowUserInteraction]
    ) {
      for arrivingView in arriving {
        arrivingView.layer.opacity = 1
      }
      leaving.navigationBar?.alpha = 0
    } completion: { _ in
      for arrivingView in arriving {
        arrivingView.layer.opacity = 1
      }
      leaving.navigationBar?.removeFromSuperview()
    }
  }

  /// An edge swipe carries the page `progress` of the way off: the navigation
  /// bar fades in place while the page's accessory tabs slide with the page.
  /// Null ends the swipe with the bars back as they were.
  func setBackProgress(_ progress: CGFloat?) {
    guard let stack = selectedViewController as? UINavigationController else {
      return
    }
    currentBackProgress = progress
    if progress != nil {
      cancelSwipeAnimator?.stopAnimation(true)
      cancelSwipeAnimator = nil
    } else if activeTransition?.isOptimisticSwipeCommit == true {
      // A leave guard in JS declined Back after native optimistically began sliding.
      cancelPageTransition()
    }
    if progress != nil || activeTransition == nil {
      for composer in composers.values {
        composer.setBackProgress(progress)
      }
      for stream in messageStreams.values {
        stream.setBackProgress(progress)
      }
      selectionBar.setBackProgress(progress)
    }
    guard let progress else {
      endSwipe()
      return
    }
    if swiping.isEmpty && !swipeBarsHidden {
      swiping = snapshotBars(of: stack)
      guard !swiping.isEmpty else {
        return
      }
      // Hide, never fade: glass bar buttons whose layer opacity returns
      // from 0 can come back without their backdrop (the same failure the
      // page tabs had). Hiding the bar view leaves the controller's own
      // hidden state, and so every page's layout, untouched.
      swipeBarsHidden = true
      stack.navigationBar.isHidden = true
      pageBar.accessory.setSwipeHidden(true)
    }
    let clamped = min(1, max(0, progress))
    let slideX = view.bounds.width * clamped
    swiping.navigationBar?.alpha = 1 - clamped
    swiping.accessory?.transform = CGAffineTransform(translationX: slideX, y: 0)
  }

  func handleStreamEdgeBack(_ pan: UIPanGestureRecognizer, stream: MessageStreamView) {
    // Measure translation and velocity in the stationary host view rather than
    // `stream`, whose own `transform` moves every frame with `setBackProgress`.
    let container = stream.superview ?? view!
    let width = max(1, stream.bounds.width > 0 ? stream.bounds.width : container.bounds.width)
    let share = min(1, max(0, pan.translation(in: container).x / width))

    switch pan.state {
    case .began:
      cancelSwipeAnimator?.stopAnimation(true)
      cancelSwipeAnimator = nil
      editingComposer?.endEditing()
      setBackProgress(share)
      pageBar.onEvent?([
        "kind": "swipeProgress",
        "progress": Double(share),
      ])

    case .changed:
      setBackProgress(share)
      pageBar.onEvent?([
        "kind": "swipeProgress",
        "progress": Double(share),
      ])

    case .ended, .cancelled, .failed:
      let velocityX = pan.velocity(in: container).x
      let commit = pan.state == .ended && (share > 0.5 || (velocityX > 300 && share > 0.05))
      if commit {
        setBackProgress(share)
        let commitDuration =
          UIAccessibility.isReduceMotionEnabled ? 0 : 0.38 * max(0.3, Double(1 - share))
        if commitDuration > 0 {
          beginPageTransition(
            kind: "back",
            from: share,
            duration: commitDuration,
            optimisticSwipeCommit: true
          )
        }
        pageBar.onEvent?([
          "kind": "swipeEnd",
          "commit": true,
          "progress": Double(share),
        ])
        return
      }

      let duration = UIAccessibility.isReduceMotionEnabled ? 0 : 0.38 * max(0.3, Double(share))
      pageBar.onEvent?([
        "kind": "swipeEnd",
        "commit": false,
        "progress": Double(share),
      ])
      guard duration > 0, share > 0 else {
        setBackProgress(nil)
        return
      }

      for candidate in messageStreams.values {
        candidate.animateCancelBack(fromShare: share, duration: duration)
      }
      for composer in composers.values {
        composer.animateCancelBack(duration: duration)
      }
      let animator = UIViewPropertyAnimator(
        duration: duration,
        controlPoint1: CGPoint(x: 0.32, y: 0.72),
        controlPoint2: CGPoint(x: 0, y: 1)
      )
      animator.addAnimations { [weak self] in
        guard let self else {
          return
        }
        self.selectionBar.transform = .identity
        self.swiping.navigationBar?.alpha = 1
        self.swiping.accessory?.transform = .identity
      }
      animator.addCompletion { [weak self] position in
        guard let self else {
          return
        }
        self.cancelSwipeAnimator = nil
        if position == .end {
          self.setBackProgress(nil)
        }
      }
      cancelSwipeAnimator = animator
      animator.startAnimation()

    default:
      break
    }
  }

  /// Synchronizes native compact `MessageStreamView` and `ComposerView` overlays
  /// with the web `PageStack` 380ms cubic-bezier `(0.32, 0.72, 0, 1)` slide.
  func beginPageTransition(
    kind: String,
    from: CGFloat,
    duration: TimeInterval,
    optimisticSwipeCommit: Bool = false
  ) {
    if !optimisticSwipeCommit,
       kind == "back",
       var running = activeTransition,
       running.isOptimisticSwipeCommit,
       running.kind == "back"
    {
      running.isOptimisticSwipeCommit = false
      activeTransition = running
      return
    }

    cancelPageTransition()
    cancelSwipeAnimator?.stopAnimation(true)
    cancelSwipeAnimator = nil
    currentBackProgress = nil
    guard !UIAccessibility.isReduceMotionEnabled,
          duration > 0,
          kind == "push" || kind == "back",
          let host = page(selectedIndex)
    else {
      return
    }

    let hostBounds = host.view.bounds
    let width = hostBounds.width
    let height = hostBounds.height
    guard width > 0, height > 0 else {
      return
    }

    let outgoingStreams = messageStreams.filter { _, stream in
      stream.layoutFrame == nil && stream.streamVisible && !stream.isHidden && stream.window != nil
    }
    let outgoingComposers = composers.filter { _, composer in
      composer.state?.frame == nil && !composer.isHidden && composer.window != nil
    }
    let underlayStreams: [String: MessageStreamView]
    if kind == "back" {
      underlayStreams = messageStreams.filter { _, stream in
        stream.layoutFrame == nil
          && !stream.streamVisible
          && stream.streamUnderlay
          && !stream.isHidden
          && stream.window != nil
      }
    } else {
      underlayStreams = [:]
    }

    transitionSeq += 1
    let id = transitionSeq
    var transition = ActivePageTransition(
      id: id,
      kind: kind,
      from: min(1, max(0, from)),
      duration: duration,
      startTime: CACurrentMediaTime(),
      outgoingStreamKeys: Set(outgoingStreams.keys),
      outgoingComposerKeys: Set(outgoingComposers.keys),
      isOptimisticSwipeCommit: optimisticSwipeCommit
    )

    let clampedFrom = transition.from
    for (underlayKey, underlayStream) in underlayStreams {
      transition.animatedIncomingStreamKeys.insert(underlayKey)
      underlayStream.animateRevealAsUnderlay(fromShare: clampedFrom, duration: duration)
    }

    let accessorySlideSnapshot: UIView?
    if kind == "back", let existingAccessory = swiping.accessory {
      swiping.accessory = nil
      accessorySlideSnapshot = existingAccessory
    } else {
      accessorySlideSnapshot = nil
    }

    if !outgoingStreams.isEmpty || !outgoingComposers.isEmpty || accessorySlideSnapshot != nil {
      if kind == "push" {
        let clipContainer = UIView(frame: hostBounds)
        clipContainer.clipsToBounds = true
        clipContainer.isUserInteractionEnabled = false

        let innerWrap = UIView(frame: hostBounds)
        innerWrap.isUserInteractionEnabled = false
        clipContainer.addSubview(innerWrap)

        for stream in outgoingStreams.values {
          let savedTransform = stream.transform
          stream.transform = .identity
          if let snap = stream.snapshotView(afterScreenUpdates: false) {
            snap.frame = stream.convert(stream.bounds, to: host.view)
            innerWrap.addSubview(snap)
          }
          stream.transform = savedTransform
          stream.isHidden = true
        }
        for composer in outgoingComposers.values {
          let savedTransform = composer.transform
          composer.transform = .identity
          if let snap = composer.snapshotView(afterScreenUpdates: false) {
            snap.frame = composer.convert(composer.bounds, to: host.view)
            innerWrap.addSubview(snap)
          }
          composer.transform = savedTransform
          composer.isHidden = true
        }

        host.view.insertSubview(clipContainer, aboveSubview: content.view)
        if pageBar.accessory.superview === host.view {
          host.view.bringSubviewToFront(pageBar.accessory)
        }

        let animator = UIViewPropertyAnimator(
          duration: duration,
          controlPoint1: CGPoint(x: 0.32, y: 0.72),
          controlPoint2: CGPoint(x: 0, y: 1)
        )
        animator.addAnimations {
          clipContainer.frame = CGRect(x: 0, y: 0, width: 0, height: height)
          innerWrap.transform = CGAffineTransform(translationX: -width * 0.3, y: 0)
        }
        animator.addCompletion { [weak self] _ in
          clipContainer.removeFromSuperview()
          if self?.activeTransition?.id == id {
            self?.activeTransition = nil
          }
        }
        transition.overlay = clipContainer
        transition.animator = animator
        activeTransition = transition
        animator.startAnimation()
        return
      } else {
        let outgoingWrap = UIView(frame: hostBounds)
        outgoingWrap.isUserInteractionEnabled = false

        for stream in outgoingStreams.values {
          stream.transform = .identity
          if let snap = stream.snapshotView(afterScreenUpdates: false) {
            snap.frame = stream.convert(stream.bounds, to: host.view)
            outgoingWrap.addSubview(snap)
          }
          stream.clearTransitionVisuals()
          stream.isHidden = true
        }
        for composer in outgoingComposers.values {
          composer.transform = .identity
          if let snap = composer.snapshotView(afterScreenUpdates: false) {
            snap.frame = composer.convert(composer.bounds, to: host.view)
            outgoingWrap.addSubview(snap)
          }
          composer.clearTransitionVisuals()
          composer.isHidden = true
        }

        outgoingWrap.transform = CGAffineTransform(translationX: width * clampedFrom, y: 0)
        host.view.insertSubview(outgoingWrap, aboveSubview: content.view)
        for underlayStream in underlayStreams.values where underlayStream.superview === host.view {
          host.view.insertSubview(outgoingWrap, aboveSubview: underlayStream)
        }
        if pageBar.accessory.superview === host.view {
          host.view.bringSubviewToFront(pageBar.accessory)
        }

        let slideEndX = view.bounds.width
        let animator = UIViewPropertyAnimator(
          duration: duration,
          controlPoint1: CGPoint(x: 0.32, y: 0.72),
          controlPoint2: CGPoint(x: 0, y: 1)
        )
        animator.addAnimations {
          outgoingWrap.transform = CGAffineTransform(translationX: width, y: 0)
          accessorySlideSnapshot?.transform = CGAffineTransform(translationX: slideEndX, y: 0)
        }
        animator.addCompletion { [weak self] _ in
          outgoingWrap.removeFromSuperview()
          accessorySlideSnapshot?.removeFromSuperview()
          if self?.activeTransition?.id == id {
            self?.activeTransition = nil
          }
        }
        transition.overlay = outgoingWrap
        transition.accessoryOverlay = accessorySlideSnapshot
        transition.animator = animator
        activeTransition = transition
        animator.startAnimation()
        return
      }
    }

    // No outgoing native stream/composer (e.g. Chats -> Channel push or Search -> Channel back):
    // hold the transition window briefly so incoming native overlays animate in lockstep.
    activeTransition = transition
    DispatchQueue.main.asyncAfter(deadline: .now() + duration + 0.05) { [weak self] in
      if self?.activeTransition?.id == id {
        self?.activeTransition = nil
      }
    }
  }

  private func cancelPageTransition() {
    guard let current = activeTransition else {
      return
    }
    activeTransition = nil
    current.animator?.stopAnimation(true)
    current.overlay?.removeFromSuperview()
    current.accessoryOverlay?.removeFromSuperview()
    for stream in messageStreams.values {
      stream.clearTransitionVisuals()
      stream.refreshVisibility()
    }
    for composer in composers.values {
      composer.clearTransitionVisuals()
      if composer.state != nil {
        composer.setBlocked(blocked)
      }
    }
  }

  private func endSwipe() {
    guard !swiping.isEmpty || swipeBarsHidden,
          let stack = selectedViewController as? UINavigationController
    else {
      return
    }
    swiping.removeAll()
    swipeBarsHidden = false
    stack.navigationBar.isHidden = stack.isNavigationBarHidden
    pageBar.accessory.setSwipeHidden(false)
  }

  /// Snapshots the visible navigation bar and accessory strip into `view`.
  private func snapshotBars(of stack: UINavigationController) -> SwipeBarSnapshots {
    var snapshots = SwipeBarSnapshots()
    if !stack.isNavigationBarHidden,
       let navImage = stack.navigationBar.snapshotView(afterScreenUpdates: false)
    {
      navImage.frame = stack.navigationBar.convert(stack.navigationBar.bounds, to: view)
      navImage.isUserInteractionEnabled = false
      view.insertSubview(navImage, belowSubview: tabBar)
      snapshots.navigationBar = navImage
    }
    if pageBar.accessory.window != nil,
       !pageBar.accessory.isHidden,
       let accessoryImage = pageBar.accessory.snapshotView(afterScreenUpdates: false)
    {
      accessoryImage.frame = pageBar.accessory.convert(pageBar.accessory.bounds, to: view)
      accessoryImage.isUserInteractionEnabled = false
      view.insertSubview(accessoryImage, belowSubview: tabBar)
      snapshots.accessory = accessoryImage
    }
    return snapshots
  }

  private static func isTabRoot(_ bars: Bars) -> Bool {
    if case .page(let state, _) = bars { return state.largeTitle && state.back == nil }
    return false
  }

  /// What a page's bars name it by, for telling one page's bars from another's.
  private static func page(of bars: Bars) -> String? {
    switch bars {
    case .none: nil
    case .titlebar: "titlebar"
    case .page(let state, _): "page:" + state.title + "\n" + (state.subtitle ?? "")
    }
  }

  /// Tells the page where its bars end. The bar keeps its height while
  /// hidden, so a page lays out for its bar before it shows.
  private func publishBarMetrics(in stack: UINavigationController) {
    let top = view.safeAreaInsets.top
    let bottom: CGFloat
    if verticalBarEdge != nil, titlebar.state != nil {
      // The panes' own headers clear the display's corners by their own
      // padding, so they need only a small gap above.
      bottom = view.safeAreaInsets.top + 10
    } else if verticalBarEdge != nil {
      bottom = verticalBarTop + PageAccessory.titleHeight
    } else if !stack.isNavigationBarHidden {
      bottom = stack.navigationBar.frame.maxY
      navigationBarHeight = stack.navigationBar.frame.height
    } else {
      bottom = top + navigationBarHeight
    }
    content.publishBarMetrics(
      bottom: bottom, tabs: PageAccessory.tabsHeight, vertical: verticalBarEdge != nil)
    barsBottom = bottom + (pageBar.accessory.window == nil ? 0 : pageBar.accessory.height)
    toast.setTop(barsBottom)
    composerTopLimit = bottom + (pageBar.accessory.window == nil ? 0 : pageBar.accessory.height)
    for composer in composers.values { composer.topLimit = composerTopLimit }
    for stream in messageStreams.values where !stream.isHidden {
      stream.setTopClearance(barsBottom)
    }
  }

  /// Draws `bars` into the page's navigation item. A page's bar keeps what
  /// it already shows (`PageBar.apply`).
  private func draw(_ bars: Bars, on page: UIViewController) {
    let item = page.navigationItem
    if case .page = bars {
      pageBar.apply(to: item, vertical: verticalBarEdge != nil, enabled: !blocked)
      return
    }
    pageBar.invalidate()
    item.titleView = nil
    item.title = nil
    item.leftBarButtonItems = nil
    item.rightBarButtonItems = nil
    if #available(iOS 16.0, *) { item.trailingItemGroups = [] }
    if #available(iOS 26.0, *) { item.subtitle = nil }
    item.largeTitleDisplayMode = .never
    if case .titlebar = bars {
      titlebar.apply(
        to: item, width: view.bounds.width, vertical: verticalBarEdge != nil, enabled: !blocked)
    }
  }

  /// The page's accessory (Duo title, view tabs) sits under the navigation
  /// bar; the page clears both itself (`publishBarMetrics`). With the vertical
  /// bar the navigation bar is empty, so the accessory starts at the top of
  /// the screen.
  private func place(_ bars: Bars, in page: UIViewController, stack: UINavigationController) {
    let accessory = pageBar.accessory
    guard case .page = bars, accessory.height > 0, !blocked else {
      accessory.removeFromSuperview()
      return
    }
    if accessory.superview !== page.view {
      page.view.addSubview(accessory)
      accessory.rebuildGlass()
    } else {
      page.view.bringSubviewToFront(accessory)
    }
    let top = verticalBarEdge != nil ? verticalBarTop : stack.navigationBar.frame.maxY
    // Inside the page's side safe area, which holds a vertical bar on either
    // edge (in Split View, the app's outer one).
    let sides = page.view.safeAreaInsets
    accessory.frame = CGRect(
      x: sides.left, y: top, width: page.view.bounds.width - sides.left - sides.right,
      height: accessory.height)
  }

  // MARK: Pages

  /// The tab's page.
  private func page(_ index: Int) -> UIViewController? {
    (viewControllers?[index] as? UINavigationController)?.topViewController
  }

  private func attachContent(to host: UIViewController) {
    guard content.parent !== host else { return }
    content.willMove(toParent: nil)
    content.view.removeFromSuperview()
    content.removeFromParent()
    host.addChild(content)
    content.view.frame = host.view.bounds
    content.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    host.view.insertSubview(content.view, at: 0)
    content.didMove(toParent: host)
    for stream in messageStreams.values {
      stream.install(in: host.view, aboveView: content.view)
    }
    if pageBar.accessory.superview === host.view {
      host.view.bringSubviewToFront(pageBar.accessory)
    }
  }

  /// The theme sets the whole shell's appearance, not the system's: the glass
  /// tab bar resolves its style above `tabBar`. The page paints itself from
  /// the theme and declares no color scheme, so the web view draws the same.
  /// The wide layout's dark window frame darkens the navigation bars alone.
  private func applyChromeStyle() {
    var dark = darkTheme
    // Beside the vertical bar the page is one canvas, without the dark frame.
    if case .titlebar(let state) = bars, verticalBarEdge == nil { dark = dark || state.dark }
    if let applied = appliedStyle, applied == (darkTheme, dark) { return }
    appliedStyle = (darkTheme, dark)
    overrideUserInterfaceStyle = darkTheme ? .dark : .light
    for case let other as UINavigationController in viewControllers ?? [] {
      other.navigationBar.overrideUserInterfaceStyle = dark ? .dark : .unspecified
    }
    setNeedsStatusBarAppearanceUpdate()
  }

  private func hideBar(_ hidden: Bool, animated: Bool) {
    if #available(iOS 18.0, *) {
      setTabBarHidden(hidden, animated: animated)
    } else {
      tabBar.isHidden = hidden
    }
  }

  // MARK: Shared navigation state

  func sync(_ call: CAPPluginCall) -> CGFloat {
    let nextSession = call.getString("session") ?? ""
    guard !nextSession.isEmpty, !invalidatedSessions.contains(nextSession) else { return 0 }
    if session != nextSession {
      session = nextSession
      for index in 0..<3 { setDot(false, at: index) }
    }
    applyBadges()
    let previousKey = entryKey
    let previousTab = syncedTab
    entryKey = call.getString("key") ?? ""
    modalVersion = call.getInt("modalVersion") ?? 0
    blocked = call.getBool("blocked") ?? false
    requestedVisible = call.getBool("visible") ?? false
    darkTheme = call.getBool("dark") ?? false
    applyChromeStyle()
    if blocked {
      presentedViewController?.dismiss(animated: false)
      banner.dismiss()
    }
    for composer in composers.values { composer.setBlocked(blocked) }
    for stream in messageStreams.values { stream.setBlocked(blocked) }
    selectionBar.isHidden = blocked
    if let index = names.firstIndex(of: call.getString("tab") ?? ""), let host = page(index) {
      selectedIndex = index
      attachContent(to: host)
    }
    syncedTab = selectedIndex
    // A page pushed or popped within the tab takes the tab bar with it.
    let moved = selectedIndex == previousTab && entryKey != previousKey && !previousKey.isEmpty
    hideBar(!visible || blocked, animated: moved && !UIAccessibility.isReduceMotionEnabled)
    applyBars()
    view.layoutIfNeeded()
    observeContentScroll()
    return verticalBarEdge == nil ? tabBar.frame.height : 0
  }

  /// iPhone Duo stands the tab bar on a side edge. The page's side safe-area
  /// inset already clears it there, so no bottom inset applies.
  var verticalBarEdge: NSDirectionalRectEdge? { traitCollection.tabBarEdge }

  /// Where the page's own title starts beside the vertical bar. The top safe
  /// area there is zero, so the corner-adapted one keeps the title off the
  /// display's rounded corner.
  private var verticalBarTop: CGFloat {
    var top = view.safeAreaInsets.top
    if #available(iOS 26.0, *) {
      top = max(top, view.edgeInsets(for: .safeArea(cornerAdaptation: .vertical)).top)
    }
    return top + 4
  }

  // WebKit backs each overflow scroller with its own UIScrollView. Handing the
  // page's main one to UIKit lets the glass tab bar minimize on scroll. WebKit
  // may replace it after layout, so look again once the page settles.
  func observeContentScroll() {
    guard #available(iOS 26.0, *) else { return }
    tabBarMinimizeBehavior = visible ? .onScrollDown : .never
    let host = page(selectedIndex)
    for delay in [0.05, 0.6] {
      DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
        guard let self, let host, host === self.page(self.selectedIndex),
          let root = self.content.webView?.scrollView
        else { return }
        let activeStream = self.messageStreams.values.first { $0.layoutFrame == nil && !$0.isHidden }
        let scroller: UIScrollView? = activeStream?.collectionView ?? self.mainScroller(in: root)
        host.setContentScrollView(self.visible ? scroller : nil, for: .bottom)
        // A declared header's bar dissolves the page's content as it scrolls
        // beneath it; the view tabs under the bar stay their own capsules,
        // outside the effect. A page's own backdrop or a Tab root's large
        // title lets the page show through instead, under the page's own
        // wash. The wide layout's titlebar has its own row above the page,
        // so nothing scrolls beneath it.
        let page = self.pageBar.state != nil
        let clear =
          self.titlebar.state != nil
          || self.pageBar.state.map { $0.backdrop || ($0.largeTitle && $0.back == nil) } ?? false
        host.setContentScrollView(page ? scroller : nil, for: .top)
        for view in [root, scroller].compactMap({ $0 }) { view.topEdgeEffect.isHidden = clear }
        self.pageBar.accessory.observe(page ? scroller : nil)
      }
    }
  }

  private func mainScroller(in root: UIScrollView) -> UIScrollView? {
    var best: UIScrollView?
    var bestArea: CGFloat = 0
    var stack: [UIView] = root.subviews
    while let next = stack.popLast() {
      stack.append(contentsOf: next.subviews)
      guard let scroller = next as? UIScrollView, scroller.window != nil,
        scroller.contentSize.height > scroller.bounds.height + 1
      else { continue }
      let area = scroller.bounds.width * scroller.bounds.height
      if area > bestArea {
        best = scroller
        bestArea = area
      }
    }
    return best
  }

  func invalidate() {
    if !session.isEmpty { invalidatedSessions.insert(session) }
    reset(session: session)
    // The page resets its bars whenever its layout changes, while the
    // composer is a page's own and leaves with it; only a lost session takes
    // it with the bars.
    removeComposer(key: nil)
    removeMessageStream(key: nil)
    removeSelectionBar(key: nil)
    banner.dismiss()
    toast.dismiss()
  }

  // MARK: Tab items

  /// Redraws tab titles after the page reports its language.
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
    guard let pendingBadges, pendingBadges.session == session else { return }
    for (index, value) in pendingBadges.values.enumerated() {
      setDot(value, at: index)
    }
  }

  /// The system badge is a count capsule of at least 18pt even when empty;
  /// unread is an 8pt dot drawn into the tab image instead.
  private func setDot(_ shown: Bool, at index: Int) {
    guard let item = viewControllers?[index].tabBarItem else { return }
    let titles = ["Chats", "Activity", "Tasks"]
    guard index < titles.count else { return }
    let image = UIImage(named: "Navigation" + titles[index])
    let selected = UIImage(named: "Navigation" + titles[index] + "Selected")
    item.image = shown ? image.map(Self.dotted) : image
    item.selectedImage = shown ? selected.map(Self.dotted) : selected
  }

  /// Bakes the dot into the glyph's 24pt canvas, so the tab item keeps its size.
  /// The dot sits in the top-right corner with a 2pt knockout ring. Template
  /// tinting would paint the dot too, so each appearance is rendered in its
  /// resolved label colour and registered on one asset.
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
      // Without a display scale the asset hands back a 1x image of the
      // 3x bitmap, three times too large.
      asset.register(
        rendered,
        with: UITraitCollection(traitsFrom: [
          traits, UITraitCollection(displayScale: rendered.scale),
        ]))
    }
    return asset.image(with: UITraitCollection.current)
  }

  // MARK: Session

  func reset(session expected: String) {
    guard expected == session else { return }
    session = ""
    pendingBadges = nil
    applyBars()
    for index in 0..<3 { setDot(false, at: index) }
    entryKey = ""
    requestedVisible = false
    blocked = false
    hideBar(true, animated: false)
    if !(presentedViewController is AuthWelcomeController) {
      presentedViewController?.dismiss(animated: false)
    }
  }

  // MARK: Composer

  /// While the composer edits, a tap on the page only ends editing, as the
  /// tap that lowers a keyboard does elsewhere in iOS.
  private lazy var pageTap: UITapGestureRecognizer = {
    let tap = UITapGestureRecognizer(target: self, action: #selector(pageTapped))
    tap.delegate = self
    return tap
  }()

  private var editingComposer: ComposerView? { composers.values.first { $0.isEditing } }

  @objc private func pageTapped() { editingComposer?.endEditing() }

  func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    recognizer !== pageTap
      || editingComposer?.endsEditing(at: recognizer.location(in: view)) == true
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool { true }

  /// Follows each touch on the page from its start to its end.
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
    case .began: editingComposer?.holdFocus(true, at: touch.location(in: view))
    case .ended, .cancelled, .failed:
      for composer in composers.values { composer.holdFocus(false, at: .zero) }
    default: break
    }
  }

  func showBanner(_ notice: BannerNotice) {
    banner.show(notice, in: view, area: pageArea)
  }

  func showToast(_ notice: ToastNotice) {
    toast.show(notice, in: view, area: pageArea, top: barsBottom)
  }

  func showComposer(_ state: ComposerState) {
    if pageTap.view == nil, let web = content.webView {
      web.addGestureRecognizer(pageTap)
      web.addGestureRecognizer(pageTouch)
    }
    // A screen-wide composer is the page's only one: a new draft replaces it.
    if state.frame == nil {
      for (key, other) in composers where key != state.key {
        other.remove()
        composers[key] = nil
      }
    }
    let wasHidden = composers[state.key]?.isHidden ?? true
    let composer = composers[state.key] ?? makeComposer()
    composers[state.key] = composer
    composer.install(in: view, area: pageArea)
    composer.setBlocked(blocked)
    composer.setSteppedAside(selectionBar.state != nil)
    composer.apply(state)
    if state.frame == nil,
       wasHidden,
       !composer.isHidden,
       var transition = activeTransition,
       !transition.outgoingComposerKeys.contains(state.key),
       !transition.animatedIncomingComposerKeys.contains(state.key)
    {
      let elapsed = max(0, CACurrentMediaTime() - transition.startTime)
      if elapsed < min(0.25, transition.duration) {
        transition.animatedIncomingComposerKeys.insert(state.key)
        activeTransition = transition
        let remaining = max(0.05, transition.duration - elapsed)
        let frac = CGFloat(elapsed / max(0.001, transition.duration))
        if transition.kind == "push" {
          composer.animateSlideIn(fromShare: max(0, 1 - frac), duration: remaining)
        } else {
          let startShare = min(1, transition.from + frac * (1 - transition.from))
          composer.animateRevealAsUnderlay(fromShare: startShare, duration: remaining)
        }
      }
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
    composer.topLimit = composerTopLimit
    return composer
  }

  /// Geometry lane for a native message stream pane (latest-wins). Compact
  /// streams stay alive in `messageStreams` while hidden beneath pushed pages
  /// (e.g. Channel under Thread) so returning preserves exact scroll state;
  /// only `removeMessageStream(key:)` destroys them on React unmount.
  func applyMessageStreamLayout(_ state: MessageStreamLayoutState) {
    let existing = messageStreams[state.key]
    let wasVisible = existing?.streamVisible ?? false
    let stream = existing ?? makeMessageStream(key: state.key)
    messageStreams[state.key] = stream
    // Install in the active page host right above `content.view`, keeping the
    // navigation bar, page accessory (channel tabs), composer, selection bar,
    // and tab bar visible and interactive above the stream.
    if let host = page(selectedIndex) {
      stream.install(in: host.view, aboveView: content.view)
      if state.visible {
        for other in messageStreams.values where other !== stream && other.superview === host.view {
          host.view.insertSubview(stream, aboveSubview: other)
        }
      }
      if let overlay = activeTransition?.overlay, overlay.superview === host.view {
        if activeTransition?.kind == "back" {
          host.view.bringSubviewToFront(overlay)
        } else if activeTransition?.kind == "push" && state.visible {
          host.view.insertSubview(stream, aboveSubview: overlay)
        }
      }
      if pageBar.accessory.superview === host.view {
        host.view.bringSubviewToFront(pageBar.accessory)
      }
      if stream.bounds.width <= 0 {
        host.view.layoutIfNeeded()
      }
    }
    if state.visible {
      stream.setTopClearance(barsBottom)
    }
    stream.setBlocked(blocked)
    stream.applyLayout(state)
    if state.frame == nil, !state.visible, state.underlay == true, let progress = currentBackProgress {
      stream.setBackProgress(progress)
    }
    if state.frame == nil,
       state.visible,
       !wasVisible,
       var transition = activeTransition,
       !transition.outgoingStreamKeys.contains(state.key),
       !transition.animatedIncomingStreamKeys.contains(state.key)
    {
      let elapsed = max(0, CACurrentMediaTime() - transition.startTime)
      if elapsed < min(0.25, transition.duration) {
        transition.animatedIncomingStreamKeys.insert(state.key)
        activeTransition = transition
        let remaining = max(0.05, transition.duration - elapsed)
        let frac = CGFloat(elapsed / max(0.001, transition.duration))
        if transition.kind == "push" {
          stream.animateSlideIn(fromShare: max(0, 1 - frac), duration: remaining)
        } else {
          let startShare = min(1, transition.from + frac * (1 - transition.from))
          stream.animateRevealAsUnderlay(fromShare: startShare, duration: remaining)
        }
      }
    }
    if state.visible {
      composers[state.key]?.publishMetrics()
      if state.frame == nil {
        observeContentScroll()
      }
    }
  }

  /// Content lane. Returns false when native cannot apply the delta (its
  /// baseline differs), asking Web to re-send a full snapshot.
  func applyMessageStreamContent(_ patch: MessageStreamSync) -> Bool {
    let stream = messageStreams[patch.key] ?? {
      let created = makeMessageStream(key: patch.key)
      messageStreams[patch.key] = created
      return created
    }()
    return stream.applyContent(patch)
  }

  private func makeMessageStream(key: String) -> MessageStreamView {
    let stream = MessageStreamView(key: key)
    stream.onEvent = { [weak self] event in self?.onMessageStreamEvent?(event) }
    stream.onTapBackground = { [weak self] pointInWindow in
      guard let self else { return }
      let pt = self.view.convert(pointInWindow, from: nil)
      if self.editingComposer?.endsEditing(at: pt) == true {
        self.editingComposer?.endEditing()
      }
    }
    stream.canBeginEdgeBack = { [weak self] in
      guard let self else { return false }
      return !self.blocked && self.activeTransition == nil && self.pageBar.state?.back != nil
    }
    stream.onEdgeBack = { [weak self, weak stream] pan in
      guard let self, let stream else { return }
      self.handleStreamEdgeBack(pan, stream: stream)
    }
    stream.presenter = self
    return stream
  }

  /// Removes the native message stream for `key`; without a key, every one.
  func removeMessageStream(key: String?) {
    for (candidate, stream) in messageStreams where key == nil || candidate == key {
      stream.remove()
      messageStreams[candidate] = nil
    }
  }

  /// Removes the composer for draft `key`; without a key, every one.
  func removeComposer(key: String?) {
    for (candidate, composer) in composers where key == nil || candidate == key {
      composer.remove()
      composers[candidate] = nil
    }
  }

  func setComposerText(key: String, text: String, caret: Int, focus: Bool) {
    composers[key]?.setText(key: key, text: text, caret: caret, focus: focus)
  }

  func showSelectionBar(_ state: SelectionBarState) {
    selectionBar.install(in: view, area: pageArea)
    selectionBar.isHidden = blocked
    selectionBar.apply(state)
    for composer in composers.values { composer.setSteppedAside(true) }
  }

  /// Removes the selection bar if it shows pane `key`, or whatever it shows
  /// without one; the composer comes back.
  func removeSelectionBar(key: String?) {
    guard selectionBar.state != nil, key == nil || selectionBar.state?.key == key else { return }
    selectionBar.remove()
    for composer in composers.values { composer.setSteppedAside(false) }
  }

  func tabBarController(
    _ tabBarController: UITabBarController, shouldSelect viewController: UIViewController
  ) -> Bool {
    guard !session.isEmpty, !blocked else { return false }
    let index = viewController.tabBarItem.tag
    onIntent?([
      "session": session, "modalVersion": modalVersion, "kind": "tab", "target": names[index],
    ])
    // Re-tapping the current tab is the page's own pop-to-root; nothing moves.
    guard index != selectedIndex, let host = page(index) else { return false }
    // UIKit animates the selection only when it makes it itself; one set from
    // sync after the round trip jumps. Sync stays the authority: it confirms
    // this index, or puts the previous one back when the page refuses.
    attachContent(to: host)
    return true
  }

  /// The Me tab shows the viewer's avatar; without one it keeps the asset glyph.
  func setAvatar(_ image: UIImage?) {
    guard let item = viewControllers?[3].tabBarItem else { return }
    guard let image else {
      item.image = UIImage(named: "NavigationMe")
      item.selectedImage = UIImage(named: "NavigationMeSelected")
      return
    }
    let avatar = Self.circularTabImage(image)
    item.image = avatar
    item.selectedImage = avatar
  }

  /// UIKit tints template images; an avatar keeps its own pixels. The glass
  /// selection platter alone marks the selected tab.
  private static func circularTabImage(_ image: UIImage) -> UIImage {
    let side: CGFloat = 26
    let bounds = CGRect(x: 0, y: 0, width: side, height: side)
    let rendered = UIGraphicsImageRenderer(size: bounds.size).image { _ in
      UIBezierPath(ovalIn: bounds).addClip()
      let scale = max(side / image.size.width, side / image.size.height)
      let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
      image.draw(
        in: CGRect(
          x: bounds.midX - size.width / 2, y: bounds.midY - size.height / 2,
          width: size.width, height: size.height))
    }
    return rendered.withRenderingMode(.alwaysOriginal)
  }
}

/// A tab's page: an empty host for the web content and its navigation item.
final class PageHost: UIViewController {
  init() {
    super.init(nibName: nil, bundle: nil)
    // Back is the page's own control; the system button never shows.
    navigationItem.hidesBackButton = true
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
  }
}
