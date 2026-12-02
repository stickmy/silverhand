import SilverhandNative
import UIKit

/// Ephemeral UI draft for a message's Options card, persisted by `messageId`
/// in `MessageStreamView` so cell recycling never drops unsent picks or "Other" text.
struct MessageOptionsDraft {
  var selectedIds: Set<String>
  var otherOpen: Bool
  var otherText: String
}

/// Callbacks emitted by interactive subviews inside a message cell.
struct MessageCellCallbacks {
  var onTapRef: (String, String) -> Void
  var onTapAttachment: (String) -> Void
  var onTapReaction: (String) -> Void
  var onTapLinkedTask: (String) -> Void
  var onTapLinkedTaskStatus: (String, String) -> Void
  var onTapOption: (String) -> Void
  var onSubmitOptions: ([String], String?) -> Void
  var onWithdrawAnswer: () -> Void
  var onOptionsDraftChange: (MessageOptionsDraft?) -> Void
  var onTapThreadSummary: (String, String?) -> Void
  var onCopyCode: (String) -> Void
  var onPreviewMermaidImage: (UIImage, String) -> Void
  var isMermaidShowingSource: (Int) -> Bool
  var onToggleMermaidSource: (Int, Bool) -> Void
  var onToggleImageStackExpanded: (Bool) -> Void
  var onInvalidateLayout: () -> Void
}

/// Non-selectable `UITextView` backed by `RoundedPillLayoutManager` (TextKit 1)
/// so inline code, @mentions, #channels, and #task chips render crisp rounded
/// pills with exact tap hit-testing and without interfering with long-press menus.
final class TappableRichTextView: UITextView {
  var onTapRef: ((String, String) -> Void)?

  convenience init() {
    let storage = NSTextStorage()
    let manager = RoundedPillLayoutManager()
    let container = NSTextContainer(size: .zero)
    container.widthTracksTextView = true
    container.lineFragmentPadding = 0
    manager.addTextContainer(container)
    storage.addLayoutManager(manager)
    self.init(frame: .zero, textContainer: container)
  }

  override init(frame: CGRect, textContainer: NSTextContainer?) {
    super.init(frame: frame, textContainer: textContainer)
    isEditable = false
    isSelectable = false
    isScrollEnabled = false
    clipsToBounds = false
    backgroundColor = .clear
    textContainerInset = UIEdgeInsets(top: 2, left: 0, bottom: 2, right: 0)
    self.textContainer.lineFragmentPadding = 0
    let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
    tap.cancelsTouchesInView = false
    addGestureRecognizer(tap)
  }

  required init?(coder: NSCoder) { nil }

  @objc private func handleTap(_ gesture: UITapGestureRecognizer) {
    guard let attr = attributedText, attr.length > 0 else { return }
    let location = gesture.location(in: self)
    let point = CGPoint(x: location.x - textContainerInset.left, y: location.y - textContainerInset.top)
    let glyphIndex = layoutManager.glyphIndex(for: point, in: textContainer)
    let glyphRect = layoutManager.boundingRect(
      forGlyphRange: NSRange(location: glyphIndex, length: 1),
      in: textContainer
    )
    guard glyphRect.insetBy(dx: -4, dy: -4).contains(point) else { return }
    let index = layoutManager.characterIndexForGlyph(at: glyphIndex)
    guard index < attr.length else { return }
    if let target = attr.attribute(.silverhandRefTap, at: index, effectiveRange: nil) as? SilverhandRefTapTarget {
      onTapRef?(target.refKind, target.id)
    }
  }
}

/// Fenced code block with language tag, Copy button, and horizontally scrollable syntax-highlighted text.
final class CodeBlockView: UIView {
  private let code: String
  private let onCopy: (String) -> Void

  init(language: String?, code: String, palette: ResolvedStreamPalette, onCopy: @escaping (String) -> Void) {
    self.code = code
    self.onCopy = onCopy
    super.init(frame: .zero)

    backgroundColor = palette.dark ? UIColor(white: 0.11, alpha: 1) : UIColor(white: 0.96, alpha: 1)
    layer.cornerRadius = 10
    layer.borderWidth = 1 / UIScreen.main.scale
    layer.borderColor = palette.border.cgColor
    clipsToBounds = true

    let header = UIStackView()
    header.axis = .horizontal
    header.alignment = .center
    header.layoutMargins = UIEdgeInsets(top: 6, left: 10, bottom: 6, right: 8)
    header.isLayoutMarginsRelativeArrangement = true

    let langLabel = UILabel()
    langLabel.text = (language?.isEmpty == false) ? language : "code"
    langLabel.font = .monospacedSystemFont(ofSize: 11, weight: .medium)
    langLabel.textColor = palette.textMuted

    let copyBtn = UIButton(type: .system)
    copyBtn.setImage(UIImage(systemName: "doc.on.doc"), for: .normal)
    copyBtn.tintColor = palette.textSecondary
    copyBtn.setPreferredSymbolConfiguration(.init(pointSize: 12, weight: .medium), forImageIn: .normal)
    copyBtn.addTarget(self, action: #selector(copyTapped), for: .touchUpInside)

    header.addArrangedSubview(langLabel)
    header.addArrangedSubview(UIView())
    header.addArrangedSubview(copyBtn)

    let divider = UIView()
    divider.backgroundColor = palette.border
    divider.heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale).isActive = true

    let scroll = UIScrollView()
    scroll.showsVerticalScrollIndicator = false
    scroll.alwaysBounceVertical = false

    let label = UILabel()
    label.numberOfLines = 0
    label.attributedText = MessageAttributedBuilder.buildCode(code, dark: palette.dark)
    label.translatesAutoresizingMaskIntoConstraints = false
    scroll.addSubview(label)

    NSLayoutConstraint.activate([
      label.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 10),
      label.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 10),
      label.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -10),
      label.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -10),
      scroll.heightAnchor.constraint(equalTo: label.heightAnchor, constant: 20),
    ])

    let stack = UIStackView(arrangedSubviews: [header, divider, scroll])
    stack.axis = .vertical
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: topAnchor),
      stack.leadingAnchor.constraint(equalTo: leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: trailingAnchor),
      stack.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
  }

  required init?(coder: NSCoder) { nil }

  @objc private func copyTapped() {
    onCopy(code)
  }
}

/// Inline Mermaid diagram block powered by `BeautifulMermaid` via `SilverhandMediaCache`.
/// Auto-renders to diagram by default; falls back to source code on parse error;
/// header offers Source/Diagram toggle, Copy, and full-screen Expand.
final class MermaidBlockView: UIView {
  private let source: String
  private let palette: ResolvedStreamPalette
  private let onCopy: (String) -> Void
  private let onExpand: (UIImage, String) -> Void
  private let onToggleShowingSource: (Bool) -> Void
  private let onInvalidate: () -> Void

