import SwiftUI
import UIKit

// MARK: - Protocol State

struct CreateSheetMember: Decodable, Identifiable, Hashable {
  let id: String
  let name: String
  let handle: String
  let group: String
  let avatar: Avatar?

  struct Avatar: Decodable, Hashable {
    let image: String?
    let initial: String
  }
}

struct CreateSheetVisibilityOption: Decodable, Identifiable, Hashable {
  let id: String
  let label: String
  let icon: String
}

struct CreateSheetNameHint: Decodable, Hashable {
  let text: String
  let tone: String
}

struct CreateSheetNameField: Decodable, Hashable {
  let label: String
  let placeholder: String
  let value: String
  let maxLength: Int?
  let checking: Bool?
  let hint: CreateSheetNameHint?
}

struct CreateSheetChannelOption: Decodable, Identifiable, Hashable {
  let id: String
  let label: String
  let group: String
}

struct CreateSheetChannelPicker: Decodable, Hashable {
  let label: String
  let placeholder: String
  let pickerTitle: String
  let searchPlaceholder: String
  let emptyLabel: String
  let selectedId: String
  let options: [CreateSheetChannelOption]
}

struct CreateSheetDescriptionField: Decodable, Hashable {
  let label: String
  let placeholder: String?
  let value: String
  let maxLength: Int?
}

struct CreateSheetVisibility: Decodable, Hashable {
  let label: String
  let selected: String
  let options: [CreateSheetVisibilityOption]
}

struct CreateSheetMembers: Decodable, Hashable {
  let label: String
  let actionLabel: String
  let pickerTitle: String
  let searchPlaceholder: String
  let emptyLabel: String
  let clearLabel: String
  let doneLabel: String
  let candidates: [CreateSheetMember]
  let selectedIds: [String]
}

struct CreateSheetState: Decodable, Equatable {
  let kind: String
  let title: String
  let subtitle: String?
  let cancelLabel: String
  let submitLabel: String
  let submittingLabel: String
  let submitting: Bool
  let canSubmit: Bool
  let nameField: CreateSheetNameField
  let visibility: CreateSheetVisibility?
  let members: CreateSheetMembers?
  let channelPicker: CreateSheetChannelPicker?
  let descriptionField: CreateSheetDescriptionField?
  let error: String?
}

// MARK: - Model & Presenter

@MainActor
final class CreateSheetModel: ObservableObject {
  @Published var state: CreateSheetState
  @Published var localName: String
  @Published var localDescription: String
  let send: ([String: Any]) -> Void

  init(state: CreateSheetState, send: @escaping ([String: Any]) -> Void) {
    self.state = state
    self.localName = state.nameField.value
    self.localDescription = state.descriptionField?.value ?? ""
    self.send = send
  }

  func update(_ next: CreateSheetState) {
    let kindChanged = state.kind != next.kind
    state = next
    if kindChanged {
      localName = next.nameField.value
      localDescription = next.descriptionField?.value ?? ""
    }
  }
}

/// Presents native SwiftUI project / channel creation sheets over the host view
/// controller (`.pageSheet` on compact iPhone/Duo, `.formSheet` on iPad / open Duo).
@MainActor
final class CreateSheetPresenter {
  var onEvent: (([String: Any]) -> Void)?

  private var model: CreateSheetModel?
  private weak var controller: UIViewController?
  private var dismissal: Dismissal?

  func show(_ state: CreateSheetState, from host: UIViewController) -> Bool {
    if let model, let controller, controller.presentingViewController != nil {
      model.update(state)
      controller.overrideUserInterfaceStyle = host.traitCollection.userInterfaceStyle
      controller.isModalInPresentation = state.submitting
      return true
    }
    guard host.presentedViewController == nil else {
      return false
    }

    let model = CreateSheetModel(state: state) { [weak self] event in
      self?.onEvent?(event)
    }
    let controller = UIHostingController(rootView: AnyView(EmptyView()))
    controller.rootView = AnyView(
      CreateSheetView(
        model: model,
        onCancel: { [weak self, weak controller] in
          controller?.dismiss(animated: true) {
            self?.dismissed()
          }
        }
      )
    )
    let dismissal = Dismissal { [weak self] in
      self?.dismissed()
    }
    controller.overrideUserInterfaceStyle = host.traitCollection.userInterfaceStyle
    controller.isModalInPresentation = state.submitting
    let regular = host.traitCollection.horizontalSizeClass == .regular
    controller.modalPresentationStyle = regular ? .formSheet : .pageSheet
    if regular {
      controller.preferredContentSize = CGSize(width: 500, height: 560)
    } else if let sheet = controller.sheetPresentationController {
      sheet.detents = [.large()]
      sheet.prefersGrabberVisible = true
    }
    controller.presentationController?.delegate = dismissal
    self.model = model
    self.controller = controller
    self.dismissal = dismissal
    host.present(controller, animated: true)
    return true
  }

