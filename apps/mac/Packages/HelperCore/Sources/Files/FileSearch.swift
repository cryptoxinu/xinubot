import CoreServices
import Foundation
import Synchronization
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

  /// Does something after so many milliseconds.
  typealias Later = @Sendable (_ millis: Int, _ work: @escaping @Sendable () -> Void) -> Void

  typealias Done = @Sendable (Result<FileFindResult, any Error>) -> Void

  struct Listed: Sendable {
    /// By their paths.
    var folders: [String] = []
    /// It holds more than were looked at, or the time was over.
    var isCut = false
  }
  /// The folders that lie in one.
  typealias Below = @Sendable (_ folder: String, _ until: ContinuousClock.Instant) -> Listed

  let ask: Index
  private let later: Later
  private let below: Below
  private let places = Places(free: FileSearch.most)
  public init(ask: @escaping Index = Self.askSpotlight) {
    self.init(
      ask: ask,
      later: { millis, work in
        Self.clock.asyncAfter(deadline: .now() + .milliseconds(millis), execute: work)
      })
  }
  /// A test says itself when the time is over.
  init(
    ask: @escaping Index, below: @escaping Below = Self.folders(in:until:), later: @escaping Later
  ) {
    (self.ask, self.below, self.later) = (ask, below, later)
  }

  /// So many searches are with the index at once.
  static let most = 4
  /// So long before its end a search asks no more, and reads what it has. A tenth of a short one.
  private static let reading = 300
  /// It has a thread of its own, so that no search that hangs holds it up.
  private static let clock = DispatchQueue(label: "file-search.clock", qos: .userInitiated)

  func answer(_ p: FileFindParams) async throws -> FileFindResult {
    try await withCheckedThrowingContinuation { waits in begin(p) { waits.resume(with: $0) } }
  }

  /// The calls of the system can take minutes, and none of them can be stopped. So the search has a thread, and `done` hears
  /// the answer once: when it is there, or when the time is over, with what was found until then.
  func begin(_ p: FileFindParams, done: @escaping Done) {
    let reading = min(Self.reading, p.timeoutMs / 10)
    let last = ContinuousClock.now + .milliseconds(p.timeoutMs - reading)
    let asking = Asking(done)
    let place = places.enter {
      let result = Result { try find(p, until: last) { asking.note($0) } }
      asking.end { _ in result }
    }
    later(p.timeoutMs) {
      places.leave(place)
      asking.end { rows in Result { try Self.cut(rows, p.limit) } }
    }
  }

  /// `told` hears of all that is found so far.
  func find(
    _ p: FileFindParams, until last: ContinuousClock.Instant? = nil,
    told: ([Row]) -> Void = { _ in }
  ) throws -> FileFindResult {
    let until = last ?? ContinuousClock.now + .milliseconds(p.timeoutMs)
    let folder = try OwnerFiles.absolute(p.path)
    var facts = stat()
    guard lstat(folder, &facts) == 0, facts.st_mode & S_IFMT == S_IFDIR else {
      throw HelperFailure(.notFound, "there is no such folder")
    }
    let questions = try Questions(p)
    var (rows, seen): ([Row], Set<String>) = ([], [])
    var (isCut, isLate) = (false, false)
    // Those with the name first, so that no number of files which only speak of it takes their place.
    for question in [questions.named, questions.whole].compactMap(\.self) {
      isLate = isLate || ContinuousClock.now >= until
      if isLate { break }
      let got = try ask(question, folder, p.limit, until)
      isCut = isCut || got.isCut
      isLate = isLate || got.isLate
      for row in got.rows where Self.isBelow(row.path, folder) && seen.insert(row.path).inserted {
        rows.append(row)
      }
      told(rows)
    }
    var isCovered = !rows.isEmpty
    if !isCovered, !isLate {
      let any = try ask(Questions.anything, folder, 1, until)
      isLate = any.isLate
      isCovered = !any.rows.isEmpty
    }
    if isLate { return try Self.cut(rows, p.limit) }
    let gaps = isCovered ? try self.gaps(in: folder, until) : Gaps()
    let shown = rows.prefix(p.limit)
    var textless: Set<String> = []
    if ContinuousClock.now < until, shown.contains(where: { Self.mayBeScan($0.type) }) {
      textless = Set(try ask(questions.textless, folder, p.limit, until).rows.map(\.path))
    }
    // Only where nothing was found it matters what the index cannot read.
    func has(_ question: String) throws -> Bool? {
      guard isCovered, rows.isEmpty, ContinuousClock.now < until else { return nil }
      return try ask(question, folder, 1, until).rows.isEmpty ? nil : true
    }
    return FileFindResult(
      hits: shown.map { Self.found($0, isTextless: textless.contains($0.path)) },
      covered: isCovered, truncated: isCut || gaps.isUnsure || rows.count > p.limit,
      uncovered: gaps.folders.isEmpty ? nil : gaps.folders,
      scans: try has(Questions.scans), archives: try has(Questions.archives))
  }

  /// What the index does not know of a folder that it does know.
  private struct Gaps {
    var folders: [String] = []
    /// There was no time to look at all of them, or there are too many.
    var isUnsure = false
  }
  /// So many folders are held against the index, and so many of those that it does not know are named.
  static let mostFolders = 2000
  static let mostGaps = 50
  /// So many things of one folder are looked at.
  static let mostThings = 20_000
  /// What programs keep for themselves. The daemon tells of nothing in there.
  private static let quiet: Set<String> = ["node_modules", "__pycache__"]

  /// The owner can keep a folder out of the index, and a volume in it can have none. No file of theirs is ever an answer, so
  /// the folders that are there are held against those that the index knows. Only their names are read.
  private func gaps(in folder: String, _ until: ContinuousClock.Instant) throws -> Gaps {
    guard ContinuousClock.now < until else { return Gaps(isUnsure: true) }
    let known = try ask(Questions.folders, folder, Self.mostFolders, until)
    guard !known.isLate else { return Gaps(isUnsure: true) }
    // Two texts are equal in Swift however their accents are written, as names on a disk are.
    let paths = Set(known.rows.map(\.path))
    var gaps = Gaps()
    // The index has told of the newest folders alone when there are too many. It is asked by itself for each of the others.
    func isKnown(_ path: String) throws -> Bool {
      if paths.contains(path) { return true }
      guard known.isCut else { return false }
      let any = try ask(Questions.anything, path, 1, until)
      if any.isLate { gaps.isUnsure = true }
      return any.isLate || !any.rows.isEmpty
    }
    var line = [folder]
    var next = 0
    while next < line.count {
      guard ContinuousClock.now < until, next < Self.mostFolders else {
        gaps.isUnsure = true
        break
      }
      let listed = below(line[next], until)
      gaps.isUnsure = gaps.isUnsure || listed.isCut
      for path in listed.folders {
        guard ContinuousClock.now < until else {
          gaps.isUnsure = true
          break
        }
        if try isKnown(path) {
          // More than are looked at need no place in the line.
          if line.count <= Self.mostFolders { line.append(path) } else { gaps.isUnsure = true }
        } else if gaps.folders.count < Self.mostGaps {
          gaps.folders.append(path)
        } else {
          gaps.isUnsure = true
        }
      }
      next += 1
    }
    return gaps
  }
  /// The folders that lie in this one: no link, no package, nothing hidden. None when the system keeps it from us. Its things
  /// are read one after the other, so a wide folder takes no more room than a small one.
  @Sendable static func folders(in folder: String, until: ContinuousClock.Instant) -> Listed {
    let keys: [URLResourceKey] = [.isDirectoryKey, .isSymbolicLinkKey, .isPackageKey]
    let all = FileManager.default.enumerator(
      at: URL(filePath: folder, directoryHint: .isDirectory), includingPropertiesForKeys: keys,
      options: [.skipsHiddenFiles, .skipsSubdirectoryDescendants])
    var listed = Listed()
    var seen = 0
    var isOver = all == nil
    while !isOver {
      autoreleasepool {
        guard let url = all?.nextObject() as? URL else {
          isOver = true
          return
        }
        seen += 1
        guard seen <= mostThings, ContinuousClock.now < until else {
          (listed.isCut, isOver) = (true, true)
          return
        }
        let name = url.lastPathComponent
        guard !quiet.contains(name), let facts = try? url.resourceValues(forKeys: Set(keys)),
          facts.isDirectory == true, facts.isSymbolicLink != true, facts.isPackage != true
        else { return }
        listed.folders.append(folder == "/" ? "/\(name)" : "\(folder)/\(name)")
      }
    }
    return listed
  }

  /// The answer of a search whose time was over before the index had said all. That it found nothing yet is no answer.
  private static func cut(_ rows: [Row], _ limit: Int) throws -> FileFindResult {
    guard !rows.isEmpty else {
      throw HelperFailure(.timeout, "the index of this Mac did not answer in time")
    }
    return FileFindResult(
      hits: rows.prefix(limit).map { found($0) }, covered: true, truncated: true)
  }
  private static func found(_ row: Row, isTextless: Bool = false) -> FileFound {
    FileFound(
      path: row.path, type: mediaType(row.type), textless: isTextless ? true : nil, from: row.from)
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

  // MARK: Searches under way

  /// One search, with what it has found so far. It is answered once: by itself, or by the end of its time.
  private final class Asking: Sendable {
    private struct State {
      var rows: [Row] = []
      var done: Done?
    }
    private let state: Mutex<State>
    init(_ done: @escaping Done) { state = Mutex(State(done: done)) }

    func note(_ rows: [Row]) { state.withLock { $0.rows = rows } }
    func end(_ result: ([Row]) -> Result<FileFindResult, any Error>) {
      let (done, rows) = state.withLock { now in
        defer { now.done = nil }
        return (now.done, now.rows)
      }
      done?(result(rows))
    }
  }

  /// The threads for searches. One that the system does not let go keeps its place, so no number of questions takes more
  /// threads than there are places. The next ones stand in line for as long as their time lasts.
  private final class Places: Sendable {
    typealias Work = @Sendable () -> Void
    private struct State {
      var free: Int
      var line: [(number: Int, work: Work)] = []
      var last = 0
    }
    private let state: Mutex<State>
    init(free: Int) { state = Mutex(State(free: free)) }

    /// Gives the number by which one leaves the line.
    func enter(_ work: @escaping Work) -> Int {
      let (number, mayBegin) = state.withLock { now in
        now.last += 1
        now.line.append((now.last, work))
        let mayBegin = now.free > 0
        if mayBegin { now.free -= 1 }
        return (now.last, mayBegin)
      }
      if mayBegin {
        // A thread of the common pool would wait for whatever else is there.
        Thread.detachNewThread { while let work = self.next() { work() } }
      }
      return number
    }
    func leave(_ number: Int) {
      state.withLock { now in now.line.removeAll { $0.number == number } }
    }
    private func next() -> Work? {
      state.withLock { now in
        if now.line.isEmpty {
          now.free += 1
          return nil
        }
        return now.line.removeFirst().work
      }
    }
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
    static let folders = #"kMDItemContentTypeTree == "public.folder""#
    static let archives = #"kMDItemContentTypeTree == "public.archive""#
    /// Pages and pictures of which the index knows no text.
    static let scans = every([
      #"(kMDItemContentTypeTree == "com.adobe.pdf" || kMDItemContentTypeTree == "public.image")"#,
      #"kMDItemTextContent != "*""#,
    ])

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
      textless = Self.every([whole, Self.scans])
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
