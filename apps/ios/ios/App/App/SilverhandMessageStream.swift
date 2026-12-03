import SilverhandNative
import UIKit

/// Native message stream: exact-height `UICollectionView` fed by the
/// background `RowLayoutEngine`.
///
/// Pipeline: a content patch updates the store → rows whose layout is missing
/// or stale are laid out off the main thread (rows near the landing viewport
/// first) → the snapshot and exact geometry are committed together → the
/// remaining rows land later as anchor-preserving height updates. Cells only
/// place precomputed layouts; nothing on the scroll path parses, typesets, or
/// runs Auto Layout.
@MainActor
final class MessageStreamView: UIView, UICollectionViewDelegate, UIGestureRecognizerDelegate {
  static let engine = RowLayoutEngine()

  var onEvent: (([String: Any]) -> Void)?
  var onTapBackground: ((CGPoint) -> Void)?
  var canBeginEdgeBack: (() -> Bool)?
  var onEdgeBack: ((UIPanGestureRecognizer) -> Void)?
  weak var presenter: UIViewController?

  let key: String
  private(set) var store: MessageStreamStore
  private(set) var layoutState: MessageStreamLayoutState?

  var layoutFrame: StreamFrame? { layoutState?.frame }
  var streamVisible: Bool { layoutState?.visible ?? false }
  var streamUnderlay: Bool { layoutState?.underlay ?? false }

  let collectionView: UICollectionView
  private let listLayout = StreamListLayout()
  private var dataSource: UICollectionViewDiffableDataSource<Int, String>!
  private let edgeBackPan = UIPanGestureRecognizer()

  private let topSpinner = UIActivityIndicatorView(style: .medium)
  private let loadingSpinner = UIActivityIndicatorView(style: .medium)
  private let emptyLabel = UILabel()
  private let jumpButton = UIButton(type: .system)
  private let jumpBackdrop: UIVisualEffectView
  private var loadingSpinnerWorkItem: DispatchWorkItem?
  private var loadingSpinnerShown = false

  private var screenConstraints: [NSLayoutConstraint] = []
  private var paneConstraints:
    (
      leading: NSLayoutConstraint, top: NSLayoutConstraint, width: NSLayoutConstraint,
      height: NSLayoutConstraint
    )?
  private var topSpinnerTopConstraint: NSLayoutConstraint!
  private var jumpBottomConstraint: NSLayoutConstraint!

  private var rawTopClearance: CGFloat = 0
  private var appliedTopClearance: CGFloat = -1
  private var bottomClearance: CGFloat = 76
  private var atBottom = true
  /// Sticky bottom-pin intent; cleared only by user scrolling or explicit row jumps.
  private var pinnedToBottom = false
  private var isProgrammaticScroll = false
  private var lastReportedTopRow: String?
  private var reachTopArmed = true
  private var reachBottomArmed = true
  private var blocked = false
  private var isInitialMount = true

  // Layout state
  private var theme: StreamTheme?
  private var layouts: [String: (key: RowLayoutEngine.ContextKey, layout: RowLayout)] = [:]
  private var viewStates: [String: RowViewState] = [:]
  private var optionsDrafts: [String: MessageOptionsDraft] = [:]
  private var layingOut = false
  private var pendingOptionsFocus: String?
  private var commitScheduled = false
  private var displayedLayouts: [String: RowLayout] = [:]
  private var lastLayoutWidth: CGFloat = 0

  private var effectiveTopClearance: CGFloat { layoutFrame == nil ? rawTopClearance : 0 }
  private var hairline: CGFloat { 1 / max(1, traitCollection.displayScale) }

  private static let atBottomThreshold: CGFloat = 24
  private static let reachEdgeThreshold: CGFloat = 280
  init(key: String) {
    self.key = key
    store = MessageStreamStore(key: key)
    collectionView = UICollectionView(frame: .zero, collectionViewLayout: listLayout)
    if #available(iOS 26.0, *) {
      jumpBackdrop = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
    } else {
      jumpBackdrop = UIVisualEffectView(effect: UIBlurEffect(style: .systemChromeMaterial))
    }
    super.init(frame: .zero)
    clipsToBounds = true

