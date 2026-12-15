import UIKit

/// One draft attachment chip rendered above the native composer.
struct ComposerAttachment: Equatable {
  enum State: String, Equatable {
    case uploading
    case done
    case error
  }

  enum MediaKind: String, Equatable {
    case image
    case video
    case audio
    case file
  }

  let id: String
  let filename: String
  let sizeLabel: String?
  let label: String?
  let state: State
  let error: String?
  /// Base64 3x PNG thumbnail once rasterized by Web.
  let preview: String?
  let isImage: Bool
  let mediaKind: MediaKind
  let canPreview: Bool
  let canInsertLabel: Bool
  let canRemove: Bool
  let removeLabel: String
  let previewLabel: String?
  let insertLabel: String?

  init(
    id: String,
    filename: String,
    sizeLabel: String?,
    label: String?,
    state: State,
    error: String?,
    preview: String?,
    isImage: Bool,
    mediaKind: MediaKind? = nil,
    canPreview: Bool,
    canInsertLabel: Bool,
    canRemove: Bool,
    removeLabel: String,
    previewLabel: String?,
    insertLabel: String?
  ) {
    self.id = id
    self.filename = filename
    self.sizeLabel = sizeLabel
    self.label = label
    self.state = state
    self.error = error
    self.preview = preview
    self.isImage = isImage
    self.mediaKind = mediaKind ?? (isImage ? .image : .file)
    self.canPreview = canPreview
    self.canInsertLabel = canInsertLabel
    self.canRemove = canRemove
    self.removeLabel = removeLabel
    self.previewLabel = previewLabel
    self.insertLabel = insertLabel
  }
}

/// Horizontal scrollable strip of pending attachment chips floating directly
/// above the native composer. Empty space beside the chips passes touches
/// through to the message stream underneath.
@MainActor
final class ComposerAttachmentTrayView: UIView {
  static let height: CGFloat = 52

  var onRemove: ((String) -> Void)?
  var onPreview: ((String) -> Void)?
  var onInsertLabel: ((String) -> Void)?

  private(set) var attachments: [ComposerAttachment] = []

  private let scroll = UIScrollView()
  private let stack = UIStackView()
  private var chipsById: [String: ComposerAttachmentChipView] = [:]

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear

    scroll.showsHorizontalScrollIndicator = false
    scroll.showsVerticalScrollIndicator = false
    scroll.alwaysBounceHorizontal = false
    scroll.alwaysBounceVertical = false
    scroll.delaysContentTouches = false
    scroll.backgroundColor = .clear
    scroll.translatesAutoresizingMaskIntoConstraints = false
    addSubview(scroll)

    stack.axis = .horizontal
    stack.spacing = 8
    stack.alignment = .center
    stack.translatesAutoresizingMaskIntoConstraints = false
    scroll.addSubview(stack)

    NSLayoutConstraint.activate([
      scroll.leadingAnchor.constraint(equalTo: leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: trailingAnchor),
      scroll.topAnchor.constraint(equalTo: topAnchor),
      scroll.bottomAnchor.constraint(equalTo: bottomAnchor),
      stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
      stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
      stack.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor),
    ])
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  func apply(_ next: [ComposerAttachment]) {
    guard next != attachments else { return }
    attachments = next

    let nextIds = Set(next.map(\.id))
    for (id, chip) in chipsById where !nextIds.contains(id) {
      stack.removeArrangedSubview(chip)
      chip.removeFromSuperview()
      chipsById.removeValue(forKey: id)
    }

    for (index, item) in next.enumerated() {
      let chip: ComposerAttachmentChipView
      if let existing = chipsById[item.id] {
        chip = existing
      } else {
        let created = ComposerAttachmentChipView()
        created.onRemove = { [weak self] in self?.onRemove?(item.id) }
        created.onPreview = { [weak self] in self?.onPreview?(item.id) }
        created.onInsertLabel = { [weak self] in self?.onInsertLabel?(item.id) }
        chipsById[item.id] = created
        chip = created
      }
      chip.apply(item)
      if stack.arrangedSubviews.indices.contains(index) {
        if stack.arrangedSubviews[index] !== chip {
          stack.insertArrangedSubview(chip, at: index)
        }
      } else {
        stack.addArrangedSubview(chip)
      }
    }

    if next.isEmpty {
      scroll.contentOffset = .zero
    }
    setNeedsLayout()
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    let hit = super.hitTest(point, with: event)
    if hit === self || hit === scroll || hit === stack {
      return nil
    }
    return hit
  }
}

