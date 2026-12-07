import UIKit

struct SelectionBarState: Equatable {
  let key, count, cancelLabel, copyLabel, saveLabel: String
  let enabled: Bool
  /// The image is rendering: Save shows it is at work.
  let busy: Bool
  /// The pane it belongs to, in the host's points; nil spans the screen.
  let frame: ComposerFrame?

  init(
    key: String,
    count: String,
    cancelLabel: String,
    copyLabel: String,
    saveLabel: String,
    enabled: Bool,
    busy: Bool,
    frame: ComposerFrame? = nil
  ) {
    self.key = key
    self.count = count
    self.cancelLabel = cancelLabel
    self.copyLabel = copyLabel
    self.saveLabel = saveLabel
    self.enabled = enabled
    self.busy = busy
    self.frame = frame
  }
}

/// The message-selection actions in the composer's place and glass: Cancel,
/// the count, Copy and Save. The page keeps the selection and every string;
/// this reports a tap.
@MainActor
final class SelectionBarView: UIView {
  var onEvent: (([String: Any]) -> Void)?
  private(set) var state: SelectionBarState?

  private static let button: CGFloat = 36
  private static let padding: CGFloat = 8
  private static let inset: CGFloat = 12
  /// As the composer: level with the system's floating bars.
  private static let homeOverlap: CGFloat = 10
  /// Wide enough to show the full Copy Markdown label beside the count and Save.
  private static let copyTitleMinWidth: CGFloat = 440

  private let backdrop: UIVisualEffectView
  private let cancelButton = UIButton(configuration: .plain())
  private let countLabel = UILabel()
  private let copyButton = UIButton(configuration: .filled())
  private let saveButton = UIButton(configuration: .filled())

  private var screenSides: [NSLayoutConstraint] = []
  private var paneSides: (leading: NSLayoutConstraint, width: NSLayoutConstraint)?
  private var restCap: NSLayoutConstraint?
  private var safeCap: NSLayoutConstraint?
  private var restPull: NSLayoutConstraint?
  private var heightConstraint: NSLayoutConstraint?

  private var blocked = false
  private var cutoutsActive = false
  private var showsCopyTitle = false

  private var leadingDragOrigin: (left: CGFloat, width: CGFloat)?
  private var leadingDragDelta: CGFloat = 0
  private var trailingDragOrigin: (left: CGFloat, width: CGFloat)?
  private var trailingDragDelta: CGFloat = 0
  private var lastAppliedFrame: ComposerFrame?
  private var lastHostBoundsWidth: CGFloat = 0
  private var sideFrameAnimator: UIViewPropertyAnimator?
  private var sideFrameAnimationGeneration: Int = 0

  var isDraggingSplit: Bool {
    leadingDragOrigin != nil || trailingDragOrigin != nil
  }

  var currentFrameLeft: CGFloat? {
    state?.frame?.left
  }

  var currentFrameWidth: CGFloat? {
    state?.frame?.width
  }

  override init(frame: CGRect) {
    if #available(iOS 26.0, *) {
      backdrop = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
      backdrop.cornerConfiguration = .capsule()
    } else {
      backdrop = UIVisualEffectView(effect: UIBlurEffect(style: .systemChromeMaterial))
      backdrop.clipsToBounds = true
    }
    super.init(frame: frame)
    addSubview(backdrop)

    countLabel.font = .preferredFont(forTextStyle: .subheadline)
    countLabel.adjustsFontForContentSizeCategory = true
    countLabel.textColor = .secondaryLabel
    countLabel.textAlignment = .center
    countLabel.lineBreakMode = .byTruncatingTail

    for (button, kind) in [(cancelButton, "cancel"), (copyButton, "copy"), (saveButton, "save")] {
      button.addAction(
        UIAction { [weak self] _ in
          guard let key = self?.state?.key else { return }
          self?.onEvent?(["kind": kind, "key": key])
        }, for: .primaryActionTriggered)
      backdrop.contentView.addSubview(button)
    }
    backdrop.contentView.addSubview(countLabel)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  private var height: CGFloat {
    max(Self.button, ceil(UIFont.preferredFont(forTextStyle: .body).lineHeight) + 16)
      + Self.padding * 2
  }

