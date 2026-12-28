import AVFoundation
import ImageIO
import PhotosUI
import SilverhandNative
import UIKit
import UniformTypeIdentifiers

/// An item of the add menu: a system picker native runs, or a tap the page handles.
struct ComposerMenuItem: Equatable {
  let id, label, icon: String
  let pick: String?
}

struct ComposerJoinState: Equatable {
  let label: String
  let busy: Bool
}

struct ComposerSecondaryAction: Equatable {
  let id, label, icon: String
  let enabled: Bool
}

struct ComposerQuotePreview: Equatable {
  let messageId: String
  let authorName: String
  let authorAvatarPath: String?
  let authorInitial: String
  let excerpt: String
  let cancelLabel: String
}

struct ComposerState: Equatable {
  let key, placeholder: String
  let enabled, canSend: Bool
  let sendLabel, addLabel: String
  let secondaryAction: ComposerSecondaryAction?
  /// The page's controls floating above the composer.
  let accessoryHeight: CGFloat
  let add: [ComposerMenuItem]
  let picker: ComposerPicker?
  let activity: ComposerActivity?
  let attachments: [ComposerAttachment]
  let quote: ComposerQuotePreview?
  /// When non-nil, the capsule renders a primary Join button in place of text editing.
  let join: ComposerJoinState?
  /// The pane it belongs to, in the host's points; nil spans the screen.
  let frame: ComposerFrame?
  /// Server-advertised attachment byte limit for pre-read guards; nil while unknown.
  let maxAttachmentBytes: Int?

  init(
    key: String,
    placeholder: String,
    enabled: Bool,
    canSend: Bool,
    sendLabel: String,
    addLabel: String,
    secondaryAction: ComposerSecondaryAction? = nil,
    accessoryHeight: CGFloat,
    add: [ComposerMenuItem],
    picker: ComposerPicker?,
    activity: ComposerActivity?,
    attachments: [ComposerAttachment] = [],
    quote: ComposerQuotePreview? = nil,
    join: ComposerJoinState?,
    frame: ComposerFrame?,
    maxAttachmentBytes: Int? = nil
  ) {
    self.key = key
    self.placeholder = placeholder
    self.enabled = enabled
    self.canSend = canSend
    self.sendLabel = sendLabel
    self.addLabel = addLabel
    self.secondaryAction = secondaryAction
    self.accessoryHeight = accessoryHeight
    self.add = add
    self.picker = picker
    self.activity = activity
    self.attachments = attachments
    self.quote = quote
    self.join = join
    self.frame = frame
    self.maxAttachmentBytes = maxAttachmentBytes
  }
}

struct ComposerFrame: Equatable {
  /// `bottom` is the pane's end, up from the window's bottom.
  let left, width, bottom: CGFloat
}

