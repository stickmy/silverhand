import SilverhandNative
import UIKit

// The native iOS Me tab page, styled with authentic iOS insetGrouped surfaces:
// grouped identity card, native touch-interactive message activity heatmap, and
// grouped navigation rows. Web owns all data, counts, and localized copy; this
// renders them natively and emits `{ kind, key, id }` events on user actions.

struct MePageActivityCell: Decodable, Equatable {
  let date: String
  let count: Int
  let level: Int
  let visible: Bool
  let label: String
  let month: String?
}

struct MePageActivityState: Decodable, Equatable {
  let status: String
  let total: String
  let suffix: String
  let errorLabel: String
  let retryLabel: String
  let color: String
  let cells: [MePageActivityCell]
}

struct MePageRow: Decodable, Equatable {
  let id: String
  let title: String
  let icon: String
  let detail: String?
}

struct MePageUser: Decodable, Equatable {
  let displayName: String
  let handle: String
  let avatar: String?
  let initial: String
  let editLabel: String
}

struct MePageState: Decodable, Equatable {
  let key: String
  let visible: Bool
  let headerTitle: String?
  let user: MePageUser?
  let activity: MePageActivityState?
  let rows: [MePageRow]
}

@MainActor
final class MePageView: UIView, NativeSlotSurface {
  let key: String
  var onEvent: (([String: Any]) -> Void)?

  private(set) var state: MePageState?
  private var blocked = false
  private var cutoutsActive = false
  private var topClearance: CGFloat = 0
  private var bottomClearance: CGFloat = 0

  let contentScrollView = UIScrollView()
  private let containerStack = UIStackView()
  private let headerLabel = UILabel()
  private let profileCard = MeProfileCard()
  private let activityCard = MeActivityCard()
  private let groupCard = MeGroupCard()
  private var hostConstraints: [NSLayoutConstraint] = []

  // MARK: - NativeSlotSurface

  var scrollView: UIScrollView { contentScrollView }
  var fillsSlot: Bool { true }
  var drivesTopBar: Bool { false }

  init(key: String) {
    self.key = key
    super.init(frame: .zero)
    backgroundColor = .systemGroupedBackground

    contentScrollView.backgroundColor = .clear
    contentScrollView.alwaysBounceVertical = true
    contentScrollView.showsHorizontalScrollIndicator = false
    contentScrollView.contentInsetAdjustmentBehavior = .never
    contentScrollView.automaticallyAdjustsScrollIndicatorInsets = false
    if #available(iOS 26.0, *) {
      contentScrollView.topEdgeEffect.isHidden = true
    }
    contentScrollView.translatesAutoresizingMaskIntoConstraints = false
    addSubview(contentScrollView)

    containerStack.axis = .vertical
    containerStack.spacing = 16
    containerStack.translatesAutoresizingMaskIntoConstraints = false
    contentScrollView.addSubview(containerStack)

    headerLabel.font = .systemFont(ofSize: 34, weight: .bold)
    headerLabel.textColor = .label
    headerLabel.numberOfLines = 1
    headerLabel.isHidden = true
    containerStack.addArrangedSubview(headerLabel)

    profileCard.onTap = { [weak self] in
      self?.emit(["kind": "open", "id": "edit"])
    }
    profileCard.isHidden = true
    containerStack.addArrangedSubview(profileCard)

    activityCard.onRetry = { [weak self] in
      self?.emit(["kind": "retryActivity"])
    }
    activityCard.isHidden = true
    containerStack.addArrangedSubview(activityCard)

    groupCard.onSelectRow = { [weak self] id in
      self?.emit(["kind": "open", "id": id])
    }
    containerStack.addArrangedSubview(groupCard)

    let leading = containerStack.leadingAnchor.constraint(
      greaterThanOrEqualTo: contentScrollView.frameLayoutGuide.leadingAnchor, constant: 16)
    let trailing = containerStack.trailingAnchor.constraint(
      lessThanOrEqualTo: contentScrollView.frameLayoutGuide.trailingAnchor, constant: -16)
    let fillWidth = containerStack.widthAnchor.constraint(
      equalTo: contentScrollView.frameLayoutGuide.widthAnchor, constant: -32)
    fillWidth.priority = .defaultHigh
    let maxWidth = containerStack.widthAnchor.constraint(lessThanOrEqualToConstant: 680)

