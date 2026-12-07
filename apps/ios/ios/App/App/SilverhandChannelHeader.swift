import SilverhandNative
import UIKit

struct ChannelHeaderFrame: Decodable, Equatable {
  let left: Double
  let top: Double
  let width: Double
  let height: Double
}

struct ChannelHeaderIdentityState: Decodable, Equatable {
  let kind: String
  let icon: String?
  let image: String?
  let initial: String?
}

struct ChannelHeaderTitleMenuItem: Decodable, Equatable {
  let id: String
  let label: String
  let icon: String?
}

struct ChannelHeaderStatusPill: Decodable, Equatable {
  let label: String
  let tone: String
}

struct ChannelHeaderLinkAction: Decodable, Equatable {
  let id: String
  let label: String
}

struct ChannelHeaderMemberState: Decodable, Equatable {
  let id: String
  let kind: String
  let label: String
  let avatar: String?
  let initial: String
  let statusColor: String?
}

struct ChannelHeaderActionState: Decodable, Equatable {
  let id: String
  let label: String
  let icon: String
  let selected: Bool?
  let dot: Bool?
  let disabled: Bool?
}

struct ChannelHeaderTabState: Decodable, Equatable {
  let id: String
  let label: String
  let icon: String
  let selected: Bool
  let dot: Bool?
  let inlineCloseLabel: String?
  let removeLabel: String?
}

struct ChannelHeaderAddTabItem: Decodable, Equatable {
  let id: String
  let label: String
  let icon: String
}

struct ChannelHeaderAddTabMenuState: Decodable, Equatable {
  let label: String
  let items: [ChannelHeaderAddTabItem]
}

struct ChannelHeaderPaletteState: Decodable, Equatable {
  let background: String
  let border: String
  let textPrimary: String
  let textSecondary: String
  let textMuted: String
  let accent: String
  let unread: String
  let hoverFill: String
  let badgeFill: String
  let accentBadgeFill: String
  let topLeadingRadius: Double
  let topTrailingRadius: Double
  let borderWidth: Double
}

struct ChannelHeaderState: Decodable, Equatable {
  let key: String
  let visible: Bool
  let frame: ChannelHeaderFrame
  let backLabel: String?
  let identity: ChannelHeaderIdentityState
  let title: String
  let subtitle: String?
  let titleInteractive: Bool?
  let titleMenu: [ChannelHeaderTitleMenuItem]?
  let statusPill: ChannelHeaderStatusPill?
  let linkAction: ChannelHeaderLinkAction?
  let members: [ChannelHeaderMemberState]?
  let memberOverflowCount: Int?
  let memberOverflowLabel: String?
  let addMemberLabel: String?
  let addMemberPicker: ChannelHeaderMemberPickerState?
  let actions: [ChannelHeaderActionState]
  let tabs: [ChannelHeaderTabState]?
  let addTabs: ChannelHeaderAddTabMenuState?
  let palette: ChannelHeaderPaletteState
}

/// Untinted iOS 26 Liquid Glass capsule (`UIGlassEffect(style: .regular)`) with
/// automatic flat-glass recovery when re-entering view after being hidden/off-window.
@MainActor
final class LiquidGlassCapsuleView: UIView {
  enum Axis {
    case horizontal
    case vertical
  }

  private let axis: Axis
  private let effectView: UIVisualEffectView
  private var glassStale = false

  var contentView: UIView {
    effectView.contentView
  }

  override var isHidden: Bool {
    didSet {
      if isHidden {
        glassStale = true
      } else if window != nil && glassStale {
        rebuildGlass()
      }
    }
  }

  init(axis: Axis = .horizontal) {
    self.axis = axis
    if #available(iOS 26.0, *) {
      effectView = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
    } else {
      effectView = UIVisualEffectView(effect: UIBlurEffect(style: .systemChromeMaterial))
    }
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    clipsToBounds = false
    backgroundColor = .clear

    effectView.translatesAutoresizingMaskIntoConstraints = false
    effectView.clipsToBounds = true
    effectView.layer.cornerCurve = .continuous
    if #unavailable(iOS 26.0) {
      effectView.layer.borderWidth = 1.0 / UIScreen.main.scale
      effectView.layer.borderColor = UIColor.separator.cgColor
    }
    addSubview(effectView)
    NSLayoutConstraint.activate([
      effectView.topAnchor.constraint(equalTo: topAnchor),
      effectView.bottomAnchor.constraint(equalTo: bottomAnchor),
      effectView.leadingAnchor.constraint(equalTo: leadingAnchor),
      effectView.trailingAnchor.constraint(equalTo: trailingAnchor),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let side = axis == .horizontal ? bounds.height : bounds.width
    effectView.layer.cornerRadius = max(0, side / 2)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      glassStale = true
    } else if !isHidden && glassStale {
      rebuildGlass()
    }
  }

  func rebuildGlass() {
    if #available(iOS 26.0, *) {
      effectView.effect = nil
      effectView.effect = UIGlassEffect(style: .regular)
    }
    glassStale = false
  }
}

/// Shared sliding Liquid Glass selection lens sitting behind items inside a
/// `LiquidGlassCapsuleView` (View Tabs on Duo/iPad and NavRail on iPad).
/// Animates frame on the outer container while applying a subtle liquid stretch
/// & specular bloom transform strictly to its inner `fillView` so UIKit never
/// mixes `frame` and non-identity `transform` on the same view.
@MainActor
final class LiquidGlassSelectionLensView: UIView {
  private let axis: LiquidGlassCapsuleView.Axis
  private let fillView = UIView()
  private var moveAnimator: UIViewPropertyAnimator?
  private var visibilityAnimator: UIViewPropertyAnimator?
  private var animationGeneration: Int = 0
  private var isAnimatingFrame = false

  init(axis: LiquidGlassCapsuleView.Axis) {
    self.axis = axis
    super.init(frame: .zero)
    isUserInteractionEnabled = false
    backgroundColor = .clear
    clipsToBounds = false
    isHidden = true

    fillView.isUserInteractionEnabled = false
    fillView.layer.cornerCurve = .continuous
    fillView.layer.borderWidth = 0.5
    fillView.layer.shadowColor = UIColor.black.cgColor
    fillView.layer.shadowOffset = CGSize(width: 0, height: 1)
    fillView.layer.shadowRadius = 3
    addSubview(fillView)
    applyColors(elevated: false)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if fillView.transform == .identity {
      fillView.frame = bounds
    } else {
      fillView.bounds = bounds
      fillView.center = CGPoint(x: bounds.midX, y: bounds.midY)
    }
    fillView.layer.cornerRadius = max(0, min(bounds.width, bounds.height) / 2)
  }

  override func traitCollectionDidChange(_ previous: UITraitCollection?) {
    super.traitCollectionDidChange(previous)
    if previous?.userInterfaceStyle != traitCollection.userInterfaceStyle {
      applyColors(elevated: false)
    }
  }

  private func applyColors(elevated: Bool) {
    let isDark = traitCollection.userInterfaceStyle == .dark
    if isDark {
      fillView.backgroundColor = UIColor.white.withAlphaComponent(elevated ? 0.24 : 0.18)
      fillView.layer.borderColor = UIColor.white.withAlphaComponent(elevated ? 0.34 : 0.20).cgColor
      fillView.layer.shadowOpacity = elevated ? 0.22 : 0.10
    } else {
      fillView.backgroundColor = UIColor.label.withAlphaComponent(elevated ? 0.12 : 0.09)
      fillView.layer.borderColor = UIColor.white.withAlphaComponent(elevated ? 0.75 : 0.52).cgColor
      fillView.layer.shadowOpacity = elevated ? 0.10 : 0.05
    }
  }

  private var animationsAllowed: Bool {
    window != nil && UIView.areAnimationsEnabled && !UIAccessibility.isReduceMotionEnabled
  }

  private func stopAnimators() {
    animationGeneration += 1
    moveAnimator?.stopAnimation(true)
    moveAnimator = nil
    visibilityAnimator?.stopAnimation(true)
    visibilityAnimator = nil
    isAnimatingFrame = false
  }

