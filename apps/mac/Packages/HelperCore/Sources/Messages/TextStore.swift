import Foundation
import XinuProtocol
import XinuSigning

/// The texts that Messages keeps on this Mac, read and never changed. Nothing in here marks a text as read, opens a file
/// that came with one, or takes a question in the language of the database from anybody.
public struct TextStore: Sendable {
  let path: String
  let clock: any HostClock

  public init(path: String = Self.place, clock: any HostClock) {
    self.path = path
    self.clock = clock
  }
  public static var place: String {
    URL.libraryDirectory.appending(path: "Messages/chat.db").path(percentEncoded: false)
  }

  static let unreadable = "[message could not be read]"
  /// So long one search looks, and so much one answer holds.
  static let patience: Duration = .seconds(6)
  static let mostBytes = 1_000_000
  static let mostChars = 20_000
  /// A row whose chat is not written yet gets this long before it counts as one without a chat.
  static let settling = 60_000

  static let noStore = HelperFailure(
    .notFound, "there are no texts on this Mac", details: ["reason": .string("no_store")])
  static let unknownLayout = HelperFailure(
    .unsupported, "this version of Messages keeps its texts in another way",
    details: ["reason": .string("unknown_layout")])
  static let noRight = HelperFailure(
    .permissionMissing, "macOS does not let Xinu Host read the texts",
    details: ["reason": .string("full_disk")])

  // MARK: Opening

  /// A connection for one answer, so that a store that was replaced is never read through the old file.
  func open() throws -> StoreLine {
    let line = try StoreLine(path)
    for (table, columns) in Self.layout {
      guard columns.isSubset(of: try Self.columnNames(line, table)) else {
        throw Self.unknownLayout
      }
    }
    return line
  }
  private static func columnNames(_ line: StoreLine, _ table: String) throws -> Set<String> {
    Set(try line.all("PRAGMA table_info(\(table))") { $0.text(1) })
  }
  /// What is read of each table. The names are ours, so they may stand in a question.
  private static let layout: [(String, Set<String>)] = [
    (
      "message",
      [
        "guid", "text", "attributedBody", "handle_id", "service", "date", "is_from_me", "error",
        "is_sent", "item_type", "associated_message_type", "cache_has_attachments",
        "is_audio_message",
      ]
    ),
    ("chat", ["guid", "style", "display_name", "service_name", "account_login"]),
    ("handle", ["id"]),
    ("chat_message_join", ["chat_id", "message_id", "message_date"]),
    ("chat_handle_join", ["chat_id", "handle_id"]),
    ("attachment", ["transfer_name", "mime_type", "total_bytes"]),
    ("message_attachment_join", ["message_id", "attachment_id"]),
  ]

  // MARK: Chats

  struct Chat {
    var row: Int
    var id: String
    var isGroup: Bool
    /// Each person once, however many services they are reached by here.
    var members: [String]
    var name: String?
    var service: TextMessage.Service
  }
  /// The numbers and addresses of the owner: those from which chats are held, and those at which texts came in. Messages can
  /// hold the chat with the own number from the own address.
  private func own(_ line: StoreLine) throws -> Set<String> {
    var all = try line.all("SELECT DISTINCT account_login FROM chat") { $0.text(0) }
      .map { login in
        // Messages writes "E:" before an address and "P:" before a number.
        let isMarked = ["e:", "p:"].contains(login.prefix(2).lowercased())
        return isMarked ? String(login.dropFirst(2)) : login
      }
    // Not every version of Messages has it.
    if try Self.columnNames(line, "message").contains("destination_caller_id") {
      all += try line.all(
        """
        SELECT DISTINCT destination_caller_id FROM (SELECT destination_caller_id FROM message
          WHERE is_from_me = 0 ORDER BY ROWID DESC LIMIT 5000)
        """
      ) { $0.text(0) }
    }
    return Set(all.map(normalHandle)).subtracting([""])
  }
  /// What `chat.style` says of a chat with one person. Every other counts as a group, which asks for more.
  private static let direct = 45
  private static let chatColumns = "c.ROWID, c.guid, c.style, c.display_name, c.service_name"

