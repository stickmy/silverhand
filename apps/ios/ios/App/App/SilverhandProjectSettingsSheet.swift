import SwiftUI
import UIKit

// MARK: - Protocol State

struct ProjectSettingsAvatar: Decodable, Hashable {
  let image: String?
  let initial: String
}

struct ProjectSettingsConfirmCopy: Decodable, Hashable {
  let title: String
  let message: String
  let confirmLabel: String
  let cancelLabel: String
  let destructive: Bool
}

struct ProjectSettingsMemberRow: Decodable, Identifiable, Hashable {
  let id: String
  let kind: String
  let name: String
  let handle: String
  let roleLabel: String?
  let canRemove: Bool
  let avatar: ProjectSettingsAvatar?

  var stableKey: String { "\(kind):\(id)" }
}

struct ProjectSettingsAddCandidate: Decodable, Identifiable, Hashable {
  let id: String
  let kind: String
  let name: String
  let handle: String
  let group: String
  let avatar: ProjectSettingsAvatar?

  var stableKey: String { "\(kind):\(id)" }
}

struct ProjectSettingsCapabilityItem: Decodable, Identifiable, Hashable {
  let key: String
  let label: String
  let hint: String
  let highlighted: Bool?

  var id: String { key }
}

struct ProjectSettingsCapabilityGroup: Decodable, Identifiable, Hashable {
  let id: String
  let label: String
  let items: [ProjectSettingsCapabilityItem]
}

struct ProjectSettingsAgentPermissionsRow: Decodable, Identifiable, Hashable {
  let id: String
  let name: String
  let handle: String
  let avatar: ProjectSettingsAvatar?
  let canEdit: Bool
  let loading: Bool
  let loadError: String?
  let granted: [String]
  let summary: String?
}

struct ProjectSettingsHumanRoleRow: Decodable, Identifiable, Hashable {
  let userId: String
  let name: String
  let handle: String
  let avatar: ProjectSettingsAvatar?
  let role: String
  let roleLabel: String
  let editable: Bool
  let transferConfirm: ProjectSettingsConfirmCopy?

  var id: String { userId }
}

struct ProjectSettingsState: Decodable, Equatable {
  let workspaceId: String
  let title: String
  let doneLabel: String
  let initialSection: String
  let focusAgentId: String?
  let general: General
  let members: Members?
  let permissions: Permissions?

  struct General: Decodable, Equatable {
    let sectionLabel: String
    let nameLabel: String
    let namePlaceholder: String
    let name: String
    let nameEditable: Bool
    let nameFootnote: String?
    let saveLabel: String
    let savingLabel: String
    let renamePending: Bool
    let renameError: String?
    let archive: ArchiveAction?
    let deleteAction: LifecycleAction?
    let leaveAction: LifecycleAction?
  }

  struct ArchiveAction: Decodable, Equatable {
    let title: String
    let description: String
    let buttonLabel: String
    let pendingLabel: String
    let pending: Bool
  }

  struct LifecycleAction: Decodable, Equatable {
    let title: String
    let description: String
    let buttonLabel: String
    let pendingLabel: String
    let pending: Bool
    let confirm: ProjectSettingsConfirmCopy
  }

  struct Members: Decodable, Equatable {
    let navLabel: String
    let title: String
    let emptyLabel: String
    let loading: Bool
    let removeLabel: String
    let removePending: Bool
    let items: [ProjectSettingsMemberRow]
    let add: AddMembers?
    let error: String?
  }

  struct AddMembers: Decodable, Equatable {
    let buttonLabel: String
    let pickerTitle: String
    let searchPlaceholder: String
    let emptyLabel: String
    let pending: Bool
    let candidates: [ProjectSettingsAddCandidate]
  }

