import UIKit

// MARK: - Subviews

@MainActor
final class ChannelHeaderTitleControl: UIControl {
  var interactiveTap = false
  var menuItems: [ChannelHeaderTitleMenuItem] = []
  var onTap: (() -> Void)?
  var onMenuSelect: ((String) -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    addAction(
      UIAction { [weak self] _ in
        guard let self, self.interactiveTap else { return }
        self.onTap?()
      },
      for: .touchUpInside
    )
    addInteraction(UIContextMenuInteraction(delegate: self))
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override var isHighlighted: Bool {
    didSet {
      guard interactiveTap else { return }
      alpha = isHighlighted ? 0.65 : 1
    }
  }

  override func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configurationForMenuAtLocation location: CGPoint
  ) -> UIContextMenuConfiguration? {
    guard !menuItems.isEmpty else {
      return nil
    }
    let items = menuItems
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      let actions = items.map { item in
        let image = item.icon.flatMap { $0.isEmpty ? nil : BarGlyphs.image($0, size: 16) }
        return UIAction(title: item.label, image: image) { _ in
          self?.onMenuSelect?(item.id)
        }
      }
      return UIMenu(children: actions)
    }
  }
}

@MainActor
final class ChannelHeaderPillLabel: UILabel {
  private let insets = UIEdgeInsets(top: 2, left: 7, bottom: 2, right: 7)

  override init(frame: CGRect) {
    super.init(frame: frame)
    font = .systemFont(ofSize: 10, weight: .semibold)
    layer.cornerRadius = 9
    layer.masksToBounds = true
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func drawText(in rect: CGRect) {
    super.drawText(in: rect.inset(by: insets))
  }

  override var intrinsicContentSize: CGSize {
    let size = super.intrinsicContentSize
    return CGSize(
      width: size.width + insets.left + insets.right,
      height: size.height + insets.top + insets.bottom
    )
  }
}

@MainActor
final class ChannelHeaderMemberButton: UIButton {
  private let avatarView: SilverhandAvatarView
  private let statusDot = UIView()

