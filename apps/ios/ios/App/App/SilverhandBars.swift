import UIKit

// The selected page's navigation bar carries one of three bars, all owned by
// the web page: the wide layout's titlebar, a compact page's own bar, or the
// page controls iPhone Duo lends to its vertical bar.
//
// The contract: the page declares each bar as data (every state, rule and
// string), the plugin decodes it, these types render it, and a tap goes back
// to the page as an event naming what was tapped. Nothing here decides
// product behaviour or holds product copy.

/// A page control drawn as a bar item.
struct BarAction: Equatable {
  let id, label: String
  /// Spoken in place of `label`; nil uses `label`.
  var accessibilityLabel: String? = nil
  /// Asset glyph identifier in `Assets.xcassets/Glyphs`; drawn as a template so it takes the bar's ink.
  let icon: String
  let selected, dot: Bool
  var destructive = false
  /// The page's main action; a bar keeps it out of the overflow menu.
  var primary = false
}

/// Native vector template glyphs compiled from `packages/app-ui/src/icons` into `Assets.xcassets/Glyphs`.
@MainActor
enum BarGlyphs {
  private static var images: [String: UIImage] = [:]

  /// Resolves `identifier` synchronously at `size` points as a template image.
  static func image(_ identifier: String, size: CGFloat = 20) -> UIImage? {
    guard !identifier.isEmpty else {
      return nil
    }
    let key = "\(size):\(identifier)"
    if let cached = images[key] {
      return cached
    }

    guard var assetImage = UIImage(named: "Glyphs/\(identifier)") else {
      return nil
    }
    if assetImage.size != CGSize(width: size, height: size) {
      let bounds = CGRect(x: 0, y: 0, width: size, height: size)
      let format = UIGraphicsImageRendererFormat.preferred()
      format.opaque = false
      assetImage = UIGraphicsImageRenderer(size: bounds.size, format: format).image { _ in
        assetImage.draw(in: bounds)
      }
    }
    let templated = assetImage.withRenderingMode(.alwaysTemplate)
    cache(templated, forKey: key)
    return templated
  }

  private static func cache(_ image: UIImage, forKey key: String) {
    if images.count > 128 {
      images.removeAll()
    }
    images[key] = image
  }

  static func item(for action: BarAction, onTap: @escaping (String) -> Void) -> UIBarButtonItem {
    let item = UIBarButtonItem(
      image: image(action.icon), primaryAction: UIAction { _ in onTap(action.id) })
    // The bar draws the image; the title is what the system's overflow menu
    // lists when a crowded bar folds items into it.
    item.title = action.label
    item.accessibilityLabel = action.accessibilityLabel ?? action.label
    item.isSelected = action.selected
    // The system selection, in ink: the accent colour is the brand's, not a
    // toggle state.
    item.tintColor = .label
    if action.dot, #available(iOS 26.0, *) { item.badge = .indicator() }
    return item
  }

  /// One fixed group per web capsule: the system draws each as one glass capsule.
  @available(iOS 16.0, *)
  static func groups(_ items: [[UIBarButtonItem]]) -> [UIBarButtonItemGroup] {
    items.map { UIBarButtonItemGroup.fixedGroup(representativeItem: nil, items: $0) }
  }
}

struct PageBarTab: Equatable {
  let item: BarAction
  /// The menu item that closes the tab; nil when it cannot close.
  let closeLabel: String?
}

struct PageBarAddMenu: Equatable {
  let label: String
  let items: [BarAction]
}

/// The identity a tappable title wears: a catalog glyph drawn as a template,
/// a base64 PNG from web, or a native UIImage already decoded in memory.
enum PageBarTitleIcon: Equatable {
  case glyph(String)
  case image(String)
  case raster(UIImage, key: String)

  static func == (lhs: PageBarTitleIcon, rhs: PageBarTitleIcon) -> Bool {
    switch (lhs, rhs) {
    case (.glyph(let a), .glyph(let b)): return a == b
    case (.image(let a), .image(let b)): return a == b
    case (.raster(_, let a), .raster(_, let b)): return a == b
    default: return false
    }
  }
}

struct PageBarState: Equatable {
  let title: String
  let subtitle: String?
  /// The title's accessibility hint; nil when the title is not a button.
  let titleAction: String?
  var titleIcon: PageBarTitleIcon? = nil
  /// The page paints a backdrop under the bar, shown in place of the edge fade.
  var backdrop = false
  /// A Tab root's title shows large.
  let largeTitle: Bool
  /// Back's label; nil hides Back.
  let back: String?
  let actions: [[BarAction]]
  /// The button a horizontal bar gathers the actions behind, as a menu.
  var overflow: BarAction? = nil
  /// View tabs under the bar; nil shows none.
  var tabs: [PageBarTab]?
  var addTabs: PageBarAddMenu?
}

private final class WindowAwareTitleButton: UIButton {
  var onMoveToWindow: (() -> Void)?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      onMoveToWindow?()
    }
  }
}