/// The native composer, floating over the page above the keyboard. The page
/// owns the draft, the send and every string; this edits text and reports it.
///
/// Without a `frame` it spans the screen; with one it stands over its pane,
/// beside the other panes' composers, and rests at the pane's end while
/// another one edits.
///
/// At rest it is a one-line capsule; editing opens it into a card whose text
/// grows with its lines up to `autoLines`, then scrolls. The grabber drags
/// the card taller; dragged back near one line it follows its text again, and
/// flung down it closes. `reserve` (the top at the text's own height) is what
/// the page clears: a dragged height covers the page rather than moving it.
@MainActor
final class ComposerView: UIView, UITextViewDelegate, UIGestureRecognizerDelegate,
  PHPickerViewControllerDelegate, UIDocumentPickerDelegate, UIImagePickerControllerDelegate,
  UINavigationControllerDelegate
{
  /// Edits and taps, and `metrics`: distances up from the bottom of the host
  /// view to the composer's top at rest (`rest`), at the height its text gives
  /// it (`reserve`), and as drawn (`overlay`); and the room the picker or the
  /// activity line takes over it (`picker`).
  var onEvent: (([String: Any]) -> Void)?
  /// Presents the system pickers.
  weak var presenter: UIViewController?
  private(set) var state: ComposerState?
  /// Where the page's bars end; a card dragged to its tallest stays below them.
  var topLimit: CGFloat = 0

  private static let autoLines: CGFloat = 6
  private static let button: CGFloat = 36
  private static let padding: CGFloat = 8
  /// From the screen's or the pane's sides, and from a pane's end.
  private static let inset: CGFloat = 12
  private static let joinMinHeight: CGFloat = 44
  private static let joinMinWidth: CGFloat = 136
  private static let joinVerticalPadding: CGFloat = 20
  private static let joinHorizontalInset: CGFloat = 24
  private static let joinSpinnerAllowance: CGFloat = 28
  private static let cardTop: CGFloat = 16
  private static let cardRadius: CGFloat = 26
  private static let grabberZone: CGFloat = 28
  private static let snapDistance: CGFloat = 24
  /// How far into the home indicator's inset the composer sits with the
  /// keyboard down, level with the system's floating bars (the vertical tab
  /// bar on iPhone Duo ends 24pt above the bottom, inside a 34pt inset).
  private static let homeOverlap: CGFloat = 10

  private let backdrop: UIVisualEffectView
  private let picker = ComposerPickerView()
  private let activity = ComposerActivityView()
  private let attachmentsTray = ComposerAttachmentTrayView()
  private let quoteBar = ComposerQuoteBarView()
  private var pickerHeight: NSLayoutConstraint?
  private var pickerBottom: NSLayoutConstraint?
  private var activityBottom: NSLayoutConstraint?
  private var attachmentsHeight: NSLayoutConstraint?
  private var attachmentsBottom: NSLayoutConstraint?
  private let textView = ComposerTextView()
  private let placeholder = UILabel()
  private let grabber = UIView()
  private let addButton = UIButton(configuration: .plain())
  private let secondaryButton = UIButton(configuration: .filled())
  private let sendButton = UIButton(configuration: .filled())
  private(set) var joinButton = UIButton(configuration: .plain())
  private var heightConstraint: NSLayoutConstraint?
  // Sides: the page's safe area, or the pane's frame (`placeSides`).
  private var screenSides: [NSLayoutConstraint] = []
  private var screenJoinSides: [NSLayoutConstraint] = []
  private var screenJoinWidth: NSLayoutConstraint?
  private var paneSides: (leading: NSLayoutConstraint, width: NSLayoutConstraint)?
  private var idleJoinWidth: CGFloat?
  private var morphGeneration = 0
  // Bottom (`placeBottom`): capped by the live safe area (`safeAreaCap`) and
  // pane/host bottom (`restCap`); above the keyboard while it follows it, else
  // pulled down to rest. Beside other panes' composers only the one editing
  // follows the keyboard.
  private var restCap: NSLayoutConstraint?
  private var restBottom: NSLayoutConstraint?
  private var keyboardBottom: [NSLayoutConstraint] = []
  private(set) var isEditing = false
  /// The text's height the user dragged to; nil follows the text.
  private var draggedHeight: CGFloat?
  private var dragStart: CGFloat = 0
  private var published: [CGFloat]?

  override init(frame: CGRect) {
    if #available(iOS 26.0, *) {
      backdrop = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
    } else {
      backdrop = UIVisualEffectView(effect: UIBlurEffect(style: .systemChromeMaterial))
    }
    super.init(frame: frame)
    addSubview(backdrop)

    let font = UIFont.preferredFont(forTextStyle: .body)
    textView.font = font
    textView.adjustsFontForContentSizeCategory = true
    textView.backgroundColor = .clear
    textView.textColor = .label
    textView.textContainerInset = UIEdgeInsets(top: 8, left: 0, bottom: 8, right: 0)
    textView.textContainer.lineFragmentPadding = 0
    textView.delegate = self
    textView.onPasteImages = { [weak self] images in self?.handlePastedImages(images) }
    textView.onReturn = { [weak self] in self?.hardwareReturn() }
    backdrop.contentView.addSubview(textView)

    placeholder.font = font
    placeholder.adjustsFontForContentSizeCategory = true
    placeholder.textColor = .placeholderText
    placeholder.isUserInteractionEnabled = false
    backdrop.contentView.addSubview(placeholder)

    grabber.backgroundColor = .tertiaryLabel
    grabber.layer.cornerRadius = 2.5
    grabber.alpha = 0
    backdrop.contentView.addSubview(grabber)

    // The same round ground the send button rests on while empty.
    var add = UIButton.Configuration.filled()
    add.cornerStyle = .capsule
    add.image = UIImage(
      systemName: "plus",
      withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .medium))
    add.baseBackgroundColor = .tertiarySystemFill
    add.baseForegroundColor = .label
    addButton.configuration = add
    addButton.showsMenuAsPrimaryAction = true
    backdrop.contentView.addSubview(addButton)

    secondaryButton.isHidden = true
    secondaryButton.addAction(
      UIAction { [weak self] _ in self?.triggerSecondaryAction() }, for: .primaryActionTriggered)
    backdrop.contentView.addSubview(secondaryButton)

    sendButton.addAction(
      UIAction { [weak self] _ in self?.send() }, for: .primaryActionTriggered)
    backdrop.contentView.addSubview(sendButton)

    joinButton.isHidden = true
    joinButton.alpha = 0
    joinButton.configurationUpdateHandler = { [weak self] button in
      guard let self,
            let state = self.state,
            let join = state.join
      else {
        return
      }
      self.applyJoinConfiguration(to: button, join: join, enabled: state.enabled)
    }
    joinButton.addAction(
      UIAction { [weak self] _ in
        self?.triggerJoin()
      },
      for: .primaryActionTriggered
    )
    backdrop.contentView.addSubview(joinButton)

    let pan = UIPanGestureRecognizer(target: self, action: #selector(drag(_:)))
    pan.delegate = self
    addGestureRecognizer(pan)
    activity.alpha = 0
    activity.addAction(
      UIAction { [weak self] _ in
        guard let key = self?.state?.key, let current = self?.activity.activity,
          current.agents.count <= 1
        else { return }
        let id = current.id
        self?.onEvent?(["kind": "activity", "key": key, "id": id])
      }, for: .touchUpInside)
    activity.onPick = { [weak self] id in
      guard let key = self?.state?.key else { return }
      self?.onEvent?(["kind": "activity", "key": key, "id": id])
    }
    picker.alpha = 0
    picker.onPick = { [weak self] id in
      guard let key = self?.state?.key else { return }
      self?.onEvent?(["kind": "pick", "key": key, "id": id])
    }
    attachmentsTray.alpha = 0
    attachmentsTray.onRemove = { [weak self] id in
      guard let key = self?.state?.key else { return }
      self?.onEvent?(["kind": "attachmentRemove", "key": key, "id": id])
    }
    attachmentsTray.onPreview = { [weak self] id in
      guard let key = self?.state?.key else { return }
      self?.onEvent?(["kind": "attachmentPreview", "key": key, "id": id])
    }
    attachmentsTray.onInsertLabel = { [weak self] id in
      guard let key = self?.state?.key else { return }
      self?.onEvent?(["kind": "attachmentInsertLabel", "key": key, "id": id])
    }
    quoteBar.alpha = 0
    quoteBar.isHidden = true
    quoteBar.onCancel = { [weak self] in
      guard let key = self?.state?.key else { return }
      self?.onEvent?(["kind": "quoteCancel", "key": key])
    }
    backdrop.contentView.addSubview(quoteBar)

    // A tap on the capsule anywhere starts editing, as on its text.
    let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
    tap.cancelsTouchesInView = false
    addGestureRecognizer(tap)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  /// Places the composer in `host`, its bottom above the keyboard and its
  /// sides, screen-wide, inside `area`.
  func install(in host: UIView, area: UILayoutGuide) {
    guard superview !== host else {
      return
    }
    if superview != nil {
      clearHostConstraints()
      picker.removeFromSuperview()
      activity.removeFromSuperview()
      attachmentsTray.removeFromSuperview()
      removeFromSuperview()
    }
    host.addSubview(self)
    translatesAutoresizingMaskIntoConstraints = false
    let guide = host.keyboardLayoutGuide
    // Hidden, the guide sits at the bottom edge rather than the safe area, so
    // the composer's own cap below decides its resting place.
    if #available(iOS 17.0, *) { guide.usesBottomSafeArea = false }
    // Leaving a superview drops only the constraints to it; self-owned size
    // constraints would otherwise pile up, one per install.
    heightConstraint?.isActive = false
    screenJoinWidth?.isActive = false
    paneSides?.width.isActive = false
    let height = heightAnchor.constraint(equalToConstant: collapsedHeight)
    let pull = bottomAnchor.constraint(equalTo: guide.topAnchor, constant: -Self.padding)
    pull.priority = .defaultHigh
    heightConstraint = height
    screenSides = [
      leftAnchor.constraint(equalTo: area.leftAnchor, constant: Self.inset),
      rightAnchor.constraint(equalTo: area.rightAnchor, constant: -Self.inset),
    ]
    let joinWidth = widthAnchor.constraint(equalToConstant: Self.joinMinWidth)
    joinWidth.priority = .defaultHigh
    screenJoinWidth = joinWidth
    screenJoinSides = [
      centerXAnchor.constraint(equalTo: area.centerXAnchor),
      leftAnchor.constraint(greaterThanOrEqualTo: area.leftAnchor, constant: Self.inset),
      rightAnchor.constraint(lessThanOrEqualTo: area.rightAnchor, constant: -Self.inset),
      joinWidth,
    ]
    paneSides = (
      leadingAnchor.constraint(equalTo: host.leadingAnchor),
      widthAnchor.constraint(equalToConstant: 0)
    )
    keyboardBottom = [
      bottomAnchor.constraint(lessThanOrEqualTo: guide.topAnchor, constant: -Self.padding), pull,
    ]
    let rest = bottomAnchor.constraint(equalTo: host.bottomAnchor)
    rest.priority = .defaultHigh
    restBottom = rest
    restCap?.isActive = false
    let cap = bottomAnchor.constraint(lessThanOrEqualTo: host.bottomAnchor, constant: -Self.padding)
    let safeCap = bottomAnchor.constraint(
      lessThanOrEqualTo: host.safeAreaLayoutGuide.bottomAnchor,
      constant: Self.homeOverlap
    )
    restCap = cap
    NSLayoutConstraint.activate([cap, safeCap, height])
    placeSides()
    placeBottom()

    host.addSubview(attachmentsTray)
    attachmentsTray.translatesAutoresizingMaskIntoConstraints = false
    attachmentsHeight?.isActive = false
    attachmentsBottom?.isActive = false
    let trayHeight = attachmentsTray.heightAnchor.constraint(
      equalToConstant: attachmentsShown ? ComposerAttachmentTrayView.height : 0)
    let trayBottom = attachmentsTray.bottomAnchor.constraint(
      equalTo: topAnchor, constant: -Self.padding)
    attachmentsHeight = trayHeight
    attachmentsBottom = trayBottom
    NSLayoutConstraint.activate([
      attachmentsTray.leadingAnchor.constraint(equalTo: leadingAnchor),
      attachmentsTray.trailingAnchor.constraint(equalTo: trailingAnchor),
      trayBottom,
      trayHeight,
    ])

    let upperOffset = -(Self.padding + attachmentsSpace)

    host.addSubview(picker)
    picker.translatesAutoresizingMaskIntoConstraints = false
    pickerHeight?.isActive = false
    let listHeight = picker.heightAnchor.constraint(equalToConstant: 0)
    let pickerBottomAnchor = picker.bottomAnchor.constraint(
      equalTo: topAnchor, constant: upperOffset)
    pickerHeight = listHeight
    pickerBottom = pickerBottomAnchor
    NSLayoutConstraint.activate([
      picker.leadingAnchor.constraint(equalTo: leadingAnchor),
      picker.trailingAnchor.constraint(equalTo: trailingAnchor),
      pickerBottomAnchor,
      listHeight,
    ])

    host.addSubview(activity)
    activity.translatesAutoresizingMaskIntoConstraints = false
    let activityBottomAnchor = activity.bottomAnchor.constraint(
      equalTo: topAnchor, constant: upperOffset)
    activityBottom = activityBottomAnchor
    NSLayoutConstraint.activate([
      activity.leadingAnchor.constraint(equalTo: leadingAnchor),
      activity.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor),
      activityBottomAnchor,
    ])
  }

  func bringOverlayToFront() {
    guard let host = superview else {
      return
    }
    host.bringSubviewToFront(self)
    host.bringSubviewToFront(attachmentsTray)
    host.bringSubviewToFront(activity)
    host.bringSubviewToFront(picker)
  }

  private func clearHostConstraints() {
    screenSides = []
    screenJoinSides = []
    paneSides?.width.isActive = false
    paneSides = nil
    restCap = nil
    restBottom = nil
    keyboardBottom = []
  }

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

  private func cancelSideFrameAnimation() {
    guard let running = sideFrameAnimator else { return }
    sideFrameAnimationGeneration += 1
    sideFrameAnimator = nil
    running.stopAnimation(true)
  }

  /// Captures the current pane frame so a native split-divider drag or sidebar
  /// spring toggle can shift this composer synchronously in UIKit.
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

  private func placeSides(animateHorizontalChange: Bool = false) {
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
      NSLayoutConstraint.deactivate(screenJoinSides)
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
        if let join = self.state?.join {
          let pillWidth = min(availableWidth, self.targetJoinWidth(for: join))
          paneSides.leading.constant = paneLeft + (paneWidth - pillWidth) / 2
          paneSides.width.constant = pillWidth
        } else {
          paneSides.leading.constant = paneLeft + Self.inset
          paneSides.width.constant = availableWidth
        }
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
    if let join = state?.join {
      NSLayoutConstraint.deactivate(screenSides)
      screenJoinWidth?.constant = targetJoinWidth(for: join)
      NSLayoutConstraint.activate(screenJoinSides)
    } else {
      NSLayoutConstraint.deactivate(screenJoinSides)
      NSLayoutConstraint.activate(screenSides)
    }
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
    let follows = state?.frame == nil || isEditing
    restBottom?.isActive = !follows
    if follows {
      NSLayoutConstraint.activate(keyboardBottom)
    } else {
      NSLayoutConstraint.deactivate(keyboardBottom)
    }
    superview?.setNeedsLayout()
  }

  func apply(_ next: ComposerState) {
    let previous = state
    let switchedKey = previous?.key != next.key
    let switchedMode = (previous?.join != nil) != (next.join != nil)
    let shouldAnimateMorph =
      previous != nil
      && !switchedKey
      && switchedMode
      && window != nil
      && !UIAccessibility.isReduceMotionEnabled
    state = next

    if switchedKey {
      idleJoinWidth = nil
      textView.text = ""
      draggedHeight = nil
      if textView.isFirstResponder {
        textView.resignFirstResponder()
      }
    }
    if switchedMode {
      published = nil
    }
    if previous?.frame != next.frame {
      placeBottom()
    }

    if let join = next.join {
      applyJoinMode(
        join,
        next: next,
        shouldAnimateMorph: shouldAnimateMorph,
        resetVisibility: switchedMode || previous == nil
      )
      return
    }

    applyComposeMode(
      next,
      previousFrame: previous?.frame,
      switchedMode: switchedMode,
      shouldAnimateMorph: shouldAnimateMorph,
      resetVisibility: switchedMode || previous == nil
    )
  }

  private var composeControls: [UIView] {
    [textView, placeholder, addButton, secondaryButton, sendButton]
  }

  private func setComposeControls(alpha: CGFloat) {
    for control in composeControls {
      control.alpha = alpha
    }
  }

  private func setComposeControls(hidden: Bool) {
    for control in composeControls {
      control.isHidden = hidden
    }
  }

  private func configureComposeControls(for next: ComposerState) {
    let cameraAvailable = UIImagePickerController.isSourceTypeAvailable(.camera)
    let menuChildren = next.add
      .filter { $0.pick != "camera" || cameraAvailable }
      .map { item in
        UIAction(title: item.label, image: BarGlyphs.image(item.icon, size: 18)) { [weak self] _ in
          self?.choose(item)
        }
      }
    textView.isEditable = next.enabled
    placeholder.text = next.placeholder
    addButton.isHidden = next.add.isEmpty
    addButton.isEnabled = next.enabled && !next.add.isEmpty
    addButton.accessibilityLabel = next.addLabel
    addButton.menu = UIMenu(children: menuChildren)
    styleSecondary(next.secondaryAction, composerEnabled: next.enabled)
    sendButton.accessibilityLabel = next.sendLabel
    styleSend(enabled: next.enabled && next.canSend)
  }

  private func applyJoinMode(
    _ join: ComposerJoinState,
    next: ComposerState,
    shouldAnimateMorph: Bool,
    resetVisibility: Bool
  ) {
    if textView.isFirstResponder {
      textView.resignFirstResponder()
    }
    if isEditing {
      isEditing = false
      placeBottom()
    }
    draggedHeight = nil
    textView.isEditable = false
    grabber.alpha = 0

    if shouldAnimateMorph {
      runModeMorphAnimation(
        inJoinMode: true,
        prepare: {
          self.styleJoin(join, enabled: next.enabled)
          self.joinButton.alpha = 0
          self.joinButton.isHidden = false
        },
        picker: nil,
        activity: nil,
        attachments: [],
        completion: {
          guard self.state?.join != nil else {
            return
          }
          self.setComposeControls(hidden: true)
        }
      )
      return
    }

    if resetVisibility {
      morphGeneration += 1
      updateBackdropInteractivity(inJoinMode: true)
      joinButton.alpha = 1
      joinButton.isHidden = false
      setComposeControls(alpha: 0)
      setComposeControls(hidden: true)
    }
    styleJoin(join, enabled: next.enabled)
    placeSides(animateHorizontalChange: true)
    showAttachments([])
    showPicker(nil)
    showActivity(nil)
    refresh(animated: false)
  }

  private func applyComposeMode(
    _ next: ComposerState,
    previousFrame: ComposerFrame?,
    switchedMode: Bool,
    shouldAnimateMorph: Bool,
    resetVisibility: Bool
  ) {
    idleJoinWidth = nil
    let activeActivity = next.picker == nil ? next.activity : nil

    if shouldAnimateMorph {
      runModeMorphAnimation(
        inJoinMode: false,
        prepare: {
          self.configureComposeControls(for: next)
          self.setComposeControls(alpha: 0)
          self.textView.isHidden = false
          self.placeholder.isHidden = !self.textView.text.isEmpty
          self.addButton.isHidden = next.add.isEmpty
          self.secondaryButton.isHidden = next.secondaryAction == nil
          self.sendButton.isHidden = false
          self.joinButton.isHidden = false
        },
        picker: next.picker,
        activity: activeActivity,
        attachments: next.attachments,
        completion: {
          guard self.state?.join == nil else {
            return
          }
          self.joinButton.isHidden = true
        }
      )
      return
    }

    if resetVisibility {
      morphGeneration += 1
      updateBackdropInteractivity(inJoinMode: false)
      joinButton.alpha = 0
      joinButton.isHidden = true
      setComposeControls(alpha: 1)
      textView.isHidden = false
      addButton.isHidden = next.add.isEmpty
      secondaryButton.isHidden = next.secondaryAction == nil
      sendButton.isHidden = false
    }
    if switchedMode || previousFrame != next.frame {
      placeSides(animateHorizontalChange: !switchedMode && previousFrame != nil)
    }
    configureComposeControls(for: next)
    showQuote(next.quote)
    showAttachments(next.attachments)
    showPicker(next.picker)
    showActivity(activeActivity)
    refresh(animated: false)
  }

  private func runModeMorphAnimation(
    inJoinMode: Bool,
    prepare: () -> Void,
    picker: ComposerPicker?,
    activity: ComposerActivity?,
    attachments: [ComposerAttachment],
    completion: @escaping () -> Void
  ) {
    morphGeneration += 1
    let generation = morphGeneration
    UIView.performWithoutAnimation {
      prepare()
      self.superview?.layoutIfNeeded()
    }
    placeSides()
    heightConstraint?.constant = heights().drawn
    showQuote(inJoinMode ? nil : state?.quote)
    showAttachments(attachments)
    showPicker(picker)
    showActivity(activity)
    UIView.animate(
      withDuration: 0.38,
      delay: 0,
      usingSpringWithDamping: 0.86,
      initialSpringVelocity: 0,
      options: [.allowUserInteraction, .beginFromCurrentState]
    ) {
      self.updateBackdropInteractivity(inJoinMode: inJoinMode)
      self.superview?.layoutIfNeeded()
      self.joinButton.alpha = inJoinMode ? 1 : 0
      self.setComposeControls(alpha: inJoinMode ? 0 : 1)
    } completion: { _ in
      guard self.morphGeneration == generation else {
        return
      }
      completion()
    }
  }

  private func showPicker(_ next: ComposerPicker?) {
    let opening = picker.picker == nil && next != nil
    if let next { picker.apply(next) }
    superview?.layoutIfNeeded()
    let height = next == nil ? 0 : picker.preferredHeight
    if pickerHeight?.constant != height || opening {
      pickerHeight?.constant = height
      if opening { superview?.layoutIfNeeded() }
    }
    let shown = next != nil
    UIView.animate(withDuration: 0.18, delay: 0, options: [.beginFromCurrentState]) {
      self.picker.alpha = shown ? 1 : 0
    } completion: { _ in
      if !shown, self.state?.picker == nil { self.picker.apply(nil) }
    }
    publishMetrics()
  }

  /// The activity line gives way to the picker, which takes the same room.
  private func showActivity(_ next: ComposerActivity?) {
    if let next { activity.apply(next) }
    let shown = next != nil
    UIView.animate(withDuration: 0.18, delay: 0, options: [.beginFromCurrentState]) {
      self.activity.alpha = shown ? 1 : 0
    } completion: { _ in
      if !shown, self.activityShown == false { self.activity.apply(nil) }
    }
    activityShown = shown
    publishMetrics()
  }

  private func showQuote(_ next: ComposerQuotePreview?) {
    let shown = next != nil
    let visibilityChanged = shown != quoteShown
    if let next {
      quoteBar.apply(next)
      quoteBar.isHidden = false
    }
    quoteShown = shown
    refresh(animated: visibilityChanged)
    if visibilityChanged && window != nil && !UIAccessibility.isReduceMotionEnabled {
      UIView.animate(withDuration: 0.18, delay: 0, options: [.beginFromCurrentState]) {
        self.quoteBar.alpha = shown ? 1 : 0
      } completion: { _ in
        if !shown, self.quoteShown == false {
          self.quoteBar.isHidden = true
          self.quoteBar.apply(nil)
        }
      }
    } else {
      quoteBar.alpha = shown ? 1 : 0
      if !shown {
        quoteBar.isHidden = true
        quoteBar.apply(nil)
      }
    }
    publishMetrics()
  }

  private func updateFloatingOffsets() {
    let trayOffset = -Self.padding
    if attachmentsBottom?.constant != trayOffset {
      attachmentsBottom?.constant = trayOffset
    }
    let upperOffset = -(Self.padding + attachmentsSpace)
    if pickerBottom?.constant != upperOffset {
      pickerBottom?.constant = upperOffset
    }
    if activityBottom?.constant != upperOffset {
      activityBottom?.constant = upperOffset
    }
  }

  private func showAttachments(_ next: [ComposerAttachment]) {
    let shown = !next.isEmpty
    let visibilityChanged = shown != attachmentsShown
    attachmentsTray.apply(next)
    attachmentsShown = shown
    let height: CGFloat = shown ? ComposerAttachmentTrayView.height : 0
    if attachmentsHeight?.constant != height {
      attachmentsHeight?.constant = height
    }
    updateFloatingOffsets()
    if visibilityChanged && window != nil && !UIAccessibility.isReduceMotionEnabled {
      UIView.animate(withDuration: 0.18, delay: 0, options: [.beginFromCurrentState]) {
        self.attachmentsTray.alpha = shown ? 1 : 0
        self.superview?.layoutIfNeeded()
      }
    } else {
      attachmentsTray.alpha = shown ? 1 : 0
      superview?.setNeedsLayout()
    }
    publishMetrics()
  }

  private var activityShown = false
  private var attachmentsShown = false
  private var quoteShown = false

  /// Replaces the text the page holds for draft `key`.
  func setText(key: String, text: String, caret: Int, focus: Bool) {
    guard state?.key == key else { return }
    if textView.text != text {
      textView.text = text
      if text.isEmpty { draggedHeight = nil }
    }
    let length = (text as NSString).length
    textView.selectedRange = NSRange(location: min(max(caret, 0), length), length: 0)
    if focus, state?.join == nil, state?.enabled == true, !textView.isFirstResponder {
      textView.becomeFirstResponder()
    }
    refresh(animated: false)
  }

  /// Whether a tap on the page at `point` ends editing: any tap but one on
  /// the controls the page floats above the composer.
  func endsEditing(at point: CGPoint) -> Bool {
    guard textView.isFirstResponder, let state else { return false }
    return point.y < frame.minY - listSpace - state.accessoryHeight - Self.padding * 2
      || point.x < frame.minX || point.x > frame.maxX
  }

  func endEditing() { textView.resignFirstResponder() }

  /// Keeps the keyboard while a touch on the page's controls above the
  /// composer lasts: the page would otherwise take focus from it.
  func holdFocus(_ held: Bool, at point: CGPoint) {
    if held {
      textView.holdsFocus = textView.isFirstResponder && !endsEditing(at: point)
    } else {
      // The page takes focus as the touch ends, after this.
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
        self?.textView.holdsFocus = false
      }
    }
  }

  /// A web modal covers the page; native chrome cannot sit under its
  /// backdrop, so the composer leaves while one is open.
  func setBlocked(_ blocked: Bool) {
    self.blocked = blocked
    applyHidden()
  }

  /// The message-selection bar takes the composer's place while it shows.
  func setSteppedAside(_ aside: Bool) {
    steppedAside = aside
    applyHidden()
  }

  func setCutoutsActive(_ active: Bool) {
    cutoutsActive = active
    applyHidden()
  }

  private var blocked = false
  private var steppedAside = false
  private var cutoutsActive = false

  private func applyHidden() {
    let hidden = blocked || steppedAside
    if hidden, textView.isFirstResponder { textView.resignFirstResponder() }
    isHidden = hidden
    isUserInteractionEnabled = !hidden && !cutoutsActive
    picker.isHidden = hidden
    activity.isHidden = hidden
    attachmentsTray.isHidden = hidden
  }

  /// Takes the composer off screen and forgets its draft.
  func remove() {
    if textView.isFirstResponder { textView.resignFirstResponder() }
    if let key = state?.key {
      onEvent?(["kind": "metrics", "key": key, "rest": 0, "reserve": 0, "overlay": 0, "picker": 0])
    }
    state = nil
    morphGeneration += 1
    idleJoinWidth = nil
    updateBackdropInteractivity(inJoinMode: false)
    joinButton.alpha = 0
    joinButton.isHidden = true
    textView.alpha = 1
    textView.isHidden = false
    placeholder.alpha = 1
    addButton.alpha = 1
    addButton.isHidden = false
    secondaryButton.alpha = 1
    secondaryButton.isHidden = true
    sendButton.alpha = 1
    sendButton.isHidden = false
    textView.text = ""
    draggedHeight = nil
    isEditing = false
    transform = .identity
    picker.transform = .identity
    picker.alpha = 0
    picker.apply(nil)
    pickerHeight?.constant = 0
    picker.removeFromSuperview()
    activity.transform = .identity
    activity.alpha = 0
    activity.apply(nil)
    activityShown = false
    activity.removeFromSuperview()
    attachmentsTray.transform = .identity
    attachmentsTray.alpha = 0
    attachmentsTray.apply([])
    attachmentsShown = false
    attachmentsHeight?.constant = 0
    attachmentsTray.removeFromSuperview()
    quoteBar.alpha = 0
    quoteBar.isHidden = true
    quoteBar.apply(nil)
    quoteShown = false
    clearHostConstraints()
    removeFromSuperview()
    published = nil
  }

  // MARK: Layout

  private var font: UIFont { textView.font ?? .preferredFont(forTextStyle: .body) }
  private var joinTitleFont: UIFont {
    let pointSize = UIFont.preferredFont(forTextStyle: .callout).pointSize
    return UIFont.systemFont(ofSize: pointSize, weight: .semibold)
  }
  private var lineBox: CGFloat { ceil(font.lineHeight) + 16 }
  private var hasInsetQuote: Bool { quoteShown && state?.join == nil }
  private var collapsedBaseHeight: CGFloat { max(Self.button, lineBox) + Self.padding * 2 }
  private var collapsedHeight: CGFloat {
    guard hasInsetQuote else { return collapsedBaseHeight }
    return 10 + ComposerQuoteBarView.height + 2 + collapsedBaseHeight
  }
  private var joinHeight: CGFloat {
    max(Self.joinMinHeight, ceil(joinTitleFont.lineHeight) + Self.joinVerticalPadding)
  }
  private var expandedTextTop: CGFloat {
    hasInsetQuote ? (18 + ComposerQuoteBarView.height + 2) : Self.cardTop
  }
  private var cardChrome: CGFloat { expandedTextTop + Self.padding * 2 + Self.button }

  /// The text's height in the card when it follows its lines.
  private func autoTextHeight(width: CGFloat) -> CGFloat {
    let content = textView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
      .height
    let cap = ceil(font.lineHeight * Self.autoLines) + 16
    return min(max(content, lineBox), cap)
  }

  /// The tallest text a dragged card can hold, its top kept below the page's bar.
  private var maxTextHeight: CGFloat {
    guard let host = superview else { return lineBox }
    let bottom = frame.maxY > 0 ? frame.maxY : host.bounds.maxY - Self.padding
    return max(lineBox, bottom - max(topLimit, host.safeAreaInsets.top) - Self.padding - cardChrome)
  }

  private var textWidth: CGFloat { max(0, bounds.width - 32) }

  private func heights() -> (drawn: CGFloat, reserve: CGFloat) {
    if state?.join != nil {
      return (joinHeight, joinHeight)
    }
    if !isEditing {
      return (collapsedHeight, collapsedHeight)
    }
    let auto = autoTextHeight(width: textWidth) + cardChrome
    let dragged = draggedHeight.map { min($0, maxTextHeight) + cardChrome }
    return (dragged ?? auto, auto)
  }

  private func refresh(animated: Bool) {
    placeholder.isHidden = state?.join != nil || !textView.text.isEmpty
    let (drawn, _) = heights()
    guard heightConstraint?.constant != drawn || animated else {
      setNeedsLayout()
      return
    }
    heightConstraint?.constant = drawn
    guard animated, window != nil, !UIAccessibility.isReduceMotionEnabled else {
      superview?.setNeedsLayout()
      return
    }
    UIView.animate(
      withDuration: 0.38, delay: 0, usingSpringWithDamping: 0.86, initialSpringVelocity: 0,
      options: [.allowUserInteraction, .beginFromCurrentState]
    ) {
      self.superview?.layoutIfNeeded()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    backdrop.frame = bounds
    let inJoinMode = state?.join != nil
    let expandedCard = !inJoinMode && isEditing
    let cardShape = expandedCard || hasInsetQuote
    if #available(iOS 26.0, *) {
      if cardShape {
        backdrop.cornerConfiguration = .uniformCorners(radius: .fixed(Self.cardRadius))
      } else {
        backdrop.cornerConfiguration = .capsule()
      }
    } else {
      backdrop.layer.cornerRadius = cardShape ? Self.cardRadius : bounds.height / 2
      backdrop.clipsToBounds = true
    }
    joinButton.frame = bounds
    let pad = Self.padding
    let side = Self.button
    let buttonsY: CGFloat
    if expandedCard {
      buttonsY = bounds.height - pad - side
    } else if hasInsetQuote {
      let rowTop = 10 + ComposerQuoteBarView.height + 2
      buttonsY = rowTop + (collapsedBaseHeight - side) / 2
    } else {
      buttonsY = (bounds.height - side) / 2
    }
    let hasAdd = !inJoinMode && !(state?.add.isEmpty ?? true)
    let hasSecondary = !inJoinMode && state?.secondaryAction != nil
    let secondaryGap: CGFloat = 6
    addButton.isHidden = !hasAdd
    secondaryButton.isHidden = !hasSecondary
    addButton.frame = CGRect(x: pad, y: buttonsY, width: side, height: side)
    sendButton.frame = CGRect(x: bounds.width - pad - side, y: buttonsY, width: side, height: side)
    if hasSecondary {
      secondaryButton.frame = CGRect(
        x: sendButton.frame.minX - secondaryGap - side,
        y: buttonsY,
        width: side,
        height: side
      )
    }
    if expandedCard {
      if hasInsetQuote {
        quoteBar.frame = CGRect(
          x: 12,
          y: 18,
          width: max(0, bounds.width - 24),
          height: ComposerQuoteBarView.height
        )
      }
      textView.frame = CGRect(
        x: 16,
        y: expandedTextTop,
        width: textWidth,
        height: max(0, buttonsY - pad - expandedTextTop)
      )
      grabber.frame = CGRect(x: (bounds.width - 36) / 2, y: 6, width: 36, height: 5)
    } else {
      let rowTop: CGFloat
      if hasInsetQuote {
        quoteBar.frame = CGRect(
          x: 10,
          y: 10,
          width: max(0, bounds.width - 20),
          height: ComposerQuoteBarView.height
        )
        rowTop = 10 + ComposerQuoteBarView.height + 2
      } else {
        rowTop = 0
      }
      let x = hasAdd ? (pad + side + pad) : 16
      let trailing = hasSecondary ? (pad + side + secondaryGap + side + pad) : (pad + side + pad)
      let rowHeight = hasInsetQuote ? collapsedBaseHeight : bounds.height
      textView.frame = CGRect(
        x: x,
        y: rowTop + (rowHeight - lineBox) / 2,
        width: max(0, bounds.width - x - trailing),
        height: lineBox
      )
    }
    textView.isScrollEnabled = true
    grabber.alpha = expandedCard ? 1 : 0
    placeholder.frame = CGRect(
      x: textView.frame.minX,
      y: textView.frame.minY + 8,
      width: textView.frame.width,
      height: ceil(font.lineHeight)
    )
    publishMetrics()
  }

  /// The composer's distance up from the host's bottom with the keyboard down;
  /// in a pane that ends above the window (iPad's frame), as far in from the
  /// pane's end as from its sides.
  private var restInset: CGFloat {
    let home = max(Self.padding, (superview?.safeAreaInsets.bottom ?? 0) - Self.homeOverlap)
    guard let frame = state?.frame, frame.bottom > 0 else { return home }
    return max(home, frame.bottom + Self.inset)
  }

  /// Tells the page where the composer's top is; the host calls this after
  /// each layout pass, as the keyboard moves the composer without resizing it.
  func publishMetrics() {
    guard let host = superview, let key = state?.key else {
      return
    }
    let bottom = host.bounds.maxY - frame.maxY
    let restingHeight = state?.join != nil ? joinHeight : collapsedHeight
    let rest = restInset + restingHeight
    // Attachments and the activity line stay visible until sent or finished, so
    // the message stream clears both; the `@`/`#` picker is transient and floats
    // over messages instead.
    let lastingActivity = activityShown && state?.picker == nil ? ComposerActivityView.height + Self.padding : 0
    let lasting = attachmentsSpace + lastingActivity
    let next = [rest, bottom + heights().reserve + lasting, bottom + frame.height, listSpace]
    guard published != next else { return }
    published = next
    onEvent?([
      "kind": "metrics", "key": key, "rest": next[0], "reserve": next[1], "overlay": next[2],
      "picker": next[3],
    ])
  }

  private var attachmentsSpace: CGFloat {
    attachmentsShown ? ComposerAttachmentTrayView.height + Self.padding : 0
  }

  /// The room attachments plus the picker or activity line take over the composer.
  private var listSpace: CGFloat {
    let upper: CGFloat
    if state?.picker != nil {
      upper = (pickerHeight?.constant ?? 0) + Self.padding
    } else {
      upper = activityShown ? ComposerActivityView.height + Self.padding : 0
    }
    return attachmentsSpace + upper
  }

  // MARK: Editing

  @objc private func tapped(_ tap: UITapGestureRecognizer) {
    if state?.join != nil {
      return
    }
    guard state?.enabled == true, !textView.isFirstResponder else {
      return
    }
    for button in [addButton, secondaryButton, sendButton]
    where !button.isHidden && button.frame.contains(tap.location(in: self)) {
      return
    }
    if hasInsetQuote, quoteBar.frame.contains(tap.location(in: self)) {
      return
    }
    textView.becomeFirstResponder()
  }

  func textViewDidBeginEditing(_ textView: UITextView) {
    isEditing = true
    placeBottom()
    refresh(animated: true)
  }

  func textViewDidEndEditing(_ textView: UITextView) {
    isEditing = false
    placeBottom()
    refresh(animated: true)
    textView.setContentOffset(.zero, animated: false)
  }

  func textViewDidChange(_ textView: UITextView) {
    report()
    refresh(animated: false)
  }

  func textViewDidChangeSelection(_ textView: UITextView) {
    if textView.isFirstResponder { report() }
  }

  private func report() {
    guard let state else { return }
    onEvent?([
      "kind": "change", "key": state.key, "text": textView.text ?? "",
      "caret": textView.selectedRange.location + textView.selectedRange.length,
      "composing": textView.markedTextRange != nil,
    ])
  }

  /// A hardware keyboard's Return sends, as on the desktop, or picks the
  /// first candidate while the picker lists some; Shift-Return adds a line.
  private func hardwareReturn() {
    if textView.markedTextRange != nil {
      textView.unmarkText()
      return
    }
    if let key = state?.key, let first = state?.picker?.rows.first {
      onEvent?(["kind": "pick", "key": key, "id": first.id])
      return
    }
    send()
  }

  private func send() {
    guard let state, state.enabled, state.canSend else { return }
    // Marked text is not yet part of the draft the page holds.
    textView.unmarkText()
    onEvent?([
      "kind": "send", "key": state.key, "text": textView.text ?? "",
      "caret": textView.selectedRange.location + textView.selectedRange.length,
    ])
  }

  private func triggerSecondaryAction() {
    guard let state, state.enabled, let action = state.secondaryAction, action.enabled else { return }
    textView.unmarkText()
    onEvent?([
      "kind": "secondaryAction",
      "key": state.key,
      "id": action.id,
      "text": textView.text ?? "",
      "caret": textView.selectedRange.location + textView.selectedRange.length,
    ])
  }

  private func styleSecondary(_ action: ComposerSecondaryAction?, composerEnabled: Bool) {
    guard let action else {
      secondaryButton.isHidden = true
      secondaryButton.isEnabled = false
      return
    }
    let enabled = composerEnabled && action.enabled
    var configuration = UIButton.Configuration.filled()
    configuration.cornerStyle = .capsule
    let background = UIColor.tertiarySystemFill.resolvedColor(with: traitCollection)
    let foreground = (enabled ? UIColor.label : .tertiaryLabel).resolvedColor(with: traitCollection)
    if let glyph = BarGlyphs.image(action.icon, size: 16) {
      configuration.image = glyph.withTintColor(foreground, renderingMode: .alwaysOriginal)
    }
    configuration.baseBackgroundColor = background
    secondaryButton.configuration = configuration
    secondaryButton.accessibilityLabel = action.label
    secondaryButton.isEnabled = enabled
    secondaryButton.isHidden = state?.join != nil
  }

  private func styleSend(enabled: Bool) {
    var configuration = UIButton.Configuration.filled()
    configuration.cornerStyle = .capsule
    // Colours resolved here and drawn as is: the glass treats a template
    // glyph as vibrant and greys it, so a live arrow read as disabled.
    let background = (enabled ? UIColor.label : .tertiarySystemFill).resolvedColor(
      with: traitCollection)
    let foreground = (enabled ? UIColor.systemBackground : .tertiaryLabel).resolvedColor(
      with: traitCollection)
    configuration.image = UIImage(
      systemName: "arrow.up",
      withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold)
    )?.withTintColor(foreground, renderingMode: .alwaysOriginal)
    configuration.baseBackgroundColor = background
    sendButton.configuration = configuration
    sendButton.isEnabled = enabled
    sendEnabled = enabled
  }

  private func triggerJoin() {
    guard let state,
          let join = state.join,
          state.enabled,
          !join.busy
    else {
      return
    }
    onEvent?([
      "kind": "join",
      "key": state.key,
    ])
  }

  private func updateBackdropInteractivity(inJoinMode: Bool) {
    if #available(iOS 26.0, *) {
      let glass = UIGlassEffect(style: .regular)
      glass.isInteractive = inJoinMode
      backdrop.effect = glass
    }
  }

  private func targetJoinWidth(for join: ComposerJoinState) -> CGFloat {
    let measured = preferredJoinWidth(for: join)
    if join.busy {
      return max(measured, idleJoinWidth ?? measured)
    }
    idleJoinWidth = measured
    return measured
  }

  private func preferredJoinWidth(for join: ComposerJoinState) -> CGFloat {
    let titleFont = joinTitleFont
    let labelWidth = ceil(
      (join.label as NSString).size(withAttributes: [.font: titleFont]).width
    )
    let indicatorSpace: CGFloat = join.busy ? Self.joinSpinnerAllowance : 0
    let naturalWidth = labelWidth + Self.joinHorizontalInset * 2 + indicatorSpace
    let fittedWidth = ceil(
      joinButton.sizeThatFits(CGSize(width: 10_000, height: joinHeight)).width
    )
    return max(Self.joinMinWidth, max(naturalWidth, fittedWidth) + 2)
  }

  private func styleJoin(_ join: ComposerJoinState?, enabled: Bool) {
    guard let join else {
      joinButton.isHidden = true
      return
    }
    joinButton.isHidden = false
    joinButton.accessibilityLabel = join.label
    joinButton.isEnabled = enabled && !join.busy
    applyJoinConfiguration(to: joinButton, join: join, enabled: enabled)
  }

  private func applyJoinConfiguration(
    to button: UIButton,
    join: ComposerJoinState,
    enabled: Bool
  ) {
    let live = enabled && !join.busy
    let baseForeground = (live ? UIColor.label : UIColor.secondaryLabel)
      .resolvedColor(with: traitCollection)
    let foreground: UIColor
    if live && button.isHighlighted {
      foreground = baseForeground.withAlphaComponent(0.55)
    } else {
      foreground = baseForeground
    }
    let titleFont = joinTitleFont
    var background = UIBackgroundConfiguration.clear()
    background.backgroundColor = .clear
    var configuration = UIButton.Configuration.plain()
    configuration.background = background
    configuration.baseForegroundColor = foreground
    configuration.attributedTitle = AttributedString(
      join.label,
      attributes: AttributeContainer([
        .font: titleFont,
        .foregroundColor: foreground,
      ])
    )
    configuration.titleAlignment = .center
    configuration.titleLineBreakMode = .byTruncatingTail
    configuration.contentInsets = NSDirectionalEdgeInsets(
      top: 0,
      leading: Self.joinHorizontalInset,
      bottom: 0,
      trailing: Self.joinHorizontalInset
    )
    if join.busy {
      configuration.showsActivityIndicator = true
      configuration.imagePlacement = .leading
      configuration.imagePadding = 8
      configuration.activityIndicatorColorTransformer = UIConfigurationColorTransformer { _ in
        foreground
      }
    } else {
      configuration.showsActivityIndicator = false
      configuration.image = nil
    }
    button.configuration = configuration
  }

  private var sendEnabled = false

  override func traitCollectionDidChange(_ previous: UITraitCollection?) {
    super.traitCollectionDidChange(previous)
    let appearanceChanged = previous?.userInterfaceStyle != traitCollection.userInterfaceStyle
    let sizeCategoryChanged =
      previous?.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory
    if appearanceChanged || sizeCategoryChanged {
      styleSend(enabled: sendEnabled)
      if let state {
        styleSecondary(state.secondaryAction, composerEnabled: state.enabled)
      }
      if let state, let join = state.join {
        if sizeCategoryChanged {
          idleJoinWidth = nil
        }
        styleJoin(join, enabled: state.enabled)
        placeSides()
        refresh(animated: false)
      }
    }
  }


  // MARK: Grabber

  /// Where the touch began: a pan begins only after it has moved.
  private var touchStart: CGFloat = .infinity

  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    if recognizer is UIPanGestureRecognizer { touchStart = touch.location(in: self).y }
    return true
  }

  override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    guard recognizer is UIPanGestureRecognizer else {
      return super.gestureRecognizerShouldBegin(recognizer)
    }
    if state?.join != nil {
      return false
    }
    return isEditing && touchStart < Self.grabberZone
  }

  @objc private func drag(_ pan: UIPanGestureRecognizer) {
    let translation = pan.translation(in: self).y
    switch pan.state {
    case .began:
      dragStart = draggedHeight ?? autoTextHeight(width: textWidth)
    case .changed:
      draggedHeight = min(max(dragStart - translation, lineBox), maxTextHeight)
      heightConstraint?.constant = heights().drawn
      superview?.layoutIfNeeded()
    case .ended, .cancelled:
      let velocity = pan.velocity(in: self).y
      if velocity > 900 && translation > 40 {
        textView.resignFirstResponder()
        return
      }
      if let dragged = draggedHeight, dragged < lineBox + Self.snapDistance {
        draggedHeight = nil
      }
      refresh(animated: true)
    default:
      break
    }
  }

  // MARK: Add

  private func choose(_ item: ComposerMenuItem) {
    guard let state else { return }
    switch item.pick {
    case "photos": pickPhotos()
    case "camera": takePhoto()
    case "files": pickFiles()
    default: onEvent?(["kind": "add", "key": state.key, "id": item.id])
    }
  }

  private func present(_ controller: UIViewController) {
    guard let presenter, presenter.presentedViewController == nil else { return }
    presenter.present(controller, animated: true)
  }

  private func pickPhotos() {
    var configuration = PHPickerConfiguration()
    configuration.filter = .any(of: [.images, .videos])
    configuration.selectionLimit = 0
    configuration.preferredAssetRepresentationMode = .compatible
    let picker = PHPickerViewController(configuration: configuration)
    picker.delegate = self
    present(picker)
  }

  private func takePhoto() {
    let picker = UIImagePickerController()
    picker.sourceType = .camera
    picker.delegate = self
    present(picker)
  }

  nonisolated func imagePickerController(
    _ picker: UIImagePickerController,
    didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
  ) {
    let image = info[.originalImage] as? UIImage
    Task { @MainActor in
      picker.dismiss(animated: true)
      guard let key = state?.key, let image else { return }
      let maxBytes = state?.maxAttachmentBytes
      let id = UUID().uuidString
      announce([(id, "photo.jpg", "image/jpeg")], key: key)
      let outcome = await Task.detached(priority: .userInitiated) {
        Self.stageImageData(
          id: id, name: "photo.jpg", type: "image/jpeg",
          data: image.jpegData(compressionQuality: 0.85), maxBytes: maxBytes)
      }.value
      deliverStaged(outcome, id: id, key: key)
    }
  }

  nonisolated func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
    Task { @MainActor in picker.dismiss(animated: true) }
  }

  private func pickFiles() {
    let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
    picker.allowsMultipleSelection = true
    picker.delegate = self
    present(picker)
  }

  nonisolated func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    Task { @MainActor in
      picker.dismiss(animated: true)
      guard let key = state?.key, !results.isEmpty else { return }
      let maxBytes = state?.maxAttachmentBytes
      // Cards first: reading a photo or video (from iCloud, at full size) can take a
      // while, and a card that waits for it reads as a stalled tap.
      let chosen = results.map { (id: UUID().uuidString, provider: $0.itemProvider) }
      announce(
        chosen.map { ($0.id, $0.provider.suggestedName ?? "image", Self.imageType($0.provider)) },
        key: key)
      for item in chosen {
        let outcome = await Self.load(item.provider, id: item.id, maxBytes: maxBytes)
        deliverStaged(outcome, id: item.id, key: key)
      }
    }
  }

  /// The picked photo or video's MIME type as the picker reports it, before it is read.
  private nonisolated static func imageType(_ provider: NSItemProvider) -> String {
    let types = provider.registeredTypeIdentifiers.compactMap(UTType.init)
    if let movie = types.first(where: { $0.conforms(to: .movie) }) {
      return movie.preferredMIMEType ?? "video/mp4"
    }
    return types.first { $0.conforms(to: .image) }?.preferredMIMEType ?? "image/jpeg"
  }

  private func announce(_ files: [(id: String, name: String, type: String)], key: String) {
    guard state?.key == key else { return }
    onEvent?([
      "kind": "filesPending", "key": key,
      "files": files.map { ["id": $0.id, "name": $0.name, "type": $0.type] },
    ])
  }

  private func fail(_ ids: [String], reason: String? = nil, key: String) {
    guard state?.key == key else { return }
    var event: [String: Any] = ["kind": "filesFailed", "key": key, "ids": ids]
    if let reason { event["reason"] = reason }
    onEvent?(event)
  }

  private enum StageOutcome: Sendable {
    case staged(ComposerFile)
    case tooLarge
    case failed
  }

  private func deliverStaged(_ outcome: StageOutcome, id: String, key: String) {
    switch outcome {
    case .staged(let file):
      if state?.key == key {
        sendFiles([file], key: key)
      } else {
        StagedUploadStore.shared.release([file.nativeRef])
      }
    case .tooLarge:
      fail([id], reason: "too_large", key: key)
    case .failed:
      fail([id], key: key)
    }
  }

  private func handlePastedImages(_ images: [UIImage]) {
    guard let key = state?.key, !images.isEmpty else { return }
    let maxBytes = state?.maxAttachmentBytes
    let entries = images.enumerated().map { index, image in
      (id: UUID().uuidString, name: "pasted-image-\(index + 1).png", image: image)
    }
    announce(entries.map { ($0.id, $0.name, "image/png") }, key: key)
    Task { @MainActor in
      for entry in entries {
        let outcome = await Task.detached(priority: .userInitiated) {
          Self.stageImageData(
            id: entry.id, name: entry.name, type: "image/png",
            data: entry.image.pngData(), maxBytes: maxBytes)
        }.value
        deliverStaged(outcome, id: entry.id, key: key)
      }
    }
  }

  private nonisolated static func stageImageData(
    id: String, name: String, type: String, data: Data?, maxBytes: Int?
  ) -> StageOutcome {
    guard let data else { return .failed }
    do {
      let staged = try StagedUploadStore.shared.stage(data: data, maxBytes: maxBytes)
      let preview = Self.imageThumbnailDataUrl(at: staged.url)
      return .staged(
        ComposerFile(
          id: id, name: name, type: type, size: staged.size, nativeRef: staged.ref,
          previewDataUrl: preview))
    } catch StagedUploadError.fileTooLarge {
      return .tooLarge
    } catch {
      return .failed
    }
  }

  private nonisolated static func load(
    _ provider: NSItemProvider, id: String, maxBytes: Int?
  ) async -> StageOutcome {
    let isMovie = provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier)
    let typeIdentifier = isMovie ? UTType.movie.identifier : UTType.image.identifier
    let fallbackBase = isMovie ? "video" : "image"
    return await withCheckedContinuation { continuation in
      provider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { url, _ in
        guard let url else {
          continuation.resume(returning: .failed)
          return
        }
        do {
          let staged = try StagedUploadStore.shared.stage(copyingFrom: url, maxBytes: maxBytes)
          let utType = UTType(filenameExtension: url.pathExtension)
          let mime = utType?.preferredMIMEType ?? (isMovie ? "video/mp4" : "image/jpeg")
          let base = provider.suggestedName ?? fallbackBase
          let ext = url.pathExtension
          let name =
            ext.isEmpty || base.lowercased().hasSuffix("." + ext.lowercased())
            ? base
            : base + "." + ext
          // Read the preview from the picker's source URL rather than `staged.url`:
          // `StagedUploadStore` stores staged bytes as `<uuid>.bin`, and `AVURLAsset`
          // rejects `.bin` containers unless a media path extension or MIME override
          // identifies the format.
          let preview = Self.previewThumbnailDataUrl(at: url, mime: mime)
          continuation.resume(
            returning: .staged(
              ComposerFile(
                id: id, name: name, type: mime, size: staged.size, nativeRef: staged.ref,
                previewDataUrl: preview)))
        } catch StagedUploadError.fileTooLarge {
          continuation.resume(returning: .tooLarge)
        } catch {
          continuation.resume(returning: .failed)
        }
      }
    }
  }

  nonisolated func documentPicker(
    _ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]
  ) {
    Task { @MainActor in
      guard let key = state?.key, !urls.isEmpty else { return }
      let maxBytes = state?.maxAttachmentBytes
      let entries = urls.map { url in
        (
          id: UUID().uuidString,
          url: url,
          name: url.lastPathComponent,
          type: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? ""
        )
      }
      announce(entries.map { ($0.id, $0.name, $0.type) }, key: key)
      for entry in entries {
        let outcome = await Task.detached(priority: .userInitiated) { () -> StageOutcome in
          do {
            let staged = try StagedUploadStore.shared.stage(
              copyingFrom: entry.url, maxBytes: maxBytes)
            let preview = Self.previewThumbnailDataUrl(at: entry.url, mime: entry.type)
            return .staged(
              ComposerFile(
                id: entry.id, name: entry.name, type: entry.type, size: staged.size,
                nativeRef: staged.ref, previewDataUrl: preview))
          } catch StagedUploadError.fileTooLarge {
            return .tooLarge
          } catch {
            return .failed
          }
        }.value
        deliverStaged(outcome, id: entry.id, key: key)
      }
    }
  }

  private nonisolated static func previewThumbnailDataUrl(at url: URL, mime: String) -> String? {
    if mime.hasPrefix("image/") {
      return imageThumbnailDataUrl(at: url)
    }
    if mime.hasPrefix("video/") {
      return videoThumbnailDataUrl(at: url, mime: mime)
    }
    return nil
  }

  /// Downsamples an on-disk image straight to a tiny JPEG data URL via ImageIO
  /// without decoding the full-resolution bitmap into memory.
  private nonisolated static func imageThumbnailDataUrl(at url: URL) -> String? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceThumbnailMaxPixelSize: 192,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    else { return nil }
    let image = UIImage(cgImage: cgImage)
    guard let jpeg = image.jpegData(compressionQuality: 0.72) else { return nil }
    return "data:image/jpeg;base64,\(jpeg.base64EncodedString())"
  }

  /// Extracts a compact first-frame JPEG poster for a local video file.
  private nonisolated static func videoThumbnailDataUrl(at url: URL, mime: String) -> String? {
    var cgImage = copyVideoPosterImage(at: url, options: nil)
    if cgImage == nil, #available(iOS 17.0, *), !mime.isEmpty {
      cgImage = copyVideoPosterImage(at: url, options: [AVURLAssetOverrideMIMETypeKey: mime])
    }
    guard let cgImage else {
      return nil
    }
    let image = UIImage(cgImage: cgImage)
    guard let jpeg = image.jpegData(compressionQuality: 0.72) else {
      return nil
    }
    return "data:image/jpeg;base64,\(jpeg.base64EncodedString())"
  }

  private nonisolated static func copyVideoPosterImage(
    at url: URL,
    options: [String: Any]?
  ) -> CGImage? {
    let asset = AVURLAsset(url: url, options: options)
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: 192, height: 192)
    return try? generator.copyCGImage(at: .zero, actualTime: nil)
  }

  private func sendFiles(_ files: [ComposerFile], key: String? = nil) {
    guard let state, key == nil || key == state.key, !files.isEmpty else {
      StagedUploadStore.shared.release(files.map(\.nativeRef))
      return
    }
    onEvent?([
      "kind": "files", "key": state.key,
      "files": files.map { file in
        var entry: [String: Any] = [
          "name": file.name,
          "type": file.type,
          "size": file.size,
          "nativeRef": file.nativeRef,
        ]
        if let id = file.id { entry["id"] = id }
        if let preview = file.previewDataUrl { entry["previewDataUrl"] = preview }
        return entry
      },
    ])
  }
}

