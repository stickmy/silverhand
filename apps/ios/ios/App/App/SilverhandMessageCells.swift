import SilverhandNative
import UIKit

/// Main human/agent message cell: left-aligned avatar + header + content OR
/// right-aligned monochrome own-message bubble, plus all rich blocks & cards.
final class MessageRowCell: UICollectionViewCell {
  static let reuseId = "MessageRowCell"

  private let selectionDot = UIImageView()
  private let avatarView = UIImageView()
  private let avatarFallbackLabel = UILabel()
  private let authorButton = UIButton(type: .system)
  private let timeLabel = UILabel()
  private let headerStack = UIStackView()
  private let bubbleView = UIView()
  private let blocksStack = UIStackView()
  private let extrasStack = UIStackView()
  private let contentColumn = UIStackView()
  private let outerRow = UIStackView()

  private var topConstraint: NSLayoutConstraint!
  private var bubbleLeading: NSLayoutConstraint?
  private var bubbleTrailing: NSLayoutConstraint?
  private var avatarLoadTask: Task<Void, Never>?
  private var boundMessageId: String = ""
  private var boundAuthorHandle: String = ""
  private var boundAuthorKind: String = ""
  private var boundAuthorId: String = ""
  private var selectionActive = false

  var onLongPress: ((String, CGPoint) -> Void)?
  var onToggleSelect: ((String) -> Void)?
  var onTapAuthorName: ((String) -> Void)?
  var onTapAuthorAvatar: ((String, String) -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)

    selectionDot.contentMode = .scaleAspectFit
    selectionDot.translatesAutoresizingMaskIntoConstraints = false
    selectionDot.widthAnchor.constraint(equalToConstant: 22).isActive = true
    selectionDot.heightAnchor.constraint(equalToConstant: 22).isActive = true
    selectionDot.isHidden = true

