import UIKit

/// Shared motion curve for wide-layout native split transitions (iPad & open Duo).
/// Matches CSS `320ms cubic-bezier(0.22, 1, 0.36, 1)` so native UIKit views and
/// WebView-backed side panels move in pixel lockstep.
@MainActor
enum WideSplitMotion {
  static let duration: TimeInterval = 0.32

  static var animationsAllowed: Bool {
    UIView.areAnimationsEnabled && !UIAccessibility.isReduceMotionEnabled
  }

  static func makeAnimator(
    duration: TimeInterval = duration,
    animations: @escaping () -> Void
  ) -> UIViewPropertyAnimator {
    let timing = UICubicTimingParameters(
      controlPoint1: CGPoint(x: 0.22, y: 1.0),
      controlPoint2: CGPoint(x: 0.36, y: 1.0)
    )
    let animator = UIViewPropertyAnimator(duration: duration, timingParameters: timing)
    animator.addAnimations(animations)
    return animator
  }
}

/// Native draggable split divider sitting along the leading seam of a wide Side Panel.
@MainActor
final class PaneSplitDividerView: UIView {
  static let hitWidth: CGFloat = 20

  let paneKey: String
  var onDragBegin: ((String) -> Void)?
  var onDragChange: ((String, CGFloat) -> Void)?
  var onDragEnd: ((String, Bool) -> Void)?

  private let gripView = UIView()
  private var centerXConstraint: NSLayoutConstraint?
  private var topConstraint: NSLayoutConstraint?
  private var bottomConstraint: NSLayoutConstraint?
  private var hostConstraints: [NSLayoutConstraint] = []
  private var dragBaseX: CGFloat?

  init(paneKey: String) {
    self.paneKey = paneKey
    super.init(frame: .zero)
    backgroundColor = .clear
    isExclusiveTouch = true

    gripView.translatesAutoresizingMaskIntoConstraints = false
    gripView.isUserInteractionEnabled = false
    gripView.backgroundColor = .tertiaryLabel
    gripView.layer.cornerRadius = 2
    gripView.alpha = 0
    addSubview(gripView)

    NSLayoutConstraint.activate([
      gripView.centerXAnchor.constraint(equalTo: centerXAnchor),
      gripView.centerYAnchor.constraint(equalTo: centerYAnchor),
      gripView.widthAnchor.constraint(equalToConstant: 4),
      gripView.heightAnchor.constraint(equalToConstant: 32),
    ])

    let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
    pan.maximumNumberOfTouches = 1
    addGestureRecognizer(pan)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  func install(in host: UIView, seamX: CGFloat, topInset: CGFloat = 0, bottomInset: CGFloat = 0) {
    if superview !== host {
      clearHostConstraints()
      removeFromSuperview()
      translatesAutoresizingMaskIntoConstraints = false
      host.addSubview(self)
      let centerX = centerXAnchor.constraint(equalTo: host.leadingAnchor, constant: seamX)
      let top = topAnchor.constraint(equalTo: host.topAnchor, constant: topInset)
      let bottom = bottomAnchor.constraint(equalTo: host.bottomAnchor, constant: -bottomInset)
      let constraints = [
        centerX,
        top,
        bottom,
        widthAnchor.constraint(equalToConstant: Self.hitWidth),
      ]
      NSLayoutConstraint.activate(constraints)
      hostConstraints = constraints
      centerXConstraint = centerX
      topConstraint = top
      bottomConstraint = bottom
    } else if dragBaseX == nil {
      centerXConstraint?.constant = seamX
      topConstraint?.constant = topInset
      bottomConstraint?.constant = -bottomInset
    }
  }

  func beginDragOffset() {
    dragBaseX = centerXConstraint?.constant
  }

  func applyDragOffset(_ delta: CGFloat) {
    guard let base = dragBaseX else { return }
    centerXConstraint?.constant = base + delta
  }

  func endDragOffset() {
    dragBaseX = nil
  }

  func remove() {
    clearHostConstraints()
    removeFromSuperview()
  }

  private func clearHostConstraints() {
    NSLayoutConstraint.deactivate(hostConstraints)
    hostConstraints = []
    centerXConstraint = nil
    topConstraint = nil
    bottomConstraint = nil
  }

  private func setGripVisible(_ visible: Bool) {
    let target: CGFloat = visible ? 1 : 0
    guard abs(gripView.alpha - target) > 0.01 else { return }
    UIView.animate(withDuration: 0.12, delay: 0, options: [.beginFromCurrentState, .curveEaseOut]) {
      self.gripView.alpha = target
    }
  }

  @objc private func handlePan(_ pan: UIPanGestureRecognizer) {
    switch pan.state {
    case .began:
      setGripVisible(true)
      onDragBegin?(paneKey)
    case .changed:
      let dx = pan.translation(in: superview ?? self).x
      onDragChange?(paneKey, dx)
    case .ended:
      setGripVisible(false)
      onDragEnd?(paneKey, false)
    case .cancelled, .failed:
      setGripVisible(false)
      onDragEnd?(paneKey, true)
    default:
      break
    }
  }
}

/// Coordinates wide-layout split geometry, native sidebar collapse/expand spring
/// transitions, and live 120fps divider drags for both Sidebar↔Primary and
/// Primary↔SidePanel seams.
@MainActor
final class SplitDividerCoordinator {
  private struct ActiveSidebarDrag {
    let list: ChatListView
    let dock: ChatListDock
    let startWidth: CGFloat
    let maxAllowed: CGFloat
    var hitBound: Int
    let streams: [MessageStreamView]
    let composers: [ComposerView]
    let selectionBars: [SelectionBarView]
    let headers: [ChannelHeaderView]
  }