  private let imageView = UIImageView()
  private let sourceContainer = UIScrollView()
  private let spinner = UIActivityIndicatorView(style: .medium)
  private let toggleBtn = UIButton(type: .system)
  private let expandBtn = UIButton(type: .system)
  private var imageHeightConstraint: NSLayoutConstraint?
  private var renderedImage: UIImage?
  private var showingSource: Bool
  private var renderTask: Task<Void, Never>?

  init(
    source: String,
    palette: ResolvedStreamPalette,
    initialShowingSource: Bool = false,
    onCopy: @escaping (String) -> Void,
    onExpand: @escaping (UIImage, String) -> Void,
    onToggleShowingSource: @escaping (Bool) -> Void = { _ in },
    onInvalidate: @escaping () -> Void
  ) {
    self.source = source
    self.palette = palette
    self.showingSource = initialShowingSource
    self.onCopy = onCopy
    self.onExpand = onExpand
    self.onToggleShowingSource = onToggleShowingSource
    self.onInvalidate = onInvalidate
    super.init(frame: .zero)

    backgroundColor = palette.dark ? UIColor(white: 0.11, alpha: 1) : UIColor(white: 0.97, alpha: 1)
    layer.cornerRadius = 10
    layer.borderWidth = 1 / UIScreen.main.scale
    layer.borderColor = palette.border.cgColor
    clipsToBounds = true

    let header = UIStackView()
    header.axis = .horizontal
    header.alignment = .center
    header.spacing = 10
    header.layoutMargins = UIEdgeInsets(top: 6, left: 10, bottom: 6, right: 8)
    header.isLayoutMarginsRelativeArrangement = true

    let tag = UILabel()
    tag.text = "mermaid"
    tag.font = .monospacedSystemFont(ofSize: 11, weight: .medium)
    tag.textColor = palette.textMuted

    toggleBtn.setImage(
      UIImage(systemName: showingSource ? "flowchart" : "chevron.left.forwardslash.chevron.right"),
      for: .normal
    )
    toggleBtn.tintColor = palette.textSecondary
    toggleBtn.setPreferredSymbolConfiguration(.init(pointSize: 12, weight: .medium), forImageIn: .normal)
    toggleBtn.addTarget(self, action: #selector(toggleMode), for: .touchUpInside)

    expandBtn.setImage(UIImage(systemName: "arrow.up.left.and.arrow.down.right"), for: .normal)
    expandBtn.tintColor = palette.textSecondary
    expandBtn.setPreferredSymbolConfiguration(.init(pointSize: 12, weight: .medium), forImageIn: .normal)
    expandBtn.addTarget(self, action: #selector(expandTapped), for: .touchUpInside)
    expandBtn.isHidden = true

    let copyBtn = UIButton(type: .system)
    copyBtn.setImage(UIImage(systemName: "doc.on.doc"), for: .normal)
    copyBtn.tintColor = palette.textSecondary
    copyBtn.setPreferredSymbolConfiguration(.init(pointSize: 12, weight: .medium), forImageIn: .normal)
    copyBtn.addTarget(self, action: #selector(copyTapped), for: .touchUpInside)

    header.addArrangedSubview(tag)
    header.addArrangedSubview(UIView())
    header.addArrangedSubview(toggleBtn)
    header.addArrangedSubview(expandBtn)
    header.addArrangedSubview(copyBtn)

    let divider = UIView()
    divider.backgroundColor = palette.border
    divider.heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale).isActive = true

    imageView.contentMode = .scaleAspectFit
    imageView.isUserInteractionEnabled = true
    imageView.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(expandTapped)))
    let h = imageView.heightAnchor.constraint(equalToConstant: 140)
    h.priority = .defaultHigh
    h.isActive = true
    imageHeightConstraint = h

    let codeLabel = UILabel()
    codeLabel.numberOfLines = 0
    codeLabel.attributedText = MessageAttributedBuilder.buildCode(source, dark: palette.dark)
    codeLabel.translatesAutoresizingMaskIntoConstraints = false
    sourceContainer.addSubview(codeLabel)
    NSLayoutConstraint.activate([
      codeLabel.topAnchor.constraint(equalTo: sourceContainer.contentLayoutGuide.topAnchor, constant: 10),
      codeLabel.leadingAnchor.constraint(equalTo: sourceContainer.contentLayoutGuide.leadingAnchor, constant: 10),
      codeLabel.trailingAnchor.constraint(equalTo: sourceContainer.contentLayoutGuide.trailingAnchor, constant: -10),
      codeLabel.bottomAnchor.constraint(equalTo: sourceContainer.contentLayoutGuide.bottomAnchor, constant: -10),
      sourceContainer.heightAnchor.constraint(equalTo: codeLabel.heightAnchor, constant: 20),
    ])
    imageView.isHidden = showingSource
    sourceContainer.isHidden = !showingSource

    spinner.hidesWhenStopped = true
    spinner.translatesAutoresizingMaskIntoConstraints = false
    imageView.addSubview(spinner)
    NSLayoutConstraint.activate([
      spinner.centerXAnchor.constraint(equalTo: imageView.centerXAnchor),
      spinner.centerYAnchor.constraint(equalTo: imageView.centerYAnchor),
    ])

    let stack = UIStackView(arrangedSubviews: [header, divider, imageView, sourceContainer])
    stack.axis = .vertical
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: topAnchor),
      stack.leadingAnchor.constraint(equalTo: leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: trailingAnchor),
      stack.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])

    if let cached = SilverhandMediaCache.shared.cachedMermaid(source: source, dark: palette.dark) {
      applyImage(cached, notify: false)
    } else {
      spinner.startAnimating()
      renderTask = Task { @MainActor [weak self] in
        guard let self else { return }
        let img = await SilverhandMediaCache.shared.renderMermaid(source: self.source, dark: self.palette.dark)
        guard !Task.isCancelled else { return }
        self.spinner.stopAnimating()
        if let img {
          self.applyImage(img, notify: true)
        } else {
          // Parse failure: fall back to source code automatically.
          self.showingSource = true
          self.toggleBtn.isHidden = true
          self.expandBtn.isHidden = true
          self.imageView.isHidden = true
          self.sourceContainer.isHidden = false
          self.onInvalidate()
        }
      }
    }
  }

  required init?(coder: NSCoder) { nil }

  deinit { renderTask?.cancel() }

  private func applyImage(_ image: UIImage, notify: Bool) {
    renderedImage = image
    imageView.image = image
    expandBtn.isHidden = false
    let aspect = image.size.height / max(1, image.size.width)
    let targetHeight = min(320, max(100, 280 * aspect))
    imageHeightConstraint?.constant = targetHeight
    if notify { onInvalidate() }
  }

  @objc private func toggleMode() {
    showingSource.toggle()
    onToggleShowingSource(showingSource)
    imageView.isHidden = showingSource
    sourceContainer.isHidden = !showingSource
    toggleBtn.setImage(
      UIImage(systemName: showingSource ? "flowchart" : "chevron.left.forwardslash.chevron.right"),
      for: .normal
    )
    onInvalidate()
  }

  @objc private func expandTapped() {
    guard let img = renderedImage else { return }
    onExpand(img, "Mermaid")
  }

  @objc private func copyTapped() {
    onCopy(source)
  }
}