@MainActor
private final class ComposerAttachmentChipView: UIView {
  private static let radius: CGFloat = 16
  private static let thumbSide: CGFloat = 36
  private static let minWidth: CGFloat = 132
  private static let maxWidth: CGFloat = 228

  var onRemove: (() -> Void)?
  var onPreview: (() -> Void)?
  var onInsertLabel: (() -> Void)?

  private let backdrop: UIVisualEffectView
  private let errorBorder = UIView()
  private let thumbButton = UIButton(type: .custom)
  private let thumbImageView = UIImageView()
  private let playBadgeView = UIView()
  private let playBadgeGlyph = UIImageView()
  private let fileGlyphView = UIImageView()
  private let spinner = UIActivityIndicatorView(style: .medium)
  private let bodyButton = AttachmentLabelControl()
  private let metaButton = AttachmentLabelControl()
  private let removeButton = UIButton(type: .system)

  private var item: ComposerAttachment?
  private var appliedPreview: String?

  override init(frame: CGRect) {
    if #available(iOS 26.0, *) {
      backdrop = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
      backdrop.cornerConfiguration = .uniformCorners(radius: .fixed(Self.radius))
    } else {
      backdrop = UIVisualEffectView(effect: UIBlurEffect(style: .systemChromeMaterial))
      backdrop.layer.cornerRadius = Self.radius
      backdrop.layer.cornerCurve = .continuous
      backdrop.clipsToBounds = true
    }
    super.init(frame: frame)

    backdrop.translatesAutoresizingMaskIntoConstraints = false
    addSubview(backdrop)

    errorBorder.isUserInteractionEnabled = false
    errorBorder.layer.cornerRadius = Self.radius
    errorBorder.layer.cornerCurve = .continuous
    errorBorder.layer.borderWidth = 1
    errorBorder.isHidden = true
    errorBorder.translatesAutoresizingMaskIntoConstraints = false
    addSubview(errorBorder)

    thumbButton.backgroundColor = .tertiarySystemFill
    thumbButton.layer.cornerRadius = 10
    thumbButton.layer.cornerCurve = .continuous
    thumbButton.clipsToBounds = true
    thumbButton.translatesAutoresizingMaskIntoConstraints = false
    thumbButton.addAction(
      UIAction { [weak self] _ in self?.handleThumbTap() },
      for: .touchUpInside
    )

    thumbImageView.contentMode = .scaleAspectFill
    thumbImageView.clipsToBounds = true
    thumbImageView.isUserInteractionEnabled = false
    thumbImageView.translatesAutoresizingMaskIntoConstraints = false
    thumbButton.addSubview(thumbImageView)

    playBadgeView.backgroundColor = UIColor.black.withAlphaComponent(0.55)
    playBadgeView.layer.cornerRadius = 9
    playBadgeView.isUserInteractionEnabled = false
    playBadgeView.isHidden = true
    playBadgeView.translatesAutoresizingMaskIntoConstraints = false
    thumbButton.addSubview(playBadgeView)

    playBadgeGlyph.image = UIImage(
      systemName: "play.fill",
      withConfiguration: UIImage.SymbolConfiguration(pointSize: 8, weight: .bold)
    )
    playBadgeGlyph.tintColor = .white
    playBadgeGlyph.contentMode = .center
    playBadgeGlyph.isUserInteractionEnabled = false
    playBadgeGlyph.translatesAutoresizingMaskIntoConstraints = false
    playBadgeView.addSubview(playBadgeGlyph)

    fileGlyphView.contentMode = .center
    fileGlyphView.isUserInteractionEnabled = false
    fileGlyphView.translatesAutoresizingMaskIntoConstraints = false
    thumbButton.addSubview(fileGlyphView)

    spinner.hidesWhenStopped = true
    spinner.transform = CGAffineTransform(scaleX: 0.8, y: 0.8)
    spinner.isUserInteractionEnabled = false
    spinner.translatesAutoresizingMaskIntoConstraints = false
    thumbButton.addSubview(spinner)

    bodyButton.label.font = .systemFont(ofSize: 13, weight: .medium)
    bodyButton.label.lineBreakMode = .byTruncatingMiddle
    bodyButton.label.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
    bodyButton.translatesAutoresizingMaskIntoConstraints = false
    bodyButton.addAction(
      UIAction { [weak self] _ in self?.handleBodyTap() },
      for: .touchUpInside
    )

    metaButton.label.lineBreakMode = .byTruncatingTail
    metaButton.label.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
    metaButton.translatesAutoresizingMaskIntoConstraints = false
    metaButton.addAction(
      UIAction { [weak self] _ in self?.handleMetaTap() },
      for: .touchUpInside
    )