  struct Permissions: Decodable, Equatable {
    let sectionLabel: String
    let agentsNavLabel: String
    let humansNavLabel: String
    let agentsTitle: String
    let humansTitle: String
    let agentsEmptyLabel: String
    let humansEmptyLabel: String
    let loading: Bool
    let loadError: String?
    let retryLabel: String
    let readOnlyAgentNotice: String
    let readOnlyHumanNotice: String
    let saveLabel: String
    let savingLabel: String
    let cancelLabel: String
    let capabilitySaving: Bool
    let capabilityError: String?
    let capabilityNotice: String?
    let capabilityGroups: [ProjectSettingsCapabilityGroup]
    let agents: [ProjectSettingsAgentPermissionsRow]
    let selectedAgentId: String?
    let humans: Humans
  }

  struct Humans: Decodable, Equatable {
    let viewerIsOwner: Bool
    let pending: Bool
    let error: String?
    let notice: String?
    let roleOptions: [RoleOption]
    let transferLabel: String
    let items: [ProjectSettingsHumanRoleRow]
  }

  struct RoleOption: Decodable, Identifiable, Equatable {
    let value: String
    let label: String

    var id: String { value }
  }

  var isBusy: Bool {
    general.renamePending
      || general.archive?.pending == true
      || general.deleteAction?.pending == true
      || general.leaveAction?.pending == true
      || permissions?.capabilitySaving == true
      || permissions?.humans.pending == true
  }
}

// MARK: - Model & Presenter

@MainActor
final class ProjectSettingsSheetModel: ObservableObject {
  @Published var state: ProjectSettingsState
  @Published var localName: String
  let send: ([String: Any]) -> Void

  init(state: ProjectSettingsState, send: @escaping ([String: Any]) -> Void) {
    self.state = state
    self.localName = state.general.name
    self.send = send
  }

  func update(_ next: ProjectSettingsState) {
    let workspaceChanged = state.workspaceId != next.workspaceId
    let serverNameChanged = state.general.name != next.general.name
    state = next
    if workspaceChanged || serverNameChanged {
      localName = next.general.name
    }
  }
}

/// Presents native SwiftUI Project Settings over the host view controller
/// (`.pageSheet` on compact iPhone/Duo, `.formSheet` on iPad / open Duo).
@MainActor
final class ProjectSettingsSheetPresenter {
  var onEvent: (([String: Any]) -> Void)?

  private var model: ProjectSettingsSheetModel?
  private weak var controller: UIViewController?
  private var dismissal: Dismissal?