struct ComposerFile: Sendable {
  /// Set when the file was announced in `filesPending` first.
  var id: String? = nil
  let name, type: String
  let size: Int
  let nativeRef: String
  let previewDataUrl: String?
}

/// Pasted images become attachments; text pastes as usual.
final class ComposerTextView: UITextView {
  var onPasteImages: (([UIImage]) -> Void)?
  var onReturn: (() -> Void)?

  override var keyCommands: [UIKeyCommand]? {
    let command = UIKeyCommand(input: "\r", modifierFlags: [], action: #selector(pressedReturn))
    command.wantsPriorityOverSystemBehavior = true
    return [command]
  }

  @objc private func pressedReturn() { onReturn?() }
  /// The page takes focus on any tap; one on the controls above the composer
  /// must leave the keyboard where it is.
  var holdsFocus = false

  override func resignFirstResponder() -> Bool {
    return holdsFocus ? false : super.resignFirstResponder()
  }

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(paste(_:)), UIPasteboard.general.hasImages { return true }
    return super.canPerformAction(action, withSender: sender)
  }

  override func paste(_ sender: Any?) {
    let board = UIPasteboard.general
    guard !board.hasStrings, board.hasImages else {
      super.paste(sender)
      return
    }
    let images = board.images ?? []
    if !images.isEmpty {
      onPasteImages?(images)
    }
  }
}