  /// Places the bar where the composer rests.
  func install(in host: UIView, area: UILayoutGuide) {
    guard superview !== host else { return }
    clearHostConstraints()
    removeFromSuperview()
    host.addSubview(self)
    translatesAutoresizingMaskIntoConstraints = false

    screenSides = [
      leftAnchor.constraint(equalTo: area.leftAnchor, constant: Self.inset),
      rightAnchor.constraint(equalTo: area.rightAnchor, constant: -Self.inset),
    ]
    paneSides = (
      leadingAnchor.constraint(equalTo: host.leadingAnchor),
      widthAnchor.constraint(equalToConstant: 0)
    )
    let pull = bottomAnchor.constraint(equalTo: host.bottomAnchor)
    pull.priority = .defaultHigh
    let cap = bottomAnchor.constraint(lessThanOrEqualTo: host.bottomAnchor, constant: -Self.padding)
    let safe = bottomAnchor.constraint(
      lessThanOrEqualTo: host.safeAreaLayoutGuide.bottomAnchor,
      constant: Self.homeOverlap
    )
    let heightAnchorConstraint = heightAnchor.constraint(equalToConstant: height)
    restPull = pull
    restCap = cap
    safeCap = safe
    heightConstraint = heightAnchorConstraint
    NSLayoutConstraint.activate([pull, cap, safe, heightAnchorConstraint])
    placeSides(animateHorizontalChange: false)
    placeBottom()

    if window != nil, !UIAccessibility.isReduceMotionEnabled {
      alpha = 0
      UIView.animate(withDuration: 0.2) { self.alpha = 1 }
    }
  }

  private func clearHostConstraints() {
    cancelSideFrameAnimation()
    NSLayoutConstraint.deactivate(screenSides)
    screenSides = []
    if let paneSides {
      NSLayoutConstraint.deactivate([paneSides.leading, paneSides.width])
    }
    paneSides = nil
    restCap?.isActive = false
    restCap = nil
    safeCap?.isActive = false
    safeCap = nil
    restPull?.isActive = false
    restPull = nil
    heightConstraint?.isActive = false
    heightConstraint = nil
  }

  private func cancelSideFrameAnimation() {
    guard let running = sideFrameAnimator else { return }
    sideFrameAnimationGeneration += 1
    sideFrameAnimator = nil
    running.stopAnimation(true)
  }

  func beginLeadingEdgeDrag() {
    cancelSideFrameAnimation()
    guard let frame = state?.frame, paneSides != nil else { return }
    leadingDragOrigin = (frame.left, frame.width)
    leadingDragDelta = 0
  }

  func applyLeadingEdgeDrag(delta: CGFloat) {
    guard leadingDragOrigin != nil else { return }
    leadingDragDelta = delta
    placeSides(animateHorizontalChange: false)
  }

  func endLeadingEdgeDrag() {
    leadingDragOrigin = nil
    leadingDragDelta = 0
    placeSides(animateHorizontalChange: false)
  }

  func beginTrailingEdgeDrag() {
    cancelSideFrameAnimation()
    guard let frame = state?.frame, paneSides != nil else { return }
    trailingDragOrigin = (frame.left, frame.width)
    trailingDragDelta = 0
  }

  func applyTrailingEdgeDrag(delta: CGFloat) {
    guard trailingDragOrigin != nil else { return }
    trailingDragDelta = delta
    placeSides(animateHorizontalChange: false)
  }

  func endTrailingEdgeDrag() {
    trailingDragOrigin = nil
    trailingDragDelta = 0
    placeSides(animateHorizontalChange: false)
  }