  func show(_ state: ProjectSettingsState, from host: UIViewController) -> Bool {
    if let model, let controller, controller.presentingViewController != nil {
      model.update(state)
      controller.overrideUserInterfaceStyle = host.traitCollection.userInterfaceStyle
      controller.isModalInPresentation = state.isBusy
      return true
    }
    guard host.presentedViewController == nil else {
      return false
    }

    let model = ProjectSettingsSheetModel(state: state) { [weak self] event in
      self?.onEvent?(event)
    }
    let controller = UIHostingController(rootView: AnyView(EmptyView()))
    controller.rootView = AnyView(
      ProjectSettingsRootView(
        model: model,
        onDone: { [weak self, weak controller] in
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
    controller.isModalInPresentation = state.isBusy
    let regular = host.traitCollection.horizontalSizeClass == .regular
    controller.modalPresentationStyle = regular ? .formSheet : .pageSheet
    if regular {
      controller.preferredContentSize = CGSize(width: 540, height: 640)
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

// MARK: - Root Settings View

private struct PendingProjectAlert: Identifiable {
  let id = UUID()
  let copy: ProjectSettingsConfirmCopy
  let onConfirm: () -> Void
}

private struct ProjectSettingsRootView: View {
  @ObservedObject var model: ProjectSettingsSheetModel
  let onDone: () -> Void

  @State private var showMembers = false
  @State private var showAgentPermissions = false
  @State private var didApplyInitialSection = false
  @State private var pendingAlert: PendingProjectAlert?

  private var state: ProjectSettingsState { model.state }

  private var trimmedName: String {
    model.localName.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var renameDirty: Bool {
    !trimmedName.isEmpty && trimmedName != state.general.name
  }

  var body: some View {
    NavigationView {
      Form {
        nameSection
        if let members = state.members {
          membersSection(members)
        }
        if let permissions = state.permissions {
          permissionsSection(permissions)
        }
        if let archive = state.general.archive {
          archiveSection(archive)
        }
        if let deleteAction = state.general.deleteAction {
          lifecycleActionSection(deleteAction, eventKind: "deleteProject", destructive: true)
        }
        if let leaveAction = state.general.leaveAction {
          lifecycleActionSection(leaveAction, eventKind: "leaveProject", destructive: false)
        }
      }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .principal) {
          Text(state.title)
            .font(.headline)
            .lineLimit(1)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: onDone) {
            Text(state.doneLabel).font(.body.weight(.semibold))
          }
          .disabled(state.isBusy)
        }
      }
    }
    .navigationViewStyle(.stack)
    .alert(
      pendingAlert?.copy.title ?? "",
      isPresented: Binding(
        get: { pendingAlert != nil },
        set: { if !$0 { pendingAlert = nil } }
      ),
      presenting: pendingAlert
    ) { alert in
      Button(alert.copy.cancelLabel, role: .cancel) {}
      Button(
        alert.copy.confirmLabel,
        role: alert.copy.destructive ? .destructive : nil
      ) {
        alert.onConfirm()
      }
    } message: { alert in
      Text(alert.copy.message)
    }
    .onAppear {
      guard !didApplyInitialSection else {
        return
      }
      didApplyInitialSection = true
      if state.initialSection == "members", state.members != nil {
        showMembers = true
      } else if state.initialSection == "agents", state.permissions != nil {
        showAgentPermissions = true
      }
    }
  }

  private var nameSection: some View {
    Section {
      if state.general.nameEditable {
        HStack(spacing: 10) {
          TextField(state.general.namePlaceholder, text: $model.localName)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.done)
            .disabled(state.general.renamePending)
            .onSubmit {
              if renameDirty && !state.general.renamePending {
                model.send(["kind": "rename", "name": model.localName])
              }
            }
          if state.general.renamePending {
            ProgressView()
              .controlSize(.small)
              .accessibilityLabel(state.general.savingLabel)
          } else if renameDirty {
            Button {
              model.send(["kind": "rename", "name": model.localName])
            } label: {
              Text(state.general.saveLabel)
                .font(.subheadline.weight(.semibold))
            }
          }
        }
      } else {
        Text(state.general.name)
          .foregroundStyle(.primary)
      }

      if let error = state.general.renameError, !error.isEmpty {
        Text(error)
          .font(.footnote)
          .foregroundStyle(.red)
      }
    } header: {
      Text(state.general.nameLabel)
    } footer: {
      if let footnote = state.general.nameFootnote, !footnote.isEmpty {
        Text(footnote)
      }
    }
  }

  private func membersSection(_ members: ProjectSettingsState.Members) -> some View {
    Section {
      NavigationLink(isActive: $showMembers) {
        ProjectMembersView(model: model)
      } label: {
        HStack(spacing: 12) {
          Image(systemName: "person.2")
            .foregroundStyle(.secondary)
            .frame(width: 22)
          Text(members.navLabel)
          Spacer()
          if !members.loading {
            Text("\(members.items.count)")
              .foregroundStyle(.secondary)
          }
        }
      }
    }
  }

  private func permissionsSection(_ permissions: ProjectSettingsState.Permissions) -> some View {
    Section(permissions.sectionLabel) {
      NavigationLink(isActive: $showAgentPermissions) {
        ProjectAgentPermissionsView(model: model)
      } label: {
        HStack(spacing: 12) {
          Image(systemName: "checkmark.shield")
            .foregroundStyle(.secondary)
            .frame(width: 22)
          Text(permissions.agentsNavLabel)
          Spacer()
          if !permissions.loading {
            Text("\(permissions.agents.count)")
              .foregroundStyle(.secondary)
          }
        }
      }

      NavigationLink {
        ProjectHumanRolesView(model: model)
      } label: {
        HStack(spacing: 12) {
          Image(systemName: "person.badge.key")
            .foregroundStyle(.secondary)
            .frame(width: 22)
          Text(permissions.humansNavLabel)
          Spacer()
          if !permissions.loading {
            Text("\(permissions.humans.items.count)")
              .foregroundStyle(.secondary)
          }
        }
      }
    }
  }

  private func archiveSection(_ archive: ProjectSettingsState.ArchiveAction) -> some View {
    Section {
      Button {
        model.send(["kind": "toggleArchive"])
      } label: {
        HStack {
          Text(archive.pending ? archive.pendingLabel : archive.buttonLabel)
          Spacer()
          if archive.pending {
            ProgressView().controlSize(.small)
          }
        }
      }
      .disabled(archive.pending)
    } footer: {
      Text(archive.description)
    }
  }

  private func lifecycleActionSection(
    _ action: ProjectSettingsState.LifecycleAction,
    eventKind: String,
    destructive: Bool
  ) -> some View {
    Section {
      Button(role: destructive ? .destructive : nil) {
        pendingAlert = PendingProjectAlert(copy: action.confirm) {
          model.send(["kind": eventKind])
        }
      } label: {
        HStack {
          Text(action.pending ? action.pendingLabel : action.buttonLabel)
          Spacer()
          if action.pending {
            ProgressView().controlSize(.small)
          }
        }
      }
      .disabled(action.pending)
    } footer: {
      Text(action.description)
    }
  }
}

// MARK: - Members Sub-view

private struct ProjectMembersView: View {
  @ObservedObject var model: ProjectSettingsSheetModel
  @State private var showAddPicker = false

  private var members: ProjectSettingsState.Members? { model.state.members }

  var body: some View {
    List {
      if let error = members?.error, !error.isEmpty {
        Section {
          Text(error)
            .font(.footnote)
            .foregroundStyle(.red)
        }
      }

      if let members {
        if members.loading {
          Section {
            HStack {
              Spacer()
              ProgressView()
              Spacer()
            }
          }
        } else if members.items.isEmpty {
          Section {
            Text(members.emptyLabel)
              .foregroundStyle(.secondary)
          }
        } else {
          Section {
            ForEach(members.items, id: \.stableKey) { row in
              Button {
                model.send(["kind": "openMember", "memberKind": row.kind, "id": row.id])
              } label: {
                HStack(spacing: 12) {
                  NativeSheetAvatarView(
                    imagePath: row.avatar?.image,
                    initial: row.avatar?.initial ?? String(row.name.prefix(1)).uppercased(),
                    size: 32
                  )
                  VStack(alignment: .leading, spacing: 1) {
                    Text(row.name)
                      .font(.body)
                      .foregroundStyle(.primary)
                      .lineLimit(1)
                    Text("@\(row.handle)")
                      .font(.caption.monospaced())
                      .foregroundStyle(.secondary)
                      .lineLimit(1)
                  }
                  Spacer()
                  if let roleLabel = row.roleLabel, !roleLabel.isEmpty {
                    Text(roleLabel)
                      .font(.caption)
                      .foregroundStyle(.secondary)
                  }
                  Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundColor(Color(uiColor: .tertiaryLabel))
                }
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                if row.canRemove {
                  Button(role: .destructive) {
                    model.send(["kind": "removeMember", "memberKind": row.kind, "id": row.id])
                  } label: {
                    Text(members.removeLabel)
                  }
                  .disabled(members.removePending)
                }
              }
              .contextMenu {
                if row.canRemove {
                  Button(role: .destructive) {
                    model.send(["kind": "removeMember", "memberKind": row.kind, "id": row.id])
                  } label: {
                    Label(members.removeLabel, systemImage: "person.badge.minus")
                  }
                }
              }
            }
          }
        }
      }
    }
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .principal) {
        Text(members?.title ?? "")
          .font(.headline)
          .lineLimit(1)
      }
      if let add = members?.add {
        ToolbarItem(placement: .navigationBarTrailing) {
          Button {
            showAddPicker = true
          } label: {
            Image(systemName: "plus")
          }
          .accessibilityLabel(add.buttonLabel)
          .disabled(add.pending)
        }
      }
    }
    .sheet(isPresented: $showAddPicker) {
      ProjectAddMemberPickerView(model: model)
    }
  }
}

private struct ProjectAddMemberPickerView: View {
  @ObservedObject var model: ProjectSettingsSheetModel
  @Environment(\.dismiss) private var dismiss
  @State private var query = ""

