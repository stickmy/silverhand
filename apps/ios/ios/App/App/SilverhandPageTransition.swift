import UIKit

enum PageTransitionKind: String {
  case push
  case back
}

/// Shared timing, parallax, and gesture thresholds matching web `PageStack`
/// (`380ms` cubic-bezier `(0.32, 0.72, 0, 1)` and `-30%` underlay parallax).
enum PageTransitionCurve {
  static let baseDuration: TimeInterval = 0.38
  static let minDurationShare: Double = 0.3
  static let parallaxShare: CGFloat = 0.3
  static let commitShareThreshold: CGFloat = 0.5
  static let flickVelocityThreshold: CGFloat = 300
  static let flickMinShare: CGFloat = 0.05
  static let catchUpWindowLimit: TimeInterval = 0.25
  static let minCatchUpDuration: TimeInterval = 0.05
  static let barFadeCapDuration: TimeInterval = 0.25

  static func clampShare(_ value: CGFloat) -> CGFloat {
    min(1, max(0, value))
  }

  static func makeAnimator(duration: TimeInterval) -> UIViewPropertyAnimator {
    UIViewPropertyAnimator(
      duration: duration,
      controlPoint1: CGPoint(x: 0.32, y: 0.72),
      controlPoint2: CGPoint(x: 0, y: 1)
    )
  }

  static var mediaTimingFunction: CAMediaTimingFunction {
    CAMediaTimingFunction(controlPoints: 0.32, 0.72, 0, 1)
  }

  static func scaledDuration(for distanceShare: CGFloat) -> TimeInterval {
    baseDuration * max(minDurationShare, Double(clampShare(distanceShare)))
  }

  static func shouldCommitSwipe(
    share: CGFloat,
    velocityX: CGFloat,
    ended: Bool
  ) -> Bool {
    guard ended else {
      return false
    }
    if share > commitShareThreshold {
      return true
    }
    return velocityX > flickVelocityThreshold && share > flickMinShare
  }
}

/// Drives push, pop-underlay reveal, and interactive edge-swipe transforms on
/// a compact native overlay (`MessageStreamView` or `ComposerView` + companions).
@MainActor
final class PageOverlayMotion {
  private var animator: UIViewPropertyAnimator?
  private var revealMask: CALayer?

  func clearVisuals(on primary: UIView, companions: [UIView] = []) {
    animator?.stopAnimation(true)
    animator = nil
    primary.layer.removeAllAnimations()
    revealMask?.removeAllAnimations()
    primary.layer.mask = nil
    revealMask = nil
    primary.transform = .identity
    primary.alpha = 1
    for companion in companions {
      companion.transform = .identity
    }
  }

  func animateSlideIn(
    primary: UIView,
    companions: [UIView] = [],
    travelWidth: CGFloat,
    fromShare: CGFloat,
    duration: TimeInterval
  ) {
    guard travelWidth > 0 else {
      return
    }
    clearVisuals(on: primary, companions: companions)
    let clamped = PageTransitionCurve.clampShare(fromShare)
    let startTransform = CGAffineTransform(translationX: travelWidth * clamped, y: 0)
    applyTransform(startTransform, to: primary, companions: companions)

    let nextAnimator = PageTransitionCurve.makeAnimator(duration: duration)
    nextAnimator.addAnimations { [weak self, weak primary] in
      guard let self, let primary else {
        return
      }
      self.applyTransform(.identity, to: primary, companions: companions)
    }
    nextAnimator.addCompletion { [weak self, weak primary] _ in
      guard let self, let primary else {
        return
      }
      self.applyTransform(.identity, to: primary, companions: companions)
      self.animator = nil
    }
    animator = nextAnimator
    nextAnimator.startAnimation()
  }

