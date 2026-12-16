import SilverhandNative
import UIKit

/// Human/agent message row. A dumb renderer: every frame comes from the
/// precomputed `MessageRowLayout`; re-binding the identical layout object only
/// refreshes selection state.
final class MessageRowCell: UICollectionViewCell {
  static let reuseId = "MessageRowCell"

  private let selectionDot = UIImageView()
  private let avatarView = UIImageView()
  private let avatarInitial = StreamCanvasView()
  private let header = StreamCanvasView()
  private let replyPreviewView = ReplyPreviewChipView()
  private let bubbleView = UIView()
  private let bodyView = BodyView()
  private var extraViews: [UIView] = []
  private var optionsCard: OptionsCardView?

  private var boundLayout: RowLayout?
  private var boundRow: MessageRowLayout?
  private var boundMessageId = ""
  private var boundAuthorHandle = ""
  private var boundAuthorKind = ""
  private var boundAuthorId = ""
  private var selectionActive = false
  private var avatarLoadTask: Task<Void, Never>?

  var onLongPress: ((String, CGPoint) -> Void)?
  var onToggleSelect: ((String) -> Void)?
  var onTapAuthorName: ((String) -> Void)?
  var onTapAuthorAvatar: ((String, String) -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    selectionDot.contentMode = .scaleAspectFit
    avatarView.contentMode = .scaleAspectFill
    avatarView.clipsToBounds = true
    avatarView.layer.cornerRadius = 16
    avatarView.isUserInteractionEnabled = true
    avatarView.addGestureRecognizer(
      UITapGestureRecognizer(target: self, action: #selector(avatarTapped)))
    avatarInitial.isUserInteractionEnabled = false
    avatarView.addSubview(avatarInitial)
    bubbleView.layer.cornerRadius = 16
    bubbleView.layer.cornerCurve = .continuous
    [selectionDot, avatarView, header, replyPreviewView, bubbleView, bodyView].forEach(
      contentView.addSubview)

    let longPress = UILongPressGestureRecognizer(
      target: self, action: #selector(handleLongPress(_:)))
    longPress.minimumPressDuration = 0.42
    contentView.addGestureRecognizer(longPress)
    let secondaryTap = UITapGestureRecognizer(
      target: self, action: #selector(handleSecondaryClick(_:)))
    secondaryTap.buttonMaskRequired = .secondary
    contentView.addGestureRecognizer(secondaryTap)
    let selectTap = UITapGestureRecognizer(target: self, action: #selector(handleSelectTap))
    selectTap.cancelsTouchesInView = false
    contentView.addGestureRecognizer(selectTap)
  }

  required init?(coder: NSCoder) { nil }

  override func prepareForReuse() {
    super.prepareForReuse()
    // Keep `boundLayout` so a cell re-dequeued for the same row skips rebuilding.
    contentView.backgroundColor = .clear
  }

  override func preferredLayoutAttributesFitting(_ attrs: UICollectionViewLayoutAttributes)
    -> UICollectionViewLayoutAttributes
  {
    attrs  // Heights are exact; never self-size.
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    applyHorizontalWidthDelta()
  }

  func configure(
    layout: RowLayout,
    row m: MessageRowLayout,
    theme: StreamTheme,
    hairline: CGFloat,
    selectionActive: Bool,
    selected: Bool,
    optionsDraft: MessageOptionsDraft?,
    optionsOtherOpen: Bool,
    callbacks: MessageCellCallbacks
  ) {
    let msg = m.message
    self.selectionActive = selectionActive
    boundMessageId = msg.messageId
    boundAuthorHandle = msg.author.handle
    boundAuthorKind = msg.author.kind
    boundAuthorId = msg.author.id
    applySelection(active: selectionActive, selected: selected, theme: theme)
    contentView.alpha = msg.state == "pending" ? 0.65 : 1

    guard layout !== boundLayout else {
      applyHorizontalWidthDelta()
      return
    }
    boundLayout = layout
    boundRow = m

    if let dot = m.selectionDot {
      selectionDot.frame = dot
    }

    // Avatar
    avatarLoadTask?.cancel()
    avatarLoadTask = nil
    if let frame = m.avatar {
      avatarView.isHidden = false
      avatarView.frame = frame
      avatarView.alpha = m.avatarHidden ? 0 : 1
      avatarView.isUserInteractionEnabled = !m.avatarHidden && !msg.author.id.isEmpty
      avatarView.backgroundColor = theme.elevated.uiColor
      avatarView.image = nil
      if let initial = m.avatarInitial {
        avatarInitial.frame = CGRect(
          x: (frame.width - initial.size.width) / 2,
          y: (frame.height - initial.size.height) / 2,
          width: initial.size.width,
          height: initial.size.height
        )
        avatarInitial.items = [.text(initial, .zero)]
        avatarInitial.isHidden = false
      }
      if !m.avatarHidden, let path = msg.author.avatarPath, !path.isEmpty {
        if let cached = SilverhandMediaCache.shared.cachedImage(for: path) {
          avatarView.image = cached
          avatarInitial.isHidden = true
        } else {
          let expected = msg.messageId
          avatarLoadTask = Task { @MainActor [weak self] in
            guard let image = await SilverhandMediaCache.shared.loadImage(path: path),
              !Task.isCancelled, let self, self.boundMessageId == expected
            else { return }
            self.avatarView.image = image
            self.avatarInitial.isHidden = true
          }
        }
      }
    } else {
      avatarView.isHidden = true
    }

    // Header (name + time), drawn in one canvas; tapping the name mentions the author.
    if let name = m.name, let time = m.time {
      header.isHidden = false
      let frame = m.nameFrame.union(m.timeFrame)
      header.frame = frame
      header.items = [
        .text(name, CGPoint(x: m.nameFrame.minX - frame.minX, y: m.nameFrame.minY - frame.minY)),
        .text(time, CGPoint(x: m.timeFrame.minX - frame.minX, y: m.timeFrame.minY - frame.minY)),
      ]
      header.taps = [
        StreamCanvasView.TapRegion(
          rect: CGRect(x: 0, y: 0, width: m.nameFrame.width, height: frame.height).insetBy(
            dx: -4, dy: -6),
          action: { [weak self] in
            self?.authorTapped()
          }
        )
      ]
    } else {
      header.isHidden = true
    }

    // Reply preview chip
    if let reply = m.replyPreview {
      replyPreviewView.isHidden = false
      replyPreviewView.frame = reply.frame
      replyPreviewView.apply(reply, theme: theme, onTapLocate: callbacks.onTapLocateMessage)
    } else {
      replyPreviewView.isHidden = true
    }

    // Body
    if let bubble = m.bubbleFrame {
      bubbleView.isHidden = false
      bubbleView.frame = bubble
      bubbleView.backgroundColor = theme.ownBubble.uiColor
    } else {
      bubbleView.isHidden = true
    }
    let extent = BodyView.extent(of: m.body)
    bodyView.isHidden = m.body.elements.isEmpty
    bodyView.frame = CGRect(origin: m.bodyOrigin, size: extent)
    bodyView.apply(m.body, theme: theme, hairline: hairline, callbacks: callbacks)

    // Extras
    extraViews.forEach { $0.removeFromSuperview() }
    extraViews.removeAll()
    optionsCard = nil
    for extra in m.extras {
      let view: UIView
      switch extra {
      case .images(let layout, _):
        view = ImageStackView(layout: layout, theme: theme, callbacks: callbacks)
      case .audio(let layout, _):
        view = AudioCardView(layout: layout, theme: theme)
      case .video(let layout, _):
        view = VideoCardView(layout: layout, theme: theme, onTap: callbacks.onTapAttachment)
      case .file(let layout, _):
        view = FileCardView(layout: layout, theme: theme, onTap: callbacks.onTapAttachment)
      case .options(let layout, _):
        let card = OptionsCardView(
          layout: layout, theme: theme, draft: optionsDraft, otherOpen: optionsOtherOpen,
          callbacks: callbacks)
        optionsCard = card
        view = card
      case .linkedTask(let layout, _):
        view = LinkedTaskCardView(layout: layout, theme: theme, callbacks: callbacks)
      case .reactions(let layout, _):
        view = ReactionsRowView(layout: layout, theme: theme, onTap: callbacks.onTapReaction)
      case .thread(let layout, _):
        view = ThreadSummaryView(layout: layout, theme: theme, onTap: callbacks.onTapThreadSummary)
      }
      view.frame = extra.frame
      contentView.addSubview(view)
      extraViews.append(view)
    }
    applyHorizontalWidthDelta()
  }

  /// Keeps right-aligned own-message bubbles and attachments anchored to the
  /// trailing edge while the cell's width animates or is split-dragged, before
  /// the background layout pass commits reflowed text at the resting width.
  private func applyHorizontalWidthDelta() {
    guard let layout = boundLayout, let m = boundRow, m.message.isOwn, bounds.width > 0 else {
      return
    }
    let rawDelta = bounds.width - layout.width
    let minOriginX = min(
      min(
        m.replyPreview?.frame.minX ?? .greatestFiniteMagnitude,
        m.bubbleFrame?.minX ?? .greatestFiniteMagnitude
      ),
      m.extras.map(\.frame.minX).min() ?? .greatestFiniteMagnitude
    )
    let dx = minOriginX < .greatestFiniteMagnitude ? max(14 - minOriginX, rawDelta) : rawDelta
    if let reply = m.replyPreview {
      replyPreviewView.frame = reply.frame.offsetBy(dx: dx, dy: 0)
    }
    if let bubble = m.bubbleFrame {
      bubbleView.frame = bubble.offsetBy(dx: dx, dy: 0)
    }
    if !bodyView.isHidden {
      let extent = BodyView.extent(of: m.body)
      bodyView.frame = CGRect(
        origin: CGPoint(x: m.bodyOrigin.x + dx, y: m.bodyOrigin.y),
        size: extent
      )
    }
    for (view, extra) in zip(extraViews, m.extras) {
      view.frame = extra.frame.offsetBy(dx: dx, dy: 0)
    }
  }

  func focusOptionsOtherField() {
    optionsCard?.focusOtherField()
  }

  func applySelection(active: Bool, selected: Bool, theme: StreamTheme) {
    selectionDot.isHidden = !active
    if active {
      selectionDot.image = UIImage(systemName: selected ? "checkmark.circle.fill" : "circle")
      selectionDot.tintColor = selected ? theme.accent.uiColor : theme.textMuted.uiColor
    }
    contentView.backgroundColor = selected ? theme.elevated.uiColor : .clear
  }

  func flashHighlight(color: UIColor) {
    contentView.backgroundColor = color
    UIView.animate(withDuration: 1.4, delay: 0.35, options: [.curveEaseOut, .allowUserInteraction])
    {
      self.contentView.backgroundColor = .clear
    }
  }

  private func authorTapped() {
    guard !selectionActive, !boundAuthorHandle.isEmpty else { return }
    onTapAuthorName?(boundAuthorHandle)
  }

  @objc private func avatarTapped() {
    guard !selectionActive, !boundAuthorId.isEmpty else { return }
    onTapAuthorAvatar?(boundAuthorKind, boundAuthorId)
  }

  @objc private func handleLongPress(_ gesture: UILongPressGestureRecognizer) {
    guard gesture.state == .began, !selectionActive, let win = window else { return }
    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    onLongPress?(boundMessageId, gesture.location(in: win))
  }

  @objc private func handleSecondaryClick(_ gesture: UITapGestureRecognizer) {
    guard gesture.state == .ended, !selectionActive, let win = window else { return }
    onLongPress?(boundMessageId, gesture.location(in: win))
  }

  @objc private func handleSelectTap() {
    guard selectionActive else { return }
    onToggleSelect?(boundMessageId)
  }
}

/// Day separator (`— Today —`) or unread divider (`— New —`).
final class DividerRowCell: UICollectionViewCell {
  static let reuseId = "DividerRowCell"

  private let canvas = StreamCanvasView()
  private var boundLayout: RowLayout?

  override init(frame: CGRect) {
    super.init(frame: frame)
    canvas.isUserInteractionEnabled = false
    contentView.addSubview(canvas)
  }

  required init?(coder: NSCoder) { nil }

  override func layoutSubviews() {
    super.layoutSubviews()
    applyHorizontalAlignment()
  }

  override func preferredLayoutAttributesFitting(_ attrs: UICollectionViewLayoutAttributes)
    -> UICollectionViewLayoutAttributes
  {
    attrs
  }

  func configure(layout: RowLayout, divider: DividerLayout) {
    boundLayout = layout
    canvas.items = [
      .fill(divider.leftLine, divider.lineColor, 0),
      .fill(divider.rightLine, divider.lineColor, 0),
      .text(divider.label, divider.labelFrame.origin),
    ]
    applyHorizontalAlignment()
  }

  private func applyHorizontalAlignment() {
    guard let layout = boundLayout else { return }
    let dx = bounds.width > 0 ? (bounds.width - layout.width) / 2 : 0
    canvas.frame = CGRect(x: dx, y: 0, width: layout.width, height: layout.height)
  }
}

private func taskEventItems(_ event: TaskEventLayout, origin: CGPoint, theme: StreamTheme)
  -> [StreamCanvasView.Item]
{
  let cube = event.cubeFrame.offsetBy(dx: origin.x, dy: origin.y)
  var items: [StreamCanvasView.Item] = []
  switch event.event.cubeKind {
  case "todo":
    items.append(.stroke(cube.insetBy(dx: 0.75, dy: 0.75), event.cubeColor, 1.5, 2, nil))
  case "unclaim":
    items.append(.stroke(cube.insetBy(dx: 0.5, dy: 0.5), theme.textMuted, 1, 1.5, [2, 1.5]))
  default:
    items.append(.fill(cube, event.cubeColor, 2))
  }
  items.append(
    .text(
      event.number, event.numberFrame.origin.applying(.init(translationX: origin.x, y: origin.y))))
  if let title = event.title {
    items.append(
      .text(title, event.titleFrame.origin.applying(.init(translationX: origin.x, y: origin.y))))
  }
  if let meta = event.meta {
    items.append(
      .text(meta, event.metaFrame.origin.applying(.init(translationX: origin.x, y: origin.y))))
  }
  return items
}

private func systemLineItems(
  _ line: SystemLineLayout,
  theme: StreamTheme,
  onAction: @escaping (String, String) -> Void
) -> ([StreamCanvasView.Item], [StreamCanvasView.TapRegion]) {
  switch line {
  case .text(let text, let frame):
    return ([.text(text, frame.origin)], [])
  case .taskEvent(let event, let frame):
    var taps: [StreamCanvasView.TapRegion] = []
    if let taskId = event.event.taskId {
      taps.append(
        .init(
          rect: frame,
          action: {
            onAction("task", taskId)
          }
        )
      )
    }
    return (taskEventItems(event, origin: frame.origin, theme: theme), taps)
  }
}

/// Inline, info-card, or collapsible Markdown system message row.
final class SystemRowCell: UICollectionViewCell {
  static let reuseId = "SystemRowCell"

  private let card = UIView()
  private let canvas = StreamCanvasView()
  private let chevron = UIImageView()
  private let bodyView = BodyView()
  private var boundLayout: RowLayout?

  override init(frame: CGRect) {
    super.init(frame: frame)
    card.layer.cornerRadius = 10
    card.layer.cornerCurve = .continuous
    contentView.addSubview(card)
    card.addSubview(canvas)
    chevron.isUserInteractionEnabled = false
    card.addSubview(chevron)
    card.addSubview(bodyView)
  }

  required init?(coder: NSCoder) { nil }

  override func preferredLayoutAttributesFitting(_ attrs: UICollectionViewLayoutAttributes)
    -> UICollectionViewLayoutAttributes
  {
    attrs
  }

  func configure(
    layout: RowLayout,
    system: SystemRowLayout,
    theme: StreamTheme,
    hairline: CGFloat,
    onToggleExpand: @escaping () -> Void,
    onAction: @escaping (String, String) -> Void,
    callbacks: MessageCellCallbacks
  ) {
    guard layout !== boundLayout else { return }
    boundLayout = layout
    card.frame = system.card
    card.backgroundColor = system.cardFill.uiColor
    card.layer.borderWidth = system.cardBorder == nil ? 0 : hairline
    card.layer.borderColor = system.cardBorder?.cgColor
    canvas.frame = card.bounds
    canvas.onTapRef = onAction

    switch system.content {
    case .line(let line):
      chevron.isHidden = true
      bodyView.isHidden = true
      // Line frames are card-relative already (offset by the card insets).
      let (items, taps) = systemLineItems(line, theme: theme, onAction: onAction)
      canvas.items = items
      canvas.taps = taps

    case .collapsible(let c):
      chevron.isHidden = false
      chevron.image = UIImage(
        systemName: c.expanded ? "chevron.down" : "chevron.right",
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 10, weight: .semibold)
      )
      chevron.tintColor = theme.textMuted.withAlpha(0.65).uiColor
      chevron.contentMode = .center
      chevron.frame = c.chevronFrame
      var items: [StreamCanvasView.Item] = [.text(c.badge, c.badgeFrame.origin)]
      if let preview = c.preview {
        items.append(.text(preview, c.previewFrame.origin))
      }
      canvas.items = items
      canvas.taps = [.init(rect: c.toggleFrame, action: onToggleExpand)]
      if let body = c.body {
        bodyView.isHidden = false
        bodyView.frame = CGRect(origin: c.bodyOrigin, size: BodyView.extent(of: body))
        bodyView.apply(body, theme: theme, hairline: hairline, callbacks: callbacks)
      } else {
        bodyView.isHidden = true
      }
    }
  }
}

/// System activity cluster: folded task event rows in a quiet strip.
final class ActivityClusterCell: UICollectionViewCell {
  static let reuseId = "ActivityClusterCell"

  private let canvas = StreamCanvasView()
  private var boundLayout: RowLayout?

  override init(frame: CGRect) {
    super.init(frame: frame)
    contentView.addSubview(canvas)
  }

  required init?(coder: NSCoder) { nil }

  override func preferredLayoutAttributesFitting(_ attrs: UICollectionViewLayoutAttributes)
    -> UICollectionViewLayoutAttributes
  {
    attrs
  }

  func configure(
    layout: RowLayout, cluster: ClusterLayout, theme: StreamTheme,
    onAction: @escaping (String, String) -> Void
  ) {
    guard layout !== boundLayout else { return }
    boundLayout = layout
    canvas.frame = CGRect(x: 0, y: 0, width: layout.width, height: layout.height)
    canvas.onTapRef = onAction
    var items: [StreamCanvasView.Item] = []
    var taps: [StreamCanvasView.TapRegion] = []
    for line in cluster.lines {
      let (i, t) = systemLineItems(line, theme: theme, onAction: onAction)
      items.append(contentsOf: i)
      taps.append(contentsOf: t)
    }
    canvas.items = items
    canvas.taps = taps
  }
}