    avatarView.contentMode = .scaleAspectFill
    avatarView.clipsToBounds = true
    avatarView.layer.cornerRadius = 16
    avatarView.isUserInteractionEnabled = true
    avatarView.translatesAutoresizingMaskIntoConstraints = false
    avatarView.widthAnchor.constraint(equalToConstant: 32).isActive = true
    avatarView.heightAnchor.constraint(equalToConstant: 32).isActive = true
    avatarView.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(avatarTapped)))

    avatarFallbackLabel.font = .systemFont(ofSize: 13, weight: .semibold)
    avatarFallbackLabel.textAlignment = .center
    avatarFallbackLabel.translatesAutoresizingMaskIntoConstraints = false
    avatarView.addSubview(avatarFallbackLabel)
    NSLayoutConstraint.activate([
      avatarFallbackLabel.centerXAnchor.constraint(equalTo: avatarView.centerXAnchor),
      avatarFallbackLabel.centerYAnchor.constraint(equalTo: avatarView.centerYAnchor),
    ])

    authorButton.titleLabel?.font = .systemFont(ofSize: 14, weight: .semibold)
    authorButton.contentHorizontalAlignment = .leading
    authorButton.addTarget(self, action: #selector(authorTapped), for: .touchUpInside)

    timeLabel.font = .systemFont(ofSize: 11.5)
    timeLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

    headerStack.axis = .horizontal
    headerStack.alignment = .firstBaseline
    headerStack.spacing = 6
    headerStack.addArrangedSubview(authorButton)
    headerStack.addArrangedSubview(timeLabel)
    headerStack.addArrangedSubview(UIView())

    blocksStack.axis = .vertical
    blocksStack.spacing = 8
    blocksStack.translatesAutoresizingMaskIntoConstraints = false

    bubbleView.layer.cornerRadius = 16
    bubbleView.addSubview(blocksStack)

    extrasStack.axis = .vertical
    extrasStack.spacing = 6
    extrasStack.alignment = .fill

    contentColumn.axis = .vertical
    contentColumn.spacing = 4
    contentColumn.alignment = .fill
    contentColumn.addArrangedSubview(headerStack)
    contentColumn.addArrangedSubview(bubbleView)
    contentColumn.addArrangedSubview(extrasStack)
    extrasStack.widthAnchor.constraint(equalTo: contentColumn.widthAnchor).isActive = true

    outerRow.axis = .horizontal
    outerRow.alignment = .top
    outerRow.spacing = 10
    outerRow.addArrangedSubview(selectionDot)
    outerRow.addArrangedSubview(avatarView)
    outerRow.addArrangedSubview(contentColumn)
    outerRow.translatesAutoresizingMaskIntoConstraints = false
    contentView.addSubview(outerRow)

    topConstraint = outerRow.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 8)
    NSLayoutConstraint.activate([
      topConstraint,
      outerRow.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 14),
      outerRow.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -14),
      outerRow.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -4),
    ])

    let longPress = UILongPressGestureRecognizer(target: self, action: #selector(handleLongPress(_:)))
    longPress.minimumPressDuration = 0.42
    contentView.addGestureRecognizer(longPress)

    if #available(iOS 13.4, *) {
      let secondaryTap = UITapGestureRecognizer(target: self, action: #selector(handleSecondaryClick(_:)))
      secondaryTap.buttonMaskRequired = .secondary
      contentView.addGestureRecognizer(secondaryTap)
    }

    let selectTap = UITapGestureRecognizer(target: self, action: #selector(handleSelectTap))
    selectTap.cancelsTouchesInView = false
    contentView.addGestureRecognizer(selectTap)
  }

  required init?(coder: NSCoder) { nil }

  override func prepareForReuse() {
    super.prepareForReuse()
    avatarLoadTask?.cancel()
    avatarLoadTask = nil
    avatarView.image = nil
    blocksStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
    extrasStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
    contentView.backgroundColor = .clear
  }

  func configure(
    message: StreamMessageData,
    blocks: [ParsedMessageBlock],
    palette: ResolvedStreamPalette,
    selectionActive: Bool,
    selected: Bool,
    imagesExpanded: Bool,
    optionsDraft: MessageOptionsDraft?,
    callbacks: MessageCellCallbacks
  ) {
    // `reconfigureItems` invokes the cell provider in place without calling
    // `prepareForReuse`, so always reset dynamic subviews and pending loads.
    avatarLoadTask?.cancel()
    avatarLoadTask = nil
    avatarView.image = nil
    blocksStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
    extrasStack.arrangedSubviews.forEach { $0.removeFromSuperview() }

    boundMessageId = message.messageId
    boundAuthorHandle = message.author.handle
    boundAuthorKind = message.author.kind
    boundAuthorId = message.author.id
    self.selectionActive = selectionActive

    topConstraint.constant = message.grouped ? 2 : 8
    contentView.alpha = message.state == "pending" ? 0.65 : 1.0

    selectionDot.isHidden = !selectionActive
    if selectionActive {
      selectionDot.image = UIImage(systemName: selected ? "checkmark.circle.fill" : "circle")
      selectionDot.tintColor = selected ? palette.accent : palette.textMuted
    }
    contentView.backgroundColor = selected ? palette.elevated : .clear

    // Own-message right-aligned monochrome bubble vs left-aligned avatar row
    let isOwn = message.isOwn
    avatarView.isHidden = isOwn
    headerStack.isHidden = isOwn || message.grouped
    if !isOwn {
      avatarView.alpha = message.grouped ? 0 : 1
      avatarView.isUserInteractionEnabled = !message.grouped && !message.author.id.isEmpty
      avatarView.backgroundColor = palette.elevated
      avatarFallbackLabel.textColor = palette.textSecondary
      let initial = String(message.author.displayName.prefix(1)).uppercased()
      avatarFallbackLabel.text = initial
      avatarFallbackLabel.isHidden = false
      if !message.grouped, let path = message.author.avatarPath, !path.isEmpty {
        if let cached = SilverhandMediaCache.shared.cachedImage(for: path) {
          avatarView.image = cached
          avatarFallbackLabel.isHidden = true
        } else {
          let expectedId = message.messageId
          avatarLoadTask = Task { @MainActor [weak self] in
            if let img = await SilverhandMediaCache.shared.loadImage(path: path),
               !Task.isCancelled, self?.boundMessageId == expectedId
            {
              self?.avatarView.image = img
              self?.avatarFallbackLabel.isHidden = true
            }
          }
        }
      }
      authorButton.setTitle(message.author.displayName, for: .normal)
      authorButton.setTitleColor(palette.textPrimary, for: .normal)
      timeLabel.text = message.timeLabel
      timeLabel.textColor = palette.textMuted
    }

    // Configure bubble surface & padding
    bubbleView.subviews.forEach { _ in }
    NSLayoutConstraint.deactivate([bubbleLeading, bubbleTrailing].compactMap { $0 })
    blocksStack.removeFromSuperview()
    bubbleView.addSubview(blocksStack)

    let hasBody = !blocks.isEmpty
    bubbleView.isHidden = !hasBody
    if hasBody {
      if isOwn {
        bubbleView.backgroundColor = palette.ownBubble
        bubbleView.layer.cornerRadius = 16
        contentColumn.alignment = .trailing
        NSLayoutConstraint.activate([
          blocksStack.topAnchor.constraint(equalTo: bubbleView.topAnchor, constant: 9),
          blocksStack.leadingAnchor.constraint(equalTo: bubbleView.leadingAnchor, constant: 13),
          blocksStack.trailingAnchor.constraint(equalTo: bubbleView.trailingAnchor, constant: -13),
          blocksStack.bottomAnchor.constraint(equalTo: bubbleView.bottomAnchor, constant: -9),
        ])
        bubbleLeading = bubbleView.leadingAnchor.constraint(greaterThanOrEqualTo: contentColumn.leadingAnchor, constant: 44)
        bubbleTrailing = bubbleView.trailingAnchor.constraint(equalTo: contentColumn.trailingAnchor)
      } else {
        bubbleView.backgroundColor = .clear
        bubbleView.layer.cornerRadius = 0
        contentColumn.alignment = .fill
        NSLayoutConstraint.activate([
          blocksStack.topAnchor.constraint(equalTo: bubbleView.topAnchor),
          blocksStack.leadingAnchor.constraint(equalTo: bubbleView.leadingAnchor),
          blocksStack.trailingAnchor.constraint(equalTo: bubbleView.trailingAnchor),
          blocksStack.bottomAnchor.constraint(equalTo: bubbleView.bottomAnchor),
        ])
        bubbleLeading = bubbleView.leadingAnchor.constraint(equalTo: contentColumn.leadingAnchor)
        bubbleTrailing = bubbleView.trailingAnchor.constraint(equalTo: contentColumn.trailingAnchor)
      }
      NSLayoutConstraint.activate([bubbleLeading!, bubbleTrailing!])

      var mermaidIndex = 0
      for block in blocks {
        blocksStack.addArrangedSubview(
          Self.makeBlockView(
            block,
            palette: palette,
            isOwnBubble: isOwn,
            mermaidIndex: &mermaidIndex,
            callbacks: callbacks
          )
        )
      }
    } else {
      contentColumn.alignment = isOwn ? .trailing : .fill
    }

    // Extras below message body: attachments, options card, linked task card, reactions, thread summary.
    // On own right-aligned messages, cap every extra to the same `-44pt` max width
    // as `bubbleView` so cards never spill past the own-message column into the avatar gutter.
    extrasStack.alignment = isOwn ? .trailing : .leading
    let maxExtraOffset: CGFloat = isOwn ? -44 : 0

    if let attachments = message.attachments, !attachments.isEmpty {
      let images = attachments.filter { $0.kind == "image" }
      let files = attachments.filter { $0.kind != "image" }
      if !images.isEmpty {
        extrasStack.addArrangedSubview(
          ImageStackView(
            images: images,
            palette: palette,
            alignTrailing: isOwn,
            initialExpanded: imagesExpanded,
            onTapImage: callbacks.onTapAttachment,
            onToggleExpanded: callbacks.onToggleImageStackExpanded,
            onInvalidate: callbacks.onInvalidateLayout
          )
        )
      }
      for file in files {
        let card = AttachmentCardView(item: file, palette: palette, onTap: callbacks.onTapAttachment)
        extrasStack.addArrangedSubview(card)
        card.widthAnchor.constraint(lessThanOrEqualTo: extrasStack.widthAnchor, constant: maxExtraOffset).isActive = true
      }
    }

    if let options = message.options {
      let card = MessageOptionsCardView(
        options: options,
        palette: palette,
        initialDraft: optionsDraft,
        onTapSingle: callbacks.onTapOption,
        onSubmit: callbacks.onSubmitOptions,
        onWithdraw: callbacks.onWithdrawAnswer,
        onDraftChange: callbacks.onOptionsDraftChange,
        onInvalidate: callbacks.onInvalidateLayout
      )
      card.widthAnchor.constraint(lessThanOrEqualToConstant: 440).isActive = true
      extrasStack.addArrangedSubview(card)
      if !isOwn {
        card.widthAnchor.constraint(equalTo: extrasStack.widthAnchor).isActive = true
      } else {
        card.widthAnchor.constraint(lessThanOrEqualTo: extrasStack.widthAnchor, constant: maxExtraOffset).isActive = true
      }
    }

    if let linkedTask = message.linkedTask {
      let card = LinkedTaskCardView(
        task: linkedTask,
        palette: palette,
        onTapCard: callbacks.onTapLinkedTask,
        onSelectStatus: callbacks.onTapLinkedTaskStatus
      )
      extrasStack.addArrangedSubview(card)
      card.widthAnchor.constraint(lessThanOrEqualTo: extrasStack.widthAnchor, constant: maxExtraOffset).isActive = true
    }

    if let reactions = message.reactions, !reactions.isEmpty {
      let row = ReactionsRowView(reactions: reactions, palette: palette, onTap: callbacks.onTapReaction)
      extrasStack.addArrangedSubview(row)
      row.widthAnchor.constraint(lessThanOrEqualTo: extrasStack.widthAnchor, constant: maxExtraOffset).isActive = true
    }

    if let thread = message.threadSummary {
      let view = ThreadSummaryRowView(summary: thread, palette: palette, onTap: callbacks.onTapThreadSummary)
      extrasStack.addArrangedSubview(view)
      let hasPreviews = thread.previews?.isEmpty == false
      if hasPreviews {
        if isOwn {
          view.widthAnchor.constraint(lessThanOrEqualTo: extrasStack.widthAnchor, constant: maxExtraOffset).isActive = true
        } else {
          view.widthAnchor.constraint(equalTo: extrasStack.widthAnchor).isActive = true
        }
      } else {
        view.widthAnchor.constraint(lessThanOrEqualTo: extrasStack.widthAnchor, constant: maxExtraOffset).isActive = true
      }
    }

    extrasStack.isHidden = extrasStack.arrangedSubviews.isEmpty
  }

  func flashHighlight(color: UIColor) {
    contentView.backgroundColor = color
    UIView.animate(withDuration: 1.4, delay: 0.35, options: [.curveEaseOut, .allowUserInteraction]) {
      self.contentView.backgroundColor = .clear
    }
  }

  static func makeBlockView(
    _ block: ParsedMessageBlock,
    palette: ResolvedStreamPalette,
    isOwnBubble: Bool,
    mermaidIndex: inout Int,
    callbacks: MessageCellCallbacks
  ) -> UIView {
    switch block {
    case let .paragraph(runs):
      let tv = TappableRichTextView()
      tv.onTapRef = callbacks.onTapRef
      tv.attributedText = MessageAttributedBuilder.build(runs: runs, palette: palette, isOwnBubble: isOwnBubble)
      return tv

    case let .heading(level, runs):
      let tv = TappableRichTextView()
      tv.onTapRef = callbacks.onTapRef
      tv.attributedText = MessageAttributedBuilder.build(runs: runs, palette: palette, isOwnBubble: isOwnBubble, headingLevel: level)
      return tv

    case let .codeBlock(language, code):
      return CodeBlockView(language: language, code: code, palette: palette, onCopy: callbacks.onCopyCode)

    case let .mermaid(source):
      let idx = mermaidIndex
      mermaidIndex += 1
      return MermaidBlockView(
        source: source,
        palette: palette,
        initialShowingSource: callbacks.isMermaidShowingSource(idx),
        onCopy: callbacks.onCopyCode,
        onExpand: callbacks.onPreviewMermaidImage,
        onToggleShowingSource: { showing in
          callbacks.onToggleMermaidSource(idx, showing)
        },
        onInvalidate: callbacks.onInvalidateLayout
      )

    case let .blockquote(nested):
      let wrap = UIView()
      let rail = UIView()
      rail.backgroundColor = isOwnBubble ? palette.ownText.withAlphaComponent(0.45) : palette.border
      rail.layer.cornerRadius = 1.5
      rail.translatesAutoresizingMaskIntoConstraints = false
      let inner = UIStackView(arrangedSubviews: nested.map {
        makeBlockView($0, palette: palette, isOwnBubble: isOwnBubble, mermaidIndex: &mermaidIndex, callbacks: callbacks)
      })
      inner.axis = .vertical
      inner.spacing = 6
      inner.translatesAutoresizingMaskIntoConstraints = false
      wrap.addSubview(rail)
      wrap.addSubview(inner)
      NSLayoutConstraint.activate([
        rail.topAnchor.constraint(equalTo: wrap.topAnchor, constant: 2),
        rail.bottomAnchor.constraint(equalTo: wrap.bottomAnchor, constant: -2),
        rail.leadingAnchor.constraint(equalTo: wrap.leadingAnchor),
        rail.widthAnchor.constraint(equalToConstant: 3),
        inner.topAnchor.constraint(equalTo: wrap.topAnchor),
        inner.leadingAnchor.constraint(equalTo: rail.trailingAnchor, constant: 10),
        inner.trailingAnchor.constraint(equalTo: wrap.trailingAnchor),
        inner.bottomAnchor.constraint(equalTo: wrap.bottomAnchor),
      ])
      return wrap

    case let .list(ordered, startIndex, items):
      let stack = UIStackView()
      stack.axis = .vertical
      stack.spacing = 4
      for (idx, item) in items.enumerated() {
        let marker = UILabel()
        if let checked = item.checkbox {
          marker.text = checked ? "☑" : "☐"
        } else {
          marker.text = ordered ? "\(startIndex + idx)." : "•"
        }
        marker.font = .systemFont(ofSize: 14, weight: .medium)
        marker.textColor = isOwnBubble ? palette.ownText.withAlphaComponent(0.8) : palette.textMuted
        marker.setContentHuggingPriority(.required, for: .horizontal)
        marker.setContentCompressionResistancePriority(.required, for: .horizontal)

        let body = UIStackView(arrangedSubviews: item.blocks.map {
          Self.makeBlockView($0, palette: palette, isOwnBubble: isOwnBubble, mermaidIndex: &mermaidIndex, callbacks: callbacks)
        })
        body.axis = .vertical
        body.spacing = 4

        let row = UIStackView(arrangedSubviews: [marker, body])
        row.axis = .horizontal
        row.alignment = .top
        row.spacing = 6
        stack.addArrangedSubview(row)
      }
      return stack

    case let .table(headers, rows):
      return TableBlockView(
        headers: headers,
        rows: rows,
        palette: palette,
        isOwnBubble: isOwnBubble,
        onTapRef: callbacks.onTapRef
      )

    case .thematicBreak:
      let line = UIView()
      line.backgroundColor = isOwnBubble ? palette.ownText.withAlphaComponent(0.28) : palette.border
      line.heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale).isActive = true
      return line

    case let .oversizedPlainText(text):
      let label = UILabel()
      label.numberOfLines = 0
      label.font = .monospacedSystemFont(ofSize: 12.5, weight: .regular)
      label.textColor = isOwnBubble ? palette.ownText : palette.textSecondary
      label.text = text
      return label
    }
  }

  @objc private func authorTapped() {
    guard !selectionActive, !boundAuthorHandle.isEmpty else { return }
    onTapAuthorName?(boundAuthorHandle)
  }

  @objc private func avatarTapped() {
    guard !selectionActive, !boundAuthorId.isEmpty else { return }
    onTapAuthorAvatar?(boundAuthorKind, boundAuthorId)
  }

  @objc private func handleLongPress(_ gesture: UILongPressGestureRecognizer) {
    guard gesture.state == .began, !selectionActive, let win = window else { return }
    let pt = gesture.location(in: win)
    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    onLongPress?(boundMessageId, pt)
  }

  @objc private func handleSecondaryClick(_ gesture: UITapGestureRecognizer) {
    guard gesture.state == .ended, !selectionActive, let win = window else { return }
    let pt = gesture.location(in: win)
    onLongPress?(boundMessageId, pt)
  }

  @objc private func handleSelectTap() {
    guard selectionActive else { return }
    onToggleSelect?(boundMessageId)
  }
}