/// Compact floating quote-reply bar above the native composer capsule:
/// Avatar + Author + truncated excerpt + dismiss button (no vertical bar).
@MainActor
private final class ComposerQuoteBarView: UIView {
  static let height: CGFloat = 32

  var onCancel: (() -> Void)?

  private let avatarView = UIImageView()
  private let initialLabel = UILabel()
  private let authorLabel = UILabel()
  private let excerptLabel = UILabel()
  private let cancelButton = UIButton(type: .system)
  private var avatarTask: Task<Void, Never>?
  private var currentAvatarPath: String?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .tertiarySystemFill
    layer.cornerRadius = 14
    layer.cornerCurve = .continuous
    clipsToBounds = true

    avatarView.contentMode = .scaleAspectFill
    avatarView.clipsToBounds = true
    avatarView.layer.cornerRadius = 9
    avatarView.backgroundColor = .secondarySystemFill
    avatarView.translatesAutoresizingMaskIntoConstraints = false

    initialLabel.font = .systemFont(ofSize: 10, weight: .semibold)
    initialLabel.textColor = .secondaryLabel
    initialLabel.textAlignment = .center
    initialLabel.translatesAutoresizingMaskIntoConstraints = false
    avatarView.addSubview(initialLabel)
    NSLayoutConstraint.activate([
      initialLabel.centerXAnchor.constraint(equalTo: avatarView.centerXAnchor),
      initialLabel.centerYAnchor.constraint(equalTo: avatarView.centerYAnchor),
    ])