/// A compact page's header: Back, the title and the page's action capsules
/// in the system navigation bar, with the page's view tabs as glass capsules
/// in a strip under it.
///
/// On iPhone Duo, Back and the actions move into the vertical bar. The
/// navigation bar then carries nothing and takes no height, and the title
/// joins the tabs in the strip, which starts at the top of the screen as
/// Safari's page does.
@MainActor
final class PageBar {
  let pageKey: String?
  var state: PageBarState?
  var onEvent: (([String: Any]) -> Void)?
  let accessory = PageAccessory()
  private var titleGlassStale = false
  private var lastTitleStyle: (alignment: UIButton.Configuration.TitleAlignment, enabled: Bool)?
  private lazy var titleButton: WindowAwareTitleButton = {
    let button = WindowAwareTitleButton(configuration: .plain())
    button.addAction(
      UIAction { [weak self] _ in
        self?.emit(["kind": "title"])
      },
      for: .primaryActionTriggered
    )
    button.onMoveToWindow = { [weak self, weak button] in
      guard let self,
        let button,
        self.titleGlassStale,
        let state = self.state,
        let last = self.lastTitleStyle
      else {
        return
      }
      self.style(button, for: state, alignment: last.alignment, enabled: last.enabled)
      button.sizeToFit()
    }
    return button
  }()

  /// The header last drawn into a navigation item, without the view tabs.
  private struct Header: Equatable {
    let item: ObjectIdentifier
    let state: PageBarState
    let vertical: Bool
    let enabled: Bool
    let usesSystemBack: Bool
  }
  private var drawn: Header?

  init(pageKey: String? = nil) {
    self.pageKey = pageKey
    accessory.onEvent = { [weak self] event in
      self?.emit(event)
    }
  }

  private func emit(_ payload: [String: Any]) {
    var enriched = payload
    if let pageKey, !pageKey.isEmpty {
      enriched["pageKey"] = pageKey
    }
    onEvent?(enriched)
  }

  private func header(
    for state: PageBarState,
    item: UINavigationItem,
    vertical: Bool,
    enabled: Bool,
    usesSystemBack: Bool
  ) -> Header {
    // Every other field is part of the header, including fields added later.
    var header = state
    header.tabs = nil
    header.addTabs = nil
    return Header(
      item: ObjectIdentifier(item),
      state: header,
      vertical: vertical,
      enabled: enabled,
      usesSystemBack: usesSystemBack
    )
  }

  /// Forgets the drawn header, once something else has drawn into its item.
  func invalidate() {
    drawn = nil
  }