  func syncFrameIfIdle(_ targetFrame: CGRect) {
    guard !isAnimatingFrame, !isHidden, targetFrame.width > 0, targetFrame.height > 0 else {
      return
    }
    if abs(frame.minX - targetFrame.minX) > 0.25
      || abs(frame.minY - targetFrame.minY) > 0.25
      || abs(frame.width - targetFrame.width) > 0.25
      || abs(frame.height - targetFrame.height) > 0.25
    {
      frame = targetFrame
    }
  }

  func move(to targetFrame: CGRect, animated: Bool) {
    guard targetFrame.width > 0, targetFrame.height > 0 else {
      return
    }
    let wasHidden = isHidden || frame.width <= 0 || frame.height <= 0
    if !animated || !animationsAllowed {
      stopAnimators()
      isHidden = false
      fillView.alpha = 1
      fillView.transform = .identity
      applyColors(elevated: false)
      frame = targetFrame
      layoutIfNeeded()
      return
    }

    if wasHidden {
      show(at: targetFrame, animated: true)
      return
    }

    let currentFrame = layer.presentation()?.frame ?? frame
    let distance =
      axis == .horizontal
      ? abs(targetFrame.midX - currentFrame.midX)
      : abs(targetFrame.midY - currentFrame.midY)
    let sizeDelta = abs(targetFrame.width - currentFrame.width) + abs(targetFrame.height - currentFrame.height)
    guard distance > 0.5 || sizeDelta > 0.5 else {
      return
    }

    stopAnimators()
    let generation = animationGeneration
    isHidden = false
    fillView.alpha = 1
    frame = currentFrame
    layoutIfNeeded()
    isAnimatingFrame = true

    let spring = UISpringTimingParameters(mass: 1.0, stiffness: 360, damping: 27, initialVelocity: .zero)
    let animator = UIViewPropertyAnimator(duration: 0, timingParameters: spring)
    animator.addAnimations { [weak self] in
      guard let self, self.animationGeneration == generation else { return }
      self.frame = targetFrame
      self.layoutIfNeeded()
    }
    animator.addCompletion { [weak self] _ in
      guard let self, self.animationGeneration == generation else { return }
      self.isAnimatingFrame = false
      self.moveAnimator = nil
    }
    moveAnimator = animator
    animator.startAnimation()

    if distance >= 6 {
      let stretchX: CGFloat = axis == .horizontal ? 1.08 : 0.94
      let stretchY: CGFloat = axis == .horizontal ? 0.94 : 1.12
      UIView.animateKeyframes(
        withDuration: 0.30,
        delay: 0,
        options: [.beginFromCurrentState, .calculationModeCubic, .allowUserInteraction]
      ) {
        UIView.addKeyframe(withRelativeStartTime: 0, relativeDuration: 0.34) {
          guard self.animationGeneration == generation else { return }
          self.fillView.transform = CGAffineTransform(scaleX: stretchX, y: stretchY)
          self.applyColors(elevated: true)
        }
        UIView.addKeyframe(withRelativeStartTime: 0.34, relativeDuration: 0.66) {
          guard self.animationGeneration == generation else { return }
          self.fillView.transform = .identity
          self.applyColors(elevated: false)
        }
      }
    }
  }

  func show(at targetFrame: CGRect, animated: Bool) {
    guard targetFrame.width > 0, targetFrame.height > 0 else {
      return
    }
    stopAnimators()
    isHidden = false
    frame = targetFrame
    layoutIfNeeded()
    applyColors(elevated: false)

    guard animated && animationsAllowed else {
      fillView.alpha = 1
      fillView.transform = .identity
      return
    }

    let generation = animationGeneration
    fillView.alpha = 0
    fillView.transform = CGAffineTransform(scaleX: 0.84, y: 0.84)
    let spring = UISpringTimingParameters(mass: 1.0, stiffness: 380, damping: 28, initialVelocity: .zero)
    let animator = UIViewPropertyAnimator(duration: 0, timingParameters: spring)
    animator.addAnimations { [weak self] in
      guard let self, self.animationGeneration == generation else { return }
      self.fillView.alpha = 1
      self.fillView.transform = .identity
    }
    animator.addCompletion { [weak self] _ in
      guard let self, self.animationGeneration == generation else { return }
      self.visibilityAnimator = nil
    }
    visibilityAnimator = animator
    animator.startAnimation()
  }

  func hide(animated: Bool) {
    guard !isHidden else {
      return
    }
    stopAnimators()
    guard animated && animationsAllowed else {
      fillView.alpha = 0
      fillView.transform = .identity
      isHidden = true
      return
    }

    let generation = animationGeneration
    let animator = UIViewPropertyAnimator(duration: 0.18, curve: .easeOut) { [weak self] in
      guard let self, self.animationGeneration == generation else { return }
      self.fillView.alpha = 0
      self.fillView.transform = CGAffineTransform(scaleX: 0.84, y: 0.84)
    }
    animator.addCompletion { [weak self] _ in
      guard let self, self.animationGeneration == generation else { return }
      self.isHidden = true
      self.fillView.transform = .identity
      self.visibilityAnimator = nil
    }
    visibilityAnimator = animator
    animator.startAnimation()
  }
}

/// Native wide-layout floating Liquid Glass pane top chrome (56pt floating capsule
/// row + optional 44pt unified glass view tab platter) shared by primary channels,
/// threads, and wide side panels on iPad and unfolded iPhone Duo.
@MainActor
final class ChannelHeaderView: UIView {
  let key: String
  var onEvent: (([String: Any]) -> Void)?
  weak var presenter: UIViewController?
  private weak var memberPickerController: ChannelHeaderMemberPickerController?

  static let headerOnlyHeight: CGFloat = 56
  static let headerWithTabsHeight: CGFloat = 100
  private static let minWidthForMembers: CGFloat = 440

  private(set) var state: ChannelHeaderState?
  private var blocked = false
  private var cutoutsActive = false
  private var hasMemberChips = false
  private var hasAddMember = false
  private var titleMenuItems: [ChannelHeaderTitleMenuItem] = []

  private var leadingConstraint: NSLayoutConstraint?
  private var topConstraint: NSLayoutConstraint?
  private var widthConstraint: NSLayoutConstraint?
  private var heightConstraint: NSLayoutConstraint?
  private var dragBaseLeft: CGFloat?
  private var dragBaseWidth: CGFloat?
  private var trailingDragBaseWidth: CGFloat?
  private var lastHostBoundsWidth: CGFloat = 0
  private var frameAnimator: UIViewPropertyAnimator?
  private var frameAnimationGeneration: Int = 0

  private let edgeWashLayer = CAGradientLayer()
  private var washBaseColor: UIColor = .systemBackground

  private let rootStack = UIStackView()
  private let headerBar = UIView()
  private let headerRowStack = UIStackView()
  private let leadingContainer = UIView()
  private let leadingStack = UIStackView()

  private let backCapsule = LiquidGlassCapsuleView(axis: .horizontal)
  private let backButton = ChannelHeaderIconButton(size: 34, iconSize: 15)

  private let titleCapsule = LiquidGlassCapsuleView(axis: .horizontal)
  private let titleButton = ChannelHeaderTitleControl()
  private let titleStack = UIStackView()
  private let identityGlyphView = UIImageView()
  private let identityAvatarView = ChannelHeaderAvatarView(size: 24)
  private let titleLabel = UILabel()
  private let subtitleLabel = UILabel()
  private let statusPill = ChannelHeaderPillLabel()
  private var titleLeadingConstraint: NSLayoutConstraint!

  private let memberCapsule = LiquidGlassCapsuleView(axis: .horizontal)
  private let memberClusterStack = UIStackView()
  private let memberStripStack = UIStackView()
  private let addMemberButton = ChannelHeaderIconButton(size: 26, iconSize: 13)

  private let linkActionCapsule = LiquidGlassCapsuleView(axis: .horizontal)
  private let linkActionButton = UIButton(type: .system)

  private let actionsCapsule = LiquidGlassCapsuleView(axis: .horizontal)
  private let trailingActionsStack = UIStackView()

