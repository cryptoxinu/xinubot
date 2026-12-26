import CoreServices
import Foundation
import UniformTypeIdentifiers
import XinuProtocol

/// Asks the index of the system, Spotlight, for the files of one folder. It opens none of them and keeps nothing. The daemon
/// says which of them a bot may hear of.
public struct FileSearch: Sendable {
  /// What the index tells of one file. `type` is the system's own name of it.
  public struct Row: Sendable, Equatable {
    public var path: String
    public var type: String
    public var from: String?
    public init(path: String, type: String, from: String? = nil) {
      self.path = path
      self.type = type
      self.from = from
    }
  }
  public struct Gathered: Sendable {
    public var rows: [Row]
    /// There are more than were asked for.
    public var isCut: Bool
    /// The time was over before the index had said all.
    public var isLate: Bool
    public init(rows: [Row], isCut: Bool = false, isLate: Bool = false) {
      self.rows = rows
      self.isCut = isCut
      self.isLate = isLate
    }
  }
  /// One question for a folder: at most so many answers, the newest first, and not longer than until then.
  public typealias Index =
    @Sendable (
      _ question: String, _ folder: String, _ most: Int, _ until: ContinuousClock.Instant
    ) throws -> Gathered

  let ask: Index
  public init(ask: @escaping Index = Self.askSpotlight) { self.ask = ask }

  /// The index answers when it likes, so it gets a thread of its own.
  func answer(_ p: FileFindParams) async throws -> FileFindResult {
    try await withCheckedThrowingContinuation { done in
      DispatchQueue.global().async { done.resume(with: Result { try find(p) }) }
    }
  }

  func find(_ p: FileFindParams) throws -> FileFindResult {
    let folder = try OwnerFiles.absolute(p.path)
    var facts = stat()
    guard lstat(folder, &facts) == 0, facts.st_mode & S_IFMT == S_IFDIR else {
      throw HelperFailure(.notFound, "there is no such folder")
    }
    let until = ContinuousClock.now + .milliseconds(p.timeoutMs)
    let questions = try Questions(p)
    var (rows, seen): ([Row], Set<String>) = ([], [])
    var (isCut, isLate) = (false, false)
    // Those with the name first, so that no number of files which only speak of it takes their place.
    for question in [questions.named, questions.whole].compactMap(\.self) {
      let got = try ask(question, folder, p.limit, until)
      isCut = isCut || got.isCut
      isLate = isLate || got.isLate
      for row in got.rows where Self.isBelow(row.path, folder) && seen.insert(row.path).inserted {
        rows.append(row)
      }
    }
    var isCovered = !rows.isEmpty
    if !isCovered, !isLate {
      let any = try ask(Questions.anything, folder, 1, until)
      isLate = any.isLate
      isCovered = !any.rows.isEmpty
    }
    if isLate, rows.isEmpty {
      throw HelperFailure(.timeout, "the index of this Mac did not answer in time")
    }
    let shown = rows.prefix(p.limit)
    var textless: Set<String> = []
    if shown.contains(where: { Self.mayBeScan($0.type) }) {
      textless = Set(try ask(questions.textless, folder, p.limit, until).rows.map(\.path))
    }
    return FileFindResult(
      hits: shown.map { row in
        FileFound(
          path: row.path, type: Self.mediaType(row.type),
          textless: textless.contains(row.path) ? true : nil, from: row.from)
      },
      covered: isCovered, truncated: isCut || isLate || rows.count > p.limit)
  }

  private static func isBelow(_ path: String, _ folder: String) -> Bool {
    path.hasPrefix(folder == "/" ? "/" : "\(folder)/")
  }
  private static func mayBeScan(_ type: String) -> Bool {
    guard let type = UTType(type) else { return false }
    return type.conforms(to: .pdf) || type.conforms(to: .image)
  }
  static func mediaType(_ type: String) -> String { UTType(type)?.preferredMIMEType ?? type }

  /// A mail program notes the sender on a file that it saved, and a browser the page. Of a page only its site is told: the
  /// rest of an address can hold a key.
  static func sender(whereFroms: [String], authors: [String]) -> String? {
    for text in whereFroms {
      let small = text.lowercased()
      if small.hasPrefix("http://") || small.hasPrefix("https://") {
        if let site = URL(string: text)?.host(), !site.isEmpty { return String(site.prefix(255)) }
      } else if text.contains("@"), !small.hasPrefix("message:"), !small.hasPrefix("data:") {
        return String(text.prefix(255))
      }
    }
    let names = authors.filter { !$0.isEmpty }.joined(separator: ", ")
    return names.isEmpty ? nil : String(names.prefix(255))
  }

  // MARK: The language of the index

  struct Questions {
    /// Files whose name holds every word. Nil when only a person was asked for.
    let named: String?
    /// Files that hold every word, in the name or in the text.
    let whole: String
    /// Those of `whole` that may be scans.
    let textless: String

    static let anything = #"kMDItemContentTypeTree == "public.item""#