  private struct ActiveSidebarToggle {
    let generation: Int
    let targetVisible: Bool
    let animator: UIViewPropertyAnimator
    let list: ChatListView
    let streams: [MessageStreamView]
    let composers: [ComposerView]
    let selectionBars: [SelectionBarView]
    let headers: [ChannelHeaderView]
  }

  private struct ActivePaneDrag {
    let paneKey: String
    let divider: PaneSplitDividerView
    let startLeftWidth: CGFloat
    let startRightWidth: CGFloat
    let minLeftWidth: CGFloat
    let minRightWidth: CGFloat
    var hitBound: Int
    var lastRightWidth: CGFloat
    let leftStreams: [MessageStreamView]
    let leftComposers: [ComposerView]
    let leftSelectionBars: [SelectionBarView]
    let leftHeaders: [ChannelHeaderView]
    let rightStreams: [MessageStreamView]
    let rightComposers: [ComposerView]
    let rightSelectionBars: [SelectionBarView]
    let rightHeaders: [ChannelHeaderView]
  }

  static let primaryMinWidth: CGFloat = 320
  static let sidePaneMinWidth: CGFloat = 300

  let divider = ChatListSplitDividerView()
  private(set) var paneDividers: [String: PaneSplitDividerView] = [:]

  private var activeDrag: ActiveSidebarDrag?
  private var activeSidebarToggle: ActiveSidebarToggle?
  private var sidebarToggleGeneration: Int = 0
  private var activePaneDrag: ActivePaneDrag?
  private let boundaryFeedback = UIImpactFeedbackGenerator(style: .light)

  var isDragging: Bool {
    activeDrag != nil || activePaneDrag != nil
  }

  var isAnimatingSidebarToggle: Bool {
    activeSidebarToggle != nil
  }

  var activeSidebarToggleTarget: Bool? {
    activeSidebarToggle?.targetVisible
  }

  // MARK: - Sidebar Divider Sync

  func sync(
    in slot: PageSlotController,
    chatLists: [String: ChatListView],
    publishReserved: (CGFloat, CGFloat) -> Void
  ) {
    if let list = chatLists.values.first(where: { $0.superview === slot.view && $0.isDocked }),
      let dock = list.layoutDock
    {
      divider.install(in: slot.view, trailingOf: list, dock: dock)
      if activeSidebarToggle == nil {
        divider.isHidden = list.isHidden
        divider.alpha = 1
      }
    } else if divider.superview === slot.view {
      cancelSidebarToggle()
      endDrag(cancelled: true, publishReserved: publishReserved, onResize: nil)
      divider.remove()
    }
  }

  func syncVisibility(
    chatLists: [String: ChatListView],
    publishReserved: (CGFloat, CGFloat) -> Void
  ) {
    guard activeSidebarToggle == nil else {
      return
    }
    if let list = chatLists.values.first(where: { $0.isDocked && $0.superview != nil }) {
      divider.isHidden = list.isHidden
      if list.isHidden && activeDrag != nil {
        endDrag(cancelled: true, publishReserved: publishReserved, onResize: nil)
      }
    } else {
      divider.isHidden = true
    }
  }