  func apply(
    to item: UINavigationItem,
    vertical: Bool,
    enabled: Bool,
    usesSystemBack: Bool = false
  ) {
    guard let state else {
      return
    }
    // A change of view tab leaves the header as it is; redrawing its title
    // and buttons would make them blink.
    let next = header(
      for: state,
      item: item,
      vertical: vertical,
      enabled: enabled,
      usesSystemBack: usesSystemBack
    )
    guard next != drawn else {
      updateTabs(state: state, vertical: vertical, enabled: enabled)
      return
    }
    drawn = next
    item.leftBarButtonItems = nil
    item.rightBarButtonItems = nil
    if #available(iOS 16.0, *) {
      item.trailingItemGroups = []
    }
    if #available(iOS 26.0, *) {
      item.subtitle = nil
    }
    let send: (String) -> Void = { [weak self] id in
      if id == "back" {
        self?.emit(["kind": "back"])
      } else {
        self?.emit(["kind": "action", "id": id])
      }
    }
    let backItem = state.back.map { label in
      BarGlyphs.item(
        for: BarAction(id: "back", label: label, icon: "", selected: false, dot: false),
        onTap: send
      )
    }
    backItem?.image = UIImage(systemName: "chevron.backward")
    let actions = state.actions.map { group in
      group.map { BarGlyphs.item(for: $0, onTap: send) }
    }
    for actionItem in actions.joined() {
      actionItem.isEnabled = enabled
    }
    backItem?.isEnabled = enabled
    // A Tab root's large title shares the row with the bar's buttons, so the
    // bar keeps one height on every page; Duo's vertical bar and iOS before 17
    // show it small.
    if #available(iOS 17.0, *), state.largeTitle, !vertical {
      item.largeTitleDisplayMode = .inline
    } else {
      item.largeTitleDisplayMode = .never
    }
    // A header stays put while the page scrolls.
    if #available(iOS 27.0, *) {
      var minimization = item.navigationBarMinimization
      minimization.minimizationBehavior = .never
      item.navigationBarMinimization = minimization
    }

    if vertical, #available(iOS 27.1, *) {
      item.titleView = nil
      item.title = nil
      item.hidesBackButton = true
      let groups = (backItem.map { [[$0]] } ?? []) + actions
      for groupItem in groups.joined() {
        groupItem.axisBehavior = .verticalPreferred
      }
      item.verticalBarCompressionBehavior = .prefersTabBar
      item.trailingItemGroups = BarGlyphs.groups(groups)
      if state.titleAction != nil || state.titleIcon != nil {
        style(titleButton, for: state, alignment: .leading, enabled: enabled)
      }
      updateTabs(state: state, vertical: true, enabled: enabled)
      return
    }

    if usesSystemBack {
      item.hidesBackButton = false
      item.leftBarButtonItems = nil
    } else {
      item.hidesBackButton = true
      item.leftBarButtonItems = backItem.map { [$0] }
    }
    // In a horizontal bar the selection disc takes the item's tint and so
    // would hide a template glyph; the glyph is inverted here.
    for action in actions.joined() where action.isSelected {
      action.image = action.image?.withTintColor(.systemBackground, renderingMode: .alwaysOriginal)
    }
    // The overflow menu gathers every action but the primary ones, which stay
    // in the bar ahead of it.
    let trailing =
      state.overflow.map { more in
        let pinned = zip(state.actions, actions).map { declared, items in
          zip(declared, items).filter { $0.0.primary }.map(\.1)
        }.filter { !$0.isEmpty }
        let gathered = state.actions.map { $0.filter { !$0.primary } }.filter { !$0.isEmpty }
        return pinned + [[menuItem(more, actions: gathered, enabled: enabled, onTap: send)]]
      } ?? actions
    if #available(iOS 16.0, *) {
      item.trailingItemGroups = BarGlyphs.groups(trailing)
    } else {
      item.rightBarButtonItems = trailing.flatMap { $0 }.reversed()
    }
    if state.titleAction != nil || state.titleIcon != nil {
      item.title = nil
      style(titleButton, for: state, alignment: .center, enabled: enabled)
      // At its own size, so the bar centres it as it does a plain title.
      titleButton.sizeToFit()
      if item.titleView !== titleButton {
        item.titleView = titleButton
      }
    } else {
      item.titleView = nil
      item.title = state.title
      if #available(iOS 26.0, *) {
        item.subtitle = state.subtitle
      }
    }
    updateTabs(state: state, vertical: false, enabled: enabled)
  }

  /// One button opening the actions as a menu, a selected action checked; it
  /// carries the unread dot of any action in it.
  private func menuItem(
    _ more: BarAction, actions: [[BarAction]], enabled: Bool, onTap: @escaping (String) -> Void
  ) -> UIBarButtonItem {
    let sections = actions.map { group in
      UIMenu(
        options: .displayInline,
        children: group.map { action in
          UIAction(
            title: action.label, image: BarGlyphs.image(action.icon, size: 18),
            attributes: action.destructive ? .destructive : [],
            state: action.selected ? .on : .off
          ) { _ in onTap(action.id) }
        })
    }
    let dot = actions.joined().contains { $0.dot }
    let item = BarGlyphs.item(
      for: BarAction(id: more.id, label: more.label, icon: more.icon, selected: false, dot: dot),
      onTap: onTap)
    item.primaryAction = nil
    item.menu = UIMenu(children: sections)
    item.isEnabled = enabled
    return item
  }

  /// The strip under the bar: the view tabs, and on iPhone Duo the title.
  private func updateTabs(state: PageBarState, vertical: Bool, enabled: Bool) {
    let usesButton = state.titleAction != nil || state.titleIcon != nil
    let duo = vertical && !usesButton
    let button = vertical && usesButton
    accessory.update(
      title: duo ? PageAccessory.Title(state: state) : nil,
      titleButton: button ? titleButton : nil,
      tabs: state.tabs,
      add: state.addTabs,
      enabled: enabled
    )
  }

  private static let titlePicturePoints: CGFloat = 30

  /// A glyph at the bar's glyph size, or a picture as a circle, concentric with the capsule's end.
  private static func titleImage(_ icon: PageBarTitleIcon) -> UIImage? {
    switch icon {
    case .glyph(let png):
      // Centred in the picture's square, so every title capsule is one height.
      guard let glyph = BarGlyphs.image(png) else { return nil }
      let bounds = CGRect(x: 0, y: 0, width: titlePicturePoints, height: titlePicturePoints)
      let inset = (titlePicturePoints - glyph.size.width) / 2
      return UIGraphicsImageRenderer(bounds: bounds).image { _ in
        glyph.draw(in: bounds.insetBy(dx: inset, dy: inset))
      }.withRenderingMode(.alwaysTemplate)
    case .image(let png):
      guard let data = Data(base64Encoded: png), let picture = UIImage(data: data, scale: 3) else {
        return nil
      }
      return circularTitlePicture(picture)
    case .raster(let picture, _):
      return circularTitlePicture(picture)
    }
  }

  private static func circularTitlePicture(_ picture: UIImage) -> UIImage {
    let bounds = CGRect(x: 0, y: 0, width: titlePicturePoints, height: titlePicturePoints)
    return UIGraphicsImageRenderer(bounds: bounds).image { _ in
      UIBezierPath(ovalIn: bounds).addClip()
      let scale = max(
        bounds.width / max(picture.size.width, 1),
        bounds.height / max(picture.size.height, 1)
      )
      let size = CGSize(width: picture.size.width * scale, height: picture.size.height * scale)
      let origin = CGPoint(
        x: bounds.midX - size.width / 2,
        y: bounds.midY - size.height / 2
      )
      picture.draw(in: CGRect(origin: origin, size: size))
    }.withRenderingMode(.alwaysOriginal)
  }

  private func style(
    _ button: UIButton, for state: PageBarState, alignment: UIButton.Configuration.TitleAlignment,
    enabled: Bool
  ) {
    // A title with an identity is a glass capsule, as the bar's buttons are.
    var configuration = UIButton.Configuration.plain()
    if #available(iOS 26.0, *), let icon = state.titleIcon {
      configuration = .glass()
      configuration.image = Self.titleImage(icon)
      configuration.imagePadding = 8
      // An even margin round the picture keeps it concentric with the capsule's end.
      configuration.contentInsets = NSDirectionalEdgeInsets(
        top: 6, leading: 6, bottom: 6, trailing: 16)
    }
    configuration.baseForegroundColor = .label
    configuration.titleAlignment = alignment
    configuration.attributedTitle = AttributedString(
      state.title,
      attributes: AttributeContainer([.font: UIFont.preferredFont(forTextStyle: .headline)]))
    if let subtitle = state.subtitle {
      configuration.attributedSubtitle = AttributedString(
        subtitle,
        attributes: AttributeContainer([
          .font: UIFont.preferredFont(forTextStyle: .caption1),
          .foregroundColor: UIColor.secondaryLabel,
        ]))
    }
    configuration.titleLineBreakMode = .byTruncatingTail
    if alignment == .leading, configuration.image == nil {
      configuration.contentInsets = NSDirectionalEdgeInsets(
        top: 6, leading: 0, bottom: 6, trailing: 0)
    }
    lastTitleStyle = (alignment, enabled)
    titleGlassStale = button.window == nil && state.titleIcon != nil
    button.configuration = configuration
    button.contentHorizontalAlignment = alignment == .leading ? .leading : .center
    let isInteractive = state.titleAction != nil && enabled
    button.isEnabled = enabled
    button.isUserInteractionEnabled = isInteractive
    button.accessibilityTraits = isInteractive ? .button : .header
    button.accessibilityHint = state.titleAction
  }
}

