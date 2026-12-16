import SilverhandNative
import UIKit

/// Unsent Options-card picks and "Other" text, kept by `messageId` in
/// `MessageStreamView` so cell reuse never drops them.
struct MessageOptionsDraft {
  var selectedIds: Set<String>
  var otherText: String
}

/// Callbacks emitted by interactive subviews inside a row.
struct MessageCellCallbacks {
  var onTapRef: (String, String) -> Void = { _, _ in }
  var onTapAttachment: (String) -> Void = { _ in }
  var onTapReaction: (String) -> Void = { _ in }
  var onTapLinkedTask: (String) -> Void = { _ in }
  var onTapLinkedTaskStatus: (String, String) -> Void = { _, _ in }
  var onTapOption: (String) -> Void = { _ in }
  var onSubmitOptions: ([String], String?) -> Void = { _, _ in }
  var onWithdrawAnswer: () -> Void = {}
  var onOptionsDraftChange: (MessageOptionsDraft?) -> Void = { _ in }
  var onToggleOptionsOther: (Bool) -> Void = { _ in }
  var onTapThreadSummary: (String, String?) -> Void = { _, _ in }
  var onTapLocateMessage: (String) -> Void = { _ in }
  var onCopyCode: (String) -> Void = { _ in }
  var onPreviewMermaidImage: (CGImage, String) -> Void = { _, _ in }
  var onToggleMermaidSource: (Int, Bool) -> Void = { _, _ in }
  var onToggleImageStackExpanded: (Bool) -> Void = { _ in }
}

@MainActor
private func headerButton(glyph: String, size: CGFloat = 13.5, tint: UIColor) -> UIButton {
  let button = UIButton(type: .system)
  button.setImage(BarGlyphs.image(glyph, size: size), for: .normal)
  button.tintColor = tint
  return button
}

// MARK: - Body

/// Renders a `BodyLayout`: text, rules, and quote rails share one canvas;
/// code, tables, and Mermaid get their own (scrollable / interactive) views.
final class BodyView: UIView {
  private let canvas = StreamCanvasView()
  private var blockViews: [UIView] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    addSubview(canvas)
  }

  required init?(coder: NSCoder) { nil }

  static func extent(of body: BodyLayout) -> CGSize {
    var width = body.size.width
    for element in body.elements {
      width = max(width, element.frame.maxX)
    }
    return CGSize(width: ceil(width), height: body.size.height)
  }

  func apply(
    _ body: BodyLayout, theme: StreamTheme, hairline: CGFloat, callbacks: MessageCellCallbacks
  ) {
    let previousBlocks = blockViews
    var nextBlocks: [UIView] = []

    func nextReusableBlock() -> UIView? {
      guard nextBlocks.count < previousBlocks.count else { return nil }
      return previousBlocks[nextBlocks.count]
    }

    func place(_ view: UIView, in frame: CGRect) {
      if view.superview !== self {
        addSubview(view)
      }
      view.frame = frame
      nextBlocks.append(view)
    }

    canvas.frame = CGRect(origin: .zero, size: bounds.size)
    var items: [StreamCanvasView.Item] = []
    for element in body.elements {
      switch element {
      case .text(let layout, let frame):
        items.append(.text(layout, frame.origin))
      case .rule(let frame, let color):
        items.append(.fill(frame, color, 0))
      case .rail(let frame, let color):
        items.append(.fill(frame, color, 1.5))
      case .code(let layout, let frame):
        let view = nextReusableBlock() as? CodeBlockView ?? CodeBlockView()
        view.configure(
          layout: layout, theme: theme, hairline: hairline, onCopy: callbacks.onCopyCode)
        place(view, in: frame)
      case .table(let layout, let frame):
        let view = nextReusableBlock() as? TableBlockView ?? TableBlockView()
        view.configure(layout: layout, theme: theme, onTapRef: callbacks.onTapRef)
        place(view, in: frame)
      case .mermaid(let layout, let frame):
        let view = MermaidBlockView(
          layout: layout, theme: theme, hairline: hairline, callbacks: callbacks)
        place(view, in: frame)
      }
    }
    for (index, view) in previousBlocks.enumerated() {
      if index >= nextBlocks.count || view !== nextBlocks[index] {
        view.removeFromSuperview()
      }
    }
    blockViews = nextBlocks
    canvas.onTapRef = callbacks.onTapRef
    canvas.items = items
  }
}

// MARK: - Code

/// Fenced code block: headerless horizontally scrollable code with a floating
/// top-right Copy icon button so the block maximizes vertical reading space.
final class CodeBlockView: UIView {
  private static let copyButtonSize: CGFloat = 26
  private static let copyButtonInset: CGFloat = 6

  private var layout: CodeBlockLayout?
  private let copyButton: UIButton
  private var copyResetWork: DispatchWorkItem?
  private let scroll = UIScrollView()
  private let codeCanvas = StreamCanvasView()
  private var onCopy: ((String) -> Void)?