    let textColumn = UIStackView(arrangedSubviews: [bodyButton, metaButton])
    textColumn.axis = .vertical
    textColumn.alignment = .fill
    textColumn.spacing = 1
    textColumn.translatesAutoresizingMaskIntoConstraints = false

    var removeConfig = UIButton.Configuration.filled()
    removeConfig.cornerStyle = .capsule
    removeConfig.baseBackgroundColor = .tertiarySystemFill
    removeConfig.baseForegroundColor = .secondaryLabel
    removeConfig.image = UIImage(
      systemName: "xmark",
      withConfiguration: UIImage.SymbolConfiguration(pointSize: 9, weight: .bold)
    )
    removeConfig.contentInsets = .zero
    removeButton.configuration = removeConfig
    removeButton.translatesAutoresizingMaskIntoConstraints = false
    removeButton.addAction(
      UIAction { [weak self] _ in self?.onRemove?() },
      for: .touchUpInside
    )

    let content = backdrop.contentView
    content.addSubview(thumbButton)
    content.addSubview(textColumn)
    content.addSubview(removeButton)

    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: ComposerAttachmentTrayView.height),
      widthAnchor.constraint(greaterThanOrEqualToConstant: Self.minWidth),
      widthAnchor.constraint(lessThanOrEqualToConstant: Self.maxWidth),

      backdrop.leadingAnchor.constraint(equalTo: leadingAnchor),
      backdrop.trailingAnchor.constraint(equalTo: trailingAnchor),
      backdrop.topAnchor.constraint(equalTo: topAnchor),
      backdrop.bottomAnchor.constraint(equalTo: bottomAnchor),

      errorBorder.leadingAnchor.constraint(equalTo: leadingAnchor),
      errorBorder.trailingAnchor.constraint(equalTo: trailingAnchor),
      errorBorder.topAnchor.constraint(equalTo: topAnchor),
      errorBorder.bottomAnchor.constraint(equalTo: bottomAnchor),

      thumbButton.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 8),
      thumbButton.centerYAnchor.constraint(equalTo: content.centerYAnchor),
      thumbButton.widthAnchor.constraint(equalToConstant: Self.thumbSide),
      thumbButton.heightAnchor.constraint(equalToConstant: Self.thumbSide),

      thumbImageView.leadingAnchor.constraint(equalTo: thumbButton.leadingAnchor),
      thumbImageView.trailingAnchor.constraint(equalTo: thumbButton.trailingAnchor),
      thumbImageView.topAnchor.constraint(equalTo: thumbButton.topAnchor),
      thumbImageView.bottomAnchor.constraint(equalTo: thumbButton.bottomAnchor),

      playBadgeView.centerXAnchor.constraint(equalTo: thumbButton.centerXAnchor),
      playBadgeView.centerYAnchor.constraint(equalTo: thumbButton.centerYAnchor),
      playBadgeView.widthAnchor.constraint(equalToConstant: 18),
      playBadgeView.heightAnchor.constraint(equalToConstant: 18),

      playBadgeGlyph.centerXAnchor.constraint(equalTo: playBadgeView.centerXAnchor, constant: 0.5),
      playBadgeGlyph.centerYAnchor.constraint(equalTo: playBadgeView.centerYAnchor),

      fileGlyphView.centerXAnchor.constraint(equalTo: thumbButton.centerXAnchor),
      fileGlyphView.centerYAnchor.constraint(equalTo: thumbButton.centerYAnchor),

      spinner.centerXAnchor.constraint(equalTo: thumbButton.centerXAnchor),
      spinner.centerYAnchor.constraint(equalTo: thumbButton.centerYAnchor),

      textColumn.leadingAnchor.constraint(equalTo: thumbButton.trailingAnchor, constant: 8),
      textColumn.centerYAnchor.constraint(equalTo: content.centerYAnchor),
      textColumn.trailingAnchor.constraint(equalTo: removeButton.leadingAnchor, constant: -6),

      removeButton.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -8),
      removeButton.centerYAnchor.constraint(equalTo: content.centerYAnchor),
      removeButton.widthAnchor.constraint(equalToConstant: 22),
      removeButton.heightAnchor.constraint(equalToConstant: 22),
    ])

    updateErrorBorderColor()
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  func apply(_ next: ComposerAttachment) {
    item = next
    let isError = next.state == .error
    let isUploading = next.state == .uploading

    errorBorder.isHidden = !isError
    updateErrorBorderColor()

    bodyButton.label.text = next.filename
    bodyButton.label.textColor = isError ? .systemRed : (isUploading ? .secondaryLabel : .label)

    if let preview = next.preview, !preview.isEmpty {
      if preview != appliedPreview {
        appliedPreview = preview
        thumbImageView.image = SilverhandGlass.imageFromBase64At3x(preview)
      }
      thumbImageView.isHidden = false
      thumbImageView.alpha = isUploading ? 0.45 : 1
      playBadgeView.isHidden = isUploading || next.mediaKind != .video
      fileGlyphView.isHidden = true
    } else {
      appliedPreview = nil
      thumbImageView.image = nil
      thumbImageView.isHidden = true
      playBadgeView.isHidden = true
      if isUploading {
        fileGlyphView.isHidden = true
      } else {
        let symbolName: String
        if isError {
          symbolName = "exclamationmark.triangle"
        } else {
          switch next.mediaKind {
          case .image:
            symbolName = "photo"
          case .video:
            symbolName = "play.fill"
          case .audio:
            symbolName = "waveform"
          case .file:
            symbolName = "doc"
          }
        }
        fileGlyphView.image = UIImage(
          systemName: symbolName,
          withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .medium)
        )
        fileGlyphView.tintColor = isError ? .systemRed : .secondaryLabel
        fileGlyphView.isHidden = false
      }
    }

    if isUploading {
      spinner.startAnimating()
    } else {
      spinner.stopAnimating()
    }

    let meta = NSMutableAttributedString()
    if isError, let message = next.error, !message.isEmpty {
      meta.append(
        NSAttributedString(
          string: message,
          attributes: [
            .font: UIFont.systemFont(ofSize: 11, weight: .regular),
            .foregroundColor: UIColor.systemRed,
          ]
        )
      )
    } else {
      if let label = next.label, !label.isEmpty {
        meta.append(
          NSAttributedString(
            string: label,
            attributes: [
              .font: UIFont.monospacedSystemFont(ofSize: 11, weight: .regular),
              .foregroundColor: UIColor.secondaryLabel,
            ]
          )
        )
      }
      if let size = next.sizeLabel, !size.isEmpty {
        if meta.length > 0 {
          meta.append(NSAttributedString(string: " "))
        }
        meta.append(
          NSAttributedString(
            string: size,
            attributes: [
              .font: UIFont.monospacedDigitSystemFont(ofSize: 11, weight: .regular),
              .foregroundColor: UIColor.tertiaryLabel,
            ]
          )
        )
      }
    }
    metaButton.label.attributedText = meta
    metaButton.isHidden = meta.length == 0

    thumbButton.accessibilityLabel = next.previewLabel ?? next.filename
    bodyButton.accessibilityLabel = next.previewLabel ?? next.filename
    metaButton.accessibilityLabel = next.insertLabel ?? next.label
    removeButton.accessibilityLabel = next.removeLabel
    removeButton.isEnabled = next.canRemove
    removeButton.alpha = next.canRemove ? 1 : 0.35
  }

  private func handleThumbTap() {
    guard let item else { return }
    if item.canPreview {
      onPreview?()
    } else if item.canInsertLabel {
      onInsertLabel?()
    }
  }

  private func handleBodyTap() {
    guard let item else { return }
    if item.canPreview {
      onPreview?()
    } else if item.canInsertLabel {
      onInsertLabel?()
    }
  }

  private func handleMetaTap() {
    guard let item else { return }
    if item.canInsertLabel {
      onInsertLabel?()
    } else if item.canPreview {
      onPreview?()
    }
  }

  private func updateErrorBorderColor() {
    errorBorder.layer.borderColor = UIColor.systemRed
      .withAlphaComponent(0.75)
      .resolvedColor(with: traitCollection)
      .cgColor
  }

  override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    if previousTraitCollection?.userInterfaceStyle != traitCollection.userInterfaceStyle {
      updateErrorBorderColor()
    }
  }
}

@MainActor
private final class AttachmentLabelControl: UIControl {
  let label = UILabel()

  override init(frame: CGRect) {
    super.init(frame: frame)
    isAccessibilityElement = true
    accessibilityTraits = .button
    label.isUserInteractionEnabled = false
    label.translatesAutoresizingMaskIntoConstraints = false
    addSubview(label)
    NSLayoutConstraint.activate([
      label.leadingAnchor.constraint(equalTo: leadingAnchor),
      label.trailingAnchor.constraint(equalTo: trailingAnchor),
      label.topAnchor.constraint(equalTo: topAnchor),
      label.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override var isHighlighted: Bool {
    didSet {
      alpha = isHighlighted ? 0.55 : 1
    }
  }
}