/// What sits under the navigation bar: on iPhone Duo the page title, then the
/// page's view tabs inside a unified Liquid Glass capsule platter (matching
/// iPad / unfolded Duo's `ChannelHeaderView`) that scrolls sideways when needed.
///
/// A tab opens on tap. A long press lifts it: dragging moves it along the row,
/// releasing in place shows its menu (Close, for an added view).
final class PageAccessory: UIView, UIDragInteractionDelegate, UIDropInteractionDelegate,
  UIContextMenuInteractionDelegate
{
  struct Title: Equatable {
    let text: String
    let subtitle: String?
    @MainActor init(state: PageBarState) {
      text = state.title
      subtitle = state.subtitle
    }
  }

  static let titleHeight: CGFloat = 44
  static let tabsHeight: CGFloat = 48
  var onEvent: (([String: Any]) -> Void)?
  private let titleLabel = UILabel()
  private weak var titleButton: UIButton?
  private let scroll = UIScrollView()
  private let row = UIStackView()
  private let tabsPlatterCapsule = LiquidGlassCapsuleView(axis: .horizontal)
  private let tabStack = UIStackView()
  private let tabAddCapsule = LiquidGlassCapsuleView(axis: .horizontal)
  private let tabAddButton = UIButton(type: .system)
  private var tabButtonsById: [String: PageAccessoryTabButton] = [:]
  private var selectedTabId: String?
  private let haptic = UIImpactFeedbackGenerator(style: .light)
  private var shown: (tabs: [PageBarTab], add: PageBarAddMenu?, enabled: Bool)?
  private var showsTitle = false
  private var showsTabs = false
  private var tabIds: [String] = []
  private var closeLabels: [String: String] = [:]
  private var glassStale = false
  let edgeInteraction: UIInteraction? = {
    if #available(iOS 26.0, *) {
      let interaction = UIScrollEdgeElementContainerInteraction()
      interaction.edge = .top
      return interaction
    }
    return nil
  }()

  override init(frame: CGRect) {
    super.init(frame: frame)
    titleLabel.numberOfLines = 1
    titleLabel.lineBreakMode = .byTruncatingTail

    scroll.showsHorizontalScrollIndicator = false
    scroll.showsVerticalScrollIndicator = false
    scroll.alwaysBounceHorizontal = false
    scroll.delaysContentTouches = false
    scroll.contentInsetAdjustmentBehavior = .never
    scroll.clipsToBounds = false

    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 8

    tabsPlatterCapsule.heightAnchor.constraint(equalToConstant: 36).isActive = true
    tabsPlatterCapsule.isHidden = true

    tabStack.axis = .horizontal
    tabStack.alignment = .fill
    tabStack.spacing = 2
    tabStack.translatesAutoresizingMaskIntoConstraints = false
    tabsPlatterCapsule.contentView.addSubview(tabStack)
    NSLayoutConstraint.activate([
      tabStack.topAnchor.constraint(equalTo: tabsPlatterCapsule.contentView.topAnchor, constant: 3),
      tabStack.bottomAnchor.constraint(
        equalTo: tabsPlatterCapsule.contentView.bottomAnchor,
        constant: -3
      ),
      tabStack.leadingAnchor.constraint(
        equalTo: tabsPlatterCapsule.contentView.leadingAnchor,
        constant: 3
      ),
      tabStack.trailingAnchor.constraint(
        equalTo: tabsPlatterCapsule.contentView.trailingAnchor,
        constant: -3
      ),
    ])

    tabAddCapsule.isHidden = true
    tabAddButton.translatesAutoresizingMaskIntoConstraints = false
    tabAddButton.tintColor = .secondaryLabel
    tabAddButton.setImage(
      UIImage(
        systemName: "plus",
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 13.5, weight: .semibold)
      ),
      for: .normal
    )
    tabAddButton.showsMenuAsPrimaryAction = true
    tabAddCapsule.contentView.addSubview(tabAddButton)
    NSLayoutConstraint.activate([
      tabAddCapsule.widthAnchor.constraint(equalToConstant: 36),
      tabAddCapsule.heightAnchor.constraint(equalToConstant: 36),
      tabAddButton.topAnchor.constraint(equalTo: tabAddCapsule.contentView.topAnchor),
      tabAddButton.bottomAnchor.constraint(equalTo: tabAddCapsule.contentView.bottomAnchor),
      tabAddButton.leadingAnchor.constraint(equalTo: tabAddCapsule.contentView.leadingAnchor),
      tabAddButton.trailingAnchor.constraint(equalTo: tabAddCapsule.contentView.trailingAnchor),
    ])

    row.addArrangedSubview(tabsPlatterCapsule)
    row.addArrangedSubview(tabAddCapsule)
    scroll.addSubview(row)
    addSubview(titleLabel)
    addSubview(scroll)
    scroll.addInteraction(UIDropInteraction(delegate: self))
    if let edgeInteraction { addInteraction(edgeInteraction) }
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  /// The height it takes; zero when it carries nothing.
  var height: CGFloat {
    (showsTitle ? Self.titleHeight : 0) + (showsTabs ? Self.tabsHeight : 0)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil && glassStale {
      rebuildGlass()
    }
  }

  /// Glass capsules show flat once they come back from off screen or from
  /// a hidden layer, so they are rebuilt then.
  @MainActor
  func rebuildGlass() {
    tabsPlatterCapsule.rebuildGlass()
    tabAddCapsule.rebuildGlass()
    glassStale = false
  }

  /// The page scroller whose top edge this extends. The strip joins the bar's
  /// edge effect only while it carries the Duo title, plain text that needs it;
  /// the view tabs alone are glass capsules with their own ground.
  func observe(_ scroller: UIScrollView?) {
    observed = scroller
    if #available(iOS 26.0, *) {
      (edgeInteraction as? UIScrollEdgeElementContainerInteraction)?.scrollView =
        showsTitle ? scroller : nil
    }
  }
  private weak var observed: UIScrollView?

  override func layoutSubviews() {
    super.layoutSubviews()
    let inset: CGFloat = 16
    let titleFrame = CGRect(
      x: inset, y: 0, width: bounds.width - inset * 2, height: showsTitle ? Self.titleHeight : 0)
    titleLabel.frame = titleFrame
    if let titleButton {
      // A glass title is a capsule at its own width.
      var frame = titleFrame
      if titleButton.configuration?.image != nil {
        frame.size.width = min(frame.width, titleButton.sizeThatFits(titleFrame.size).width)
      }
      titleButton.frame = frame
    }
    scroll.frame = CGRect(
      x: 0, y: titleFrame.maxY, width: bounds.width, height: showsTabs ? Self.tabsHeight : 0)
    let size = row.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
    row.frame = CGRect(
      x: inset, y: (scroll.bounds.height - size.height) / 2, width: size.width, height: size.height)
    scroll.contentSize = CGSize(width: size.width + inset * 2, height: scroll.bounds.height)
    if scroll.contentSize.width <= scroll.bounds.width + 1, abs(scroll.contentOffset.x) > 0.5 {
      scroll.setContentOffset(.zero, animated: false)
    }
  }

  @MainActor
  func update(
    title: Title?, titleButton: UIButton?, tabs: [PageBarTab]?, add: PageBarAddMenu?,
    enabled: Bool
  ) {
    showsTitle = title != nil || titleButton != nil
    showsTabs = tabs != nil
    observe(observed)
    if let title {
      let text = NSMutableAttributedString(
        string: title.text,
        attributes: [.font: UIFont.preferredFont(forTextStyle: .headline), .foregroundColor: UIColor.label])
      if let subtitle = title.subtitle {
        text.append(
          NSAttributedString(
            string: "  " + subtitle,
            attributes: [
              .font: UIFont.preferredFont(forTextStyle: .caption1),
              .foregroundColor: UIColor.secondaryLabel,
            ]))
      }
      titleLabel.attributedText = text
    }
    titleLabel.isHidden = title == nil
    if self.titleButton !== titleButton {
      self.titleButton?.removeFromSuperview()
      self.titleButton = titleButton
      if let titleButton { addSubview(titleButton) }
    }
    setNeedsLayout()
    updateTabs(tabs ?? [], add: add, enabled: enabled)
  }

  @MainActor
  private func updateTabs(_ tabs: [PageBarTab], add: PageBarAddMenu?, enabled: Bool) {
    if !glassStale, let shown, shown.tabs == tabs, shown.add == add, shown.enabled == enabled {
      return
    }
    if glassStale {
      tabsPlatterCapsule.rebuildGlass()
      tabAddCapsule.rebuildGlass()
    }
    glassStale = isHidden || window == nil

    let hadTabsBefore = !tabIds.isEmpty
    let nextIds = tabs.map(\.item.id)
    let orderChanged = nextIds != tabIds
    let nextSelectedId = tabs.first(where: { $0.item.selected })?.item.id
    let selectionMoved = nextSelectedId != selectedTabId

    shown = (tabs, add, enabled)
    tabIds = nextIds
    selectedTabId = nextSelectedId
    closeLabels = Dictionary(
      tabs.compactMap { tab in tab.closeLabel.map { (tab.item.id, $0) } }, uniquingKeysWith: { a, _ in a })

    if orderChanged {
      for view in tabStack.arrangedSubviews {
        tabStack.removeArrangedSubview(view)
        view.removeFromSuperview()
      }
      for tab in tabs {
        let button = tabButtonsById[tab.item.id] ?? makeTabButton(id: tab.item.id)
        tabButtonsById[tab.item.id] = button
        tabStack.addArrangedSubview(button)
      }
      let keep = Set(nextIds)
      for (id, button) in tabButtonsById where !keep.contains(id) {
        button.removeFromSuperview()
        tabButtonsById[id] = nil
      }
    }

    tabsPlatterCapsule.isHidden = tabs.isEmpty
    for tab in tabs {
      tabButtonsById[tab.item.id]?.apply(
        tab: tab,
        enabled: enabled,
        animated: hadTabsBefore && !orderChanged
      )
    }

    if let add {
      tabAddCapsule.isHidden = false
      tabAddButton.accessibilityLabel = add.label
      tabAddButton.isEnabled = enabled
      tabAddButton.alpha = enabled ? 1 : 0.45
      tabAddButton.menu = UIMenu(
        children: add.items.map { view in
          UIAction(title: view.label, image: BarGlyphs.image(view.icon, size: 18)) { [weak self] _ in
            self?.haptic.impactOccurred(intensity: 0.4)
            self?.onEvent?(["kind": "addTab", "id": view.id])
          }
        })
    } else {
      tabAddCapsule.isHidden = true
      tabAddButton.menu = nil
    }

    setNeedsLayout()
    layoutIfNeeded()
    if selectionMoved, let nextSelectedId, let button = tabButtonsById[nextSelectedId] {
      scrollTabButtonVisible(button, animated: hadTabsBefore && !orderChanged)
    }
  }

  @MainActor
  private func makeTabButton(id: String) -> PageAccessoryTabButton {
    let button = PageAccessoryTabButton()
    button.accessibilityIdentifier = id
    button.onSelect = { [weak self] in
      guard let self else { return }
      self.haptic.impactOccurred(intensity: 0.35)
      if self.selectedTabId != id {
        self.selectedTabId = id
        for (tabId, tabButton) in self.tabButtonsById {
          tabButton.setSelectedVisual(tabId == id, animated: true)
        }
        if let selectedButton = self.tabButtonsById[id] {
          self.scrollTabButtonVisible(selectedButton, animated: true)
        }
      }
      self.onEvent?(["kind": "tab", "id": id])
    }
    // A context-menu interaction, not `button.menu`: a button menu opens on the
    // long press itself and the drag never starts, while a context menu lifts
    // first and yields to the drag once the finger moves.
    button.addInteraction(UIContextMenuInteraction(delegate: self))
    button.setDragInteraction(UIDragInteraction(delegate: self))
    return button
  }

  private func scrollTabButtonVisible(_ button: PageAccessoryTabButton, animated: Bool) {
    let contentWidth = scroll.contentSize.width
    let visibleWidth = scroll.bounds.width
    guard visibleWidth > 1 else {
      return
    }
    guard contentWidth > visibleWidth + 1 else {
      if abs(scroll.contentOffset.x) > 0.5 {
        scroll.setContentOffset(.zero, animated: animated)
      }
      return
    }
    let raw = button.convert(button.bounds, to: scroll).insetBy(dx: -16, dy: 0)
    let clamped = raw.intersection(CGRect(origin: .zero, size: scroll.contentSize))
    guard !clamped.isNull, !clamped.isEmpty else {
      return
    }
    scroll.scrollRectToVisible(clamped, animated: animated)
  }

  // MARK: Menu

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint
  ) -> UIContextMenuConfiguration? {
    guard let id = interaction.view?.accessibilityIdentifier, let closeLabel = closeLabels[id]
    else { return nil }
    return UIContextMenuConfiguration(actionProvider: { [weak self] _ in
      UIMenu(children: [
        UIAction(title: closeLabel, image: UIImage(systemName: "xmark"), attributes: .destructive) {
          _ in self?.onEvent?(["kind": "closeTab", "id": id])
        }
      ])
    })
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configuration: UIContextMenuConfiguration,
    highlightPreviewForItemWithIdentifier identifier: any NSCopying
  ) -> UITargetedPreview? {
    interaction.view.map(Self.capsulePreview)
  }

  func dragInteraction(
    _ interaction: UIDragInteraction, previewForLifting item: UIDragItem, session: UIDragSession
  ) -> UITargetedDragPreview? {
    guard let view = interaction.view else { return nil }
    let parameters = UIDragPreviewParameters()
    parameters.visiblePath = UIBezierPath(
      roundedRect: view.bounds, cornerRadius: view.bounds.height / 2)
    return UITargetedDragPreview(view: view, parameters: parameters)
  }

  private static func capsulePreview(_ view: UIView) -> UITargetedPreview {
    let parameters = UIPreviewParameters()
    parameters.visiblePath = UIBezierPath(
      roundedRect: view.bounds, cornerRadius: view.bounds.height / 2)
    return UITargetedPreview(view: view, parameters: parameters)
  }

  // MARK: Reordering

  func dragInteraction(
    _ interaction: UIDragInteraction, itemsForBeginning session: UIDragSession
  ) -> [UIDragItem] {
    guard let id = interaction.view?.accessibilityIdentifier else { return [] }
    let item = UIDragItem(itemProvider: NSItemProvider())
    item.localObject = id
    return [item]
  }

  func dragInteraction(
    _ interaction: UIDragInteraction, sessionIsRestrictedToDraggingApplication session: UIDragSession
  ) -> Bool { true }

  func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool {
    session.localDragSession?.items.first?.localObject is String
  }

  func dropInteraction(
    _ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession
  ) -> UIDropProposal {
    UIDropProposal(operation: .move)
  }

  func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
    guard let id = session.localDragSession?.items.first?.localObject as? String,
      let from = tabIds.firstIndex(of: id)
    else { return }
    // The slot whose centre the drop passed.
    let x = session.location(in: tabStack).x
    let centres = tabStack.arrangedSubviews.prefix(tabIds.count).map(\.center.x)
    var to = centres.filter { $0 < x }.count
    if to > from { to -= 1 }
    to = min(max(to, 0), tabIds.count - 1)
    if to != from { onEvent?(["kind": "moveTab", "id": id, "to": to]) }
  }
}

