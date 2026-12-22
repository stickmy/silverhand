import SilverhandNative
import SwiftUI
import UIKit

/// The native avatar editor. The page passes the starting config and uploads what
/// comes back; this only edits and rasterizes.
@MainActor
enum SilverhandAvatarMaker {
  struct Result {
    let config: AvatarConfig
    let png: Data
  }

  private static var library: AvatarLibrary?

  /// Calls `completion` exactly once: with the chosen avatar, or nil when dismissed.
  static func present(
    from host: UIViewController, parts: [String: Int], bg: Int,
    completion: @escaping (Result?) -> Void
  ) throws {
    let library = try self.library ?? AvatarLibrary.bundled()
    self.library = library

    var finished = false
    let finish: (Result?) -> Void = { result in
      guard !finished else { return }
      finished = true
      completion(result)
    }

    let controller = UIHostingController(rootView: AnyView(EmptyView()))
    let dismissal = Dismissal { finish(nil) }
    controller.rootView = AnyView(
      AvatarMakerView(
        library: library, initial: library.normalized(parts: parts, bg: bg),
        onCancel: { controller.dismiss(animated: true) { finish(nil) } },
        onSave: { config in
          let png = render(config, library: library)
          controller.dismiss(animated: true) { finish(Result(config: config, png: png)) }
        }))
    // A presented sheet takes its traits from the window, not the presenter; the theme
    // sets the shell's style on the presenter's ancestors, so carry it across.
    controller.overrideUserInterfaceStyle = host.traitCollection.userInterfaceStyle
    controller.modalPresentationStyle = .pageSheet
    controller.presentationController?.delegate = dismissal
    objc_setAssociatedObject(controller, &dismissalKey, dismissal, .OBJC_ASSOCIATION_RETAIN)
    if let sheet = controller.sheetPresentationController {
      sheet.detents = [.large()]
      sheet.prefersGrabberVisible = true
    }
    host.present(controller, animated: true)
  }

  /// 512 px keeps the 2–3 unit strokes crisp at the largest profile size, as on the web.
  static func render(_ config: AvatarConfig, library: AvatarLibrary, side: CGFloat = 512) -> Data {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format)
      .pngData { context in library.draw(config, in: context.cgContext, side: side) }
  }

  private static var dismissalKey = 0

  /// A swipe down dismisses without a callback from the editor itself.
  private final class Dismissal: NSObject, UIAdaptivePresentationControllerDelegate {
    let onDismiss: () -> Void
    init(onDismiss: @escaping () -> Void) { self.onDismiss = onDismiss }
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
      onDismiss()
    }
  }
}

private let maxUndoHistory = 30
private let curatedRow1 = ["hair", "eyes", "eyebrows", "nose", "mouth"]
private let curatedRow2 = ["glasses", "headwear", "status", "gesture", "buddy"]