/// Day separator (`— Today —`) or unread divider (`— New —`).
final class DividerRowCell: UICollectionViewCell {
  static let reuseId = "DividerRowCell"

  private let leftLine = UIView()
  private let rightLine = UIView()
  private let label = UILabel()

  override init(frame: CGRect) {
    super.init(frame: frame)
    leftLine.heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale).isActive = true
    rightLine.heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale).isActive = true
    label.font = .systemFont(ofSize: 12, weight: .medium)
    label.setContentHuggingPriority(.required, for: .horizontal)

    let stack = UIStackView(arrangedSubviews: [leftLine, label, rightLine])
    stack.axis = .horizontal
    stack.alignment = .center
    stack.spacing = 10
    stack.translatesAutoresizingMaskIntoConstraints = false
    contentView.addSubview(stack)

    NSLayoutConstraint.activate([
      leftLine.widthAnchor.constraint(equalTo: rightLine.widthAnchor),
      stack.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 10),
      stack.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 16),
      stack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),
      stack.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -10),
    ])
  }

  required init?(coder: NSCoder) { nil }

  func configure(text: String, unread: Bool, palette: ResolvedStreamPalette) {
    label.text = text
    let color = unread ? palette.danger : palette.textMuted
    label.textColor = color
    leftLine.backgroundColor = unread ? palette.danger.withAlphaComponent(0.5) : palette.border
    rightLine.backgroundColor = leftLine.backgroundColor
  }
}