    NSLayoutConstraint.activate([
      contentScrollView.leadingAnchor.constraint(equalTo: leadingAnchor),
      contentScrollView.trailingAnchor.constraint(equalTo: trailingAnchor),
      contentScrollView.topAnchor.constraint(equalTo: topAnchor),
      contentScrollView.bottomAnchor.constraint(equalTo: bottomAnchor),
      containerStack.topAnchor.constraint(
        equalTo: contentScrollView.contentLayoutGuide.topAnchor, constant: 12),
      containerStack.bottomAnchor.constraint(
        equalTo: contentScrollView.contentLayoutGuide.bottomAnchor, constant: -24),
      containerStack.centerXAnchor.constraint(
        equalTo: contentScrollView.frameLayoutGuide.centerXAnchor),
      leading,
      trailing,
      fillWidth,
      maxWidth,
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  // MARK: - Hosting & Clearances

  func install(in host: UIView, aboveView: UIView?) {
    if superview !== host {
      NSLayoutConstraint.deactivate(hostConstraints)
      hostConstraints = []
      removeFromSuperview()
      translatesAutoresizingMaskIntoConstraints = false
      if let aboveView, aboveView.superview === host {
        host.insertSubview(self, aboveSubview: aboveView)
      } else {
        host.addSubview(self)
      }
      hostConstraints = [
        leadingAnchor.constraint(equalTo: host.safeAreaLayoutGuide.leadingAnchor),
        trailingAnchor.constraint(equalTo: host.safeAreaLayoutGuide.trailingAnchor),
        topAnchor.constraint(equalTo: host.topAnchor),
        bottomAnchor.constraint(equalTo: host.bottomAnchor),
      ]
      NSLayoutConstraint.activate(hostConstraints)
    }
  }

  func remove() {
    NSLayoutConstraint.deactivate(hostConstraints)
    hostConstraints = []
    removeFromSuperview()
  }

  func setTopClearance(_ top: CGFloat) {
    guard abs(topClearance - top) > 0.5 else {
      return
    }
    let wasAtTop = contentScrollView.contentOffset.y <= -topClearance + 2
    topClearance = top
    applyScrollInsets()
    if wasAtTop {
      contentScrollView.contentOffset.y = -topClearance
    }
  }

  func setBottomClearance(_ bottom: CGFloat) {
    guard abs(bottomClearance - bottom) > 0.5 else {
      return
    }
    bottomClearance = bottom
    applyScrollInsets()
  }

  private func applyScrollInsets() {
    let insets = UIEdgeInsets(top: topClearance, left: 0, bottom: bottomClearance, right: 0)
    if contentScrollView.contentInset != insets {
      contentScrollView.contentInset = insets
      contentScrollView.verticalScrollIndicatorInsets = insets
    }
  }

  func setBlocked(_ next: Bool) {
    blocked = next
    updateVisibility()
  }

  func setCutoutsActive(_ active: Bool) {
    cutoutsActive = active
    updateVisibility()
  }

  private func updateVisibility() {
    isHidden = blocked || !(state?.visible ?? false)
    isUserInteractionEnabled = !isHidden && !cutoutsActive
  }

  // MARK: - State

  func apply(_ next: MePageState) {
    let previous = state
    state = next
    updateVisibility()

    if previous?.headerTitle != next.headerTitle {
      if let title = next.headerTitle, !title.isEmpty {
        headerLabel.text = title
        headerLabel.isHidden = false
      } else {
        headerLabel.text = nil
        headerLabel.isHidden = true
      }
    }

    if previous?.user != next.user {
      if let user = next.user {
        profileCard.isHidden = false
        profileCard.apply(user)
      } else {
        profileCard.isHidden = true
      }
    }

    if previous?.activity != next.activity {
      if let activity = next.activity {
        activityCard.isHidden = false
        activityCard.apply(activity)
      } else {
        activityCard.isHidden = true
      }
    }

    if previous?.rows != next.rows {
      groupCard.apply(next.rows)
    }
  }

  private func emit(_ payload: [String: Any]) {
    var enriched = payload
    enriched["key"] = key
    onEvent?(enriched)
  }
}

// MARK: - Identity Hero Card

@MainActor
private final class MeProfileCard: UIControl {
  var onTap: (() -> Void)?

  private let highlightView = UIView()
  private let avatarView = MeAvatarView()
  private let nameLabel = UILabel()
  private let handleLabel = UILabel()
  private let chevronView = UIImageView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .secondarySystemGroupedBackground
    layer.cornerRadius = 20
    layer.cornerCurve = .continuous
    clipsToBounds = true

    highlightView.backgroundColor = .tertiarySystemFill
    highlightView.alpha = 0
    highlightView.isUserInteractionEnabled = false
    highlightView.translatesAutoresizingMaskIntoConstraints = false
    addSubview(highlightView)

    avatarView.isUserInteractionEnabled = false
    avatarView.translatesAutoresizingMaskIntoConstraints = false

    nameLabel.font = .systemFont(ofSize: 22, weight: .bold)
    nameLabel.textColor = .label
    nameLabel.numberOfLines = 2
    nameLabel.lineBreakMode = .byTruncatingTail

    handleLabel.font = .monospacedSystemFont(ofSize: 13, weight: .regular)
    handleLabel.textColor = .secondaryLabel
    handleLabel.numberOfLines = 1
    handleLabel.lineBreakMode = .byTruncatingTail

    let textStack = UIStackView(arrangedSubviews: [nameLabel, handleLabel])
    textStack.axis = .vertical
    textStack.spacing = 3
    textStack.isUserInteractionEnabled = false

    let chevronConfig = UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold)
    chevronView.image = UIImage(systemName: "chevron.right", withConfiguration: chevronConfig)
    chevronView.tintColor = .tertiaryLabel
    chevronView.contentMode = .scaleAspectFit
    chevronView.setContentHuggingPriority(.required, for: .horizontal)
    chevronView.setContentCompressionResistancePriority(.required, for: .horizontal)
    chevronView.isUserInteractionEnabled = false

    let rowStack = UIStackView(arrangedSubviews: [avatarView, textStack, chevronView])
    rowStack.axis = .horizontal
    rowStack.alignment = .center
    rowStack.spacing = 14
    rowStack.isUserInteractionEnabled = false
    rowStack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(rowStack)

    NSLayoutConstraint.activate([
      highlightView.leadingAnchor.constraint(equalTo: leadingAnchor),
      highlightView.trailingAnchor.constraint(equalTo: trailingAnchor),
      highlightView.topAnchor.constraint(equalTo: topAnchor),
      highlightView.bottomAnchor.constraint(equalTo: bottomAnchor),
      avatarView.widthAnchor.constraint(equalToConstant: 64),
      avatarView.heightAnchor.constraint(equalToConstant: 64),
      rowStack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16),
      rowStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
      rowStack.topAnchor.constraint(equalTo: topAnchor, constant: 16),
      rowStack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -16),
    ])

    addTarget(self, action: #selector(handleTap), for: .touchUpInside)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override var isHighlighted: Bool {
    didSet {
      UIView.animate(withDuration: isHighlighted ? 0.06 : 0.2) {
        self.highlightView.alpha = self.isHighlighted ? 1 : 0
      }
    }
  }

  func apply(_ user: MePageUser) {
    nameLabel.text = user.displayName
    handleLabel.text = "@\(user.handle)"
    avatarView.configure(path: user.avatar, initial: user.initial)
    accessibilityLabel = "\(user.displayName), @\(user.handle), \(user.editLabel)"
    accessibilityTraits = .button
  }

  @objc private func handleTap() {
    onTap?()
  }
}