  private func placeSides(animateHorizontalChange: Bool) {
    guard let host = superview, let paneSides else {
      return
    }
    let hostWidth = host.bounds.width
    let sameHostWidth = hostWidth > 0 && abs(hostWidth - lastHostBoundsWidth) < 0.5
    defer {
      if hostWidth > 0 {
        lastHostBoundsWidth = hostWidth
      }
    }

    if let frame = state?.frame {
      let oldFrame = lastAppliedFrame
      lastAppliedFrame = frame
      NSLayoutConstraint.deactivate(screenSides)
      let paneLeft: CGFloat
      let paneWidth: CGFloat
      if let origin = leadingDragOrigin {
        paneLeft = origin.left + leadingDragDelta
        paneWidth = max(0, origin.width - leadingDragDelta)
      } else if let origin = trailingDragOrigin {
        paneLeft = origin.left
        paneWidth = max(0, origin.width + trailingDragDelta)
      } else {
        paneLeft = frame.left
        paneWidth = frame.width
      }
      let availableWidth = max(0, paneWidth - Self.inset * 2)
      let applyTarget = {
        paneSides.leading.constant = paneLeft + Self.inset
        paneSides.width.constant = availableWidth
        NSLayoutConstraint.activate([paneSides.leading, paneSides.width])
      }

      if let oldFrame,
        animateHorizontalChange,
        !isDraggingSplit,
        !isHidden,
        sameHostWidth,
        host.window != nil,
        WideSplitMotion.animationsAllowed,
        abs(frame.width - oldFrame.width) >= 24 || abs(frame.left - oldFrame.left) >= 24
      {
        cancelSideFrameAnimation()
        sideFrameAnimationGeneration += 1
        let generation = sideFrameAnimationGeneration
        host.layoutIfNeeded()
        let animator = WideSplitMotion.makeAnimator { [weak self, weak host] in
          guard let self, self.sideFrameAnimationGeneration == generation, !self.isDraggingSplit
          else { return }
          applyTarget()
          host?.layoutIfNeeded()
        }
        animator.addCompletion { [weak self] _ in
          guard let self, self.sideFrameAnimationGeneration == generation else { return }
          self.sideFrameAnimator = nil
        }
        sideFrameAnimator = animator
        animator.startAnimation()
        return
      }

      applyTarget()
      host.setNeedsLayout()
      return
    }

    lastAppliedFrame = nil
    leadingDragOrigin = nil
    leadingDragDelta = 0
    trailingDragOrigin = nil
    trailingDragDelta = 0
    NSLayoutConstraint.deactivate([paneSides.leading, paneSides.width])
    NSLayoutConstraint.activate(screenSides)
    host.setNeedsLayout()
  }

  private func placeBottom() {
    guard superview != nil else {
      return
    }
    let bottomEdgeInset: CGFloat
    if let frame = state?.frame, frame.bottom > 0 {
      bottomEdgeInset = max(Self.padding, frame.bottom + Self.inset)
    } else {
      bottomEdgeInset = Self.padding
    }
    restCap?.constant = -bottomEdgeInset
    superview?.setNeedsLayout()
  }

  func setBlocked(_ blocked: Bool) {
    self.blocked = blocked
    applyVisibility()
  }

  func setCutoutsActive(_ active: Bool) {
    cutoutsActive = active
    applyVisibility()
  }

  private func applyVisibility() {
    isHidden = blocked
    isUserInteractionEnabled = !blocked && !cutoutsActive
  }

  func apply(_ next: SelectionBarState) {
    let previousFrame = state?.frame
    state = next
    countLabel.text = next.count

    var cancel = UIButton.Configuration.plain()
    cancel.title = next.cancelLabel
    cancel.baseForegroundColor = .label
    cancel.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 10, bottom: 0, trailing: 10)
    cancelButton.configuration = cancel