/// Horizontally scrollable GFM table block.
final class TableBlockView: UIView {
  init(
    headers: [[ParsedInlineRun]],
    rows: [[[ParsedInlineRun]]],
    palette: ResolvedStreamPalette,
    isOwnBubble: Bool,
    onTapRef: @escaping (String, String) -> Void
  ) {
    super.init(frame: .zero)
    layer.cornerRadius = 8
    layer.borderWidth = 1 / UIScreen.main.scale
    layer.borderColor = palette.border.cgColor
    clipsToBounds = true

    let scroll = UIScrollView()
    scroll.showsVerticalScrollIndicator = false
    scroll.translatesAutoresizingMaskIntoConstraints = false
    addSubview(scroll)

    let grid = UIStackView()
    grid.axis = .vertical
    grid.spacing = 0
    grid.translatesAutoresizingMaskIntoConstraints = false
    scroll.addSubview(grid)

    func makeRow(_ cells: [[ParsedInlineRun]], header: Bool) -> UIView {
      let rowStack = UIStackView()
      rowStack.axis = .horizontal
      rowStack.distribution = .fillEqually
      rowStack.backgroundColor = header ? palette.elevated : .clear
      for cellRuns in cells {
        let tv = TappableRichTextView()
        tv.onTapRef = onTapRef
        tv.attributedText = MessageAttributedBuilder.build(runs: cellRuns, palette: palette, isOwnBubble: isOwnBubble)
        tv.textContainerInset = UIEdgeInsets(top: 6, left: 8, bottom: 6, right: 8)
        tv.widthAnchor.constraint(greaterThanOrEqualToConstant: 96).isActive = true
        rowStack.addArrangedSubview(tv)
      }
      return rowStack
    }

    if !headers.isEmpty {
      grid.addArrangedSubview(makeRow(headers, header: true))
    }
    for row in rows {
      let sep = UIView()
      sep.backgroundColor = palette.border
      sep.heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale).isActive = true
      grid.addArrangedSubview(sep)
      grid.addArrangedSubview(makeRow(row, header: false))
    }

    NSLayoutConstraint.activate([
      scroll.topAnchor.constraint(equalTo: topAnchor),
      scroll.leadingAnchor.constraint(equalTo: leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: trailingAnchor),
      scroll.bottomAnchor.constraint(equalTo: bottomAnchor),
      grid.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
      grid.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
      grid.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
      grid.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
      scroll.heightAnchor.constraint(equalTo: grid.heightAnchor),
    ])
  }

  required init?(coder: NSCoder) { nil }
}

/// Image attachments: single image renders cleanly; >=2 images default to a rotated
/// stacked deck (2nd/3rd real images peeking underneath with shadow + count badge)
/// matching `#3142`, tapping expands in place with a Collapse button.
final class ImageStackView: UIView {
  private let images: [StreamAttachmentItem]
  private let palette: ResolvedStreamPalette
  private let alignTrailing: Bool
  private let onTapImage: (String) -> Void
  private let onToggleExpanded: (Bool) -> Void
  private let onInvalidate: () -> Void
  private var expanded: Bool
  private var loadTasks: [Task<Void, Never>] = []

  init(
    images: [StreamAttachmentItem],
    palette: ResolvedStreamPalette,
    alignTrailing: Bool = false,
    initialExpanded: Bool = false,
    onTapImage: @escaping (String) -> Void,
    onToggleExpanded: @escaping (Bool) -> Void = { _ in },
    onInvalidate: @escaping () -> Void
  ) {
    self.images = images
    self.palette = palette
    self.alignTrailing = alignTrailing
    self.expanded = initialExpanded
    self.onTapImage = onTapImage
    self.onToggleExpanded = onToggleExpanded
    self.onInvalidate = onInvalidate
    super.init(frame: .zero)
    rebuild()
  }

  required init?(coder: NSCoder) { nil }

  deinit { loadTasks.forEach { $0.cancel() } }