@MainActor
private final class MeAvatarView: UIView {
  private let imageView = UIImageView()
  private let initialLabel = UILabel()
  private var currentPath: String?
  private var loadTask: Task<Void, Never>?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .secondarySystemFill
    clipsToBounds = true
    layer.borderWidth = 0.5
    layer.borderColor = UIColor.separator.cgColor

    initialLabel.font = .systemFont(ofSize: 24, weight: .semibold)
    initialLabel.textColor = .secondaryLabel
    initialLabel.textAlignment = .center
    initialLabel.translatesAutoresizingMaskIntoConstraints = false
    addSubview(initialLabel)

    imageView.contentMode = .scaleAspectFill
    imageView.translatesAutoresizingMaskIntoConstraints = false
    addSubview(imageView)

    NSLayoutConstraint.activate([
      initialLabel.centerXAnchor.constraint(equalTo: centerXAnchor),
      initialLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
      imageView.leadingAnchor.constraint(equalTo: leadingAnchor),
      imageView.trailingAnchor.constraint(equalTo: trailingAnchor),
      imageView.topAnchor.constraint(equalTo: topAnchor),
      imageView.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    layer.cornerRadius = bounds.height / 2
    layer.borderColor = UIColor.separator.cgColor
  }

  func configure(path: String?, initial: String) {
    initialLabel.text = initial
    guard currentPath != path else {
      return
    }
    loadTask?.cancel()
    currentPath = path
    imageView.image = nil
    initialLabel.isHidden = false

    guard let path, !path.isEmpty else {
      return
    }
    if let cached = SilverhandMediaCache.shared.cachedImage(for: path) {
      show(cached)
      return
    }
    loadTask = Task { @MainActor [weak self] in
      guard let image = await SilverhandMediaCache.shared.loadImage(path: path),
        !Task.isCancelled,
        let self,
        self.currentPath == path
      else {
        return
      }
      self.show(image)
    }
  }

  private func show(_ image: UIImage) {
    imageView.image = image
    initialLabel.isHidden = true
  }
}

// MARK: - Activity Card & Native Heatmap

@MainActor
private final class MeActivityCard: UIView {
  var onRetry: (() -> Void)?