@MainActor
private final class PageAccessoryTabButton: UIControl {
  var onSelect: (() -> Void)?

  private static let selectedFill = UIColor { traits in
    if traits.userInterfaceStyle == .dark {
      return UIColor.white.withAlphaComponent(0.16)
    }
    return UIColor.label.withAlphaComponent(0.09)
  }

  private let contentStack = UIStackView()
  private let iconView = UIImageView()
  private let titleLabel = UILabel()
  private let dotView = UIView()
  private var dragInteraction: UIDragInteraction?
  private var hasAppliedSelection = false
  private var isVisuallySelected = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    layer.cornerRadius = 15
    layer.cornerCurve = .continuous

    contentStack.axis = .horizontal
    contentStack.alignment = .center
    contentStack.spacing = 4
    contentStack.translatesAutoresizingMaskIntoConstraints = false
    contentStack.isUserInteractionEnabled = false

    iconView.contentMode = .scaleAspectFit
    iconView.translatesAutoresizingMaskIntoConstraints = false
    iconView.widthAnchor.constraint(equalToConstant: 14).isActive = true
    iconView.heightAnchor.constraint(equalToConstant: 14).isActive = true

    titleLabel.font = .systemFont(ofSize: 13, weight: .medium)
    titleLabel.lineBreakMode = .byTruncatingMiddle
    titleLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

