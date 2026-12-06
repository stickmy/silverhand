import UIKit

/// Presents a native modal confirmation alert (`UIAlertController`) carrying the
/// active app theme's interface style over the topmost presented controller.
@MainActor
enum SilverhandConfirmDialog {
  static func present(
    from host: UIViewController,
    title: String,
    message: String?,
    confirmLabel: String,
    cancelLabel: String,
    destructive: Bool,
    completion: @escaping (Bool) -> Void
  ) {
    guard host.view.window != nil else {
      completion(false)
      return
    }
    var top = host
    while let next = top.presentedViewController, !next.isBeingDismissed {
      top = next
    }
    if top is UIAlertController {
      completion(false)
      return
    }

    let alert = UIAlertController(
      title: title,
      message: message?.isEmpty == false ? message : nil,
      preferredStyle: .alert
    )
    alert.overrideUserInterfaceStyle = host.traitCollection.userInterfaceStyle

    var resolved = false
    let finish: (Bool) -> Void = { confirmed in
      guard !resolved else {
        return
      }
      resolved = true
      completion(confirmed)
    }

    let cancelAction = UIAlertAction(title: cancelLabel, style: .cancel) { _ in
      finish(false)
    }
    let confirmAction = UIAlertAction(
      title: confirmLabel,
      style: destructive ? .destructive : .default
    ) { _ in
      finish(true)
    }
    alert.addAction(cancelAction)
    alert.addAction(confirmAction)
    if !destructive {
      alert.preferredAction = confirmAction
    }

    top.present(alert, animated: true)
  }
}
