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
  let statusPill: ChannelHeaderStatusPill?
  let linkAction: ChannelHeaderLinkAction?
  let members: [ChannelHeaderMemberState]?
  let memberOverflowCount: Int?
  let memberOverflowLabel: String?
  let addMemberLabel: String?
  let actions: [ChannelHeaderActionState]
  let tabs: [ChannelHeaderTabState]?
  let addTabs: ChannelHeaderAddTabMenuState?
  let palette: ChannelHeaderPaletteState
}

/// Native wide-layout channel / thread pane top chrome (48pt header bar + optional
/// 38pt horizontal view tab strip) for iPad and unfolded iPhone Duo.
@MainActor
final class ChannelHeaderView: UIView {
  let key: String
  var onEvent: (([String: Any]) -> Void)?

  private static let minWidthForMembers: CGFloat = 440

  private(set) var state: ChannelHeaderState?
  private var blocked = false
  private var cutoutsActive = false
  private var hasMemberChips = false

  private var leadingConstraint: NSLayoutConstraint?
  private var topConstraint: NSLayoutConstraint?
  private var widthConstraint: NSLayoutConstraint?
  private var heightConstraint: NSLayoutConstraint?
  private var dragBaseLeft: CGFloat?
  private var dragBaseWidth: CGFloat?

  private let rootStack = UIStackView()
  private let headerBar = UIView()
  private let headerBottomHairline = UIView()
  private let leadingStack = UIStackView()
  private let backButton = ChannelHeaderIconButton(size: 28, iconSize: 15)
  private let titleButton = UIButton(type: .system)
  private let titleStack = UIStackView()
  private let identityGlyphView = UIImageView()
  private let identityAvatarView = ChannelHeaderAvatarView(size: 24)
  private let titleLabel = UILabel()
  private let subtitleLabel = UILabel()
  private let statusPill = ChannelHeaderPillLabel()
  private let memberStripStack = UIStackView()
  private let addMemberButton = ChannelHeaderIconButton(size: 24, iconSize: 13)
  private let linkActionButton = UIButton(type: .system)
  private let trailingActionsStack = UIStackView()

  private let tabStripContainer = UIView()
  private let tabScrollView = UIScrollView()
  private let tabStack = UIStackView()
  private let tabAddButton = ChannelHeaderIconButton(size: 26, iconSize: 13)
  private let tabBottomHairline = UIView()

  private var actionButtonsById: [String: ChannelHeaderIconButton] = [:]
  private var orderedActionIds: [String] = []
  private var tabButtonsById: [String: ChannelHeaderTabButton] = [:]
  private var orderedTabIds: [String] = []
  private var activeLinkActionId: String?
  private let haptic = UIImpactFeedbackGenerator(style: .light)

  var currentFrameLeft: CGFloat? {
    leadingConstraint?.constant
  }

  var isMemberStripVisible: Bool {
    !memberStripStack.isHidden
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    updateResponsiveChrome()
  }

