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
  let hint: String?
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

struct ProjectSettingsInviteRow: Decodable, Identifiable, Hashable {
  let id: String
  let url: String
  let displayUrl: String
  let expiryLabel: String
  let expired: Bool
  let usesLabel: String
  let exhausted: Bool
  let expiryPreset: String
  let maxUses: Int?
}

struct ProjectSettingsState: Decodable, Equatable {
  let workspaceId: String
  let title: String
  let doneLabel: String
  let initialSection: String
  let focusAgentId: String?
  let general: General
  let members: Members?
  let invites: Invites?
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
    let buttonLabel: String
    let pendingLabel: String
    let pending: Bool
  }

  struct LifecycleAction: Decodable, Equatable {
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

  struct Invites: Decodable, Equatable {
    let navLabel: String
    let title: String
    let createLabel: String
    let emptyLabel: String
    let loading: Bool
    let createPending: Bool
    let updatePending: Bool
    let revokePending: Bool
    let copyLabel: String
    let copiedLabel: String
    let editLabel: String
    let revokeLabel: String
    let expiryLabel: String
    let expiryOptions: [RoleOption]
    let maxUsesLabel: String
    let maxUsesPlaceholder: String
    let saveLabel: String
    let savingLabel: String
    let cancelLabel: String
    let revokeConfirm: ProjectSettingsConfirmCopy
    let items: [ProjectSettingsInviteRow]
    let error: String?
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
      || invites?.createPending == true
      || invites?.updatePending == true
      || invites?.revokePending == true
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
  var onEvent: (([String: Any]) -> Void)? {
    didSet { presenter.onEvent = onEvent }
  }

  private let presenter = NativeSwiftUISheetPresenter<
    ProjectSettingsState, ProjectSettingsSheetModel
  >(
    configuration: .init(
      makeModel: { state, send in ProjectSettingsSheetModel(state: state, send: send) },
      updateModel: { model, state in model.update(state) },
      makeView: { model, onDone in
        AnyView(ProjectSettingsRootView(model: model, onDone: onDone))
      },
      isLocked: { $0.isBusy },
      regularSize: { _ in CGSize(width: 540, height: 640) },
      compactDetents: [.large()]
    )
  )

  func show(_ state: ProjectSettingsState, from host: UIViewController) -> Bool {
    presenter.show(state, from: host)
  }

  func hide() {
    presenter.hide()
  }
}

// MARK: - Root Settings View

struct PendingProjectAlert: Identifiable {
  let id = UUID()
  let copy: ProjectSettingsConfirmCopy
  let onConfirm: () -> Void
}

private struct ProjectSettingsRootView: View {
  @ObservedObject var model: ProjectSettingsSheetModel
  let onDone: () -> Void

  @State private var showMembers = false
  @State private var showInvites = false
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
        if state.members != nil || state.invites != nil {
          membershipSection
        }
        if let permissions = state.permissions {
          permissionsSection(permissions)
        }
        if state.general.archive != nil
          || state.general.deleteAction != nil
          || state.general.leaveAction != nil
        {
          lifecycleSection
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
      } else if state.initialSection == "invites", state.invites != nil {
        showInvites = true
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

  private var membershipSection: some View {
    Section {
      if let members = state.members {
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

      if let invites = state.invites {
        NavigationLink(isActive: $showInvites) {
          ProjectInviteLinksView(model: model)
        } label: {
          HStack(spacing: 12) {
            ProjectInviteTicketIcon()
              .foregroundStyle(.secondary)
              .frame(width: 22)
            Text(invites.navLabel)
            Spacer()
            if !invites.loading {
              Text("\(invites.items.count)")
                .foregroundStyle(.secondary)
            }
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

  private var lifecycleSection: some View {
    Section {
      if let archive = state.general.archive {
        archiveButton(archive)
      }
      if let deleteAction = state.general.deleteAction {
        lifecycleActionButton(deleteAction, eventKind: "deleteProject", destructive: true)
      }
      if let leaveAction = state.general.leaveAction {
        lifecycleActionButton(leaveAction, eventKind: "leaveProject", destructive: false)
      }
    }
  }

  private func archiveButton(_ archive: ProjectSettingsState.ArchiveAction) -> some View {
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
  }

  private func lifecycleActionButton(
    _ action: ProjectSettingsState.LifecycleAction,
    eventKind: String,
    destructive: Bool
  ) -> some View {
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
  }
}

/// Crisp vector Lucide `Ticket` matching Web's `InviteLinkIcon` at native SF
/// Symbol stroke weight so it aligns cleanly with `person.2` and `checkmark.shield`.
private struct ProjectInviteTicketIcon: View {
  var body: some View {
    ProjectInviteTicketShape()
      .stroke(style: StrokeStyle(lineWidth: 1.45, lineCap: .round, lineJoin: .round))
      .frame(width: 22, height: 22)
  }
}

private struct ProjectInviteTicketShape: Shape {
  func path(in rect: CGRect) -> Path {
    let sx = rect.width / 24
    let sy = rect.height / 24
    let s = min(sx, sy)
    let ox = rect.minX + (rect.width - 24 * s) / 2
    let oy = rect.minY + (rect.height - 24 * s) / 2

    func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
      CGPoint(x: ox + x * s, y: oy + y * s)
    }

    var path = Path()
    path.move(to: pt(2, 9))
    path.addArc(
      center: pt(2, 12),
      radius: 3 * s,
      startAngle: .degrees(-90),
      endAngle: .degrees(90),
      clockwise: false
    )
    path.addLine(to: pt(2, 17))
    path.addArc(
      center: pt(4, 17),
      radius: 2 * s,
      startAngle: .degrees(180),
      endAngle: .degrees(90),
      clockwise: true
    )
    path.addLine(to: pt(20, 19))
    path.addArc(
      center: pt(20, 17),
      radius: 2 * s,
      startAngle: .degrees(90),
      endAngle: .degrees(0),
      clockwise: true
    )
    path.addLine(to: pt(22, 15))
    path.addArc(
      center: pt(22, 12),
      radius: 3 * s,
      startAngle: .degrees(90),
      endAngle: .degrees(270),
      clockwise: false
    )
    path.addLine(to: pt(22, 7))
    path.addArc(
      center: pt(20, 7),
      radius: 2 * s,
      startAngle: .degrees(0),
      endAngle: .degrees(-90),
      clockwise: true
    )
    path.addLine(to: pt(4, 5))
    path.addArc(
      center: pt(4, 7),
      radius: 2 * s,
      startAngle: .degrees(-90),
      endAngle: .degrees(-180),
      clockwise: true
    )
    path.closeSubpath()

    path.move(to: pt(13, 5))
    path.addLine(to: pt(13, 7))
    path.move(to: pt(13, 11))
    path.addLine(to: pt(13, 13))
    path.move(to: pt(13, 17))
    path.addLine(to: pt(13, 19))

    return path
  }
}
