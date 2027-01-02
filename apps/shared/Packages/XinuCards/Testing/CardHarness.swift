#if DEBUG
  import Look
  import SwiftUI
  import XinuCards
  import XinuPlatform
  import XinuSeal
  import XinuProtocol
  import XinuStore
  import XinuSync

  /// Tests one module or part on both platforms: every fixture in light and dark, at the usual and at the largest text
  /// size, in every state. A lane calls it from its own tests and changes nothing here.
  @MainActor
  public enum CardHarness {
    public struct Fixture: Sendable {
      public let name: String
      public let card: CardRecord
      /// The body cannot be read, so the fallback is what should show.
      public let isUnreadable: Bool

      public init(_ name: String, _ card: CardRecord, isUnreadable: Bool = false) {
        self.name = name
        self.card = card
        self.isUnreadable = isUnreadable
      }
    }

    public static let width: CGFloat = 390

    public static func run<M: CardModule>(_ module: M.Type, fixtures: [Fixture]) -> [String] {
      check(Catalog([.card(module)]), fixtures: fixtures, kind: M.kind)
    }

    public static func run<P: CardPart, M: CardModule>(
      _ part: P.Type, on module: M.Type, fixtures: [Fixture]
    ) -> [String] {
      check(Catalog([.card(module), .part(part)]), fixtures: fixtures, kind: P.kind)
    }

    /// Says what is wrong, one line each. Empty when all is well.
    public static func check(
      _ catalog: Catalog, fixtures: [Fixture], kind: CardKind
    ) -> [String] {
      var problems = catalog.problems.map { "\($0)" }
      let stage = Stage(host: HarnessHost(), catalog: catalog)
      for fixture in fixtures {
        if fixture.card.kind != kind.rawValue { problems.append("\(fixture.name): another kind") }
        if (catalog.load(fixture.card) == nil) != fixture.isUnreadable {
          problems.append("\(fixture.name): the body was read when it should not, or not read")
        }
        problems += actions(catalog, fixture)
        for look in Look.all { problems += draw(fixture, stage, look) }
      }
      return problems
    }

    private static func actions(_ catalog: Catalog, _ fixture: Fixture) -> [String] {
      var problems: [String] = []
      for state in CardState.known {
        var status = CardStatus(state: state)
        let drawn = catalog.actions(fixture.card, status)
        if Set(drawn.map(\.id)).count != drawn.count {
          problems.append("\(fixture.name): two actions with one id")
        }
        if drawn.contains(where: { String(localized: $0.title).isEmpty }) {
          problems.append("\(fixture.name): an action without a title")
        }
        if drawn.contains(where: { String(localized: $0.title) == "Not now" && !isLater($0) }) {
          problems.append("\(fixture.name): \"Not now\" does more than leave it for later")
        }
        if state != .open,
          drawn.contains(where: { state == .resolved ? !$0.afterAnswer : !$0.afterExpiry })
        {
          problems.append("\(fixture.name): an action on a card that is \(state.rawValue)")
        }
        status.outbox = .queued
        if !catalog.actions(fixture.card, status).isEmpty {
          problems.append("\(fixture.name): an action while an answer waits")
        }
      }
      return problems
    }

    /// "Not now" only ever means later (DESIGN, section 12). What ends something says so on its button.
    private static func isLater(_ action: CardAction) -> Bool {
      if case .sign = action.effect { return false }
      return !action.ends && action.style != .destructive && action.confirm == nil
    }

    struct Look {
      let scheme: ColorScheme
      let size: DynamicTypeSize
      let full: Bool

      static let all = [ColorScheme.light, .dark].flatMap { scheme in
        [DynamicTypeSize.large, .accessibility5].flatMap { size in
          [false, true].map { Look(scheme: scheme, size: size, full: $0) }
        }
      }

      var name: String { "\(scheme), \(size), \(full ? "detail" : "row")" }
    }

    private static func draw(_ fixture: Fixture, _ stage: Stage, _ look: Look) -> [String] {
      var view = CardFrame(
        card: fixture.card, status: CardStatus(state: fixture.card.state),
        bot: BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato),
        stage: stage, fullScreen: look.full)
      view.isBounded = false
      // The same space around it as on its own screen.
      let framed = view.padding(look.full ? Space.page : 0)
      guard let image = picture(framed, look) else {
        return ["\(fixture.name) (\(look.name)): no picture"]
      }
      var problems: [String] = []
      if CGFloat(image.width) > width + 1 {
        problems.append("\(fixture.name) (\(look.name)): \(image.width) wide")
      }
      if image.height < 20 || isOneColour(image) {
        problems.append("\(fixture.name) (\(look.name)): empty")
      }
      // Only the engine makes an approval, and its row points to the sheet with the app's own mark.
      if fixture.card.kind != CardKind.approval.rawValue, hasSealColour(image) {
        problems.append("\(fixture.name) (\(look.name)): uses the colour of the signing sheet")
      }
      return problems
    }

    static func picture(_ view: some View, _ look: Look) -> CGImage? {
      let renderer = ImageRenderer(
        content: view.background(Tint.canvas).environment(\.colorScheme, look.scheme)
          .dynamicTypeSize(look.size))
      renderer.proposedSize = ProposedViewSize(width: width, height: nil)
      renderer.scale = 1
      return renderer.whole
    }

    /// The canvas and nothing on it, however high. A row at the edge may be clear, so what is not opaque does not count.
    static func isOneColour(_ image: CGImage) -> Bool {
      guard let data = image.dataProvider?.data as Data? else { return true }
      return data.withUnsafeBytes { raw in
        var first: UInt32?
        for y in 0..<image.height {
          for x in 0..<image.width {
            let pixel = raw.loadUnaligned(
              fromByteOffset: y * image.bytesPerRow + x * 4, as: UInt32.self)
            guard pixel >> 24 == 255 else { continue }
            if let first, first != pixel { return false }
            first = pixel
          }
        }
        return true
      }
    }

    /// Bot text must not be able to look like the sheet, so its colour may not appear anywhere on a card.
    public static func hasSealColour(_ image: CGImage) -> Bool {
      let (width, height) = (image.width, image.height)
      var bytes = [UInt8](repeating: 0, count: width * height * 4)
      let drawn = bytes.withUnsafeMutableBytes { buffer in
        CGContext(
          data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
          bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ).map { $0.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height)) } != nil
      }
      guard drawn else { return false }
      // Plain loops over 32-bit words: a debug build runs this for some hundred pictures.
      let seals = [SealTint.light, SealTint.dark]
      let red = seals.map { Int32($0 >> 16 & 255) }
      let green = seals.map { Int32($0 >> 8 & 255) }
      let blue = seals.map { Int32($0 & 255) }
      var hits = 0
      bytes.withUnsafeBytes { raw in
        let pixels = raw.bindMemory(to: UInt32.self)
        var last: UInt32 = 0
        var lastHit = false
        var index = 0
        while index < pixels.count {
          let pixel = pixels[index]
          index += 1
          // Most neighbours are the same.
          if pixel != last {
            last = pixel
            let (r, g, b) = (
              Int32(pixel & 255), Int32(pixel >> 8 & 255), Int32(pixel >> 16 & 255)
            )
            lastHit =
              (abs(r - red[0]) < 10 && abs(g - green[0]) < 10 && abs(b - blue[0]) < 10)
              || (abs(r - red[1]) < 10 && abs(g - green[1]) < 10 && abs(b - blue[1]) < 10)
          }
          if lastHit { hits += 1 }
        }
      }
      return hits > 12
    }
  }

  /// An open app without a daemon: it remembers what was asked of it.
  @MainActor
  public final class HarnessHost: StageHost {
    public var link: LinkState = .live
    public var canApprove = true
    public var thisDevice: DeviceId?
    public var names: [DeviceId: String] = [:]
    public func name(of device: DeviceId) async -> String? { names[device] }
    public var fillsInMessages = true
    /// What was shown in Messages, and how the owner closes it.
    public private(set) var composed: [ComposeRequest] = []
    public var closes = ComposeResult.opened
    public func compose(_ request: ComposeRequest) async -> ComposeResult {
      composed.append(request)
      return closes
    }
    public private(set) var queued: [Mutation] = []
    public private(set) var sentNow: [Mutation] = []
    /// How often something was sent, taken or not.
    public private(set) var tries = 0
    public private(set) var reads = 0
    public private(set) var sentHome: [Mutation] = []
    public private(set) var sentAgain: [String] = []
    public private(set) var discarded: [String] = []
    public private(set) var browsed: [URL] = []
    public var blobs: [Sha256: Data] = [:]
    /// What the daemon answers, by the path.
    public var answers: [String: Data] = [:]
    public var failure: (any Error)?
    /// The newest revision of each. Those before it can be read by their number, as from the daemon.
    public var views: [ViewId: KitView] = [:] {
      didSet {
        for view in oldValue.values where views[view.id]?.rev != view.rev {
          older[view.id, default: [:]][view.rev] = view
        }
      }
    }
    private var older: [ViewId: [Int: KitView]] = [:]
    public var kept: [ViewId: ViewCopy] = [:]
    public var changed: ViewLastChange?
    /// The sources of its views that the daemon cannot read.
    public var unread: [String]?
    /// False: a device that missed the news of a change, and hears of it only when it reads.
    public var tellsOfRevisions = true
    /// The device has dropped its copy, as words went out of the view.
    public var dropped: Set<ViewId> = []
    /// What the daemon says to a tap, or why it takes none.
    public var answer = JSONValue.object([:])
    public var refusal: (any Error)?
    /// What happens at the daemon in the moment in which something arrives there.
    public var whenAsked: (@MainActor () -> Void)?
    /// What happens while the outbox is taking an answer.
    public var whenQueuing: (@MainActor () async -> Void)?
    /// What happens while an answer is on its way, by the path that was read.
    public var whenRead: (@MainActor (String) -> Void)?

    public var tasks: TaskList?
    public var notes: [Slug: TaskNote] = [:]
    public var histories: [RecordId: RecordHistoryAnswer] = [:]

    public init() {}

    public func tasks(of bot: Slug) async throws -> TaskList {
      guard let tasks, tasks.bot == bot else { throw TransportError.hostSilent }
      return tasks
    }

    public func task(_ name: Slug, of bot: Slug) async throws -> TaskNote {
      guard let note = notes[name], note.bot == bot else { throw TransportError.hostSilent }
      return note
    }

    public func history(of record: RecordId, after: Int?) async throws -> RecordHistoryAnswer {
      guard let history = histories[record] else { throw TransportError.hostSilent }
      whenRead?("/records/\(record)/history")
      return history
    }
    public var restored: RestoreView?
    public var lost: Int?
    /// So many answers about it are lost on the way.
    public var losesRestore = 0
    public func restore() async throws -> RestoreView? {
      if let failure { throw failure }
      if losesRestore > 0 {
        losesRestore -= 1
        throw TransportError.hostSilent
      }
      return restored
    }
    public func entriesLost(by restore: RestoreView) -> Int? { lost }
    public var unchecked: [ClientEntry] = []
    public func openLedger() async throws -> [ClientEntry] { unchecked }

    public func queue(_ mutation: Mutation) async throws {
      if let failure { throw failure }
      await whenQueuing?()
      queued.append(mutation)
    }

    public func waiting(_ mutation: Mutation) -> AsyncStream<OutboxItem?> {
      AsyncStream {
        $0.yield(nil)
        $0.finish()
      }
    }

    public func now(_ mutation: Mutation) async throws -> JSONValue {
      tries += 1
      if let failure { throw failure }
      whenAsked?()
      if let refusal { throw refusal }
      sentNow.append(mutation)
      return answer
    }

    /// Every path that was read, answered or not.
    public private(set) var asked: [String] = []
    public func read(_ path: String) async throws -> Data {
      asked.append(path)
      if let failure { throw failure }
      let data = answers[path]
      // The answer has left the daemon, and something happens before it is here.
      whenRead?(path)
      guard let data else { throw TransportError.hostSilent }
      return data
    }

    public func atHome(_ mutation: Mutation) async throws {
      if let failure { throw failure }
      sentHome.append(mutation)
    }

    public private(set) var opened: [HouseOpening] = []
    public func open(_ opening: HouseOpening, for card: CardId) async throws {
      if let failure { throw failure }
      opened.append(opening)
    }

    public func sendAgain(_ item: String) async throws { sentAgain.append(item) }
    public func discard(_ item: String) async throws { discarded.append(item) }

    public func blob(_ sha: Sha256) async throws -> Data {
      guard let data = blobs[sha] else { throw TransportError.hostSilent }
      return data
    }

    public func keptView(_ id: ViewId) async -> ViewCopy? { kept[id] }

    public func view(_ id: ViewId, rev: Int?, in thread: ThreadId) async throws -> ViewAnswer {
      reads += 1
      if let failure { throw failure }
      guard let newest = views[id] else { throw TransportError.hostSilent }
      guard let view = rev == nil || rev == newest.rev ? newest : rev.flatMap({ older[id]?[$0] })
      else {
        throw DaemonError.refused(ErrorBody(code: .notFound, message: "none", retryable: false))
      }
      return ViewAnswer(
        view: view, cardId: "crd_01JZ0000000000000000000001", changed: changed, unread: unread)
    }

    public func keep(state: JSONObject, of view: ViewId) async {
      kept[view] = kept[view].map { ViewCopy(view: $0.view, state: state) }
    }

    /// What was begun on a card, and how often it was written down.
    public var halfWritten: [CardId: JSONObject] = [:]
    public private(set) var writes = 0
    public func halfWritten(on card: CardId) async -> JSONObject? { halfWritten[card] }
    public func keep(halfWritten words: JSONObject?, on card: CardId) async {
      writes += 1
      halfWritten[card] = words
    }

    public func revisions(of view: ViewId) -> AsyncStream<Int?> {
      let rev = tellsOfRevisions ? views[view]?.rev : nil
      return AsyncStream {
        if rev != nil || dropped.contains(view) { $0.yield(dropped.contains(view) ? nil : rev) }
        $0.finish()
      }
    }

    /// The views that the owner keeps.
    public var listed: [KeptView]?
    public func keptViews() -> AsyncStream<[KeptView]?> {
      AsyncStream { [listed] in
        $0.yield(listed)
        $0.finish()
      }
    }

    /// The lists that this device has kept, by their name.
    public var lists: [String: ListCopy] = [:]
    /// A removal takes every one of them, as in the store of the app.
    public var purges = 0 { didSet { lists = [:] } }
    public var isUnsure = false
    public var jumps = 0
    public func storedList(_ name: String) async -> ListCopy? { lists[name] }
    public func listKeeper(_ name: String) async -> ListKeeper? {
      let asked = purges
      return { [self] in
        guard purges == asked else { return false }
        lists[name] = $0
        return true
      }
    }

    public func unaskedBlob(_ sha: Sha256) async throws -> Data { try await blob(sha) }
    public func ownFile(_ sha: Sha256) async -> Data? { nil }

    /// The harness never opens the viewer.
    public func viewerCopy(_ data: Data, named name: String) async throws -> URL {
      throw CocoaError(.fileWriteNoPermission)
    }

    public func updateStatus() async throws -> UpdateStatus { throw TransportError.hostSilent }
    public let updates = 0
    public let isInSight = true
    public func features() async throws -> [FeatureState] { throw TransportError.hostSilent }
    /// The suggestions that wait here.
    public var suggestions: [ProposalRecord] = []
    public func suggestion(_ id: ProposalId) async throws -> ProposalRecord? {
      suggestions.first { $0.id == id }
    }

    public func browse(_ url: URL) async -> Bool {
      browsed.append(url)
      return true
    }
  }
#endif