    dotView.translatesAutoresizingMaskIntoConstraints = false
    dotView.layer.cornerRadius = 2.5
    dotView.backgroundColor = .systemRed
    dotView.widthAnchor.constraint(equalToConstant: 5).isActive = true
    dotView.heightAnchor.constraint(equalToConstant: 5).isActive = true
    dotView.isHidden = true

    contentStack.addArrangedSubview(iconView)
    contentStack.addArrangedSubview(titleLabel)
    contentStack.addArrangedSubview(dotView)
    addSubview(contentStack)

    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 30),
      widthAnchor.constraint(lessThanOrEqualToConstant: 200),
      contentStack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
      contentStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
      contentStack.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])

    addAction(
      UIAction { [weak self] _ in
        self?.onSelect?()
      },
      for: .touchUpInside
    )
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  func setDragInteraction(_ interaction: UIDragInteraction) {
    dragInteraction = interaction
    addInteraction(interaction)
  }

  override var isHighlighted: Bool {
    didSet {
      UIView.animate(withDuration: 0.12) {
        self.alpha = self.isEnabled ? (self.isHighlighted ? 0.65 : 1) : 0.45
      }
    }
  }

  func apply(tab: PageBarTab, enabled: Bool, animated: Bool) {
    isEnabled = enabled
    dragInteraction?.isEnabled = enabled
    alpha = enabled ? 1 : 0.45
    accessibilityLabel = tab.item.accessibilityLabel ?? tab.item.label
    iconView.image = BarGlyphs.image(tab.item.icon, size: 14)
    titleLabel.text = tab.item.label
    dotView.isHidden = !tab.item.dot

    if !hasAppliedSelection || isVisuallySelected != tab.item.selected {
      setSelectedVisual(tab.item.selected, animated: animated && hasAppliedSelection)
    } else {
      backgroundColor = tab.item.selected ? Self.selectedFill : .clear
      iconView.tintColor = tab.item.selected ? .label : .secondaryLabel
      titleLabel.textColor = tab.item.selected ? .label : .secondaryLabel
    }
  }

  func setSelectedVisual(_ selected: Bool, animated: Bool) {
    hasAppliedSelection = true
    isVisuallySelected = selected
    accessibilityTraits = selected ? [.button, .selected] : [.button]
    let fill: UIColor = selected ? Self.selectedFill : .clear
    let foreground: UIColor = selected ? .label : .secondaryLabel
    let font = UIFont.systemFont(ofSize: 13, weight: selected ? .semibold : .medium)

    if animated && UIView.areAnimationsEnabled && !UIAccessibility.isReduceMotionEnabled {
      UIView.animate(
        withDuration: 0.16,
        delay: 0,
        options: [.beginFromCurrentState, .allowUserInteraction, .curveEaseOut]
      ) {
        self.backgroundColor = fill
        self.iconView.tintColor = foreground
        self.titleLabel.textColor = foreground
        self.titleLabel.font = font
      }
    } else {
      backgroundColor = fill
      iconView.tintColor = foreground
      titleLabel.textColor = foreground
      titleLabel.font = font
    }
  }
}

