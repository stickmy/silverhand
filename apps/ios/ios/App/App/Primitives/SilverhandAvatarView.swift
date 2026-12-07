import SwiftUI
import UIKit

/// Shared async media-cached UIKit avatar view with monogram fallback and proper
/// in-flight task cancellation on reuse (`ChatList`, `ChannelHeader`, `MemberPicker`, `MePage`).
@MainActor
final class SilverhandAvatarView: UIView {
  enum Shape {
    case circle
    case roundedSquare
  }

  private let imageView = UIImageView()
  private let initialLabel = UILabel()
  private let fixedSide: CGFloat?
  private var shape: Shape = .circle
  private var currentPath: String?
  private var loadTask: Task<Void, Never>?
  private var usesDynamicSeparatorBorder = false

  init(side: CGFloat? = nil, initialFontSize: CGFloat? = nil, hairlineBorder: Bool = false) {
    self.fixedSide = side
    self.usesDynamicSeparatorBorder = hairlineBorder
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    clipsToBounds = true
    layer.cornerCurve = .continuous

    if hairlineBorder {
      backgroundColor = .secondarySystemFill
      layer.borderWidth = 0.5
      layer.borderColor = UIColor.separator.cgColor
    }

    let fontSize = initialFontSize ?? round((side ?? 24) * 0.42)
    initialLabel.font = .systemFont(ofSize: fontSize, weight: .semibold)
    initialLabel.textAlignment = .center
    initialLabel.translatesAutoresizingMaskIntoConstraints = false

    imageView.contentMode = .scaleAspectFill
    imageView.translatesAutoresizingMaskIntoConstraints = false
    imageView.isHidden = true

    addSubview(initialLabel)
    addSubview(imageView)

    var constraints = [
      initialLabel.centerXAnchor.constraint(equalTo: centerXAnchor),
      initialLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
      imageView.topAnchor.constraint(equalTo: topAnchor),
      imageView.bottomAnchor.constraint(equalTo: bottomAnchor),
      imageView.leadingAnchor.constraint(equalTo: leadingAnchor),
      imageView.trailingAnchor.constraint(equalTo: trailingAnchor),
    ]
    if let side {
      constraints.append(widthAnchor.constraint(equalToConstant: side))
      constraints.append(heightAnchor.constraint(equalToConstant: side))
    }
    NSLayoutConstraint.activate(constraints)
    applyCornerRadius()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    applyCornerRadius()
    if usesDynamicSeparatorBorder {
      layer.borderColor = UIColor.separator.cgColor
    }
  }

  func apply(
    image path: String?,
    initial: String,
    background: UIColor,
    textColor: UIColor,
    shape: Shape = .circle
  ) {
    self.shape = shape
    applyCornerRadius()
    backgroundColor = background
    initialLabel.text = initial
    initialLabel.textColor = textColor

    let normalizedPath = (path?.isEmpty == false) ? path : nil
    // Keep decoded image in place when reconfiguring the same URL (e.g. selection
    // changes) so the avatar never blinks back to its monogram.
    if let normalizedPath, normalizedPath == currentPath, imageView.image != nil {
      imageView.isHidden = false
      initialLabel.isHidden = true
      return
    }

    loadTask?.cancel()
    loadTask = nil
    currentPath = normalizedPath
    imageView.image = nil
    imageView.isHidden = true
    initialLabel.isHidden = false

    guard let normalizedPath else {
      return
    }
    if let cached = SilverhandMediaCache.shared.cachedImage(for: normalizedPath) {
      show(cached)
      return
    }
    loadTask = Task { @MainActor [weak self] in
      guard let image = await SilverhandMediaCache.shared.loadImage(path: normalizedPath),
        !Task.isCancelled,
        let self,
        self.currentPath == normalizedPath
      else {
        return
      }
      self.show(image)
    }
  }

  private func show(_ image: UIImage) {
    imageView.image = image
    imageView.isHidden = false
    initialLabel.isHidden = true
  }

  private func applyCornerRadius() {
    let side = fixedSide ?? min(bounds.width, bounds.height)
    guard side > 0 else { return }
    layer.cornerRadius = shape == .circle ? side / 2 : round(side / 4)
  }
}

/// Loads authenticated participant avatars via the shared `SilverhandMediaCache`
/// inside native SwiftUI sheets, falling back to a neutral monogram circle until loaded.
struct NativeSheetAvatarView: View {
  let imagePath: String?
  let initial: String
  let size: CGFloat

  @State private var loaded: UIImage?

  var body: some View {
    Group {
      if let image = cachedOrLoaded {
        Image(uiImage: image)
          .resizable()
          .scaledToFill()
      } else {
        ZStack {
          Circle().fill(Color(uiColor: .tertiarySystemFill))
          Text(initial)
            .font(.system(size: round(size * 0.42), weight: .semibold))
            .foregroundStyle(.secondary)
        }
      }
    }
    .frame(width: size, height: size)
    .clipShape(Circle())
    .task(id: imagePath) {
      guard let path = imagePath, !path.isEmpty else {
        loaded = nil
        return
      }
      if let cached = SilverhandMediaCache.shared.cachedImage(for: path) {
        loaded = cached
        return
      }
      loaded = await SilverhandMediaCache.shared.loadImage(path: path)
    }
  }

  private var cachedOrLoaded: UIImage? {
    if let loaded {
      return loaded
    }
    if let path = imagePath, !path.isEmpty {
      return SilverhandMediaCache.shared.cachedImage(for: path)
    }
    return nil
  }
}