  private let rootStack = UIStackView()
  private let readyStack = UIStackView()
  private let totalLabel = UILabel()
  private let suffixLabel = UILabel()
  private let heatmapView = MeActivityHeatmapView()
  private let selectedDayLabel = UILabel()

  private let loadingView = UIView()
  private let errorStack = UIStackView()
  private let errorLabel = UILabel()
  private let retryButton = UIButton(type: .system)

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .secondarySystemGroupedBackground
    layer.cornerRadius = 20
    layer.cornerCurve = .continuous

    totalLabel.font = .monospacedDigitSystemFont(ofSize: 28, weight: .bold)
    totalLabel.textColor = .label
    totalLabel.setContentHuggingPriority(.required, for: .horizontal)
    totalLabel.setContentCompressionResistancePriority(.required, for: .vertical)

    suffixLabel.font = .systemFont(ofSize: 13, weight: .regular)
    suffixLabel.textColor = .secondaryLabel
    suffixLabel.numberOfLines = 1
    suffixLabel.lineBreakMode = .byTruncatingTail
    suffixLabel.setContentCompressionResistancePriority(.required, for: .vertical)

    let headlineRow = UIStackView(arrangedSubviews: [totalLabel, suffixLabel])
    headlineRow.axis = .horizontal
    headlineRow.alignment = .firstBaseline
    headlineRow.spacing = 6

    selectedDayLabel.font = .systemFont(ofSize: 12, weight: .medium)
    selectedDayLabel.textColor = .secondaryLabel
    selectedDayLabel.numberOfLines = 1
    selectedDayLabel.isHidden = true

    heatmapView.onSelectCell = { [weak self] cell in
      guard let self else { return }
      if let cell {
        self.selectedDayLabel.text = cell.label
        self.selectedDayLabel.isHidden = false
      } else {
        self.selectedDayLabel.text = nil
        self.selectedDayLabel.isHidden = true
      }
    }