  private let tabStripContainer = UIView()
  private let tabScrollView = UIScrollView()
  private let tabRowStack = UIStackView()
  private let tabsPlatterCapsule = LiquidGlassCapsuleView(axis: .horizontal)
  private let tabStack = UIStackView()
  private let tabAddCapsule = LiquidGlassCapsuleView(axis: .horizontal)
  private let tabAddButton = ChannelHeaderIconButton(size: 30, iconSize: 14)

  private var actionButtonsById: [String: ChannelHeaderIconButton] = [:]
  private var orderedActionIds: [String] = []
  private var tabButtonsById: [String: ChannelHeaderTabButton] = [:]
  private var orderedTabIds: [String] = []
  private let tabSelectionLens = LiquidGlassSelectionLensView(axis: .horizontal)
  private var selectedTabId: String?
  private var lastTabColors: (primary: UIColor, secondary: UIColor)?
  private var activeLinkActionId: String?
  private let haptic = UIImpactFeedbackGenerator(style: .light)

  var currentFrameLeft: CGFloat? {
    leadingConstraint?.constant
  }

  var currentFrameWidth: CGFloat? {
    widthConstraint?.constant
  }

  var isDraggingSplit: Bool {
    dragBaseLeft != nil || trailingDragBaseWidth != nil
  }

  var isSidePaneHeader: Bool {
    key.contains("::ch-header:side:") || key.contains("::ch-header:thread:")
      || key.hasPrefix("ch-header:side:") || key.hasPrefix("ch-header:thread:")
  }

  /// Extracts the `PaneSlot` key when this header belongs to a wide side panel.
  var sidePaneKey: String? {
    if let range = key.range(of: "ch-header:side:") {
      return String(key[range.upperBound...])
    }
    if key.contains("ch-header:thread:") {
      return "threads"
    }
    return nil
  }

  var isMemberStripVisible: Bool {
    !memberCapsule.isHidden
  }

  var isTabPlatterVisible: Bool {
    !tabStripContainer.isHidden
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    // Inside rounded inset cards (iPad Plan B), keep the top wash clipped inside
    // the card's rounded top corners; on full-bleed splits (open Duo), extend it
    // upward across the status-bar safe area.
    let topRadius = CGFloat(
      max(state?.palette.topLeadingRadius ?? 0, state?.palette.topTrailingRadius ?? 0)
    )
    if topRadius > 0 {
      edgeWashLayer.frame = CGRect(
        x: 0,
        y: 0,
        width: bounds.width,
        height: bounds.height + 14
      )
      edgeWashLayer.cornerRadius = topRadius
      edgeWashLayer.cornerCurve = .continuous
      edgeWashLayer.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
    } else {
      let topExtend = max(0, frame.minY)
      edgeWashLayer.frame = CGRect(
        x: 0,
        y: -topExtend,
        width: bounds.width,
        height: bounds.height + topExtend + 14
      )
      edgeWashLayer.cornerRadius = 0
    }
    CATransaction.commit()
    updateResponsiveChrome()
    syncTabSelectionLensLayout()
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard !isHidden, isUserInteractionEnabled, alpha > 0.01 else {
      return nil
    }
    let interactiveCapsules: [UIView] = [
      backCapsule,
      titleCapsule,
      memberCapsule,
      linkActionCapsule,
      actionsCapsule,
    ]
    for capsule in interactiveCapsules where !capsule.isHidden {
      let local = convert(point, to: capsule)
      if capsule.bounds.contains(local), let hit = capsule.hitTest(local, with: event) {
        return hit
      }
    }
    if !tabStripContainer.isHidden {
      let tabTargets: [UIView] = [tabsPlatterCapsule, tabAddCapsule]
      for target in tabTargets where !target.isHidden {
        let local = convert(point, to: target)
        if target.bounds.contains(local) {
          let scrollPoint = convert(point, to: tabScrollView)
          return tabScrollView.hitTest(scrollPoint, with: event)
        }
      }
    }
    // Pass touches in transparent gaps straight through to the scroller underneath.
    return nil
  }

  init(key: String) {
    self.key = key
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    clipsToBounds = false
    backgroundColor = .clear

    edgeWashLayer.startPoint = CGPoint(x: 0.5, y: 0)
    edgeWashLayer.endPoint = CGPoint(x: 0.5, y: 1)
    edgeWashLayer.locations = [0.0, 0.55, 1.0]
    layer.addSublayer(edgeWashLayer)

    setupLayout()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  private func setupLayout() {
    rootStack.axis = .vertical
    rootStack.alignment = .fill
    rootStack.spacing = 0
    rootStack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(rootStack)

    NSLayoutConstraint.activate([
      rootStack.topAnchor.constraint(equalTo: topAnchor),
      rootStack.leadingAnchor.constraint(equalTo: leadingAnchor),
      rootStack.trailingAnchor.constraint(equalTo: trailingAnchor),
      rootStack.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])

    // Row 1: Floating Liquid Glass Header Bar (56pt = 10pt top + 40pt pills + 6pt bottom)
    headerBar.translatesAutoresizingMaskIntoConstraints = false
    headerBar.heightAnchor.constraint(equalToConstant: Self.headerOnlyHeight).isActive = true

    headerRowStack.axis = .horizontal
    headerRowStack.alignment = .center
    headerRowStack.spacing = 8
    headerRowStack.translatesAutoresizingMaskIntoConstraints = false
    headerBar.addSubview(headerRowStack)

    NSLayoutConstraint.activate([
      headerRowStack.topAnchor.constraint(equalTo: headerBar.topAnchor, constant: 10),
      headerRowStack.leadingAnchor.constraint(equalTo: headerBar.leadingAnchor, constant: 12),
      headerRowStack.trailingAnchor.constraint(equalTo: headerBar.trailingAnchor, constant: -12),
      headerRowStack.heightAnchor.constraint(equalToConstant: 40),
    ])

    leadingContainer.translatesAutoresizingMaskIntoConstraints = false
    leadingContainer.setContentHuggingPriority(.defaultLow, for: .horizontal)
    leadingContainer.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

    leadingStack.axis = .horizontal
    leadingStack.alignment = .center
    leadingStack.spacing = 8
    leadingStack.translatesAutoresizingMaskIntoConstraints = false
    leadingContainer.addSubview(leadingStack)

    NSLayoutConstraint.activate([
      leadingStack.topAnchor.constraint(equalTo: leadingContainer.topAnchor),
      leadingStack.bottomAnchor.constraint(equalTo: leadingContainer.bottomAnchor),
      leadingStack.leadingAnchor.constraint(equalTo: leadingContainer.leadingAnchor),
      leadingStack.trailingAnchor.constraint(lessThanOrEqualTo: leadingContainer.trailingAnchor),
    ])

    // Back circular glass capsule (40x40)
    backCapsule.isHidden = true
    backCapsule.contentView.addSubview(backButton)
    NSLayoutConstraint.activate([
      backCapsule.widthAnchor.constraint(equalToConstant: 40),
      backCapsule.heightAnchor.constraint(equalToConstant: 40),
      backButton.centerXAnchor.constraint(equalTo: backCapsule.contentView.centerXAnchor),
      backButton.centerYAnchor.constraint(equalTo: backCapsule.contentView.centerYAnchor),
    ])
    backButton.addAction(
      UIAction { [weak self] _ in
        guard let self else { return }
        self.haptic.impactOccurred(intensity: 0.4)
        self.onEvent?(["kind": "back", "key": self.key])
      },
      for: .touchUpInside
    )
    leadingStack.addArrangedSubview(backCapsule)

    // Title identity glass capsule (40pt tall)
    titleCapsule.heightAnchor.constraint(equalToConstant: 40).isActive = true
    titleCapsule.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)

    titleButton.translatesAutoresizingMaskIntoConstraints = false
    titleButton.onTap = { [weak self] in
      guard let self, self.state?.titleInteractive == true else { return }
      self.haptic.impactOccurred(intensity: 0.4)
      self.onEvent?(["kind": "title", "key": self.key])
    }
    titleButton.onMenuSelect = { [weak self] id in
      guard let self else { return }
      self.haptic.impactOccurred(intensity: 0.4)
      self.onEvent?(["kind": "titleMenu", "key": self.key, "id": id])
    }

    titleStack.axis = .horizontal
    titleStack.alignment = .center
    titleStack.spacing = 7
    titleStack.translatesAutoresizingMaskIntoConstraints = false
    titleStack.isUserInteractionEnabled = false

    identityGlyphView.contentMode = .scaleAspectFit
    identityGlyphView.translatesAutoresizingMaskIntoConstraints = false
    identityGlyphView.widthAnchor.constraint(equalToConstant: 15).isActive = true
    identityGlyphView.heightAnchor.constraint(equalToConstant: 15).isActive = true

    titleLabel.font = .systemFont(ofSize: 15, weight: .semibold)
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)

