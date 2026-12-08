import SilverhandNative
import UIKit

@MainActor
extension ChannelHeaderView {
  func syncMemberPicker(_ picker: ChannelHeaderMemberPickerState?) {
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

  func dismissMemberPicker(animated: Bool) {
    guard let existing = memberPickerController else { return }
    memberPickerController = nil
    existing.dismissProgrammatically(animated: animated)
  }

  func updateEdgeWash() {
    let resolved = washBaseColor.resolvedColor(with: traitCollection)
    edgeWashLayer.colors = [
      resolved.withAlphaComponent(0.92).cgColor,
      resolved.withAlphaComponent(0.66).cgColor,
      resolved.withAlphaComponent(0.0).cgColor,
    ]
  }

  func applyFrame(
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

  func updateVisibility() {
    let shown = (state?.visible ?? false) && !blocked && (state?.frame.width ?? 0) > 0
    isHidden = !shown
    if isHidden {
      dismissMemberPicker(animated: false)
    }
  }

  func updateResponsiveChrome() {
    let effectiveWidth = bounds.width > 0 ? bounds.width : CGFloat(state?.frame.width ?? 0)
    // Hide the member glass capsule on narrow multi-pane splits (e.g. 3-column Duo)
    // so the title glass capsule stays readable without crowding.
    let showMembers = (hasMemberChips || hasAddMember) && effectiveWidth >= Self.minWidthForMembers
    memberCapsule.isHidden = !showMembers
    trailingActionsStack.spacing = effectiveWidth < 360 ? 0 : 1
  }

  func applyMembers(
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

  func applyActions(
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

  func makeActionButton(id: String) -> ChannelHeaderIconButton {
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

  func applyTabs(
    _ tabs: [ChannelHeaderTabState],
    addTabs: ChannelHeaderAddTabMenuState?,
    primary: UIColor,
    secondary: UIColor,
    selectedForeground: UIColor,
    actionSelectedFill: UIColor,
    unread: UIColor
  ) {
    let ids = tabs.map(\.id)
    let hadTabsBefore = !orderedTabIds.isEmpty
    let tabOrderChanged = ids != orderedTabIds
    if tabOrderChanged {
      for subview in tabRowStack.arrangedSubviews where subview !== tabAddCapsule {
        tabRowStack.removeArrangedSubview(subview)
        subview.removeFromSuperview()
      }
      for (index, tab) in tabs.enumerated() {
        let button = tabButtonsById[tab.id] ?? makeTabButton(id: tab.id)
        tabButtonsById[tab.id] = button
        tabRowStack.insertArrangedSubview(button, at: index)
      }
      orderedTabIds = ids
      let keep = Set(ids)
      for (id, button) in tabButtonsById where !keep.contains(id) {
        button.removeFromSuperview()
        tabButtonsById[id] = nil
      }
    }

    lastTabColors = (
      primary: primary,
      secondary: secondary,
      selectedForeground: selectedForeground
    )
    let nextSelectedId = tabs.first(where: { $0.selected })?.id
    let selectionChanged = nextSelectedId != selectedTabId
    selectedTabId = nextSelectedId

    for tab in tabs {
      tabButtonsById[tab.id]?.apply(
        tab: tab,
        primary: primary,
        secondary: secondary,
        selectedForeground: selectedForeground,
        unread: unread,
        animated: hadTabsBefore && !tabOrderChanged
      )
    }

    if let addTabs, !addTabs.items.isEmpty {
      tabAddCapsule.isHidden = false
      tabAddButton.apply(
        icon: "plus",
        label: addTabs.label,
        selected: false,
        dot: false,
        disabled: false,
        tint: primary,
        selectedTint: primary,
        selectedFill: actionSelectedFill,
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

    if let nextSelectedId, let button = tabButtonsById[nextSelectedId] {
      scrollTabButtonVisible(button, animated: hadTabsBefore && !tabOrderChanged && selectionChanged)
    }
  }

  func scrollTabButtonVisible(_ button: ChannelHeaderTabButton, animated: Bool) {
    tabScrollView.layoutIfNeeded()
    let contentWidth = tabScrollView.contentSize.width
    let visibleWidth = tabScrollView.bounds.width
    guard visibleWidth > 1 else {
      return
    }
    guard contentWidth > visibleWidth + 1 else {
      if abs(tabScrollView.contentOffset.x) > 0.5 {
        tabScrollView.setContentOffset(.zero, animated: animated)
      }
      return
    }
    let raw = button.convert(button.bounds, to: tabScrollView).insetBy(dx: -12, dy: 0)
    let clamped = raw.intersection(CGRect(origin: .zero, size: tabScrollView.contentSize))
    guard !clamped.isNull, !clamped.isEmpty else {
      return
    }
    tabScrollView.scrollRectToVisible(clamped, animated: animated)
  }

  func makeTabButton(id: String) -> ChannelHeaderTabButton {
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
              selectedForeground: colors.selectedForeground,
              animated: true
            )
          }
        }
        if let selectedButton = self.tabButtonsById[id] {
          self.scrollTabButtonVisible(selectedButton, animated: true)
        }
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

  func color(_ css: String, fallback: UIColor) -> UIColor {
    let parsed = StreamColor.css(css, fallback: .clear)
    return parsed.a > 0 ? parsed.uiColor : fallback
  }
}