  init(size: CGFloat) {
    self.avatarView = SilverhandAvatarView(side: size, initialFontSize: round(size * 0.44))
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false

    avatarView.isUserInteractionEnabled = false
    avatarView.layer.borderWidth = 1.5

    statusDot.translatesAutoresizingMaskIntoConstraints = false
    statusDot.isUserInteractionEnabled = false
    statusDot.layer.cornerRadius = 4
    statusDot.layer.borderWidth = 1.5
    statusDot.isHidden = true

    addSubview(avatarView)
    addSubview(statusDot)

    NSLayoutConstraint.activate([
      widthAnchor.constraint(equalToConstant: size),
      heightAnchor.constraint(equalToConstant: size),
      avatarView.centerXAnchor.constraint(equalTo: centerXAnchor),
      avatarView.centerYAnchor.constraint(equalTo: centerYAnchor),
      statusDot.widthAnchor.constraint(equalToConstant: 8),
      statusDot.heightAnchor.constraint(equalToConstant: 8),
      statusDot.trailingAnchor.constraint(equalTo: trailingAnchor, constant: 1),
      statusDot.bottomAnchor.constraint(equalTo: bottomAnchor, constant: 1),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override var isHighlighted: Bool {
    didSet {
      alpha = isHighlighted ? 0.65 : 1
    }
  }

  func apply(
    image: String?,
    initial: String,
    label: String,
    statusColor: UIColor?,
    ringColor: UIColor,
    badgeFill: UIColor,
    textColor: UIColor
  ) {
    accessibilityLabel = label
    avatarView.layer.borderColor = ringColor.cgColor
    avatarView.apply(image: image, initial: initial, background: badgeFill, textColor: textColor)
    if let statusColor {
      statusDot.backgroundColor = statusColor
      statusDot.layer.borderColor = ringColor.cgColor
      statusDot.isHidden = false
    } else {
      statusDot.isHidden = true
    }
  }
}

@MainActor
final class ChannelHeaderIconButton: UIButton {
  private let iconView = UIImageView()
  private let dotView = UIView()
  private let iconSize: CGFloat

  init(size: CGFloat, iconSize: CGFloat) {
    self.iconSize = iconSize
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    layer.cornerRadius = size / 2
    layer.cornerCurve = .continuous

    iconView.contentMode = .center
    iconView.translatesAutoresizingMaskIntoConstraints = false
    iconView.isUserInteractionEnabled = false

    dotView.translatesAutoresizingMaskIntoConstraints = false
    dotView.isUserInteractionEnabled = false
    dotView.layer.cornerRadius = 3
    dotView.isHidden = true

    addSubview(iconView)
    addSubview(dotView)

    NSLayoutConstraint.activate([
      widthAnchor.constraint(equalToConstant: size),
      heightAnchor.constraint(equalToConstant: size),
      iconView.centerXAnchor.constraint(equalTo: centerXAnchor),
      iconView.centerYAnchor.constraint(equalTo: centerYAnchor),
      dotView.widthAnchor.constraint(equalToConstant: 6),
      dotView.heightAnchor.constraint(equalToConstant: 6),
      dotView.topAnchor.constraint(equalTo: topAnchor, constant: 5),
      dotView.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -5),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override var isHighlighted: Bool {
    didSet {
      UIView.animate(withDuration: 0.1) {
        self.alpha = self.isEnabled ? (self.isHighlighted ? 0.6 : 1) : 0.45
        self.transform = self.isHighlighted ? CGAffineTransform(scaleX: 0.93, y: 0.93) : .identity
      }
    }
  }

  func apply(
    icon: String,
    label: String,
    selected: Bool,
    dot: Bool,
    disabled: Bool,
    tint: UIColor,
    selectedTint: UIColor,
    selectedFill: UIColor,
    dotColor: UIColor
  ) {
    accessibilityLabel = label
    isEnabled = !disabled
    alpha = disabled ? 0.45 : 1
    accessibilityTraits = selected ? [.button, .selected] : [.button]
    iconView.image = BarGlyphs.image(icon, size: iconSize)
    iconView.tintColor = selected ? selectedTint : tint
    backgroundColor = selected ? selectedFill : .clear
    dotView.backgroundColor = dotColor
    dotView.isHidden = !dot
  }
}

@MainActor
final class ChannelHeaderTabButton: UIControl {
  var onSelect: (() -> Void)?
  var onClose: (() -> Void)?

  private let glassCapsule = LiquidGlassCapsuleView(axis: .horizontal)
  private let solidPillView = UIView()
  private let contentStack = UIStackView()
  private let iconView = UIImageView()
  private let titleLabel = UILabel()
  private let dotView = UIView()
  private let closeButton = UIButton(type: .system)
  private var removeLabel: String?
  private var hasAppliedSelection = false
  private var isVisuallySelected = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    backgroundColor = .clear
    clipsToBounds = false

    glassCapsule.isUserInteractionEnabled = false

    solidPillView.translatesAutoresizingMaskIntoConstraints = false
    solidPillView.isUserInteractionEnabled = false
    solidPillView.layer.cornerRadius = 18
    solidPillView.layer.cornerCurve = .continuous
    solidPillView.alpha = 0

    contentStack.axis = .horizontal
    contentStack.alignment = .center
    contentStack.spacing = 5
    contentStack.translatesAutoresizingMaskIntoConstraints = false

    iconView.contentMode = .scaleAspectFit
    iconView.translatesAutoresizingMaskIntoConstraints = false
    iconView.isUserInteractionEnabled = false
    iconView.widthAnchor.constraint(equalToConstant: 14.5).isActive = true
    iconView.heightAnchor.constraint(equalToConstant: 14.5).isActive = true

    titleLabel.font = .systemFont(ofSize: 13.5, weight: .semibold)
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.isUserInteractionEnabled = false
    titleLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

    dotView.translatesAutoresizingMaskIntoConstraints = false
    dotView.isUserInteractionEnabled = false
    dotView.layer.cornerRadius = 2.5
    dotView.widthAnchor.constraint(equalToConstant: 5).isActive = true
    dotView.heightAnchor.constraint(equalToConstant: 5).isActive = true
    dotView.isHidden = true

    closeButton.translatesAutoresizingMaskIntoConstraints = false
    closeButton.widthAnchor.constraint(equalToConstant: 18).isActive = true
    closeButton.heightAnchor.constraint(equalToConstant: 18).isActive = true
    closeButton.isHidden = true
    closeButton.addAction(
      UIAction { [weak self] _ in
        self?.onClose?()
      },
      for: .touchUpInside
    )

    contentStack.addArrangedSubview(iconView)
    contentStack.addArrangedSubview(titleLabel)
    contentStack.addArrangedSubview(dotView)
    contentStack.addArrangedSubview(closeButton)

    addSubview(glassCapsule)
    addSubview(solidPillView)
    addSubview(contentStack)

    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 36),
      glassCapsule.topAnchor.constraint(equalTo: topAnchor),
      glassCapsule.bottomAnchor.constraint(equalTo: bottomAnchor),
      glassCapsule.leadingAnchor.constraint(equalTo: leadingAnchor),
      glassCapsule.trailingAnchor.constraint(equalTo: trailingAnchor),
      solidPillView.topAnchor.constraint(equalTo: topAnchor),
      solidPillView.bottomAnchor.constraint(equalTo: bottomAnchor),
      solidPillView.leadingAnchor.constraint(equalTo: leadingAnchor),
      solidPillView.trailingAnchor.constraint(equalTo: trailingAnchor),
      contentStack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 13),
      contentStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -13),
      contentStack.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])

