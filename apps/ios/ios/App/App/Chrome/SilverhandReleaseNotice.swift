import SilverhandNative
import UIKit

struct ReleaseNotice {
  let id: String
  let glyph: String?
  let title: String
  let actionLabel: String
  let dismissLabel: String
  let accentColor: String?
}

/// A persistent bottom-center Liquid Glass pill drawn above the native tab bar
/// and bottom chrome (for example, a new-version changelog prompt). Unlike a
/// toast it stays visible across native surfaces and WebView pages until the
/// user opens it or explicitly dismisses it.
@MainActor
final class ReleaseNoticeView: UIView {
  var onEvent: (([String: Any]) -> Void)?

  private static let height: CGFloat = 42
  private static let bottomGap: CGFloat = 12

  private let backdrop: UIVisualEffectView
  private let openControl = ReleaseNoticeHitControl()
  private let glyphView = UIImageView()
  private let titleLabel = UILabel()
  private let actionPill = CapsulePillView()
  private let actionLabel = UILabel()
  private let dismissButton = UIButton(type: .system)

  private var notice: ReleaseNotice?
  private var hostBottom: NSLayoutConstraint?
  private var glassStale = false
  private var suppressed = false
  private var isDismissing = false

  override init(frame: CGRect) {
    if #available(iOS 26.0, *) {
      let glass = UIGlassEffect(style: .regular)
      glass.isInteractive = true
      backdrop = UIVisualEffectView(effect: glass)
      backdrop.cornerConfiguration = .capsule()
    } else {
      backdrop = UIVisualEffectView(effect: UIBlurEffect(style: .systemChromeMaterial))
      backdrop.layer.cornerRadius = Self.height / 2
      backdrop.layer.cornerCurve = .continuous
      backdrop.layer.borderWidth = 1.0 / UIScreen.main.scale
      backdrop.layer.borderColor = UIColor.separator.cgColor
      backdrop.clipsToBounds = true
    }
    super.init(frame: frame)
    isAccessibilityElement = false

    glyphView.contentMode = .center
    glyphView.setContentHuggingPriority(.required, for: .horizontal)
    glyphView.setContentCompressionResistancePriority(.required, for: .horizontal)

    titleLabel.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(
      for: .systemFont(ofSize: 13.5, weight: .semibold)
    )
    titleLabel.adjustsFontForContentSizeCategory = true
    titleLabel.textColor = .label
    titleLabel.numberOfLines = 1
    titleLabel.lineBreakMode = .byTruncatingTail

    actionPill.isUserInteractionEnabled = false
    actionPill.layer.cornerCurve = .continuous
    actionPill.clipsToBounds = true

    actionLabel.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(
      for: .systemFont(ofSize: 12, weight: .semibold)
    )
    actionLabel.adjustsFontForContentSizeCategory = true
    actionLabel.numberOfLines = 1
    actionLabel.setContentHuggingPriority(.required, for: .horizontal)
    actionLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
    actionPill.addSubview(actionLabel)

    let bodyRow = UIStackView(arrangedSubviews: [glyphView, titleLabel, actionPill])
    bodyRow.axis = .horizontal
    bodyRow.alignment = .center
    bodyRow.spacing = 7
    bodyRow.setCustomSpacing(8, after: titleLabel)
    bodyRow.isUserInteractionEnabled = false