    readyStack.axis = .vertical
    readyStack.spacing = 12
    readyStack.addArrangedSubview(headlineRow)
    readyStack.addArrangedSubview(heatmapView)
    readyStack.addArrangedSubview(selectedDayLabel)

    setupLoadingView()
    setupErrorView()

    // Hosting the three mutually exclusive states inside one UIStackView ensures
    // hidden states drop their intrinsic height constraints automatically.
    rootStack.axis = .vertical
    rootStack.addArrangedSubview(readyStack)
    rootStack.addArrangedSubview(loadingView)
    rootStack.addArrangedSubview(errorStack)
    rootStack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(rootStack)

    NSLayoutConstraint.activate([
      rootStack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16),
      rootStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
      rootStack.topAnchor.constraint(equalTo: topAnchor, constant: 16),
      rootStack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -16),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  private func setupLoadingView() {
    loadingView.isHidden = true

    let bar = UIView()
    bar.backgroundColor = .tertiarySystemFill
    bar.layer.cornerRadius = 6
    bar.translatesAutoresizingMaskIntoConstraints = false

    let grid = UIView()
    grid.backgroundColor = .quaternarySystemFill
    grid.layer.cornerRadius = 10
    grid.translatesAutoresizingMaskIntoConstraints = false

    loadingView.addSubview(bar)
    loadingView.addSubview(grid)
    NSLayoutConstraint.activate([
      bar.leadingAnchor.constraint(equalTo: loadingView.leadingAnchor),
      bar.topAnchor.constraint(equalTo: loadingView.topAnchor),
      bar.widthAnchor.constraint(equalToConstant: 148),
      bar.heightAnchor.constraint(equalToConstant: 24),
      grid.leadingAnchor.constraint(equalTo: loadingView.leadingAnchor),
      grid.trailingAnchor.constraint(equalTo: loadingView.trailingAnchor),
      grid.topAnchor.constraint(equalTo: bar.bottomAnchor, constant: 14),
      grid.bottomAnchor.constraint(equalTo: loadingView.bottomAnchor),
      grid.heightAnchor.constraint(equalToConstant: 112),
    ])
  }

  private func setupErrorView() {
    errorLabel.font = .systemFont(ofSize: 13, weight: .regular)
    errorLabel.textColor = .secondaryLabel
    errorLabel.textAlignment = .center
    errorLabel.numberOfLines = 0

    var config = UIButton.Configuration.tinted()
    config.cornerStyle = .capsule
    config.baseForegroundColor = .label
    config.baseBackgroundColor = .tertiarySystemFill
    config.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 14, bottom: 6, trailing: 14)
    retryButton.configuration = config
    retryButton.addAction(
      UIAction { [weak self] _ in
        self?.onRetry?()
      }, for: .primaryActionTriggered)

    errorStack.axis = .vertical
    errorStack.alignment = .center
    errorStack.spacing = 10
    errorStack.isLayoutMarginsRelativeArrangement = true
    errorStack.directionalLayoutMargins = NSDirectionalEdgeInsets(
      top: 12, leading: 0, bottom: 12, trailing: 0)
    errorStack.addArrangedSubview(errorLabel)
    errorStack.addArrangedSubview(retryButton)
    errorStack.isHidden = true
  }

  func apply(_ state: MePageActivityState) {
    let isLoading = state.status == "loading"
    let isError = state.status == "error"
    let isReady = !isLoading && !isError

    readyStack.isHidden = !isReady
    loadingView.isHidden = !isLoading
    errorStack.isHidden = !isError

    if isError {
      errorLabel.text = state.errorLabel
      var config = retryButton.configuration ?? .plain()
      config.title = state.retryLabel
      retryButton.configuration = config
      return
    }

    if isReady {
      totalLabel.text = state.total
      suffixLabel.text = state.suffix
      let parsed = StreamColor.css(state.color, fallback: .clear)
      let accent = parsed.a > 0 ? parsed.uiColor : .systemBlue
      heatmapView.configure(cells: state.cells, accent: accent)
    }
  }
}