    subtitleLabel.font = .systemFont(ofSize: 12, weight: .regular)
    subtitleLabel.lineBreakMode = .byTruncatingTail
    subtitleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    subtitleLabel.isHidden = true

    statusPill.isHidden = true
    statusPill.setContentCompressionResistancePriority(.required, for: .horizontal)

    titleStack.addArrangedSubview(identityGlyphView)
    titleStack.addArrangedSubview(identityAvatarView)
    titleStack.addArrangedSubview(titleLabel)
    titleStack.addArrangedSubview(subtitleLabel)
    titleStack.addArrangedSubview(statusPill)

    titleButton.addSubview(titleStack)
    titleCapsule.contentView.addSubview(titleButton)

    titleLeadingConstraint = titleStack.leadingAnchor.constraint(
      equalTo: titleButton.leadingAnchor,
      constant: 12
    )
    NSLayoutConstraint.activate([
      titleButton.topAnchor.constraint(equalTo: titleCapsule.contentView.topAnchor),
      titleButton.bottomAnchor.constraint(equalTo: titleCapsule.contentView.bottomAnchor),
      titleButton.leadingAnchor.constraint(equalTo: titleCapsule.contentView.leadingAnchor),
      titleButton.trailingAnchor.constraint(equalTo: titleCapsule.contentView.trailingAnchor),

      titleLeadingConstraint,
      titleStack.trailingAnchor.constraint(equalTo: titleButton.trailingAnchor, constant: -14),
      titleStack.centerYAnchor.constraint(equalTo: titleButton.centerYAnchor),
    ])
    leadingStack.addArrangedSubview(titleCapsule)

    // Wide-only member strip glass capsule (36pt tall)
    memberCapsule.isHidden = true
    memberCapsule.heightAnchor.constraint(equalToConstant: 36).isActive = true
    memberCapsule.setContentHuggingPriority(.required, for: .horizontal)
    memberCapsule.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

    memberClusterStack.axis = .horizontal
    memberClusterStack.alignment = .center
    memberClusterStack.spacing = 4
    memberClusterStack.translatesAutoresizingMaskIntoConstraints = false

    memberStripStack.axis = .horizontal
    memberStripStack.alignment = .center
    memberStripStack.spacing = -5
    memberStripStack.setContentHuggingPriority(.required, for: .horizontal)

    addMemberButton.isHidden = true
    addMemberButton.addAction(
      UIAction { [weak self] _ in
        guard let self else { return }
        self.haptic.impactOccurred(intensity: 0.4)
        let centerBottom = CGPoint(
          x: self.addMemberButton.bounds.midX,
          y: self.addMemberButton.bounds.maxY
        )
        let point = self.addMemberButton.convert(centerBottom, to: self.superview)
        self.onEvent?([
          "kind": "addMember",
          "key": self.key,
          "x": Double(point.x),
          "y": Double(point.y),
        ])
      },
      for: .touchUpInside
    )

    memberClusterStack.addArrangedSubview(memberStripStack)
    memberClusterStack.addArrangedSubview(addMemberButton)
    memberCapsule.contentView.addSubview(memberClusterStack)
    NSLayoutConstraint.activate([
      memberClusterStack.leadingAnchor.constraint(
        equalTo: memberCapsule.contentView.leadingAnchor,
        constant: 6
      ),
      memberClusterStack.trailingAnchor.constraint(
        equalTo: memberCapsule.contentView.trailingAnchor,
        constant: -6
      ),
      memberClusterStack.centerYAnchor.constraint(equalTo: memberCapsule.contentView.centerYAnchor),
    ])
    leadingStack.addArrangedSubview(memberCapsule)

    // Inline link action glass capsule (e.g. "View in channel")
    linkActionCapsule.isHidden = true
    linkActionCapsule.heightAnchor.constraint(equalToConstant: 36).isActive = true
    linkActionCapsule.setContentCompressionResistancePriority(.required, for: .horizontal)

    linkActionButton.translatesAutoresizingMaskIntoConstraints = false
    linkActionButton.titleLabel?.font = .systemFont(ofSize: 12.5, weight: .medium)
    linkActionButton.contentEdgeInsets = UIEdgeInsets(top: 0, left: 12, bottom: 0, right: 12)
    linkActionButton.addAction(
      UIAction { [weak self] _ in
        guard let self, let id = self.activeLinkActionId else { return }
        self.haptic.impactOccurred(intensity: 0.4)
        self.onEvent?(["kind": "linkAction", "key": self.key, "id": id])
      },
      for: .touchUpInside
    )
    linkActionCapsule.contentView.addSubview(linkActionButton)
    NSLayoutConstraint.activate([
      linkActionButton.topAnchor.constraint(equalTo: linkActionCapsule.contentView.topAnchor),
      linkActionButton.bottomAnchor.constraint(equalTo: linkActionCapsule.contentView.bottomAnchor),
      linkActionButton.leadingAnchor.constraint(equalTo: linkActionCapsule.contentView.leadingAnchor),
      linkActionButton.trailingAnchor.constraint(equalTo: linkActionCapsule.contentView.trailingAnchor),
    ])
    leadingStack.addArrangedSubview(linkActionCapsule)

    // Grouped trailing actions glass capsule (40pt tall)
    actionsCapsule.heightAnchor.constraint(equalToConstant: 40).isActive = true
    actionsCapsule.setContentHuggingPriority(.required, for: .horizontal)
    actionsCapsule.setContentCompressionResistancePriority(.required, for: .horizontal)

    trailingActionsStack.axis = .horizontal
    trailingActionsStack.alignment = .center
    trailingActionsStack.spacing = 1
    trailingActionsStack.translatesAutoresizingMaskIntoConstraints = false
    actionsCapsule.contentView.addSubview(trailingActionsStack)
    NSLayoutConstraint.activate([
      trailingActionsStack.leadingAnchor.constraint(
        equalTo: actionsCapsule.contentView.leadingAnchor,
        constant: 3
      ),
      trailingActionsStack.trailingAnchor.constraint(
        equalTo: actionsCapsule.contentView.trailingAnchor,
        constant: -3
      ),
      trailingActionsStack.centerYAnchor.constraint(equalTo: actionsCapsule.contentView.centerYAnchor),
    ])

    headerRowStack.addArrangedSubview(leadingContainer)
    headerRowStack.addArrangedSubview(actionsCapsule)

    // Row 2: Unified Liquid Glass View Tab Platter (44pt = 2pt top + 36pt platter + 6pt bottom)
    tabStripContainer.translatesAutoresizingMaskIntoConstraints = false
    tabStripContainer.heightAnchor.constraint(equalToConstant: Self.headerWithTabsHeight - Self.headerOnlyHeight).isActive = true
    tabStripContainer.isHidden = true

    tabScrollView.translatesAutoresizingMaskIntoConstraints = false
    tabScrollView.showsHorizontalScrollIndicator = false
    tabScrollView.showsVerticalScrollIndicator = false
    tabScrollView.alwaysBounceHorizontal = true
    tabScrollView.clipsToBounds = false
    tabScrollView.contentInset = UIEdgeInsets(top: 0, left: 12, bottom: 0, right: 12)

    tabRowStack.axis = .horizontal
    tabRowStack.alignment = .center
    tabRowStack.spacing = 8
    tabRowStack.translatesAutoresizingMaskIntoConstraints = false

    tabsPlatterCapsule.heightAnchor.constraint(equalToConstant: 36).isActive = true