    collectionView.backgroundColor = .clear
    collectionView.alwaysBounceVertical = true
    collectionView.keyboardDismissMode = .interactive
    // The page bars and composer supply the stream's insets. A second UIKit
    // adjustment can move a stationary channel after an interactive pop.
    collectionView.contentInsetAdjustmentBehavior = .never
    collectionView.automaticallyAdjustsScrollIndicatorInsets = false
    collectionView.isPrefetchingEnabled = true
    if #available(iOS 26.0, *) {
      collectionView.topEdgeEffect.style = .soft
    }
    collectionView.delegate = self
    collectionView.register(MessageRowCell.self, forCellWithReuseIdentifier: MessageRowCell.reuseId)
    collectionView.register(DividerRowCell.self, forCellWithReuseIdentifier: DividerRowCell.reuseId)
    collectionView.register(SystemRowCell.self, forCellWithReuseIdentifier: SystemRowCell.reuseId)
    collectionView.register(
      ActivityClusterCell.self, forCellWithReuseIdentifier: ActivityClusterCell.reuseId)
    collectionView.translatesAutoresizingMaskIntoConstraints = false
    addSubview(collectionView)
    NSLayoutConstraint.activate([
      collectionView.topAnchor.constraint(equalTo: topAnchor),
      collectionView.leadingAnchor.constraint(equalTo: leadingAnchor),
      collectionView.trailingAnchor.constraint(equalTo: trailingAnchor),
      collectionView.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])

    topSpinner.hidesWhenStopped = true
    topSpinner.translatesAutoresizingMaskIntoConstraints = false
    addSubview(topSpinner)
    topSpinnerTopConstraint = topSpinner.topAnchor.constraint(equalTo: topAnchor, constant: 12)
    NSLayoutConstraint.activate([
      topSpinner.centerXAnchor.constraint(equalTo: centerXAnchor), topSpinnerTopConstraint,
    ])

    emptyLabel.font = .systemFont(ofSize: 14)
    emptyLabel.textAlignment = .center
    emptyLabel.numberOfLines = 0
    emptyLabel.isHidden = true
    emptyLabel.translatesAutoresizingMaskIntoConstraints = false
    addSubview(emptyLabel)
    NSLayoutConstraint.activate([
      emptyLabel.centerXAnchor.constraint(equalTo: centerXAnchor),
      emptyLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
      emptyLabel.leadingAnchor.constraint(greaterThanOrEqualTo: leadingAnchor, constant: 32),
      emptyLabel.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -32),
    ])

    loadingSpinner.hidesWhenStopped = true
    loadingSpinner.translatesAutoresizingMaskIntoConstraints = false
    addSubview(loadingSpinner)
    NSLayoutConstraint.activate([
      loadingSpinner.centerXAnchor.constraint(equalTo: centerXAnchor),
      loadingSpinner.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])

    setupJumpButton()
    setupDataSource()

    let bgTap = UITapGestureRecognizer(target: self, action: #selector(handleBackgroundTap(_:)))
    bgTap.cancelsTouchesInView = false
    bgTap.delegate = self
    collectionView.addGestureRecognizer(bgTap)

    edgeBackPan.addTarget(self, action: #selector(handleEdgeBack(_:)))
    edgeBackPan.delegate = self
    addGestureRecognizer(edgeBackPan)
    collectionView.panGestureRecognizer.require(toFail: edgeBackPan)
  }

  deinit {
    loadingSpinnerWorkItem?.cancel()
  }

  private func setupJumpButton() {
    jumpBackdrop.layer.cornerRadius = 18
    jumpBackdrop.clipsToBounds = true
    jumpBackdrop.isHidden = true
    jumpBackdrop.translatesAutoresizingMaskIntoConstraints = false
    jumpButton.setImage(UIImage(systemName: "arrow.down"), for: .normal)
    jumpButton.setPreferredSymbolConfiguration(
      .init(pointSize: 14, weight: .semibold), forImageIn: .normal)
    jumpButton.tintColor = .label
    jumpButton.addTarget(self, action: #selector(jumpToLatestTapped), for: .touchUpInside)
    jumpButton.translatesAutoresizingMaskIntoConstraints = false
    jumpBackdrop.contentView.addSubview(jumpButton)
    addSubview(jumpBackdrop)
    jumpBottomConstraint = jumpBackdrop.bottomAnchor.constraint(
      equalTo: bottomAnchor, constant: -(bottomClearance + 12))
    NSLayoutConstraint.activate([
      jumpButton.topAnchor.constraint(equalTo: jumpBackdrop.contentView.topAnchor),
      jumpButton.leadingAnchor.constraint(equalTo: jumpBackdrop.contentView.leadingAnchor),
      jumpButton.trailingAnchor.constraint(equalTo: jumpBackdrop.contentView.trailingAnchor),
      jumpButton.bottomAnchor.constraint(equalTo: jumpBackdrop.contentView.bottomAnchor),
      jumpBackdrop.widthAnchor.constraint(equalToConstant: 36),
      jumpBackdrop.heightAnchor.constraint(equalToConstant: 36),
      jumpBackdrop.centerXAnchor.constraint(equalTo: centerXAnchor),
      jumpBottomConstraint,
    ])
  }

  // MARK: - Cells

  private func emit(_ payload: [String: Any]) {
    var event = payload
    event["key"] = key
    onEvent?(event)
  }

  private func setupDataSource() {
    dataSource = UICollectionViewDiffableDataSource<Int, String>(collectionView: collectionView) {
      [weak self] collectionView, indexPath, rowId in
      guard let self, let theme = self.theme, let layout = self.displayedLayouts[rowId] else {
        return collectionView.dequeueReusableCell(
          withReuseIdentifier: DividerRowCell.reuseId, for: indexPath)
      }
      switch layout.kind {
      case .divider(let divider):
        let cell =
          collectionView.dequeueReusableCell(
            withReuseIdentifier: DividerRowCell.reuseId, for: indexPath) as! DividerRowCell
        cell.configure(layout: layout, divider: divider)
        return cell

      case .system(let system):
        let cell =
          collectionView.dequeueReusableCell(
            withReuseIdentifier: SystemRowCell.reuseId, for: indexPath) as! SystemRowCell
        cell.configure(
          layout: layout,
          system: system,
          theme: theme,
          hairline: self.hairline,
          onToggleExpand: { [weak self] in
            self?.toggleSystemExpanded(rowId)
          },
          onAction: { [weak self] kind, id in
            self?.emitSystemAction(kind: kind, id: id)
          },
          callbacks: self.callbacks(for: rowId)
        )
        return cell

      case .cluster(let cluster):
        let cell =
          collectionView.dequeueReusableCell(
            withReuseIdentifier: ActivityClusterCell.reuseId, for: indexPath)
          as! ActivityClusterCell
        cell.configure(layout: layout, cluster: cluster, theme: theme) { [weak self] kind, id in
          self?.emitSystemAction(kind: kind, id: id)
        }
        return cell

      case .message(let message):
        let cell =
          collectionView.dequeueReusableCell(
            withReuseIdentifier: MessageRowCell.reuseId, for: indexPath) as! MessageRowCell
        cell.configure(
          layout: layout,
          row: message,
          theme: theme,
          hairline: self.hairline,
          selectionActive: self.store.selectionActive,
          selected: self.store.isSelected(message.message.messageId),
          optionsDraft: self.optionsDrafts[rowId],
          optionsOtherOpen: self.viewStates[rowId]?.optionsOtherOpen ?? false,
          callbacks: self.callbacks(for: rowId)
        )
        cell.onLongPress = { [weak self] msgId, pt in
          self?.emit(["kind": "longPress", "messageId": msgId, "x": pt.x, "y": pt.y])
        }
        cell.onToggleSelect = { [weak self] msgId in
          self?.emit(["kind": "toggleSelect", "messageId": msgId])
        }
        cell.onTapAuthorName = { [weak self] handle in
          self?.emit(["kind": "tapAuthorName", "handle": handle])
        }
        cell.onTapAuthorAvatar = { [weak self] kind, id in
          self?.emit(["kind": "tapAuthorAvatar", "authorKind": kind, "id": id])
        }
        return cell
      }
    }
  }

  private func callbacks(for rowId: String) -> MessageCellCallbacks {
    var c = MessageCellCallbacks()
    c.onTapRef = { [weak self] refKind, id in
      self?.emit(["kind": "tapRef", "refKind": refKind, "id": id])
    }
    c.onTapAttachment = { [weak self] attId in
      self?.emit(["kind": "tapAttachment", "messageId": rowId, "attachmentId": attId])
    }
    c.onTapReaction = { [weak self] emoji in
      self?.emit(["kind": "tapReaction", "messageId": rowId, "emoji": emoji])
    }
    c.onTapLinkedTask = { [weak self] taskId in
      self?.emit(["kind": "tapLinkedTask", "taskId": taskId])
    }
    c.onTapLinkedTaskStatus = { [weak self] taskId, status in
      self?.emit(["kind": "tapLinkedTaskStatus", "taskId": taskId, "status": status])
    }
    c.onTapOption = { [weak self] optionId in
      self?.emit(["kind": "tapOption", "messageId": rowId, "optionId": optionId])
    }
    c.onSubmitOptions = { [weak self] ids, other in
      var payload: [String: Any] = ["kind": "submitOptions", "messageId": rowId, "optionIds": ids]
      if let other {
        payload["other"] = other
      }
      self?.emit(payload)
      self?.updateViewState(rowId) { $0.optionsOtherOpen = false }
    }
    c.onWithdrawAnswer = { [weak self] in
      self?.emit(["kind": "withdrawAnswer", "messageId": rowId])
    }
    c.onOptionsDraftChange = { [weak self] draft in
      self?.optionsDrafts[rowId] = draft
    }
    c.onToggleOptionsOther = { [weak self] open in
      self?.updateViewState(rowId) { $0.optionsOtherOpen = open }
      self?.pendingOptionsFocus = open ? rowId : nil
    }
    c.onTapThreadSummary = { [weak self] rootId, jumpToId in
      var payload: [String: Any] = ["kind": "tapThreadSummary", "rootMessageId": rootId]
      if let jumpToId {
        payload["jumpToMessageId"] = jumpToId
      }
      self?.emit(payload)
    }
    c.onCopyCode = { [weak self] text in
      UIPasteboard.general.string = text
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
      self?.emit(["kind": "codeCopied"])
    }
    c.onPreviewMermaidImage = { [weak self] image, title in
      guard let host = self?.presenter, let png = UIImage(cgImage: image).pngData() else { return }
      ImagePreviewController.present(
        title: title, shareLabel: NativeCopy.share, closeLabel: NativeCopy.close, from: host,
        load: { png }
      ) { _ in }
    }
    c.onToggleMermaidSource = { [weak self] index, showing in
      self?.updateViewState(rowId) { state in
        if showing {
          state.mermaidSource.insert(index)
        } else {
          state.mermaidSource.remove(index)
        }
      }
    }
    c.onToggleImageStackExpanded = { [weak self] expanded in
      self?.updateViewState(rowId) { $0.imagesExpanded = expanded }
    }
    return c
  }

  private func emitSystemAction(kind: String, id: String) {
    switch kind {
    case "task":
      emit(["kind": "tapLinkedTask", "taskId": id])
    case "message":
      emit(["kind": "tapLocateMessage", "messageId": id])
    case "channel":
      emit(["kind": "tapRef", "refKind": "channel", "id": id])
    case "conversation":
      emit(["kind": "tapRef", "refKind": "conv", "id": id])
    default:
      break
    }
  }

  private func toggleSystemExpanded(_ rowId: String) {
    let defaultExpanded =
      store.rowsById[rowId]?.systemRow?.collapsibleMarkdown?.defaultExpanded ?? false
    updateViewState(rowId) { state in
      state.systemExpanded = !(state.systemExpanded ?? defaultExpanded)
    }
  }

  private func focusOptionsField(_ rowId: String) {
    guard let ip = dataSource.indexPath(for: rowId) else { return }
    (collectionView.cellForItem(at: ip) as? MessageRowCell)?.focusOptionsOtherField()
  }

  // MARK: - Layout bookkeeping

  private func currentContext() -> RowLayoutEngine.Context? {
    guard let theme else { return nil }
    let width = collectionView.bounds.width
    guard width > 0 else { return nil }
    let env = StreamLayoutEnvironment(
      theme: theme, fonts: .uiKit,
      scale: traitCollection.displayScale > 0 ? traitCollection.displayScale : UIScreen.main.scale)
    return RowLayoutEngine.Context(
      width: width, selectionActive: store.selectionActive, env: env,
      copy: .init(collapse: NativeCopy.collapse))
  }

  private func validLayout(_ rowId: String, key: RowLayoutEngine.ContextKey) -> RowLayout? {
    guard let entry = layouts[rowId], entry.key == key,
      entry.layout.version == store.rowsById[rowId]?.version
    else { return nil }
    return entry.layout
  }

  private func request(for rowId: String) -> RowLayoutEngine.Request? {
    guard let row = store.rowsById[rowId] else { return nil }
    return RowLayoutEngine.Request(row: row, viewState: viewStates[rowId] ?? RowViewState())
  }

  private func updateViewState(_ rowId: String, _ mutate: (inout RowViewState) -> Void) {
    var state = viewStates[rowId] ?? RowViewState()
    mutate(&state)
    guard state != viewStates[rowId] ?? RowViewState() else { return }
    viewStates[rowId] = state
    layouts.removeValue(forKey: rowId)
    scheduleCommit()
  }

  // MARK: - Geometry + anchors

  private var viewportTop: CGFloat {
    collectionView.contentOffset.y + collectionView.adjustedContentInset.top
  }

  private var maxOffsetY: CGFloat {
    let inset = collectionView.adjustedContentInset
    return max(
      -inset.top, listLayout.geometry.totalHeight + inset.bottom - collectionView.bounds.height)
  }

  private func captureAnchor() -> StreamListGeometry.Anchor? {
    listLayout.geometry.anchor(viewportTop: viewportTop)
  }

  private func restore(_ anchor: StreamListGeometry.Anchor?) {
    guard let anchor, let top = listLayout.geometry.viewportTop(restoring: anchor) else { return }
    let target = min(
      maxOffsetY,
      max(-collectionView.adjustedContentInset.top, top - collectionView.adjustedContentInset.top))
    guard abs(collectionView.contentOffset.y - target) > 0.25 else { return }
    let was = isProgrammaticScroll
    isProgrammaticScroll = true
    collectionView.contentOffset.y = target
    isProgrammaticScroll = was
  }

  private var shouldStickToBottom: Bool {
    pinnedToBottom && store.restAt == .bottom && store.edges?.isAtTail == true
      && !store.order.isEmpty
  }

  // MARK: - Hosting & layout

  func install(in host: UIView, aboveView: UIView?) {
    if superview !== host {
      removeFromSuperview()
      translatesAutoresizingMaskIntoConstraints = false
      if let aboveView, aboveView.superview === host {
        host.insertSubview(self, aboveSubview: aboveView)
      } else {
        host.addSubview(self)
      }
      screenConstraints = [
        leadingAnchor.constraint(equalTo: host.safeAreaLayoutGuide.leadingAnchor),
        trailingAnchor.constraint(equalTo: host.safeAreaLayoutGuide.trailingAnchor),
        topAnchor.constraint(equalTo: host.topAnchor),
        bottomAnchor.constraint(equalTo: host.bottomAnchor),
      ]
      paneConstraints = (
        leadingAnchor.constraint(equalTo: host.leadingAnchor),
        topAnchor.constraint(equalTo: host.topAnchor),
        widthAnchor.constraint(equalToConstant: 0),
        heightAnchor.constraint(equalToConstant: 0)
      )
      appliedFrame = .none
    }
    placeFrame()
  }

  func remove() {
    removeFromSuperview()
    screenConstraints = []
    paneConstraints = nil
  }

  private enum AppliedFrame: Equatable {
    case none
    case screen
    case pane(StreamFrame)
  }

  private var appliedFrame: AppliedFrame = .none

  private func placeFrame() {
    let next: AppliedFrame = layoutFrame.map { .pane($0) } ?? .screen
    guard next != appliedFrame else { return }
    appliedFrame = next
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    if let frame = layoutFrame, let p = paneConstraints {
      NSLayoutConstraint.deactivate(screenConstraints)
      p.leading.constant = CGFloat(frame.left)
      p.top.constant = CGFloat(frame.top)
      p.width.constant = CGFloat(max(0, frame.width))
      p.height.constant = CGFloat(max(0, frame.height))
      NSLayoutConstraint.activate([p.leading, p.top, p.width, p.height])
    } else {
      if let p = paneConstraints {
        NSLayoutConstraint.deactivate([p.leading, p.top, p.width, p.height])
      }
      NSLayoutConstraint.activate(screenConstraints)
    }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    if layoutFrame == nil && !isHidden {
      applyContentInsets(preserveBottom: pinnedToBottom)
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let width = collectionView.bounds.width
    if width > 0 && abs(width - lastLayoutWidth) > 0.5 {
      lastLayoutWidth = width
      scheduleCommit()
    }
    maintainBottomPin()
  }

  func setTopClearance(_ top: CGFloat) {
    rawTopClearance = top
    let effective = effectiveTopClearance
    guard abs(appliedTopClearance - effective) > 0.5 else { return }
    appliedTopClearance = effective
    applyContentInsets(preserveBottom: pinnedToBottom)
  }

  /// Called in the same UIKit frame as the paired `ComposerView` moves.
  func updateBottomClearance(_ reserve: CGFloat, animated: Bool) {
    let target = max(16, reserve + 12)
    guard abs(bottomClearance - target) > 0.5 else { return }
    let keepBottom = pinnedToBottom
    bottomClearance = target
    let apply = {
      self.applyContentInsets(preserveBottom: keepBottom)
      self.layoutIfNeeded()
    }
    if animated {
      UIView.animate(
        withDuration: 0.25, delay: 0, options: [.beginFromCurrentState, .curveEaseOut],
        animations: apply)
    } else {
      apply()
    }
  }

  private func applyContentInsets(preserveBottom: Bool) {
    let top = effectiveTopClearance
    let safeArea = layoutFrame == nil ? collectionView.safeAreaInsets : .zero
    let inset = UIEdgeInsets(
      top: max(top, safeArea.top) + 8,
      left: 0,
      bottom: max(bottomClearance, safeArea.bottom),
      right: 0
    )
    let was = isProgrammaticScroll
    isProgrammaticScroll = true
    collectionView.contentInset = inset
    collectionView.verticalScrollIndicatorInsets = inset
    topSpinnerTopConstraint.constant = top + 12
    jumpBottomConstraint.constant = -(bottomClearance + 12)
    isProgrammaticScroll = was
    if preserveBottom && store.restAt == .bottom && store.edges?.isAtTail == true
      && !store.order.isEmpty
    {
      scrollToBottom(animated: false)
    }
  }

  private func maintainBottomPin() {
    guard !isHidden,
      !isProgrammaticScroll,
      shouldStickToBottom,
      collectionView.bounds.height > 1,
      !collectionView.isDragging,
      !collectionView.isTracking,
      !collectionView.isDecelerating,
      abs(collectionView.contentOffset.y - maxOffsetY) > 1
    else { return }
    scrollToBottom(animated: false)
  }

  // MARK: - Lanes

  /// Geometry lane (latest-wins).
  func applyLayout(_ state: MessageStreamLayoutState) {
    let wasHidden = isHidden
    layoutState = state
    placeFrame()
    updateVisibility()
    if !isHidden && abs(appliedTopClearance - effectiveTopClearance) > 0.5 {
      appliedTopClearance = effectiveTopClearance
      applyContentInsets(preserveBottom: pinnedToBottom)
    }
    // Returning from a pushed page: re-confirm exact bottom alignment once visible again.
    if wasHidden && !isHidden && shouldStickToBottom {
      scrollToBottom(animated: false)
    }
  }

  /// Content lane. Returns false when the patch's base does not match the
  /// acknowledged revision (Web must re-send a full snapshot).
  func applyContent(_ patch: MessageStreamSync) -> Bool {
    guard case .applied(_, _, let chromeChanged) = store.apply(patch) else { return false }
    if let removes = patch.removes {
      for id in removes {
        viewStates.removeValue(forKey: id)
        optionsDrafts.removeValue(forKey: id)
        layouts.removeValue(forKey: id)
      }
    }
    if chromeChanged {
      applyChrome()
    }
    scheduleCommit()
    return true
  }

  private func applyChrome() {
    if let palette = store.palette {
      let next = StreamTheme(palette: palette)
      if next != theme {
        theme = next
        backgroundColor = next.background.uiColor
        emptyLabel.textColor = next.textMuted.uiColor
        topSpinner.color = next.textMuted.uiColor
        loadingSpinner.color = next.textMuted.uiColor
        jumpButton.tintColor = next.textPrimary.uiColor
      }
    }
    updateLoadingSpinner(shouldShow: store.loading && store.order.isEmpty)
    if let empty = store.empty, store.order.isEmpty, !store.loading {
      emptyLabel.text = empty.title
      emptyLabel.isHidden = false
    } else {
      emptyLabel.isHidden = true
    }
    if store.edges?.loadingBefore == true {
      topSpinner.startAnimating()
    } else {
      topSpinner.stopAnimating()
      reachTopArmed = true
    }
    if store.edges?.loadingAfter == false {
      reachBottomArmed = true
    }
    updateJumpButtonVisibility()
  }

  // MARK: - Commit pipeline

  private func scheduleCommit() {
    guard !commitScheduled else { return }
    commitScheduled = true
    // Coalesce patches arriving in the same run-loop turn into one layout pass.
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.commitScheduled = false
      self.startCommit()
    }
  }

  private func startCommit() {
    guard !layingOut, let ctx = currentContext() else { return }
    let plan = StreamLayoutPlanner.plan(
      order: store.order,
      isStale: { id in
        self.validLayout(id, key: ctx.key) == nil
      },
      hasPrevious: { id in
        self.displayedLayouts[id] != nil
      },
      priority: priorityRowIds()
    )
    let requests = plan.rows.compactMap { id in
      request(for: id)
    }
    guard !requests.isEmpty else {
      commit(context: ctx)
      return
    }

    layingOut = true
    let engine = Self.engine
    Task.detached(priority: .userInitiated) {
      let laid = engine.layoutBatch(requests, context: ctx)
      await MainActor.run { [weak self] in
        guard let self else { return }
        self.layingOut = false
        let current = self.currentContext()?.key == ctx.key
        if current {
          for (request, layout) in zip(requests, laid) {
            let id = layout.rowId
            guard self.store.rowsById[id]?.version == layout.version,
              (self.viewStates[id] ?? RowViewState()) == request.viewState
            else { continue }
            self.layouts[id] = (ctx.key, layout)
          }
        }
        if current && plan.commitEarly {
          self.commit(context: ctx)
        }
        self.startCommit()
      }
    }
  }

  /// Rows the reader sees now or right after the pending scroll: one screen
  /// above and below the viewport, or the tail when the stream rests there.
  private func priorityRowIds() -> Set<String> {
    let geometry = listLayout.geometry
    var ids: Set<String> = []
    let height = max(collectionView.bounds.height, 1)
    let command = store.pendingScrollCommand
    let landing = isInitialMount || store.committedOrder.isEmpty
    let toTail = shouldStickToBottom || command?.kind == .bottom || landing
    let range: Range<Int>
    if toTail {
      range = geometry.indices(in: geometry.totalHeight - 2 * height, geometry.totalHeight)
    } else {
      range = geometry.indices(in: viewportTop - height, viewportTop + 2 * height)
    }
    for index in range {
      ids.insert(geometry.ids[index])
    }
    if command?.kind == .row, let id = command?.id {
      if let targetIndex = geometry.index(of: id) {
        let targetY = geometry.offsets[targetIndex]
        for index in geometry.indices(in: targetY - height, targetY + 2 * height) {
          ids.insert(geometry.ids[index])
        }
      }
      ids.insert(id)
    }
    return ids
  }

  /// Applies every row's current layout. A row still waiting for its new
  /// layout keeps the one on screen; only rows that never had one block.
  private func commit(context ctx: RowLayoutEngine.Context) {
    let order = store.order
    var nextLayouts: [String: RowLayout] = [:]
    var heights: [CGFloat] = []
    for id in order {
      guard let layout = validLayout(id, key: ctx.key) ?? displayedLayouts[id] else {
        scheduleCommit()
        return
      }
      nextLayouts[id] = layout
      heights.append(layout.height)
    }
    let pending = store.takePendingCommit()
    let stick = shouldStickToBottom
    let initialLanding = (pending.wasEmpty || isInitialMount) && !order.isEmpty
    let anchor = (stick || pending.scrollCommand != nil || initialLanding) ? nil : captureAnchor()

    let shouldFadeIn = pending.wasEmpty && !order.isEmpty && loadingSpinnerShown
    if shouldFadeIn {
      loadingSpinnerShown = false
      collectionView.alpha = 0
    }

    var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
    snapshot.appendSections([0])
    snapshot.appendItems(order, toSection: 0)
    let live = Set(order)
    let previous = Set(dataSource.snapshot().itemIdentifiers)
    var reconfigure = pending.changedRowIds.union(pending.selectionRowIds)
    for id in order where nextLayouts[id] !== displayedLayouts[id] {
      reconfigure.insert(id)
    }
    layouts = layouts.filter { live.contains($0.key) }
    displayedLayouts = nextLayouts
    let toReconfigure = reconfigure.filter { live.contains($0) && previous.contains($0) }
    if !toReconfigure.isEmpty {
      snapshot.reconfigureItems(Array(toReconfigure))
    }

    UIView.performWithoutAnimation {
      isProgrammaticScroll = true
      listLayout.setGeometry(StreamListGeometry(ids: order, heights: heights))
      dataSource.apply(snapshot, animatingDifferences: false)
      collectionView.layoutIfNeeded()
      isProgrammaticScroll = false

      if let cmd = pending.scrollCommand {
        isInitialMount = false
        executeScrollCommand(cmd)
      } else if initialLanding {
        isInitialMount = false
        if store.restAt == .bottom && store.edges?.isAtTail == true {
          scrollToBottom(animated: false)
        } else {
          pinnedToBottom = false
        }
      } else if stick {
        scrollToBottom(animated: false)
      } else {
        restore(anchor)
      }
    }
    applyChrome()
    if let rowId = pendingOptionsFocus {
      pendingOptionsFocus = nil
      focusOptionsField(rowId)
    }

    if shouldFadeIn {
      UIView.animate(withDuration: 0.18, delay: 0, options: [.curveEaseOut, .allowUserInteraction])
      {
        self.collectionView.alpha = 1
      }
    }
  }

  // MARK: - Scrolling

  private func executeScrollCommand(_ cmd: StreamScrollCommand) {
    switch cmd.kind {
    case .bottom:
      scrollToBottom(animated: cmd.animated ?? true)
    case .row:
      guard let id = cmd.id, let idx = listLayout.geometry.index(of: id) else { return }
      pinnedToBottom = false
      let frame = listLayout.geometry.frame(at: idx, width: collectionView.bounds.width)
      let inset = collectionView.adjustedContentInset
      let visibleHeight = collectionView.bounds.height - inset.top - inset.bottom
      let y: CGFloat =
        cmd.align == .start
        ? frame.minY - inset.top
        : frame.midY - inset.top - visibleHeight / 2
      let target = min(maxOffsetY, max(-inset.top, y))
      let animated = cmd.animated ?? true
      isProgrammaticScroll = true
      collectionView.setContentOffset(CGPoint(x: 0, y: target), animated: animated)
      isProgrammaticScroll = false
      updateAtBottom(abs(target - maxOffsetY) <= Self.atBottomThreshold)
      if cmd.flash == true, let color = theme?.highlightFlash.uiColor {
        DispatchQueue.main.asyncAfter(deadline: .now() + (animated ? 0.35 : 0.05)) { [weak self] in
          guard let self, let ip = self.dataSource.indexPath(for: id) else { return }
          (self.collectionView.cellForItem(at: ip) as? MessageRowCell)?.flashHighlight(color: color)
        }
      }
    }
  }

  /// Exact: geometry heights are final, so the bottom is a single offset.
  func scrollToBottom(animated: Bool) {
    guard !store.order.isEmpty else { return }
    pinnedToBottom = true
    let target = maxOffsetY
    if abs(collectionView.contentOffset.y - target) > 0.25 {
      let was = isProgrammaticScroll
      isProgrammaticScroll = !animated
      collectionView.setContentOffset(CGPoint(x: 0, y: target), animated: animated)
      isProgrammaticScroll = was
    }
    updateAtBottom(true)
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    guard !isProgrammaticScroll, !isHidden else { return }
    let offsetY = scrollView.contentOffset.y
    let distanceToBottom = maxOffsetY - offsetY
    let distanceToTop = offsetY + scrollView.adjustedContentInset.top
    let nearBottom = distanceToBottom <= Self.atBottomThreshold
    let userDriving = scrollView.isDragging || scrollView.isTracking || scrollView.isDecelerating

    if userDriving {
      pinnedToBottom = nearBottom && store.edges?.isAtTail == true
      updateAtBottom(nearBottom)
    } else if nearBottom {
      updateAtBottom(true)
    }

    guard userDriving else { return }
    if distanceToTop < Self.reachEdgeThreshold, reachTopArmed, store.edges?.hasMoreBefore == true,
      store.edges?.loadingBefore == false
    {
      reachTopArmed = false
      emit(["kind": "reachTop"])
    }
    if distanceToBottom < Self.reachEdgeThreshold, reachBottomArmed,
      store.edges?.hasMoreAfter == true, store.edges?.loadingAfter == false
    {
      reachBottomArmed = false
      emit(["kind": "reachBottom"])
    }
    if !isInitialMount, let anchor = captureAnchor(), anchor.id != lastReportedTopRow {
      lastReportedTopRow = anchor.id
      emit(["kind": "topRowChange", "rowId": anchor.id])
    }
  }

  private func updateAtBottom(_ next: Bool) {
    if atBottom != next {
      atBottom = next
      emit(["kind": "atBottomChange", "atBottom": next])
    }
    updateJumpButtonVisibility()
  }

  private func updateJumpButtonVisibility() {
    let behindTail = store.edges?.isAtTail == false || store.edges?.hasNewerLiveGap == true
    jumpBackdrop.isHidden = store.order.isEmpty || (atBottom && !behindTail)
  }

  @objc private func jumpToLatestTapped() {
    emit(["kind": "jumpToLatest"])
  }

  private func updateLoadingSpinner(shouldShow: Bool) {
    if shouldShow {
      guard !loadingSpinner.isAnimating, loadingSpinnerWorkItem == nil else { return }
      let item = DispatchWorkItem { [weak self] in
        guard let self else { return }
        self.loadingSpinnerWorkItem = nil
        guard self.store.loading && self.store.order.isEmpty else { return }
        self.loadingSpinnerShown = true
        self.loadingSpinner.alpha = 0
        self.loadingSpinner.startAnimating()
        UIView.animate(withDuration: 0.15) { self.loadingSpinner.alpha = 1 }
      }
      loadingSpinnerWorkItem = item
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: item)
    } else {
      loadingSpinnerWorkItem?.cancel()
      loadingSpinnerWorkItem = nil
      loadingSpinner.stopAnimating()
      loadingSpinner.alpha = 1
    }
  }

  // MARK: - Gestures & transitions

  @objc private func handleBackgroundTap(_ gesture: UITapGestureRecognizer) {
    guard let win = window else { return }
    onTapBackground?(gesture.location(in: win))
  }

  @objc private func handleEdgeBack(_ pan: UIPanGestureRecognizer) {
    onEdgeBack?(pan)
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldReceive touch: UITouch
  ) -> Bool {
    if gestureRecognizer === edgeBackPan {
      guard layoutFrame == nil,
            streamVisible,
            !isHidden,
            !blocked,
            canBeginEdgeBack?() == true
      else {
        return false
      }
      let container = superview ?? self
      return touch.location(in: container).x <= 28
    }
    return true
  }

  override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    if gestureRecognizer === edgeBackPan {
      let container = superview ?? self
      let velocity = edgeBackPan.velocity(in: container)
      return velocity.x > 0 && velocity.x > abs(velocity.y)
    }
    return super.gestureRecognizerShouldBegin(gestureRecognizer)
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    if gestureRecognizer === edgeBackPan || otherGestureRecognizer === edgeBackPan {
      return false
    }
    return true
  }

  required init?(coder: NSCoder) { nil }

  private var transitionAnimator: UIViewPropertyAnimator?
  private var revealMask: CALayer?

  func setBlocked(_ blocked: Bool) {
    self.blocked = blocked
    updateVisibility()
  }

  func refreshVisibility() {
    updateVisibility()
  }

  func clearTransitionVisuals() {
    transitionAnimator?.stopAnimation(true)
    transitionAnimator = nil
    layer.removeAllAnimations()
    revealMask?.removeAllAnimations()
    layer.mask = nil
    revealMask = nil
    transform = .identity
    alpha = 1
  }

  func animateSlideIn(fromShare: CGFloat, duration: TimeInterval) {
    guard layoutFrame == nil else { return }
    if bounds.width <= 0 {
      superview?.layoutIfNeeded()
    }
    let width = bounds.width > 0 ? bounds.width : (superview?.bounds.width ?? 0)
    guard width > 0 else { return }
    clearTransitionVisuals()
    let clamped = min(1, max(0, fromShare))
    transform = CGAffineTransform(translationX: width * clamped, y: 0)
    let animator = UIViewPropertyAnimator(
      duration: duration,
      controlPoint1: CGPoint(x: 0.32, y: 0.72),
      controlPoint2: CGPoint(x: 0, y: 1)
    )
    animator.addAnimations { [weak self] in
      self?.transform = .identity
    }
    animator.addCompletion { [weak self] _ in
      self?.transform = .identity
      self?.transitionAnimator = nil
    }
    transitionAnimator = animator
    animator.startAnimation()
  }

  /// Reveals this compact stream as the `-30%` parallax under-layer behind a
  /// sliding-off web page: `layer.mask` tracks the leaving web page's leading
  /// edge (`W * (0.3 + 0.7 * p)` in stream-local coords) so the web page stays
  /// visually on top despite sitting beneath this UIKit overlay.
  func animateRevealAsUnderlay(fromShare: CGFloat, duration: TimeInterval) {
    guard layoutFrame == nil else { return }
    superview?.layoutIfNeeded()
    let width = bounds.width
    let height = bounds.height
    guard width > 0, height > 0 else { return }
    clearTransitionVisuals()

    let p0 = min(1, max(0, fromShare))
    let startTx = -width * 0.3 * (1 - p0)
    let startClipW = width * (0.3 + 0.7 * p0)

    transform = CGAffineTransform(translationX: startTx, y: 0)

    let mask = CALayer()
    mask.backgroundColor = UIColor.black.cgColor
    mask.anchorPoint = .zero
    mask.position = .zero
    mask.bounds = CGRect(x: 0, y: 0, width: width, height: height)
    layer.mask = mask
    revealMask = mask

    let timing = CAMediaTimingFunction(controlPoints: 0.32, 0.72, 0, 1)
    let clipAnim = CABasicAnimation(keyPath: "bounds.size.width")
    clipAnim.fromValue = startClipW
    clipAnim.toValue = width
    clipAnim.duration = duration
    clipAnim.timingFunction = timing
    mask.add(clipAnim, forKey: "revealClip")

    let animator = UIViewPropertyAnimator(
      duration: duration,
      controlPoint1: CGPoint(x: 0.32, y: 0.72),
      controlPoint2: CGPoint(x: 0, y: 1)
    )
    animator.addAnimations { [weak self] in
      self?.transform = .identity
    }
    animator.addCompletion { [weak self] _ in
      guard let self else { return }
      self.transform = .identity
      if self.layer.mask === mask {
        self.layer.mask = nil
      }
      if self.revealMask === mask {
        self.revealMask = nil
      }
      self.transitionAnimator = nil
    }
    transitionAnimator = animator
    animator.startAnimation()
  }

  func setBackProgress(_ progress: CGFloat?) {
    guard layoutFrame == nil else { return }
    guard let progress else {
      clearTransitionVisuals()
      return
    }
    let clamped = min(1, max(0, progress))
    if streamVisible {
      if layer.mask != nil {
        layer.mask = nil
        revealMask = nil
      }
      transform = CGAffineTransform(translationX: bounds.width * clamped, y: 0)
    } else if streamUnderlay {
      let width = bounds.width
      let height = bounds.height
      guard width > 0, height > 0 else { return }
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      let mask =
        revealMask
        ?? {
          let m = CALayer()
          m.backgroundColor = UIColor.black.cgColor
          m.anchorPoint = .zero
          m.position = .zero
          layer.mask = m
          revealMask = m
          return m
        }()
      let clipW = width * (0.3 + 0.7 * clamped)
      mask.bounds = CGRect(x: 0, y: 0, width: clipW, height: height)
      transform = CGAffineTransform(translationX: -width * 0.3 * (1 - clamped), y: 0)
      CATransaction.commit()
    }
  }

  func animateCancelBack(fromShare: CGFloat, duration: TimeInterval) {
    guard layoutFrame == nil else { return }
    let width = bounds.width
    let height = bounds.height
    guard width > 0, height > 0 else { return }
    let p0 = min(1, max(0, fromShare))

    if streamVisible {
      transitionAnimator?.stopAnimation(true)
      let animator = UIViewPropertyAnimator(
        duration: duration,
        controlPoint1: CGPoint(x: 0.32, y: 0.72),
        controlPoint2: CGPoint(x: 0, y: 1)
      )
      animator.addAnimations { [weak self] in
        self?.transform = .identity
      }
      animator.addCompletion { [weak self] _ in
        self?.transform = .identity
        self?.transitionAnimator = nil
      }
      transitionAnimator = animator
      animator.startAnimation()
    } else if streamUnderlay {
      transitionAnimator?.stopAnimation(true)
      let mask =
        revealMask
        ?? {
          let m = CALayer()
          m.backgroundColor = UIColor.black.cgColor
          m.anchorPoint = .zero
          m.position = .zero
          layer.mask = m
          revealMask = m
          return m
        }()
      let startClipW = width * (0.3 + 0.7 * p0)
      let endClipW = width * 0.3
      mask.bounds = CGRect(x: 0, y: 0, width: endClipW, height: height)
      let clipAnim = CABasicAnimation(keyPath: "bounds.size.width")
      clipAnim.fromValue = startClipW
      clipAnim.toValue = endClipW
      clipAnim.duration = duration
      clipAnim.timingFunction = CAMediaTimingFunction(controlPoints: 0.32, 0.72, 0, 1)
      mask.add(clipAnim, forKey: "cancelRevealClip")

      let animator = UIViewPropertyAnimator(
        duration: duration,
        controlPoint1: CGPoint(x: 0.32, y: 0.72),
        controlPoint2: CGPoint(x: 0, y: 1)
      )
      animator.addAnimations { [weak self] in
        self?.transform = CGAffineTransform(translationX: -width * 0.3, y: 0)
      }
      animator.addCompletion { [weak self] _ in
        self?.transitionAnimator = nil
      }
      transitionAnimator = animator
      animator.startAnimation()
    }
  }

  private func updateVisibility() {
    isHidden = blocked || (!streamVisible && !streamUnderlay)
    isUserInteractionEnabled = streamVisible
    if !streamVisible && !streamUnderlay {
      clearTransitionVisuals()
    }
  }
}