  func cancelIfDragging(
    list: ChatListView,
    publishReserved: (CGFloat, CGFloat) -> Void
  ) {
    if activeSidebarToggle?.list === list {
      cancelSidebarToggle()
    }
    if activeDrag?.list === list {
      endDrag(cancelled: true, publishReserved: publishReserved, onResize: nil)
    }
  }

  func remove() {
    cancelSidebarToggle()
    divider.remove()
    for paneDivider in paneDividers.values {
      paneDivider.remove()
    }
    paneDividers.removeAll()
    activePaneDrag = nil
  }

  // MARK: - Native Sidebar Collapse / Expand Spring

  @discardableResult
  func animateSidebarToggle(
    list: ChatListView,
    targetVisible: Bool,
    dock: ChatListDock,
    in host: UIView,
    messageStreams: [String: MessageStreamView],
    composers: [String: ComposerView],
    selectionBars: [String: SelectionBarView] = [:],
    channelHeaders: [String: ChannelHeaderView]
  ) -> Bool {
    guard host.window != nil, WideSplitMotion.animationsAllowed else {
      cancelSidebarToggle()
      return false
    }

    if let running = activeSidebarToggle {
      if running.targetVisible == targetVisible {
        return true
      }
      cancelSidebarToggle()
    }

    let fullWidth = list.clampedDockWidth(list.liveDockWidth, for: dock, in: host)
    let shift = fullWidth + CGFloat(dock.gap)
    let collapsedLeading = host.safeAreaInsets.left + CGFloat(dock.leading)
    let expandedLeading = collapsedLeading + shift
    let expectedPrimaryLeading = targetVisible ? collapsedLeading : expandedLeading

    var capturedStreams: [MessageStreamView] = []
    for stream in messageStreams.values
    where stream.superview === host && !stream.isHidden && stream.layoutFrame != nil {
      if let left = stream.currentFrameLeft, abs(left - expectedPrimaryLeading) <= 12 {
        stream.beginLeadingEdgeDrag()
        stream.setDeferLayoutCommit(true)
        capturedStreams.append(stream)
      }
    }
    var capturedComposers: [ComposerView] = []
    for composer in composers.values
    where composer.superview === host && !composer.isHidden && composer.state?.frame != nil {
      if let left = composer.currentFrameLeft, abs(left - expectedPrimaryLeading) <= 12 {
        composer.beginLeadingEdgeDrag()
        capturedComposers.append(composer)
      }
    }
    var capturedSelectionBars: [SelectionBarView] = []
    for bar in selectionBars.values
    where bar.superview === host && !bar.isHidden && bar.state?.frame != nil {
      if let left = bar.currentFrameLeft, abs(left - expectedPrimaryLeading) <= 12 {
        bar.beginLeadingEdgeDrag()
        capturedSelectionBars.append(bar)
      }
    }
    var capturedHeaders: [ChannelHeaderView] = []
    for header in channelHeaders.values
    where header.superview === host && !header.isHidden {
      if let left = header.currentFrameLeft, abs(left - expectedPrimaryLeading) <= 12 {
        header.beginLeadingEdgeDrag()
        capturedHeaders.append(header)
      }
    }

    sidebarToggleGeneration += 1
    let generation = sidebarToggleGeneration

    let startWidth: CGFloat = targetVisible ? 0 : fullWidth
    let endWidth: CGFloat = targetVisible ? fullWidth : 0
    let delta: CGFloat = targetVisible ? shift : -shift

    UIView.performWithoutAnimation {
      list.beginDockTransition(initialWidth: startWidth)
      divider.install(in: host, trailingOf: list, dock: dock)
      divider.isHidden = false
      divider.alpha = targetVisible ? 0 : 1
      host.layoutIfNeeded()
    }

    let animator = WideSplitMotion.makeAnimator { [weak self, weak host] in
      guard let self, self.sidebarToggleGeneration == generation else { return }
      list.setAnimatedDockWidth(endWidth)
      self.divider.alpha = targetVisible ? 1 : 0
      for stream in capturedStreams {
        stream.applyLeadingEdgeDrag(delta: delta, animated: true)
      }
      for composer in capturedComposers {
        composer.applyLeadingEdgeDrag(delta: delta)
      }
      for bar in capturedSelectionBars {
        bar.applyLeadingEdgeDrag(delta: delta)
      }
      for header in capturedHeaders {
        header.applyLeadingEdgeDrag(delta: delta)
      }
      host?.layoutIfNeeded()
      for stream in capturedStreams {
        stream.layoutVisibleCellsForAnimation()
      }
    }

    animator.addCompletion { [weak self] _ in
      guard let self, self.sidebarToggleGeneration == generation else { return }
      self.activeSidebarToggle = nil
      list.finishDockTransition()
      self.divider.isHidden = list.isHidden
      self.divider.alpha = 1
      for stream in capturedStreams {
        stream.endLeadingEdgeDrag()
        stream.setDeferLayoutCommit(false)
      }
      for composer in capturedComposers {
        composer.endLeadingEdgeDrag()
      }
      for bar in capturedSelectionBars {
        bar.endLeadingEdgeDrag()
      }
      for header in capturedHeaders {
        header.endLeadingEdgeDrag()
      }
    }

    activeSidebarToggle = ActiveSidebarToggle(
      generation: generation,
      targetVisible: targetVisible,
      animator: animator,
      list: list,
      streams: capturedStreams,
      composers: capturedComposers,
      selectionBars: capturedSelectionBars,
      headers: capturedHeaders
    )
    animator.startAnimation()
    for stream in capturedStreams {
      stream.prelayoutVisibleRowsIfNeeded()
    }
    return true
  }