  private func rebuild() {
    loadTasks.forEach { $0.cancel() }
    loadTasks.removeAll()
    subviews.forEach { $0.removeFromSuperview() }

    if images.count == 1, let item = images.first {
      let iv = makeImageTile(item, size: CGSize(width: 220, height: 180))
      iv.translatesAutoresizingMaskIntoConstraints = false
      addSubview(iv)
      NSLayoutConstraint.activate([
        iv.topAnchor.constraint(equalTo: topAnchor),
        iv.leadingAnchor.constraint(equalTo: leadingAnchor),
        iv.trailingAnchor.constraint(equalTo: trailingAnchor),
        iv.bottomAnchor.constraint(equalTo: bottomAnchor),
        iv.widthAnchor.constraint(equalToConstant: 220),
        iv.heightAnchor.constraint(equalToConstant: 180),
      ])
      return
    }

    if !expanded {
      // Stacked rotated deck (bottom-to-top: up to 3 real images)
      let deck = UIView()
      deck.translatesAutoresizingMaskIntoConstraints = false
      addSubview(deck)
      NSLayoutConstraint.activate([
        deck.topAnchor.constraint(equalTo: topAnchor, constant: 6),
        deck.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 6),
        deck.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -6),
        deck.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -6),
        deck.widthAnchor.constraint(equalToConstant: 196),
        deck.heightAnchor.constraint(equalToConstant: 164),
      ])

      let layers = Array(images.prefix(3).enumerated()).reversed()
      let angles: [CGFloat] = [0, 0.06, -0.07]
      let offsets: [CGPoint] = [.zero, CGPoint(x: 8, y: 4), CGPoint(x: -5, y: 7)]
      for (idx, item) in layers {
        let card = makeImageTile(item, size: CGSize(width: 176, height: 150), tappable: false)
        card.frame = CGRect(x: 10 + offsets[idx].x, y: 6 + offsets[idx].y, width: 176, height: 150)
        card.layer.shadowColor = UIColor.black.cgColor
        card.layer.shadowOpacity = palette.dark ? 0.45 : 0.18
        card.layer.shadowRadius = 6
        card.layer.shadowOffset = CGSize(width: 0, height: 2)
        card.clipsToBounds = false
        card.transform = CGAffineTransform(rotationAngle: angles[idx])
        deck.addSubview(card)
      }

      let badge = UILabel()
      badge.text = "\(images.count)"
      badge.font = .systemFont(ofSize: 12, weight: .semibold)
      badge.textColor = .white
      badge.backgroundColor = UIColor.black.withAlphaComponent(0.72)
      badge.textAlignment = .center
      badge.layer.cornerRadius = 11
      badge.clipsToBounds = true
      badge.translatesAutoresizingMaskIntoConstraints = false
      deck.addSubview(badge)
      NSLayoutConstraint.activate([
        badge.trailingAnchor.constraint(equalTo: deck.trailingAnchor, constant: -16),
        badge.bottomAnchor.constraint(equalTo: deck.bottomAnchor, constant: -14),
        badge.widthAnchor.constraint(greaterThanOrEqualToConstant: 24),
        badge.heightAnchor.constraint(equalToConstant: 22),
      ])

      deck.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(toggleExpand)))
      return
    }

    // Expanded 2-column grid + Collapse button
    let container = UIStackView()
    container.axis = .vertical
    container.spacing = 8
    container.alignment = alignTrailing ? .trailing : .leading
    container.translatesAutoresizingMaskIntoConstraints = false
    addSubview(container)

    var rowStack: UIStackView?
    for (idx, item) in images.enumerated() {
      if idx % 2 == 0 {
        let row = UIStackView()
        row.axis = .horizontal
        row.spacing = 8
        container.addArrangedSubview(row)
        rowStack = row
      }
      let tile = makeImageTile(item, size: CGSize(width: 132, height: 112))
      tile.widthAnchor.constraint(equalToConstant: 132).isActive = true
      tile.heightAnchor.constraint(equalToConstant: 112).isActive = true
      rowStack?.addArrangedSubview(tile)
    }

    let collapseBtn = UIButton(type: .system)
    collapseBtn.setTitle(NativeCopy.collapse, for: .normal)
    collapseBtn.titleLabel?.font = .systemFont(ofSize: 12, weight: .medium)
    collapseBtn.setTitleColor(palette.textSecondary, for: .normal)
    collapseBtn.addTarget(self, action: #selector(toggleExpand), for: .touchUpInside)
    container.addArrangedSubview(collapseBtn)

    NSLayoutConstraint.activate([
      container.topAnchor.constraint(equalTo: topAnchor),
      container.leadingAnchor.constraint(equalTo: leadingAnchor),
      container.trailingAnchor.constraint(equalTo: trailingAnchor),
      container.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
  }

  private func makeImageTile(_ item: StreamAttachmentItem, size: CGSize, tappable: Bool = true) -> UIView {
    let wrap = UIView()
    wrap.backgroundColor = palette.elevated
    wrap.layer.cornerRadius = 10

    let iv = UIImageView()
    iv.contentMode = .scaleAspectFill
    iv.clipsToBounds = true
    iv.layer.cornerRadius = 10
    iv.translatesAutoresizingMaskIntoConstraints = false
    wrap.addSubview(iv)
    NSLayoutConstraint.activate([
      iv.topAnchor.constraint(equalTo: wrap.topAnchor),
      iv.leadingAnchor.constraint(equalTo: wrap.leadingAnchor),
      iv.trailingAnchor.constraint(equalTo: wrap.trailingAnchor),
      iv.bottomAnchor.constraint(equalTo: wrap.bottomAnchor),
    ])

    if let cached = SilverhandMediaCache.shared.cachedImage(for: item.downloadPath) {
      iv.image = cached
    } else {
      let path = item.downloadPath
      let task = Task { @MainActor in
        if let loaded = await SilverhandMediaCache.shared.loadImage(path: path), !Task.isCancelled {
          iv.image = loaded
        }
      }
      loadTasks.append(task)
    }

    if tappable {
      let tap = IdTapGestureRecognizer(id: item.id, target: self, action: #selector(imageTapped(_:)))
      wrap.addGestureRecognizer(tap)
    }
    return wrap
  }

  @objc private func toggleExpand() {
    expanded.toggle()
    onToggleExpanded(expanded)
    rebuild()
    onInvalidate()
  }

  @objc private func imageTapped(_ sender: IdTapGestureRecognizer) {
    onTapImage(sender.identifier)
  }
}

/// Non-image attachment card (HTML or generic file).
final class AttachmentCardView: UIView {
  private let attachmentId: String
  private let onTap: (String) -> Void

  init(item: StreamAttachmentItem, palette: ResolvedStreamPalette, onTap: @escaping (String) -> Void) {
    self.attachmentId = item.id
    self.onTap = onTap
    super.init(frame: .zero)

    backgroundColor = palette.elevated
    layer.cornerRadius = 10
    layer.borderWidth = 1 / UIScreen.main.scale
    layer.borderColor = palette.border.cgColor

    let icon = UIImageView(image: UIImage(systemName: item.kind == "html" ? "doc.richtext" : "doc"))
    icon.tintColor = palette.textSecondary
    icon.contentMode = .scaleAspectFit
    icon.widthAnchor.constraint(equalToConstant: 20).isActive = true
    icon.heightAnchor.constraint(equalToConstant: 20).isActive = true

    let name = UILabel()
    name.text = item.filename
    name.font = .systemFont(ofSize: 13.5, weight: .medium)
    name.textColor = palette.textPrimary
    name.lineBreakMode = .byTruncatingMiddle

    let size = UILabel()
    size.text = item.sizeLabel
    size.font = .systemFont(ofSize: 11.5)
    size.textColor = palette.textMuted

    let textStack = UIStackView(arrangedSubviews: [name, size])
    textStack.axis = .vertical
    textStack.spacing = 1

    let row = UIStackView(arrangedSubviews: [icon, textStack])
    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 8
    row.layoutMargins = UIEdgeInsets(top: 8, left: 10, bottom: 8, right: 12)
    row.isLayoutMarginsRelativeArrangement = true
    row.translatesAutoresizingMaskIntoConstraints = false
    addSubview(row)

    NSLayoutConstraint.activate([
      row.topAnchor.constraint(equalTo: topAnchor),
      row.leadingAnchor.constraint(equalTo: leadingAnchor),
      row.trailingAnchor.constraint(equalTo: trailingAnchor),
      row.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])

    addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(cardTapped)))
  }

  required init?(coder: NSCoder) { nil }

  @objc private func cardTapped() {
    onTap(attachmentId)
  }
}

/// Neutral bottom-edge linked task card (`#3120`): status cube + #num + title + assignee.
final class LinkedTaskCardView: UIView, UIGestureRecognizerDelegate {
  private static let allStatuses = ["todo", "in_progress", "in_review", "done", "closed"]

  private let task: StreamLinkedTask
  private let cubeBtn = UIButton(type: .custom)
  private let onTapCard: (String) -> Void
  private let onSelectStatus: (String, String) -> Void