  func hide() {
    guard let controller, controller.presentingViewController != nil else {
      model = nil
      dismissal = nil
      return
    }
    model = nil
    dismissal = nil
    controller.dismiss(animated: true)
  }

  private func dismissed() {
    guard model != nil else {
      return
    }
    model = nil
    controller = nil
    dismissal = nil
    onEvent?(["kind": "dismiss"])
  }

  private final class Dismissal: NSObject, UIAdaptivePresentationControllerDelegate {
    let onDismiss: () -> Void

    init(onDismiss: @escaping () -> Void) {
      self.onDismiss = onDismiss
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
      onDismiss()
    }
  }
}

// MARK: - Views

private struct CreateSheetView: View {
  @ObservedObject var model: CreateSheetModel
  let onCancel: () -> Void
  @FocusState private var nameFocused: Bool
  @State private var didInitialFocus = false

  private var state: CreateSheetState { model.state }

  private var canSubmitNow: Bool {
    let hasChannel = state.channelPicker.map { !$0.selectedId.isEmpty } ?? true
    return !state.submitting
      && state.canSubmit
      && hasChannel
      && !model.localName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    NavigationView {
      Form {
        nameSection
        if let channelPicker = state.channelPicker {
          channelPickerSection(channelPicker)
        }
        if let visibility = state.visibility {
          visibilitySection(visibility)
        }
        if let members = state.members {
          membersSection(members)
        }
        if let descriptionField = state.descriptionField {
          descriptionSection(descriptionField)
        }
        if let error = state.error, !error.isEmpty {
          Section {
            Text(error)
              .font(.footnote)
              .foregroundStyle(.red)
          }
        }
      }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(state.cancelLabel, action: onCancel)
            .disabled(state.submitting)
        }
        // Center title explicitly across the full bar so iPhone Duo's asymmetric
        // camera safe area never pulls an inline title off-center.
        ToolbarItem(placement: .principal) {
          Text(state.title)
            .font(.headline)
            .lineLimit(1)
        }
        ToolbarItem(placement: .confirmationAction) {
          if state.submitting {
            ProgressView()
              .controlSize(.small)
              .accessibilityLabel(state.submittingLabel)
          } else {
            Button(action: submit) {
              Text(state.submitLabel).font(.body.weight(.semibold))
            }
            .disabled(!canSubmitNow)
          }
        }
      }
    }
    .navigationViewStyle(.stack)
    .onAppear {
      guard !didInitialFocus else {
        return
      }
      didInitialFocus = true
      if model.localName.isEmpty {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
          nameFocused = true
        }
      }
    }
    .onChange(of: nameFocused) { focused in
      if !focused {
        model.send(["kind": "nameBlur"])
      }
    }
  }

  private var nameSection: some View {
    Section {
      HStack(spacing: 8) {
        TextField(state.nameField.placeholder, text: $model.localName)
          .focused($nameFocused)
          .textInputAutocapitalization(state.kind == "new-task" ? .sentences : .never)
          .autocorrectionDisabled(state.kind != "new-task")
          .submitLabel(.done)
          .disabled(state.submitting)
          .onChange(of: model.localName) { value in
            var clamped = value
            if let limit = state.nameField.maxLength, clamped.count > limit {
              clamped = String(clamped.prefix(limit))
              model.localName = clamped
            }
            model.send(["kind": "nameChange", "value": clamped])
          }
          .onSubmit {
            if canSubmitNow {
              submit()
            }
          }
        if state.nameField.checking == true {
          ProgressView()
            .controlSize(.small)
        }
      }
    } header: {
      Text(state.nameField.label)
    } footer: {
      if let hint = state.nameField.hint {
        Text(hint.text)
          .foregroundStyle(hint.tone == "error" ? .red : .secondary)
      } else if let subtitle = state.subtitle, !subtitle.isEmpty {
        Text(subtitle)
      }
    }
  }

  private func visibilitySection(_ visibility: CreateSheetVisibility) -> some View {
    Section(visibility.label) {
      ForEach(visibility.options) { option in
        let selected = option.id == visibility.selected
        Button {
          model.send(["kind": "visibilityChange", "id": option.id])
        } label: {
          HStack(spacing: 12) {
            if let glyph = BarGlyphs.image(option.icon, size: 17) {
              Image(uiImage: glyph)
                .renderingMode(.template)
                .foregroundStyle(.secondary)
                .frame(width: 22, height: 22)
            }
            Text(option.label)
              .foregroundStyle(.primary)
            Spacer()
            if selected {
              Image(systemName: "checkmark")
                .font(.body.weight(.semibold))
                .foregroundStyle(.primary)
            }
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(state.submitting)
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
  }

  private func membersSection(_ members: CreateSheetMembers) -> some View {
    let byId = Dictionary(uniqueKeysWithValues: members.candidates.map { ($0.id, $0) })
    let selectedMembers = members.selectedIds.compactMap { byId[$0] }

    return Section {
      if members.candidates.isEmpty {
        Text(members.emptyLabel)
          .foregroundStyle(.secondary)
      } else {
        NavigationLink {
          CreateSheetMemberPickerView(model: model)
        } label: {
          Text(members.actionLabel)
            .foregroundStyle(.primary)
        }
        .disabled(state.submitting)

        ForEach(selectedMembers) { member in
          HStack(spacing: 10) {
            NativeSheetAvatarView(
              imagePath: member.avatar?.image,
              initial: member.avatar?.initial ?? String(member.name.prefix(1)).uppercased(),
              size: 28
            )
            VStack(alignment: .leading, spacing: 1) {
              Text(member.name)
                .font(.subheadline)
                .foregroundStyle(.primary)
                .lineLimit(1)
              Text("@\(member.handle)")
                .font(.caption.monospaced())
                .foregroundStyle(.secondary)
                .lineLimit(1)
            }
            Spacer()
            Button {
              let next = members.selectedIds.filter { $0 != member.id }
              model.send(["kind": "membersChange", "ids": next])
            } label: {
              Image(systemName: "xmark.circle.fill")
                .foregroundStyle(.tertiary)
                .imageScale(.medium)
            }
            .buttonStyle(.plain)
            .disabled(state.submitting)
          }
        }
      }
    } header: {
      HStack {
        Text(
          members.candidates.isEmpty
            ? members.label
            : "\(members.label) (\(selectedMembers.count) / \(members.candidates.count))"
        )
        Spacer()
        if !selectedMembers.isEmpty {
          Button(members.clearLabel) {
            model.send(["kind": "membersChange", "ids": [String]()])
          }
          .font(.caption)
          .textCase(nil)
          .disabled(state.submitting)
        }
      }
    }
  }

  private func channelPickerSection(_ picker: CreateSheetChannelPicker) -> some View {
    let selected = picker.options.first { $0.id == picker.selectedId }

    return Section(picker.label) {
      NavigationLink {
        CreateSheetChannelPickerView(model: model)
      } label: {
        HStack(spacing: 8) {
          if let selected {
            if let glyph = BarGlyphs.image("hash", size: 15) {
              Image(uiImage: glyph)
                .renderingMode(.template)
                .foregroundStyle(.secondary)
            }
            VStack(alignment: .leading, spacing: 1) {
              Text(selected.label)
                .foregroundStyle(.primary)
                .lineLimit(1)
              if !selected.group.isEmpty {
                Text(selected.group)
                  .font(.caption)
                  .foregroundStyle(.secondary)
                  .lineLimit(1)
              }
            }
          } else {
            Text(picker.placeholder)
              .foregroundStyle(.secondary)
          }
        }
      }
      .disabled(state.submitting)
    }
  }

  private func descriptionSection(_ field: CreateSheetDescriptionField) -> some View {
    Section(field.label) {
      ZStack(alignment: .topLeading) {
        if model.localDescription.isEmpty, let placeholder = field.placeholder, !placeholder.isEmpty {
          Text(placeholder)
            .foregroundColor(Color(uiColor: .placeholderText))
            .padding(.top, 8)
            .padding(.leading, 4)
            .allowsHitTesting(false)
        }
        TextEditor(text: $model.localDescription)
          .frame(minHeight: 112)
          .disabled(state.submitting)
          .onChange(of: model.localDescription) { value in
            var clamped = value
            if let limit = field.maxLength, clamped.count > limit {
              clamped = String(clamped.prefix(limit))
              model.localDescription = clamped
            }
            model.send(["kind": "descriptionChange", "value": clamped])
          }
      }
    }
  }

  private func submit() {
    nameFocused = false
    var payload: [String: Any] = ["kind": "submit", "name": model.localName]
    if state.descriptionField != nil {
      payload["description"] = model.localDescription
    }
    model.send(payload)
  }
}

/// Reusable searchable single-select channel picker grouped by project / agent space.
struct CreateSheetChannelPickerView: View {
  @ObservedObject var model: CreateSheetModel
  @Environment(\.dismiss) private var dismiss
  @State private var query = ""

  private var picker: CreateSheetChannelPicker? { model.state.channelPicker }

  private var groupedOptions: [(group: String, items: [CreateSheetChannelOption])] {
    guard let picker else {
      return []
    }
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let filtered = needle.isEmpty
      ? picker.options
      : picker.options.filter {
        $0.label.lowercased().contains(needle) || $0.group.lowercased().contains(needle)
      }
    var order: [String] = []
    var buckets: [String: [CreateSheetChannelOption]] = [:]
    for item in filtered {
      if buckets[item.group] == nil {
        order.append(item.group)
      }
      buckets[item.group, default: []].append(item)
    }
    return order.map { ($0, buckets[$0] ?? []) }
  }

  var body: some View {
    List {
      if groupedOptions.isEmpty {
        Text(picker?.emptyLabel ?? "")
          .foregroundStyle(.secondary)
      } else {
        ForEach(groupedOptions, id: \.group) { section in
          Section(section.group) {
            ForEach(section.items) { option in
              let isSelected = option.id == picker?.selectedId
              Button {
                model.send(["kind": "channelChange", "id": option.id])
                dismiss()
              } label: {
                HStack(spacing: 10) {
                  if let glyph = BarGlyphs.image("hash", size: 15) {
                    Image(uiImage: glyph)
                      .renderingMode(.template)
                      .foregroundStyle(.secondary)
                  }
                  Text(option.label)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                  Spacer()
                  if isSelected {
                    Image(systemName: "checkmark")
                      .font(.body.weight(.semibold))
                      .foregroundStyle(.primary)
                  }
                }
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .accessibilityAddTraits(isSelected ? .isSelected : [])
            }
          }
        }
      }
    }
    .searchable(
      text: $query,
      placement: .navigationBarDrawer(displayMode: .always),
      prompt: picker?.searchPlaceholder ?? ""
    )
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .principal) {
        Text(picker?.pickerTitle ?? "")
          .font(.headline)
          .lineLimit(1)
      }
    }
  }
}

/// Reusable searchable multi-select member picker grouped by role (`Agents`, `Humans`).
struct CreateSheetMemberPickerView: View {
  @ObservedObject var model: CreateSheetModel
  @State private var query = ""

  private var members: CreateSheetMembers? { model.state.members }

  private var groupedCandidates: [(group: String, items: [CreateSheetMember])] {
    guard let members else {
      return []
    }
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let filtered = needle.isEmpty
      ? members.candidates
      : members.candidates.filter {
        $0.name.lowercased().contains(needle) || $0.handle.lowercased().contains(needle)
      }
    var order: [String] = []
    var buckets: [String: [CreateSheetMember]] = [:]
    for item in filtered {
      if buckets[item.group] == nil {
        order.append(item.group)
      }
      buckets[item.group, default: []].append(item)
    }
    return order.map { ($0, buckets[$0] ?? []) }
  }

  var body: some View {
    let selectedSet = Set(members?.selectedIds ?? [])

    List {
      ForEach(groupedCandidates, id: \.group) { section in
        Section(section.group) {
          ForEach(section.items) { member in
            let isSelected = selectedSet.contains(member.id)
            Button {
              toggle(member.id)
            } label: {
              HStack(spacing: 12) {
                NativeSheetAvatarView(
                  imagePath: member.avatar?.image,
                  initial: member.avatar?.initial ?? String(member.name.prefix(1)).uppercased(),
                  size: 32
                )
                VStack(alignment: .leading, spacing: 1) {
                  Text(member.name)
                    .font(.body)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                  Text("@\(member.handle)")
                    .font(.caption.monospaced())
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                }
                Spacer()
                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                  .foregroundColor(isSelected ? .primary : Color(uiColor: .tertiaryLabel))
                  .imageScale(.large)
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(isSelected ? .isSelected : [])
          }
        }
      }
    }
    .searchable(
      text: $query,
      placement: .navigationBarDrawer(displayMode: .always),
      prompt: members?.searchPlaceholder ?? ""
    )
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .principal) {
        Text(members?.pickerTitle ?? "")
          .font(.headline)
          .lineLimit(1)
      }
      if let members, !members.selectedIds.isEmpty {
        ToolbarItem(placement: .navigationBarTrailing) {
          Button(members.clearLabel) {
            model.send(["kind": "membersChange", "ids": [String]()])
          }
        }
      }
    }
  }

  private func toggle(_ id: String) {
    guard let members else {
      return
    }
    var next = members.selectedIds
    if let index = next.firstIndex(of: id) {
      next.remove(at: index)
    } else {
      next.append(id)
    }
    model.send(["kind": "membersChange", "ids": next])
  }
}

/// Loads authenticated participant avatars via the shared `SilverhandMediaCache`,
/// falling back to a neutral monogram circle until loaded.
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