  init(key: String) {
    self.key = key
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    clipsToBounds = true
    layer.cornerCurve = .continuous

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

    // Header row (48pt)
    headerBar.translatesAutoresizingMaskIntoConstraints = false
    headerBar.heightAnchor.constraint(equalToConstant: 48).isActive = true

    leadingStack.axis = .horizontal
    leadingStack.alignment = .center
    leadingStack.spacing = 8
    leadingStack.translatesAutoresizingMaskIntoConstraints = false

    trailingActionsStack.axis = .horizontal
    trailingActionsStack.alignment = .center
    trailingActionsStack.spacing = 4
    trailingActionsStack.translatesAutoresizingMaskIntoConstraints = false
    trailingActionsStack.setContentHuggingPriority(.required, for: .horizontal)
    trailingActionsStack.setContentCompressionResistancePriority(.required, for: .horizontal)

    headerBottomHairline.translatesAutoresizingMaskIntoConstraints = false

    headerBar.addSubview(leadingStack)
    headerBar.addSubview(trailingActionsStack)
    headerBar.addSubview(headerBottomHairline)

    NSLayoutConstraint.activate([
      leadingStack.leadingAnchor.constraint(equalTo: headerBar.leadingAnchor, constant: 16),
      leadingStack.centerYAnchor.constraint(equalTo: headerBar.centerYAnchor),
      leadingStack.trailingAnchor.constraint(
        lessThanOrEqualTo: trailingActionsStack.leadingAnchor,
        constant: -10
      ),
      trailingActionsStack.trailingAnchor.constraint(equalTo: headerBar.trailingAnchor, constant: -12),
      trailingActionsStack.centerYAnchor.constraint(equalTo: headerBar.centerYAnchor),
      headerBottomHairline.leadingAnchor.constraint(equalTo: headerBar.leadingAnchor),
      headerBottomHairline.trailingAnchor.constraint(equalTo: headerBar.trailingAnchor),
      headerBottomHairline.bottomAnchor.constraint(equalTo: headerBar.bottomAnchor),
      headerBottomHairline.heightAnchor.constraint(equalToConstant: 1.0 / UIScreen.main.scale),
    ])

    // Back button
    backButton.isHidden = true
    backButton.addAction(
      UIAction { [weak self] _ in
        guard let self else { return }
        self.haptic.impactOccurred(intensity: 0.4)
        self.onEvent?(["kind": "back", "key": self.key])
      },
      for: .touchUpInside
    )
    leadingStack.addArrangedSubview(backButton)

    // Title cluster
    titleButton.translatesAutoresizingMaskIntoConstraints = false
    titleButton.addAction(
      UIAction { [weak self] _ in
        guard let self, self.state?.titleInteractive == true else { return }
        self.haptic.impactOccurred(intensity: 0.4)
        self.onEvent?(["kind": "title", "key": self.key])
      },
      for: .touchUpInside
    )

    titleStack.axis = .horizontal
    titleStack.alignment = .center
    titleStack.spacing = 7
    titleStack.translatesAutoresizingMaskIntoConstraints = false
    titleStack.isUserInteractionEnabled = false

    identityGlyphView.contentMode = .scaleAspectFit
    identityGlyphView.translatesAutoresizingMaskIntoConstraints = false
    identityGlyphView.widthAnchor.constraint(equalToConstant: 16).isActive = true
    identityGlyphView.heightAnchor.constraint(equalToConstant: 16).isActive = true

    titleLabel.font = .systemFont(ofSize: 16, weight: .semibold)
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)

    titleStack.addArrangedSubview(identityGlyphView)
    titleStack.addArrangedSubview(identityAvatarView)
    titleStack.addArrangedSubview(titleLabel)
    titleButton.addSubview(titleStack)
    NSLayoutConstraint.activate([
      titleStack.topAnchor.constraint(equalTo: titleButton.topAnchor, constant: 4),
      titleStack.bottomAnchor.constraint(equalTo: titleButton.bottomAnchor, constant: -4),
      titleStack.leadingAnchor.constraint(equalTo: titleButton.leadingAnchor),
      titleStack.trailingAnchor.constraint(equalTo: titleButton.trailingAnchor),
    ])
    leadingStack.addArrangedSubview(titleButton)

    // Subtitle
    subtitleLabel.font = .systemFont(ofSize: 12, weight: .regular)
    subtitleLabel.lineBreakMode = .byTruncatingTail
    subtitleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    subtitleLabel.isHidden = true
    leadingStack.addArrangedSubview(subtitleLabel)

    // Status pill
    statusPill.isHidden = true
    statusPill.setContentCompressionResistancePriority(.required, for: .horizontal)
    leadingStack.addArrangedSubview(statusPill)

    // Member strip
    memberStripStack.axis = .horizontal
    memberStripStack.alignment = .center
    memberStripStack.spacing = 4
    memberStripStack.setContentHuggingPriority(.required, for: .horizontal)
    memberStripStack.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    memberStripStack.isHidden = true
    leadingStack.addArrangedSubview(memberStripStack)

    // Add member button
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
    leadingStack.addArrangedSubview(addMemberButton)

    // Inline link action (e.g. "View in channel")
    linkActionButton.titleLabel?.font = .systemFont(ofSize: 12, weight: .medium)
    linkActionButton.setContentCompressionResistancePriority(.required, for: .horizontal)
    linkActionButton.isHidden = true
    linkActionButton.addAction(
      UIAction { [weak self] _ in
        guard let self, let id = self.activeLinkActionId else { return }
        self.haptic.impactOccurred(intensity: 0.4)
        self.onEvent?(["kind": "linkAction", "key": self.key, "id": id])
      },
      for: .touchUpInside
    )
    leadingStack.addArrangedSubview(linkActionButton)

    // View tab strip row (38pt)
    tabStripContainer.translatesAutoresizingMaskIntoConstraints = false
    tabStripContainer.heightAnchor.constraint(equalToConstant: 38).isActive = true
    tabStripContainer.isHidden = true