@MainActor
private final class MeActivityHeatmapView: UIView {
  private static let minCell: CGFloat = 12
  private static let gap: CGFloat = 3
  private static let monthHeight: CGFloat = 18
  private static let rowsPerWeek = 7

  var onSelectCell: ((MePageActivityCell?) -> Void)?

  private var allCells: [MePageActivityCell] = []
  private var displayedCells: [MePageActivityCell] = []
  private var displayedColumns = 0
  private var cellSize: CGFloat = 12
  private var accentColor: UIColor = .systemGreen
  private var selectedDate: String?
  private let feedback = UISelectionFeedbackGenerator()
  private var heightConstraint: NSLayoutConstraint!

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    contentMode = .redraw
    heightConstraint = heightAnchor.constraint(equalToConstant: 118)
    heightConstraint.isActive = true

    let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
    addGestureRecognizer(tap)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  func configure(cells: [MePageActivityCell], accent: UIColor) {
    allCells = cells
    accentColor = accent
    if let selected = selectedDate, !cells.contains(where: { $0.date == selected && $0.visible }) {
      selectedDate = nil
      onSelectCell?(nil)
    }
    recomputeGrid()
    setNeedsDisplay()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    recomputeGrid()
    setNeedsDisplay()
  }

  private func recomputeGrid() {
    let width = bounds.width
    guard width > 0 else {
      return
    }
    let totalWeeks = allCells.count / Self.rowsPerWeek
    guard totalWeeks > 0 else {
      displayedColumns = 0
      displayedCells = []
      return
    }
    let fitWeeks = max(1, Int(floor((width + Self.gap) / (Self.minCell + Self.gap))))
    let columns = min(fitWeeks, totalWeeks)
    let sliceCount = columns * Self.rowsPerWeek
    displayedColumns = columns
    displayedCells = Array(allCells.suffix(sliceCount))
    cellSize = max(Self.minCell, (width - CGFloat(columns - 1) * Self.gap) / CGFloat(columns))

    let gridHeight =
      CGFloat(Self.rowsPerWeek) * cellSize + CGFloat(Self.rowsPerWeek - 1) * Self.gap
    let totalHeight = Self.monthHeight + gridHeight
    if abs(heightConstraint.constant - totalHeight) > 0.5 {
      heightConstraint.constant = totalHeight
    }
  }

  override func draw(_ rect: CGRect) {
    guard displayedColumns > 0, !displayedCells.isEmpty else {
      return
    }
    let step = cellSize + Self.gap
    let monthAttrs: [NSAttributedString.Key: Any] = [
      .font: UIFont.systemFont(ofSize: 11, weight: .regular),
      .foregroundColor: UIColor.secondaryLabel,
    ]

    // Month labels above the columns where a month starts (at least 3 columns from right edge).
    for (index, cell) in displayedCells.enumerated() {
      guard let month = cell.month, !month.isEmpty else { continue }
      let col = index / Self.rowsPerWeek
      if col + 3 <= displayedColumns {
        let x = CGFloat(col) * step
        (month as NSString).draw(at: CGPoint(x: x, y: 0), withAttributes: monthAttrs)
      }
    }

    let emptyColor = UIColor.quaternarySystemFill.resolvedColor(with: traitCollection)
    let resolvedAccent = accentColor.resolvedColor(with: traitCollection)
    let cornerRadius = min(3.5, cellSize * 0.24)

    for (index, cell) in displayedCells.enumerated() where cell.visible {
      let col = index / Self.rowsPerWeek
      let row = index % Self.rowsPerWeek
      let cellRect = CGRect(
        x: CGFloat(col) * step,
        y: Self.monthHeight + CGFloat(row) * step,
        width: cellSize,
        height: cellSize
      )
      let fill = Self.color(for: cell.level, empty: emptyColor, accent: resolvedAccent)
      fill.setFill()
      UIBezierPath(roundedRect: cellRect, cornerRadius: cornerRadius).fill()

      if cell.date == selectedDate {
        UIColor.label.resolvedColor(with: traitCollection).setStroke()
        let ring = UIBezierPath(
          roundedRect: cellRect.insetBy(dx: 0.75, dy: 0.75),
          cornerRadius: max(1, cornerRadius - 0.5)
        )
        ring.lineWidth = 1.5
        ring.stroke()
      }
    }
  }