  /// Reveals `primary` as the `-30%` parallax underlay behind a leaving web page.
  /// `layer.mask` clips at the leaving page's leading edge (`screenWidth * share`)
  /// in `primary`'s local coordinates so the web page visually occludes it.
  func animateRevealAsUnderlay(
    primary: UIView,
    companions: [UIView] = [],
    screenWidth: CGFloat,
    fromShare: CGFloat,
    duration: TimeInterval
  ) {
    let boundsWidth = primary.bounds.width
    let boundsHeight = primary.bounds.height
    guard screenWidth > 0, boundsWidth > 0, boundsHeight > 0 else {
      return
    }
    clearVisuals(on: primary, companions: companions)

    let clamped = PageTransitionCurve.clampShare(fromShare)
    let startTx = -screenWidth * PageTransitionCurve.parallaxShare * (1 - clamped)
    let startClipWidth = Self.underlayClipWidth(
      for: primary,
      screenWidth: screenWidth,
      share: clamped,
      translationX: startTx
    )
    let startTransform = CGAffineTransform(translationX: startTx, y: 0)
    applyTransform(startTransform, to: primary, companions: companions)

    let mask = makeOrReuseMask(on: primary, width: boundsWidth, height: boundsHeight)
    let clipAnimation = CABasicAnimation(keyPath: "bounds.size.width")
    clipAnimation.fromValue = startClipWidth
    clipAnimation.toValue = boundsWidth
    clipAnimation.duration = duration
    clipAnimation.timingFunction = PageTransitionCurve.mediaTimingFunction
    mask.add(clipAnimation, forKey: "revealClip")

    let nextAnimator = PageTransitionCurve.makeAnimator(duration: duration)
    nextAnimator.addAnimations { [weak self, weak primary] in
      guard let self, let primary else {
        return
      }
      self.applyTransform(.identity, to: primary, companions: companions)
    }
    nextAnimator.addCompletion { [weak self, weak primary] _ in
      guard let self, let primary else {
        return
      }
      self.applyTransform(.identity, to: primary, companions: companions)
      if primary.layer.mask === mask {
        primary.layer.mask = nil
      }
      if self.revealMask === mask {
        self.revealMask = nil
      }
      self.animator = nil
    }
    animator = nextAnimator
    nextAnimator.startAnimation()
  }

  func applyForegroundProgress(
    _ progress: CGFloat,
    to primary: UIView,
    companions: [UIView] = [],
    travelWidth: CGFloat
  ) {
    if primary.layer.mask != nil {
      primary.layer.mask = nil
      revealMask = nil
    }
    let clamped = PageTransitionCurve.clampShare(progress)
    let translation = CGAffineTransform(translationX: travelWidth * clamped, y: 0)
    applyTransform(translation, to: primary, companions: companions)
  }

  func applyUnderlayProgress(
    _ progress: CGFloat,
    to primary: UIView,
    screenWidth: CGFloat
  ) {
    let boundsWidth = primary.bounds.width
    let boundsHeight = primary.bounds.height
    guard screenWidth > 0, boundsWidth > 0, boundsHeight > 0 else {
      return
    }
    let clamped = PageTransitionCurve.clampShare(progress)
    let translationX = -screenWidth * PageTransitionCurve.parallaxShare * (1 - clamped)
    let clipWidth = Self.underlayClipWidth(
      for: primary,
      screenWidth: screenWidth,
      share: clamped,
      translationX: translationX
    )
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let mask = makeOrReuseMask(on: primary, width: clipWidth, height: boundsHeight)
    mask.bounds = CGRect(x: 0, y: 0, width: clipWidth, height: boundsHeight)
    primary.transform = CGAffineTransform(translationX: translationX, y: 0)
    CATransaction.commit()
  }

  func animateCancelForeground(
    primary: UIView,
    companions: [UIView] = [],
    duration: TimeInterval
  ) {
    animator?.stopAnimation(true)
    let nextAnimator = PageTransitionCurve.makeAnimator(duration: duration)
    nextAnimator.addAnimations { [weak self, weak primary] in
      guard let self, let primary else {
        return
      }
      self.applyTransform(.identity, to: primary, companions: companions)
    }
    nextAnimator.addCompletion { [weak self, weak primary] _ in
      guard let self, let primary else {
        return
      }
      self.applyTransform(.identity, to: primary, companions: companions)
      self.animator = nil
    }
    animator = nextAnimator
    nextAnimator.startAnimation()
  }