    authorLabel.font = .systemFont(ofSize: 12.5, weight: .semibold)
    authorLabel.textColor = .label
    authorLabel.setContentHuggingPriority(.required, for: .horizontal)
    authorLabel.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)

    excerptLabel.font = .systemFont(ofSize: 12.5, weight: .regular)
    excerptLabel.textColor = .secondaryLabel
    excerptLabel.lineBreakMode = .byTruncatingTail
    excerptLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)
    excerptLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

    let symbolConfig = UIImage.SymbolConfiguration(pointSize: 11, weight: .semibold)
    cancelButton.setImage(UIImage(systemName: "xmark", withConfiguration: symbolConfig), for: .normal)
    cancelButton.tintColor = .secondaryLabel
    cancelButton.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
    cancelButton.translatesAutoresizingMaskIntoConstraints = false

    let stack = UIStackView(arrangedSubviews: [avatarView, authorLabel, excerptLabel, cancelButton])
    stack.axis = .horizontal
    stack.alignment = .center
    stack.spacing = 6
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([
      avatarView.widthAnchor.constraint(equalToConstant: 18),
      avatarView.heightAnchor.constraint(equalToConstant: 18),
      cancelButton.widthAnchor.constraint(equalToConstant: 24),
      cancelButton.heightAnchor.constraint(equalToConstant: 24),
      stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
      stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -6),
      stack.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
  }

  required init?(coder: NSCoder) { nil }

  deinit { avatarTask?.cancel() }

  func apply(_ quote: ComposerQuotePreview?) {
    guard let quote else {
      avatarTask?.cancel()
      avatarTask = nil
      currentAvatarPath = nil
      avatarView.image = nil
      authorLabel.text = nil
      excerptLabel.text = nil
      return
    }
    let hasAuthor = !quote.authorName.isEmpty
    avatarView.isHidden = !hasAuthor
    authorLabel.isHidden = !hasAuthor
    authorLabel.text = quote.authorName
    initialLabel.text = quote.authorInitial
    excerptLabel.text = quote.excerpt
    excerptLabel.isHidden = quote.excerpt.isEmpty
    cancelButton.accessibilityLabel = quote.cancelLabel

    let path = quote.authorAvatarPath
    if path != currentAvatarPath {
      avatarTask?.cancel()
      avatarTask = nil
      currentAvatarPath = path
      if let path, !path.isEmpty {
        if let cached = SilverhandMediaCache.shared.cachedImage(for: path) {
          avatarView.image = cached
          initialLabel.isHidden = true
        } else {
          avatarView.image = nil
          initialLabel.isHidden = false
          avatarTask = Task { [weak self] in
            if let loaded = await SilverhandMediaCache.shared.loadImage(path: path),
              !Task.isCancelled
            {
              self?.avatarView.image = loaded
              self?.initialLabel.isHidden = true
            }
          }
        }
      } else {
        avatarView.image = nil
        initialLabel.isHidden = false
      }
    }
  }

  @objc private func cancelTapped() {
    onCancel?()
  }
}