  private static func color(for level: Int, empty: UIColor, accent: UIColor) -> UIColor {
    let fraction: CGFloat
    switch level {
    case 1: fraction = 0.25
    case 2: fraction = 0.50
    case 3: fraction = 0.75
    case 4...: fraction = 1.0
    default: return empty
    }
    var r1: CGFloat = 0, g1: CGFloat = 0, b1: CGFloat = 0, a1: CGFloat = 0
    var r2: CGFloat = 0, g2: CGFloat = 0, b2: CGFloat = 0, a2: CGFloat = 0
    guard empty.getRed(&r1, green: &g1, blue: &b1, alpha: &a1),
      accent.getRed(&r2, green: &g2, blue: &b2, alpha: &a2)
    else {
      return accent.withAlphaComponent(fraction)
    }
    return UIColor(
      red: r1 + (r2 - r1) * fraction,
      green: g1 + (g2 - g1) * fraction,
      blue: b1 + (b2 - b1) * fraction,
      alpha: a1 + (a2 - a1) * fraction
    )
  }

  @objc private func handleTap(_ gesture: UITapGestureRecognizer) {
    guard displayedColumns > 0 else {
      return
    }
    let point = gesture.location(in: self)
    let y = point.y - Self.monthHeight
    let step = cellSize + Self.gap
    guard point.x >= 0, y >= 0 else {
      clearSelection()
      return
    }
    let col = Int(point.x / step)
    let row = Int(y / step)
    guard col >= 0, col < displayedColumns, row >= 0, row < Self.rowsPerWeek else {
      clearSelection()
      return
    }
    let index = col * Self.rowsPerWeek + row
    guard index < displayedCells.count else {
      clearSelection()
      return
    }
    let cell = displayedCells[index]
    guard cell.visible else {
      clearSelection()
      return
    }
    feedback.selectionChanged()
    if selectedDate == cell.date {
      clearSelection()
    } else {
      selectedDate = cell.date
      onSelectCell?(cell)
      setNeedsDisplay()
    }
  }

  private func clearSelection() {
    guard selectedDate != nil else { return }
    selectedDate = nil
    onSelectCell?(nil)
    setNeedsDisplay()
  }
}

// MARK: - Grouped Navigation Rows

@MainActor
private final class MeGroupCard: UIView {
  var onSelectRow: ((String) -> Void)?

  private let stack = UIStackView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .secondarySystemGroupedBackground
    layer.cornerRadius = 20
    layer.cornerCurve = .continuous
    clipsToBounds = true

    stack.axis = .vertical
    stack.spacing = 0
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: trailingAnchor),
      stack.topAnchor.constraint(equalTo: topAnchor),
      stack.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  func apply(_ rows: [MePageRow]) {
    for view in stack.arrangedSubviews {
      stack.removeArrangedSubview(view)
      view.removeFromSuperview()
    }
    for (index, row) in rows.enumerated() {
      let rowView = MeNavigationRow(row: row, showSeparator: index < rows.count - 1)
      rowView.onTap = { [weak self] in
        self?.onSelectRow?(row.id)
      }
      stack.addArrangedSubview(rowView)
    }
  }
}

@MainActor
private final class MeNavigationRow: UIControl {
  var onTap: (() -> Void)?

  private let highlightView = UIView()