    init(_ p: FileFindParams) throws {
      let words = try p.words.map(Self.plain)
      let who = try p.who.map(Self.plain)
      guard !words.isEmpty || who != nil else {
        throw HelperFailure(.invalidArgument, "there is nothing to look for")
      }
      var narrow = [#"kMDItemContentTypeTree == "public.data""#]
      if p.from != nil || p.until != nil {
        let either = ["kMDItemFSContentChangeDate", "kMDItemFSCreationDate"].map { date in
          Self.every(
            [
              p.from.map { "\(date) >= \(Self.moment($0))" },
              p.until.map { "\(date) <= \(Self.moment($0))" },
            ].compactMap(\.self))
        }
        narrow.append(Self.oneOf(either))
      }
      if let who {
        narrow.append(
          Self.oneOf(["kMDItemWhereFroms", "kMDItemAuthors"].map { "\($0) == \"*\(who)*\"cd" }))
      }
      named = words.isEmpty ? nil : Self.every(words.map(Self.inName) + narrow)
      whole = Self.every(
        words.map { word in
          Self.oneOf([
            Self.inName(word), "kMDItemTitle == \"*\(word)*\"cd",
            "kMDItemTextContent == \"\(word)*\"cdw",
          ])
        } + narrow)
      let scans = [
        #"(kMDItemContentTypeTree == "com.adobe.pdf" || kMDItemContentTypeTree == "public.image")"#,
        #"kMDItemTextContent != "*""#,
      ]
      textless = Self.every([whole] + scans)
    }

    /// A short word is one of its own in a name, as in "tax" and not "syntax"; a longer one may be a part of another.
    private static func inName(_ word: String) -> String {
      word.count < 4 ? "kMDItemFSName == \"\(word)*\"cdw" : "kMDItemFSName == \"*\(word)*\"cd"
    }
    private static func every(_ parts: [String]) -> String {
      parts.map { "(\($0))" }.joined(separator: " && ")
    }
    private static func oneOf(_ parts: [String]) -> String {
      parts.map { "(\($0))" }.joined(separator: " || ")
    }
    private static func moment(_ millis: Millis) -> String {
      let date = Date(timeIntervalSince1970: Double(millis) / 1000)
      return "$time.iso(\(date.formatted(.iso8601)))"
    }

    private static let kept = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: " .@_-"))
    /// Quotes, stars and backslashes mean something in a question, so none of a word gets into it.
    static func plain(_ text: String) throws -> String {
      let scalars = text.unicodeScalars.filter { kept.contains($0) }
      let word = String(String.UnicodeScalarView(scalars)).trimmingCharacters(in: .whitespaces)
      guard word.contains(where: { $0.isLetter || $0.isNumber }) else {
        throw HelperFailure(.invalidArgument, "a word has no letter in it")
      }
      return word
    }
  }

  // MARK: Spotlight

  /// So many answers are gathered for each one that is asked for, since the newest are not the first to come.
  private static let gathered = 10
  /// `kMDQueryReverseSortOrderFlag`.
  private static let newestFirst: UInt32 = 1

  public static let askSpotlight: Index = { question, folder, most, until in
    let date = "kMDItemFSContentChangeDate"
    let sorting = [date] as CFArray
    guard let query = MDQueryCreate(kCFAllocatorDefault, question as CFString, nil, sorting) else {
      throw HelperFailure(.toolFailed, "the index of this Mac does not take the question")
    }
    _ = MDQuerySetSortOptionFlagsForAttribute(query, date as CFString, newestFirst)
    MDQuerySetSearchScope(query, [folder] as CFArray, 0)
    MDQuerySetMaxCount(query, most * gathered)
    guard MDQueryExecute(query, 0) else {
      throw HelperFailure(.toolFailed, "the index of this Mac does not answer")
    }
    // It answers through the loop of this thread, which has nothing else to do.
    while !MDQueryIsGatheringComplete(query), ContinuousClock.now < until {
      if CFRunLoopRunInMode(.defaultMode, 0.02, true) == .finished { usleep(5_000) }
    }
    let isLate = !MDQueryIsGatheringComplete(query)
    MDQueryStop(query)
    let count = MDQueryGetResultCount(query)
    let rows = (0..<min(count, most)).compactMap { n -> Row? in
      guard let found = MDQueryGetResultAtIndex(query, n) else { return nil }
      return row(Unmanaged<MDItem>.fromOpaque(found).takeUnretainedValue())
    }
    return Gathered(rows: rows, isCut: count > most, isLate: isLate)
  }

  private static func row(_ item: MDItem) -> Row? {
    func value(_ name: String) -> Any? { MDItemCopyAttribute(item, name as CFString) }
    guard let path = value("kMDItemPath") as? String else { return nil }
    return Row(
      path: path, type: value("kMDItemContentType") as? String ?? "public.data",
      from: sender(
        whereFroms: value("kMDItemWhereFroms") as? [String] ?? [],
        authors: value("kMDItemAuthors") as? [String] ?? []))
  }
}
