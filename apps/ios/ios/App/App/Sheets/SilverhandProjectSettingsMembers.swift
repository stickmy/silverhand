import SwiftUI

// MARK: - Members Sub-view

struct ProjectMembersView: View {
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

struct ProjectAddMemberPickerView: View {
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