struct TitlebarState: Equatable {
  struct Sidebar: Equatable {
    let shown: Bool
    let label: String
  }
  /// The browse sidebar toggle; nil hides it.
  let sidebar: Sidebar?
  /// A status label beside the toggle; nil shows none.
  let status: String?
  let searchPlaceholder: String
  let searchShortcut: String
  /// The window frame behind the panes is dark.
  let dark: Bool
  /// The page header's buttons, drawn beside the vertical bar's own.
  let actions: [BarAction]
}

/// The wide layout's window titlebar: the sidebar toggle, the archive status
/// and the global search field. The web page draws the search results below
/// it and receives the field's text and keys.
///
/// On an open iPhone Duo the vertical bar stands in for the titlebar row:
/// search and the sidebar toggle sit above its tabs, and search opens the
/// page's own search field.
@MainActor
final class Titlebar: NSObject, UITextFieldDelegate {
  var state: TitlebarState?
  var onEvent: (([String: Any]) -> Void)?
  private let field = TitlebarSearchField()
  private lazy var fieldWidth = field.widthAnchor.constraint(equalToConstant: 420)
  private lazy var sidebar = UIBarButtonItem(
    image: nil,
    primaryAction: UIAction { [weak self] _ in self?.onEvent?(["kind": "toggleSidebar"]) })
  private lazy var search = UIBarButtonItem(
    image: UIImage(systemName: "magnifyingglass"),
    primaryAction: UIAction { [weak self] _ in self?.focusSearch() })
  private var vertical = false
  private let status: UIBarButtonItem = {
    let item = UIBarButtonItem(title: nil)
    item.isEnabled = false
    return item
  }()

