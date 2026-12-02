import SilverhandNative
import UIKit

/// Native UIKit message stream powered by `UICollectionView`, `swift-markdown`,
/// background concurrent parsing, prepend anchor compensation, same-frame keyboard
/// clearance with `ComposerView`, and unified compact + wide multi-pane support.
@MainActor
final class MessageStreamView: UIView, UICollectionViewDelegate, UIGestureRecognizerDelegate {
  var onEvent: (([String: Any]) -> Void)?
  var onTapBackground: ((CGPoint) -> Void)?
  var canBeginEdgeBack: (() -> Bool)?
  var onEdgeBack: ((UIPanGestureRecognizer) -> Void)?
  weak var presenter: UIViewController?

  private(set) var store = MessageStreamStore()
  private let renderCache = MessageStreamRenderCache.shared
  private var palette: ResolvedStreamPalette?

  let collectionView: UICollectionView
  private let edgeBackPan = UIPanGestureRecognizer()
  private var dataSource: UICollectionViewDiffableDataSource<Int, String>!

  private let topSpinner = UIActivityIndicatorView(style: .medium)
  private let loadingSpinner = UIActivityIndicatorView(style: .medium)
  private let emptyLabel = UILabel()
  private let jumpButton = UIButton(type: .system)
  private let jumpBackdrop: UIVisualEffectView
  private var loadingSpinnerWorkItem: DispatchWorkItem?
  private var loadingSpinnerShown = false

  // Frame constraints (nil frame = compact spanning host safe-area sides, non-nil = wide pane rect).
  private var screenConstraints: [NSLayoutConstraint] = []
  private var paneConstraints: (leading: NSLayoutConstraint, top: NSLayoutConstraint, width: NSLayoutConstraint, height: NSLayoutConstraint)?
  private var topSpinnerTopConstraint: NSLayoutConstraint!
  private var jumpBottomConstraint: NSLayoutConstraint!

  private var rawTopClearance: CGFloat = 0
  private var appliedTopClearance: CGFloat = -1
  private var bottomClearance: CGFloat = 76
  private var atBottom = true
  /// Sticky bottom-pin intent: only cleared by user-initiated scrolling, never
  /// by programmatic snapshot updates, self-sizing cell height growth, or inset
  /// changes from bars / composer / safe-area settlement.
  private var pinnedToBottom = false
  private var isProgrammaticScroll = false
  private var contentSizeObservation: NSKeyValueObservation?
  private var lastReportedTopRow: String?
  private var reachTopArmed = true
  private var reachBottomArmed = true
  private var blocked = false
  private var isInitialMount = true
  private var expandedImageMessages = Set<String>()
  private var systemRowExpanded = [String: Bool]()
  private var mermaidSourceBlocks = Set<String>()
  private var optionsDrafts: [String: MessageOptionsDraft] = [:]

  private var effectiveTopClearance: CGFloat { store.frame == nil ? rawTopClearance : 0 }

  private static let atBottomThreshold: CGFloat = 24
  private static let reachEdgeThreshold: CGFloat = 280

  override init(frame: CGRect) {
    let layout = UICollectionViewCompositionalLayout { _, _ in
      let itemSize = NSCollectionLayoutSize(
        widthDimension: .fractionalWidth(1.0),
        heightDimension: .estimated(64)
      )
      let item = NSCollectionLayoutItem(layoutSize: itemSize)
      let groupSize = NSCollectionLayoutSize(
        widthDimension: .fractionalWidth(1.0),
        heightDimension: .estimated(64)
      )
      let group = NSCollectionLayoutGroup.vertical(layoutSize: groupSize, subitems: [item])
      return NSCollectionLayoutSection(group: group)
    }

    collectionView = UICollectionView(frame: .zero, collectionViewLayout: layout)
    if #available(iOS 26.0, *) {
      jumpBackdrop = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
    } else {
      jumpBackdrop = UIVisualEffectView(effect: UIBlurEffect(style: .systemChromeMaterial))
    }

    super.init(frame: frame)
    clipsToBounds = true

