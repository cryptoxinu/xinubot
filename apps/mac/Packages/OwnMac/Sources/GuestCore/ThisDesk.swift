import AppKit
import ApplicationServices
import Carbon.HIToolbox
import MacCore
import Synchronization
import notify

/// The desktop that this program stands in, as macOS tells it to whoever cannot see it. It needs the switch "Accessibility",
/// which the owner turns on once while they set this Mac up.
public final class ThisDesk: DeskSystem {
  /// A program that hangs must not hang us too.
  static let answersWithin: Float = 1
  static let readsWithin: Double = 3
  static let launchesWithin: Double = 7
  static let quitsWithin: Double = 5
  static let letterPause: UInt32 = 500

  private struct Last {
    var number = 0
    var process: pid_t = 0
    var window = ""
    var nodes: [AXNode] = []
  }
  private let last = Mutex(Last())
  /// Programs that were told once that somebody reads them. Those made of web pages say nothing before that.
  private let told = Mutex<Set<pid_t>>([])

  public init() {
    AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), Self.answersWithin)
  }

  /// Has macOS ask the owner for the switch, when it is off. It blocks until it is on, and then tells `install.sh`, which
  /// waits for that.
  public static func waitForSwitch() {
    if !AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary) {
      while !AXIsProcessTrusted() { sleep(1) }
    }
    var token: Int32 = 0
    guard notify_register_check(switchedOn, &token) == NOTIFY_STATUS_OK else { return }
    notify_set_state(token, 1)
  }
  static let switchedOn = "xinu.guest.desk"

  public func front() -> String? { NSWorkspace.shared.frontmostApplication?.localizedName }
  public func isSecret() -> Bool { IsSecureEventInputEnabled() }

  public func running() -> [RunningProgram] {
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let all = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
    return
      (all.filter { $0.processIdentifier == front }
      + all.filter { $0.processIdentifier != front }).map {
        RunningProgram(process: $0.processIdentifier, name: $0.localizedName ?? "")
      }
  }

  public func quit(_ programs: [RunningProgram]) -> Bool {
    let all = programs.compactMap { NSRunningApplication(processIdentifier: $0.process) }
    for one in all { one.terminate() }
    let until = Date.now.addingTimeInterval(Self.quitsWithin)
    while all.contains(where: { !$0.isTerminated }) {
      guard Date.now < until else { return false }
      usleep(100_000)
    }
    return true
  }

  public func canType() -> Bool { AXIsProcessTrusted() }

  /// A break goes in with Shift, so that a field which sends at Return sends nothing.
  public func type(_ letter: Character) {
    let key: CGKeyCode =
      letter.isNewline ? CGKeyCode(kVK_Return) : letter == "\t" ? CGKeyCode(kVK_Tab) : 0
    for isDown in [true, false] {
      guard let press = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: isDown) else {
        return
      }
      press.flags = letter.isNewline ? .maskShift : []
      if key == 0 {
        let units = Array(String(letter).utf16)
        press.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
      }
      press.post(tap: .cghidEventTap)
    }
    usleep(Self.letterPause)
  }

  // MARK: What is on the screen

  public func sight() throws(DeskFault) -> InsideSight {
    guard AXIsProcessTrusted() else { throw .permission }
    guard let front = NSWorkspace.shared.frontmostApplication else { throw .failed }
    let process = front.processIdentifier
    let app = AXUIElementCreateApplication(process)
    AXUIElementSetMessagingTimeout(app, Self.answersWithin)
    let isNew = told.withLock { $0.insert(process).inserted }
    if isNew {
      for name in ["AXManualAccessibility", "AXEnhancedUserInterface"] {
        AXUIElementSetAttributeValue(app, name as CFString, kCFBooleanTrue)
      }
    }
    var (window, reader) = Self.read(app)
    // It has only begun to tell.
    if isNew, reader.elements.count < 10 {
      usleep(700_000)
      (window, reader) = Self.read(app)
    }
    if isSecret()
      || reader.elements.contains(where: {
        $0.states.contains(.secret) && $0.states.contains(.focused)
      })
    {
      let number = last.withLock { last in
        last = Last(number: last.number + 1)
        return last.number
      }
      let hidden = InsideElement(
        ref: 0, role: "field", label: "", states: [.secret, .focused], x: 0, y: 0, width: 0,
        height: 0)
      return InsideSight(number: number, app: nil, window: "", elements: [hidden], isCut: false)
    }
    let nodes = reader.nodes
    let number = last.withLock { last in
      last = Last(number: last.number + 1, process: process, window: window, nodes: nodes)
      return last.number
    }
    return InsideSight(
      number: number, app: Self.program(front), window: window, elements: reader.elements,
      isCut: reader.isCut
        || reader.elements.contains { item in
          (item.value?.utf16.count ?? 0) >= InsideSight.longestValue && item.value?.last == "…"
        })
  }

  /// Read only the enclosing form. A similarly named field in the menu bar or a sibling form is not evidence.
  public func confirmation(sight: Int, ref: Int?) throws(DeskFault) -> InsideSight {
    guard !isSecret(), let front = NSWorkspace.shared.frontmostApplication else { throw .secret }
    let snapshot = last.withLock { $0 }
    guard snapshot.number == sight, snapshot.process == front.processIdentifier,
      Self.window(front) == snapshot.window
    else { throw .conflict }
    let app = AXNode(AXUIElementCreateApplication(snapshot.process))
    let window = app.node(kAXFocusedWindowAttribute) ?? app.node(kAXMainWindowAttribute)
    var node: AXNode?
    if let ref {
      guard snapshot.nodes.indices.contains(ref) else { throw .conflict }
      node = snapshot.nodes[ref]
    } else {
      // No accessible target ties this point to any of the fields in this window.
      return InsideSight(
        number: sight, app: Self.program(front), window: snapshot.window, elements: [], isCut: true)
    }
    var form: AXNode?
    for _ in 0..<60 {
      guard let current = node else { break }
      if current.role == "AXForm" || current.text(kAXSubroleAttribute) == "AXLandmarkForm"
        || current.role == kAXSheetRole
      {
        form = current
        break
      }
      if let window, CFEqual(window.element, current.element) {
        form = window
        break
      }
      node = current.parent()
    }
    var result = InsideSight(
      number: sight, app: Self.program(front), window: snapshot.window, elements: [], isCut: true)
    guard let form else { return result }
    let end = Date.now.addingTimeInterval(Self.readsWithin)
    var reader = SightReader<AXNode>(screen: CGDisplayBounds(CGMainDisplayID())) { Date.now < end }
    reader.read(AXNode(form.element, full: true))
    guard let ref, let control = SightReader.element(snapshot.nodes[ref], ref: ref) else {
      throw .conflict
    }
    result.elements = reader.elements.filter { item in
      if ["text", "heading", "cell", "image"].contains(item.role) {
        return control.near(item)
      }
      return item.states.contains(.editable)
        || [
          "field", "text area", "row", "pop-up", "combo box", "link", "checkbox",
          "radio button",
        ].contains(item.role)
    }
    result.isCut =
      reader.isCut
      || result.elements.contains {
        (($0.value?.utf16.count ?? 0) >= InsideSight.longestValue && $0.value?.last == "…")
          || ($0.label.utf16.count >= InsideSight.longestLabel && $0.label.last == "…")
      }
    guard !isSecret(),
      !reader.elements.contains(where: {
        $0.states.contains(.secret) && $0.states.contains(.focused)
      })
    else { throw .secret }
    return result
  }

  public func aim(sight: Int, ref: Int) throws(DeskFault) -> InsideAim {
    guard AXIsProcessTrusted() else { throw .permission }
    let front = NSWorkspace.shared.frontmostApplication
    let window = Self.window(front)
    let node = last.withLock { last -> AXNode? in
      guard last.number == sight, last.window == window, last.nodes.indices.contains(ref),
        front?.processIdentifier == last.process
      else { return nil }
      return last.nodes[ref]
    }
    guard let node, let element = SightReader.element(node, ref: ref) else { throw .conflict }
    return InsideAim(element: element, app: front?.localizedName, window: Self.window(front))
  }

  public func under(x: Double, y: Double) throws(DeskFault) -> InsideAim {
    guard AXIsProcessTrusted() else { throw .permission }
    let front = NSWorkspace.shared.frontmostApplication
    let window = Self.window(front)
    guard let front, last.withLock({ $0.process == front.processIdentifier && $0.window == window })
    else { throw .conflict }
    var found: AXUIElement?
    AXUIElementCopyElementAtPosition(
      AXUIElementCreateSystemWide(), Float(x), Float(y), &found)
    var process: pid_t = 0
    guard let found else {
      return InsideAim(element: nil, app: front.localizedName, window: window)
    }
    guard AXUIElementGetPid(found, &process) == .success,
      process == front.processIdentifier
    else { throw .conflict }
    // A button can report its title as the hit. Only resolve through a parent from the same look.
    let nodes = last.withLock { $0.nodes }
    var node: AXNode? = AXNode(found)
    for _ in 0..<8 {
      guard let one = node else { break }
      if let ref = nodes.firstIndex(where: { CFEqual($0.element, one.element) }) {
        let element = SightReader.element(one, ref: ref)
        return InsideAim(element: element, app: front.localizedName, window: window)
      }
      node = one.parent()
    }
    return InsideAim(element: nil, app: front.localizedName, window: window)
  }

  private static func read(_ app: AXUIElement) -> (window: String, SightReader<AXNode>) {
    let until = Date.now.addingTimeInterval(readsWithin)
    var reader = SightReader<AXNode>(screen: CGDisplayBounds(CGMainDisplayID())) {
      Date.now < until
    }
    let program = AXNode(app)
    let window =
      program.node(kAXFocusedWindowAttribute) ?? program.node(kAXMainWindowAttribute)
    // An open menu lies above the window, so it comes first.
    if let bar = program.node(kAXMenuBarAttribute) { reader.read(bar) }
    for one in program.nodes(kAXChildrenAttribute) where one.role == kAXMenuRole {
      reader.read(one)
    }
    if let window { reader.read(window) }
    return (SightReader<AXNode>.cut(window?.text(kAXTitleAttribute) ?? "", to: 1000), reader)
  }

  private static func window(_ front: NSRunningApplication?) -> String {
    guard let front else { return "" }
    let app = AXNode(AXUIElementCreateApplication(front.processIdentifier))
    let window = app.node(kAXFocusedWindowAttribute) ?? app.node(kAXMainWindowAttribute)
    return SightReader<AXNode>.cut(window?.text(kAXTitleAttribute) ?? "", to: 1000)
  }

  // MARK: Programs

  private static func program(_ one: NSRunningApplication) -> InsideProgram {
    InsideProgram(
      id: one.bundleIdentifier ?? "", name: one.localizedName ?? "", isRunning: !one.isTerminated)
  }

  public func programs() -> [InsideProgram] {
    let open = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
    var found = open.map(Self.program).filter { !$0.id.isEmpty }
    var known = Set(found.map(\.id))
    let home = FileManager.default.homeDirectoryForCurrentUser.path(percentEncoded: false)
    let places = [
      "/Applications", "/System/Applications", "/System/Applications/Utilities",
      "\(home)/Applications",
    ]
    var rest: [InsideProgram] = []
    for place in places {
      for one in Self.apps(in: URL(filePath: place, directoryHint: .isDirectory), deep: 1) {
        guard let id = Bundle(url: one)?.bundleIdentifier, known.insert(id).inserted else {
          continue
        }
        let name = FileManager.default.displayName(atPath: one.path(percentEncoded: false))
        rest.append(
          InsideProgram(
            id: id, name: name.hasSuffix(".app") ? String(name.dropLast(4)) : name,
            isRunning: false))
      }
    }
    rest.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    found += rest
    return found
  }

  private static func apps(in folder: URL, deep: Int) -> [URL] {
    let all =
      (try? FileManager.default.contentsOfDirectory(
        at: folder, includingPropertiesForKeys: [.isDirectoryKey], options: .skipsHiddenFiles))
      ?? []
    return all.flatMap { one -> [URL] in
      if one.pathExtension == "app" { return [one] }
      return deep > 0 && one.hasDirectoryPath ? apps(in: one, deep: deep - 1) : []
    }
  }

  public func launch(_ id: String) throws(DeskFault) {
    guard let place = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else {
      throw .notFound
    }
    let how = NSWorkspace.OpenConfiguration()
    how.activates = true
    let (done, isOpen) = (DispatchSemaphore(value: 0), Answered())
    NSWorkspace.shared.openApplication(at: place, configuration: how) { app, _ in
      isOpen.value.withLock { $0 = app != nil }
      done.signal()
    }
    guard done.wait(timeout: .now() + Self.launchesWithin) == .success else { throw .timeout }
    guard isOpen.value.withLock({ $0 }) else { throw .failed }
  }

  private final class Answered: Sendable { let value = Mutex(false) }
}