/// Structured task event line matching Web's `TaskEventRow` + `chrome.css`:
/// leading 7x7 status cube (hollow for `todo`, dashed for `unclaim`, solid for
/// other statuses) + muted tabular `#N` + truncated secondary title, plus
/// trailing muted meta on wide strips (>= 420pt).
final class TaskEventLineView: UIView {
  private let cubeContainer = UIView()
  private let dashedBorder = CAShapeLayer()
  private let numberLabel = UILabel()
  private let titleLabel = UILabel()
  private let metaLabel = UILabel()
  private let stack = UIStackView()

  private var taskId: String?
  private var hasTitle = false
  private var hasMeta = false
  private var hasDegradedMeta = false
  private var onTapTask: ((String) -> Void)?

  init(
    event: StreamTaskEventLine,
    palette: ResolvedStreamPalette,
    onTapTask: @escaping (String) -> Void
  ) {
    self.taskId = event.taskId
    self.onTapTask = onTapTask
    super.init(frame: .zero)

    cubeContainer.translatesAutoresizingMaskIntoConstraints = false
    cubeContainer.widthAnchor.constraint(equalToConstant: 7).isActive = true
    cubeContainer.heightAnchor.constraint(equalToConstant: 7).isActive = true
    cubeContainer.layer.cornerRadius = 2

    let cubeColor = UIColor.fromCSS(event.cubeColor, fallback: palette.textMuted)
    if event.cubeKind == "todo" {
      cubeContainer.backgroundColor = .clear
      cubeContainer.layer.borderWidth = 1.5
      cubeContainer.layer.borderColor = cubeColor.cgColor
    } else if event.cubeKind == "unclaim" {
      cubeContainer.backgroundColor = .clear
      dashedBorder.fillColor = UIColor.clear.cgColor
      dashedBorder.strokeColor = palette.textMuted.cgColor
      dashedBorder.lineWidth = 1
      dashedBorder.lineDashPattern = [2, 1.5]
      dashedBorder.path = UIBezierPath(roundedRect: CGRect(x: 0.5, y: 0.5, width: 6, height: 6), cornerRadius: 1.5).cgPath
      cubeContainer.layer.addSublayer(dashedBorder)
    } else {
      cubeContainer.backgroundColor = cubeColor
    }

    numberLabel.text = event.taskNumberLabel
    numberLabel.font = .monospacedDigitSystemFont(ofSize: 12.5, weight: .medium)
    numberLabel.textColor = palette.textMuted
    numberLabel.setContentHuggingPriority(.required, for: .horizontal)
    numberLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

    let titleText = event.taskTitle?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    hasTitle = !titleText.isEmpty
    titleLabel.text = titleText
    titleLabel.font = .systemFont(ofSize: 12.5, weight: .regular)
    titleLabel.textColor = palette.textSecondary
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.isHidden = !hasTitle
    titleLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)
    titleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