    addAction(
      UIAction { [weak self] _ in
        self?.onSelect?()
      },
      for: .touchUpInside
    )
    addInteraction(UIContextMenuInteraction(delegate: self))
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard self.point(inside: point, with: event), !isHidden, isUserInteractionEnabled else {
      return nil
    }
    if !closeButton.isHidden {
      let closePoint = convert(point, to: closeButton)
      if closeButton.bounds.insetBy(dx: -4, dy: -4).contains(closePoint) {
        return closeButton
      }
    }
    return self
  }

  override var isHighlighted: Bool {
    didSet {
      UIView.animate(withDuration: 0.12) {
        self.alpha = self.isHighlighted ? 0.65 : 1
      }
    }
  }

  func apply(
    tab: ChannelHeaderTabState,
    primary: UIColor,
    secondary: UIColor,
    selectedForeground: UIColor,
    unread: UIColor,
    animated: Bool
  ) {
    accessibilityLabel = tab.label
    iconView.image = BarGlyphs.image(tab.icon, size: 14.5)
    titleLabel.text = tab.label
    dotView.backgroundColor = unread
    dotView.isHidden = tab.dot != true
    removeLabel = tab.removeLabel

    let hasClose = tab.inlineCloseLabel != nil
    closeButton.isHidden = !hasClose
    if let inlineClose = tab.inlineCloseLabel {
      closeButton.setImage(BarGlyphs.image("close", size: 11), for: .normal)
      closeButton.accessibilityLabel = inlineClose
    }

    if !hasAppliedSelection || isVisuallySelected != tab.selected {
      setSelectedVisual(
        tab.selected,
        primary: primary,
        secondary: secondary,
        selectedForeground: selectedForeground,
        animated: animated && hasAppliedSelection
      )
    } else {
      applyColors(
        selected: tab.selected,
        primary: primary,
        secondary: secondary,
        selectedForeground: selectedForeground
      )
    }
  }

  func setSelectedVisual(
    _ selected: Bool,
    primary: UIColor,
    secondary: UIColor,
    selectedForeground: UIColor,
    animated: Bool
  ) {
    hasAppliedSelection = true
    isVisuallySelected = selected
    accessibilityTraits = selected ? [.button, .selected] : [.button]

    if animated && UIView.areAnimationsEnabled && !UIAccessibility.isReduceMotionEnabled {
      UIView.animate(
        withDuration: 0.16,
        delay: 0,
        options: [.beginFromCurrentState, .allowUserInteraction, .curveEaseOut]
      ) {
        self.applyColors(
          selected: selected,
          primary: primary,
          secondary: secondary,
          selectedForeground: selectedForeground
        )
      }
    } else {
      applyColors(
        selected: selected,
        primary: primary,
        secondary: secondary,
        selectedForeground: selectedForeground
      )
    }
  }

  private func applyColors(
    selected: Bool,
    primary: UIColor,
    secondary: UIColor,
    selectedForeground: UIColor
  ) {
    solidPillView.backgroundColor = primary
    solidPillView.alpha = selected ? 1 : 0
    glassCapsule.alpha = selected ? 0 : 1
    let foreground = selected ? selectedForeground : primary
    iconView.tintColor = foreground
    titleLabel.textColor = foreground
    closeButton.tintColor = selected ? selectedForeground.withAlphaComponent(0.8) : secondary
  }

  override func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configurationForMenuAtLocation location: CGPoint
  ) -> UIContextMenuConfiguration? {
    guard let removeLabel else {
      return nil
    }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      let removeAction = UIAction(
        title: removeLabel,
        image: BarGlyphs.image("close", size: 16),
        attributes: .destructive
      ) { _ in
        self?.onClose?()
      }
      return UIMenu(children: [removeAction])
    }
  }
}
