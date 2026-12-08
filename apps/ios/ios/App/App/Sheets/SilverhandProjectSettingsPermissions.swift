import SwiftUI

// MARK: - Agent Permissions Sub-views

struct ProjectAgentPermissionsView: View {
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

struct ProjectAgentCapabilityView: View {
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
                    if let hint = item.hint, !hint.isEmpty {
                      Text(hint)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    }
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

extension ProjectSettingsState {
  typealias AgentsElement = ProjectSettingsAgentPermissionsRow
}

// MARK: - Human Roles Sub-view

struct ProjectHumanRolesView: View {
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
