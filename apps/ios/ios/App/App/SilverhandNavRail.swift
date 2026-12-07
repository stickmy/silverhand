import SilverhandNative
import UIKit

struct NavRailFrame: Decodable, Equatable {
  let left: Double
  let top: Double
  let width: Double
  let height: Double
}

struct NavRailItemState: Decodable, Equatable {
  let id: String
  let label: String
  let icon: String
  let selected: Bool?
  let dot: Bool?
  let placement: String
}

struct NavRailPaletteState: Decodable, Equatable {
  let background: String
  let icon: String
  let activeIcon: String
  let activeFill: String
  let dot: String
  let itemRadius: Double
}

struct NavRailState: Decodable, Equatable {
  let visible: Bool
  let frame: NavRailFrame
  let items: [NavRailItemState]
  let palette: NavRailPaletteState
}

/// Native iPad wide navigation rail rendered in the outer UIKit shell.
@MainActor
final class NavRailView: UIView {
  var onEvent: (([String: Any]) -> Void)?

  private(set) var state: NavRailState?
  private var blocked = false
  private var cutoutsActive = false

  private let topStack = UIStackView()
  private let bottomStack = UIStackView()
  private var buttonsById: [String: NavRailItemButton] = [:]
  private var orderedTopIds: [String] = []
  private var orderedBottomIds: [String] = []
  private let haptic = UIImpactFeedbackGenerator(style: .light)

  private var leadingConstraint: NSLayoutConstraint?
  private var topConstraint: NSLayoutConstraint?
  private var widthConstraint: NSLayoutConstraint?
  private var heightConstraint: NSLayoutConstraint?