  override init(frame: CGRect) {
    copyButton = headerButton(glyph: "copy", size: 13.5, tint: .secondaryLabel)
    super.init(frame: frame)
    layer.cornerRadius = 10
    clipsToBounds = true
    copyButton.layer.cornerRadius = 6
    copyButton.addTarget(self, action: #selector(copyTapped), for: .touchUpInside)
    scroll.showsVerticalScrollIndicator = false
    scroll.alwaysBounceVertical = false
    scroll.addSubview(codeCanvas)
    [scroll, copyButton].forEach(addSubview)
  }

  func configure(
    layout: CodeBlockLayout, theme: StreamTheme, hairline: CGFloat,
    onCopy: @escaping (String) -> Void
  ) {
    self.layout = layout
    self.onCopy = onCopy
    copyResetWork?.cancel()
    copyResetWork = nil
    copyButton.setImage(BarGlyphs.image("copy", size: 13.5), for: .normal)
    if layout.isOwnBubble {
      let surface = theme.ownCodeSurface.uiColor
      backgroundColor = surface
      layer.borderColor = theme.ownCodeBorder.cgColor
      copyButton.backgroundColor = surface
      copyButton.layer.borderColor = theme.ownCodeBorder.cgColor
      copyButton.tintColor = theme.ownText.withAlpha(0.72).uiColor
      scroll.indicatorStyle = .white
    } else {
      let surface = theme.codeSurface.uiColor
      backgroundColor = surface
      layer.borderColor = theme.border.cgColor
      copyButton.backgroundColor = surface
      copyButton.layer.borderColor = theme.border.cgColor
      copyButton.tintColor = theme.textMuted.uiColor
      scroll.indicatorStyle = theme.dark ? .white : .default
    }
    layer.borderWidth = hairline
    copyButton.layer.borderWidth = hairline
    scroll.contentOffset = .zero
    scroll.contentSize = CGSize(width: layout.contentWidth, height: layout.codeAreaHeight)
    codeCanvas.items = [.text(layout.code, .zero)]
    codeCanvas.frame = CGRect(
      origin: CGPoint(x: CodeBlockLayout.codePadding, y: CodeBlockLayout.codePadding),
      size: layout.code.size)
    setNeedsLayout()
  }

  required init?(coder: NSCoder) { nil }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let layout else { return }
    scroll.frame = bounds
    let side = Self.copyButtonSize
    let inset = Self.copyButtonInset
    copyButton.frame = CGRect(
      x: bounds.width - side - inset,
      y: inset,
      width: side,
      height: side
    )
    codeCanvas.frame = CGRect(
      origin: CGPoint(
        x: CodeBlockLayout.codePadding,
        y: max(CodeBlockLayout.codePadding, (bounds.height - layout.code.size.height) / 2)
      ),
      size: layout.code.size
    )
  }

  @objc private func copyTapped() {
    if let layout {
      onCopy?(layout.source)
      copyResetWork?.cancel()
      copyButton.setImage(BarGlyphs.image("check", size: 13.5), for: .normal)
      let work = DispatchWorkItem { [weak self] in
        self?.copyButton.setImage(BarGlyphs.image("copy", size: 13.5), for: .normal)
      }
      copyResetWork = work
      DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
    }
  }
}

// MARK: - Mermaid

/// Inline Mermaid diagram (rendered once in the layout pass) with a
/// Source/Diagram toggle, Copy, and full-screen Expand.
final class MermaidBlockView: UIView {
  private let layout: MermaidBlockLayout
  private let hairline: CGFloat
  private let callbacks: MessageCellCallbacks
  private let languageLabel = StreamCanvasView()
  private let toggleButton: UIButton
  private let expandButton: UIButton
  private let copyButton: UIButton
  private var copyResetWork: DispatchWorkItem?
  private let divider = UIView()
  private let imageView = UIImageView()
  private var source: CodeSourceView?