  private func chat(_ line: StoreLine, _ row: StoreLine.Row) throws -> Chat? {
    guard let id = row.text(1), !id.isEmpty, id.utf16.count <= 512 else { return nil }
    let number = row.int(0)
    let members = try line.all(
      "SELECT h.id FROM chat_handle_join j JOIN handle h ON h.ROWID = j.handle_id WHERE j.chat_id = ?",
      [.number(number)]
    ) { $0.text(0).map(normalHandle) }
    let people = Set(members).sorted()
    let name = row.text(3).flatMap { $0.isEmpty ? nil : String($0.prefix(200)) }
    return Chat(
      row: number, id: id, isGroup: row.int(2) != Self.direct || people.count != 1,
      members: people, name: name, service: Self.service(row.text(4)))
  }
  func chat(_ line: StoreLine, id: String) throws -> Chat? {
    try line.first("SELECT \(Self.chatColumns) FROM chat c WHERE c.guid = ?", [.text(id)]) {
      try chat(line, $0)
    }
  }
  private func chat(_ line: StoreLine, row: Int) throws -> Chat? {
    try line.first("SELECT \(Self.chatColumns) FROM chat c WHERE c.ROWID = ?", [.number(row)]) {
      try chat(line, $0)
    }
  }

  /// A group name alone can be chosen by anybody. Count a sent message or an initial
  /// invitation from the owner. A rename, a reaction or a later change is not an invitation.
  func ownerWrote(_ line: StoreLine, in chat: Chat) throws -> Bool {
    let sent =
      try line.first(
        """
        SELECT 1 FROM chat_message_join j JOIN message m ON m.ROWID = j.message_id
        WHERE j.chat_id = ? AND m.is_from_me = 1 AND m.is_sent = 1 AND m.error = 0
          AND m.item_type = 0 AND m.associated_message_type = 0 LIMIT 1
        """, [.number(chat.row)]
      ) { _ in true } ?? false
    if sent { return true }
    guard try Self.columnNames(line, "message").contains("group_action_type") else { return false }
    return try line.first(
      """
      SELECT m.is_from_me, m.is_sent, ifnull(m.error,-1), m.item_type, ifnull(m.group_action_type,-1), ifnull(m.associated_message_type,-1)
      FROM chat_message_join j JOIN message m ON m.ROWID = j.message_id
      WHERE j.chat_id = ? ORDER BY j.message_date, m.ROWID LIMIT 1
      """, [.number(chat.row)]
    ) { row in
      row.int(0) == 1 && row.int(1) == 1 && row.int(2) == 0 && row.int(3) == 1
        && row.int(4) == 0 && row.int(5) == 0
    } ?? false
  }

  /// The chats, the newest first: all of them, the one that is named, or those with exactly these people.
  func chats(_ p: TextChatsParams) throws -> TextChats {
    let line = try open()
    let wanted = p.handles.map { Set($0.map(normalHandle)) }
    let mine = try own(line)
    var out: [TextChat] = []
    var nextRow = p.evidenceAfter.map { _ in 0 }
    try line.each(
      """
      SELECT \(Self.chatColumns), ifnull((SELECT max(j.message_date) FROM chat_message_join j
        WHERE j.chat_id = c.ROWID), 0) AS last
      FROM chat c WHERE (?1 = '' OR c.guid = ?1) AND (?2 < 0 OR c.ROWID > ?2)
      ORDER BY CASE WHEN ?2 >= 0 THEN c.ROWID END, last DESC, c.ROWID DESC
      """, [.text(p.chat ?? ""), .number(p.evidenceAfter ?? -1)]
    ) { row in
      guard let one = try chat(line, row), !one.members.isEmpty,
        wanted.map({ $0 == Set(one.members) }) ?? true
      else { return true }
      out.append(
        TextChat(
          chat: one.id, group: one.isGroup, members: one.members, name: one.name,
          service: .init(rawValue: one.service.rawValue), lastAt: Self.millis(row.int(5)),
          own: !one.isGroup && mine.isSuperset(of: one.members),
          ownerWrote: p.evidenceAfter != nil && one.isGroup ? try ownerWrote(line, in: one) : nil))
      if out.count == p.limit && p.evidenceAfter != nil { nextRow = one.row }
      return out.count < p.limit
    }
    return TextChats(chats: out, nextRow: nextRow)
  }

  // MARK: Texts

  private static let messageColumns = """
    m.ROWID, m.guid, m.text, m.attributedBody, m.date, m.is_from_me, m.service,
    m.associated_message_type, m.item_type, m.cache_has_attachments, m.is_audio_message,
    (SELECT h.id FROM handle h WHERE h.ROWID = m.handle_id)
    """
  private static let columns: Int32 = 12