  private var add: ProjectSettingsState.AddMembers? { model.state.members?.add }

  private var groupedCandidates: [(group: String, items: [ProjectSettingsAddCandidate])] {
    guard let add else {
      return []
    }
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let filtered = needle.isEmpty
      ? add.candidates
      : add.candidates.filter {
        $0.name.lowercased().contains(needle) || $0.handle.lowercased().contains(needle)
      }
    var order: [String] = []
    var buckets: [String: [ProjectSettingsAddCandidate]] = [:]
    for item in filtered {
      if buckets[item.group] == nil {
        order.append(item.group)
      }
      buckets[item.group, default: []].append(item)
    }
    return order.map { ($0, buckets[$0] ?? []) }
  }

  var body: some View {
    NavigationView {
      List {
        if groupedCandidates.isEmpty {
          Text(add?.emptyLabel ?? "")
            .foregroundStyle(.secondary)
        } else {
          ForEach(groupedCandidates, id: \.group) { section in
            Section(section.group) {
              ForEach(section.items, id: \.stableKey) { candidate in
                Button {
                  model.send([
                    "kind": "addMember",
                    "memberKind": candidate.kind,
                    "id": candidate.id,
                  ])
                  dismiss()
                } label: {
                  HStack(spacing: 12) {
                    NativeSheetAvatarView(
                      imagePath: candidate.avatar?.image,
                      initial: candidate.avatar?.initial ?? String(candidate.name.prefix(1)).uppercased(),
                      size: 32
                    )
                    VStack(alignment: .leading, spacing: 1) {
                      Text(candidate.name)
                        .font(.body)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                      Text("@\(candidate.handle)")
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    }
                    Spacer()
                  }
                  .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
              }
            }
          }
        }
      }
      .searchable(
        text: $query,
        placement: .navigationBarDrawer(displayMode: .always),
        prompt: add?.searchPlaceholder ?? ""
      )
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .principal) {
          Text(add?.pickerTitle ?? "")
            .font(.headline)
            .lineLimit(1)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(model.state.doneLabel) {
            dismiss()
          }
        }
      }
    }
    .navigationViewStyle(.stack)
  }
}

