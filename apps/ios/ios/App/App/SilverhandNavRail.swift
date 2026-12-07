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

/// Native iPad wide navigation rail rendered in the outer UIKit shell as two
/// floating Liquid Glass vertical capsules (primary + utility on top; sidebar
/// toggle + settings on bottom), mirroring iPhone Duo's system vertical bar.
@MainActor
final class NavRailView: UIView {
  var onEvent: (([String: Any]) -> Void)?

  private(set) var state: NavRailState?
  private var blocked = false
  private var cutoutsActive = false

  private let topCapsule = LiquidGlassCapsuleView(axis: .vertical)
  private let bottomCapsule = LiquidGlassCapsuleView(axis: .vertical)
  private let topSelectionLens = LiquidGlassSelectionLensView(axis: .vertical)
  private let bottomSelectionLens = LiquidGlassSelectionLensView(axis: .vertical)
  private let topStack = UIStackView()
  private let bottomStack = UIStackView()
  private let topDivider = UIView()
  private var buttonsById: [String: NavRailItemButton] = [:]
  private var orderedTopIds: [String] = []
  private var orderedBottomIds: [String] = []
  private var selectedItemId: String?
  private let haptic = UIImpactFeedbackGenerator(style: .light)

  private static let nonSelectableIds: Set<String> = [
    "search",
    "sidebar-toggle",
  ]

  private var leadingConstraint: NSLayoutConstraint?
  private var topConstraint: NSLayoutConstraint?
  private var widthConstraint: NSLayoutConstraint?
  private var heightConstraint: NSLayoutConstraint?
  private var topCapsuleTopConstraint: NSLayoutConstraint!
  private var bottomCapsuleBottomConstraint: NSLayoutConstraint!

  private static let primaryTopIds: Set<String> = [
    "chat",
    "activity",
    "tasks",
    "members",
    "computers",
  ]