private struct AvatarMakerView: View {
  let library: AvatarLibrary
  let onCancel: () -> Void
  let onSave: (AvatarConfig) -> Void

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.horizontalSizeClass) private var horizontalSizeClass

  @State private var config: AvatarConfig
  @State private var history: [AvatarConfig] = []
  @State private var tab: String
  @State private var previewPop = false

  private let haptic = UIImpactFeedbackGenerator(style: .light)

  init(
    library: AvatarLibrary, initial: AvatarConfig, onCancel: @escaping () -> Void,
    onSave: @escaping (AvatarConfig) -> Void
  ) {
    self.library = library
    self.onCancel = onCancel
    self.onSave = onSave
    _config = State(initialValue: initial)
    let available = Set(library.categories.map(\.id))
    let firstTab = curatedRow1.first(where: { available.contains($0) }) ?? library.categories.first?.id ?? "hair"
    _tab = State(initialValue: firstTab)
  }

  private var categoryRows: ([String], [String]) {
    let available = Set(library.categories.map(\.id))
    let row1 = curatedRow1.filter { available.contains($0) }
    var row2 = curatedRow2.filter { available.contains($0) }
    let placed = Set(row1 + row2)
    for category in library.categories where !placed.contains(category.id) {
      row2.append(category.id)
    }
    return (row1, row2)
  }

  private var activeBgColor: Color {
    let index = min(max(config.bg, 0), max(0, library.backgrounds.count - 1))
    guard library.backgrounds.indices.contains(index) else { return Color.clear }
    return Color(library.backgrounds[index])
  }

  private var stageBackground: Color {
    colorScheme == .dark
      ? Color(UIColor.secondarySystemBackground)
      : Color(UIColor.secondarySystemGroupedBackground)
  }

  private var tileRestFill: Color {
    colorScheme == .dark
      ? Color(red: 0.86, green: 0.86, blue: 0.84)
      : Color(UIColor.secondarySystemFill)
  }

  private var tileSelectedFill: Color {
    colorScheme == .dark
      ? Color(red: 0.97, green: 0.96, blue: 0.95)
      : Color(UIColor.systemBackground)
  }

  private func applyConfig(_ next: AvatarConfig) {
    guard next != config else { return }
    if history.count >= maxUndoHistory {
      history.removeFirst()
    }
    history.append(config)
    config = next
    haptic.impactOccurred()
    triggerPop()
  }

  private func undo() {
    guard let previous = history.popLast() else { return }
    config = previous
    haptic.impactOccurred()
    triggerPop()
  }

  private func triggerPop() {
    withAnimation(.spring(response: 0.16, dampingFraction: 0.72)) {
      previewPop = true
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
      withAnimation(.spring(response: 0.24, dampingFraction: 0.75)) {
        previewPop = false
      }
    }
  }

  private func isEquipped(_ categoryId: String) -> Bool {
    guard let category = library.categories.first(where: { $0.id == categoryId }) else {
      return false
    }
    return category.optional && category.defaultIndex == -1 && (config.parts[categoryId] ?? -1) != -1
  }

  var body: some View {
    NavigationView {
      Group {
        if horizontalSizeClass == .regular {
          HStack(spacing: 0) {
            studioStage(previewSide: 180, showScaleStrip: true)
              .frame(width: 268)
              .frame(maxHeight: .infinity)
            Divider()
            workshopPane
              .frame(maxWidth: .infinity, maxHeight: .infinity)
          }
        } else {
          VStack(spacing: 0) {
            studioStage(previewSide: 144, showScaleStrip: false)
            Divider()
            workshopPane
          }
        }
      }
      .navigationTitle(NativeCopy.makeAvatar)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .principal) {
          Text(NativeCopy.makeAvatar).font(.headline)
        }
        ToolbarItem(placement: .cancellationAction) {
          Button(NativeCopy.cancel, action: onCancel)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(NativeCopy.use) { onSave(config) }.font(.body.weight(.semibold))
        }
      }
    }
    .navigationViewStyle(.stack)
  }

  private func studioStage(previewSide: CGFloat, showScaleStrip: Bool) -> some View {
    VStack(spacing: 0) {
      ZStack {
        Circle()
          .fill(activeBgColor)
          .frame(width: previewSide * 1.4, height: previewSide * 1.4)
          .blur(radius: 42)
          .opacity(colorScheme == .dark ? 0.18 : 0.36)
          .allowsHitTesting(false)

        VStack(spacing: showScaleStrip ? 18 : 14) {
          AvatarCanvas { context, side in library.draw(config, in: context, side: side) }
            .frame(width: previewSide, height: previewSide)
            .clipShape(RoundedRectangle(cornerRadius: previewSide * 0.22, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: previewSide * 0.22, style: .continuous)
                .strokeBorder(Color.black.opacity(0.08), lineWidth: 1)
            )
            .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.32 : 0.12), radius: 14, y: 6)
            .scaleEffect(previewPop ? 0.96 : 1.0)
            .accessibilityLabel(NativeCopy.avatarPreview)

          swatchStrip
          toolStrip
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, showScaleStrip ? 24 : 14)

      if showScaleStrip {
        Spacer(minLength: 12)
        Divider()
        scaleStrip
          .padding(.vertical, 14)
      }
    }
    .frame(maxWidth: .infinity)
    .background(stageBackground)
    .clipped()
  }

  private var swatchStrip: some View {
    HStack(spacing: 10) {
      ForEach(library.backgrounds.indices, id: \.self) { index in
        let selected = config.bg == index
        Button {
          var next = config
          next.bg = index
          applyConfig(next)
        } label: {
          Circle()
            .fill(Color(library.backgrounds[index]))
            .frame(width: 22, height: 22)
            .overlay(Circle().strokeBorder(Color.black.opacity(0.14), lineWidth: 0.75))
            .overlay(
              Circle()
                .strokeBorder(Color.primary, lineWidth: 1.75)
                .padding(-3.5)
                .opacity(selected ? 1 : 0)
            )
            .scaleEffect(selected ? 1.08 : 1.0)
            .animation(.spring(response: 0.2, dampingFraction: 0.75), value: selected)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(NativeCopy.avatarCategory("background")) \(index + 1)")
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
  }

  private var toolStrip: some View {
    HStack(spacing: 8) {
      Button {
        applyConfig(library.randomConfig())
      } label: {
        Label(NativeCopy.random, systemImage: "shuffle")
          .font(.subheadline.weight(.medium))
          .frame(maxWidth: .infinity)
          .frame(height: 34)
          .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
              .fill(Color(UIColor.systemBackground))
          )
          .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
              .strokeBorder(Color(UIColor.separator).opacity(0.6), lineWidth: 0.75)
          )
      }
      .buttonStyle(.plain)
      .foregroundColor(.primary)

      Button {
        undo()
      } label: {
        Image(systemName: "arrow.uturn.backward")
          .font(.subheadline.weight(.medium))
          .frame(width: 34, height: 34)
          .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
              .fill(Color(UIColor.tertiarySystemFill).opacity(0.7))
          )
      }
      .buttonStyle(.plain)
      .foregroundColor(.primary)
      .disabled(history.isEmpty)
      .opacity(history.isEmpty ? 0.35 : 1)
      .accessibilityLabel(NativeCopy.undo)

      Button {
        applyConfig(library.defaultConfig())
      } label: {
        Image(systemName: "arrow.counterclockwise")
          .font(.subheadline.weight(.medium))
          .frame(width: 34, height: 34)
          .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
              .fill(Color(UIColor.tertiarySystemFill).opacity(0.7))
          )
      }
      .buttonStyle(.plain)
      .foregroundColor(.primary)
      .accessibilityLabel(NativeCopy.reset)
    }
    .frame(maxWidth: 224)
  }

  private var scaleStrip: some View {
    HStack(spacing: 10) {
      HStack(spacing: 8) {
        AvatarCanvas { context, side in library.draw(config, in: context, side: side) }
          .frame(width: 30, height: 30)
          .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 7, style: .continuous)
              .strokeBorder(Color.black.opacity(0.08), lineWidth: 0.5)
          )
        VStack(alignment: .leading, spacing: 4) {
          Capsule().fill(Color.primary.opacity(0.14)).frame(width: 48, height: 5)
          Capsule().fill(Color.primary.opacity(0.08)).frame(width: 74, height: 5)
        }
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 5)
      .background(
        RoundedRectangle(cornerRadius: 10, style: .continuous)
          .fill(Color(UIColor.systemBackground))
      )
      .overlay(
        RoundedRectangle(cornerRadius: 10, style: .continuous)
          .strokeBorder(Color(UIColor.separator).opacity(0.4), lineWidth: 0.5)
      )

      AvatarCanvas { context, side in library.draw(config, in: context, side: side) }
        .frame(width: 20, height: 20)
        .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 5, style: .continuous)
            .strokeBorder(Color.black.opacity(0.08), lineWidth: 0.5)
        )
    }
    .accessibilityHidden(true)
  }

  private var workshopPane: some View {
    VStack(spacing: 0) {
      categoryGrid
      Divider()
      partGrid
    }
    .background(Color(UIColor.systemBackground))
  }

  private var categoryGrid: some View {
    let (row1, row2) = categoryRows
    return VStack(spacing: 6) {
      categoryRow(row1)
      categoryRow(row2)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 10)
  }

  private func categoryRow(_ ids: [String]) -> some View {
    HStack(spacing: 4) {
      ForEach(ids, id: \.self) { id in
        let selected = id == tab
        let equipped = isEquipped(id)
        Button {
          tab = id
        } label: {
          HStack(spacing: 3) {
            Text(NativeCopy.avatarCategory(id))
              .font(.caption.weight(selected ? .semibold : .medium))
              .lineLimit(1)
              .minimumScaleFactor(0.85)
            if equipped {
              Circle()
                .fill(Color.accentColor)
                .frame(width: 4.5, height: 4.5)
            }
          }
          .foregroundColor(selected ? Color.accentColor : .secondary)
          .frame(maxWidth: .infinity)
          .frame(height: 30)
          .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
              .fill(selected ? Color.accentColor.opacity(0.12) : Color.clear)
          )
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
  }

  private var partGrid: some View {
    ScrollView {
      LazyVGrid(
        columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 4),
        spacing: 10
      ) {
        if let category = library.categories.first(where: { $0.id == tab }) {
          let label = NativeCopy.avatarCategory(category.id)
          if category.optional {
            tile(label: NativeCopy.none, selected: config.parts[category.id] == -1) {
              var next = config
              next.parts[category.id] = -1
              applyConfig(next)
            } content: {
              Image(systemName: "nosign")
                .font(.title3)
                .foregroundColor(Color(white: 0.52))
            }
          }
          ForEach(category.parts.indices, id: \.self) { index in
            tile(label: "\(label) \(index + 1)", selected: config.parts[category.id] == index) {
              var next = config
              next.parts[category.id] = index
              applyConfig(next)
            } content: {
              AvatarCanvas { context, side in
                library.drawPart(category: category.id, index: index, in: context, side: side)
              }
              .padding(8)
            }
          }
        }
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
    }
  }

  private func tile<Content: View>(
    label: String, selected: Bool, action: @escaping () -> Void,
    @ViewBuilder content: () -> Content
  ) -> some View {
    Button(action: action) {
      Color.clear
        .aspectRatio(1, contentMode: .fit)
        .overlay(content())
        // Library art is black ink drawn for a light ground, so tiles stay calibrated paper
        // in dark mode; selection uses a crisp accent border and subtle corner check badge.
        .background(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .fill(selected ? tileSelectedFill : tileRestFill)
        )
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(selected ? Color.accentColor : Color.clear, lineWidth: 1.5)
        )
        .overlay(alignment: .topTrailing) {
          if selected {
            Image(systemName: "checkmark")
              .font(.system(size: 8.5, weight: .bold))
              .foregroundColor(.white)
              .frame(width: 16, height: 16)
              .background(Circle().fill(Color.accentColor))
              .padding(5)
          }
        }
    }
    .buttonStyle(.plain)
    .accessibilityLabel(label)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}

/// Draws library art into a square; the context is y-down like the SVG it came from.
struct AvatarCanvas: View {
  let draw: (CGContext, CGFloat) -> Void

  var body: some View {
    Canvas { context, size in
      let side = min(size.width, size.height)
      context.withCGContext { draw($0, side) }
    }
  }
}