    collectionView.backgroundColor = .clear
    collectionView.alwaysBounceVertical = true
    collectionView.keyboardDismissMode = .interactive
    collectionView.contentInsetAdjustmentBehavior = .automatic
    if #available(iOS 26.0, *) {
      collectionView.topEdgeEffect.style = .soft
    }
    collectionView.delegate = self
    collectionView.register(MessageRowCell.self, forCellWithReuseIdentifier: MessageRowCell.reuseId)
    collectionView.register(DividerRowCell.self, forCellWithReuseIdentifier: DividerRowCell.reuseId)
    collectionView.register(SystemRowCell.self, forCellWithReuseIdentifier: SystemRowCell.reuseId)
    collectionView.register(ActivityClusterCell.self, forCellWithReuseIdentifier: ActivityClusterCell.reuseId)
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
      topSpinner.centerXAnchor.constraint(equalTo: centerXAnchor),
      topSpinnerTopConstraint,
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

    setupLoadingSpinner()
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

    // Keep bottom-pinned streams locked to the exact bottom as self-sizing cells,
    // async images, or task titles settle after initial mount.
    contentSizeObservation = collectionView.observe(\.contentSize, options: [.new]) { [weak self] _, _ in
      MainActor.assumeIsolated {
        guard let self else { return }
        self.maintainBottomPinIfNeeded()
      }
    }
  }

  deinit {
    loadingSpinnerWorkItem?.cancel()
    contentSizeObservation?.invalidate()
  }

  @objc private func handleBackgroundTap(_ gesture: UITapGestureRecognizer) {
    guard let win = window else { return }
    onTapBackground?(gesture.location(in: win))
  }

  @objc private func handleEdgeBack(_ pan: UIPanGestureRecognizer) {
    onEdgeBack?(pan)
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    if gestureRecognizer === edgeBackPan {
      guard store.frame == nil,
            store.visible,
            !isHidden,
            !blocked,
            canBeginEdgeBack?() == true
      else { return false }
      return touch.location(in: self).x <= 28
    }
    return true
  }

  override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    if gestureRecognizer === edgeBackPan {
      let velocity = edgeBackPan.velocity(in: self)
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

  private func setupLoadingSpinner() {
    loadingSpinner.hidesWhenStopped = true
    loadingSpinner.translatesAutoresizingMaskIntoConstraints = false
    addSubview(loadingSpinner)
    NSLayoutConstraint.activate([
      loadingSpinner.centerXAnchor.constraint(equalTo: centerXAnchor),
      loadingSpinner.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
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
        UIView.animate(withDuration: 0.15) {
          self.loadingSpinner.alpha = 1
        }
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

  private func setupJumpButton() {
    jumpBackdrop.layer.cornerRadius = 18
    jumpBackdrop.clipsToBounds = true
    jumpBackdrop.isHidden = true
    jumpBackdrop.translatesAutoresizingMaskIntoConstraints = false

    jumpButton.setImage(UIImage(systemName: "arrow.down"), for: .normal)
    jumpButton.setPreferredSymbolConfiguration(.init(pointSize: 14, weight: .semibold), forImageIn: .normal)
    jumpButton.tintColor = .label
    jumpButton.addTarget(self, action: #selector(jumpToLatestTapped), for: .touchUpInside)
    jumpButton.translatesAutoresizingMaskIntoConstraints = false
    jumpBackdrop.contentView.addSubview(jumpButton)
    addSubview(jumpBackdrop)

    jumpBottomConstraint = jumpBackdrop.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -(bottomClearance + 12))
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

  private func setupDataSource() {
    dataSource = UICollectionViewDiffableDataSource<Int, String>(collectionView: collectionView) {
      [weak self] collectionView, indexPath, rowId in
      guard let self, let row = self.store.rowsById[rowId], let palette = self.palette else {
        return collectionView.dequeueReusableCell(withReuseIdentifier: DividerRowCell.reuseId, for: indexPath)
      }

      switch row.kind {
      case "day_divider", "unread_divider":
        let cell = collectionView.dequeueReusableCell(
          withReuseIdentifier: DividerRowCell.reuseId,
          for: indexPath
        ) as! DividerRowCell
        cell.configure(text: row.label ?? "", unread: row.kind == "unread_divider", palette: palette)
        return cell

      case "system_row":
        let cell = collectionView.dequeueReusableCell(
          withReuseIdentifier: SystemRowCell.reuseId,
          for: indexPath
        ) as! SystemRowCell
        if let sys = row.systemRow {
          let rowId = row.id
          let defaultExpanded = sys.collapsibleMarkdown?.defaultExpanded ?? false
          let isExpanded = self.systemRowExpanded[rowId] ?? defaultExpanded
          cell.configure(
            row: sys,
            palette: palette,
            isExpanded: isExpanded,
            onToggleExpand: { [weak self] in
              guard let self else { return }
              let current = self.systemRowExpanded[rowId] ?? defaultExpanded
              self.systemRowExpanded[rowId] = !current
              var snap = self.dataSource.snapshot()
              if snap.indexOfItem(rowId) != nil {
                snap.reconfigureItems([rowId])
                UIView.performWithoutAnimation {
                  self.dataSource.apply(snap, animatingDifferences: false)
                  self.collectionView.layoutIfNeeded()
                }
              }
            },
            onAction: { [weak self] kind, id in
              self?.emitSystemAction(kind: kind, id: id)
            },
            onTapRef: { [weak self] refKind, id in
              guard let self else { return }
              self.onEvent?(["kind": "tapRef", "key": self.store.key, "refKind": refKind, "id": id])
            },
            onCopyCode: { [weak self] text in
              guard let self else { return }
              self.onEvent?(["kind": "copyCode", "key": self.store.key, "text": text])
            }
          )
        }
        return cell

      case "activity_cluster":
        let cell = collectionView.dequeueReusableCell(
          withReuseIdentifier: ActivityClusterCell.reuseId,
          for: indexPath
        ) as! ActivityClusterCell
        if let cluster = row.cluster {
          cell.configure(
            cluster: cluster,
            palette: palette,
            onAction: { [weak self] kind, id in
              self?.emitSystemAction(kind: kind, id: id)
            }
          )
        }
        return cell

      default:
        let cell = collectionView.dequeueReusableCell(
          withReuseIdentifier: MessageRowCell.reuseId,
          for: indexPath
        ) as! MessageRowCell
        if let msg = row.message {
          let prepared = self.renderCache.prepared(for: row, palette: palette.raw)
          let sel = self.store.selection
          let selected = sel?.selectedIds.contains(msg.messageId) ?? false
          let callbacks = MessageCellCallbacks(
            onTapRef: { [weak self] refKind, id in
              guard let self else { return }
              self.onEvent?(["kind": "tapRef", "key": self.store.key, "refKind": refKind, "id": id])
            },
            onTapAttachment: { [weak self] attId in
              guard let self else { return }
              self.onEvent?([
                "kind": "tapAttachment",
                "key": self.store.key,
                "messageId": msg.messageId,
                "attachmentId": attId,
              ])
            },
            onTapReaction: { [weak self] emoji in
              guard let self else { return }
              self.onEvent?([
                "kind": "tapReaction",
                "key": self.store.key,
                "messageId": msg.messageId,
                "emoji": emoji,
              ])
            },
            onTapLinkedTask: { [weak self] taskId in
              guard let self else { return }
              self.onEvent?(["kind": "tapLinkedTask", "key": self.store.key, "taskId": taskId])
            },
            onTapLinkedTaskStatus: { [weak self] taskId, status in
              guard let self else { return }
              self.onEvent?([
                "kind": "tapLinkedTaskStatus",
                "key": self.store.key,
                "taskId": taskId,
                "status": status,
              ])
            },
            onTapOption: { [weak self] optionId in
              guard let self else { return }
              self.onEvent?([
                "kind": "tapOption",
                "key": self.store.key,
                "messageId": msg.messageId,
                "optionId": optionId,
              ])
            },
            onSubmitOptions: { [weak self] ids, other in
              guard let self else { return }
              var payload: [String: Any] = [
                "kind": "submitOptions",
                "key": self.store.key,
                "messageId": msg.messageId,
                "optionIds": ids,
              ]
              if let other { payload["other"] = other }
              self.onEvent?(payload)
            },
            onWithdrawAnswer: { [weak self] in
              guard let self else { return }
              self.onEvent?(["kind": "withdrawAnswer", "key": self.store.key, "messageId": msg.messageId])
            },
            onOptionsDraftChange: { [weak self] draft in
              guard let self else { return }
              self.optionsDrafts[msg.messageId] = draft
            },
            onTapThreadSummary: { [weak self] rootId, jumpToId in
              guard let self else { return }
              var payload: [String: Any] = [
                "kind": "tapThreadSummary",
                "key": self.store.key,
                "rootMessageId": rootId,
              ]
              if let jumpToId { payload["jumpToMessageId"] = jumpToId }
              self.onEvent?(payload)
            },
            onCopyCode: { [weak self] text in
              guard let self else { return }
              self.onEvent?(["kind": "copyCode", "key": self.store.key, "text": text])
            },
            onPreviewMermaidImage: { [weak self] image, title in
              guard let self, let host = self.presenter, let png = image.pngData() else { return }
              ImagePreviewController.present(
                title: title,
                shareLabel: NativeCopy.share,
                closeLabel: NativeCopy.close,
                from: host,
                load: { png }
              ) { _ in }
            },
            isMermaidShowingSource: { [weak self] blockIndex in
              self?.mermaidSourceBlocks.contains("\(msg.messageId)#\(blockIndex)") ?? false
            },
            onToggleMermaidSource: { [weak self] blockIndex, showing in
              guard let self else { return }
              let key = "\(msg.messageId)#\(blockIndex)"
              if showing {
                self.mermaidSourceBlocks.insert(key)
              } else {
                self.mermaidSourceBlocks.remove(key)
              }
            },
            onToggleImageStackExpanded: { [weak self] expanded in
              guard let self else { return }
              if expanded {
                self.expandedImageMessages.insert(msg.messageId)
              } else {
                self.expandedImageMessages.remove(msg.messageId)
              }
            },
            onInvalidateLayout: { [weak self] in
              self?.relayoutVisibleCellsInPlace()
            }
          )
          cell.configure(
            message: msg,
            blocks: prepared?.blocks ?? [],
            palette: palette,
            selectionActive: sel?.active ?? false,
            selected: selected,
            imagesExpanded: self.expandedImageMessages.contains(msg.messageId),
            optionsDraft: self.optionsDrafts[msg.messageId],
            callbacks: callbacks
          )
          cell.onLongPress = { [weak self] msgId, pt in
            guard let self else { return }
            self.onEvent?([
              "kind": "longPress",
              "key": self.store.key,
              "messageId": msgId,
              "x": pt.x,
              "y": pt.y,
            ])
          }
          cell.onToggleSelect = { [weak self] msgId in
            guard let self else { return }
            self.onEvent?(["kind": "toggleSelect", "key": self.store.key, "messageId": msgId])
          }
          cell.onTapAuthorName = { [weak self] handle in
            guard let self else { return }
            self.onEvent?(["kind": "tapAuthorName", "key": self.store.key, "handle": handle])
          }
          cell.onTapAuthorAvatar = { [weak self] kind, id in
            guard let self else { return }
            self.onEvent?(["kind": "tapAuthorAvatar", "key": self.store.key, "authorKind": kind, "id": id])
          }
        }
        return cell
      }
    }
  }

  /// Re-measures visible self-sizing cells in place (e.g. expanding an image
  /// stack, toggling Mermaid diagram/source, or opening Options "Other") without
  /// wiping cached off-screen cell heights or causing scroll jumps.
  private func relayoutVisibleCellsInPlace() {
    let wasProgrammatic = isProgrammaticScroll
    isProgrammaticScroll = true
    UIView.performWithoutAnimation {
      collectionView.performBatchUpdates(nil)
    }
    isProgrammaticScroll = wasProgrammatic
    maintainBottomPinIfNeeded()
  }

  private func emitSystemAction(kind: String, id: String) {
    switch kind {
    case "task":
      onEvent?(["kind": "tapLinkedTask", "key": store.key, "taskId": id])
    case "message":
      onEvent?(["kind": "tapLocateMessage", "key": store.key, "messageId": id])
    case "channel":
      onEvent?(["kind": "tapRef", "key": store.key, "refKind": "channel", "id": id])
    case "conversation":
      onEvent?(["kind": "tapRef", "key": store.key, "refKind": "conv", "id": id])
    default:
      break
    }
  }

  // MARK: - Hosting & Layout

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
      let pLead = leadingAnchor.constraint(equalTo: host.leadingAnchor)
      let pTop = topAnchor.constraint(equalTo: host.topAnchor)
      let pWidth = widthAnchor.constraint(equalToConstant: 0)
      let pHeight = heightAnchor.constraint(equalToConstant: 0)
      paneConstraints = (pLead, pTop, pWidth, pHeight)
    }
    placeFrame()
  }

  func remove() {
    removeFromSuperview()
    screenConstraints = []
    paneConstraints = nil
  }

  private func placeFrame() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }

    if let frame = store.frame, let p = paneConstraints {
      NSLayoutConstraint.deactivate(screenConstraints)
      p.leading.constant = CGFloat(frame.left)
      p.top.constant = CGFloat(frame.top)
      p.width.constant = CGFloat(max(0, frame.width))
      p.height.constant = CGFloat(max(0, frame.height))
      NSLayoutConstraint.activate([p.leading, p.top, p.width, p.height])
      collectionView.contentInsetAdjustmentBehavior = .never
    } else {
      if let p = paneConstraints {
        NSLayoutConstraint.deactivate([p.leading, p.top, p.width, p.height])
      }
      NSLayoutConstraint.activate(screenConstraints)
      collectionView.contentInsetAdjustmentBehavior = .automatic
      if #available(iOS 26.0, *) {
        collectionView.topEdgeEffect.style = .soft
      }
    }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    if store.frame == nil && !isHidden {
      applyContentInsets(preserveBottom: pinnedToBottom)
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    maintainBottomPinIfNeeded()
  }

  func setTopClearance(_ top: CGFloat) {
    rawTopClearance = top
    let effective = effectiveTopClearance
    guard abs(appliedTopClearance - effective) > 0.5 else { return }
    appliedTopClearance = effective
    applyContentInsets(preserveBottom: pinnedToBottom)
  }

  /// Called in the exact UIKit frame when the paired `ComposerView` changes height
  /// or animates with the keyboard, giving 120fps zero-bridge-lag clearance.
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
      UIView.animate(withDuration: 0.25, delay: 0, options: [.beginFromCurrentState, .curveEaseOut], animations: apply)
    } else {
      apply()
    }
  }

  private func applyContentInsets(preserveBottom: Bool) {
    let top = effectiveTopClearance
    let autoTop = store.frame == nil ? collectionView.safeAreaInsets.top : 0
    let autoBottom = store.frame == nil ? collectionView.safeAreaInsets.bottom : 0
    let inset = UIEdgeInsets(
      top: max(0, top - autoTop) + 8,
      left: 0,
      bottom: max(0, bottomClearance - autoBottom),
      right: 0
    )
    let wasProgrammatic = isProgrammaticScroll
    isProgrammaticScroll = true
    collectionView.contentInset = inset
    collectionView.verticalScrollIndicatorInsets = inset
    topSpinnerTopConstraint.constant = top + 12
    jumpBottomConstraint.constant = -(bottomClearance + 12)
    isProgrammaticScroll = wasProgrammatic
    if preserveBottom && store.restAt == "bottom" && store.edges?.isAtTail == true && !store.order.isEmpty {
      scrollToBottom(animated: false)
    }
  }

  private func maintainBottomPinIfNeeded() {
    guard !isHidden,
          !isProgrammaticScroll,
          pinnedToBottom,
          collectionView.bounds.height > 1,
          store.restAt == "bottom",
          store.edges?.isAtTail == true,
          !store.order.isEmpty,
          !collectionView.isDragging,
          !collectionView.isTracking,
          !collectionView.isDecelerating
    else { return }
    let minY = -collectionView.adjustedContentInset.top
    let maxY = max(minY, collectionView.contentSize.height + collectionView.adjustedContentInset.bottom - collectionView.bounds.height)
    guard abs(collectionView.contentOffset.y - maxY) > 1 else { return }
    scrollToBottom(animated: false)
  }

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
    guard store.frame == nil else { return }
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
    guard store.frame == nil else { return }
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
    guard store.frame == nil else { return }
    guard let progress else {
      clearTransitionVisuals()
      return
    }
    let clamped = min(1, max(0, progress))
    if store.visible {
      if layer.mask != nil {
        layer.mask = nil
        revealMask = nil
      }
      transform = CGAffineTransform(translationX: bounds.width * clamped, y: 0)
    } else if store.underlay {
      let width = bounds.width
      let height = bounds.height
      guard width > 0, height > 0 else { return }
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      let mask = revealMask ?? {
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
    guard store.frame == nil else { return }
    let width = bounds.width
    let height = bounds.height
    guard width > 0, height > 0 else { return }
    let p0 = min(1, max(0, fromShare))

    if store.visible {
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
    } else if store.underlay {
      transitionAnimator?.stopAnimation(true)
      let mask = revealMask ?? {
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
    isHidden = blocked || (!store.visible && !store.underlay)
    isUserInteractionEnabled = store.visible
    if !store.visible && !store.underlay {
      clearTransitionVisuals()
    }
  }

  // MARK: - Incremental Sync

  func apply(_ patch: MessageStreamSync) {
    let wasHidden = isHidden
    let wasPinnedBottom = pinnedToBottom

    // Capture visible anchor before mutating for prepend zero-jump compensation.
    let anchor = captureTopVisibleAnchor()

    let outcome = store.apply(patch)
    guard outcome.accepted else { return }

    if let removes = patch.removes, !removes.isEmpty {
      for id in removes {
        expandedImageMessages.remove(id)
        systemRowExpanded.removeValue(forKey: id)
        optionsDrafts.removeValue(forKey: id)
        mermaidSourceBlocks = mermaidSourceBlocks.filter { !$0.hasPrefix("\(id)#") }
      }
    }

    let resolvedPalette = ResolvedStreamPalette(patch.palette)
    palette = resolvedPalette
    backgroundColor = resolvedPalette.background
    emptyLabel.textColor = resolvedPalette.textMuted
    topSpinner.color = resolvedPalette.textMuted
    loadingSpinner.color = resolvedPalette.textMuted
    jumpButton.tintColor = resolvedPalette.textPrimary

    placeFrame()
    updateVisibility()
    if !isHidden && abs(appliedTopClearance - effectiveTopClearance) > 0.5 {
      appliedTopClearance = effectiveTopClearance
      applyContentInsets(preserveBottom: wasPinnedBottom)
    }
    // Returning from a pushed page (e.g. Thread -> Channel): if the stream was
    // pinned at bottom, re-confirm exact bottom alignment once visible again.
    if wasHidden && !isHidden && wasPinnedBottom && store.restAt == "bottom"
      && store.edges?.isAtTail == true && !store.order.isEmpty
    {
      scrollToBottom(animated: false)
    }

    updateLoadingSpinner(shouldShow: store.loading && store.order.isEmpty)
    if let empty = store.empty, store.order.isEmpty && !store.loading {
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

    // Pre-parse all uncommitted changed rows on a background queue before touching collectionView.
    let pendingRows = store.pendingChangedRows
    let rawPalette = patch.palette
    let revision = patch.revision

    // Split initial/large upserts so only the rows near the landing viewport
    // block the first paint; remaining offscreen rows warm in the background.
    let (priorityRows, deferredRows) = splitRowsForRender(
      upserts: pendingRows,
      scrollCommand: store.pendingScrollCommand
    )

    let commitSnapshot = { [weak self] in
      guard let self, self.store.revision == revision else { return }

      let pending = self.store.takePendingCommit()
      let isPinnedBottom = self.pinnedToBottom

      var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
      snapshot.appendSections([0])
      snapshot.appendItems(self.store.order, toSection: 0)

      let toReconfigure = pending.reconfigureAll
        ? self.store.order
        : Array(pending.changedRowIds)
      if !toReconfigure.isEmpty {
        snapshot.reconfigureItems(toReconfigure)
      }

      let didPrepend = pending.didPrepend
      let wasEmpty = pending.wasEmpty

      let shouldFadeIn = wasEmpty && !self.store.order.isEmpty && self.loadingSpinnerShown
      if shouldFadeIn {
        self.loadingSpinnerShown = false
        self.collectionView.alpha = 0
      }

      let willScroll =
        didPrepend
        || pending.scrollCommand != nil
        || ((wasEmpty || self.isInitialMount) && !self.store.order.isEmpty
            && self.store.restAt == "bottom" && self.store.edges?.isAtTail == true)
        || (isPinnedBottom && self.store.restAt == "bottom" && self.store.edges?.isAtTail == true)

      UIView.performWithoutAnimation {
        self.isProgrammaticScroll = true
        self.dataSource.apply(snapshot, animatingDifferences: false)
        // Skip laying out top rows when immediately jumping to bottom/target;
        // otherwise UIKit instantiates and sizes offscreen top cells only to
        // discard them a microsecond later.
        if !willScroll {
          self.collectionView.layoutIfNeeded()
        }
        self.isProgrammaticScroll = false

        if let cmd = pending.scrollCommand {
          self.isInitialMount = false
          self.executeScrollCommand(cmd)
        } else if didPrepend, let anchor {
          self.collectionView.layoutIfNeeded()
          self.restoreTopAnchor(anchor)
        } else if (wasEmpty || self.isInitialMount) && !self.store.order.isEmpty {
          self.isInitialMount = false
          if self.store.restAt == "bottom" && self.store.edges?.isAtTail == true {
            self.scrollToBottom(animated: false)
          } else {
            self.pinnedToBottom = false
          }
        } else if isPinnedBottom && self.store.restAt == "bottom" && self.store.edges?.isAtTail == true {
          self.scrollToBottom(animated: false)
        }
      }

      if shouldFadeIn {
        UIView.animate(withDuration: 0.18, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
          self.collectionView.alpha = 1
        }
      }

      if !deferredRows.isEmpty {
        let cache = self.renderCache
        Task {
          await cache.prepareBatch(rows: deferredRows, palette: rawPalette, priority: .utility)
        }
      }
    }

    if priorityRows.isEmpty || renderCache.hasAll(rows: priorityRows, palette: rawPalette) {
      commitSnapshot()
      return
    }

    Task { @MainActor [weak self] in
      guard let self else { return }
      await self.renderCache.prepareBatch(rows: priorityRows, palette: rawPalette, priority: .userInitiated)
      commitSnapshot()
    }
  }

  /// Selects the ~12 message rows closest to the landing viewport for immediate
  /// pre-parsing; remaining upserts warm lazily at utility priority.
  private func splitRowsForRender(
    upserts: [StreamRowSnapshot],
    scrollCommand: StreamScrollCommand?
  ) -> (priority: [StreamRowSnapshot], deferred: [StreamRowSnapshot]) {
    let messageRows = upserts.filter { $0.kind == "message" && $0.message != nil }
    let windowSize = 12
    guard messageRows.count > windowSize else {
      return (messageRows, [])
    }

    let order = store.order
    let priorityIds: Set<String>
    if let targetId = scrollCommand?.id, let idx = order.firstIndex(of: targetId) {
      let lo = max(0, idx - windowSize / 2)
      let hi = min(order.count, lo + windowSize)
      priorityIds = Set(order[lo..<hi])
    } else if store.restAt == "bottom" {
      priorityIds = Set(order.suffix(windowSize))
    } else {
      priorityIds = Set(order.prefix(windowSize))
    }

    var priority: [StreamRowSnapshot] = []
    var deferred: [StreamRowSnapshot] = []
    priority.reserveCapacity(windowSize)
    deferred.reserveCapacity(messageRows.count - windowSize)
    for row in messageRows {
      if priorityIds.contains(row.id) {
        priority.append(row)
      } else {
        deferred.append(row)
      }
    }
    return (priority, deferred)
  }

  private struct VisibleAnchor {
    let rowId: String
    let offsetInViewport: CGFloat
  }

  private func captureTopVisibleAnchor() -> VisibleAnchor? {
    let visible = collectionView.indexPathsForVisibleItems.sorted()
    guard let first = visible.first,
          let rowId = dataSource.itemIdentifier(for: first),
          let attrs = collectionView.layoutAttributesForItem(at: first)
    else { return nil }
    return VisibleAnchor(
      rowId: rowId,
      offsetInViewport: attrs.frame.minY - collectionView.contentOffset.y
    )
  }

  private func restoreTopAnchor(_ anchor: VisibleAnchor) {
    guard let ip = dataSource.indexPath(for: anchor.rowId),
          let attrs = collectionView.layoutAttributesForItem(at: ip)
    else { return }
    let targetY = attrs.frame.minY - anchor.offsetInViewport
    collectionView.setContentOffset(CGPoint(x: 0, y: targetY), animated: false)
  }

  private func executeScrollCommand(_ cmd: StreamScrollCommand) {
    if cmd.kind == "bottom" {
      scrollToBottom(animated: cmd.animated ?? true)
      return
    }
    if cmd.kind == "row", let id = cmd.id, let ip = dataSource.indexPath(for: id) {
      pinnedToBottom = false
      let pos: UICollectionView.ScrollPosition = cmd.align == "start" ? .top : .centeredVertically
      isProgrammaticScroll = true
      collectionView.scrollToItem(at: ip, at: pos, animated: cmd.animated ?? true)
      isProgrammaticScroll = false
      if cmd.flash == true, let color = palette?.highlightFlash {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
          (self?.collectionView.cellForItem(at: ip) as? MessageRowCell)?.flashHighlight(color: color)
        }
      }
    }
  }

  func scrollToBottom(animated: Bool) {
    guard !store.order.isEmpty else { return }
    pinnedToBottom = true
    let lastItem = store.order.count - 1
    let lastIndexPath = IndexPath(item: lastItem, section: 0)
    if animated {
      if collectionView.numberOfSections > 0,
         collectionView.numberOfItems(inSection: 0) > lastItem
      {
        collectionView.scrollToItem(at: lastIndexPath, at: .bottom, animated: true)
      }
      updateAtBottom(true)
      return
    }

    let wasProgrammatic = isProgrammaticScroll
    isProgrammaticScroll = true
    defer { isProgrammaticScroll = wasProgrammatic }

    // First jump to the last item so UICollectionViewCompositionalLayout
    // instantiates and self-sizes the real bottom cells instead of relying on
    // the estimated cell height for offscreen items.
    if collectionView.numberOfSections > 0,
       collectionView.numberOfItems(inSection: 0) > lastItem
    {
      collectionView.scrollToItem(at: lastIndexPath, at: .bottom, animated: false)
      collectionView.layoutIfNeeded()
    }
    // One convergence pass for exact maxY; any later async image or self-sizing
    // growth is kept pinned by `contentSizeObservation`.
    let contentH = collectionView.contentSize.height
    let boundsH = collectionView.bounds.height
    let minY = -collectionView.adjustedContentInset.top
    let maxY = max(minY, contentH + collectionView.adjustedContentInset.bottom - boundsH)
    if abs(collectionView.contentOffset.y - maxY) > 0.5 {
      collectionView.setContentOffset(CGPoint(x: 0, y: maxY), animated: false)
      collectionView.layoutIfNeeded()
      let settledMaxY = max(
        -collectionView.adjustedContentInset.top,
        collectionView.contentSize.height + collectionView.adjustedContentInset.bottom - collectionView.bounds.height
      )
      if abs(collectionView.contentOffset.y - settledMaxY) > 0.5 {
        collectionView.setContentOffset(CGPoint(x: 0, y: settledMaxY), animated: false)
      }
    }
    updateAtBottom(true)
  }

  // MARK: - UIScrollViewDelegate

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    guard !isProgrammaticScroll, !isHidden else { return }
    let contentH = scrollView.contentSize.height
    let boundsH = scrollView.bounds.height
    let offsetY = scrollView.contentOffset.y
    let topInset = scrollView.adjustedContentInset.top
    let bottomInset = scrollView.adjustedContentInset.bottom
    let maxY = max(-topInset, contentH + bottomInset - boundsH)
    let distanceToBottom = maxY - offsetY
    let distanceToTop = offsetY + topInset
    let nearBottom = distanceToBottom <= Self.atBottomThreshold
    let userDriving = scrollView.isDragging || scrollView.isTracking || scrollView.isDecelerating

    if userDriving {
      pinnedToBottom = nearBottom && store.edges?.isAtTail == true
      updateAtBottom(nearBottom)
    } else if nearBottom {
      updateAtBottom(true)
    }

    if userDriving,
       distanceToTop < Self.reachEdgeThreshold,
       reachTopArmed,
       store.edges?.hasMoreBefore == true,
       store.edges?.loadingBefore == false
    {
      reachTopArmed = false
      onEvent?(["kind": "reachTop", "key": store.key])
    }

    if userDriving,
       distanceToBottom < Self.reachEdgeThreshold,
       reachBottomArmed,
       store.edges?.hasMoreAfter == true,
       store.edges?.loadingAfter == false
    {
      reachBottomArmed = false
      onEvent?(["kind": "reachBottom", "key": store.key])
    }

    if userDriving,
       !isInitialMount,
       let topIp = collectionView.indexPathsForVisibleItems.sorted().first,
       let topId = dataSource.itemIdentifier(for: topIp),
       topId != lastReportedTopRow
    {
      lastReportedTopRow = topId
      onEvent?(["kind": "topRowChange", "key": store.key, "rowId": topId])
    }
  }

  private func updateAtBottom(_ next: Bool) {
    if atBottom != next {
      atBottom = next
      onEvent?(["kind": "atBottomChange", "key": store.key, "atBottom": next])
    }
    updateJumpButtonVisibility()
  }

  private func updateJumpButtonVisibility() {
    let behindTail = store.edges?.isAtTail == false || store.edges?.hasNewerLiveGap == true
    jumpBackdrop.isHidden = store.order.isEmpty || (atBottom && !behindTail)
  }

  @objc private func jumpToLatestTapped() {
    onEvent?(["kind": "jumpToLatest", "key": store.key])
  }
}