  private func cancelSidebarToggle() {
    guard let running = activeSidebarToggle else { return }
    sidebarToggleGeneration += 1
    activeSidebarToggle = nil
    running.animator.stopAnimation(true)
    running.list.finishDockTransition()
    divider.isHidden = running.list.isHidden
    divider.alpha = 1
    for stream in running.streams {
      stream.endLeadingEdgeDrag()
      stream.setDeferLayoutCommit(false)
    }
    for composer in running.composers {
      composer.endLeadingEdgeDrag()
    }
    for bar in running.selectionBars {
      bar.endLeadingEdgeDrag()
    }
    for header in running.headers {
      header.endLeadingEdgeDrag()
    }
  }

  // MARK: - Sidebar Split Drag

  func beginDrag(
    chatLists: [String: ChatListView],
    messageStreams: [String: MessageStreamView],
    composers: [String: ComposerView],
    selectionBars: [String: SelectionBarView] = [:],
    channelHeaders: [String: ChannelHeaderView]
  ) {
    cancelSidebarToggle()
    guard activeDrag == nil,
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
    var capturedSelectionBars: [SelectionBarView] = []
    for bar in selectionBars.values
    where bar.superview === host && !bar.isHidden && bar.state?.frame != nil {
      if let left = bar.currentFrameLeft, abs(left - oldDetailLeading) <= 8 {
        bar.beginLeadingEdgeDrag()
        capturedSelectionBars.append(bar)
      }
    }
    var capturedHeaders: [ChannelHeaderView] = []
    for header in channelHeaders.values
    where header.superview === host && !header.isHidden {
      if let left = header.currentFrameLeft, abs(left - oldDetailLeading) <= 8 {
        header.beginLeadingEdgeDrag()
        capturedHeaders.append(header)
      }
    }
    boundaryFeedback.prepare()
    activeDrag = ActiveSidebarDrag(
      list: list,
      dock: dock,
      startWidth: startWidth,
      maxAllowed: maxAllowed,
      hitBound: 0,
      streams: capturedStreams,
      composers: capturedComposers,
      selectionBars: capturedSelectionBars,
      headers: capturedHeaders
    )
  }

  func updateDrag(
    translationX: CGFloat,
    publishReserved: (CGFloat, CGFloat) -> Void
  ) {
    guard var drag = activeDrag, let host = drag.list.superview else {
      return
    }
    let minW = CGFloat(drag.dock.minWidth)
    let raw = drag.startWidth + translationX
    let nextWidth = drag.list.setLiveDockWidth(raw)
    let boundState = raw <= minW ? -1 : (raw >= drag.maxAllowed ? 1 : 0)
    if boundState != 0 && boundState != drag.hitBound {
      boundaryFeedback.impactOccurred(intensity: 0.45)
    }
    drag.hitBound = boundState
    activeDrag = drag

    let delta = nextWidth - drag.startWidth
    for stream in drag.streams {
      stream.applyLeadingEdgeDrag(delta: delta)
    }
    for composer in drag.composers {
      composer.applyLeadingEdgeDrag(delta: delta)
    }
    for bar in drag.selectionBars {
      bar.applyLeadingEdgeDrag(delta: delta)
    }
    for header in drag.headers {
      header.applyLeadingEdgeDrag(delta: delta)
    }
    host.layoutIfNeeded()
    publishReserved(nextWidth, CGFloat(drag.dock.gap))
  }