  func animateCancelUnderlay(
    primary: UIView,
    screenWidth: CGFloat,
    fromShare: CGFloat,
    duration: TimeInterval
  ) {
    let boundsWidth = primary.bounds.width
    let boundsHeight = primary.bounds.height
    guard screenWidth > 0, boundsWidth > 0, boundsHeight > 0 else {
      return
    }
    animator?.stopAnimation(true)

    let clamped = PageTransitionCurve.clampShare(fromShare)
    let startTx = -screenWidth * PageTransitionCurve.parallaxShare * (1 - clamped)
    let endTx = -screenWidth * PageTransitionCurve.parallaxShare
    let startClipWidth = Self.underlayClipWidth(
      for: primary,
      screenWidth: screenWidth,
      share: clamped,
      translationX: startTx
    )
    let endClipWidth = Self.underlayClipWidth(
      for: primary,
      screenWidth: screenWidth,
      share: 0,
      translationX: endTx
    )

    let mask = makeOrReuseMask(on: primary, width: endClipWidth, height: boundsHeight)
    mask.bounds = CGRect(x: 0, y: 0, width: endClipWidth, height: boundsHeight)

    let clipAnimation = CABasicAnimation(keyPath: "bounds.size.width")
    clipAnimation.fromValue = startClipWidth
    clipAnimation.toValue = endClipWidth
    clipAnimation.duration = duration
    clipAnimation.timingFunction = PageTransitionCurve.mediaTimingFunction
    mask.add(clipAnimation, forKey: "cancelRevealClip")

    let nextAnimator = PageTransitionCurve.makeAnimator(duration: duration)
    nextAnimator.addAnimations { [weak primary] in
      primary?.transform = CGAffineTransform(translationX: endTx, y: 0)
    }
    nextAnimator.addCompletion { [weak self] _ in
      self?.animator = nil
    }
    animator = nextAnimator
    nextAnimator.startAnimation()
  }

  private func applyTransform(
    _ transform: CGAffineTransform,
    to primary: UIView,
    companions: [UIView]
  ) {
    primary.transform = transform
    for companion in companions {
      companion.transform = transform
    }
  }

  private func makeOrReuseMask(
    on primary: UIView,
    width: CGFloat,
    height: CGFloat
  ) -> CALayer {
    if let existing = revealMask {
      if primary.layer.mask !== existing {
        primary.layer.mask = existing
      }
      return existing
    }
    let mask = CALayer()
    mask.backgroundColor = UIColor.black.cgColor
    mask.anchorPoint = .zero
    mask.position = .zero
    mask.bounds = CGRect(x: 0, y: 0, width: width, height: height)
    primary.layer.mask = mask
    revealMask = mask
    return mask
  }

  private static func underlayClipWidth(
    for primary: UIView,
    screenWidth: CGFloat,
    share: CGFloat,
    translationX: CGFloat
  ) -> CGFloat {
    let visibleRightInSelf = screenWidth * share - (primary.frame.minX + translationX)
    return max(0, min(primary.bounds.width, visibleRightInSelf))
  }
}

/// Snapshots of the leaving page's chrome during an interactive edge swipe or
/// cross-page transition: the shared navigation bar cross-fades in place while
/// the page's own accessory strip slides horizontally with the leaving page.
struct SwipeBarSnapshots {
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

/// Coordinates interactive edge-swipe progress, optimistic native back commits,
/// bar/accessory snapshot choreography, and phase-locked incoming/outgoing
/// compact overlays (`MessageStreamView` and `ComposerView`).
@MainActor
final class PageTransitionCoordinator {
  private struct ActiveTransition {
    let id: Int
    let kind: PageTransitionKind
    let from: CGFloat
    let duration: TimeInterval
    let startTime: CFTimeInterval
    let outgoingStreamKeys: Set<String>
    let outgoingComposerKeys: Set<String>
    var isOptimisticSwipeCommit: Bool
    var animatedIncomingStreamKeys: Set<String> = []
    var animatedIncomingComposerKeys: Set<String> = []
    var overlay: UIView?
    var accessoryOverlay: UIView?
    var animator: UIViewPropertyAnimator?
  }

  private struct CatchUpTiming {
    let kind: PageTransitionKind
    let startShare: CGFloat
    let remainingDuration: TimeInterval
  }

  private var swiping = SwipeBarSnapshots()
  private var swipeBarsHidden = false
  private(set) var currentBackProgress: CGFloat?
  private var cancelSwipeAnimator: UIViewPropertyAnimator?
  private var transitionSeq = 0
  private var activeTransition: ActiveTransition?