  init(row: MePageRow, showSeparator: Bool) {
    super.init(frame: .zero)
    backgroundColor = .clear

    highlightView.backgroundColor = .tertiarySystemFill
    highlightView.alpha = 0
    highlightView.isUserInteractionEnabled = false
    highlightView.translatesAutoresizingMaskIntoConstraints = false
    addSubview(highlightView)

    let iconWell = UIView()
    iconWell.backgroundColor = .tertiarySystemFill
    iconWell.layer.cornerRadius = 8
    iconWell.layer.cornerCurve = .continuous
    iconWell.isUserInteractionEnabled = false
    iconWell.translatesAutoresizingMaskIntoConstraints = false

    let iconImage = UIImageView(image: BarGlyphs.image(row.icon, size: 17))
    iconImage.tintColor = .label
    iconImage.contentMode = .scaleAspectFit
    iconImage.translatesAutoresizingMaskIntoConstraints = false
    iconWell.addSubview(iconImage)

    let titleLabel = UILabel()
    titleLabel.text = row.title
    titleLabel.font = .systemFont(ofSize: 16, weight: .regular)
    titleLabel.textColor = .label
    titleLabel.isUserInteractionEnabled = false

    let detailLabel = UILabel()
    detailLabel.text = row.detail
    detailLabel.font = .monospacedDigitSystemFont(ofSize: 16, weight: .regular)
    detailLabel.textColor = .secondaryLabel
    detailLabel.setContentHuggingPriority(.required, for: .horizontal)
    detailLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
    detailLabel.isHidden = row.detail == nil
    detailLabel.isUserInteractionEnabled = false

    let chevronConfig = UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold)
    let chevron = UIImageView(
      image: UIImage(systemName: "chevron.right", withConfiguration: chevronConfig))
    chevron.tintColor = .tertiaryLabel
    chevron.contentMode = .scaleAspectFit
    chevron.setContentHuggingPriority(.required, for: .horizontal)
    chevron.setContentCompressionResistancePriority(.required, for: .horizontal)
    chevron.isUserInteractionEnabled = false

    let contentStack = UIStackView(arrangedSubviews: [iconWell, titleLabel, detailLabel, chevron])
    contentStack.axis = .horizontal
    contentStack.alignment = .center
    contentStack.spacing = 12
    contentStack.setCustomSpacing(8, after: detailLabel)
    contentStack.isUserInteractionEnabled = false
    contentStack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(contentStack)

    var constraints: [NSLayoutConstraint] = [
      heightAnchor.constraint(greaterThanOrEqualToConstant: 54),
      highlightView.leadingAnchor.constraint(equalTo: leadingAnchor),
      highlightView.trailingAnchor.constraint(equalTo: trailingAnchor),
      highlightView.topAnchor.constraint(equalTo: topAnchor),
      highlightView.bottomAnchor.constraint(equalTo: bottomAnchor),
      iconWell.widthAnchor.constraint(equalToConstant: 30),
      iconWell.heightAnchor.constraint(equalToConstant: 30),
      iconImage.centerXAnchor.constraint(equalTo: iconWell.centerXAnchor),
      iconImage.centerYAnchor.constraint(equalTo: iconWell.centerYAnchor),
      contentStack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16),
      contentStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
      contentStack.topAnchor.constraint(equalTo: topAnchor, constant: 11),
      contentStack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -11),
    ]

    if showSeparator {
      let separator = UIView()
      separator.backgroundColor = .separator
      separator.isUserInteractionEnabled = false
      separator.translatesAutoresizingMaskIntoConstraints = false
      addSubview(separator)
      constraints.append(contentsOf: [
        separator.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 58),
        separator.trailingAnchor.constraint(equalTo: trailingAnchor),
        separator.bottomAnchor.constraint(equalTo: bottomAnchor),
        separator.heightAnchor.constraint(equalToConstant: 1.0 / UIScreen.main.scale),
      ])
    }

    NSLayoutConstraint.activate(constraints)

    accessibilityLabel = row.detail.map { "\(row.title), \($0)" } ?? row.title
    accessibilityTraits = .button
    addTarget(self, action: #selector(handleTap), for: .touchUpInside)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override var isHighlighted: Bool {
    didSet {
      UIView.animate(withDuration: isHighlighted ? 0.06 : 0.2) {
        self.highlightView.alpha = self.isHighlighted ? 1 : 0
      }
    }
  }

  @objc private func handleTap() {
    onTap?()
  }
}