  init(
    task: StreamLinkedTask,
    palette: ResolvedStreamPalette,
    onTapCard: @escaping (String) -> Void,
    onSelectStatus: @escaping (String, String) -> Void
  ) {
    self.task = task
    self.onTapCard = onTapCard
    self.onSelectStatus = onSelectStatus
    super.init(frame: .zero)

    backgroundColor = palette.background
    layer.cornerRadius = 8
    layer.borderWidth = 1 / UIScreen.main.scale
    layer.borderColor = palette.border.cgColor

    let cube = UIView()
    let statusColor = UIColor.fromCSS(task.statusColor, fallback: .systemGray)
    if task.status == "todo" {
      cube.backgroundColor = .clear
      cube.layer.borderWidth = 1.5
      cube.layer.borderColor = statusColor.cgColor
    } else {
      cube.backgroundColor = statusColor
    }
    cube.layer.cornerRadius = 2.5
    cube.isUserInteractionEnabled = false
    cube.translatesAutoresizingMaskIntoConstraints = false
    cubeBtn.addSubview(cube)
    NSLayoutConstraint.activate([
      cube.widthAnchor.constraint(equalToConstant: 10),
      cube.heightAnchor.constraint(equalToConstant: 10),
      cube.centerXAnchor.constraint(equalTo: cubeBtn.centerXAnchor),
      cube.centerYAnchor.constraint(equalTo: cubeBtn.centerYAnchor),
      cubeBtn.widthAnchor.constraint(equalToConstant: 24),
      cubeBtn.heightAnchor.constraint(equalToConstant: 24),
    ])
    cubeBtn.isUserInteractionEnabled = task.canMutate
    if task.canMutate {
      let taskId = task.id
      let currentStatus = task.status
      let actions = Self.allStatuses.map { status in
        UIAction(
          title: NativeCopy.taskStatus(status),
          image: Self.statusCubeImage(for: status),
          state: status == currentStatus ? .on : .off
        ) { [weak self] _ in
          guard status != currentStatus else { return }
          self?.onSelectStatus(taskId, status)
        }
      }
      cubeBtn.menu = UIMenu(children: actions)
      cubeBtn.showsMenuAsPrimaryAction = true
      if #available(iOS 16.0, *) {
        cubeBtn.preferredMenuElementOrder = .fixed
      }
    }

    let num = UILabel()
    num.text = "#\(task.number)"
    num.font = .monospacedDigitSystemFont(ofSize: 12.5, weight: .medium)
    num.textColor = palette.textMuted
    num.setContentHuggingPriority(.required, for: .horizontal)
    num.setContentCompressionResistancePriority(.required, for: .horizontal)

    let title = UILabel()
    title.text = task.title
    title.font = .systemFont(ofSize: 13, weight: .regular)
    title.textColor = palette.textPrimary
    title.lineBreakMode = .byTruncatingTail
    title.setContentHuggingPriority(.defaultLow, for: .horizontal)
    title.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

    var arranged: [UIView] = [cubeBtn, num, title]
    if let assignee = task.assigneeName, !assignee.isEmpty {
      let sep = UIView()
      sep.backgroundColor = palette.border
      sep.widthAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale).isActive = true
      sep.heightAnchor.constraint(equalToConstant: 12).isActive = true
      let assigneeLabel = UILabel()
      assigneeLabel.text = assignee
      assigneeLabel.font = .systemFont(ofSize: 12)
      assigneeLabel.textColor = palette.textSecondary
      assigneeLabel.setContentHuggingPriority(.required, for: .horizontal)
      assigneeLabel.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
      arranged.append(contentsOf: [sep, assigneeLabel])
    }

    let row = UIStackView(arrangedSubviews: arranged)
    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 6
    row.layoutMargins = UIEdgeInsets(top: 4, left: 4, bottom: 4, right: 10)
    row.isLayoutMarginsRelativeArrangement = true
    row.translatesAutoresizingMaskIntoConstraints = false
    addSubview(row)
    NSLayoutConstraint.activate([
      row.topAnchor.constraint(equalTo: topAnchor),
      row.leadingAnchor.constraint(equalTo: leadingAnchor),
      row.trailingAnchor.constraint(equalTo: trailingAnchor),
      row.bottomAnchor.constraint(equalTo: bottomAnchor),
      heightAnchor.constraint(greaterThanOrEqualToConstant: 32),
    ])

    let cardTap = UITapGestureRecognizer(target: self, action: #selector(cardTapped))
    cardTap.delegate = self
    addGestureRecognizer(cardTap)
  }

  required init?(coder: NSCoder) { nil }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    if task.canMutate, cubeBtn.bounds.insetBy(dx: -4, dy: -4).contains(touch.location(in: cubeBtn)) {
      return false
    }
    return true
  }

  @objc private func cardTapped() {
    onTapCard(task.id)
  }

  private static func statusColorHex(for status: String) -> String {
    switch status {
    case "todo": return "#a1a1aa"
    case "in_progress": return "#2563eb"
    case "in_review": return "#d97706"
    case "done": return "#16a34a"
    case "closed": return "#71717a"
    default: return "#71717a"
    }
  }

  private static func statusCubeImage(for status: String) -> UIImage {
    let color = UIColor.fromCSS(statusColorHex(for: status), fallback: .systemGray)
    let renderer = UIGraphicsImageRenderer(size: CGSize(width: 14, height: 14))
    let img = renderer.image { _ in
      if status == "todo" {
        let path = UIBezierPath(roundedRect: CGRect(x: 2.75, y: 2.75, width: 8.5, height: 8.5), cornerRadius: 2.0)
        path.lineWidth = 1.5
        color.setStroke()
        path.stroke()
      } else {
        let path = UIBezierPath(roundedRect: CGRect(x: 2, y: 2, width: 10, height: 10), cornerRadius: 2.5)
        color.setFill()
        path.fill()
      }
    }
    return img.withRenderingMode(.alwaysOriginal)
  }
}

/// Interactive single/multi choice options card (`#3143`–`#3145`) with Other free-text
/// input, answerer attribution, and explicit Withdraw answer link.
final class MessageOptionsCardView: UIView {
  private let options: StreamMessageOptions
  private let palette: ResolvedStreamPalette
  private let onTapSingle: (String) -> Void
  private let onSubmit: ([String], String?) -> Void
  private let onWithdraw: () -> Void
  private let onDraftChange: (MessageOptionsDraft?) -> Void
  private let onInvalidate: () -> Void

  private var draftIds: Set<String>
  private var otherOpen: Bool
  private let otherField = UITextField()
  private let stack = UIStackView()

