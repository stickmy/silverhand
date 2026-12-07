import UIKit

struct OverlayCutout: Equatable {
  let rect: CGRect
  let radius: CGFloat
}

@MainActor
final class OverlayCutoutShadowView: UIView {
  private let maskLayer = CAShapeLayer()
  private var shadowLayers: [CALayer] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    backgroundColor = .clear
    maskLayer.fillRule = .evenOdd
    layer.mask = maskLayer
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  func apply(_ cutouts: [OverlayCutout], in coordinateView: UIView) {
    guard !cutouts.isEmpty, superview != nil, !bounds.isEmpty else {
      isHidden = true
      return
    }
    isHidden = false
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }

    while shadowLayers.count < cutouts.count {
      let shadow = CALayer()
      shadow.shadowColor = UIColor.black.cgColor
      shadow.shadowOpacity = 0.16
      shadow.shadowRadius = 18
      shadow.shadowOffset = CGSize(width: 0, height: 8)
      layer.addSublayer(shadow)
      shadowLayers.append(shadow)
    }
    while shadowLayers.count > cutouts.count {
      shadowLayers.removeLast().removeFromSuperlayer()
    }

    let inversePath = UIBezierPath(rect: bounds)
    for (index, cutout) in cutouts.enumerated() {
      let local = convert(cutout.rect, from: coordinateView)
      let radius = max(0, min(cutout.radius, min(local.width, local.height) / 2))
      let hole = UIBezierPath(roundedRect: local, cornerRadius: radius)
      inversePath.append(hole)
      let shadow = shadowLayers[index]
      shadow.frame = bounds
      shadow.shadowPath = hole.cgPath
    }
    maskLayer.frame = bounds
    maskLayer.path = inversePath.cgPath
  }
}

/// Manages `.evenOdd` cutout masks and exterior drop shadows over native
/// overlays so floating Web popovers (e.g. Search, dropdowns) stay visible and
/// interactive above live native surfaces.
@MainActor
final class OverlayCutoutCoordinator {
  private(set) var cutouts: [OverlayCutout] = []
  let shadowView = OverlayCutoutShadowView()

  var hasCutouts: Bool {
    !cutouts.isEmpty
  }

  @discardableResult
  func setCutouts(_ next: [OverlayCutout]) -> Bool {
    guard next != cutouts else {
      return false
    }
    cutouts = next
    return true
  }

  func clear() {
    cutouts = []
  }

  func apply(
    blocked: Bool,
    coordinateView: UIView,
    surfaces: [any NativeOverlaySurface],
    divider: UIView,
    hostSlot: PageSlotController?,
    onShadowMounted: (PageSlotController) -> Void
  ) {
    let activeCutouts = blocked ? [] : cutouts
    let active = !activeCutouts.isEmpty

    for surface in surfaces {
      surface.setCutoutsActive(active)
      applyMask(activeCutouts, in: coordinateView, to: surface)
    }
    divider.isUserInteractionEnabled = !active
    applyMask(activeCutouts, in: coordinateView, to: divider)

    if active, let slot = hostSlot {
      if shadowView.superview !== slot.view {
        shadowView.frame = slot.view.bounds
        shadowView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        slot.view.addSubview(shadowView)
        onShadowMounted(slot)
      } else {
        shadowView.frame = slot.view.bounds
      }
      shadowView.apply(activeCutouts, in: coordinateView)
    } else {
      shadowView.isHidden = true
      shadowView.removeFromSuperview()
    }
  }

  private func applyMask(
    _ cutouts: [OverlayCutout],
    in coordinateView: UIView,
    to overlay: UIView
  ) {
    guard !cutouts.isEmpty, overlay.superview != nil, !overlay.bounds.isEmpty else {
      overlay.layer.mask = nil
      return
    }
    let fullPath = UIBezierPath(rect: overlay.bounds)
    var hasIntersection = false
    for cutout in cutouts {
      let local = overlay.convert(cutout.rect, from: coordinateView)
      if local.intersects(overlay.bounds) {
        hasIntersection = true
        let radius = max(0, min(cutout.radius, min(local.width, local.height) / 2))
        fullPath.append(UIBezierPath(roundedRect: local, cornerRadius: radius))
      }
    }
    guard hasIntersection else {
      overlay.layer.mask = nil
      return
    }
    let mask = (overlay.layer.mask as? CAShapeLayer) ?? CAShapeLayer()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    mask.frame = overlay.bounds
    mask.fillRule = .evenOdd
    mask.path = fullPath.cgPath
    overlay.layer.mask = mask
    CATransaction.commit()
  }
}