// MARK: - Agent Permissions Sub-views

private struct ProjectAgentPermissionsView: View {
  @ObservedObject var model: ProjectSettingsSheetModel
  @State private var pushedAgentId: String?
  @State private var didApplyFocus = false

  private var permissions: ProjectSettingsState.Permissions? { model.state.permissions }

  var body: some View {
    List {
      if let permissions {
        if permissions.loading {
          Section {
            HStack {
              Spacer()
              ProgressView()
              Spacer()
            }
          }
        } else if let loadError = permissions.loadError, !loadError.isEmpty {
          Section {
            VStack(alignment: .leading, spacing: 8) {
              Text(loadError)
                .font(.footnote)
                .foregroundStyle(.red)
              Button(permissions.retryLabel) {
                model.send(["kind": "retryPermissions"])
              }
            }
          }
        } else if permissions.agents.isEmpty {
          Section {
            Text(permissions.agentsEmptyLabel)
              .foregroundStyle(.secondary)
          }
        } else {
          Section {
            ForEach(permissions.agents) { agent in
              NavigationLink(
                tag: agent.id,
                selection: $pushedAgentId
              ) {
                ProjectAgentCapabilityView(model: model, agentId: agent.id)
              } label: {
                HStack(spacing: 12) {
                  NativeSheetAvatarView(
                    imagePath: agent.avatar?.image,
                    initial: agent.avatar?.initial ?? String(agent.name.prefix(1)).uppercased(),
                    size: 32
                  )
                  VStack(alignment: .leading, spacing: 1) {
                    Text(agent.name)
                      .font(.body)
                      .foregroundStyle(.primary)
                      .lineLimit(1)
                    Text("@\(agent.handle)")
                      .font(.caption.monospaced())
                      .foregroundStyle(.secondary)
                      .lineLimit(1)
                  }
                  Spacer()
                }
              }
            }
          }
        }
      }
    }
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .principal) {
        Text(permissions?.agentsTitle ?? "")
          .font(.headline)
          .lineLimit(1)
      }
    }
    .onAppear {
      guard !didApplyFocus else {
        return
      }
      didApplyFocus = true
      if let focus = model.state.focusAgentId,
        permissions?.agents.contains(where: { $0.id == focus }) == true
      {
        pushedAgentId = focus
      }
    }
  }
}

