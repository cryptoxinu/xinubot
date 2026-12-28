import AppKit
import XinuProtocol

/// Asks Notes with Apple Events, and only what it is and has: the one kind of event in here is "get". What a bot looks for
/// goes along as a value and never as part of a script, so no words of it can ask for anything else.
struct NotesEvents: NotesSource {
  static let app = "com.apple.Notes"
  /// Nothing begins after it, and nothing is waited for longer.
  let deadline: Date

  // MARK: What Notes has

  func accounts() throws -> [NotesAccount] {
    let every = Thing.every(.account)
    let (ids, names) = (try texts(.id, of: every), try texts(.name, of: every))
    guard ids.count == names.count else { throw NotesFault.failed }
    return zip(ids, names).map { NotesAccount(id: $0, name: $1) }
  }

  func folders(of account: String) throws -> [NotesFolder] {
    let every = Thing.every(.folder, in: .one(.account, account))
    return try steady(every) { ids in
      let (names, shared) = (try texts(.name, of: every), try flags(.shared, of: every))
      guard names.count == ids.count, shared.count == ids.count else { return nil }
      return ids.indices.map {
        NotesFolder(
          id: ids[$0], name: names[$0], account: account, shared: shared[$0] ? true : nil)
      }
    }
  }

  func lines(in folder: String) throws -> [NoteLine] {
    let every = Thing.every(.note, in: .one(.folder, folder))
    return try steady(every) { ids in
      let titles = try texts(.name, of: every)
      let (changed, created) = (try dates(.changed, of: every), try dates(.created, of: every))
      let (locked, shared) = (try flags(.locked, of: every), try flags(.shared, of: every))
      guard
        [titles.count, changed.count, created.count, locked.count, shared.count]
          .allSatisfy({ $0 == ids.count })
      else { return nil }
      return ids.indices.map {
        NoteLine(
          id: ids[$0], title: titles[$0], changed: changed[$0], created: created[$0],
          isLocked: locked[$0], isShared: shared[$0])
      }
    }
  }

  func texts(holding words: String, in folder: String) throws -> [String: String] {
    let those = Thing.every(
      .note, in: .one(.folder, folder), whose: .all([.isFalse(.locked), .holds(.text, words)]))
    return try steady(those) { ids in
      let texts = try texts(.text, of: those)
      guard texts.count == ids.count else { return nil }
      return Dictionary(zip(ids, texts)) { first, _ in first }
    }
  }

  func line(of note: String) throws -> (line: NoteLine, folder: String) {
    let one = Thing.one(.note, note)
    // Its folder is a thing of its own, which has to be fetched before it can be asked.
    let folder = Thing(try get(.property(.container, of: one)))
    guard
      let id = try texts(.id, of: one).first, let title = try texts(.name, of: one).first,
      let changed = try dates(.changed, of: one).first,
      let created = try dates(.created, of: one).first,
      let isLocked = try flags(.locked, of: one).first,
      let isShared = try flags(.shared, of: one).first,
      let place = try texts(.id, of: folder).first
    else { throw NotesFault.failed }
    let line = NoteLine(
      id: id, title: title, changed: changed, created: created, isLocked: isLocked,
      isShared: isShared)
    return (line, place)
  }

  func text(of note: String) throws -> String {
    guard let text = try texts(.text, of: .one(.note, note)).first else { throw NotesFault.failed }
    return text
  }

  // MARK: One request

  /// A list is asked for column by column, and a note may come or go in between. Then the columns belong to different
  /// notes, so the ids are read before and after, and at a difference all of it once more.
  private func steady<T>(_ things: Thing, _ read: ([String]) throws -> [T]?) throws -> [T] {
    try steady(things, empty: [], read)
  }
  private func steady(_ things: Thing, _ read: ([String]) throws -> [String: String]?) throws
    -> [String: String]
  {
    try steady(things, empty: [:], read)
  }
  private func steady<T>(_ things: Thing, empty: T, _ read: ([String]) throws -> T?) throws -> T {
    var ids = try texts(.id, of: things)
    for _ in 0..<3 {
      if ids.isEmpty { return empty }
      let found = try read(ids)
      let after = try texts(.id, of: things)
      if let found, after == ids { return found }
      ids = after
    }
    throw NotesFault.failed
  }

  private func texts(_ property: Code, of thing: Thing) throws -> [String] {
    try values(property, of: thing) { $0.stringValue }
  }
  private func flags(_ property: Code, of thing: Thing) throws -> [Bool] {
    try values(property, of: thing) { $0.booleanValue }
  }
  private func dates(_ property: Code, of thing: Thing) throws -> [Date] {
    try values(property, of: thing) { $0.dateValue }
  }
  /// What came is a list for many things and a single value for one. A value of another kind is no answer.
  private func values<T>(
    _ property: Code, of thing: Thing, _ read: (NSAppleEventDescriptor) -> T?
  ) throws -> [T] {
    let said = try get(.property(property, of: thing))
    guard said.descriptorType == typeAEList else {
      return [try read(said).orFailed()]
    }
    guard said.numberOfItems > 0 else { return [] }
    return try (1...said.numberOfItems).map { try said.atIndex($0).flatMap(read).orFailed() }
  }