    copyButton.accessibilityLabel = next.copyLabel
    copyButton.isEnabled = next.enabled && !next.busy
    saveButton.isEnabled = next.enabled && !next.busy
    if previousFrame != next.frame {
      placeSides(animateHorizontalChange: previousFrame != nil)
      placeBottom()
    }
    style()
    setNeedsLayout()
  }

  /// Colours resolved here and drawn as is: the glass greys template content,
  /// so a live button would read as disabled (as the composer's send).
  private func style() {
    guard let state else { return }
    var copy = UIButton.Configuration.filled()
    copy.cornerStyle = .capsule
    copy.baseBackgroundColor = UIColor.tertiarySystemFill.resolvedColor(with: traitCollection)
    let copyTint = (state.enabled ? UIColor.label : .tertiaryLabel).resolvedColor(
      with: traitCollection)
    copy.baseForegroundColor = copyTint
    copy.image = UIImage(
      systemName: "doc.on.doc",
      withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .medium)
    )?.withTintColor(copyTint, renderingMode: .alwaysOriginal)
    if showsCopyTitle {
      copy.attributedTitle = AttributedString(
        state.copyLabel,
        attributes: AttributeContainer([
          .font: UIFont.systemFont(
            ofSize: UIFont.preferredFont(forTextStyle: .subheadline).pointSize, weight: .medium),
          .foregroundColor: copyTint,
        ]))
      copy.imagePadding = 6
      copy.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 12, bottom: 0, trailing: 14)
    } else {
      copy.attributedTitle = nil
      copy.imagePadding = 0
      copy.contentInsets = .zero
    }
    copyButton.configuration = copy

    var save = UIButton.Configuration.filled()
    save.cornerStyle = .capsule
    let foreground = (state.enabled ? UIColor.systemBackground : .tertiaryLabel).resolvedColor(
      with: traitCollection)
    save.baseBackgroundColor = (state.enabled ? UIColor.label : .tertiarySystemFill)
      .resolvedColor(with: traitCollection)
    save.baseForegroundColor = foreground
    save.attributedTitle = AttributedString(
      state.saveLabel,
      attributes: AttributeContainer([
        .font: UIFont.systemFont(
          ofSize: UIFont.preferredFont(forTextStyle: .subheadline).pointSize, weight: .semibold),
        .foregroundColor: foreground,
      ]))
    save.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 14, bottom: 0, trailing: 14)
    save.showsActivityIndicator = state.busy
    save.imagePlacement = .trailing
    save.imagePadding = 6
    save.activityIndicatorColorTransformer = UIConfigurationColorTransformer { _ in foreground }
    saveButton.configuration = save
  }

  override func traitCollectionDidChange(_ previous: UITraitCollection?) {
    super.traitCollectionDidChange(previous)
    if previous?.userInterfaceStyle != traitCollection.userInterfaceStyle { style() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let nextShowsCopyTitle = bounds.width >= Self.copyTitleMinWidth
    if nextShowsCopyTitle != showsCopyTitle {
      showsCopyTitle = nextShowsCopyTitle
      style()
    }
    backdrop.frame = bounds
    if #unavailable(iOS 26.0) { backdrop.layer.cornerRadius = bounds.height / 2 }
    let pad = Self.padding
    let side = Self.button
    let y = (bounds.height - side) / 2
    let cancelWidth = cancelButton.sizeThatFits(CGSize(width: .greatestFiniteMagnitude, height: side))
      .width
    cancelButton.frame = CGRect(x: pad, y: y, width: cancelWidth, height: side)
    let saveWidth = saveButton.sizeThatFits(CGSize(width: .greatestFiniteMagnitude, height: side))
      .width
    saveButton.frame = CGRect(x: bounds.width - pad - saveWidth, y: y, width: saveWidth, height: side)
    let copyWidth =
      showsCopyTitle
      ? max(side, copyButton.sizeThatFits(CGSize(width: .greatestFiniteMagnitude, height: side)).width)
      : side
    copyButton.frame = CGRect(
      x: saveButton.frame.minX - pad - copyWidth, y: y, width: copyWidth, height: side)
    // Centred on the bar, slid aside as far as its text needs to stay clear
    // of Cancel and Copy; truncated only when even the gap is too narrow.
    let left = cancelButton.frame.maxX + pad
    let right = copyButton.frame.minX - pad
    let natural = ceil(countLabel.sizeThatFits(CGSize(width: .greatestFiniteMagnitude, height: side)).width)
    let width = max(0, min(natural, right - left))
    let x = min(max(bounds.width / 2 - width / 2, left), right - width)
    countLabel.frame = CGRect(x: x, y: 0, width: width, height: bounds.height)
  }

  /// An edge swipe carries the page, and the bar with it.
  func setBackProgress(_ progress: CGFloat?) {
    let share = min(1, max(0, progress ?? 0))
    transform = CGAffineTransform(translationX: (superview?.bounds.width ?? 0) * share, y: 0)
  }

  func remove() {
    clearHostConstraints()
    state = nil
    lastAppliedFrame = nil
    leadingDragOrigin = nil
    leadingDragDelta = 0
    trailingDragOrigin = nil
    trailingDragDelta = 0
    transform = .identity
    removeFromSuperview()
  }
}