private struct ProjectAgentCapabilityView: View {
  @ObservedObject var model: ProjectSettingsSheetModel
  let agentId: String

  @State private var draft: Set<String>?

  private var permissions: ProjectSettingsState.Permissions? { model.state.permissions }
  private var agent: ProjectSettingsState.AgentsElement? {
    permissions?.agents.first { $0.id == agentId }
  }

  private var serverSet: Set<String> {
    Set(agent?.granted ?? [])
  }

  private var effectiveSet: Set<String> {
    draft ?? serverSet
  }

  private var isDirty: Bool {
    guard let draft else {
      return false
    }
    return draft != serverSet
  }

  var body: some View {
    Form {
      if let permissions, let agent {
        if let err = permissions.capabilityError, !err.isEmpty {
          Section {
            Text(err)
              .font(.footnote)
              .foregroundStyle(.red)
          }
        } else if let notice = permissions.capabilityNotice, !notice.isEmpty {
          Section {
            Text(notice)
              .font(.footnote)
              .foregroundStyle(.secondary)
          }
        }

        if !agent.canEdit {
          Section {
            Text(permissions.readOnlyAgentNotice)
              .font(.footnote)
              .foregroundStyle(.secondary)
          }
        }

        if agent.loading {
          Section {
            HStack {
              Spacer()
              ProgressView()
              Spacer()
            }
          }
        } else if let loadError = agent.loadError, !loadError.isEmpty {
          Section {
            VStack(alignment: .leading, spacing: 8) {
              Text(loadError)
                .font(.footnote)
                .foregroundStyle(.red)
              Button(permissions.retryLabel) {
                model.send(["kind": "retryPermissions"])
              }
            }
          }
        } else {
          ForEach(permissions.capabilityGroups) { group in
            Section {
              ForEach(group.items) { item in
                Toggle(
                  isOn: Binding(
                    get: { effectiveSet.contains(item.key) },
                    set: { enabled in
                      guard agent.canEdit && !permissions.capabilitySaving else {
                        return
                      }
                      var next = effectiveSet
                      if enabled {
                        next.insert(item.key)
                      } else {
                        next.remove(item.key)
                      }
                      draft = next
                    }
                  )
                ) {
                  VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                      Text(item.label)
                        .font(.subheadline)
                        .foregroundStyle(.primary)
                      if item.highlighted == true {
                        Circle()
                          .fill(Color.accentColor)
                          .frame(width: 6, height: 6)
                      }
                    }
                    Text(item.hint)
                      .font(.caption)
                      .foregroundStyle(.secondary)
                  }
                }
                .disabled(!agent.canEdit || permissions.capabilitySaving)
              }
            } header: {
              Text(group.label)
            }
          }

          if let summary = agent.summary, !summary.isEmpty {
            Section {
              EmptyView()
            } footer: {
              Text(summary)
            }
          }
        }
      }
    }
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .principal) {
        Text(agent?.name ?? "")
          .font(.headline)
          .lineLimit(1)
      }
      if let permissions, let agent, agent.canEdit {
        ToolbarItem(placement: .navigationBarTrailing) {
          if permissions.capabilitySaving {
            ProgressView()
              .controlSize(.small)
              .accessibilityLabel(permissions.savingLabel)
          } else if isDirty {
            Button {
              model.send([
                "kind": "saveAgentCapabilities",
                "agentId": agent.id,
                "capabilities": Array(effectiveSet),
              ])
            } label: {
              Text(permissions.saveLabel).font(.body.weight(.semibold))
            }
          }
        }
      }
    }
    .onAppear {
      model.send(["kind": "selectPermissionAgent", "agentId": agentId])
    }
    .onChange(of: agent?.granted ?? []) { _ in
      draft = nil
    }
    .onChange(of: permissions?.capabilityError) { err in
      if let err, !err.isEmpty {
        draft = nil
      }
    }
  }
}