  private func get(_ thing: Thing) throws -> NSAppleEventDescriptor {
    let left = deadline.timeIntervalSinceNow
    guard left > 0 else { throw NotesFault.failed }
    let event = NSAppleEventDescriptor(
      eventClass: AEEventClass(kAECoreSuite), eventID: AEEventID(kAEGetData),
      targetDescriptor: NSAppleEventDescriptor(bundleIdentifier: Self.app),
      returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID)
    )
    event.setParam(thing.words, forKeyword: keyDirectObject)
    let reply: NSAppleEventDescriptor
    do {
      reply = try event.sendEvent(
        options: [.waitForReply, .neverInteract, .neverAsks], timeout: left)
    } catch {
      throw NotesFault(status: OSStatus(truncatingIfNeeded: (error as NSError).code))
    }
    if let status = reply.paramDescriptor(forKeyword: keyErrorNumber)?.int32Value, status != 0 {
      throw NotesFault(status: status)
    }
    return try reply.paramDescriptor(forKeyword: keyDirectObject).orFailed()
  }
}

extension NSAppleEventDescriptor.SendOptions {
  /// Whether this app may ask Notes at all is settled before, and never in the middle of a question.
  fileprivate static let neverAsks = Self(rawValue: UInt(kAEDoNotPromptForUserConsent))
}

extension Optional {
  fileprivate func orFailed() throws -> Wrapped {
    guard let self else { throw NotesFault.failed }
    return self
  }
}

extension NotesFault {
  init(status: OSStatus) {
    self =
      switch Int(status) {
      case errAEEventNotPermitted: .refused
      case errAEEventWouldRequireUserConsent: .waiting
      case procNotFound, connectionInvalid: .closed
      case errAENoSuchObject: .gone
      default: .failed
      }
  }
}

// MARK: The words of Notes

/// Names in the dictionary of Notes, as in `sdef /System/Applications/Notes.app`.
private enum Code: String {
  case account = "acct"
  case folder = "cfol"
  case note = "note"

  case id = "ID  "
  case name = "pnam"
  case text = "text"
  case changed = "asmo"
  case created = "ascd"
  case locked = "pwpr"
  case shared = "shrd"
  case container = "cntr"

  var number: OSType { rawValue.utf8.reduce(0) { $0 << 8 | OSType($1) } }
}

/// What an event is about: "the notes of this folder", "the name of that note".
private struct Thing {
  let words: NSAppleEventDescriptor

  init(_ words: NSAppleEventDescriptor) { self.words = words }

  private init(
    _ kind: OSType, in container: NSAppleEventDescriptor, by form: OSType,
    _ key: NSAppleEventDescriptor
  ) {
    let all = NSAppleEventDescriptor.record()
    all.setDescriptor(.init(typeCode: kind), forKeyword: AEKeyword(keyAEDesiredClass))
    all.setDescriptor(container, forKeyword: AEKeyword(keyAEContainer))
    all.setDescriptor(.init(enumCode: form), forKeyword: AEKeyword(keyAEKeyForm))
    all.setDescriptor(key, forKeyword: AEKeyword(keyAEKeyData))
    words = all.as(typeObjectSpecifier)
  }

  static func one(_ kind: Code, _ id: String) -> Thing {
    Thing(kind.number, in: .null(), by: OSType(formUniqueID), .init(string: id))
  }
  static func every(_ kind: Code, in container: Thing? = nil, whose test: Test? = nil) -> Thing {
    var all = OSType(kAEAll)
    let every = NSAppleEventDescriptor(
      descriptorType: typeAbsoluteOrdinal, bytes: &all, length: MemoryLayout<OSType>.size)
    let place = container?.words ?? .null()
    guard let test else {
      return Thing(kind.number, in: place, by: OSType(formAbsolutePosition), every ?? .null())
    }
    return Thing(kind.number, in: place, by: OSType(formTest), test.words)
  }
  static func property(_ property: Code, of thing: Thing) -> Thing {
    .property(property, thing.words)
  }
  /// Of the note that a test looks at.
  fileprivate static func examined(_ property: Code) -> Thing {
    .property(
      property,
      NSAppleEventDescriptor(descriptorType: typeObjectBeingExamined, data: nil) ?? .null())
  }
  private static func property(_ property: Code, _ container: NSAppleEventDescriptor) -> Thing {
    Thing(
      OSType(cProperty), in: container, by: OSType(formPropertyID),
      .init(typeCode: property.number))
  }
}

/// Which of them: "whose text contains these words".
private struct Test {
  let words: NSAppleEventDescriptor

  static func isFalse(_ property: Code) -> Test {
    compared(property, OSType(kAEEquals), .init(boolean: false))
  }
  static func holds(_ property: Code, _ words: String) -> Test {
    compared(property, OSType(kAEContains), .init(string: words))
  }
  static func all(_ tests: [Test]) -> Test {
    let terms = NSAppleEventDescriptor.list()
    for (at, test) in tests.enumerated() { terms.insert(test.words, at: at + 1) }
    let both = NSAppleEventDescriptor.record()
    both.setDescriptor(
      .init(enumCode: OSType(kAEAND)), forKeyword: AEKeyword(keyAELogicalOperator))
    both.setDescriptor(terms, forKeyword: AEKeyword(keyAELogicalTerms))
    return Test(words: both.as(typeLogicalDescriptor))
  }
  private static func compared(
    _ property: Code, _ how: OSType, _ value: NSAppleEventDescriptor
  ) -> Test {
    let one = NSAppleEventDescriptor.record()
    one.setDescriptor(.init(enumCode: how), forKeyword: AEKeyword(keyAECompOperator))
    one.setDescriptor(Thing.examined(property).words, forKeyword: AEKeyword(keyAEObject1))
    one.setDescriptor(value, forKeyword: AEKeyword(keyAEObject2))
    return Test(words: one.as(typeCompDescriptor))
  }
}

extension NSAppleEventDescriptor {
  /// A record is sent as the kind of thing that it describes. The system knows how, for each kind used here.
  fileprivate func `as`(_ type: DescType) -> NSAppleEventDescriptor {
    coerce(toDescriptorType: type) ?? .null()
  }
}