  func endDrag(
    cancelled: Bool,
    publishReserved: (CGFloat, CGFloat) -> Void,
    onResize: ((String, Int) -> Void)?
  ) {
    guard let drag = activeDrag else {
      return
    }
    activeDrag = nil
    let finalWidth: CGFloat
    if cancelled {
      finalWidth = drag.list.setLiveDockWidth(drag.startWidth)
      for stream in drag.streams {
        stream.applyLeadingEdgeDrag(delta: 0)
      }
      for composer in drag.composers {
        composer.applyLeadingEdgeDrag(delta: 0)
      }
      for bar in drag.selectionBars {
        bar.applyLeadingEdgeDrag(delta: 0)
      }
      for header in drag.headers {
        header.applyLeadingEdgeDrag(delta: 0)
      }
      drag.list.superview?.layoutIfNeeded()
      publishReserved(finalWidth, CGFloat(drag.dock.gap))
    } else {
      finalWidth = drag.list.liveDockWidth
    }
    for stream in drag.streams {
      stream.endLeadingEdgeDrag()
    }
    for composer in drag.composers {
      composer.endLeadingEdgeDrag()
    }
    for bar in drag.selectionBars {
      bar.endLeadingEdgeDrag()
    }
    for header in drag.headers {
      header.endLeadingEdgeDrag()
    }
    if !cancelled {
      onResize?(drag.list.key, Int(round(finalWidth)))
    }
  }

  // MARK: - Side Panel Split Dividers (Primary ↔ Side Panel & Side ↔ Side)

  func syncPaneDividers(
    in slot: PageSlotController,
    channelHeaders: [String: ChannelHeaderView],
    onDragBegin: @escaping (String) -> Void,
    onDragChange: @escaping (String, CGFloat) -> Void,
    onDragEnd: @escaping (String, Bool) -> Void
  ) {
    let slotHeaders = channelHeaders.values.filter {
      $0.superview === slot.view && !$0.isHidden && $0.state?.visible == true
    }
    let sideHeaders = slotHeaders.filter { $0.isSidePaneHeader && $0.sidePaneKey != nil }
    var activeKeys = Set<String>()

    for header in sideHeaders {
      guard let paneKey = header.sidePaneKey, let rightMinX = header.currentFrameLeft, rightMinX > 16
      else {
        continue
      }
      let leftNeighbor = slotHeaders.first(where: { other in
        guard other !== header,
          let left = other.currentFrameLeft, let width = other.currentFrameWidth
        else { return false }
        let gap = rightMinX - (left + width)
        return gap >= -4 && gap <= 20
      })
      let seamX: CGFloat
      if let leftNeighbor, let l = leftNeighbor.currentFrameLeft, let w = leftNeighbor.currentFrameWidth {
        seamX = (l + w + rightMinX) / 2
      } else {
        seamX = rightMinX
      }
      let topInset = max(0, CGFloat(header.state?.frame.top ?? 0))
      activeKeys.insert(paneKey)
      let paneDivider = paneDividers[paneKey] ?? makePaneDivider(
        paneKey: paneKey,
        onDragBegin: onDragBegin,
        onDragChange: onDragChange,
        onDragEnd: onDragEnd
      )
      paneDividers[paneKey] = paneDivider
      paneDivider.install(in: slot.view, seamX: seamX, topInset: topInset, bottomInset: 0)
      paneDivider.isHidden = false
    }

    for (paneKey, paneDivider) in paneDividers where !activeKeys.contains(paneKey) {
      if activePaneDrag?.paneKey == paneKey {
        endPaneDrag(paneKey: paneKey, cancelled: true, publishPaneWidth: { _, _, _ in })
      }
      paneDivider.remove()
      paneDividers[paneKey] = nil
    }
  }