  var isTransitionActive: Bool {
    activeTransition != nil
  }

  // MARK: - Bar Snapshots & Cross-Fade

  func prepareBarTransition(
    in rootView: UIView,
    tabBar: UIView,
    stack: UINavigationController,
    accessory: PageAccessory,
    fade: Bool
  ) -> SwipeBarSnapshots {
    let leaving: SwipeBarSnapshots
    if fade {
      if swiping.isEmpty {
        leaving = snapshotBars(of: stack, accessory: accessory, in: rootView, below: tabBar)
      } else {
        leaving = swiping
      }
      swipeBarsHidden = false
    } else {
      leaving = SwipeBarSnapshots()
      endSwipe(stack: stack, accessory: accessory)
    }
    swiping = SwipeBarSnapshots()
    return leaving
  }

  func animateBarCrossFade(
    leaving: SwipeBarSnapshots,
    arrivingBar: UINavigationBar,
    slideWidth: CGFloat
  ) {
    let isBackTransition = activeTransition?.kind == .back
    let transitionDuration = activeTransition.map { max(0.12, $0.duration) } ?? 0.25
    arrivingBar.layer.opacity = 0

    if let accessoryImage = leaving.accessory {
      let accessoryAnimator = PageTransitionCurve.makeAnimator(duration: transitionDuration)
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

    let fadeDuration = min(PageTransitionCurve.barFadeCapDuration, transitionDuration)
    UIView.animate(
      withDuration: fadeDuration,
      delay: 0,
      options: [.allowUserInteraction]
    ) {
      arrivingBar.layer.opacity = 1
      leaving.navigationBar?.alpha = 0
    } completion: { _ in
      arrivingBar.layer.opacity = 1
      leaving.navigationBar?.removeFromSuperview()
    }
  }

  // MARK: - Interactive Edge Swipe

  func setBackProgress(
    _ progress: CGFloat?,
    in rootView: UIView,
    tabBar: UIView,
    stack: UINavigationController,
    accessory: PageAccessory,
    composers: Dictionary<String, ComposerView>.Values,
    streams: Dictionary<String, MessageStreamView>.Values,
    selectionBar: SelectionBarView,
    blocked: Bool
  ) {
    currentBackProgress = progress
    if progress != nil {
      cancelSwipeAnimator?.stopAnimation(true)
      cancelSwipeAnimator = nil
    } else if activeTransition?.isOptimisticSwipeCommit == true {
      // A leave guard in JS declined Back after native optimistically began sliding.
      cancelTransition(streams: streams, composers: composers, blocked: blocked)
    }

    if progress != nil || activeTransition == nil {
      for composer in composers {
        composer.setBackProgress(progress)
      }
      for stream in streams {
        stream.setBackProgress(progress)
      }
      selectionBar.setBackProgress(progress)
    }

    guard let progress else {
      endSwipe(stack: stack, accessory: accessory)
      return
    }

    if swiping.isEmpty && !swipeBarsHidden {
      swiping = snapshotBars(of: stack, accessory: accessory, in: rootView, below: tabBar)
      guard !swiping.isEmpty else {
        return
      }
      // Hide, never fade: glass bar buttons whose layer opacity returns from 0
      // can come back without their backdrop. Hiding the bar view leaves the
      // controller's own hidden state, and so every page's layout, untouched.
      swipeBarsHidden = true
      stack.navigationBar.isHidden = true
      accessory.setSwipeHidden(true)
    }

    let clamped = PageTransitionCurve.clampShare(progress)
    let slideX = rootView.bounds.width * clamped
    swiping.navigationBar?.alpha = 1 - clamped
    swiping.accessory?.transform = CGAffineTransform(translationX: slideX, y: 0)
  }

  func animateSwipeCancel(
    fromShare share: CGFloat,
    duration: TimeInterval,
    streams: Dictionary<String, MessageStreamView>.Values,
    composers: Dictionary<String, ComposerView>.Values,
    selectionBar: SelectionBarView,
    onCompleted: @escaping () -> Void
  ) {
    for stream in streams {
      stream.animateCancelBack(fromShare: share, duration: duration)
    }
    for composer in composers {
      composer.animateCancelBack(duration: duration)
    }
    let animator = PageTransitionCurve.makeAnimator(duration: duration)
    animator.addAnimations { [weak self] in
      guard let self else {
        return
      }
      selectionBar.transform = .identity
      self.swiping.navigationBar?.alpha = 1
      self.swiping.accessory?.transform = .identity
    }
    animator.addCompletion { [weak self] position in
      guard let self else {
        return
      }
      self.cancelSwipeAnimator = nil
      if position == .end {
        onCompleted()
      }
    }
    cancelSwipeAnimator = animator
    animator.startAnimation()
  }

  func stopCancelAnimation() {
    cancelSwipeAnimator?.stopAnimation(true)
    cancelSwipeAnimator = nil
  }

  // MARK: - Page Stack Push / Back Transitions

  func beginTransition(
    kind: PageTransitionKind,
    from: CGFloat,
    duration: TimeInterval,
    optimisticSwipeCommit: Bool,
    hostView: UIView,
    rootWidth: CGFloat,
    contentView: UIView,
    accessory: PageAccessory,
    streams: [String: MessageStreamView],
    composers: [String: ComposerView],
    blocked: Bool
  ) {
    if !optimisticSwipeCommit,
       kind == .back,
       var running = activeTransition,
       running.isOptimisticSwipeCommit,
       running.kind == .back
    {
      running.isOptimisticSwipeCommit = false
      activeTransition = running
      return
    }

    cancelTransition(streams: streams.values, composers: composers.values, blocked: blocked)
    stopCancelAnimation()
    currentBackProgress = nil

    let hostBounds = hostView.bounds
    let width = hostBounds.width
    let height = hostBounds.height
    guard !UIAccessibility.isReduceMotionEnabled,
          duration > 0,
          width > 0,
          height > 0
    else {
      return
    }

    let outgoingStreams = streams.filter { _, stream in
      stream.layoutFrame == nil && stream.streamVisible && !stream.isHidden && stream.window != nil
    }
    let outgoingComposers = composers.filter { _, composer in
      composer.state?.frame == nil && !composer.isHidden && composer.window != nil
    }
    let underlayStreams: [String: MessageStreamView]
    if kind == .back {
      underlayStreams = streams.filter { _, stream in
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
    let clampedFrom = PageTransitionCurve.clampShare(from)
    var transition = ActiveTransition(
      id: id,
      kind: kind,
      from: clampedFrom,
      duration: duration,
      startTime: CACurrentMediaTime(),
      outgoingStreamKeys: Set(outgoingStreams.keys),
      outgoingComposerKeys: Set(outgoingComposers.keys),
      isOptimisticSwipeCommit: optimisticSwipeCommit
    )

    for (underlayKey, underlayStream) in underlayStreams {
      transition.animatedIncomingStreamKeys.insert(underlayKey)
      underlayStream.animateRevealAsUnderlay(fromShare: clampedFrom, duration: duration)
    }

    let accessorySlideSnapshot: UIView?
    if kind == .back, let existingAccessory = swiping.accessory {
      swiping.accessory = nil
      accessorySlideSnapshot = existingAccessory
    } else {
      accessorySlideSnapshot = nil
    }

    if !outgoingStreams.isEmpty || !outgoingComposers.isEmpty || accessorySlideSnapshot != nil {
      switch kind {
      case .push:
        startPushOverlayTransition(
          id: id,
          transition: &transition,
          hostView: hostView,
          contentView: contentView,
          accessory: accessory,
          outgoingStreams: outgoingStreams,
          outgoingComposers: outgoingComposers,
          duration: duration
        )
      case .back:
        startBackOverlayTransition(
          id: id,
          transition: &transition,
          hostView: hostView,
          rootWidth: rootWidth,
          contentView: contentView,
          accessory: accessory,
          outgoingStreams: outgoingStreams,
          outgoingComposers: outgoingComposers,
          underlayStreams: underlayStreams,
          accessorySlideSnapshot: accessorySlideSnapshot,
          duration: duration
        )
      }
      return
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

  func cancelTransition(
    streams: Dictionary<String, MessageStreamView>.Values,
    composers: Dictionary<String, ComposerView>.Values,
    blocked: Bool
  ) {
    guard let current = activeTransition else {
      return
    }
    activeTransition = nil
    current.animator?.stopAnimation(true)
    current.overlay?.removeFromSuperview()
    current.accessoryOverlay?.removeFromSuperview()
    for stream in streams {
      stream.clearTransitionVisuals()
      stream.refreshVisibility()
    }
    for composer in composers {
      composer.clearTransitionVisuals()
      if composer.state != nil {
        composer.setBlocked(blocked)
      }
    }
  }

  // MARK: - Incoming Overlay Phase Alignment

  func orderStreamRelativeToActiveOverlay(
    _ stream: MessageStreamView,
    visible: Bool,
    in hostView: UIView
  ) {
    guard let active = activeTransition,
          let overlay = active.overlay,
          overlay.superview === hostView
    else {
      return
    }
    switch active.kind {
    case .back:
      hostView.bringSubviewToFront(overlay)
    case .push:
      if visible {
        hostView.insertSubview(stream, aboveSubview: overlay)
      }
    }
  }

  func animateIncomingComposerIfNeeded(_ composer: ComposerView, key: String) {
    guard var active = activeTransition,
          !active.outgoingComposerKeys.contains(key),
          !active.animatedIncomingComposerKeys.contains(key),
          let timing = catchUpTiming(for: active)
    else {
      return
    }
    active.animatedIncomingComposerKeys.insert(key)
    activeTransition = active
    switch timing.kind {
    case .push:
      composer.animateSlideIn(fromShare: timing.startShare, duration: timing.remainingDuration)
    case .back:
      composer.animateRevealAsUnderlay(
        fromShare: timing.startShare,
        duration: timing.remainingDuration
      )
    }
  }

  func animateIncomingStreamIfNeeded(_ stream: MessageStreamView, key: String) {
    guard var active = activeTransition,
          !active.outgoingStreamKeys.contains(key),
          !active.animatedIncomingStreamKeys.contains(key),
          let timing = catchUpTiming(for: active)
    else {
      return
    }
    active.animatedIncomingStreamKeys.insert(key)
    activeTransition = active
    switch timing.kind {
    case .push:
      stream.animateSlideIn(fromShare: timing.startShare, duration: timing.remainingDuration)
    case .back:
      stream.animateRevealAsUnderlay(
        fromShare: timing.startShare,
        duration: timing.remainingDuration
      )
    }
  }

  // MARK: - Private Helpers

  private func catchUpTiming(for active: ActiveTransition) -> CatchUpTiming? {
    let elapsed = max(0, CACurrentMediaTime() - active.startTime)
    let windowLimit = min(PageTransitionCurve.catchUpWindowLimit, active.duration)
    guard elapsed < windowLimit else {
      return nil
    }
    let remaining = max(PageTransitionCurve.minCatchUpDuration, active.duration - elapsed)
    let fraction = CGFloat(elapsed / max(0.001, active.duration))
    let startShare: CGFloat
    switch active.kind {
    case .push:
      startShare = max(0, 1 - fraction)
    case .back:
      startShare = min(1, active.from + fraction * (1 - active.from))
    }
    return CatchUpTiming(
      kind: active.kind,
      startShare: startShare,
      remainingDuration: remaining
    )
  }

  private func startPushOverlayTransition(
    id: Int,
    transition: inout ActiveTransition,
    hostView: UIView,
    contentView: UIView,
    accessory: PageAccessory,
    outgoingStreams: [String: MessageStreamView],
    outgoingComposers: [String: ComposerView],
    duration: TimeInterval
  ) {
    let hostBounds = hostView.bounds
    let width = hostBounds.width
    let height = hostBounds.height

    let clipContainer = UIView(frame: hostBounds)
    clipContainer.clipsToBounds = true
    clipContainer.isUserInteractionEnabled = false

    let innerWrap = UIView(frame: hostBounds)
    innerWrap.isUserInteractionEnabled = false
    clipContainer.addSubview(innerWrap)

    for stream in outgoingStreams.values {
      appendIdentitySnapshot(of: stream, into: innerWrap, relativeTo: hostView, restoreTransform: true)
      stream.isHidden = true
    }
    for composer in outgoingComposers.values {
      appendIdentitySnapshot(of: composer, into: innerWrap, relativeTo: hostView, restoreTransform: true)
      composer.isHidden = true
    }

    hostView.insertSubview(clipContainer, aboveSubview: contentView)
    if accessory.superview === hostView {
      hostView.bringSubviewToFront(accessory)
    }

    let parallaxShift = -width * PageTransitionCurve.parallaxShare
    let animator = PageTransitionCurve.makeAnimator(duration: duration)
    animator.addAnimations {
      clipContainer.frame = CGRect(x: 0, y: 0, width: 0, height: height)
      innerWrap.transform = CGAffineTransform(translationX: parallaxShift, y: 0)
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
  }

  private func startBackOverlayTransition(
    id: Int,
    transition: inout ActiveTransition,
    hostView: UIView,
    rootWidth: CGFloat,
    contentView: UIView,
    accessory: PageAccessory,
    outgoingStreams: [String: MessageStreamView],
    outgoingComposers: [String: ComposerView],
    underlayStreams: [String: MessageStreamView],
    accessorySlideSnapshot: UIView?,
    duration: TimeInterval
  ) {
    let hostBounds = hostView.bounds
    let width = hostBounds.width
    let outgoingWrap = UIView(frame: hostBounds)
    outgoingWrap.isUserInteractionEnabled = false

    for stream in outgoingStreams.values {
      appendIdentitySnapshot(of: stream, into: outgoingWrap, relativeTo: hostView, restoreTransform: false)
      stream.clearTransitionVisuals()
      stream.isHidden = true
    }
    for composer in outgoingComposers.values {
      appendIdentitySnapshot(of: composer, into: outgoingWrap, relativeTo: hostView, restoreTransform: false)
      composer.clearTransitionVisuals()
      composer.isHidden = true
    }

    outgoingWrap.transform = CGAffineTransform(translationX: width * transition.from, y: 0)
    hostView.insertSubview(outgoingWrap, aboveSubview: contentView)
    for underlayStream in underlayStreams.values where underlayStream.superview === hostView {
      hostView.insertSubview(outgoingWrap, aboveSubview: underlayStream)
    }
    if accessory.superview === hostView {
      hostView.bringSubviewToFront(accessory)
    }

    let animator = PageTransitionCurve.makeAnimator(duration: duration)
    animator.addAnimations {
      outgoingWrap.transform = CGAffineTransform(translationX: width, y: 0)
      accessorySlideSnapshot?.transform = CGAffineTransform(translationX: rootWidth, y: 0)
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
  }

  private func appendIdentitySnapshot(
    of view: UIView,
    into container: UIView,
    relativeTo hostView: UIView,
    restoreTransform: Bool
  ) {
    let savedTransform = view.transform
    view.transform = .identity
    if let snapshot = view.snapshotView(afterScreenUpdates: false) {
      snapshot.frame = view.convert(view.bounds, to: hostView)
      container.addSubview(snapshot)
    }
    if restoreTransform {
      view.transform = savedTransform
    }
  }

  private func endSwipe(stack: UINavigationController, accessory: PageAccessory) {
    guard !swiping.isEmpty || swipeBarsHidden else {
      return
    }
    swiping.removeAll()
    swipeBarsHidden = false
    stack.navigationBar.isHidden = stack.isNavigationBarHidden
    accessory.setSwipeHidden(false)
  }

  private func snapshotBars(
    of stack: UINavigationController,
    accessory: PageAccessory,
    in rootView: UIView,
    below tabBar: UIView
  ) -> SwipeBarSnapshots {
    var snapshots = SwipeBarSnapshots()
    if !stack.isNavigationBarHidden,
       let navImage = stack.navigationBar.snapshotView(afterScreenUpdates: false)
    {
      navImage.frame = stack.navigationBar.convert(stack.navigationBar.bounds, to: rootView)
      navImage.isUserInteractionEnabled = false
      rootView.insertSubview(navImage, belowSubview: tabBar)
      snapshots.navigationBar = navImage
    }
    if accessory.window != nil,
       !accessory.isHidden,
       let accessoryImage = accessory.snapshotView(afterScreenUpdates: false)
    {
      accessoryImage.frame = accessory.convert(accessory.bounds, to: rootView)
      accessoryImage.isUserInteractionEnabled = false
      rootView.insertSubview(accessoryImage, belowSubview: tabBar)
      snapshots.accessory = accessoryImage
    }
    return snapshots
  }
}
