import Foundation
import HelperTestSupport
import SQLite3
import Synchronization
import XinuProtocol
import XinuSigning

@testable import HelperCore

/// An invented store of Messages in a folder of its own. No test opens the one of the Mac.
final class InventedTexts: @unchecked Sendable {
  let folder: URL
  var path: String { folder.appending(path: "chat.db").path(percentEncoded: false) }
  private var db: OpaquePointer?
  private var rows = 0

  static let tables = """
    CREATE TABLE message (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT, text TEXT,
      attributedBody BLOB, handle_id INTEGER DEFAULT 0, service TEXT, date INTEGER,
      is_from_me INTEGER DEFAULT 0, error INTEGER DEFAULT 0, is_sent INTEGER DEFAULT 0,
      item_type INTEGER DEFAULT 0, associated_message_type INTEGER DEFAULT 0,
      cache_has_attachments INTEGER DEFAULT 0, is_audio_message INTEGER DEFAULT 0,
      destination_caller_id TEXT);
    CREATE TABLE chat (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT, style INTEGER,
      display_name TEXT, service_name TEXT, account_login TEXT);
    CREATE TABLE handle (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT, service TEXT);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER);
    CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
    CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, transfer_name TEXT,
      mime_type TEXT, total_bytes INTEGER);
    CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
    """

