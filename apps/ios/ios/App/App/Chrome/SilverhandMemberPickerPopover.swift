import UIKit

struct ChannelHeaderMemberPickerCandidateState: Decodable, Equatable {
  let id: String
  let kind: String
  let label: String
  let handle: String
  let avatar: String?
  let initial: String
}

struct ChannelHeaderMemberPickerGroupState: Decodable, Equatable {
  let label: String
  let items: [ChannelHeaderMemberPickerCandidateState]
}

struct ChannelHeaderMemberPickerState: Decodable, Equatable {
  let title: String
  let searchPlaceholder: String
  let noMatchesLabel: String
  let loading: Bool
  let busy: Bool
  let emptyHint: String
  let error: String?
  let groups: [ChannelHeaderMemberPickerGroupState]
}

/// Native iPadOS/iOS Liquid Glass popover anchored to `ChannelHeaderView`'s `+`
/// button for adding workspace agents and humans to a conversation.
@MainActor
final class ChannelHeaderMemberPickerController:
  UIViewController,
  UITableViewDataSource,
  UITableViewDelegate,
  UITextFieldDelegate,
  UIPopoverPresentationControllerDelegate
{
  let headerKey: String
  var onPick: ((String, String) -> Void)?
  var onDismiss: (() -> Void)?

  private var state: ChannelHeaderMemberPickerState
  private var filteredGroups: [ChannelHeaderMemberPickerGroupState] = []
  private var pendingCandidateKey: String?
  private var programmaticDismiss = false

  private let searchField = UISearchTextField()
  private let tableView = UITableView(frame: .zero, style: .plain)
  private let loadingSpinner = UIActivityIndicatorView(style: .medium)
  private let emptyLabel = UILabel()
  private let errorLabel = UILabel()
  private var errorTopConstraint: NSLayoutConstraint!
  private var errorBottomConstraint: NSLayoutConstraint!
  private let haptic = UIImpactFeedbackGenerator(style: .light)

  init(headerKey: String, state: ChannelHeaderMemberPickerState) {
    self.headerKey = headerKey
    self.state = state
    super.init(nibName: nil, bundle: nil)
    modalPresentationStyle = .popover
    refilter()
    updatePreferredSize()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .clear

    searchField.translatesAutoresizingMaskIntoConstraints = false
    searchField.placeholder = state.searchPlaceholder
    searchField.autocorrectionType = .no
    searchField.autocapitalizationType = .none
    searchField.clearButtonMode = .whileEditing
    searchField.returnKeyType = .done
    searchField.font = .systemFont(ofSize: 14)
    searchField.delegate = self
    searchField.addTarget(self, action: #selector(searchChanged), for: .editingChanged)
    view.addSubview(searchField)

    tableView.translatesAutoresizingMaskIntoConstraints = false
    tableView.backgroundColor = .clear
    tableView.clipsToBounds = true
    tableView.separatorStyle = .none
    tableView.rowHeight = 46
    tableView.sectionHeaderTopPadding = 4
    tableView.keyboardDismissMode = .onDrag
    tableView.contentInset = UIEdgeInsets(top: 0, left: 0, bottom: 12, right: 0)
    if #available(iOS 26.0, *) {
      tableView.topEdgeEffect.style = .soft
      tableView.bottomEdgeEffect.style = .soft
    }
    tableView.dataSource = self
    tableView.delegate = self
    tableView.register(MemberPickerCell.self, forCellReuseIdentifier: MemberPickerCell.reuseId)
    view.addSubview(tableView)

    loadingSpinner.translatesAutoresizingMaskIntoConstraints = false
    loadingSpinner.hidesWhenStopped = true
    view.addSubview(loadingSpinner)

    emptyLabel.translatesAutoresizingMaskIntoConstraints = false
    emptyLabel.font = .systemFont(ofSize: 13)
    emptyLabel.textColor = .secondaryLabel
    emptyLabel.textAlignment = .center
    emptyLabel.numberOfLines = 0
    emptyLabel.isHidden = true
    view.addSubview(emptyLabel)

    errorLabel.translatesAutoresizingMaskIntoConstraints = false
    errorLabel.font = .systemFont(ofSize: 12)
    errorLabel.textColor = .systemRed
    errorLabel.numberOfLines = 0
    errorLabel.isHidden = true
    view.addSubview(errorLabel)

    errorTopConstraint = errorLabel.topAnchor.constraint(equalTo: tableView.bottomAnchor, constant: 0)
    errorBottomConstraint = errorLabel.bottomAnchor.constraint(
      equalTo: view.safeAreaLayoutGuide.bottomAnchor,
      constant: 0
    )

    NSLayoutConstraint.activate([
      searchField.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
      searchField.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 12),
      searchField.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -12),
      searchField.heightAnchor.constraint(equalToConstant: 36),

      tableView.topAnchor.constraint(equalTo: searchField.bottomAnchor, constant: 6),
      tableView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      tableView.trailingAnchor.constraint(equalTo: view.trailingAnchor),

      errorTopConstraint,
      errorLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 14),
      errorLabel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -14),
      errorBottomConstraint,

      loadingSpinner.centerXAnchor.constraint(equalTo: tableView.centerXAnchor),
      loadingSpinner.centerYAnchor.constraint(equalTo: tableView.centerYAnchor),

      emptyLabel.centerXAnchor.constraint(equalTo: tableView.centerXAnchor),
      emptyLabel.centerYAnchor.constraint(equalTo: tableView.centerYAnchor),
      emptyLabel.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: 20),
      emptyLabel.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -20),
    ])

    syncUI()
  }

  func apply(_ next: ChannelHeaderMemberPickerState) {
    state = next
    if !next.busy {
      pendingCandidateKey = nil
    }
    refilter()
    if isViewLoaded {
      syncUI()
    }
    updatePreferredSize()
  }

  func dismissProgrammatically(animated: Bool = true) {
    guard presentingViewController != nil else { return }
    programmaticDismiss = true
    dismiss(animated: animated)
  }

  // MARK: - Filtering

  static func filterGroups(
    _ groups: [ChannelHeaderMemberPickerGroupState],
    query rawQuery: String
  ) -> [ChannelHeaderMemberPickerGroupState] {
    var normalized = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    while normalized.hasPrefix("@") {
      normalized.removeFirst()
    }
    guard !normalized.isEmpty else {
      return groups.filter { !$0.items.isEmpty }
    }
    return groups.compactMap { group in
      let matched = group.items.filter { item in
        item.label.lowercased().contains(normalized) || item.handle.lowercased().contains(normalized)
      }
      return matched.isEmpty ? nil : ChannelHeaderMemberPickerGroupState(label: group.label, items: matched)
    }
  }

  private var currentNormalizedQuery: String {
    var normalized = (searchField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    while normalized.hasPrefix("@") {
      normalized.removeFirst()
    }
    return normalized
  }

  private func refilter() {
    filteredGroups = Self.filterGroups(state.groups, query: searchField.text ?? "")
  }

  private func syncUI() {
    searchField.placeholder = state.searchPlaceholder
    let isEmpty = filteredGroups.isEmpty
    if isEmpty && state.loading {
      loadingSpinner.startAnimating()
      emptyLabel.isHidden = true
    } else {
      loadingSpinner.stopAnimating()
      emptyLabel.isHidden = !isEmpty
      emptyLabel.text = currentNormalizedQuery.isEmpty ? state.emptyHint : state.noMatchesLabel
    }

    if let error = state.error, !error.isEmpty {
      errorLabel.text = error
      errorLabel.isHidden = false
      errorTopConstraint.constant = 6
      errorBottomConstraint.constant = -12
    } else {
      errorLabel.text = nil
      errorLabel.isHidden = true
      errorTopConstraint.constant = 0
      errorBottomConstraint.constant = -10
    }

    tableView.reloadData()
  }

  private func updatePreferredSize() {
    let sectionCount = filteredGroups.count
    let rowCount = filteredGroups.reduce(0) { $0 + $1.items.count }
    let listHeight: CGFloat
    if rowCount == 0 {
      listHeight = 84
    } else {
      listHeight = CGFloat(sectionCount) * 26 + CGFloat(rowCount) * 46 + 12
    }
    let errorHeight: CGFloat = (state.error?.isEmpty == false) ? 34 : 0
    let targetHeight = min(380, max(152, 54 + listHeight + errorHeight))
    preferredContentSize = CGSize(width: 304, height: targetHeight)
  }

  @objc private func searchChanged() {
    refilter()
    syncUI()
    updatePreferredSize()
  }

  func textFieldShouldReturn(_ textField: UITextField) -> Bool {
    textField.resignFirstResponder()
    return true
  }

  // MARK: - UITableViewDataSource / Delegate

  func numberOfSections(in tableView: UITableView) -> Int {
    filteredGroups.count
  }

  func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
    filteredGroups[section].items.count
  }

  func tableView(_ tableView: UITableView, heightForHeaderInSection section: Int) -> CGFloat {
    24
  }

  func tableView(_ tableView: UITableView, viewForHeaderInSection section: Int) -> UIView? {
    let container = UIView()
    container.backgroundColor = .clear
    let label = UILabel()
    label.translatesAutoresizingMaskIntoConstraints = false
    label.font = .systemFont(ofSize: 11, weight: .semibold)
    label.textColor = .secondaryLabel
    label.text = filteredGroups[section].label.uppercased()
    container.addSubview(label)
    NSLayoutConstraint.activate([
      label.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 16),
      label.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -16),
      label.centerYAnchor.constraint(equalTo: container.centerYAnchor),
    ])
    return container
  }

  func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    let cell =
      tableView.dequeueReusableCell(withIdentifier: MemberPickerCell.reuseId, for: indexPath)
      as! MemberPickerCell
    let item = filteredGroups[indexPath.section].items[indexPath.row]
    let itemKey = "\(item.kind):\(item.id)"
    cell.apply(
      item: item,
      busy: state.busy,
      isPendingTarget: state.busy && pendingCandidateKey == itemKey
    )
    return cell
  }

  func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
    tableView.deselectRow(at: indexPath, animated: true)
    guard !state.busy else { return }
    let item = filteredGroups[indexPath.section].items[indexPath.row]
    pendingCandidateKey = "\(item.kind):\(item.id)"
    haptic.impactOccurred(intensity: 0.4)
    if let text = searchField.text, !text.isEmpty {
      searchField.text = ""
      refilter()
    }
    syncUI()
    onPick?(item.kind, item.id)
  }

  // MARK: - UIPopoverPresentationControllerDelegate

  func adaptivePresentationStyle(for controller: UIPresentationController) -> UIModalPresentationStyle {
    .none
  }

  func adaptivePresentationStyle(
    for controller: UIPresentationController,
    traitCollection: UITraitCollection
  ) -> UIModalPresentationStyle {
    .none
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    guard !programmaticDismiss else { return }
    onDismiss?()
  }
}