  override init() {
    super.init()
    field.delegate = self
    field.translatesAutoresizingMaskIntoConstraints = false
    fieldWidth.isActive = true
    // As tall as the glass bar buttons beside it.
    field.heightAnchor.constraint(equalToConstant: 44).isActive = true
    field.addTarget(self, action: #selector(began), for: .editingDidBegin)
    field.addTarget(self, action: #selector(changed), for: .editingChanged)
    field.onKey = { [weak self] key in self?.onEvent?(["kind": "searchKey", "key": key]) }
    sidebar.tintColor = .label
    search.tintColor = .label
  }

  /// `width` is the window's; the field follows the desktop pill's
  /// `clamp(420px, 52vw, 720px)`.
  func apply(to item: UINavigationItem, width: CGFloat, vertical: Bool, enabled: Bool) {
    guard let state else { return }
    fieldWidth.constant = min(720, max(420, width * 0.52))
    field.isEnabled = enabled
    sidebar.isEnabled = enabled
    search.isEnabled = enabled
    field.placeholder = state.searchPlaceholder
    search.accessibilityLabel = state.searchShortcut
    // The desktop glyphs: the chevron points at what a tap does.
    if let toggle = state.sidebar {
      sidebar.image = UIImage(named: toggle.shown ? "TitlebarSidebarClose" : "TitlebarSidebarOpen")
      sidebar.accessibilityLabel = toggle.label
    }
    status.title = state.status
    self.vertical = vertical

    if vertical, #available(iOS 27.1, *) {
      let page = state.actions.map { action in
        let item = BarGlyphs.item(for: action) { [weak self] id in
          self?.onEvent?(["kind": "action", "id": id])
        }
        item.isEnabled = enabled
        return [item]
      }
      let groups = [[search]] + (state.sidebar == nil ? [] : [[sidebar]]) + page
      for item in groups.joined() { item.axisBehavior = .verticalPreferred }
      item.verticalBarCompressionBehavior = .prefersTabBar
      item.trailingItemGroups = BarGlyphs.groups(groups)
      return
    }

    if item.titleView !== field { item.titleView = field }
    item.leftBarButtonItems =
      (state.sidebar == nil ? [] : [sidebar]) + (state.status == nil ? [] : [status])
  }

  /// Wide iOS has no horizontal search bar; both iPad and open iPhone Duo
  /// open the floating search surface in the page.
  func focusSearch() {
    onEvent?(["kind": "searchOpen"])
  }

  func endSearch(clear: Bool) {
    if clear { field.text = "" }
    field.resignFirstResponder()
  }

  @objc private func began() { onEvent?(["kind": "searchFocus"]) }

  /// Composing text (marked IME input) is not a query yet.
  @objc private func changed() {
    guard field.markedTextRange == nil else { return }
    onEvent?(["kind": "searchQuery", "query": field.text ?? ""])
  }

  func textFieldShouldReturn(_ textField: UITextField) -> Bool {
    onEvent?(["kind": "searchKey", "key": "enter"])
    return false
  }
}

/// Hands the result-list keys to the page while the field keeps the text.
final class TitlebarSearchField: UISearchTextField {
  var onKey: ((String) -> Void)?

  override var keyCommands: [UIKeyCommand]? {
    let keys: [(String, UIKeyModifierFlags, String)] = [
      (UIKeyCommand.inputUpArrow, [], "up"),
      (UIKeyCommand.inputDownArrow, [], "down"),
      ("\t", [], "tab"),
      ("\t", .shift, "backtab"),
      (UIKeyCommand.inputEscape, [], "escape"),
    ]
    return keys.map { input, modifiers, key in
      let command = UIKeyCommand(
        title: "", action: #selector(pressed(_:)), input: input, modifierFlags: modifiers,
        propertyList: key)
      command.wantsPriorityOverSystemBehavior = true
      return command
    }
  }

  @objc private func pressed(_ command: UIKeyCommand) {
    if let key = command.propertyList as? String { onKey?(key) }
  }
}