  private func makePaneDivider(
    paneKey: String,
    onDragBegin: @escaping (String) -> Void,
    onDragChange: @escaping (String, CGFloat) -> Void,
    onDragEnd: @escaping (String, Bool) -> Void
  ) -> PaneSplitDividerView {
    let view = PaneSplitDividerView(paneKey: paneKey)
    view.onDragBegin = onDragBegin
    view.onDragChange = onDragChange
    view.onDragEnd = onDragEnd
    return view
  }

  func beginPaneDrag(
    paneKey: String,
    messageStreams: [String: MessageStreamView],
    composers: [String: ComposerView],
    selectionBars: [String: SelectionBarView] = [:],
    channelHeaders: [String: ChannelHeaderView]
  ) {
    guard activePaneDrag == nil, let paneDivider = paneDividers[paneKey],
      let host = paneDivider.superview
    else {
      return
    }
    guard
      let rightHeader = channelHeaders.values.first(where: {
        $0.superview === host && !$0.isHidden && $0.sidePaneKey == paneKey
      }),
      let seamX = rightHeader.currentFrameLeft,
      let rightWidth = rightHeader.currentFrameWidth,
      rightWidth > 0
    else {
      return
    }

    // Find the column directly to the left of `seamX` (primary or left sibling pane).
    let leftHeader = channelHeaders.values.first(where: {
      guard $0.superview === host, !$0.isHidden, $0 !== rightHeader,
        let left = $0.currentFrameLeft, let width = $0.currentFrameWidth
      else { return false }
      return abs((left + width) - seamX) <= 18
    })
    let leftWidth = leftHeader?.currentFrameWidth ?? 0
    guard leftWidth > 0 else { return }

    let leftIsPrimary = !(leftHeader?.isSidePaneHeader ?? false)
    let minLeft = leftIsPrimary ? Self.primaryMinWidth : Self.sidePaneMinWidth

    var leftStreams: [MessageStreamView] = []
    var rightStreams: [MessageStreamView] = []
    for stream in messageStreams.values
    where stream.superview === host && !stream.isHidden && stream.layoutFrame != nil {
      guard let sLeft = stream.currentFrameLeft, let sWidth = stream.currentFrameWidth else {
        continue
      }
      if abs((sLeft + sWidth) - seamX) <= 18 {
        stream.beginTrailingEdgeDrag()
        leftStreams.append(stream)
      } else if abs(sLeft - seamX) <= 18 {
        stream.beginLeadingEdgeDrag()
        rightStreams.append(stream)
      }
    }

    var leftComposers: [ComposerView] = []
    var rightComposers: [ComposerView] = []
    for composer in composers.values
    where composer.superview === host && !composer.isHidden && composer.state?.frame != nil {
      guard let cLeft = composer.currentFrameLeft, let cWidth = composer.currentFrameWidth else {
        continue
      }
      if abs((cLeft + cWidth) - seamX) <= 18 {
        composer.beginTrailingEdgeDrag()
        leftComposers.append(composer)
      } else if abs(cLeft - seamX) <= 18 {
        composer.beginLeadingEdgeDrag()
        rightComposers.append(composer)
      }
    }

    var leftSelectionBars: [SelectionBarView] = []
    var rightSelectionBars: [SelectionBarView] = []
    for bar in selectionBars.values
    where bar.superview === host && !bar.isHidden && bar.state?.frame != nil {
      guard let bLeft = bar.currentFrameLeft, let bWidth = bar.currentFrameWidth else {
        continue
      }
      if abs((bLeft + bWidth) - seamX) <= 18 {
        bar.beginTrailingEdgeDrag()
        leftSelectionBars.append(bar)
      } else if abs(bLeft - seamX) <= 18 {
        bar.beginLeadingEdgeDrag()
        rightSelectionBars.append(bar)
      }
    }

    var leftHeaders: [ChannelHeaderView] = []
    if let leftHeader {
      leftHeader.beginTrailingEdgeDrag()
      leftHeaders.append(leftHeader)
    }
    rightHeader.beginLeadingEdgeDrag()
    let rightHeaders = [rightHeader]

    paneDivider.beginDragOffset()
    boundaryFeedback.prepare()
    activePaneDrag = ActivePaneDrag(
      paneKey: paneKey,
      divider: paneDivider,
      startLeftWidth: leftWidth,
      startRightWidth: rightWidth,
      minLeftWidth: minLeft,
      minRightWidth: Self.sidePaneMinWidth,
      hitBound: 0,
      lastRightWidth: rightWidth,
      leftStreams: leftStreams,
      leftComposers: leftComposers,
      leftSelectionBars: leftSelectionBars,
      leftHeaders: leftHeaders,
      rightStreams: rightStreams,
      rightComposers: rightComposers,
      rightSelectionBars: rightSelectionBars,
      rightHeaders: rightHeaders
    )
  }

