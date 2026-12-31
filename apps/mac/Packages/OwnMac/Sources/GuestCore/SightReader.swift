import CoreGraphics
import MacCore

/// What macOS keeps of one thing on the screen, for whoever cannot see it.
struct SeenFacts {
  var role: String
  var subrole: String?
  var title: String?
  /// What it is called where it has no title: the description, or the label that stands beside it.
  var name: String?
  /// What an empty field says of itself.
  var hint: String?
  var value: String?
  var isOn: Bool?
  var isDisabled = false
  var isFocused = false
  var isSelected = false
  var isExpanded = false
  var canEdit = false
  var frame: CGRect?
}

/// A thing in that tree. Each call asks the program that shows it.
protocol SeenNode {
  func facts() -> SeenFacts?
  /// Only those in sight, where a list can say which they are.
  func children(of role: String) -> [Self]
}

/// Makes a sight of a tree: what can be used, what can be read, and what holds them together. The many layers between that
/// only a program needs are left out.
struct SightReader<Node: SeenNode> {
  static var mostVisited: Int { 4000 }
  static var deepest: Int { 60 }
  /// Things that are looked through for the name of a control that has none of its own.
  static var mostForName: Int { 12 }

  private(set) var elements: [InsideElement] = []
  /// One for each element, by its `ref`.
  private(set) var nodes: [Node] = []
  private(set) var isCut = false
  private var visited = 0
  private let screen: CGRect
  private let isInTime: () -> Bool

  init(screen: CGRect, isInTime: @escaping () -> Bool = { true }) {
    self.screen = screen
    self.isInTime = isInTime
  }

  mutating func read(_ node: Node) {
    read(node, depth: 0, level: 0, within: screen, isNamed: false)
  }

  /// `isNamed`: the control around it has its name from the text in here, so that text is not said twice.
  private mutating func read(
    _ node: Node, depth: Int, level: Int, within clip: CGRect, isNamed: Bool
  ) {
    guard !isCut else { return }
    guard visited < Self.mostVisited, isInTime() else {
      isCut = true
      return
    }
    visited += 1
    guard level < Self.deepest, let facts = node.facts() else { return }
    let (role, kind) = SeenRole.of(facts)
    // A menu lies above everything, also beside the window that it belongs to.
    let around = role == "menu" ? screen : clip
    var inner = around
    if let frame = facts.frame, frame.width > 0, frame.height > 0 {
      let seen = frame.intersection(around)
      guard !seen.isNull, seen.width >= 1, seen.height >= 1 else { return }
      if kind == .holder || kind == .layer { inner = seen }
    }
    let (label, isFromInside) = Self.label(of: node, facts, kind)
    var next = depth
    if Self.isWorth(facts, kind, label), !(isNamed && kind == .text), let frame = facts.frame,
      frame.width >= 1, frame.height >= 1
    {
      guard elements.count < InsideSight.mostElements else {
        isCut = true
        return
      }
      elements.append(
        Self.element(facts, role, label, ref: elements.count, depth: depth, at: frame))
      nodes.append(node)
      next += 1
    }
    // What is written in a field is its value, and what is written in a text is the text.
    guard kind != .text, kind != .field else { return }
    for child in node.children(of: facts.role) {
      read(
        child, depth: next, level: level + 1, within: inner,
        isNamed: isFromInside || (isNamed && kind != .control))
    }
  }

  /// The same as in a sight, for a thing that is looked up alone. Nil: it is gone, or nothing that could be named.
  static func element(_ node: Node, ref: Int) -> InsideElement? {
    guard let facts = node.facts(), let frame = facts.frame else { return nil }
    let (role, kind) = SeenRole.of(facts)
    let label = label(of: node, facts, kind).text
    guard isWorth(facts, kind, label) else { return nil }
    return element(facts, role, label, ref: ref, depth: 0, at: frame)
  }

  private static func isWorth(_ facts: SeenFacts, _ kind: SeenRole.Kind, _ label: String) -> Bool {
    switch kind {
    case .control, .field: true
    case .text, .holder: !label.isEmpty || facts.role == "AXImage"
    case .layer: false
    }
  }