  override init(frame: CGRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    clipsToBounds = false
    backgroundColor = .clear

    topStack.axis = .vertical
    topStack.alignment = .center
    topStack.spacing = 4
    topStack.translatesAutoresizingMaskIntoConstraints = false

    bottomStack.axis = .vertical
    bottomStack.alignment = .center
    bottomStack.spacing = 4
    bottomStack.translatesAutoresizingMaskIntoConstraints = false

    topDivider.translatesAutoresizingMaskIntoConstraints = false
    topDivider.backgroundColor = .separator
    topDivider.heightAnchor.constraint(equalToConstant: 1.0 / UIScreen.main.scale).isActive = true
    topDivider.widthAnchor.constraint(equalToConstant: 20).isActive = true

    topCapsule.contentView.addSubview(topSelectionLens)
    topCapsule.contentView.addSubview(topStack)
    bottomCapsule.contentView.addSubview(bottomSelectionLens)
    bottomCapsule.contentView.addSubview(bottomStack)
    addSubview(topCapsule)
    addSubview(bottomCapsule)

    topCapsuleTopConstraint = topCapsule.topAnchor.constraint(equalTo: topAnchor, constant: 10)
    bottomCapsuleBottomConstraint = bottomCapsule.bottomAnchor.constraint(
      equalTo: bottomAnchor,
      constant: -12
    )

    NSLayoutConstraint.activate([
      topCapsuleTopConstraint,
      topCapsule.centerXAnchor.constraint(equalTo: centerXAnchor),

      topStack.topAnchor.constraint(equalTo: topCapsule.contentView.topAnchor, constant: 5),
      topStack.bottomAnchor.constraint(equalTo: topCapsule.contentView.bottomAnchor, constant: -5),
      topStack.leadingAnchor.constraint(equalTo: topCapsule.contentView.leadingAnchor, constant: 5),
      topStack.trailingAnchor.constraint(
        equalTo: topCapsule.contentView.trailingAnchor,
        constant: -5
      ),

      bottomCapsuleBottomConstraint,
      bottomCapsule.centerXAnchor.constraint(equalTo: centerXAnchor),
      bottomCapsule.topAnchor.constraint(
        greaterThanOrEqualTo: topCapsule.bottomAnchor,
        constant: 12
      ),

      bottomStack.topAnchor.constraint(equalTo: bottomCapsule.contentView.topAnchor, constant: 5),
      bottomStack.bottomAnchor.constraint(
        equalTo: bottomCapsule.contentView.bottomAnchor,
        constant: -5
      ),
      bottomStack.leadingAnchor.constraint(
        equalTo: bottomCapsule.contentView.leadingAnchor,
        constant: 5
      ),
      bottomStack.trailingAnchor.constraint(
        equalTo: bottomCapsule.contentView.trailingAnchor,
        constant: -5
      ),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    updateSafeInsets()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    updateSafeInsets()
    syncSelectionLensesLayout()
  }

  private func updateSafeInsets() {
    let topPad = max(safeAreaInsets.top, superview?.safeAreaInsets.top ?? 0) + 10
    let bottomPad = max(max(safeAreaInsets.bottom, superview?.safeAreaInsets.bottom ?? 0), 12)
    if abs(topCapsuleTopConstraint.constant - topPad) > 0.5 {
      topCapsuleTopConstraint.constant = topPad
    }
    if abs(bottomCapsuleBottomConstraint.constant - (-bottomPad)) > 0.5 {
      bottomCapsuleBottomConstraint.constant = -bottomPad
    }
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard !isHidden, isUserInteractionEnabled, alpha > 0.01 else {
      return nil
    }
    for capsule in [topCapsule, bottomCapsule] where !capsule.isHidden {
      let local = convert(point, to: capsule)
      if capsule.bounds.contains(local), let hit = capsule.hitTest(local, with: event) {
        return hit
      }
    }
    return nil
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
    let width = widthAnchor.constraint(equalToConstant: 50)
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
    selectedItemId = nil
    topSelectionLens.hide(animated: false)
    bottomSelectionLens.hide(animated: false)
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
    let hadState = state != nil
    state = next
    applyFrame(next.frame)
    backgroundColor = .clear

    let topItems = next.items.filter { $0.placement != "bottom" }
    let bottomItems = next.items.filter { $0.placement == "bottom" }
    let buttonSide = min(38, max(32, CGFloat(next.frame.width) - 20))

    syncTopStack(items: topItems, side: buttonSide, palette: next.palette)
    syncBottomStack(items: bottomItems, side: buttonSide, palette: next.palette)

    topCapsule.isHidden = topItems.isEmpty
    bottomCapsule.isHidden = bottomItems.isEmpty

    let activeIds = Set(next.items.map(\.id))
    for (id, button) in buttonsById where !activeIds.contains(id) {
      button.removeFromSuperview()
      buttonsById[id] = nil
    }

    let nextSelectedId = next.items.first(where: { $0.selected == true })?.id
    let selectionChanged = nextSelectedId != selectedItemId
    selectedItemId = nextSelectedId

    topCapsule.layoutIfNeeded()
    bottomCapsule.layoutIfNeeded()
    updateSelectionLenses(animated: hadState && selectionChanged)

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

  private func syncTopStack(
    items: [NavRailItemState],
    side: CGFloat,
    palette: NavRailPaletteState
  ) {
    let ids = items.map(\.id)
    if ids != orderedTopIds {
      for subview in topStack.arrangedSubviews {
        topStack.removeArrangedSubview(subview)
        subview.removeFromSuperview()
      }
      var insertedDivider = false
      var sawPrimary = false
      for item in items {
        let isPrimary = Self.primaryTopIds.contains(item.id)
        if !isPrimary && sawPrimary && !insertedDivider {
          let spacer = UIView()
          spacer.translatesAutoresizingMaskIntoConstraints = false
          spacer.addSubview(topDivider)
          NSLayoutConstraint.activate([
            spacer.heightAnchor.constraint(equalToConstant: 7),
            spacer.widthAnchor.constraint(equalToConstant: 24),
            topDivider.centerXAnchor.constraint(equalTo: spacer.centerXAnchor),
            topDivider.centerYAnchor.constraint(equalTo: spacer.centerYAnchor),
          ])
          topStack.addArrangedSubview(spacer)
          insertedDivider = true
        }
        if isPrimary {
          sawPrimary = true
        }
        let button = buttonsById[item.id] ?? makeButton(id: item.id)
        buttonsById[item.id] = button
        topStack.addArrangedSubview(button)
      }
      orderedTopIds = ids
    }

    for item in items {
      buttonsById[item.id]?.apply(item: item, side: side, palette: palette)
    }
  }

  private func syncBottomStack(
    items: [NavRailItemState],
    side: CGFloat,
    palette: NavRailPaletteState
  ) {
    let ids = items.map(\.id)
    if ids != orderedBottomIds {
      for subview in bottomStack.arrangedSubviews {
        bottomStack.removeArrangedSubview(subview)
        subview.removeFromSuperview()
      }
      for item in items {
        let button = buttonsById[item.id] ?? makeButton(id: item.id)
        buttonsById[item.id] = button
        bottomStack.addArrangedSubview(button)
      }
      orderedBottomIds = ids
    }

    for item in items {
      buttonsById[item.id]?.apply(item: item, side: side, palette: palette)
    }
  }

  private func makeButton(id: String) -> NavRailItemButton {
    let button = NavRailItemButton()
    button.addAction(
      UIAction { [weak self] _ in
        guard let self else { return }
        self.haptic.impactOccurred(intensity: 0.45)
        if !Self.nonSelectableIds.contains(id), self.selectedItemId != id {
          self.selectedItemId = id
          for (buttonId, candidate) in self.buttonsById {
            candidate.setSelectedVisual(buttonId == id, animated: true)
          }
          self.topCapsule.layoutIfNeeded()
          self.bottomCapsule.layoutIfNeeded()
          self.updateSelectionLenses(animated: true)
        }
        self.onEvent?(["kind": "select", "id": id])
      },
      for: .touchUpInside
    )
    return button
  }

  private func buttonFrame(for id: String, in capsule: LiquidGlassCapsuleView) -> CGRect? {
    guard let button = buttonsById[id], button.isDescendant(of: capsule.contentView) else {
      return nil
    }
    let rect = button.convert(button.bounds, to: capsule.contentView)
    guard rect.width > 0, rect.height > 0 else {
      return nil
    }
    return rect
  }

  private func updateSelectionLenses(animated: Bool) {
    guard let id = selectedItemId else {
      topSelectionLens.hide(animated: animated)
      bottomSelectionLens.hide(animated: animated)
      return
    }
    if let topFrame = buttonFrame(for: id, in: topCapsule) {
      topSelectionLens.move(to: topFrame, animated: animated)
      bottomSelectionLens.hide(animated: animated)
    } else if let bottomFrame = buttonFrame(for: id, in: bottomCapsule) {
      bottomSelectionLens.move(to: bottomFrame, animated: animated)
      topSelectionLens.hide(animated: animated)
    }
  }

  private func syncSelectionLensesLayout() {
    guard let id = selectedItemId else {
      return
    }
    if let topFrame = buttonFrame(for: id, in: topCapsule) {
      if topSelectionLens.isHidden {
        topSelectionLens.move(to: topFrame, animated: false)
      } else {
        topSelectionLens.syncFrameIfIdle(topFrame)
      }
    } else if let bottomFrame = buttonFrame(for: id, in: bottomCapsule) {
      if bottomSelectionLens.isHidden {
        bottomSelectionLens.move(to: bottomFrame, animated: false)
      } else {
        bottomSelectionLens.syncFrameIfIdle(bottomFrame)
      }
    }
  }
}

@MainActor
private final class NavRailItemButton: UIButton {
  private let iconView = UIImageView()
  private let dotView = UIView()
  private var widthConstraint: NSLayoutConstraint!
  private var heightConstraint: NSLayoutConstraint!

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

    widthConstraint = widthAnchor.constraint(equalToConstant: 38)
    heightConstraint = heightAnchor.constraint(equalToConstant: 38)

    NSLayoutConstraint.activate([
      widthConstraint,
      heightConstraint,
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
      UIView.animate(withDuration: 0.12) {
        self.alpha = self.isHighlighted ? 0.65 : 1
        self.transform = self.isHighlighted ? CGAffineTransform(scaleX: 0.93, y: 0.93) : .identity
      }
    }
  }

  func apply(item: NavRailItemState, side: CGFloat, palette: NavRailPaletteState) {
    widthConstraint.constant = side
    heightConstraint.constant = side
    layer.cornerRadius = side / 2

    let selected = item.selected == true
    accessibilityLabel = item.label
    accessibilityTraits = selected ? [.button, .selected] : [.button]

    let dotColor = StreamColor.css(palette.dot, fallback: .clear)

    backgroundColor = .clear
    iconView.image = BarGlyphs.image(item.icon, size: 17)
    iconView.tintColor = selected ? .label : .label.withAlphaComponent(0.62)

    dotView.backgroundColor = dotColor.a > 0 ? dotColor.uiColor : .systemRed
    dotView.isHidden = item.dot != true
  }

  func setSelectedVisual(_ selected: Bool, animated: Bool) {
    accessibilityTraits = selected ? [.button, .selected] : [.button]
    let tint: UIColor = selected ? .label : .label.withAlphaComponent(0.62)
    if animated && UIView.areAnimationsEnabled && !UIAccessibility.isReduceMotionEnabled {
      UIView.animate(withDuration: 0.18, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]) {
        self.iconView.tintColor = tint
      }
    } else {
      iconView.tintColor = tint
    }
  }
}