  init(
    options: StreamMessageOptions,
    palette: ResolvedStreamPalette,
    initialDraft: MessageOptionsDraft? = nil,
    onTapSingle: @escaping (String) -> Void,
    onSubmit: @escaping ([String], String?) -> Void,
    onWithdraw: @escaping () -> Void,
    onDraftChange: @escaping (MessageOptionsDraft?) -> Void = { _ in },
    onInvalidate: @escaping () -> Void
  ) {
    self.options = options
    self.palette = palette
    self.onTapSingle = onTapSingle
    self.onSubmit = onSubmit
    self.onWithdraw = onWithdraw
    self.onDraftChange = onDraftChange
    self.onInvalidate = onInvalidate
    self.draftIds = initialDraft?.selectedIds ?? Set(options.items.filter(\.selected).map(\.id))
    self.otherOpen = !options.disabled && (initialDraft?.otherOpen ?? false)
    super.init(frame: .zero)

    backgroundColor = palette.background
    layer.cornerRadius = 10
    layer.borderWidth = 1 / UIScreen.main.scale
    layer.borderColor = palette.border.cgColor

    stack.axis = .vertical
    stack.spacing = 4
    stack.layoutMargins = UIEdgeInsets(top: 6, left: 6, bottom: 6, right: 6)
    stack.isLayoutMarginsRelativeArrangement = true
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: topAnchor),
      stack.leadingAnchor.constraint(equalTo: leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: trailingAnchor),
      stack.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])

    otherField.placeholder = options.otherPlaceholder ?? "Your answer"
    otherField.text = initialDraft?.otherText
    otherField.font = .systemFont(ofSize: 13.5)
    otherField.textColor = palette.textPrimary
    otherField.borderStyle = .roundedRect
    otherField.backgroundColor = palette.elevated
    otherField.addTarget(self, action: #selector(otherTextChanged), for: .editingChanged)

    rebuildRows()
  }

  required init?(coder: NSCoder) { nil }

  private func rebuildRows() {
    stack.arrangedSubviews.forEach { $0.removeFromSuperview() }

    for item in options.items {
      let selected = options.multi ? draftIds.contains(item.id) : item.selected
      let row = makeOptionRow(
        id: item.id,
        label: item.label,
        selected: selected,
        answerer: item.selected ? options.answererLabel : nil
      )
      stack.addArrangedSubview(row)
    }

    if let answeredOther = options.answeredOther, !answeredOther.isEmpty, !otherOpen {
      let row = makeOptionRow(
        id: "__other__",
        label: "Other: \(answeredOther)",
        selected: true,
        answerer: options.answererLabel
      )
      stack.addArrangedSubview(row)
    } else if !options.disabled {
      let otherBtn = makeOptionRow(
        id: "__other__",
        label: options.otherLabel ?? "Other...",
        selected: otherOpen,
        answerer: nil
      )
      stack.addArrangedSubview(otherBtn)
    }

    if otherOpen && !options.disabled {
      let fieldRow = UIStackView(arrangedSubviews: [otherField])
      fieldRow.axis = .horizontal
      fieldRow.spacing = 6
      fieldRow.layoutMargins = UIEdgeInsets(top: 2, left: 6, bottom: 2, right: 6)
      fieldRow.isLayoutMarginsRelativeArrangement = true
      if !options.multi {
        let send = UIButton(type: .system)
        send.setTitle(options.submitLabel ?? "Submit", for: .normal)
        send.titleLabel?.font = .systemFont(ofSize: 13, weight: .semibold)
        send.addTarget(self, action: #selector(submitTapped), for: .touchUpInside)
        fieldRow.addArrangedSubview(send)
      }
      stack.addArrangedSubview(fieldRow)
    }

    if (options.multi && !options.disabled) || options.canWithdraw {
      let footer = UIStackView()
      footer.axis = .horizontal
      footer.alignment = .center
      footer.layoutMargins = UIEdgeInsets(top: 4, left: 6, bottom: 2, right: 6)
      footer.isLayoutMarginsRelativeArrangement = true

      if options.multi && !options.disabled {
        let submitBtn = UIButton(type: .system)
        submitBtn.setTitle(options.submitLabel ?? "Submit", for: .normal)
        submitBtn.titleLabel?.font = .systemFont(ofSize: 13, weight: .semibold)
        submitBtn.addTarget(self, action: #selector(submitTapped), for: .touchUpInside)
        footer.addArrangedSubview(submitBtn)
      }
      footer.addArrangedSubview(UIView())
      if options.canWithdraw {
        let withdrawBtn = UIButton(type: .system)
        withdrawBtn.setTitle(options.withdrawLabel ?? "Withdraw answer", for: .normal)
        withdrawBtn.titleLabel?.font = .systemFont(ofSize: 12, weight: .medium)
        withdrawBtn.setTitleColor(palette.textMuted, for: .normal)
        withdrawBtn.addTarget(self, action: #selector(withdrawTapped), for: .touchUpInside)
        footer.addArrangedSubview(withdrawBtn)
      }
      stack.addArrangedSubview(footer)
    }
  }

  private func makeOptionRow(id: String, label: String, selected: Bool, answerer: String?) -> UIView {
    let container = UIView()
    container.backgroundColor = selected ? palette.elevated : .clear
    container.layer.cornerRadius = 7

    let mark = UIImageView()
    let symbol: String
    if options.multi {
      symbol = selected ? "checkmark.square.fill" : "square"
    } else {
      symbol = selected ? "largecircle.fill.circle" : "circle"
    }
    mark.image = UIImage(systemName: symbol)
    mark.tintColor = selected ? palette.textPrimary : palette.textMuted
    mark.contentMode = .scaleAspectFit
    mark.widthAnchor.constraint(equalToConstant: 16).isActive = true
    mark.heightAnchor.constraint(equalToConstant: 16).isActive = true

    let title = UILabel()
    title.text = label
    title.font = .systemFont(ofSize: 14)
    title.textColor = palette.textPrimary
    title.numberOfLines = 0

    var subviews: [UIView] = [mark, title]
    if let answerer, !answerer.isEmpty {
      let who = UILabel()
      who.text = answerer
      who.font = .systemFont(ofSize: 11.5)
      who.textColor = palette.textMuted
      who.setContentCompressionResistancePriority(.required, for: .horizontal)
      subviews.append(who)
    }

    let row = UIStackView(arrangedSubviews: subviews)
    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 8
    row.layoutMargins = UIEdgeInsets(top: 7, left: 8, bottom: 7, right: 8)
    row.isLayoutMarginsRelativeArrangement = true
    row.translatesAutoresizingMaskIntoConstraints = false
    container.addSubview(row)
    NSLayoutConstraint.activate([
      row.topAnchor.constraint(equalTo: container.topAnchor),
      row.leadingAnchor.constraint(equalTo: container.leadingAnchor),
      row.trailingAnchor.constraint(equalTo: container.trailingAnchor),
      row.bottomAnchor.constraint(equalTo: container.bottomAnchor),
    ])

    if !options.disabled {
      let tap = IdTapGestureRecognizer(id: id, target: self, action: #selector(optionTapped(_:)))
      container.addGestureRecognizer(tap)
    }
    return container
  }

  private func emitDraft() {
    let text = otherField.text ?? ""
    let baselineIds = Set(options.items.filter(\.selected).map(\.id))
    if !otherOpen && text.isEmpty && draftIds == baselineIds {
      onDraftChange(nil)
    } else {
      onDraftChange(MessageOptionsDraft(selectedIds: draftIds, otherOpen: otherOpen, otherText: text))
    }
  }

  @objc private func otherTextChanged() {
    emitDraft()
  }

  @objc private func optionTapped(_ sender: IdTapGestureRecognizer) {
    let id = sender.identifier
    if id == "__other__" {
      otherOpen.toggle()
      emitDraft()
      rebuildRows()
      onInvalidate()
      if otherOpen { otherField.becomeFirstResponder() }
      return
    }
    if !options.multi {
      onDraftChange(nil)
      onTapSingle(id)
      return
    }
    if draftIds.contains(id) {
      draftIds.remove(id)
    } else {
      draftIds.insert(id)
    }
    emitDraft()
    rebuildRows()
  }

  @objc private func submitTapped() {
    let otherText = otherOpen ? otherField.text?.trimmingCharacters(in: .whitespacesAndNewlines) : nil
    let ids = options.multi ? Array(draftIds) : []
    guard !ids.isEmpty || (otherText?.isEmpty == false) else { return }
    otherField.resignFirstResponder()
    onDraftChange(nil)
    onSubmit(ids, otherText)
  }

  @objc private func withdrawTapped() {
    onDraftChange(nil)
    onWithdraw()
  }
}

/// Reaction pill row.
final class ReactionsRowView: UIView {
  private let onTap: (String) -> Void

  init(reactions: [StreamReactionItem], palette: ResolvedStreamPalette, onTap: @escaping (String) -> Void) {
    self.onTap = onTap
    super.init(frame: .zero)

    let scroll = UIScrollView()
    scroll.showsHorizontalScrollIndicator = false
    scroll.translatesAutoresizingMaskIntoConstraints = false
    addSubview(scroll)

    let row = UIStackView()
    row.axis = .horizontal
    row.spacing = 6
    row.translatesAutoresizingMaskIntoConstraints = false
    scroll.addSubview(row)

    let neutralChipBg = palette.dark
      ? UIColor.white.withAlphaComponent(0.08)
      : UIColor.black.withAlphaComponent(0.06)
    let reactedChipBg = palette.accent.withAlphaComponent(palette.dark ? 0.18 : 0.10)
    let emojiFont = UIFont.systemFont(ofSize: 13)
    let countFont = UIFont.monospacedDigitSystemFont(ofSize: 12, weight: .semibold)

    for item in reactions {
      let pill = UIButton(type: .system)
      let title = NSMutableAttributedString(
        string: item.emoji,
        attributes: [.font: emojiFont]
      )
      title.append(NSAttributedString(
        string: " \(item.count)",
        attributes: [
          .font: countFont,
          .foregroundColor: item.reacted ? palette.textPrimary : palette.textMuted,
        ]
      ))
      pill.setAttributedTitle(title, for: .normal)
      pill.backgroundColor = item.reacted ? reactedChipBg : neutralChipBg
      pill.layer.cornerRadius = 8
      pill.layer.cornerCurve = .continuous
      pill.contentEdgeInsets = UIEdgeInsets(top: 0, left: 8, bottom: 0, right: 8)
      pill.heightAnchor.constraint(equalToConstant: 24).isActive = true
      pill.accessibilityIdentifier = item.emoji
      pill.addTarget(self, action: #selector(pillTapped(_:)), for: .touchUpInside)
      row.addArrangedSubview(pill)
    }

    let preferredWidth = scroll.frameLayoutGuide.widthAnchor.constraint(equalTo: row.widthAnchor)
    preferredWidth.priority = .defaultHigh
    NSLayoutConstraint.activate([
      scroll.topAnchor.constraint(equalTo: topAnchor),
      scroll.leadingAnchor.constraint(equalTo: leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: trailingAnchor),
      scroll.bottomAnchor.constraint(equalTo: bottomAnchor),
      row.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
      row.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
      row.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
      row.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
      scroll.heightAnchor.constraint(equalTo: row.heightAnchor),
      preferredWidth,
    ])
  }

  required init?(coder: NSCoder) { nil }

  @objc private func pillTapped(_ sender: UIButton) {
    if let emoji = sender.accessibilityIdentifier {
      onTap(emoji)
    }
  }
}

/// Inline thread replies summary & recent-replies preview block matching Web's
/// `ThreadReplyPreview` + `messageThreadSummary` (`#1745`, `#3114`, `#3123`):
/// when preview rows are present, the header badge and up to 3 recent replies
/// share one recessed wash (no border/shadow); on own messages the block aligns
/// right while keeping internal rows left-to-right.
final class ThreadSummaryRowView: UIView {
  private let rootMessageId: String
  private let firstUnreadMessageId: String?
  private let onTap: (String, String?) -> Void
  private var avatarTasks: [Task<Void, Never>] = []

  init(
    summary: StreamThreadSummary,
    palette: ResolvedStreamPalette,
    onTap: @escaping (String, String?) -> Void
  ) {
    self.rootMessageId = summary.rootMessageId
    self.firstUnreadMessageId = summary.firstUnreadMessageId
    self.onTap = onTap
    super.init(frame: .zero)

    let previews = summary.previews ?? []
    let hasPreviews = !previews.isEmpty

    backgroundColor = palette.elevated
    layer.cornerRadius = hasPreviews ? 8 : 6

    let headerRow = UIStackView()
    headerRow.axis = .horizontal
    headerRow.alignment = .center
    headerRow.spacing = 6

    let icon = UIImageView(image: Self.threadGlyph)
    icon.tintColor = palette.textMuted
    icon.contentMode = .scaleAspectFit
    icon.widthAnchor.constraint(equalToConstant: 12.5).isActive = true
    icon.heightAnchor.constraint(equalToConstant: 12.5).isActive = true
    headerRow.addArrangedSubview(icon)

    let count = UILabel()
    count.text = summary.countLabel
    count.font = .systemFont(ofSize: 12, weight: .medium)
    count.textColor = palette.textSecondary
    count.setContentHuggingPriority(.required, for: .horizontal)
    count.setContentCompressionResistancePriority(.required, for: .horizontal)
    headerRow.addArrangedSubview(count)

    if let unreadLabel = summary.unreadLabel, !unreadLabel.isEmpty {
      let badge = UILabel()
      badge.text = unreadLabel
      badge.font = .systemFont(ofSize: 12, weight: .medium)
      badge.textColor = palette.danger
      badge.setContentHuggingPriority(.required, for: .horizontal)
      badge.setContentCompressionResistancePriority(.required, for: .horizontal)
      headerRow.addArrangedSubview(badge)
    } else if let time = summary.lastReplyLabel, !time.isEmpty {
      let clock = UIImageView(image: UIImage(systemName: "clock"))
      clock.tintColor = palette.textMuted
      clock.contentMode = .scaleAspectFit
      clock.widthAnchor.constraint(equalToConstant: 11).isActive = true
      clock.heightAnchor.constraint(equalToConstant: 11).isActive = true

      let timeLabel = UILabel()
      timeLabel.text = time
      timeLabel.font = .systemFont(ofSize: 11.5)
      timeLabel.textColor = palette.textMuted
      timeLabel.lineBreakMode = .byTruncatingTail
      timeLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

      let timeGroup = UIStackView(arrangedSubviews: [clock, timeLabel])
      timeGroup.axis = .horizontal
      timeGroup.alignment = .center
      timeGroup.spacing = 3
      headerRow.addArrangedSubview(timeGroup)
    }

    if hasPreviews {
      headerRow.addArrangedSubview(UIView())
    }

    let container = UIStackView()
    container.axis = .vertical
    container.alignment = .fill
    container.spacing = 8
    container.addArrangedSubview(headerRow)

    if hasPreviews {
      let linesStack = UIStackView()
      linesStack.axis = .vertical
      linesStack.alignment = .fill
      linesStack.spacing = 6

      for line in previews {
        linesStack.addArrangedSubview(makePreviewLine(line, palette: palette))
      }
      container.addArrangedSubview(linesStack)
    }

    container.translatesAutoresizingMaskIntoConstraints = false
    addSubview(container)

    let vPad: CGFloat = hasPreviews ? 8 : 4
    let hPad: CGFloat = hasPreviews ? 10 : 8
    NSLayoutConstraint.activate([
      container.topAnchor.constraint(equalTo: topAnchor, constant: vPad),
      container.leadingAnchor.constraint(equalTo: leadingAnchor, constant: hPad),
      container.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -hPad),
      container.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -vPad),
    ])

    addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
  }

  required init?(coder: NSCoder) { nil }

  deinit { avatarTasks.forEach { $0.cancel() } }

  private func makePreviewLine(
    _ line: StreamThreadReplyPreviewLine,
    palette: ResolvedStreamPalette
  ) -> UIView {
    let avatar = UIImageView()
    avatar.contentMode = .scaleAspectFill
    avatar.clipsToBounds = true
    avatar.layer.cornerRadius = 7
    avatar.backgroundColor = palette.background
    avatar.translatesAutoresizingMaskIntoConstraints = false
    avatar.widthAnchor.constraint(equalToConstant: 14).isActive = true
    avatar.heightAnchor.constraint(equalToConstant: 14).isActive = true

    let initial = UILabel()
    initial.text = String(line.authorName.prefix(1)).uppercased()
    initial.font = .systemFont(ofSize: 8.5, weight: .semibold)
    initial.textColor = palette.textSecondary
    initial.textAlignment = .center
    initial.translatesAutoresizingMaskIntoConstraints = false
    avatar.addSubview(initial)
    NSLayoutConstraint.activate([
      initial.centerXAnchor.constraint(equalTo: avatar.centerXAnchor),
      initial.centerYAnchor.constraint(equalTo: avatar.centerYAnchor),
    ])

    if let path = line.authorAvatarPath, !path.isEmpty {
      if let cached = SilverhandMediaCache.shared.cachedImage(for: path) {
        avatar.image = cached
        initial.isHidden = true
      } else {
        let task = Task { @MainActor [weak avatar, weak initial] in
          if let loaded = await SilverhandMediaCache.shared.loadImage(path: path), !Task.isCancelled {
            avatar?.image = loaded
            initial?.isHidden = true
          }
        }
        avatarTasks.append(task)
      }
    }

    let name = UILabel()
    name.text = line.authorName
    name.font = .systemFont(ofSize: 12, weight: .medium)
    name.textColor = palette.textSecondary
    name.lineBreakMode = .byTruncatingTail
    name.setContentHuggingPriority(.required, for: .horizontal)
    name.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
    name.widthAnchor.constraint(lessThanOrEqualToConstant: 110).isActive = true

    var arranged: [UIView] = [avatar, name]

    if let excerpt = line.excerpt, !excerpt.isEmpty {
      let body = UILabel()
      body.text = excerpt
      body.font = .systemFont(ofSize: 12, weight: .regular)
      body.textColor = palette.textMuted
      body.lineBreakMode = .byTruncatingTail
      body.setContentHuggingPriority(.defaultLow, for: .horizontal)
      body.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
      arranged.append(body)
    }

    if let att = line.attachmentLabel, !att.isEmpty {
      let clip = UIImageView(image: UIImage(systemName: "paperclip"))
      clip.tintColor = palette.textMuted
      clip.contentMode = .scaleAspectFit
      clip.widthAnchor.constraint(equalToConstant: 11).isActive = true
      clip.heightAnchor.constraint(equalToConstant: 11).isActive = true

      let attLabel = UILabel()
      attLabel.text = att
      attLabel.font = .systemFont(ofSize: 12, weight: .regular)
      attLabel.textColor = palette.textMuted
      attLabel.lineBreakMode = .byTruncatingTail
      attLabel.setContentHuggingPriority(.required, for: .horizontal)
      attLabel.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)

      let attGroup = UIStackView(arrangedSubviews: [clip, attLabel])
      attGroup.axis = .horizontal
      attGroup.alignment = .center
      attGroup.spacing = 3
      arranged.append(attGroup)
    }

    let spacer = UIView()
    spacer.setContentHuggingPriority(.fittingSizeLevel, for: .horizontal)
    spacer.setContentCompressionResistancePriority(.fittingSizeLevel, for: .horizontal)
    arranged.append(spacer)

    let row = UIStackView(arrangedSubviews: arranged)
    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 6
    return row
  }

  @objc private func tapped() {
    onTap(rootMessageId, firstUnreadMessageId)
  }

  /// Exact `ThreadIcon` glyph (`packages/app-ui/src/icons/glyphs.ts`): round 1:1
  /// speech bubble with two text lines on a 24x24 grid, 2px round stroke.
  private static let threadGlyph: UIImage = {
    let side: CGFloat = 12.5
    let s = side / 24.0
    func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * s, y: y * s) }
    let renderer = UIGraphicsImageRenderer(size: CGSize(width: side, height: side))
    return renderer.image { _ in
      let bubble = UIBezierPath()
      bubble.move(to: p(12, 22))
      bubble.addCurve(to: p(22, 12), controlPoint1: p(17.5228, 22), controlPoint2: p(22, 17.5228))
      bubble.addCurve(to: p(12, 2), controlPoint1: p(22, 6.47715), controlPoint2: p(17.5228, 2))
      bubble.addCurve(to: p(2, 12), controlPoint1: p(6.47715, 2), controlPoint2: p(2, 6.47715))
      bubble.addCurve(to: p(3.04346, 16.4525), controlPoint1: p(2, 13.5997), controlPoint2: p(2.37562, 15.1116))
      bubble.addCurve(to: p(3.17712, 17.6006), controlPoint1: p(3.22094, 16.8088), controlPoint2: p(3.28001, 17.2161))
      bubble.addLine(to: p(2.58151, 19.8267))
      bubble.addCurve(to: p(4.17335, 21.4185), controlPoint1: p(2.32295, 20.793), controlPoint2: p(3.20701, 21.677))
      bubble.addLine(to: p(6.39939, 20.8229))
      bubble.addCurve(to: p(7.54753, 20.9565), controlPoint1: p(6.78393, 20.72), controlPoint2: p(7.19121, 20.7791))
      bubble.addCurve(to: p(12, 22), controlPoint1: p(8.88837, 21.6244), controlPoint2: p(10.4003, 22))
      bubble.close()

      let lines = UIBezierPath()
      lines.move(to: p(8, 10.5))
      lines.addLine(to: p(16, 10.5))
      lines.move(to: p(8, 14))
      lines.addLine(to: p(13.5, 14))

      UIColor.black.setStroke()
      for path in [bubble, lines] {
        path.lineWidth = 2.0 * s
        path.lineCapStyle = .round
        path.lineJoinStyle = .round
        path.stroke()
      }
    }.withRenderingMode(.alwaysTemplate)
  }()
}

final class IdTapGestureRecognizer: UITapGestureRecognizer {
  let identifier: String

  init(id: String, target: Any?, action: Selector?) {
    self.identifier = id
    super.init(target: target, action: action)
  }
}