  func updatePaneDrag(
    paneKey: String,
    translationX: CGFloat,
    publishPaneWidth: (String, Int, Bool) -> Void
  ) {
    guard var drag = activePaneDrag, drag.paneKey == paneKey, let host = drag.divider.superview
    else {
      return
    }
    let minDelta = drag.minLeftWidth - drag.startLeftWidth
    let maxDelta = drag.startRightWidth - drag.minRightWidth
    let clampedDelta = round(min(max(translationX, minDelta), maxDelta))
    let boundState = translationX <= minDelta ? -1 : (translationX >= maxDelta ? 1 : 0)
    if boundState != 0 && boundState != drag.hitBound {
      boundaryFeedback.impactOccurred(intensity: 0.45)
    }
    drag.hitBound = boundState
    let nextRightWidth = drag.startRightWidth - clampedDelta
    drag.lastRightWidth = nextRightWidth
    activePaneDrag = drag

    drag.divider.applyDragOffset(clampedDelta)
    for stream in drag.leftStreams { stream.applyTrailingEdgeDrag(delta: clampedDelta) }
    for composer in drag.leftComposers { composer.applyTrailingEdgeDrag(delta: clampedDelta) }
    for bar in drag.leftSelectionBars { bar.applyTrailingEdgeDrag(delta: clampedDelta) }
    for header in drag.leftHeaders { header.applyTrailingEdgeDrag(delta: clampedDelta) }
    for stream in drag.rightStreams { stream.applyLeadingEdgeDrag(delta: clampedDelta) }
    for composer in drag.rightComposers { composer.applyLeadingEdgeDrag(delta: clampedDelta) }
    for bar in drag.rightSelectionBars { bar.applyLeadingEdgeDrag(delta: clampedDelta) }
    for header in drag.rightHeaders { header.applyLeadingEdgeDrag(delta: clampedDelta) }

    host.layoutIfNeeded()
    publishPaneWidth(paneKey, Int(round(nextRightWidth)), false)
  }

  func endPaneDrag(
    paneKey: String,
    cancelled: Bool,
    publishPaneWidth: (String, Int, Bool) -> Void
  ) {
    guard let drag = activePaneDrag, drag.paneKey == paneKey else {
      return
    }
    activePaneDrag = nil
    let finalWidth = cancelled ? drag.startRightWidth : drag.lastRightWidth
    if cancelled {
      drag.divider.applyDragOffset(0)
      for stream in drag.leftStreams { stream.applyTrailingEdgeDrag(delta: 0) }
      for composer in drag.leftComposers { composer.applyTrailingEdgeDrag(delta: 0) }
      for bar in drag.leftSelectionBars { bar.applyTrailingEdgeDrag(delta: 0) }
      for header in drag.leftHeaders { header.applyTrailingEdgeDrag(delta: 0) }
      for stream in drag.rightStreams { stream.applyLeadingEdgeDrag(delta: 0) }
      for composer in drag.rightComposers { composer.applyLeadingEdgeDrag(delta: 0) }
      for bar in drag.rightSelectionBars { bar.applyLeadingEdgeDrag(delta: 0) }
      for header in drag.rightHeaders { header.applyLeadingEdgeDrag(delta: 0) }
      drag.divider.superview?.layoutIfNeeded()
    }
    drag.divider.endDragOffset()
    for stream in drag.leftStreams { stream.endTrailingEdgeDrag() }
    for composer in drag.leftComposers { composer.endTrailingEdgeDrag() }
    for bar in drag.leftSelectionBars { bar.endTrailingEdgeDrag() }
    for header in drag.leftHeaders { header.endTrailingEdgeDrag() }
    for stream in drag.rightStreams { stream.endLeadingEdgeDrag() }
    for composer in drag.rightComposers { composer.endLeadingEdgeDrag() }
    for bar in drag.rightSelectionBars { bar.endLeadingEdgeDrag() }
    for header in drag.rightHeaders { header.endLeadingEdgeDrag() }

    publishPaneWidth(paneKey, Int(round(finalWidth)), true)
  }
}