    let metaText = event.metaText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let degradedText = event.degradedMetaText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    hasMeta = !metaText.isEmpty
    hasDegradedMeta = !degradedText.isEmpty
    metaLabel.text = hasMeta ? metaText : degradedText
    metaLabel.font = .systemFont(ofSize: 12.5, weight: .regular)
    metaLabel.textColor = palette.textMuted
    metaLabel.lineBreakMode = .byTruncatingTail
    metaLabel.setContentHuggingPriority(.required, for: .horizontal)
    metaLabel.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)

    let taskRefGroup = UIStackView(arrangedSubviews: [numberLabel, titleLabel])
    taskRefGroup.axis = .horizontal
    taskRefGroup.alignment = .center
    taskRefGroup.spacing = 4

    stack.axis = .horizontal
    stack.alignment = .center
    stack.spacing = 8
    stack.addArrangedSubview(cubeContainer)
    stack.addArrangedSubview(taskRefGroup)
    stack.addArrangedSubview(metaLabel)
    stack.addArrangedSubview(UIView())
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)

    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: topAnchor, constant: 2),
      stack.leadingAnchor.constraint(equalTo: leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: trailingAnchor),
      stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -2),
    ])

    if event.taskId != nil {
      addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(handleTap)))
    }
    updateMetaVisibility()
  }

  required init?(coder: NSCoder) { nil }

  override func layoutSubviews() {
    super.layoutSubviews()
    updateMetaVisibility()
  }

  /// Matches `@container activity-strip (max-width: 419px)`: narrow strips keep
  /// each task line to the cube + `#N title`, while wide strips include trailing
  /// meta. Degraded rows without a title still show their status/verb word.
  private func updateMetaVisibility() {
    let wide = bounds.width >= 420
    if hasTitle {
      metaLabel.isHidden = !wide || !hasMeta
    } else {
      metaLabel.isHidden = !(hasMeta || hasDegradedMeta)
    }
  }

  @objc private func handleTap() {
    guard let taskId else { return }
    onTapTask?(taskId)
  }
}