  init(tables: String = InventedTexts.tables) throws {
    folder = URL.forTests.appending(path: "texts-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    sqlite3_open(path, &db)
    run("PRAGMA journal_mode=WAL; \(tables)")
  }
  deinit {
    sqlite3_close_v2(db)
    try? FileManager.default.removeItem(at: folder)
  }
  func run(_ question: String) {
    var wrong: UnsafeMutablePointer<CChar>?
    guard sqlite3_exec(db, question, nil, nil, &wrong) == SQLITE_OK else {
      fatalError("\(wrong.map { String(cString: $0) } ?? "") in \(question)")
    }
  }
  private func number(_ question: String) -> Int {
    var (statement, out) = (OpaquePointer?.none, 0)
    sqlite3_prepare_v2(db, question, -1, &statement, nil)
    if sqlite3_step(statement) == SQLITE_ROW { out = Int(sqlite3_column_int64(statement, 0)) }
    sqlite3_finalize(statement)
    return out
  }
  private func quoted(_ s: String) -> String { "'\(s.replacing("'", with: "''"))'" }

  func chat(
    _ id: String, _ members: [String], group: Bool = false, login: String = "E:me@home.example"
  ) {
    run(
      """
      INSERT INTO chat (guid, style, service_name, account_login)
      VALUES (\(quoted(id)), \(group ? 43 : 45), 'iMessage', \(quoted(login)))
      """)
    for member in members { join(id, member) }
  }
  func join(_ chat: String, _ member: String) {
    run("INSERT INTO handle (id, service) VALUES (\(quoted(member)), 'iMessage')")
    run(
      """
      INSERT INTO chat_handle_join SELECT c.ROWID, (SELECT max(ROWID) FROM handle)
      FROM chat c WHERE c.guid = \(quoted(chat))
      """)
  }

  struct Extra {
    var archive: Data?
    var tapback = 0
    var error = 0
    var isSent = 1
    var isVoice = false
    var file: (name: String, type: String, size: Int)?
    var isJoined = true
  }
  /// `from`: nil for the owner.
  @discardableResult func text(
    _ words: String?, in chat: String, from: String? = nil, at: Millis, _ extra: Extra = Extra()
  ) -> String {
    rows += 1
    let id = "MSG-\(rows)"
    let archive = extra.archive.map { "x'" + $0.map { String(format: "%02x", $0) }.joined() + "'" }
    let sender = from.map { "ifnull((SELECT max(ROWID) FROM handle WHERE id = \(quoted($0))), 0)" }
    run(
      """
      INSERT INTO message (guid, text, attributedBody, handle_id, service, date, is_from_me, error,
        is_sent, associated_message_type, cache_has_attachments, is_audio_message)
      VALUES ('\(id)', \(words.map(quoted) ?? "NULL"), \(archive ?? "NULL"), \(sender ?? "0"),
        'iMessage', \(TextStore.stamp(at)), \(from == nil ? 1 : 0), \(extra.error), \(extra.isSent),
        \(extra.tapback), \(extra.file == nil ? 0 : 1), \(extra.isVoice ? 1 : 0))
      """)
    if extra.isJoined { place(id, in: chat, at: at) }
    if let file = extra.file {
      run(
        """
        INSERT INTO attachment (transfer_name, mime_type, total_bytes)
        VALUES (\(quoted(file.name)), \(quoted(file.type)), \(file.size));
        INSERT INTO message_attachment_join
        SELECT (SELECT max(ROWID) FROM message), (SELECT max(ROWID) FROM attachment);
        """)
    }
    return id
  }
  /// Messages goes on with the newest text later.
  func ends(sent: Bool) {
    let values = sent ? "is_sent = 1, error = 0" : "is_sent = 0, error = 22"
    run("UPDATE message SET \(values) WHERE ROWID = (SELECT max(ROWID) FROM message)")
  }
  /// The sender writes it anew, in the same row.
  func edit(_ id: String, _ words: String) {
    let archive = Self.archive(words).map { String(format: "%02x", $0) }.joined()
    run(
      "UPDATE message SET text = NULL, attributedBody = x'\(archive)' WHERE guid = \(quoted(id))")
  }
  func place(_ id: String, in chat: String, at: Millis) {
    run(
      """
      INSERT INTO chat_message_join SELECT c.ROWID, m.ROWID, \(TextStore.stamp(at))
      FROM chat c, message m WHERE c.guid = \(quoted(chat)) AND m.guid = \(quoted(id))
      """)
  }
  var count: Int { number("SELECT count(*) FROM message") }

  /// The bytes that Messages writes beside a text, as far as the string in them.
  static func archive(_ words: String) -> Data {
    let said = Array(words.utf8)
    let size: [UInt8] =
      said.count < 0x80
      ? [UInt8(said.count)] : [0x81, UInt8(said.count & 0xFF), UInt8(said.count >> 8)]
    var out: [UInt8] =
      [0x04, 0x0B] + Array("streamtyped".utf8) + [0x81, 0xE8, 0x03, 0x84, 0x01, 0x40]
    out += [0x84, 0x84, 0x84, 0x12] + Array("NSAttributedString".utf8) + [0x00, 0x84, 0x84, 0x08]
    out += Array("NSObject".utf8) + [0x00, 0x85, 0x92, 0x84, 0x84, 0x84, 0x08]
    out += Array("NSString".utf8) + [0x01, 0x94, 0x84, 0x01, 0x2B] + size + said + [0x86, 0x84]
    return Data(out)
  }
}

/// Messages as a test wants it. What it is told is written into the invented store, as the real one does.
final class InventedMessages: MessagesApp {
  enum Way: Sendable {
    case sends, staysUnsent, failsOnTheWay, saysNothing
    case refuses(MessagesFault)
  }
  let way = Mutex(Way.sends)
  let allowed = Mutex(true)
  let taken = Mutex<[(text: String, chat: String)]>([])
  /// Runs before it takes one.
  let before = Mutex<@Sendable () -> Void>({})
  private let texts: InventedTexts
  private let clock: TestClock

  init(_ texts: InventedTexts, _ clock: TestClock) { (self.texts, self.clock) = (texts, clock) }

  func mayBeTold(asks: Bool) async -> Bool { allowed.withLock { $0 } }
  func send(_ text: String, to chat: String) async throws(MessagesFault) {
    before.withLock { $0 }()
    let way = way.withLock { $0 }
    if case .refuses(let fault) = way { throw fault }
    taken.withLock { $0.append((text, chat)) }
    switch way {
    case .sends: texts.text(text, in: chat, at: clock.millis())
    case .staysUnsent: texts.text(text, in: chat, at: clock.millis(), .init(isSent: 0))
    case .failsOnTheWay:
      texts.text(text, in: chat, at: clock.millis(), .init(error: 22, isSent: 0))
    default: break
    }
  }
}

let sam = "+12125550101"
let kim = "+12125550102"
let ownNumber = "+12125550109"
let samChat = "any;-;\(sam)"
let ownChat = "any;-;\(ownNumber)"

/// Xinu Host with the invented store, the switch of the texts on, and a phone that signs.
struct TextWorld {
  let texts: InventedTexts
  let app: InventedMessages
  let host: TestHost
  let store: TextStore
  let proof: TextProof
  let desk: TextDesk
  let switches: Switches
  let phone = TestDevice("0")

  init(isOn: Bool = true, tables: String = InventedTexts.tables) throws {
    texts = try InventedTexts(tables: tables)
    host = try TestHost()
    try host.add(phone)
    app = InventedMessages(texts, host.clock)
    store = TextStore(path: texts.path, clock: host.clock)
    proof = TextProof(state: host.state, store: store, app: app, mac: host.mac)
    desk = TextDesk(state: host.state, store: store, proof: proof, mac: host.mac)
    switches = Switches(
      state: host.state, permissions: host.permissions, prompts: host.prompts, texts: proof)
    try host.state.change {
      $0.switches = ["apple.messages"]
      if isOn {
        $0.switches.insert(Switches.texting)
        $0.textsProvenOn = "test"
      }
    }
  }
  var now: Millis { host.clock.millis() }

  func target(_ chat: String, _ people: [String]) -> JSONObject {
    [
      "channel": .string("text"), "account": .string("acc_1"), "chat": .string(chat),
      "participants": .array(people.map { .string($0) }),
      "membersDigest": .string(membersDigest(people)), "attachments": .array([]),
    ]
  }
  /// What the daemon hands over once the owner has signed.
  func signed(
    _ text: String, action: String = "act_1", to target: JSONObject? = nil,
    kind: SignedAuthority.Kind = .approval, sending: String? = nil
  ) throws -> SignedParams {
    let content = ActionContent(
      tool: "draft_message", operation: "send", bot: "primary", space: "home", machine: "host",
      binding: 1, target: target ?? self.target(samChat, [sam]),
      payloadSha256: sha256Hex(Data(text.utf8)))
    let body = ApprovalBody(
      actionId: action, digest: try actionDigest(content), decision: .once,
      expiresAt: now + 60_000, epoch: 7, policyVersion: 1, deviceId: phone.id,
      nonce: UUID().uuidString)
    let written = try canonicalJson(body)
    return SignedParams(
      content: content, payload: Data((sending ?? text).utf8).base64EncodedString(),
      authority: SignedAuthority(
        kind: kind, body: written, keyId: phone.approveId,
        signature: try signature(written, phone.approve)))
  }
  func send(_ p: SignedParams) async throws -> Receipt {
    try fromJSON(Receipt.self, await desk.handle(.appleMessagesSend, jsonValue(p)))
  }
  func became(_ action: String, in chat: String = samChat) async throws -> TextSent {
    let asked = try jsonValue(TextSentParams(actionId: action, chat: chat))
    return try fromJSON(TextSent.self, await desk.handle(.appleMessagesSent, asked))
  }
  func state() async throws -> TextState {
    try fromJSON(TextState.self, await desk.handle(.appleMessagesState, .object([:])))
  }
}