  private static func label(
    of node: Node, _ facts: SeenFacts, _ kind: SeenRole.Kind
  ) -> (text: String, isFromInside: Bool) {
    let own: [String?] =
      switch kind {
      // The cell of a sheet has its text itself.
      case .holder where facts.role == "AXCell": [facts.title, facts.name, facts.value]
      case .text: [facts.value, facts.title, facts.name]
      case .field: [facts.title, facts.name, facts.hint]
      // A pop-up says with its value what is chosen, which `element` keeps too.
      case .control, .holder, .layer: [facts.title, facts.name]
      }
    if let first = own.lazy.compactMap({ $0.map(clean) }).first(where: { !$0.isEmpty }) {
      return (cut(first, to: InsideSight.longestLabel), false)
    }
    guard kind == .control else { return ("", false) }
    var (found, row, left): ([String], [Node], Int) = (
      [], node.children(of: facts.role), mostForName
    )
    while !row.isEmpty, left > 0 {
      let one = row.removeFirst()
      left -= 1
      guard let inside = one.facts() else { continue }
      let (role, kind) = SeenRole.of(inside)
      let text = clean(inside.value ?? inside.title ?? inside.name ?? "")
      if kind == .text || role == "cell", !text.isEmpty {
        found.append(text)
      } else if kind == .layer || role == "cell" {
        row = one.children(of: inside.role) + row
      }
    }
    return (cut(found.joined(separator: " "), to: InsideSight.longestLabel), !found.isEmpty)
  }

  private static func element(
    _ facts: SeenFacts, _ role: String, _ label: String, ref: Int, depth: Int, at frame: CGRect
  ) -> InsideElement {
    var states: [InsideElement.State] = []
    let isSecret = facts.subrole == "AXSecureTextField"
    if facts.isFocused { states.append(.focused) }
    if facts.isDisabled { states.append(.disabled) }
    if facts.isSelected { states.append(.selected) }
    if facts.isExpanded { states.append(.expanded) }
    if facts.isOn == true { states.append(.checked) }
    if facts.canEdit { states.append(.editable) }
    if isSecret { states.append(.secret) }
    var value: String?
    if !isSecret, facts.isOn == nil, role != "text", role != "row", let said = facts.value,
      said != label,
      !said.isEmpty
    {
      value = cut(said, to: InsideSight.longestValue)
    }
    return InsideElement(
      ref: ref, role: role, label: label, value: value, states: states, depth: depth,
      x: frame.minX.rounded(), y: frame.minY.rounded(), width: frame.width.rounded(),
      height: frame.height.rounded())
  }

  private static func clean(_ text: String) -> String {
    text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
  }

  static func cut(_ text: String, to longest: Int) -> String {
    text.utf16.count <= longest
      ? text : String(decoding: text.utf16.prefix(longest - 1), as: UTF16.self) + "…"
  }
}

/// What a role of macOS is called in a sight, and what becomes of it there.
enum SeenRole {
  enum Kind { case control, field, text, holder, layer }

  private static let known: [String: (String, Kind)] = [
    "AXButton": ("button", .control), "AXCheckBox": ("checkbox", .control),
    "AXRadioButton": ("radio button", .control), "AXPopUpButton": ("pop-up", .control),
    "AXMenuButton": ("menu button", .control), "AXMenuItem": ("menu item", .control),
    "AXSubmenu": ("submenu", .control), "AXMenuBarItem": ("menu", .control),
    "AXLink": ("link", .control),
    "AXSlider": ("slider", .control), "AXIncrementor": ("stepper", .control),
    "AXDisclosureTriangle": ("disclosure", .control), "AXColorWell": ("color", .control),
    "AXRow": ("row", .control), "AXCell": ("cell", .holder), "AXDockItem": ("dock item", .control),
    "AXTextField": ("field", .field), "AXTextArea": ("text area", .field),
    "AXComboBox": ("field", .field), "AXDateField": ("date", .field),
    "AXTimeField": ("time", .field), "AXStaticText": ("text", .text),
    "AXHeading": ("heading", .holder), "AXImage": ("image", .holder),
    "AXProgressIndicator": ("progress", .holder), "AXSheet": ("sheet", .holder),
    "AXDialog": ("dialog", .holder), "AXPopover": ("popover", .holder),
    "AXMenu": ("menu", .layer), "AXTable": ("table", .holder), "AXOutline": ("list", .holder),
    "AXList": ("list", .holder), "AXToolbar": ("toolbar", .holder),
    "AXTabGroup": ("tabs", .holder), "AXWebArea": ("web page", .holder),
    "AXGroup": ("group", .holder), "AXRadioGroup": ("group", .holder),
  ]
  private static let bySubrole: [String: (String, Kind)] = [
    "AXSwitch": ("switch", .control), "AXToggle": ("switch", .control),
    "AXTabButton": ("tab", .control), "AXSearchField": ("search field", .field),
    "AXSecureTextField": ("password field", .field),
    "AXCloseButton": ("close window", .control),
    "AXMinimizeButton": ("minimize window", .control),
    "AXZoomButton": ("zoom window", .control), "AXFullScreenButton": ("zoom window", .control),
  ]

  static func of(_ facts: SeenFacts) -> (role: String, kind: Kind) {
    if let known = facts.subrole.flatMap({ bySubrole[$0] }) ?? known[facts.role] { return known }
    return ("part", .layer)
  }
}