    tabStack.axis = .horizontal
    tabStack.alignment = .fill
    tabStack.spacing = 2
    tabStack.translatesAutoresizingMaskIntoConstraints = false
    tabsPlatterCapsule.contentView.addSubview(tabSelectionLens)
    tabsPlatterCapsule.contentView.addSubview(tabStack)

    NSLayoutConstraint.activate([
      tabStack.topAnchor.constraint(equalTo: tabsPlatterCapsule.contentView.topAnchor, constant: 3),
      tabStack.bottomAnchor.constraint(
        equalTo: tabsPlatterCapsule.contentView.bottomAnchor,
        constant: -3
      ),
      tabStack.leadingAnchor.constraint(
        equalTo: tabsPlatterCapsule.contentView.leadingAnchor,
        constant: 3
      ),
      tabStack.trailingAnchor.constraint(
        equalTo: tabsPlatterCapsule.contentView.trailingAnchor,
        constant: -3
      ),
    ])

    tabAddCapsule.isHidden = true
    tabAddButton.showsMenuAsPrimaryAction = true
    tabAddCapsule.contentView.addSubview(tabAddButton)
    NSLayoutConstraint.activate([
      tabAddCapsule.widthAnchor.constraint(equalToConstant: 36),
      tabAddCapsule.heightAnchor.constraint(equalToConstant: 36),
      tabAddButton.centerXAnchor.constraint(equalTo: tabAddCapsule.contentView.centerXAnchor),
      tabAddButton.centerYAnchor.constraint(equalTo: tabAddCapsule.contentView.centerYAnchor),
    ])

    tabRowStack.addArrangedSubview(tabsPlatterCapsule)
    tabRowStack.addArrangedSubview(tabAddCapsule)

    tabScrollView.addSubview(tabRowStack)
    tabStripContainer.addSubview(tabScrollView)

    NSLayoutConstraint.activate([
      tabScrollView.topAnchor.constraint(equalTo: tabStripContainer.topAnchor),
      tabScrollView.leadingAnchor.constraint(equalTo: tabStripContainer.leadingAnchor),
      tabScrollView.trailingAnchor.constraint(equalTo: tabStripContainer.trailingAnchor),
      tabScrollView.bottomAnchor.constraint(equalTo: tabStripContainer.bottomAnchor),

      tabRowStack.leadingAnchor.constraint(equalTo: tabScrollView.contentLayoutGuide.leadingAnchor),
      tabRowStack.trailingAnchor.constraint(equalTo: tabScrollView.contentLayoutGuide.trailingAnchor),
      tabRowStack.topAnchor.constraint(equalTo: tabScrollView.contentLayoutGuide.topAnchor, constant: 2),
      tabRowStack.bottomAnchor.constraint(equalTo: tabScrollView.contentLayoutGuide.bottomAnchor, constant: -6),
      tabRowStack.heightAnchor.constraint(equalToConstant: 36),
    ])