/// Inline, info-card, or collapsible Markdown system message row.
final class SystemRowCell: UICollectionViewCell {
  static let reuseId = "SystemRowCell"

  private let card = UIView()
  private let contentStack = UIStackView()
  private let textView = TappableRichTextView()
  private var leadingConstraint: NSLayoutConstraint!
  private var stackTop: NSLayoutConstraint!
  private var stackBottom: NSLayoutConstraint!
  private var stackLeading: NSLayoutConstraint!
  private var stackTrailing: NSLayoutConstraint!
  private var onToggleExpand: (() -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    card.layer.cornerRadius = 10
    card.layer.cornerCurve = .continuous
    card.translatesAutoresizingMaskIntoConstraints = false
    contentStack.axis = .vertical
    contentStack.spacing = 0
    contentStack.translatesAutoresizingMaskIntoConstraints = false
    card.addSubview(contentStack)
    contentView.addSubview(card)

    leadingConstraint = card.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 56)
    stackTop = contentStack.topAnchor.constraint(equalTo: card.topAnchor, constant: 4)
    stackLeading = contentStack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 8)
    stackTrailing = contentStack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -8)
    stackBottom = contentStack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -4)

    NSLayoutConstraint.activate([
      leadingConstraint,
      card.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4),
      card.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),
      card.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -4),
      stackTop,
      stackLeading,
      stackTrailing,
      stackBottom,
    ])
  }

  required init?(coder: NSCoder) { nil }

  override func prepareForReuse() {
    super.prepareForReuse()
    onToggleExpand = nil
    contentStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
  }

  func configure(
    row: StreamSystemRowData,
    palette: ResolvedStreamPalette,
    isExpanded: Bool,
    onToggleExpand: @escaping () -> Void,
    onAction: @escaping (String, String) -> Void,
    onTapRef: @escaping (String, String) -> Void,
    onCopyCode: @escaping (String) -> Void
  ) {
    contentStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
    self.onToggleExpand = onToggleExpand

    if let cardData = row.collapsibleMarkdown {
      leadingConstraint.constant = 16
      stackTop.constant = 10
      stackBottom.constant = -10
      stackLeading.constant = 12
      stackTrailing.constant = -12
      contentStack.spacing = 6
      card.backgroundColor = palette.dark
        ? UIColor.white.withAlphaComponent(0.05)
        : UIColor.black.withAlphaComponent(0.035)
      card.layer.borderWidth = 0

      let headerTap = UIControl()
      headerTap.addTarget(self, action: #selector(handleToggleTap), for: .touchUpInside)

      let chevronConfig = UIImage.SymbolConfiguration(pointSize: 10, weight: .semibold)
      let chevron = UIImageView(
        image: UIImage(
          systemName: isExpanded ? "chevron.down" : "chevron.right",
          withConfiguration: chevronConfig
        )
      )
      chevron.tintColor = palette.textMuted.withAlphaComponent(0.65)
      chevron.setContentHuggingPriority(.required, for: .horizontal)
      chevron.isUserInteractionEnabled = false

      let badge = UILabel()
      badge.attributedText = NSAttributedString(
        string: cardData.badgeLabel.uppercased(),
        attributes: [
          .font: UIFont.systemFont(ofSize: 11, weight: .semibold),
          .foregroundColor: palette.accent,
          .kern: 0.6,
        ]
      )
      badge.isUserInteractionEnabled = false

      let headerRow = UIStackView(arrangedSubviews: [chevron, badge, UIView()])
      headerRow.axis = .horizontal
      headerRow.alignment = .center
      headerRow.spacing = 6
      headerRow.isUserInteractionEnabled = false
      headerRow.translatesAutoresizingMaskIntoConstraints = false
      headerTap.addSubview(headerRow)
      NSLayoutConstraint.activate([
        headerRow.topAnchor.constraint(equalTo: headerTap.topAnchor),
        headerRow.leadingAnchor.constraint(equalTo: headerTap.leadingAnchor),
        headerRow.trailingAnchor.constraint(equalTo: headerTap.trailingAnchor),
        headerRow.bottomAnchor.constraint(equalTo: headerTap.bottomAnchor),
      ])
      contentStack.addArrangedSubview(headerTap)

      if isExpanded {
        let blocks = MessageMarkdownEngine.parse(
          content: cardData.markdown,
          refs: cardData.refs ?? StreamMessageRefs(),
          resolveTasks: true
        )
        let bodyStack = UIStackView()
        bodyStack.axis = .vertical
        bodyStack.spacing = 6
        var mermaidIdx = 0
        let callbacks = MessageCellCallbacks(
          onTapRef: onTapRef,
          onTapAttachment: { _ in },
          onTapReaction: { _ in },
          onTapLinkedTask: { taskId in onAction("task", taskId) },
          onTapLinkedTaskStatus: { _, _ in },
          onTapOption: { _ in },
          onSubmitOptions: { _, _ in },
          onWithdrawAnswer: {},
          onOptionsDraftChange: { _ in },
          onTapThreadSummary: { _, _ in },
          onCopyCode: onCopyCode,
          onPreviewMermaidImage: { _, _ in },
          isMermaidShowingSource: { _ in false },
          onToggleMermaidSource: { _, _ in },
          onToggleImageStackExpanded: { _ in },
          onInvalidateLayout: {}
        )
        for block in blocks {
          let view = MessageRowCell.makeBlockView(
            block,
            palette: palette,
            isOwnBubble: false,
            mermaidIndex: &mermaidIdx,
            callbacks: callbacks
          )
          bodyStack.addArrangedSubview(view)
        }
        contentStack.addArrangedSubview(bodyStack)
      } else {
        let previewTap = UIControl()
        previewTap.addTarget(self, action: #selector(handleToggleTap), for: .touchUpInside)

        let preview = UILabel()
        preview.text = cardData.previewLine
        preview.font = .systemFont(ofSize: 13.5, weight: .regular)
        preview.textColor = palette.textMuted
        preview.numberOfLines = 1
        preview.lineBreakMode = .byTruncatingTail
        preview.isUserInteractionEnabled = false
        preview.translatesAutoresizingMaskIntoConstraints = false
        previewTap.addSubview(preview)
        NSLayoutConstraint.activate([
          preview.topAnchor.constraint(equalTo: previewTap.topAnchor),
          preview.leadingAnchor.constraint(equalTo: previewTap.leadingAnchor),
          preview.trailingAnchor.constraint(equalTo: previewTap.trailingAnchor),
          preview.bottomAnchor.constraint(equalTo: previewTap.bottomAnchor),
        ])
        contentStack.addArrangedSubview(previewTap)
      }
      return
    }

    let isInfo = row.layout == "info"
    leadingConstraint.constant = isInfo ? 14 : 56
    stackTop.constant = 4
    stackBottom.constant = -4
    stackLeading.constant = 8
    stackTrailing.constant = -8
    contentStack.spacing = 0
    card.backgroundColor = isInfo ? palette.elevated : .clear
    card.layer.borderWidth = isInfo ? (1 / UIScreen.main.scale) : 0
    card.layer.borderColor = palette.border.cgColor

    if let taskEvent = row.taskEvent {
      let line = TaskEventLineView(event: taskEvent, palette: palette) { taskId in
        onAction("task", taskId)
      }
      contentStack.addArrangedSubview(line)
      return
    }

    textView.attributedText = Self.buildAttributed(row: row, palette: palette)
    textView.onTapRef = onAction
    contentStack.addArrangedSubview(textView)
  }

  @objc private func handleToggleTap() {
    onToggleExpand?()
  }

  static func buildAttributed(row: StreamSystemRowData, palette: ResolvedStreamPalette) -> NSAttributedString {
    let out = NSMutableAttributedString()
    for (idx, seg) in row.segments.enumerated() {
      if idx > 0 { out.append(NSAttributedString(string: " ")) }
      var attrs: [NSAttributedString.Key: Any] = [
        .font: UIFont.systemFont(ofSize: 12.5, weight: seg.tone == "badge" ? .semibold : .regular),
        .foregroundColor: seg.tone == "primary" ? palette.textPrimary : palette.textMuted,
      ]
      if seg.tone == "badge" {
        let color = seg.badgeColor.map { UIColor.fromCSS($0, fallback: .systemGray) } ?? palette.textSecondary
        attrs[.foregroundColor] = color
      }
      if let action = seg.action {
        attrs[.silverhandRefTap] = SilverhandRefTapTarget(refKind: action.kind, id: action.id)
      }
      out.append(NSAttributedString(string: seg.text, attributes: attrs))
    }
    return out
  }
}

/// System activity cluster matching Web's `SystemActivityCluster`: renders folded
/// latest-state task event rows directly in a quiet strip aligned to the chat
/// column (no collapsible `N records` toggle).
final class ActivityClusterCell: UICollectionViewCell {
  static let reuseId = "ActivityClusterCell"

  private let stack = UIStackView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    stack.axis = .vertical
    stack.spacing = 4
    stack.translatesAutoresizingMaskIntoConstraints = false
    contentView.addSubview(stack)

    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 6),
      stack.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 56),
      stack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),
      stack.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -6),
    ])
  }

  required init?(coder: NSCoder) { nil }

  override func prepareForReuse() {
    super.prepareForReuse()
    stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
  }

  func configure(
    cluster: StreamActivityClusterData,
    palette: ResolvedStreamPalette,
    onAction: @escaping (String, String) -> Void
  ) {
    stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
    for row in cluster.rows {
      if let taskEvent = row.taskEvent {
        let line = TaskEventLineView(event: taskEvent, palette: palette) { taskId in
          onAction("task", taskId)
        }
        stack.addArrangedSubview(line)
      } else {
        let tv = TappableRichTextView()
        tv.attributedText = SystemRowCell.buildAttributed(row: row, palette: palette)
        tv.onTapRef = onAction
        stack.addArrangedSubview(tv)
      }
    }
  }
}