  init(
    layout: MermaidBlockLayout, theme: StreamTheme, hairline: CGFloat,
    callbacks: MessageCellCallbacks
  ) {
    self.layout = layout
    self.hairline = hairline
    self.callbacks = callbacks
    let tint = theme.textMuted.uiColor
    toggleButton = headerButton(
      glyph: layout.showingSource ? "diagram" : "code",
      size: 13.5,
      tint: tint)
    expandButton = headerButton(glyph: "expand", size: 13.5, tint: tint)
    copyButton = headerButton(glyph: "copy", size: 13.5, tint: tint)
    super.init(frame: .zero)
    backgroundColor = theme.mermaidSurface.uiColor
    layer.cornerRadius = 10
    layer.borderWidth = hairline
    layer.borderColor = theme.border.cgColor
    clipsToBounds = true

    let tagLayout = layout.sourceCode.label
    languageLabel.items = [.text(tagLayout, .zero)]
    languageLabel.frame.size = tagLayout.size
    divider.backgroundColor = theme.border.uiColor
    toggleButton.isHidden = layout.failed
    expandButton.isHidden = layout.showingSource || layout.image == nil
    toggleButton.addTarget(self, action: #selector(toggleTapped), for: .touchUpInside)
    expandButton.addTarget(self, action: #selector(expandTapped), for: .touchUpInside)
    copyButton.addTarget(self, action: #selector(copyTapped), for: .touchUpInside)

    if layout.showingSource {
      let view = CodeSourceView(layout: layout.sourceCode)
      source = view
      addSubview(view)
    } else if let image = layout.image {
      imageView.image = UIImage(cgImage: image, scale: UIScreen.main.scale, orientation: .up)
      imageView.contentMode = .scaleAspectFit
      imageView.isUserInteractionEnabled = true
      imageView.addGestureRecognizer(
        UITapGestureRecognizer(target: self, action: #selector(expandTapped)))
      addSubview(imageView)
    }
    [languageLabel, toggleButton, expandButton, copyButton, divider].forEach(addSubview)
  }

  required init?(coder: NSCoder) { nil }

  override func layoutSubviews() {
    super.layoutSubviews()
    let h = CodeBlockLayout.headerHeight
    languageLabel.frame.origin = CGPoint(x: 10, y: (h - languageLabel.frame.height) / 2)
    var x = bounds.width - 36
    copyButton.frame = CGRect(x: x, y: 0, width: 32, height: h)
    if !expandButton.isHidden {
      x -= 32
      expandButton.frame = CGRect(x: x, y: 0, width: 32, height: h)
    }
    x -= 32
    toggleButton.frame = CGRect(x: x, y: 0, width: 32, height: h)
    divider.frame = CGRect(x: 0, y: h, width: bounds.width, height: hairline)
    let bodyTop = h + hairline
    source?.frame = CGRect(x: 0, y: bodyTop, width: bounds.width, height: bounds.height - bodyTop)
    imageView.frame = CGRect(x: 0, y: bodyTop, width: bounds.width, height: layout.imageHeight)
  }

  @objc private func toggleTapped() {
    callbacks.onToggleMermaidSource(layout.index, !layout.showingSource)
  }

  @objc private func expandTapped() {
    guard let image = layout.image else { return }
    callbacks.onPreviewMermaidImage(image, "Mermaid")
  }

  @objc private func copyTapped() {
    callbacks.onCopyCode(layout.source)
    copyResetWork?.cancel()
    copyButton.setImage(BarGlyphs.image("check", size: 13.5), for: .normal)
    let work = DispatchWorkItem { [weak self] in
      self?.copyButton.setImage(BarGlyphs.image("copy", size: 13.5), for: .normal)
    }
    copyResetWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
  }
}

/// Horizontally scrollable code text (Mermaid source mode).
final class CodeSourceView: UIScrollView {
  init(layout: CodeBlockLayout) {
    super.init(frame: .zero)
    showsVerticalScrollIndicator = false
    alwaysBounceVertical = false
    contentSize = CGSize(width: layout.contentWidth, height: layout.codeAreaHeight)
    let canvas = StreamCanvasView()
    canvas.items = [.text(layout.code, .zero)]
    canvas.frame = CGRect(
      origin: CGPoint(x: CodeBlockLayout.codePadding, y: CodeBlockLayout.codePadding),
      size: layout.code.size)
    addSubview(canvas)
  }

  required init?(coder: NSCoder) { nil }
}

// MARK: - Table

/// GFM table; wider-than-bubble tables scroll horizontally.
final class TableBlockView: UIView {
  private let scroll = UIScrollView()
  private let canvas = StreamCanvasView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    layer.cornerRadius = 8
    layer.borderWidth = 1 / UIScreen.main.scale
    clipsToBounds = true
    scroll.showsVerticalScrollIndicator = false
    scroll.alwaysBounceVertical = false
    scroll.addSubview(canvas)
    addSubview(scroll)
  }

  func configure(
    layout: TableLayout, theme: StreamTheme, onTapRef: @escaping (String, String) -> Void
  ) {
    layer.borderColor = theme.border.cgColor
    scroll.contentOffset = .zero
    scroll.contentSize = layout.contentSize
    var items: [StreamCanvasView.Item] = []
    if layout.headerHeight > 0 {
      items.append(
        .fill(
          CGRect(x: 0, y: 0, width: layout.contentSize.width, height: layout.headerHeight),
          theme.elevated, 0))
    }
    for sep in layout.separators {
      items.append(.fill(sep, theme.border, 0))
    }
    for cell in layout.cells {
      items.append(.text(cell.text, cell.frame.origin))
    }
    canvas.items = items
    canvas.onTapRef = onTapRef
    canvas.frame = CGRect(origin: .zero, size: layout.contentSize)
  }

  required init?(coder: NSCoder) { nil }

  override func layoutSubviews() {
    super.layoutSubviews()
    scroll.frame = bounds
  }
}

// MARK: - Images

/// Image attachments: one image, a rotated stacked deck (>= 2, collapsed), or
/// an expanded 2-column grid with a Collapse button. Geometry is fixed by the
/// layout, so async image loads never change row height.
final class ImageStackView: UIView {
  private let layout: ImageStackLayout
  private let onTapImage: (String) -> Void
  private let onToggleExpanded: (Bool) -> Void
  private var loadTasks: [Task<Void, Never>] = []

  init(layout: ImageStackLayout, theme: StreamTheme, callbacks: MessageCellCallbacks) {
    self.layout = layout
    self.onTapImage = callbacks.onTapAttachment
    self.onToggleExpanded = callbacks.onToggleImageStackExpanded
    super.init(frame: CGRect(origin: .zero, size: layout.size))

    switch layout.mode {
    case .single, .grid:
      for tile in layout.tiles {
        let view = makeTile(tile.item, theme: theme)
        view.frame = tile.frame
        let tap = IdTapGestureRecognizer(
          id: tile.item.id, target: self, action: #selector(imageTapped(_:)))
        view.addGestureRecognizer(tap)
        addSubview(view)
      }
      if layout.mode == .grid, let label = layout.collapseLabel {
        let button = UIControl(frame: layout.collapseFrame)
        let canvas = StreamCanvasView(
          frame: CGRect(
            x: 8, y: (layout.collapseFrame.height - label.size.height) / 2, width: label.size.width,
            height: label.size.height))
        canvas.items = [.text(label, .zero)]
        canvas.isUserInteractionEnabled = false
        button.addSubview(canvas)
        button.addTarget(self, action: #selector(toggleExpand), for: .touchUpInside)
        addSubview(button)
      }
    case .deck:
      let deck = UIView(frame: CGRect(origin: .zero, size: layout.size))
      for tile in layout.tiles {
        let card = makeTile(tile.item, theme: theme)
        card.bounds = CGRect(origin: .zero, size: tile.frame.size)
        card.center = CGPoint(x: tile.frame.midX, y: tile.frame.midY)
        card.layer.shadowColor = UIColor.black.cgColor
        card.layer.shadowOpacity = theme.dark ? 0.45 : 0.18
        card.layer.shadowRadius = 6
        card.layer.shadowOffset = CGSize(width: 0, height: 2)
        card.transform = CGAffineTransform(rotationAngle: tile.rotation)
        deck.addSubview(card)
      }
      if let badge = layout.badge {
        let badgeView = UIView(frame: layout.badgeFrame)
        badgeView.backgroundColor = UIColor.black.withAlphaComponent(0.72)
        badgeView.layer.cornerRadius = 11
        let canvas = StreamCanvasView(
          frame: CGRect(
            x: (layout.badgeFrame.width - badge.size.width) / 2,
            y: (layout.badgeFrame.height - badge.size.height) / 2,
            width: badge.size.width,
            height: badge.size.height
          ))
        canvas.items = [.text(badge, .zero)]
        canvas.isUserInteractionEnabled = false
        badgeView.addSubview(canvas)
        deck.addSubview(badgeView)
      }
      deck.addGestureRecognizer(
        UITapGestureRecognizer(target: self, action: #selector(toggleExpand)))
      addSubview(deck)
    }
  }

  required init?(coder: NSCoder) { nil }

  deinit { loadTasks.forEach { $0.cancel() } }

  private func makeTile(_ item: StreamAttachmentItem, theme: StreamTheme) -> UIView {
    let wrap = UIView()
    wrap.backgroundColor = theme.elevated.uiColor
    wrap.layer.cornerRadius = 10
    let imageView = UIImageView()
    imageView.contentMode = .scaleAspectFill
    imageView.clipsToBounds = true
    imageView.layer.cornerRadius = 10
    imageView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    wrap.addSubview(imageView)
    imageView.frame = wrap.bounds
    if let cached = SilverhandMediaCache.shared.cachedImage(for: item.downloadPath) {
      imageView.image = cached
    } else {
      let path = item.downloadPath
      loadTasks.append(
        Task { @MainActor [weak imageView] in
          if let loaded = await SilverhandMediaCache.shared.loadImage(path: path), !Task.isCancelled
          {
            imageView?.image = loaded
          }
        })
    }
    return wrap
  }

  @objc private func toggleExpand() {
    onToggleExpanded(layout.mode != .grid)
  }

  @objc private func imageTapped(_ sender: IdTapGestureRecognizer) {
    onTapImage(sender.identifier)
  }
}

/// Non-image attachment card (HTML or generic file).
final class FileCardView: UIControl {
  private let attachmentId: String
  private let onTapCard: (String) -> Void

  init(layout: FileCardLayout, theme: StreamTheme, onTap: @escaping (String) -> Void) {
    attachmentId = layout.item.id
    onTapCard = onTap
    super.init(frame: CGRect(origin: .zero, size: layout.size))
    backgroundColor = theme.elevated.uiColor
    layer.cornerRadius = 10
    layer.borderWidth = 1 / UIScreen.main.scale
    layer.borderColor = theme.border.cgColor

    let icon = UIImageView(
      image: UIImage(systemName: layout.item.kind == "html" ? "doc.richtext" : "doc"))
    icon.tintColor = theme.textSecondary.uiColor
    icon.contentMode = .scaleAspectFit
    icon.frame = layout.iconFrame
    addSubview(icon)

    let canvas = StreamCanvasView(frame: bounds)
    canvas.isUserInteractionEnabled = false
    canvas.items = [
      .text(layout.name, layout.nameFrame.origin), .text(layout.sizeLabel, layout.sizeFrame.origin),
    ]
    addSubview(canvas)
    addTarget(self, action: #selector(tapped), for: .touchUpInside)
  }

  required init?(coder: NSCoder) { nil }

  @objc private func tapped() {
    onTapCard(attachmentId)
  }
}

/// Inline native audio player card backed by `SilverhandInlineAudioPlayer` over
/// authenticated HTTP Range streaming.
final class AudioCardView: UIView {
  private let downloadPath: String
  private let playButton = UIButton(type: .system)
  private let slider = UISlider()
  private let timeLabel = UILabel()
  private var listenerId: UUID?
  private var scrubbing = false

  init(layout: AudioCardLayout, theme: StreamTheme) {
    downloadPath = layout.item.downloadPath
    super.init(frame: CGRect(origin: .zero, size: layout.size))
    backgroundColor = theme.elevated.uiColor
    layer.cornerRadius = 10
    layer.borderWidth = 1 / UIScreen.main.scale
    layer.borderColor = theme.border.cgColor

    playButton.frame = layout.buttonFrame
    playButton.backgroundColor = theme.otherSurface.uiColor
    playButton.tintColor = theme.textPrimary.uiColor
    playButton.layer.cornerRadius = layout.buttonFrame.width / 2
    playButton.layer.borderWidth = 1 / UIScreen.main.scale
    playButton.layer.borderColor = theme.border.cgColor
    playButton.setImage(
      UIImage(
        systemName: "play.fill",
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold)),
      for: .normal)
    playButton.addTarget(self, action: #selector(togglePlay), for: .touchUpInside)
    addSubview(playButton)

    let canvas = StreamCanvasView(frame: bounds)
    canvas.isUserInteractionEnabled = false
    canvas.items = [
      .text(layout.name, layout.nameFrame.origin),
      .text(layout.sizeLabel, layout.sizeFrame.origin),
    ]
    addSubview(canvas)

    slider.frame = layout.sliderFrame
    slider.minimumValue = 0
    slider.maximumValue = 1
    slider.minimumTrackTintColor = theme.textPrimary.uiColor
    slider.maximumTrackTintColor = theme.border.uiColor
    slider.setThumbImage(Self.thumbImage(color: theme.textPrimary.uiColor), for: .normal)
    slider.addTarget(self, action: #selector(scrubBegan), for: .touchDown)
    slider.addTarget(
      self, action: #selector(scrubEnded), for: [.touchUpInside, .touchUpOutside, .touchCancel])
    addSubview(slider)

    timeLabel.frame = layout.timeFrame
    timeLabel.font = UIFont.monospacedDigitSystemFont(ofSize: 10.5, weight: .regular)
    timeLabel.textColor = theme.textMuted.uiColor
    timeLabel.textAlignment = .right
    timeLabel.text = ""
    addSubview(timeLabel)

    listenerId = SilverhandInlineAudioPlayer.shared.addListener { [weak self] snap in
      self?.apply(snap)
    }
  }

  required init?(coder: NSCoder) { nil }

  deinit {
    if let listenerId {
      Task { @MainActor in
        SilverhandInlineAudioPlayer.shared.removeListener(listenerId)
      }
    }
  }

  private func apply(_ snap: SilverhandInlineAudioPlayer.Snapshot) {
    let active = snap.activePath == downloadPath
    let failed = active && snap.failed
    let iconName = failed ? "arrow.clockwise" : (active && snap.isPlaying ? "pause.fill" : "play.fill")
    playButton.setImage(
      UIImage(
        systemName: iconName,
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold)),
      for: .normal)
    slider.isEnabled = !failed
    if failed {
      if !scrubbing { slider.value = 0 }
      timeLabel.text = ""
    } else if active {
      if !scrubbing {
        slider.value =
          snap.durationSeconds > 0 ? Float(min(max(snap.currentSeconds / snap.durationSeconds, 0), 1)) : 0
      }
      if snap.durationSeconds > 0 {
        timeLabel.text = "\(Self.format(snap.currentSeconds))/\(Self.format(snap.durationSeconds))"
      } else {
        timeLabel.text = Self.format(snap.currentSeconds)
      }
    } else {
      if !scrubbing { slider.value = 0 }
      timeLabel.text = ""
    }
  }

  @objc private func togglePlay() {
    SilverhandInlineAudioPlayer.shared.toggle(path: downloadPath)
  }

  @objc private func scrubBegan() {
    scrubbing = true
  }

  @objc private func scrubEnded() {
    scrubbing = false
    SilverhandInlineAudioPlayer.shared.seek(path: downloadPath, fraction: Double(slider.value))
  }

  private static func format(_ seconds: Double) -> String {
    let total = max(0, Int(seconds.rounded(.down)))
    return String(format: "%d:%02d", total / 60, total % 60)
  }

  private static func thumbImage(color: UIColor) -> UIImage {
    let size = CGSize(width: 10, height: 10)
    return UIGraphicsImageRenderer(size: size).image { ctx in
      color.setFill()
      ctx.cgContext.fillEllipse(in: CGRect(origin: .zero, size: size))
    }
  }
}

/// Native video attachment card with async first-frame thumbnail and tap-to-play
/// via `AVPlayerViewController`.
final class VideoCardView: UIControl {
  private let attachmentId: String
  private let downloadPath: String
  private let onTapCard: (String) -> Void
  private let thumbView = UIImageView()
  private let badgeIcon = UIImageView()
  private var thumbFailed = false
  private var thumbTask: Task<Void, Never>?

  init(layout: VideoCardLayout, theme: StreamTheme, onTap: @escaping (String) -> Void) {
    attachmentId = layout.item.id
    downloadPath = layout.item.downloadPath
    onTapCard = onTap
    super.init(frame: CGRect(origin: .zero, size: layout.size))
    backgroundColor = UIColor.black.withAlphaComponent(0.9)
    layer.cornerRadius = 10
    layer.cornerCurve = .continuous
    layer.borderWidth = 1 / UIScreen.main.scale
    layer.borderColor = theme.border.cgColor
    clipsToBounds = true

    thumbView.frame = layout.previewFrame
    thumbView.contentMode = .scaleAspectFill
    thumbView.clipsToBounds = true
    thumbView.isUserInteractionEnabled = false
    addSubview(thumbView)

    let scrim = UIView(frame: layout.scrimFrame)
    scrim.isUserInteractionEnabled = false
    let gradient = CAGradientLayer()
    gradient.frame = scrim.bounds
    gradient.colors = [
      UIColor.clear.cgColor,
      UIColor.black.withAlphaComponent(0.68).cgColor,
    ]
    scrim.layer.addSublayer(gradient)
    addSubview(scrim)

    let badgeSize: CGFloat = 44
    let badge = UIView(
      frame: CGRect(
        x: (layout.previewFrame.width - badgeSize) / 2,
        y: (layout.previewFrame.height - badgeSize) / 2,
        width: badgeSize,
        height: badgeSize
      ))
    badge.backgroundColor = UIColor.black.withAlphaComponent(0.55)
    badge.layer.cornerRadius = badgeSize / 2
    badge.isUserInteractionEnabled = false
    badgeIcon.tintColor = .white
    badgeIcon.contentMode = .scaleAspectFit
    badgeIcon.frame = CGRect(x: 13, y: 12, width: 18, height: 20)
    setBadge(retry: false)
    badge.addSubview(badgeIcon)
    addSubview(badge)

    let canvas = StreamCanvasView(frame: bounds)
    canvas.isUserInteractionEnabled = false
    canvas.items = [
      .text(layout.name, layout.nameFrame.origin),
      .text(layout.sizeLabel, layout.sizeFrame.origin),
    ]
    addSubview(canvas)
    addTarget(self, action: #selector(tapped), for: .touchUpInside)

    loadThumbnail()
  }

  required init?(coder: NSCoder) { nil }

  deinit { thumbTask?.cancel() }

  private func setBadge(retry: Bool) {
    thumbFailed = retry
    badgeIcon.image = UIImage(
      systemName: retry ? "arrow.clockwise" : "play.fill",
      withConfiguration: UIImage.SymbolConfiguration(pointSize: 18, weight: .semibold))
    badgeIcon.frame = retry
      ? CGRect(x: 12, y: 12, width: 20, height: 20)
      : CGRect(x: 14, y: 12, width: 18, height: 20)
  }

  private func loadThumbnail() {
    if let cached = SilverhandMediaCache.shared.cachedVideoThumbnail(for: downloadPath) {
      thumbView.image = cached
      setBadge(retry: false)
      return
    }
    setBadge(retry: false)
    let path = downloadPath
    thumbTask?.cancel()
    thumbTask = Task { @MainActor [weak self] in
      let image = await SilverhandMediaCache.shared.loadVideoThumbnail(path: path)
      guard let self, !Task.isCancelled else { return }
      if let image {
        self.thumbView.image = image
        self.setBadge(retry: false)
      } else {
        self.setBadge(retry: true)
      }
    }
  }

  @objc private func tapped() {
    if thumbFailed {
      loadThumbnail()
      return
    }
    onTapCard(attachmentId)
  }
}

// MARK: - Options

/// Interactive single/multi choice card with "Other" free text and Withdraw.
/// Row geometry (including the open "Other" field) comes from the layout;
/// multi-select picks only change marks, never height.
final class OptionsCardView: UIView, UITextFieldDelegate {
  private let layout: OptionsCardLayout
  private let theme: StreamTheme
  private let callbacks: MessageCellCallbacks
  private var draftIds: Set<String>
  private let otherField = UITextField()
  private var marks: [String: UIImageView] = [:]
  private var rowViews: [String: UIView] = [:]

  init(
    layout: OptionsCardLayout, theme: StreamTheme, draft: MessageOptionsDraft?, otherOpen: Bool,
    callbacks: MessageCellCallbacks
  ) {
    self.layout = layout
    self.theme = theme
    self.callbacks = callbacks
    let options = layout.options
    draftIds = draft?.selectedIds ?? Set(options.items.filter(\.selected).map(\.id))
    super.init(frame: CGRect(origin: .zero, size: layout.size))
    backgroundColor = theme.background.uiColor
    layer.cornerRadius = 10
    layer.borderWidth = 1 / UIScreen.main.scale
    layer.borderColor = theme.border.cgColor

    for row in layout.rows {
      let view = UIView(frame: row.frame)
      view.layer.cornerRadius = 7
      let mark = UIImageView(frame: row.markFrame)
      mark.contentMode = .scaleAspectFit
      view.addSubview(mark)
      let canvas = StreamCanvasView(frame: view.bounds)
      canvas.isUserInteractionEnabled = false
      var items: [StreamCanvasView.Item] = [.text(row.title, row.titleFrame.origin)]
      if let who = row.answerer {
        items.append(.text(who, row.answererFrame.origin))
      }
      canvas.items = items
      view.addSubview(canvas)
      if !options.disabled {
        view.addGestureRecognizer(
          IdTapGestureRecognizer(id: row.id, target: self, action: #selector(optionTapped(_:))))
      }
      marks[row.id] = mark
      rowViews[row.id] = view
      addSubview(view)
    }

    if let fieldFrame = layout.fieldFrame {
      otherField.frame = fieldFrame
      otherField.placeholder = options.otherPlaceholder ?? "Your answer"
      otherField.text = draft?.otherText
      otherField.font = .systemFont(ofSize: 13.5)
      otherField.textColor = theme.textPrimary.uiColor
      otherField.borderStyle = .roundedRect
      otherField.backgroundColor = theme.elevated.uiColor
      otherField.delegate = self
      otherField.addTarget(self, action: #selector(otherTextChanged), for: .editingChanged)
      addSubview(otherField)
    }
    for button in [layout.fieldSubmit, layout.footerSubmit].compactMap({ $0 }) {
      addSubview(makeButton(button, action: #selector(submitTapped)))
    }
    if let withdraw = layout.withdraw {
      addSubview(makeButton(withdraw, action: #selector(withdrawTapped)))
    }
    refreshMarks(otherOpen: otherOpen)
  }

  required init?(coder: NSCoder) { nil }

  func focusOtherField() {
    otherField.becomeFirstResponder()
  }

  private func makeButton(_ button: OptionsCardLayout.Button, action: Selector) -> UIView {
    let control = UIControl(frame: button.frame)
    let canvas = StreamCanvasView(
      frame: CGRect(
        x: (button.frame.width - button.title.size.width) / 2,
        y: (button.frame.height - button.title.size.height) / 2,
        width: button.title.size.width,
        height: button.title.size.height
      ))
    canvas.items = [.text(button.title, .zero)]
    canvas.isUserInteractionEnabled = false
    control.addSubview(canvas)
    control.addTarget(self, action: action, for: .touchUpInside)
    return control
  }

  private func refreshMarks(otherOpen: Bool) {
    let options = layout.options
    for row in layout.rows {
      let selected: Bool
      if row.id == OptionsCardLayout.otherId {
        selected = row.committedSelected || otherOpen
      } else {
        selected = options.multi ? draftIds.contains(row.id) : row.committedSelected
      }
      let symbol =
        options.multi
        ? (selected ? "checkmark.square.fill" : "square")
        : (selected ? "largecircle.fill.circle" : "circle")
      marks[row.id]?.image = UIImage(systemName: symbol)
      marks[row.id]?.tintColor = selected ? theme.textPrimary.uiColor : theme.textMuted.uiColor
      rowViews[row.id]?.backgroundColor = selected ? theme.elevated.uiColor : .clear
    }
  }

  private var otherOpen: Bool { layout.fieldFrame != nil }

  private func emitDraft() {
    let text = otherField.text ?? ""
    let baseline = Set(layout.options.items.filter(\.selected).map(\.id))
    if text.isEmpty && draftIds == baseline {
      callbacks.onOptionsDraftChange(nil)
    } else {
      callbacks.onOptionsDraftChange(MessageOptionsDraft(selectedIds: draftIds, otherText: text))
    }
  }

  @objc private func otherTextChanged() {
    emitDraft()
  }

  @objc private func optionTapped(_ sender: IdTapGestureRecognizer) {
    let id = sender.identifier
    if id == OptionsCardLayout.otherId {
      emitDraft()
      callbacks.onToggleOptionsOther(!otherOpen)
      return
    }
    if !layout.options.multi {
      callbacks.onOptionsDraftChange(nil)
      callbacks.onTapOption(id)
      return
    }
    if draftIds.contains(id) {
      draftIds.remove(id)
    } else {
      draftIds.insert(id)
    }
    emitDraft()
    refreshMarks(otherOpen: otherOpen)
  }

  @objc private func submitTapped() {
    let otherText =
      otherOpen ? otherField.text?.trimmingCharacters(in: .whitespacesAndNewlines) : nil
    let ids = layout.options.multi ? Array(draftIds) : []
    guard !ids.isEmpty || (otherText?.isEmpty == false) else { return }
    otherField.resignFirstResponder()
    callbacks.onOptionsDraftChange(nil)
    callbacks.onSubmitOptions(ids, otherText)
  }

  @objc private func withdrawTapped() {
    callbacks.onOptionsDraftChange(nil)
    callbacks.onWithdrawAnswer()
  }

  func textFieldShouldReturn(_ textField: UITextField) -> Bool {
    submitTapped()
    return true
  }
}

// MARK: - Linked task

/// Bottom-edge linked task card: status cube (status menu) + #num + title + assignee.
final class LinkedTaskCardView: UIView, UIGestureRecognizerDelegate {
  private static let allStatuses = ["todo", "in_progress", "in_review", "done", "closed"]

  private let layout: LinkedTaskLayout
  private let cubeButton = UIButton(type: .custom)
  private let onTapCard: (String) -> Void

  init(layout: LinkedTaskLayout, theme: StreamTheme, callbacks: MessageCellCallbacks) {
    self.layout = layout
    onTapCard = callbacks.onTapLinkedTask
    super.init(frame: CGRect(origin: .zero, size: layout.size))
    backgroundColor = theme.background.uiColor
    layer.cornerRadius = 8
    layer.borderWidth = 1 / UIScreen.main.scale
    layer.borderColor = theme.border.cgColor
    clipsToBounds = true

    let task = layout.task
    let canvas = StreamCanvasView(frame: bounds)
    canvas.isUserInteractionEnabled = false
    let statusColor = StreamColor.css(task.statusColor, fallback: theme.textMuted)
    let cubeRect = CGRect(
      x: layout.cubeFrame.midX - 5, y: layout.cubeFrame.midY - 5, width: 10, height: 10)
    var items: [StreamCanvasView.Item] = [
      task.status == "todo"
        ? .stroke(cubeRect.insetBy(dx: 0.75, dy: 0.75), statusColor, 1.5, 2.5, nil)
        : .fill(cubeRect, statusColor, 2.5),
      .text(layout.number, layout.numberFrame.origin),
      .text(layout.title, layout.titleFrame.origin),
    ]
    if let sep = layout.separatorFrame {
      items.append(.fill(sep, theme.border, 0))
    }
    if let assignee = layout.assignee {
      items.append(.text(assignee, layout.assigneeFrame.origin))
    }
    canvas.items = items
    addSubview(canvas)

    cubeButton.frame = layout.cubeFrame
    cubeButton.isUserInteractionEnabled = task.canMutate
    if task.canMutate {
      let taskId = task.id
      let current = task.status
      let onSelect = callbacks.onTapLinkedTaskStatus
      cubeButton.menu = UIMenu(
        children: Self.allStatuses.map { status in
          UIAction(
            title: NativeCopy.taskStatus(status),
            image: StreamGlyphs.statusCube(for: status),
            state: status == current ? .on : .off
          ) { _ in
            guard status != current else { return }
            onSelect(taskId, status)
          }
        })
      cubeButton.showsMenuAsPrimaryAction = true
      if #available(iOS 16.0, *) {
        cubeButton.preferredMenuElementOrder = .fixed
      }
    }
    addSubview(cubeButton)
    let tap = UITapGestureRecognizer(target: self, action: #selector(cardTapped))
    tap.delegate = self
    addGestureRecognizer(tap)
  }

  required init?(coder: NSCoder) { nil }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch)
    -> Bool
  {
    !(layout.task.canMutate
      && cubeButton.frame.insetBy(dx: -4, dy: -4).contains(touch.location(in: self)))
  }

  @objc private func cardTapped() {
    onTapCard(layout.task.id)
  }
}

// MARK: - Reactions

/// Borderless reaction chips; scrolls horizontally when wider than the column.
final class ReactionsRowView: UIScrollView {
  private let onTapReaction: (String) -> Void

  init(layout: ReactionsLayout, theme: StreamTheme, onTap: @escaping (String) -> Void) {
    onTapReaction = onTap
    super.init(frame: CGRect(origin: .zero, size: layout.size))
    showsHorizontalScrollIndicator = false
    contentSize = CGSize(width: layout.contentWidth, height: layout.size.height)
    let neutral = theme.dark ? StreamColor.white.withAlpha(0.08) : StreamColor.black.withAlpha(0.06)
    let reacted = theme.accent.withAlpha(theme.dark ? 0.18 : 0.10)
    for chip in layout.chips {
      let control = IdControl(id: chip.item.emoji)
      control.frame = chip.frame
      control.backgroundColor = (chip.item.reacted ? reacted : neutral).uiColor
      control.layer.cornerRadius = 8
      control.layer.cornerCurve = .continuous
      let canvas = StreamCanvasView(
        frame: CGRect(
          x: 8,
          y: (chip.frame.height - chip.text.size.height) / 2,
          width: chip.text.size.width,
          height: chip.text.size.height
        ))
      canvas.items = [.text(chip.text, .zero)]
      canvas.isUserInteractionEnabled = false
      control.addSubview(canvas)
      control.addTarget(self, action: #selector(chipTapped(_:)), for: .touchUpInside)
      addSubview(control)
    }
  }

  required init?(coder: NSCoder) { nil }

  @objc private func chipTapped(_ sender: IdControl) {
    onTapReaction(sender.identifier)
  }
}

// MARK: - Thread summary

/// Thread replies badge + recent-replies preview, sharing one recessed wash.
final class ThreadSummaryView: UIControl {
  private let rootMessageId: String
  private let firstUnreadMessageId: String?
  private let onTapSummary: (String, String?) -> Void
  private var avatarTasks: [Task<Void, Never>] = []

  init(layout: ThreadSummaryLayout, theme: StreamTheme, onTap: @escaping (String, String?) -> Void)
  {
    rootMessageId = layout.summary.rootMessageId
    firstUnreadMessageId = layout.summary.firstUnreadMessageId
    onTapSummary = onTap
    super.init(frame: CGRect(origin: .zero, size: layout.size))
    backgroundColor = theme.elevated.uiColor
    layer.cornerRadius = layout.hasPreviews ? 8 : 6

    let canvas = StreamCanvasView(frame: bounds)
    canvas.isUserInteractionEnabled = false
    var items: [StreamCanvasView.Item] = []
    let muted = theme.textMuted.uiColor
    for element in layout.elements {
      switch element {
      case .threadIcon(let frame):
        addIcon(StreamGlyphs.thread, frame: frame, tint: muted)
      case .clockIcon(let frame):
        addIcon(UIImage(systemName: "clock"), frame: frame, tint: muted)
      case .clipIcon(let frame):
        addIcon(UIImage(systemName: "paperclip"), frame: frame, tint: muted)
      case .text(let text, let frame):
        items.append(.text(text, frame.origin))
      case .avatar(let path, let initial, let frame):
        let avatar = UIImageView(frame: frame)
        avatar.contentMode = .scaleAspectFill
        avatar.clipsToBounds = true
        avatar.layer.cornerRadius = frame.width / 2
        avatar.backgroundColor = theme.background.uiColor
        let initialView = StreamCanvasView(
          frame: CGRect(
            x: (frame.width - initial.size.width) / 2,
            y: (frame.height - initial.size.height) / 2,
            width: initial.size.width,
            height: initial.size.height
          ))
        initialView.items = [.text(initial, .zero)]
        initialView.isUserInteractionEnabled = false
        avatar.addSubview(initialView)
        if let path, !path.isEmpty {
          if let cached = SilverhandMediaCache.shared.cachedImage(for: path) {
            avatar.image = cached
            initialView.isHidden = true
          } else {
            avatarTasks.append(
              Task { @MainActor [weak avatar, weak initialView] in
                if let loaded = await SilverhandMediaCache.shared.loadImage(path: path),
                  !Task.isCancelled
                {
                  avatar?.image = loaded
                  initialView?.isHidden = true
                }
              })
          }
        }
        addSubview(avatar)
      }
    }
    canvas.items = items
    addSubview(canvas)
    addTarget(self, action: #selector(tapped), for: .touchUpInside)
  }

  required init?(coder: NSCoder) { nil }

  deinit { avatarTasks.forEach { $0.cancel() } }

  private func addIcon(_ image: UIImage?, frame: CGRect, tint: UIColor) {
    let view = UIImageView(image: image)
    view.tintColor = tint
    view.contentMode = .scaleAspectFit
    view.frame = frame
    view.isUserInteractionEnabled = false
    addSubview(view)
  }

  @objc private func tapped() {
    onTapSummary(rootMessageId, firstUnreadMessageId)
  }
}

/// Compact quote-reply preview chip above a message body/bubble:
/// Avatar + Author + single-line truncated excerpt (no vertical bar).
@MainActor
final class ReplyPreviewChipView: UIControl {
  private let canvas = StreamCanvasView()
  private let avatarView = UIImageView()
  private let avatarInitial = StreamCanvasView()
  private var avatarTask: Task<Void, Never>?
  private var targetMessageId = ""
  private var onTapLocate: (String) -> Void = { _ in }

  override init(frame: CGRect) {
    super.init(frame: frame)
    layer.cornerRadius = 9
    layer.cornerCurve = .continuous
    clipsToBounds = true
    avatarView.contentMode = .scaleAspectFill
    avatarView.clipsToBounds = true
    avatarView.layer.cornerRadius = 8
    avatarView.isUserInteractionEnabled = false
    avatarInitial.isUserInteractionEnabled = false
    avatarView.addSubview(avatarInitial)
    canvas.isUserInteractionEnabled = false
    addSubview(avatarView)
    addSubview(canvas)
    addTarget(self, action: #selector(tapped), for: .touchUpInside)
  }

  required init?(coder: NSCoder) { nil }

  deinit { avatarTask?.cancel() }

  func apply(
    _ layout: ReplyPreviewLayout,
    theme: StreamTheme,
    onTapLocate: @escaping (String) -> Void
  ) {
    avatarTask?.cancel()
    avatarTask = nil
    targetMessageId = layout.targetMessageId
    self.onTapLocate = onTapLocate
    isEnabled = !layout.unavailable
    backgroundColor = (
      theme.dark
        ? StreamColor.white.withAlpha(0.08)
        : StreamColor.black.withAlpha(0.045)
    ).uiColor

    if let af = layout.avatarFrame {
      avatarView.isHidden = false
      avatarView.frame = af
      avatarView.backgroundColor = (
        theme.dark
          ? StreamColor.white.withAlpha(0.12)
          : StreamColor.black.withAlpha(0.08)
      ).uiColor
      if let initText = layout.avatarInitial {
        avatarInitial.frame = CGRect(
          x: (af.width - initText.size.width) / 2,
          y: (af.height - initText.size.height) / 2,
          width: initText.size.width,
          height: initText.size.height
        )
        avatarInitial.items = [.text(initText, .zero)]
      } else {
        avatarInitial.items = []
      }
      if let path = layout.avatarPath, !path.isEmpty {
        if let cached = SilverhandMediaCache.shared.cachedImage(for: path) {
          avatarView.image = cached
          avatarInitial.isHidden = true
        } else {
          avatarView.image = nil
          avatarInitial.isHidden = false
          avatarTask = Task { [weak self] in
            if let loaded = await SilverhandMediaCache.shared.loadImage(path: path),
              !Task.isCancelled
            {
              self?.avatarView.image = loaded
              self?.avatarInitial.isHidden = true
            }
          }
        }
      } else {
        avatarView.image = nil
        avatarInitial.isHidden = false
      }
    } else {
      avatarView.isHidden = true
      avatarView.image = nil
    }

    canvas.frame = CGRect(origin: .zero, size: layout.frame.size)
    var items: [StreamCanvasView.Item] = []
    if let author = layout.author {
      items.append(.text(author, layout.authorFrame.origin))
    }
    if let excerpt = layout.excerpt {
      items.append(.text(excerpt, layout.excerptFrame.origin))
    }
    canvas.items = items
  }

  @objc private func tapped() {
    guard isEnabled, !targetMessageId.isEmpty else {
      return
    }
    onTapLocate(targetMessageId)
  }
}

final class IdTapGestureRecognizer: UITapGestureRecognizer {
  let identifier: String

  init(id: String, target: Any?, action: Selector?) {
    identifier = id
    super.init(target: target, action: action)
  }
}

final class IdControl: UIControl {
  let identifier: String

  init(id: String) {
    identifier = id
    super.init(frame: .zero)
  }

  required init?(coder: NSCoder) { nil }
}