/// A thing in the tree of a program. The reference is only a name for it, and every call goes to that program.
struct AXNode: SeenNode, @unchecked Sendable {
  private static let asked = [
    kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
    kAXPlaceholderValueAttribute, kAXEnabledAttribute, kAXFocusedAttribute, kAXSelectedAttribute,
    kAXExpandedAttribute, kAXDisclosingAttribute, kAXPositionAttribute, kAXSizeAttribute,
  ]
  /// Their value is a text that somebody wrote, and may be a whole book.
  private static let written = [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole]

  let element: AXUIElement
  let full: Bool
  init(_ element: AXUIElement, full: Bool = false) {
    self.element = element
    self.full = full
  }
  static func fieldValue(full: Bool, visible: () -> AnyObject?, whole: () -> AnyObject?)
    -> AnyObject?
  {
    full ? whole() : visible()
  }

  func facts() -> SeenFacts? {
    var all: CFArray?
    guard
      AXUIElementCopyMultipleAttributeValues(element, Self.asked as CFArray, [], &all) == .success,
      let all = all as? [AnyObject], all.count == Self.asked.count, let role = all[0] as? String
    else { return nil }
    var facts = SeenFacts(role: role)
    facts.subrole = all[1] as? String
    facts.title = all[2] as? String
    facts.name = all[3] as? String
    facts.hint = all[4] as? String
    if role == kAXMenuItemRole
      && nodes(kAXChildrenAttribute).contains(where: { $0.role == kAXMenuRole })
    {
      facts.role = "AXSubmenu"
    }
    facts.isDisabled = (all[5] as? Bool) == false
    facts.isFocused = (all[6] as? Bool) ?? false
    facts.isSelected = (all[7] as? Bool) ?? false
    facts.isExpanded = (all[8] as? Bool) ?? (all[9] as? Bool) ?? false
    facts.frame = Self.frame(all[10], all[11])
    let isWritten = Self.written.contains(role)
    if isWritten {
      facts.canEdit = canSet(kAXValueAttribute)
      if (facts.title ?? "").isEmpty, (facts.name ?? "").isEmpty,
        let beside = node(kAXTitleUIElementAttribute)
      {
        facts.name = beside.text(kAXValueAttribute) ?? beside.text(kAXTitleAttribute)
      }
    }
    // The value of a field for a password is not even asked for.
    guard facts.subrole != kAXSecureTextFieldSubrole else { return facts }
    let value =
      isWritten
      ? Self.fieldValue(full: full, visible: { inSight() }, whole: { get(kAXValueAttribute) })
      : get(kAXValueAttribute)
    if [kAXCheckBoxRole, kAXRadioButtonRole].contains(role) {
      facts.isOn = (value as? NSNumber)?.intValue == 1
    } else if let text = value as? String {
      facts.value = text
    } else if let number = value as? NSNumber {
      facts.value = number.stringValue
    }
    return facts
  }