    tabScrollView.translatesAutoresizingMaskIntoConstraints = false
    tabScrollView.showsHorizontalScrollIndicator = false
    tabScrollView.showsVerticalScrollIndicator = false
    tabScrollView.alwaysBounceHorizontal = true
    tabScrollView.contentInset = UIEdgeInsets(top: 0, left: 10, bottom: 0, right: 10)

    tabStack.axis = .horizontal
    tabStack.alignment = .fill
    tabStack.spacing = 2
    tabStack.translatesAutoresizingMaskIntoConstraints = false

    tabAddButton.showsMenuAsPrimaryAction = true
    tabAddButton.isHidden = true

    tabBottomHairline.translatesAutoresizingMaskIntoConstraints = false

    tabScrollView.addSubview(tabStack)
    tabStripContainer.addSubview(tabScrollView)
    tabStripContainer.addSubview(tabBottomHairline)

    NSLayoutConstraint.activate([
      tabScrollView.topAnchor.constraint(equalTo: tabStripContainer.topAnchor),
      tabScrollView.leadingAnchor.constraint(equalTo: tabStripContainer.leadingAnchor),
      tabScrollView.trailingAnchor.constraint(equalTo: tabStripContainer.trailingAnchor),
      tabScrollView.bottomAnchor.constraint(equalTo: tabStripContainer.bottomAnchor),

      tabStack.topAnchor.constraint(equalTo: tabScrollView.contentLayoutGuide.topAnchor),
      tabStack.leadingAnchor.constraint(equalTo: tabScrollView.contentLayoutGuide.leadingAnchor),
      tabStack.trailingAnchor.constraint(equalTo: tabScrollView.contentLayoutGuide.trailingAnchor),
      tabStack.bottomAnchor.constraint(equalTo: tabScrollView.contentLayoutGuide.bottomAnchor),
      tabStack.heightAnchor.constraint(equalTo: tabScrollView.frameLayoutGuide.heightAnchor),

      tabBottomHairline.leadingAnchor.constraint(equalTo: tabStripContainer.leadingAnchor),
      tabBottomHairline.trailingAnchor.constraint(equalTo: tabStripContainer.trailingAnchor),
      tabBottomHairline.bottomAnchor.constraint(equalTo: tabStripContainer.bottomAnchor),
      tabBottomHairline.heightAnchor.constraint(equalToConstant: 1.0 / UIScreen.main.scale),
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
    let height = heightAnchor.constraint(equalToConstant: 48)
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

  func beginLeadingEdgeDrag() {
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
    state = next
    if dragBaseLeft == nil {
      applyFrame(next.frame)
    }

    let p = next.palette
    let bg = color(p.background, fallback: .systemBackground)
    let border = color(p.border, fallback: .separator)
    let primary = color(p.textPrimary, fallback: .label)
    let secondary = color(p.textSecondary, fallback: .secondaryLabel)
    let muted = color(p.textMuted, fallback: .tertiaryLabel)
    let accent = color(p.accent, fallback: .systemBlue)
    let unread = color(p.unread, fallback: .systemRed)
    let hoverFill = color(p.hoverFill, fallback: .secondarySystemFill)
    let badgeFill = color(p.badgeFill, fallback: .secondarySystemFill)
    let accentBadgeFill = color(p.accentBadgeFill, fallback: .tintColor.withAlphaComponent(0.14))

    backgroundColor = bg
    let maxRadius = CGFloat(max(p.topLeadingRadius, p.topTrailingRadius))
    layer.cornerRadius = maxRadius
    var corners: CACornerMask = []
    if p.topLeadingRadius > 0 { corners.insert(.layerMinXMinYCorner) }
    if p.topTrailingRadius > 0 { corners.insert(.layerMaxXMinYCorner) }
    layer.maskedCorners = corners

    headerBottomHairline.backgroundColor = border
    tabBottomHairline.backgroundColor = border

    // Back button
    if let backLabel = next.backLabel {
      backButton.isHidden = false
      backButton.apply(
        icon: "chevron-left",
        label: backLabel,
        selected: false,
        dot: false,
        disabled: false,
        tint: secondary,
        selectedTint: primary,
        selectedFill: hoverFill,
        dotColor: unread
      )
    } else {
      backButton.isHidden = true
    }

    // Identity + title
    if next.identity.kind == "avatar" {
      identityGlyphView.isHidden = true
      identityAvatarView.isHidden = false
      identityAvatarView.apply(
        image: next.identity.image,
        initial: next.identity.initial ?? "",
        background: badgeFill,
        textColor: secondary
      )
    } else {
      identityAvatarView.isHidden = true
      let glyphName = next.identity.icon ?? "hash"
      identityGlyphView.isHidden = glyphName.isEmpty
      identityGlyphView.image = BarGlyphs.image(glyphName, size: 16)
      identityGlyphView.tintColor = muted
    }
    titleLabel.text = next.title
    titleLabel.textColor = primary
    titleButton.isUserInteractionEnabled = next.titleInteractive == true
    titleButton.accessibilityLabel = next.title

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

    // Member strip
    applyMembers(
      next.members ?? [],
      overflowCount: next.memberOverflowCount ?? 0,
      overflowLabel: next.memberOverflowLabel,
      ringColor: bg,
      badgeFill: badgeFill,
      textColor: secondary
    )

    // Add member button
    if let addLabel = next.addMemberLabel {
      addMemberButton.isHidden = false
      addMemberButton.apply(
        icon: "plus",
        label: addLabel,
        selected: false,
        dot: false,
        disabled: false,
        tint: muted,
        selectedTint: primary,
        selectedFill: hoverFill,
        dotColor: unread
      )
    } else {
      addMemberButton.isHidden = true
    }

    // Link action
    if let link = next.linkAction {
      activeLinkActionId = link.id
      linkActionButton.setTitle(link.label, for: .normal)
      linkActionButton.setTitleColor(accent, for: .normal)
      linkActionButton.isHidden = false
    } else {
      activeLinkActionId = nil
      linkActionButton.isHidden = true
    }

    // Trailing actions
    applyActions(
      next.actions,
      tint: secondary,
      selectedTint: primary,
      selectedFill: hoverFill,
      dotColor: unread
    )

    // View tabs
    let tabs = next.tabs ?? []
    if !tabs.isEmpty {
      tabStripContainer.isHidden = false
      applyTabs(
        tabs,
        addTabs: next.addTabs,
        primary: primary,
        secondary: secondary,
        muted: muted,
        hoverFill: hoverFill,
        unread: unread
      )
    } else {
      tabStripContainer.isHidden = true
    }

    updateVisibility()
    updateResponsiveChrome()
  }

  private func applyFrame(_ frame: ChannelHeaderFrame) {
    leadingConstraint?.constant = CGFloat(frame.left)
    topConstraint?.constant = CGFloat(frame.top)
    widthConstraint?.constant = max(0, CGFloat(frame.width))
    let expectedHeight: CGFloat = (state?.tabs?.isEmpty == false) ? 86 : 48
    heightConstraint?.constant = max(expectedHeight, CGFloat(frame.height))
  }

  private func updateVisibility() {
    let shown = (state?.visible ?? false) && !blocked && (state?.frame.width ?? 0) > 0
    isHidden = !shown
  }

  private func updateResponsiveChrome() {
    let effectiveWidth = bounds.width > 0 ? bounds.width : CGFloat(state?.frame.width ?? 0)
    // Hide the member avatar strip in narrow multi-pane splits (e.g. 3-column Duo)
    // so the channel title stays readable instead of truncating to 2 letters.
    memberStripStack.isHidden = !hasMemberChips || effectiveWidth < Self.minWidthForMembers
    trailingActionsStack.spacing = effectiveWidth < 380 ? 2 : 4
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
    guard hasMemberChips else {
      memberStripStack.isHidden = true
      return
    }

    for member in members.prefix(6) {
      let chip = ChannelHeaderMemberButton(size: 22)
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
    let button = ChannelHeaderIconButton(size: 30, iconSize: 15)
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
    muted: UIColor,
    hoverFill: UIColor,
    unread: UIColor
  ) {
    let ids = tabs.map(\.id)
    let hasAdd = addTabs != nil && !(addTabs?.items.isEmpty ?? true)
    let fullIds = hasAdd ? ids + ["__add__"] : ids

    if fullIds != orderedTabIds {
      for subview in tabStack.arrangedSubviews {
        tabStack.removeArrangedSubview(subview)
        subview.removeFromSuperview()
      }
      for tab in tabs {
        let button = tabButtonsById[tab.id] ?? makeTabButton(id: tab.id)
        tabButtonsById[tab.id] = button
        tabStack.addArrangedSubview(button)
      }
      if hasAdd {
        let addWrap = UIView()
        addWrap.translatesAutoresizingMaskIntoConstraints = false
        addWrap.addSubview(tabAddButton)
        NSLayoutConstraint.activate([
          tabAddButton.centerYAnchor.constraint(equalTo: addWrap.centerYAnchor),
          tabAddButton.leadingAnchor.constraint(equalTo: addWrap.leadingAnchor, constant: 2),
          tabAddButton.trailingAnchor.constraint(equalTo: addWrap.trailingAnchor, constant: -2),
        ])
        tabStack.addArrangedSubview(addWrap)
      }
      orderedTabIds = fullIds
      let keep = Set(ids)
      for (id, button) in tabButtonsById where !keep.contains(id) {
        button.removeFromSuperview()
        tabButtonsById[id] = nil
      }
    }

    for tab in tabs {
      tabButtonsById[tab.id]?.apply(
        tab: tab,
        primary: primary,
        secondary: secondary,
        muted: muted,
        unread: unread
      )
    }

    if let addTabs, !addTabs.items.isEmpty {
      tabAddButton.isHidden = false
      tabAddButton.apply(
        icon: "plus",
        label: addTabs.label,
        selected: false,
        dot: false,
        disabled: false,
        tint: muted,
        selectedTint: primary,
        selectedFill: hoverFill,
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
      tabAddButton.isHidden = true
      tabAddButton.menu = nil
    }
  }

  private func makeTabButton(id: String) -> ChannelHeaderTabButton {
    let button = ChannelHeaderTabButton()
    button.onSelect = { [weak self] in
      guard let self else { return }
      self.haptic.impactOccurred(intensity: 0.35)
      self.onEvent?(["kind": "tab", "key": self.key, "id": id])
    }
    button.onClose = { [weak self] in
      guard let self else { return }
      self.haptic.impactOccurred(intensity: 0.4)
      self.onEvent?(["kind": "closeTab", "key": self.key, "id": id])
    }
    return button
  }

  private func color(_ css: String, fallback: UIColor) -> UIColor {
    let parsed = StreamColor.css(css, fallback: .clear)
    return parsed.a > 0 ? parsed.uiColor : fallback
  }
}

// MARK: - Subviews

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
private final class ChannelHeaderAvatarView: UIView {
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
    layer.cornerRadius = 7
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
      dotView.topAnchor.constraint(equalTo: topAnchor, constant: 4),
      dotView.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -4),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override var isHighlighted: Bool {
    didSet {
      alpha = isEnabled ? (isHighlighted ? 0.6 : 1) : 0.45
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
  private let indicator = UIView()
  private var removeLabel: String?

  override init(frame: CGRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false

    contentStack.axis = .horizontal
    contentStack.alignment = .center
    contentStack.spacing = 6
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
    dotView.layer.cornerRadius = 3
    dotView.widthAnchor.constraint(equalToConstant: 6).isActive = true
    dotView.heightAnchor.constraint(equalToConstant: 6).isActive = true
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

    indicator.translatesAutoresizingMaskIntoConstraints = false
    indicator.layer.cornerRadius = 1
    indicator.isHidden = true

    contentStack.addArrangedSubview(iconView)
    contentStack.addArrangedSubview(titleLabel)
    contentStack.addArrangedSubview(dotView)
    contentStack.addArrangedSubview(closeButton)

    addSubview(contentStack)
    addSubview(indicator)

    NSLayoutConstraint.activate([
      contentStack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
      contentStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
      contentStack.centerYAnchor.constraint(equalTo: centerYAnchor),
      indicator.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
      indicator.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
      indicator.bottomAnchor.constraint(equalTo: bottomAnchor),
      indicator.heightAnchor.constraint(equalToConstant: 2),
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
    muted: UIColor,
    unread: UIColor
  ) {
    accessibilityLabel = tab.label
    accessibilityTraits = tab.selected ? [.button, .selected] : [.button]
    iconView.image = BarGlyphs.image(tab.icon, size: 14)
    iconView.tintColor = tab.selected ? primary : muted
    titleLabel.text = tab.label
    titleLabel.textColor = tab.selected ? primary : secondary
    titleLabel.font = .systemFont(ofSize: 13, weight: tab.selected ? .semibold : .medium)
    dotView.backgroundColor = unread
    dotView.isHidden = tab.dot != true
    indicator.backgroundColor = primary
    indicator.isHidden = !tab.selected
    removeLabel = tab.removeLabel

    let hasClose = tab.inlineCloseLabel != nil
    closeButton.isHidden = !hasClose
    if let inlineClose = tab.inlineCloseLabel {
      closeButton.setImage(BarGlyphs.image("close", size: 11), for: .normal)
      closeButton.tintColor = muted
      closeButton.accessibilityLabel = inlineClose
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