    openControl.isAccessibilityElement = true
    openControl.accessibilityTraits = .button
    openControl.addTarget(self, action: #selector(opened), for: .touchUpInside)
    openControl.addSubview(bodyRow)

    let closeGlyph =
      BarGlyphs.image("close", size: 13)
      ?? UIImage(
        systemName: "xmark",
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 12, weight: .semibold)
      )
    dismissButton.setImage(closeGlyph, for: .normal)
    dismissButton.tintColor = .secondaryLabel
    dismissButton.setContentHuggingPriority(.required, for: .horizontal)
    dismissButton.setContentCompressionResistancePriority(.required, for: .horizontal)
    dismissButton.addTarget(self, action: #selector(dismissTapped), for: .primaryActionTriggered)

    let row = UIStackView(arrangedSubviews: [openControl, dismissButton])
    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 4

    addSubview(backdrop)
    backdrop.contentView.addSubview(row)

    for view in [backdrop, row, openControl, bodyRow, actionPill, actionLabel, dismissButton] {
      view.translatesAutoresizingMaskIntoConstraints = false
    }

    NSLayoutConstraint.activate([
      backdrop.leadingAnchor.constraint(equalTo: leadingAnchor),
      backdrop.trailingAnchor.constraint(equalTo: trailingAnchor),
      backdrop.topAnchor.constraint(equalTo: topAnchor),
      backdrop.bottomAnchor.constraint(equalTo: bottomAnchor),
      backdrop.heightAnchor.constraint(greaterThanOrEqualToConstant: Self.height),

      row.leadingAnchor.constraint(equalTo: backdrop.contentView.leadingAnchor, constant: 14),
      row.trailingAnchor.constraint(equalTo: backdrop.contentView.trailingAnchor, constant: -8),
      row.topAnchor.constraint(equalTo: backdrop.contentView.topAnchor, constant: 5),
      row.bottomAnchor.constraint(equalTo: backdrop.contentView.bottomAnchor, constant: -5),

      bodyRow.leadingAnchor.constraint(equalTo: openControl.leadingAnchor),
      bodyRow.trailingAnchor.constraint(equalTo: openControl.trailingAnchor),
      bodyRow.topAnchor.constraint(equalTo: openControl.topAnchor, constant: 3),
      bodyRow.bottomAnchor.constraint(equalTo: openControl.bottomAnchor, constant: -3),

      actionLabel.leadingAnchor.constraint(equalTo: actionPill.leadingAnchor, constant: 9),
      actionLabel.trailingAnchor.constraint(equalTo: actionPill.trailingAnchor, constant: -9),
      actionLabel.topAnchor.constraint(equalTo: actionPill.topAnchor, constant: 3.5),
      actionLabel.bottomAnchor.constraint(equalTo: actionPill.bottomAnchor, constant: -3.5),

      dismissButton.widthAnchor.constraint(equalToConstant: 28),
      dismissButton.heightAnchor.constraint(equalToConstant: 28),
    ])

    addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(panned(_:))))
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override var isHidden: Bool {
    didSet {
      if isHidden {
        glassStale = true
      } else if window != nil && glassStale {
        rebuildGlass()
      }
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      glassStale = true
    } else if !isHidden && glassStale {
      rebuildGlass()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if #unavailable(iOS 26.0) {
      backdrop.layer.cornerRadius = backdrop.bounds.height / 2
    }
  }

  private func rebuildGlass() {
    if #available(iOS 26.0, *) {
      backdrop.effect = nil
      let glass = UIGlassEffect(style: .regular)
      glass.isInteractive = true
      backdrop.effect = glass
      backdrop.cornerConfiguration = .capsule()
    }
    glassStale = false
  }

  /// `bottom` is the vertical height occupied by active bottom chrome (tab bar,
  /// composer, or safe area inset) from `host.bottomAnchor`.
  func show(_ next: ReleaseNotice, in host: UIView, area: UILayoutGuide, bottom: CGFloat) {
    let replacingSame = notice?.id == next.id && !isHidden && !isDismissing
    notice = next
    isDismissing = false
    fill(next)
    let arriving = superview !== host || isHidden
    if superview !== host {
      removeFromSuperview()
      host.addSubview(self)
      translatesAutoresizingMaskIntoConstraints = false
      let anchor = bottomAnchor.constraint(
        equalTo: host.bottomAnchor,
        constant: -(bottom + Self.bottomGap)
      )
      hostBottom = anchor
      NSLayoutConstraint.activate([
        centerXAnchor.constraint(equalTo: area.centerXAnchor),
        leftAnchor.constraint(greaterThanOrEqualTo: area.leftAnchor, constant: 16),
        rightAnchor.constraint(lessThanOrEqualTo: area.rightAnchor, constant: -16),
        widthAnchor.constraint(lessThanOrEqualToConstant: 420),
        anchor,
      ])
    }
    setBottom(bottom)
    host.bringSubviewToFront(self)
    isHidden = false
    isUserInteractionEnabled = !suppressed
    if arriving {
      host.layoutIfNeeded()
      alpha = 0
      transform = CGAffineTransform(translationX: 0, y: 20).scaledBy(x: 0.96, y: 0.96)
      UIView.animate(
        withDuration: 0.42,
        delay: 0,
        usingSpringWithDamping: 0.84,
        initialSpringVelocity: 0
      ) {
        self.alpha = self.suppressed ? 0 : 1
        self.transform = .identity
      }
    } else if !replacingSame {
      alpha = suppressed ? 0 : 1
      transform = .identity
    }
    if !replacingSame {
      UIAccessibility.post(
        notification: .announcement,
        argument: "\(next.title), \(next.actionLabel)"
      )
    }
  }

  func setBottom(_ bottom: CGFloat) {
    let target = -(bottom + Self.bottomGap)
    if let hostBottom, abs(hostBottom.constant - target) > 0.5 {
      hostBottom.constant = target
    }
  }

  /// Temporarily hides the pill while the software keyboard / composer is active
  /// without discarding the pending notice.
  func setSuppressed(_ nextSuppressed: Bool) {
    guard suppressed != nextSuppressed else { return }
    suppressed = nextSuppressed
    guard !isHidden, !isDismissing, superview != nil else { return }
    isUserInteractionEnabled = !nextSuppressed
    UIView.animate(withDuration: 0.2, delay: 0, options: [.beginFromCurrentState, .curveEaseInOut]) {
      self.alpha = nextSuppressed ? 0 : 1
    }
  }

  func dismiss(id: String? = nil) {
    if let id, id != notice?.id { return }
    guard !isHidden, superview != nil else {
      notice = nil
      return
    }
    isDismissing = true
    let dismissedId = notice?.id
    UIView.animate(withDuration: 0.2, delay: 0, options: [.beginFromCurrentState, .curveEaseIn]) {
      self.alpha = 0
      self.transform = CGAffineTransform(translationX: 0, y: 16)
    } completion: { _ in
      guard self.isDismissing else { return }
      self.isDismissing = false
      self.isHidden = true
      self.transform = .identity
      self.alpha = 1
      if self.notice?.id == dismissedId {
        self.notice = nil
      }
    }
  }

  private func fill(_ notice: ReleaseNotice) {
    let accent = Self.resolveAccent(notice.accentColor)
    let glyphImage = notice.glyph.flatMap { BarGlyphs.image($0, size: 15) }
    glyphView.image = glyphImage
    glyphView.tintColor = accent
    glyphView.isHidden = glyphImage == nil

    titleLabel.text = notice.title
    actionLabel.text = notice.actionLabel
    actionLabel.textColor = accent
    actionPill.backgroundColor = accent.withAlphaComponent(0.14)

    openControl.accessibilityLabel = "\(notice.title), \(notice.actionLabel)"
    dismissButton.accessibilityLabel = notice.dismissLabel
  }

  private static func resolveAccent(_ raw: String?) -> UIColor {
    guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
      return .systemBlue
    }
    let parsed = StreamColor.css(raw, fallback: .clear)
    return parsed.a > 0 ? parsed.uiColor : .systemBlue
  }

  @objc private func opened() {
    guard let notice else { return }
    let id = notice.id
    onEvent?(["kind": "open", "id": id])
    dismiss(id: id)
  }

  @objc private func dismissTapped() {
    guard let notice else { return }
    let id = notice.id
    onEvent?(["kind": "dismiss", "id": id])
    dismiss(id: id)
  }

  @objc private func panned(_ pan: UIPanGestureRecognizer) {
    let drop = pan.translation(in: self).y
    switch pan.state {
    case .changed:
      // Down follows the finger; up resists gently.
      transform = CGAffineTransform(translationX: 0, y: drop > 0 ? drop : drop / 6)
    case .ended, .cancelled:
      if drop > 18 || pan.velocity(in: self).y > 300 {
        if let id = notice?.id {
          onEvent?(["kind": "dismiss", "id": id])
          dismiss(id: id)
        } else {
          dismiss()
        }
      } else {
        UIView.animate(
          withDuration: 0.28,
          delay: 0,
          usingSpringWithDamping: 0.85,
          initialSpringVelocity: 0
        ) {
          self.transform = .identity
        }
      }
    default:
      break
    }
  }
}

private final class CapsulePillView: UIView {
  override func layoutSubviews() {
    super.layoutSubviews()
    layer.cornerRadius = bounds.height / 2
  }
}

private final class ReleaseNoticeHitControl: UIControl {
  override var isHighlighted: Bool {
    didSet {
      UIView.animate(withDuration: 0.12) {
        self.alpha = self.isHighlighted ? 0.65 : 1.0
      }
    }
  }
}