@MainActor
private final class MemberPickerCell: UITableViewCell {
  static let reuseId = "MemberPickerCell"

  private let highlightPill = UIView()
  private let avatarView = SilverhandAvatarView(side: 28, initialFontSize: 12)
  private let nameLabel = UILabel()
  private let handleLabel = UILabel()
  private let spinner = UIActivityIndicatorView(style: .medium)

  override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
    super.init(style: style, reuseIdentifier: reuseIdentifier)
    backgroundColor = .clear
    contentView.backgroundColor = .clear
    selectionStyle = .none

    highlightPill.translatesAutoresizingMaskIntoConstraints = false
    highlightPill.layer.cornerRadius = 10
    highlightPill.layer.cornerCurve = .continuous
    highlightPill.backgroundColor = .clear
    contentView.addSubview(highlightPill)

    nameLabel.translatesAutoresizingMaskIntoConstraints = false
    nameLabel.font = .systemFont(ofSize: 14.5, weight: .medium)
    nameLabel.textColor = .label
    nameLabel.lineBreakMode = .byTruncatingTail
    nameLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    nameLabel.setContentHuggingPriority(.defaultHigh, for: .horizontal)

    handleLabel.translatesAutoresizingMaskIntoConstraints = false
    handleLabel.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
    handleLabel.textColor = .secondaryLabel
    handleLabel.lineBreakMode = .byTruncatingTail
    handleLabel.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
    handleLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)

    spinner.translatesAutoresizingMaskIntoConstraints = false
    spinner.hidesWhenStopped = true
    spinner.transform = CGAffineTransform(scaleX: 0.78, y: 0.78)

    highlightPill.addSubview(avatarView)
    highlightPill.addSubview(nameLabel)
    highlightPill.addSubview(handleLabel)
    highlightPill.addSubview(spinner)

    NSLayoutConstraint.activate([
      highlightPill.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 2),
      highlightPill.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -2),
      highlightPill.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 8),
      highlightPill.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -8),

      avatarView.leadingAnchor.constraint(equalTo: highlightPill.leadingAnchor, constant: 8),
      avatarView.centerYAnchor.constraint(equalTo: highlightPill.centerYAnchor),

      nameLabel.leadingAnchor.constraint(equalTo: avatarView.trailingAnchor, constant: 10),
      nameLabel.centerYAnchor.constraint(equalTo: highlightPill.centerYAnchor),

      handleLabel.leadingAnchor.constraint(equalTo: nameLabel.trailingAnchor, constant: 6),
      handleLabel.centerYAnchor.constraint(equalTo: highlightPill.centerYAnchor),
      handleLabel.trailingAnchor.constraint(lessThanOrEqualTo: spinner.leadingAnchor, constant: -6),
      handleLabel.widthAnchor.constraint(lessThanOrEqualTo: highlightPill.widthAnchor, multiplier: 0.44),

      spinner.trailingAnchor.constraint(equalTo: highlightPill.trailingAnchor, constant: -8),
      spinner.centerYAnchor.constraint(equalTo: highlightPill.centerYAnchor),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func setHighlighted(_ highlighted: Bool, animated: Bool) {
    super.setHighlighted(highlighted, animated: animated)
    let fill: UIColor = highlighted ? UIColor.label.withAlphaComponent(0.08) : .clear
    if animated {
      UIView.animate(withDuration: 0.12) { self.highlightPill.backgroundColor = fill }
    } else {
      highlightPill.backgroundColor = fill
    }
  }

  func apply(item: ChannelHeaderMemberPickerCandidateState, busy: Bool, isPendingTarget: Bool) {
    avatarView.apply(
      image: item.avatar,
      initial: item.initial,
      background: .secondarySystemFill,
      textColor: .secondaryLabel
    )
    nameLabel.text = item.label
    handleLabel.text = "@\(item.handle)"
    contentView.alpha = busy && !isPendingTarget ? 0.55 : 1.0
    if isPendingTarget {
      spinner.startAnimating()
    } else {
      spinner.stopAnimating()
    }
  }
}