  func children(of role: String) -> [AXNode] {
    switch role {
    case kAXTableRole, kAXOutlineRole:
      let rows = nodes(kAXVisibleRowsAttribute)
      return rows.isEmpty ? nodes(kAXChildrenAttribute) : rows
    case kAXListRole, kAXBrowserRole:
      let seen = nodes(kAXVisibleChildrenAttribute)
      return seen.isEmpty ? nodes(kAXChildrenAttribute) : seen
    // A closed menu tells everything that it would show.
    case kAXMenuBarItemRole, kAXMenuItemRole:
      return get(kAXSelectedAttribute) as? Bool == true ? nodes(kAXChildrenAttribute) : []
    default: return nodes(kAXChildrenAttribute)
    }
  }

  var role: String? { text(kAXRoleAttribute) }
  func parent() -> AXNode? { node(kAXParentAttribute) }
  func text(_ name: String) -> String? { get(name) as? String }

  func node(_ name: String) -> AXNode? {
    guard let one = get(name), CFGetTypeID(one) == AXUIElementGetTypeID() else { return nil }
    return AXNode(unsafeDowncast(one, to: AXUIElement.self), full: full)
  }

  func nodes(_ name: String) -> [AXNode] {
    (get(name) as? [AnyObject] ?? []).filter { CFGetTypeID($0) == AXUIElementGetTypeID() }
      .map { AXNode(unsafeDowncast($0, to: AXUIElement.self), full: full) }
  }

  private func get(_ name: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success
      ? value : nil
  }

  private func canSet(_ name: String) -> Bool {
    var can: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(element, name as CFString, &can) == .success
      && can.boolValue
  }

  /// Of a long text only the part that is on the screen.
  private func inSight() -> AnyObject? {
    guard let range = get(kAXVisibleCharacterRangeAttribute) else { return nil }
    var text: AnyObject?
    guard
      AXUIElementCopyParameterizedAttributeValue(
        element, kAXStringForRangeParameterizedAttribute as CFString, range, &text) == .success
    else { return nil }
    return text
  }

  private static func frame(_ place: AnyObject, _ size: AnyObject) -> CGRect? {
    guard CFGetTypeID(place) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else {
      return nil
    }
    var (at, large) = (CGPoint.zero, CGSize.zero)
    guard AXValueGetValue(unsafeDowncast(place, to: AXValue.self), .cgPoint, &at),
      AXValueGetValue(unsafeDowncast(size, to: AXValue.self), .cgSize, &large)
    else { return nil }
    return CGRect(origin: at, size: large)
  }
}