  override init(frame: CGRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    clipsToBounds = false

    topStack.axis = .vertical
    topStack.alignment = .center
    topStack.spacing = 8
    topStack.translatesAutoresizingMaskIntoConstraints = false

    bottomStack.axis = .vertical
    bottomStack.alignment = .center
    bottomStack.spacing = 8
    bottomStack.translatesAutoresizingMaskIntoConstraints = false

    addSubview(topStack)
    addSubview(bottomStack)

    NSLayoutConstraint.activate([
      topStack.topAnchor.constraint(equalTo: topAnchor),
      topStack.leadingAnchor.constraint(equalTo: leadingAnchor),
      topStack.trailingAnchor.constraint(equalTo: trailingAnchor),

      bottomStack.bottomAnchor.constraint(equalTo: bottomAnchor),
      bottomStack.leadingAnchor.constraint(equalTo: leadingAnchor),
      bottomStack.trailingAnchor.constraint(equalTo: trailingAnchor),
      bottomStack.topAnchor.constraint(greaterThanOrEqualTo: topStack.bottomAnchor, constant: 12),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  func install(in host: UIView, aboveView: UIView?) {
    if superview === host {
      return
    }
    clearHostConstraints()
    removeFromSuperview()
    if let aboveView, aboveView.superview === host {
      host.insertSubview(self, aboveSubview: aboveView)
    } else {
      host.addSubview(self)
    }
    let leading = leadingAnchor.constraint(equalTo: host.leadingAnchor)
    let top = topAnchor.constraint(equalTo: host.topAnchor)
    let width = widthAnchor.constraint(equalToConstant: 40)
    let height = heightAnchor.constraint(equalToConstant: 0)
    leadingConstraint = leading
    topConstraint = top
    widthConstraint = width
    heightConstraint = height
    NSLayoutConstraint.activate([leading, top, width, height])
    if let state {
      applyFrame(state.frame)
    }
  }

  func remove() {
    clearHostConstraints()
    removeFromSuperview()
    state = nil
  }

  private func clearHostConstraints() {
    let active = [leadingConstraint, topConstraint, widthConstraint, heightConstraint].compactMap { $0 }
    NSLayoutConstraint.deactivate(active)
    leadingConstraint = nil
    topConstraint = nil
    widthConstraint = nil
    heightConstraint = nil
  }

  func setBlocked(_ next: Bool) {
    blocked = next
    updateVisibility()
  }

  func setCutoutsActive(_ active: Bool) {
    cutoutsActive = active
    isUserInteractionEnabled = !active
  }

  func apply(_ next: NavRailState) {
    state = next
    applyFrame(next.frame)

    let bg = StreamColor.css(next.palette.background, fallback: .clear)
    backgroundColor = bg.a > 0 ? bg.uiColor : .clear

    let topItems = next.items.filter { $0.placement != "bottom" }
    let bottomItems = next.items.filter { $0.placement == "bottom" }
    let side = max(32, CGFloat(next.frame.width))

    syncStack(topStack, items: topItems, orderedIds: &orderedTopIds, side: side, palette: next.palette)
    syncStack(
      bottomStack,
      items: bottomItems,
      orderedIds: &orderedBottomIds,
      side: side,
      palette: next.palette
    )

    let activeIds = Set(next.items.map(\.id))
    for (id, button) in buttonsById where !activeIds.contains(id) {
      button.removeFromSuperview()
      buttonsById[id] = nil
    }

    updateVisibility()
  }

  private func applyFrame(_ frame: NavRailFrame) {
    leadingConstraint?.constant = CGFloat(frame.left)
    topConstraint?.constant = CGFloat(frame.top)
    widthConstraint?.constant = max(0, CGFloat(frame.width))
    heightConstraint?.constant = max(0, CGFloat(frame.height))
  }

  private func updateVisibility() {
    let shown = (state?.visible ?? false) && !blocked && (state?.frame.width ?? 0) > 0
    isHidden = !shown
  }

  private func syncStack(
    _ stack: UIStackView,
    items: [NavRailItemState],
    orderedIds: inout [String],
    side: CGFloat,
    palette: NavRailPaletteState
  ) {
    let ids = items.map(\.id)
    if ids != orderedIds {
      for subview in stack.arrangedSubviews {
        stack.removeArrangedSubview(subview)
        subview.removeFromSuperview()
      }
      for item in items {
        let button = buttonsById[item.id] ?? makeButton(id: item.id)
        buttonsById[item.id] = button
        stack.addArrangedSubview(button)
      }
      orderedIds = ids
    }

    for item in items {
      buttonsById[item.id]?.apply(item: item, side: side, palette: palette)
    }
  }

  private func makeButton(id: String) -> NavRailItemButton {
    let button = NavRailItemButton()
    button.addAction(
      UIAction { [weak self] _ in
        self?.haptic.impactOccurred(intensity: 0.45)
        self?.onEvent?(["kind": "select", "id": id])
      },
      for: .touchUpInside
    )
    return button
  }
}

@MainActor
private final class NavRailItemButton: UIButton {
  private let iconView = UIImageView()
  private let dotView = UIView()
  private var widthConstraint: NSLayoutConstraint!
  private var heightConstraint: NSLayoutConstraint!
  private var activeFillColor: UIColor = .secondarySystemFill
  private var isItemSelected = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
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

    widthConstraint = widthAnchor.constraint(equalToConstant: 36)
    heightConstraint = heightAnchor.constraint(equalToConstant: 36)

    NSLayoutConstraint.activate([
      widthConstraint,
      heightConstraint,
      iconView.centerXAnchor.constraint(equalTo: centerXAnchor),
      iconView.centerYAnchor.constraint(equalTo: centerYAnchor),
      dotView.widthAnchor.constraint(equalToConstant: 6),
      dotView.heightAnchor.constraint(equalToConstant: 6),
      dotView.topAnchor.constraint(equalTo: topAnchor, constant: 4),
      dotView.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -4),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override var isHighlighted: Bool {
    didSet {
      UIView.animate(withDuration: 0.12) {
        self.alpha = self.isHighlighted ? 0.65 : 1
        self.transform = self.isHighlighted ? CGAffineTransform(scaleX: 0.94, y: 0.94) : .identity
      }
    }
  }

  func apply(item: NavRailItemState, side: CGFloat, palette: NavRailPaletteState) {
    widthConstraint.constant = side
    heightConstraint.constant = side
    layer.cornerRadius = CGFloat(max(6, palette.itemRadius))

    let selected = item.selected == true
    isItemSelected = selected
    accessibilityLabel = item.label
    accessibilityTraits = selected ? [.button, .selected] : [.button]

    let restingColor = StreamColor.css(palette.icon, fallback: .clear)
    let activeColor = StreamColor.css(palette.activeIcon, fallback: .clear)
    let fillColor = StreamColor.css(palette.activeFill, fallback: .clear)
    let dotColor = StreamColor.css(palette.dot, fallback: .clear)

    activeFillColor = fillColor.a > 0 ? fillColor.uiColor : .secondarySystemFill
    backgroundColor = selected ? activeFillColor : .clear
    iconView.image = BarGlyphs.image(item.icon, size: 18)
    iconView.tintColor =
      selected
      ? (activeColor.a > 0 ? activeColor.uiColor : .label)
      : (restingColor.a > 0 ? restingColor.uiColor : .secondaryLabel)

    dotView.backgroundColor = dotColor.a > 0 ? dotColor.uiColor : .systemRed
    dotView.isHidden = item.dot != true
  }
}