private extension ProjectSettingsState {
  typealias AgentsElement = ProjectSettingsAgentPermissionsRow
}

// MARK: - Human Roles Sub-view

private struct ProjectHumanRolesView: View {
  @ObservedObject var model: ProjectSettingsSheetModel
  @State private var pendingTransfer: PendingProjectAlert?

  private var permissions: ProjectSettingsState.Permissions? { model.state.permissions }
  private var humans: ProjectSettingsState.Humans? { permissions?.humans }

  var body: some View {
    List {
      if let permissions, let humans {
        if let err = humans.error, !err.isEmpty {
          Section {
            Text(err)
              .font(.footnote)
              .foregroundStyle(.red)
          }
        } else if let notice = humans.notice, !notice.isEmpty {
          Section {
            Text(notice)
              .font(.footnote)
              .foregroundStyle(.secondary)
          }
        }

        if permissions.loading {
          Section {
            HStack {
              Spacer()
              ProgressView()
              Spacer()
            }
          }
        } else if let loadError = permissions.loadError, !loadError.isEmpty {
          Section {
            VStack(alignment: .leading, spacing: 8) {
              Text(loadError)
                .font(.footnote)
                .foregroundStyle(.red)
              Button(permissions.retryLabel) {
                model.send(["kind": "retryPermissions"])
              }
            }
          }
        } else if humans.items.isEmpty {
          Section {
            Text(permissions.humansEmptyLabel)
              .foregroundStyle(.secondary)
          }
        } else {
          if !humans.viewerIsOwner {
            Section {
              Text(permissions.readOnlyHumanNotice)
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
          }

          Section {
            ForEach(humans.items) { member in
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
                if member.editable {
                  Menu {
                    ForEach(humans.roleOptions) { option in
                      Button {
                        if option.value != member.role {
                          model.send([
                            "kind": "updateHumanRole",
                            "userId": member.userId,
                            "role": option.value,
                          ])
                        }
                      } label: {
                        if option.value == member.role {
                          Label(option.label, systemImage: "checkmark")
                        } else {
                          Text(option.label)
                        }
                      }
                    }
                    if let confirm = member.transferConfirm {
                      Divider()
                      Button(humans.transferLabel) {
                        pendingTransfer = PendingProjectAlert(copy: confirm) {
                          model.send(["kind": "transferOwnership", "userId": member.userId])
                        }
                      }
                    }
                  } label: {
                    HStack(spacing: 4) {
                      Text(member.roleLabel)
                        .font(.subheadline)
                      Image(systemName: "chevron.up.chevron.down")
                        .font(.caption2)
                    }
                    .foregroundStyle(.secondary)
                  }
                  .disabled(humans.pending)
                } else {
                  Text(member.roleLabel)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                }
              }
            }
          }
        }
      }
    }
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .principal) {
        Text(permissions?.humansTitle ?? "")
          .font(.headline)
          .lineLimit(1)
      }
    }
    .alert(
      pendingTransfer?.copy.title ?? "",
      isPresented: Binding(
        get: { pendingTransfer != nil },
        set: { if !$0 { pendingTransfer = nil } }
      ),
      presenting: pendingTransfer
    ) { alert in
      Button(alert.copy.cancelLabel, role: .cancel) {}
      Button(
        alert.copy.confirmLabel,
        role: alert.copy.destructive ? .destructive : nil
      ) {
        alert.onConfirm()
      }
    } message: { alert in
      Text(alert.copy.message)
    }
  }
}