    rootStack.addArrangedSubview(headerBar)
    rootStack.addArrangedSubview(tabStripContainer)
  }

  // MARK: - Mounting & Split Drag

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
    let width = widthAnchor.constraint(equalToConstant: 0)
    let height = heightAnchor.constraint(equalToConstant: Self.headerOnlyHeight)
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
    cancelFrameAnimation()
    dismissMemberPicker(animated: false)
    clearHostConstraints()
    removeFromSuperview()
    state = nil
    selectedTabId = nil
    tabSelectionLens.hide(animated: false)
  }

  private func cancelFrameAnimation() {
    guard let running = frameAnimator else { return }
    frameAnimationGeneration += 1
    frameAnimator = nil
    running.stopAnimation(true)
  }

  private func clearHostConstraints() {
    let active = [leadingConstraint, topConstraint, widthConstraint, heightConstraint].compactMap { $0 }
    NSLayoutConstraint.deactivate(active)
    leadingConstraint = nil
    topConstraint = nil
    widthConstraint = nil
    heightConstraint = nil
  }

  func beginLeadingEdgeDrag() {
    cancelFrameAnimation()
    dragBaseLeft = leadingConstraint?.constant
    dragBaseWidth = widthConstraint?.constant
  }

  func applyLeadingEdgeDrag(delta: CGFloat) {
    guard let baseLeft = dragBaseLeft, let baseWidth = dragBaseWidth else {
      return
    }
    leadingConstraint?.constant = baseLeft + delta
    widthConstraint?.constant = max(0, baseWidth - delta)
  }

  func endLeadingEdgeDrag() {
    dragBaseLeft = nil
    dragBaseWidth = nil
    if let frame = state?.frame {
      applyFrame(frame, animateHorizontalChange: false)
    }
  }

  func beginTrailingEdgeDrag() {
    cancelFrameAnimation()
    trailingDragBaseWidth = widthConstraint?.constant
  }

  func applyTrailingEdgeDrag(delta: CGFloat) {
    guard let baseWidth = trailingDragBaseWidth else {
      return
    }
    widthConstraint?.constant = max(0, baseWidth + delta)
  }

  func endTrailingEdgeDrag() {
    trailingDragBaseWidth = nil
    if let frame = state?.frame {
      applyFrame(frame, animateHorizontalChange: false)
    }
  }

  func animateSidePaneEntrance(slideWidth: CGFloat) {
    guard WideSplitMotion.animationsAllowed, slideWidth > 1, let host = superview,
      host.window != nil
    else {
      return
    }
    host.layoutIfNeeded()
    transform = CGAffineTransform(translationX: slideWidth, y: 0)
    let animator = WideSplitMotion.makeAnimator { [weak self] in
      self?.transform = .identity
    }
    animator.startAnimation()
  }

  func animateSidePaneExit(slideWidth: CGFloat, completion: @escaping () -> Void) {
    guard WideSplitMotion.animationsAllowed, slideWidth > 1, let host = superview,
      host.window != nil
    else {
      completion()
      return
    }
    isUserInteractionEnabled = false
    let animator = WideSplitMotion.makeAnimator { [weak self] in
      self?.transform = CGAffineTransform(translationX: slideWidth, y: 0)
    }
    animator.addCompletion { _ in
      completion()
    }
    animator.startAnimation()
  }

  func setBlocked(_ next: Bool) {
    blocked = next
    updateVisibility()
  }

  func setCutoutsActive(_ active: Bool) {
    cutoutsActive = active
    isUserInteractionEnabled = !active
  }

  // MARK: - Apply State

  func apply(_ next: ChannelHeaderState) {
    let previous = state
    let previousFrame = previous?.frame
    let wasVisible = (previous?.visible ?? false) && !isHidden
    state = next
    if !isDraggingSplit {
      applyFrame(
        next.frame,
        previousFrame: previousFrame,
        animateHorizontalChange: wasVisible && next.visible
      )
    }

    let paletteChanged = previous?.palette != next.palette

    let p = next.palette
    let bg = color(p.background, fallback: .systemBackground)
    let primary = color(p.textPrimary, fallback: .label)
    let secondary = color(p.textSecondary, fallback: .secondaryLabel)
    let muted = color(p.textMuted, fallback: .tertiaryLabel)
    let accent = color(p.accent, fallback: .systemBlue)
    let unread = color(p.unread, fallback: .systemRed)
    let badgeFill = color(p.badgeFill, fallback: .secondarySystemFill)
    let accentBadgeFill = color(p.accentBadgeFill, fallback: .tintColor.withAlphaComponent(0.14))

    washBaseColor = bg
    updateEdgeWash()

    let glassActiveFill = UIColor { traits in
      if traits.userInterfaceStyle == .dark {
        return UIColor.white.withAlphaComponent(0.16)
      }
      return UIColor.label.withAlphaComponent(0.09)
    }

    // Back circular glass capsule
    if let backLabel = next.backLabel {
      backCapsule.isHidden = false
      backButton.apply(
        icon: "chevron-left",
        label: backLabel,
        selected: false,
        dot: false,
        disabled: false,
        tint: primary,
        selectedTint: primary,
        selectedFill: glassActiveFill,
        dotColor: unread
      )
    } else {
      backCapsule.isHidden = true
    }

    // Identity + title inside glass capsule
    if next.identity.kind == "avatar" {
      identityGlyphView.isHidden = true
      identityAvatarView.isHidden = false
      identityAvatarView.apply(
        image: next.identity.image,
        initial: next.identity.initial ?? "",
        background: badgeFill,
        textColor: secondary
      )
      titleLeadingConstraint.constant = 8
    } else {
      identityAvatarView.isHidden = true
      let glyphName = next.identity.icon ?? ""
      identityGlyphView.isHidden = glyphName.isEmpty
      if !glyphName.isEmpty {
        identityGlyphView.image = BarGlyphs.image(glyphName, size: 15)
        identityGlyphView.tintColor = secondary
      }
      titleLeadingConstraint.constant = glyphName.isEmpty ? 14 : 12
    }

    titleLabel.text = next.title
    titleLabel.textColor = primary
    titleMenuItems = next.titleMenu ?? []
    let hasMenu = !titleMenuItems.isEmpty
    titleButton.interactiveTap = next.titleInteractive == true
    titleButton.menuItems = titleMenuItems
    titleButton.isUserInteractionEnabled = next.titleInteractive == true || hasMenu
    titleButton.accessibilityLabel = next.title
    titleButton.accessibilityTraits = next.titleInteractive == true ? .button : .header

    // Subtitle
    if let subtitle = next.subtitle, !subtitle.isEmpty {
      subtitleLabel.text = subtitle
      subtitleLabel.textColor = muted
      subtitleLabel.isHidden = false
    } else {
      subtitleLabel.isHidden = true
    }

    // Status pill
    if let pill = next.statusPill {
      statusPill.text = pill.label.uppercased()
      if pill.tone == "accent" {
        statusPill.backgroundColor = accentBadgeFill
        statusPill.textColor = accent
      } else {
        statusPill.backgroundColor = badgeFill
        statusPill.textColor = muted
      }
      statusPill.isHidden = false
    } else {
      statusPill.isHidden = true
    }

    // Member strip (skip subview teardown/rebuild on geometry-only syncs)
    if previous == nil || paletteChanged || previous?.members != next.members
      || previous?.memberOverflowCount != next.memberOverflowCount
      || previous?.memberOverflowLabel != next.memberOverflowLabel
    {
      applyMembers(
        next.members ?? [],
        overflowCount: next.memberOverflowCount ?? 0,
        overflowLabel: next.memberOverflowLabel,
        ringColor: bg,
        badgeFill: badgeFill,
        textColor: secondary
      )
    }

    // Add member button (lives inside memberCapsule on wide splits)
    hasAddMember = next.addMemberLabel != nil
    if let addLabel = next.addMemberLabel {
      addMemberButton.isHidden = false
      addMemberButton.apply(
        icon: "plus",
        label: addLabel,
        selected: false,
        dot: false,
        disabled: false,
        tint: secondary,
        selectedTint: primary,
        selectedFill: glassActiveFill,
        dotColor: unread
      )
    } else {
      addMemberButton.isHidden = true
    }

    // Link action glass pill
    if let link = next.linkAction {
      activeLinkActionId = link.id
      linkActionButton.setTitle(link.label, for: .normal)
      linkActionButton.setTitleColor(accent, for: .normal)
      linkActionCapsule.isHidden = false
    } else {
      activeLinkActionId = nil
      linkActionCapsule.isHidden = true
    }

    // Trailing actions capsule
    actionsCapsule.isHidden = next.actions.isEmpty
    if previous == nil || paletteChanged || previous?.actions != next.actions {
      applyActions(
        next.actions,
        tint: primary.withAlphaComponent(0.82),
        selectedTint: primary,
        selectedFill: glassActiveFill,
        dotColor: unread
      )
    }

    // Unified Liquid Glass View Tab Platter
    let tabs = next.tabs ?? []
    if !tabs.isEmpty {
      tabStripContainer.isHidden = false
      if previous == nil || paletteChanged || previous?.tabs != next.tabs
        || previous?.addTabs != next.addTabs
      {
        applyTabs(
          tabs,
          addTabs: next.addTabs,
          primary: primary,
          secondary: secondary,
          selectedFill: glassActiveFill,
          unread: unread
        )
      }
    } else {
      tabStripContainer.isHidden = true
    }

    updateVisibility()
    updateResponsiveChrome()
    syncMemberPicker(next.addMemberPicker)
  }

  var isMemberPickerPresented: Bool {
    memberPickerController?.presentingViewController != nil
  }

  private func syncMemberPicker(_ picker: ChannelHeaderMemberPickerState?) {
    guard let picker, !isHidden, !blocked else {
      dismissMemberPicker(animated: true)
      return
    }
    if let existing = memberPickerController, existing.presentingViewController != nil {
      if let host = presenter {
        existing.overrideUserInterfaceStyle = host.traitCollection.userInterfaceStyle
      }
      existing.apply(picker)
      return
    }
    guard let host = presenter, host.view.window != nil, host.presentedViewController == nil else {
      return
    }
    let controller = ChannelHeaderMemberPickerController(headerKey: key, state: picker)
    controller.overrideUserInterfaceStyle = host.traitCollection.userInterfaceStyle
    controller.onPick = { [weak self] memberKind, id in
      guard let self else { return }
      self.onEvent?([
        "kind": "pickMember",
        "key": self.key,
        "memberKind": memberKind,
        "id": id,
      ])
    }
    controller.onDismiss = { [weak self] in
      guard let self else { return }
      self.memberPickerController = nil
      self.onEvent?([
        "kind": "dismissMemberPicker",
        "key": self.key,
      ])
    }
    if let popover = controller.popoverPresentationController {
      let anchor: UIView = (!memberCapsule.isHidden && !addMemberButton.isHidden)
        ? addMemberButton
        : titleCapsule
      popover.sourceView = anchor
      popover.sourceRect = anchor.bounds
      popover.permittedArrowDirections = [.up, .down]
      popover.delegate = controller
    }
    memberPickerController = controller
    host.present(controller, animated: true)
  }

  private func dismissMemberPicker(animated: Bool) {
    guard let existing = memberPickerController else { return }
    memberPickerController = nil
    existing.dismissProgrammatically(animated: animated)
  }

  private func updateEdgeWash() {
    let resolved = washBaseColor.resolvedColor(with: traitCollection)
    edgeWashLayer.colors = [
      resolved.withAlphaComponent(0.92).cgColor,
      resolved.withAlphaComponent(0.66).cgColor,
      resolved.withAlphaComponent(0.0).cgColor,
    ]
  }

  override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    if traitCollection.hasDifferentColorAppearance(comparedTo: previousTraitCollection) {
      updateEdgeWash()
    }
  }

  private func applyFrame(
    _ frame: ChannelHeaderFrame,
    previousFrame: ChannelHeaderFrame? = nil,
    animateHorizontalChange: Bool = false
  ) {
    let host = superview
    let hostWidth = host?.bounds.width ?? 0
    let sameHostWidth = hostWidth > 0 && abs(hostWidth - lastHostBoundsWidth) < 0.5
    defer {
      if hostWidth > 0 {
        lastHostBoundsWidth = hostWidth
      }
    }

    let expectedHeight: CGFloat =
      (state?.tabs?.isEmpty == false) ? Self.headerWithTabsHeight : Self.headerOnlyHeight
    let targetHeight = max(expectedHeight, CGFloat(frame.height))

    if let oldFrame = previousFrame,
      animateHorizontalChange,
      !isDraggingSplit,
      sameHostWidth,
      host?.window != nil,
      WideSplitMotion.animationsAllowed,
      abs(frame.top - oldFrame.top) < 1,
      abs(frame.height - oldFrame.height) < 1,
      abs(frame.width - oldFrame.width) >= 24 || abs(frame.left - oldFrame.left) >= 24
    {
      cancelFrameAnimation()
      frameAnimationGeneration += 1
      let generation = frameAnimationGeneration
      host?.layoutIfNeeded()
      let animator = WideSplitMotion.makeAnimator { [weak self, weak host] in
        guard let self, self.frameAnimationGeneration == generation, !self.isDraggingSplit else {
          return
        }
        self.leadingConstraint?.constant = CGFloat(frame.left)
        self.topConstraint?.constant = CGFloat(frame.top)
        self.widthConstraint?.constant = max(0, CGFloat(frame.width))
        self.heightConstraint?.constant = targetHeight
        host?.layoutIfNeeded()
      }
      animator.addCompletion { [weak self] _ in
        guard let self, self.frameAnimationGeneration == generation else { return }
        self.frameAnimator = nil
      }
      frameAnimator = animator
      animator.startAnimation()
      return
    }

    leadingConstraint?.constant = CGFloat(frame.left)
    topConstraint?.constant = CGFloat(frame.top)
    widthConstraint?.constant = max(0, CGFloat(frame.width))
    heightConstraint?.constant = targetHeight
  }

  private func updateVisibility() {
    let shown = (state?.visible ?? false) && !blocked && (state?.frame.width ?? 0) > 0
    isHidden = !shown
    if isHidden {
      dismissMemberPicker(animated: false)
    }
  }

  private func updateResponsiveChrome() {
    let effectiveWidth = bounds.width > 0 ? bounds.width : CGFloat(state?.frame.width ?? 0)
    // Hide the member glass capsule on narrow multi-pane splits (e.g. 3-column Duo)
    // so the title glass capsule stays readable without crowding.
    let showMembers = (hasMemberChips || hasAddMember) && effectiveWidth >= Self.minWidthForMembers
    memberCapsule.isHidden = !showMembers
    trailingActionsStack.spacing = effectiveWidth < 360 ? 0 : 1
  }

  private func applyMembers(
    _ members: [ChannelHeaderMemberState],
    overflowCount: Int,
    overflowLabel: String?,
    ringColor: UIColor,
    badgeFill: UIColor,
    textColor: UIColor
  ) {
    for subview in memberStripStack.arrangedSubviews {
      memberStripStack.removeArrangedSubview(subview)
      subview.removeFromSuperview()
    }
    hasMemberChips = !members.isEmpty || overflowCount > 0
    memberStripStack.isHidden = !hasMemberChips
    guard hasMemberChips else {
      return
    }

    for member in members.prefix(6) {
      let chip = ChannelHeaderMemberButton(size: 24)
      let statusColor = member.statusColor.flatMap { css -> UIColor? in
        let c = StreamColor.css(css, fallback: .clear)
        return c.a > 0 ? c.uiColor : nil
      }
      chip.apply(
        image: member.avatar,
        initial: member.initial,
        label: member.label,
        statusColor: statusColor,
        ringColor: ringColor,
        badgeFill: badgeFill,
        textColor: textColor
      )
      chip.addAction(
        UIAction { [weak self] _ in
          guard let self else { return }
          self.haptic.impactOccurred(intensity: 0.4)
          self.onEvent?([
            "kind": "member",
            "key": self.key,
            "memberKind": member.kind,
            "id": member.id,
          ])
        },
        for: .touchUpInside
      )
      memberStripStack.addArrangedSubview(chip)
    }

    if overflowCount > 0 {
      let overflow = UIButton(type: .system)
      overflow.translatesAutoresizingMaskIntoConstraints = false
      overflow.setTitle("+\(overflowCount)", for: .normal)
      overflow.setTitleColor(textColor, for: .normal)
      overflow.titleLabel?.font = .monospacedDigitSystemFont(ofSize: 10, weight: .semibold)
      overflow.backgroundColor = badgeFill
      overflow.layer.cornerRadius = 11
      overflow.contentEdgeInsets = UIEdgeInsets(top: 0, left: 6, bottom: 0, right: 6)
      overflow.heightAnchor.constraint(equalToConstant: 22).isActive = true
      overflow.accessibilityLabel = overflowLabel ?? "+\(overflowCount)"
      overflow.addAction(
        UIAction { [weak self] _ in
          guard let self else { return }
          self.haptic.impactOccurred(intensity: 0.4)
          self.onEvent?(["kind": "memberOverflow", "key": self.key])
        },
        for: .touchUpInside
      )
      memberStripStack.addArrangedSubview(overflow)
    }
  }

  private func applyActions(
    _ actions: [ChannelHeaderActionState],
    tint: UIColor,
    selectedTint: UIColor,
    selectedFill: UIColor,
    dotColor: UIColor
  ) {
    let ids = actions.map(\.id)
    if ids != orderedActionIds {
      for subview in trailingActionsStack.arrangedSubviews {
        trailingActionsStack.removeArrangedSubview(subview)
        subview.removeFromSuperview()
      }
      for action in actions {
        let button = actionButtonsById[action.id] ?? makeActionButton(id: action.id)
        actionButtonsById[action.id] = button
        trailingActionsStack.addArrangedSubview(button)
      }
      orderedActionIds = ids
      let keep = Set(ids)
      for (id, button) in actionButtonsById where !keep.contains(id) {
        button.removeFromSuperview()
        actionButtonsById[id] = nil
      }
    }

    for action in actions {
      actionButtonsById[action.id]?.apply(
        icon: action.icon,
        label: action.label,
        selected: action.selected == true,
        dot: action.dot == true,
        disabled: action.disabled == true,
        tint: tint,
        selectedTint: selectedTint,
        selectedFill: selectedFill,
        dotColor: dotColor
      )
    }
  }

  private func makeActionButton(id: String) -> ChannelHeaderIconButton {
    let button = ChannelHeaderIconButton(size: 34, iconSize: 16)
    button.addAction(
      UIAction { [weak self] _ in
        guard let self else { return }
        self.haptic.impactOccurred(intensity: 0.4)
        self.onEvent?(["kind": "action", "key": self.key, "id": id])
      },
      for: .touchUpInside
    )
    return button
  }

  private func applyTabs(
    _ tabs: [ChannelHeaderTabState],
    addTabs: ChannelHeaderAddTabMenuState?,
    primary: UIColor,
    secondary: UIColor,
    selectedFill: UIColor,
    unread: UIColor
  ) {
    let ids = tabs.map(\.id)
    let tabOrderChanged = ids != orderedTabIds
    let hadTabsBefore = !orderedTabIds.isEmpty
    if tabOrderChanged {
      for subview in tabStack.arrangedSubviews {
        tabStack.removeArrangedSubview(subview)
        subview.removeFromSuperview()
      }
      for tab in tabs {
        let button = tabButtonsById[tab.id] ?? makeTabButton(id: tab.id)
        tabButtonsById[tab.id] = button
        tabStack.addArrangedSubview(button)
      }
      orderedTabIds = ids
      let keep = Set(ids)
      for (id, button) in tabButtonsById where !keep.contains(id) {
        button.removeFromSuperview()
        tabButtonsById[id] = nil
      }
    }

    lastTabColors = (primary: primary, secondary: secondary)
    let nextSelectedId = tabs.first(where: { $0.selected })?.id
    let selectionChanged = nextSelectedId != selectedTabId
    selectedTabId = nextSelectedId

    for tab in tabs {
      tabButtonsById[tab.id]?.apply(
        tab: tab,
        primary: primary,
        secondary: secondary,
        unread: unread
      )
    }

    tabsPlatterCapsule.layoutIfNeeded()
    updateTabSelectionLens(animated: hadTabsBefore && !tabOrderChanged && selectionChanged)

    if let addTabs, !addTabs.items.isEmpty {
      tabAddCapsule.isHidden = false
      tabAddButton.apply(
        icon: "plus",
        label: addTabs.label,
        selected: false,
        dot: false,
        disabled: false,
        tint: secondary,
        selectedTint: primary,
        selectedFill: selectedFill,
        dotColor: unread
      )
      tabAddButton.menu = UIMenu(
        children: addTabs.items.map { item in
          UIAction(
            title: item.label,
            image: BarGlyphs.image(item.icon, size: 16)
          ) { [weak self] _ in
            guard let self else { return }
            self.haptic.impactOccurred(intensity: 0.4)
            self.onEvent?(["kind": "addTab", "key": self.key, "id": item.id])
          }
        }
      )
    } else {
      tabAddCapsule.isHidden = true
      tabAddButton.menu = nil
    }
  }

  private func makeTabButton(id: String) -> ChannelHeaderTabButton {
    let button = ChannelHeaderTabButton()
    button.onSelect = { [weak self] in
      guard let self else { return }
      self.haptic.impactOccurred(intensity: 0.35)
      if self.selectedTabId != id {
        self.selectedTabId = id
        if let colors = self.lastTabColors {
          for (tabId, tabButton) in self.tabButtonsById {
            tabButton.setSelectedVisual(
              tabId == id,
              primary: colors.primary,
              secondary: colors.secondary,
              animated: true
            )
          }
        }
        self.tabsPlatterCapsule.layoutIfNeeded()
        self.updateTabSelectionLens(animated: true)
      }
      self.onEvent?(["kind": "tab", "key": self.key, "id": id])
    }
    button.onClose = { [weak self] in
      guard let self else { return }
      self.haptic.impactOccurred(intensity: 0.4)
      self.onEvent?(["kind": "closeTab", "key": self.key, "id": id])
    }
    return button
  }

  private func tabFrameInPlatter(for id: String) -> CGRect? {
    guard let button = tabButtonsById[id], button.superview != nil else {
      return nil
    }
    let rect = button.convert(button.bounds, to: tabsPlatterCapsule.contentView)
    guard rect.width > 0, rect.height > 0 else {
      return nil
    }
    return rect
  }

  private func updateTabSelectionLens(animated: Bool) {
    guard let id = selectedTabId, let targetFrame = tabFrameInPlatter(for: id) else {
      if selectedTabId == nil {
        tabSelectionLens.hide(animated: animated)
      }
      return
    }
    tabSelectionLens.move(to: targetFrame, animated: animated)
    if let button = tabButtonsById[id] {
      let visibleFrame = button.convert(button.bounds, to: tabScrollView).insetBy(dx: -16, dy: 0)
      tabScrollView.scrollRectToVisible(visibleFrame, animated: animated)
    }
  }

  private func syncTabSelectionLensLayout() {
    guard !tabStripContainer.isHidden, let id = selectedTabId,
      let targetFrame = tabFrameInPlatter(for: id)
    else {
      return
    }
    if tabSelectionLens.isHidden {
      tabSelectionLens.move(to: targetFrame, animated: false)
    } else {
      tabSelectionLens.syncFrameIfIdle(targetFrame)
    }
  }

  private func color(_ css: String, fallback: UIColor) -> UIColor {
    let parsed = StreamColor.css(css, fallback: .clear)
    return parsed.a > 0 ? parsed.uiColor : fallback
  }
}