  /// What a row says, or nil for one that is no text: a tapback, a new name of a group, or one that was taken back.
  private func text(_ line: StoreLine, _ row: StoreLine.Row, _ chat: Chat) throws -> TextMessage? {
    guard let id = row.text(1), !Self.reactions.contains(row.int(7)), row.int(8) == 0 else {
      return nil
    }
    let files = row.int(9) == 0 ? [] : try self.files(line, row.int(0), isVoice: row.int(10) != 0)
    let words = Self.words(row)
    if words == nil, row.isNull(3), files.isEmpty { return nil }
    let said = words ?? (files.isEmpty && !row.isNull(3) ? Self.unreadable : "")
    guard !said.isEmpty || !files.isEmpty else { return nil }
    let sender = row.int(5) != 0 ? "owner" : normalHandle(row.text(11) ?? "")
    return TextMessage(
      id: id, chat: chat.id, group: chat.isGroup, members: chat.members, sender: sender,
      text: String(said.prefix(Self.mostChars)), at: Self.millis(row.int(4)),
      service: Self.service(row.text(6)), notRead: files)
  }
  /// Tapbacks and stickers, given and taken back.
  private static let reactions = 1000..<4000

  /// The column first, and else the archive beside it. Nil when neither can be read.
  private static func words(_ row: StoreLine.Row) -> String? {
    let plain = row.text(2).flatMap { $0.isEmpty ? nil : $0 }
    guard let said = plain ?? row.data(3).flatMap(StyledText.words) else { return nil }
    // It stands where a file is in the text.
    return said.replacing("\u{FFFC}", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// Listed, and never opened (R-122).
  private func files(_ line: StoreLine, _ message: Int, isVoice: Bool) throws -> [NotRead] {
    try line.all(
      """
      SELECT a.transfer_name, a.mime_type, a.total_bytes FROM message_attachment_join j
      JOIN attachment a ON a.ROWID = j.attachment_id WHERE j.message_id = ? LIMIT 20
      """, [.number(message)]
    ) { row in
      let name = row.text(0)
      // The preview of a link, which came with it.
      if name?.hasSuffix(".pluginPayloadAttachment") == true { return nil }
      let type = row.text(1) ?? ""
      let kind: NotRead.Kind =
        isVoice
        ? .voiceNote
        : type.hasPrefix("image/") ? .image : type.hasPrefix("video/") ? .video : .file
      let size = row.int(2)
      return NotRead(
        kind: kind, name: name.map { String($0.prefix(200)) }, size: size > 0 ? size : nil)
    }
  }

  /// The newest texts, through the index of their dates. `each` says whether to go on.
  private func newest(
    _ line: StoreLine, chat: Chat? = nil, after: Millis? = nil, before: Millis? = nil,
    _ each: (TextMessage) -> Bool
  ) throws {
    var chats: [Int: Chat] = [:]
    try line.each(
      """
      SELECT \(Self.messageColumns), j.chat_id FROM chat_message_join j
      CROSS JOIN message m ON m.ROWID = j.message_id
      WHERE (?1 = 0 OR j.chat_id = ?1) AND j.message_date > ?2 AND j.message_date < ?3
      ORDER BY j.message_date DESC, j.message_id DESC
      """,
      [
        .number(chat?.row ?? 0), .number(after.map(Self.stamp) ?? -1),
        .number(before.map(Self.stamp) ?? Int.max),
      ]
    ) { row in
      let number = row.int(Self.columns)
      guard let place = try chat ?? chats[number] ?? self.chat(line, row: number) else {
        return true
      }
      chats[number] = place
      guard let one = try text(line, row, place) else { return true }
      return each(one)
    }
  }

  /// Every word has to be in the text, however it is written. The newest first.
  func search(_ p: TextSearchParams) throws -> TextMessages {
    let words = p.text.split(whereSeparator: \.isWhitespace).map { Self.folded(String($0)) }
    guard !words.isEmpty else {
      throw HelperFailure(.invalidArgument, "there is nothing to look for")
    }
    let line = try open()
    var place: Chat?
    if let id = p.chat {
      place = try chat(line, id: id)
      if place == nil { throw Self.noChat }
    }
    let until = ContinuousClock.now + Self.patience
    var (out, room, back) = ([TextMessage](), Room(), Millis?.none)
    try newest(line, chat: place, after: p.after, before: p.before) { one in
      guard ContinuousClock.now < until else {
        back = one.at
        return false
      }
      let said = Self.folded(one.text)
      guard one.text != Self.unreadable, words.allSatisfy(said.contains) else { return true }
      guard room.takes(one) else {
        back = one.at
        return false
      }
      out.append(one)
      return out.count < p.limit
    }
    return TextMessages(messages: out, lookedBackTo: back)
  }
  static let noChat = HelperFailure(.notFound, "there is no such chat in Messages")

  /// The newest of a chat, the oldest of them first.
  func history(_ p: TextHistoryParams) throws -> TextMessages {
    let line = try open()
    guard let place = try chat(line, id: p.chat) else { throw Self.noChat }
    var (out, room) = ([TextMessage](), Room())
    try newest(line, chat: place, before: p.before) { one in
      guard room.takes(one) else { return false }
      out.append(one)
      return out.count < p.limit
    }
    return TextMessages(messages: out.reversed(), lookedBackTo: nil)
  }

  /// So much fits into one answer.
  private struct Room {
    private var left = TextStore.mostBytes
    private var isFirst = true
    mutating func takes(_ m: TextMessage) -> Bool {
      left -= m.text.utf8.count + m.members.reduce(400) { $0 + $1.utf8.count }
      defer { isFirst = false }
      return left >= 0 || isFirst
    }
  }

  // MARK: What is new

  /// A place in the store: the file, the last row that was seen, and which text that was.
  private struct Cursor: Equatable {
    var file: UInt64
    var row: Int
    var text: String

    init(file: UInt64, row: Int, text: String) {
      (self.file, self.row, self.text) = (file, row, text)
    }
    init?(_ written: String) {
      let parts = written.split(separator: " ", maxSplits: 3, omittingEmptySubsequences: false)
      guard parts.count == 4, parts[0] == "1", let file = UInt64(parts[1]), let row = Int(parts[2])
      else { return nil }
      self.init(file: file, row: row, text: String(parts[3]))
    }
    var written: String { "1 \(file) \(row) \(text)" }
  }

  /// Without a cursor: where the store is now, and no text. `reset`: the store is another one than the cursor is of, so the
  /// place is now, and texts may have been missed.
  func newSince(_ p: TextNewParams) throws -> TextNewResult {
    let line = try open()
    let now = try end(line)
    guard let given = p.cursor.value else {
      return .init(items: [], cursor: now.written, reset: false)
    }
    guard let from = Cursor(given), from.file == now.file, try isSame(line, from) else {
      return .init(items: [], cursor: now.written, reset: true)
    }
    var (items, room, last) = ([TextMessage](), Room(), from)
    let settled = clock.millis() - Self.settling
    var chats: [Int: Chat] = [:]
    try line.each(
      """
      SELECT \(Self.messageColumns), ifnull((SELECT j.chat_id FROM chat_message_join j
        WHERE j.message_id = m.ROWID LIMIT 1), 0)
      FROM message m WHERE m.ROWID > ? ORDER BY m.ROWID
      """, [.number(from.row)]
    ) { row in
      let number = row.int(Self.columns)
      // Messages writes the text and then its chat. The next look finds both.
      if number == 0, Self.millis(row.int(4)) > settled { return false }
      let place = number == 0 ? nil : try chats[number] ?? chat(line, row: number)
      if let place {
        chats[number] = place
        if let one = try text(line, row, place) {
          guard items.count < p.limit, room.takes(one) else { return false }
          items.append(one)
        }
      }
      last = Cursor(file: from.file, row: row.int(0), text: row.text(1) ?? "")
      return true
    }
    return .init(items: items, cursor: last.written, reset: false)
  }
  private func end(_ line: StoreLine) throws -> Cursor {
    let last = try line.first("SELECT ROWID, guid FROM message ORDER BY ROWID DESC LIMIT 1") {
      ($0.int(0), $0.text(1) ?? "")
    }
    return Cursor(file: try file(), row: last?.0 ?? 0, text: last?.1 ?? "")
  }
  /// The text of that row may be deleted by now, which says nothing. Another text in its place says that all of them are
  /// others.
  private func isSame(_ line: StoreLine, _ c: Cursor) throws -> Bool {
    let there = try line.first("SELECT guid FROM message WHERE ROWID = ?", [.number(c.row)]) {
      $0.text(0)
    }
    return there == nil || there == c.text
  }
  private func file() throws -> UInt64 {
    var facts = stat()
    guard stat(path, &facts) == 0 else { throw Self.noStore }
    return UInt64(facts.st_ino)
  }

  // MARK: For the sender

  struct Outgoing {
    var id: String
    var service: TextMessage.Service
    /// Messages could not send it.
    var hasError: Bool
    var isSent: Bool
    var hasLeft: Bool { isSent && !hasError }
  }
  func newestRow() throws -> Int { try end(open()).row }

  /// The owner's own texts of this chat whose words have this digest, written after that row. The oldest first.
  func outgoing(after row: Int, chat id: String, words digest: String) throws -> [Outgoing] {
    let line = try open()
    guard let place = try chat(line, id: id) else { throw Self.noChat }
    return try line.all(
      """
      SELECT \(Self.outgoingColumns) FROM message m
      JOIN chat_message_join j ON j.message_id = m.ROWID AND j.chat_id = ?2
      WHERE m.ROWID > ?1 AND m.is_from_me = 1 AND m.item_type = 0 AND m.associated_message_type = 0
      ORDER BY m.ROWID
      """, [.number(row), .number(place.row)]
    ) { row in
      guard let words = Self.words(row), Self.digest(words) == digest else { return nil }
      return Self.made(row)
    }
  }
  /// The owner's own text that Messages calls so.
  func outgoing(id: String) throws -> Outgoing? {
    try open().first(
      "SELECT \(Self.outgoingColumns) FROM message m WHERE m.guid = ? AND m.is_from_me = 1",
      [.text(id)], Self.made)
  }
  private static let outgoingColumns = "\(messageColumns), m.error, m.is_sent"
  private static func made(_ row: StoreLine.Row) -> Outgoing? {
    row.text(1).map {
      Outgoing(
        id: $0, service: service(row.text(6)),
        hasError: row.int(columns) != 0, isSent: row.int(columns + 1) != 0)
    }
  }
  /// The chat that the owner has with their own number or address, the newest of them.
  func ownChat() throws -> String? {
    try chats(.init(handles: nil, chat: nil, limit: 2000)).chats.first { $0.own }?.chat
  }

  // MARK: Forms

  /// Messages may write the same letters in another way, and takes the blanks at both ends.
  static func compared(_ s: String) -> String {
    s.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
  }
  static func digest(_ s: String) -> String { sha256Hex(compared(s)) }
  private static func folded(_ s: String) -> String {
    s.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
      .replacing("\u{2019}", with: "'")
  }
  private static func service(_ name: String?) -> TextMessage.Service {
    switch name?.lowercased() {
    case "imessage": .imessage
    case "sms": .sms
    case "rcs": .rcs
    default: .other
    }
  }
  /// The store counts from the year 2001, in billionths of a second, and very old rows in seconds.
  private static let begin = 978_307_200_000
  static func millis(_ stamp: Int) -> Millis {
    guard stamp > 0 else { return 0 }
    return begin + (stamp > 100_000_000_000 ? stamp / 1_000_000 : stamp * 1000)
  }
  static func stamp(_ millis: Millis) -> Int {
    let since = max(0, millis - begin)
    return since > Int.max / 1_000_000 ? Int.max : since * 1_000_000
  }
}

/// One way to write a number or an address, the same as in the daemon (`apple-messages/members.ts`).
func normalHandle(_ raw: String) -> String {
  let given = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    .precomposedStringWithCanonicalMapping
  if given.contains("@") { return given.lowercased() }
  let scalars = given.unicodeScalars
  let isDialled = { (c: Unicode.Scalar) in c == "+" || ("0"..."9").contains(c) }
  let isBetween = { (c: Unicode.Scalar) in " ()./-\u{A0}".unicodeScalars.contains(c) }
  guard scalars.allSatisfy({ isDialled($0) || isBetween($0) }) else { return given }
  return String(String.UnicodeScalarView(scalars.filter(isDialled)))
}

/// Who is in a chat, in one value: the same people give the same one, in whatever order and form they are written.
func membersDigest(_ members: [String]) -> String {
  let all = Set(members.map(normalHandle)).sorted {
    Array($0.utf8).lexicographicallyPrecedes(Array($1.utf8))
  }
  return sha256Hex(all.joined(separator: "\n"))
}
