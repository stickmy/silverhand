import SilverhandNative
import UIKit

/// Shared native draggable split divider used for both the Sidebar↔Primary seam
/// and Primary↔SidePanel seams on iPad and unfolded iPhone Duo.
@MainActor
final class SilverhandSplitDividerView: UIView {
  static let hitWidth: CGFloat = 20

  let dividerKey: String?
  var onDragBegin: (() -> Void)?
  var onDragChange: ((CGFloat) -> Void)?
  var onDragEnd: ((Bool) -> Void)?

  private let hairlineView = UIView()
  private let gripView = UIView()
  private var hostConstraints: [NSLayoutConstraint] = []
  private var centerXConstraint: NSLayoutConstraint?
  private var topConstraint: NSLayoutConstraint?
  private var bottomConstraint: NSLayoutConstraint?
  private weak var anchoredView: UIView?
  private var dragBaseX: CGFloat?

  init(key: String? = nil, showsHairline: Bool = false) {
    self.dividerKey = key
    super.init(frame: .zero)
    backgroundColor = .clear
    isExclusiveTouch = true

    hairlineView.translatesAutoresizingMaskIntoConstraints = false
    hairlineView.isUserInteractionEnabled = false
    hairlineView.backgroundColor = .separator
    hairlineView.isHidden = !showsHairline
    addSubview(hairlineView)

    gripView.translatesAutoresizingMaskIntoConstraints = false
    gripView.isUserInteractionEnabled = false
    gripView.backgroundColor = .tertiaryLabel
    gripView.layer.cornerRadius = 2
    gripView.alpha = 0
    addSubview(gripView)

    NSLayoutConstraint.activate([
      hairlineView.centerXAnchor.constraint(equalTo: centerXAnchor),
      hairlineView.topAnchor.constraint(equalTo: topAnchor),
      hairlineView.bottomAnchor.constraint(equalTo: bottomAnchor),
      hairlineView.widthAnchor.constraint(equalToConstant: 1),
      gripView.centerXAnchor.constraint(equalTo: centerXAnchor),
      gripView.centerYAnchor.constraint(equalTo: centerYAnchor),
      gripView.widthAnchor.constraint(equalToConstant: 4),
      gripView.heightAnchor.constraint(equalToConstant: 32),
    ])

    let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
    pan.maximumNumberOfTouches = 1
    addGestureRecognizer(pan)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  var isHairlineHidden: Bool {
    hairlineView.isHidden
  }

  /// Anchors the divider to the trailing seam of a docked sidebar list view.
  func install(in host: UIView, trailingOf list: UIView, dock: ChatListDock) {
    if superview !== host || anchoredView !== list {
      clearHostConstraints()
      removeFromSuperview()
      translatesAutoresizingMaskIntoConstraints = false
      host.addSubview(self)
      let centerX = centerXAnchor.constraint(
        equalTo: list.trailingAnchor, constant: CGFloat(dock.gap) / 2)
      let constraints = [
        centerX,
        topAnchor.constraint(equalTo: list.topAnchor),
        bottomAnchor.constraint(equalTo: list.bottomAnchor),
        widthAnchor.constraint(equalToConstant: Self.hitWidth),
      ]
      NSLayoutConstraint.activate(constraints)
      hostConstraints = constraints
      centerXConstraint = centerX
      anchoredView = list
    } else {
      centerXConstraint?.constant = CGFloat(dock.gap) / 2
    }

    hairlineView.isHidden = !dock.hairline
    if let raw = dock.hairlineColor {
      let parsed = StreamColor.css(raw, fallback: .clear)
      hairlineView.backgroundColor = parsed.a > 0 ? parsed.uiColor : .separator
    } else {
      hairlineView.backgroundColor = .separator
    }

    if let raw = dock.gripColor {
      let parsed = StreamColor.css(raw, fallback: .clear)
      gripView.backgroundColor = parsed.a > 0 ? parsed.uiColor : .tertiaryLabel
    } else {
      gripView.backgroundColor = .tertiaryLabel
    }
  }

  /// Anchors the divider at an explicit horizontal seam coordinate inside `host`.
  func install(in host: UIView, seamX: CGFloat, topInset: CGFloat = 0, bottomInset: CGFloat = 0) {
    if superview !== host || anchoredView != nil {
      clearHostConstraints()
      anchoredView = nil
      removeFromSuperview()
      translatesAutoresizingMaskIntoConstraints = false
      host.addSubview(self)
      let centerX = centerXAnchor.constraint(equalTo: host.leadingAnchor, constant: seamX)
      let top = topAnchor.constraint(equalTo: host.topAnchor, constant: topInset)
      let bottom = bottomAnchor.constraint(equalTo: host.bottomAnchor, constant: -bottomInset)
      let constraints = [
        centerX,
        top,
        bottom,
        widthAnchor.constraint(equalToConstant: Self.hitWidth),
      ]
      NSLayoutConstraint.activate(constraints)
      hostConstraints = constraints
      centerXConstraint = centerX
      topConstraint = top
      bottomConstraint = bottom
    } else if dragBaseX == nil {
      centerXConstraint?.constant = seamX
      topConstraint?.constant = topInset
      bottomConstraint?.constant = -bottomInset
    }
  }

  func beginDragOffset() {
    dragBaseX = centerXConstraint?.constant
  }

  func applyDragOffset(_ delta: CGFloat) {
    guard let base = dragBaseX else { return }
    centerXConstraint?.constant = base + delta
  }

  func endDragOffset() {
    dragBaseX = nil
  }

  func remove() {
    clearHostConstraints()
    anchoredView = nil
    dragBaseX = nil
    setGripVisible(false, animated: false)
    removeFromSuperview()
  }

  private func clearHostConstraints() {
    NSLayoutConstraint.deactivate(hostConstraints)
    hostConstraints = []
    centerXConstraint = nil
    topConstraint = nil
    bottomConstraint = nil
  }

  func setGripVisible(_ visible: Bool, animated: Bool) {
    let target: CGFloat = visible ? 1 : 0
    guard abs(gripView.alpha - target) > 0.01 else {
      return
    }
    if !animated {
      gripView.alpha = target
      return
    }
    UIView.animate(withDuration: 0.12, delay: 0, options: [.beginFromCurrentState, .curveEaseOut]) {
      self.gripView.alpha = target
    }
  }

  @objc private func handlePan(_ pan: UIPanGestureRecognizer) {
    switch pan.state {
    case .began:
      setGripVisible(true, animated: true)
      onDragBegin?()
    case .changed:
      let dx = pan.translation(in: superview ?? self).x
      onDragChange?(dx)
    case .ended:
      setGripVisible(false, animated: true)
      onDragEnd?(false)
    case .cancelled, .failed:
      setGripVisible(false, animated: true)
      onDragEnd?(true)
    default:
      break
    }
  }
}