// MARK: - Subviews

@MainActor
private final class ChannelHeaderTitleControl: UIControl {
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
private final class ChannelHeaderPillLabel: UILabel {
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
final class ChannelHeaderAvatarView: UIView {
  private let imageView = UIImageView()
  private let initialLabel = UILabel()
  private var loadedURL: String?

  init(size: CGFloat) {
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    layer.cornerRadius = size / 2
    clipsToBounds = true

    imageView.contentMode = .scaleAspectFill
    imageView.translatesAutoresizingMaskIntoConstraints = false
    imageView.isHidden = true

    initialLabel.font = .systemFont(ofSize: round(size * 0.44), weight: .semibold)
    initialLabel.textAlignment = .center
    initialLabel.translatesAutoresizingMaskIntoConstraints = false

    addSubview(initialLabel)
    addSubview(imageView)

    NSLayoutConstraint.activate([
      widthAnchor.constraint(equalToConstant: size),
      heightAnchor.constraint(equalToConstant: size),
      imageView.topAnchor.constraint(equalTo: topAnchor),
      imageView.bottomAnchor.constraint(equalTo: bottomAnchor),
      imageView.leadingAnchor.constraint(equalTo: leadingAnchor),
      imageView.trailingAnchor.constraint(equalTo: trailingAnchor),
      initialLabel.centerXAnchor.constraint(equalTo: centerXAnchor),
      initialLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  func apply(image url: String?, initial: String, background: UIColor, textColor: UIColor) {
    backgroundColor = background
    initialLabel.text = initial
    initialLabel.textColor = textColor

    guard let url, !url.isEmpty else {
      loadedURL = nil
      imageView.image = nil
      imageView.isHidden = true
      initialLabel.isHidden = false
      return
    }
    if loadedURL == url, imageView.image != nil {
      imageView.isHidden = false
      initialLabel.isHidden = true
      return
    }
    loadedURL = url
    if let cached = SilverhandMediaCache.shared.cachedImage(for: url) {
      imageView.image = cached
      imageView.isHidden = false
      initialLabel.isHidden = true
      return
    }
    imageView.isHidden = true
    initialLabel.isHidden = false
    Task { @MainActor [weak self] in
      guard let self else { return }
      let loaded = await SilverhandMediaCache.shared.loadImage(path: url)
      guard self.loadedURL == url, let loaded else { return }
      self.imageView.image = loaded
      self.imageView.isHidden = false
      self.initialLabel.isHidden = true
    }
  }
}

@MainActor
private final class ChannelHeaderMemberButton: UIButton {
  private let avatarView: ChannelHeaderAvatarView
  private let statusDot = UIView()

  init(size: CGFloat) {
    self.avatarView = ChannelHeaderAvatarView(size: size)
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
private final class ChannelHeaderIconButton: UIButton {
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
private final class ChannelHeaderTabButton: UIControl {
  var onSelect: (() -> Void)?
  var onClose: (() -> Void)?

  private let contentStack = UIStackView()
  private let iconView = UIImageView()
  private let titleLabel = UILabel()
  private let dotView = UIView()
  private let closeButton = UIButton(type: .system)
  private var removeLabel: String?

  override init(frame: CGRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    layer.cornerRadius = 15
    layer.cornerCurve = .continuous

    contentStack.axis = .horizontal
    contentStack.alignment = .center
    contentStack.spacing = 5
    contentStack.translatesAutoresizingMaskIntoConstraints = false

    iconView.contentMode = .scaleAspectFit
    iconView.translatesAutoresizingMaskIntoConstraints = false
    iconView.isUserInteractionEnabled = false
    iconView.widthAnchor.constraint(equalToConstant: 14).isActive = true
    iconView.heightAnchor.constraint(equalToConstant: 14).isActive = true

    titleLabel.font = .systemFont(ofSize: 13, weight: .medium)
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

    addSubview(contentStack)

    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 30),
      contentStack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 11),
      contentStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -11),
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
      alpha = isHighlighted ? 0.65 : 1
    }
  }

  func apply(
    tab: ChannelHeaderTabState,
    primary: UIColor,
    secondary: UIColor,
    unread: UIColor
  ) {
    accessibilityLabel = tab.label
    accessibilityTraits = tab.selected ? [.button, .selected] : [.button]
    backgroundColor = .clear
    iconView.image = BarGlyphs.image(tab.icon, size: 14)
    iconView.tintColor = tab.selected ? primary : secondary
    titleLabel.text = tab.label
    titleLabel.textColor = tab.selected ? primary : secondary
    titleLabel.font = .systemFont(ofSize: 13, weight: tab.selected ? .semibold : .medium)
    dotView.backgroundColor = unread
    dotView.isHidden = tab.dot != true
    removeLabel = tab.removeLabel

    let hasClose = tab.inlineCloseLabel != nil
    closeButton.isHidden = !hasClose
    if let inlineClose = tab.inlineCloseLabel {
      closeButton.setImage(BarGlyphs.image("close", size: 11), for: .normal)
      closeButton.tintColor = secondary
      closeButton.accessibilityLabel = inlineClose
    }
  }

  func setSelectedVisual(
    _ selected: Bool,
    primary: UIColor,
    secondary: UIColor,
    animated: Bool
  ) {
    accessibilityTraits = selected ? [.button, .selected] : [.button]
    let update = {
      self.iconView.tintColor = selected ? primary : secondary
      self.titleLabel.textColor = selected ? primary : secondary
      self.titleLabel.font = .systemFont(ofSize: 13, weight: selected ? .semibold : .medium)
    }
    if animated && UIView.areAnimationsEnabled && !UIAccessibility.isReduceMotionEnabled {
      UIView.transition(
        with: self,
        duration: 0.18,
        options: [.transitionCrossDissolve, .allowUserInteraction],
        animations: update
      )
    } else {
      update()
    }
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
