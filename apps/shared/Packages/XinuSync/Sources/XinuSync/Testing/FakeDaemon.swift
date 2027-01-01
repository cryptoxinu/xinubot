#if DEBUG
  import CryptoKit
  import Foundation
  import Synchronization
  import XinuPlatform
  import XinuProtocol
  import XinuSigning
  import XinuStore
  import XinuVerify

  /// A daemon in the same process, for tests, previews and the demo. It holds a real key, checks every signature and
  /// keeps one log for any number of devices. No release build has it.
  public actor FakeDaemon {
    public struct Seen: Sendable {
      public let method: String
      public let path: String
      public let nonce: String
      public let body: Data
      public let device: String
      /// How many greetings came before it. A later one belongs to the next connection.
      public let greeting: Int
    }

    /// Answers an owner's message, as the engine would.
    public typealias Script = @Sendable (FakeDaemon, MessageRecord, RunId) async -> Void

    public nonisolated let host: String
    public nonisolated let code: String
    public nonisolated let publicKey: String
    /// The public half that Xinu Host signs with. It stands in the QR code.
    public nonisolated let hostSignPub: String
    private let pair: P256.Signing.PrivateKey
    let now: @Sendable () -> Date

    // What a test can turn.
    public var epoch = 1
    /// Every request and the stream fail so.
    public var unreachable: TransportError?
    /// The next requests, greetings included, find a Mac that is too busy to take a connection.
    public var busyFor = 0
    /// It takes the next streams and never says a word on them.
    public var isMuteOnStreams = false
    /// So many streams were asked for.
    public private(set) var openings = 0
    /// Another program sits between the greeting and the stream.
    public var signsStream = true
    /// Another program holds the port: it answers with a key of its own.
    public var impostor = false
    /// The request is carried out and its answer is lost.
    public var loseAnswers = 0
    /// The same for the routes that end like this.
    public var lostRoutes: [String: Int] = [:]
    /// The Mac's answer to the six digits. Nil keeps the device waiting. With the second yes the device is enrolled,
    /// whether it hears of it or not.
    public var macSaysYes: Bool? = true { didSet { enrolClaimed() } }
    /// Its computer belongs to another person (R-240).
    public struct HostedBy: Sendable {
      public var operatorName: String
      /// No device of an owner was ever there.
      public var isFresh = true
      /// Of the recovery key. Nil: nobody has made one.
      public var macKey: Data?
      /// What the person signed of the notice, and until then nothing else answers.
      public var signed: OwnerHostedNotice?
      public init(_ operatorName: String) { self.operatorName = operatorName }
    }
    public var hosted: HostedBy?
    private var isProven = false
    private static let challenge = "challenge-of-the-host"
    private static let beforeNotice: Set<String> = [
      "GET /installation", "POST /installation/notice", "POST /pause", "POST /pair/complete",
      "GET /pair/status", "POST /recovery/proof",
    ]
    private static let toStaging = "/restore/staging/"
    /// The files of a person's own copy that came back, by the name in the path, as far as they are here.
    public private(set) var brought: [String: Data] = [:]
    public var refusals: [String: ErrorBody] = [:]
    public var refusalsAreSigned = true
    /// The next answers of `/drafts/{id}/prepare` go through this first.
    public var signsDraftsWith: String?
    public var alterPrepareAnswer: (@Sendable (inout PrepareAnswer) -> Void)?
    public var alterPrepared: (@Sendable (inout ActionContent) -> Void)?
    /// What the look after a restore finds on X. Nil: it could not be read.
    public var newestOnX: [XNewestPost]? = []
    var reviewedX: [String: Int] = [:]
    /// A test delivers the saved edit and the prepared action itself, one at a time.
    public var keepsDraftsQuiet = false
    /// Lists end after so many entries, as those of a daemon with much to say.
    public var partSize = Int.max
    /// The next request for a later part finds that the snapshot is gone.
    public var losesSnapshot = false
    /// It greets well and then never gets a client through.
    public enum Broken: Sendable {
      /// Each read of the log is answered with "take a snapshot", also right after one.
      case alwaysTooOld
      /// A page says that there is more and brings nothing.
      case neverEnds
      /// The stream ends as soon as the client is live.
      case closes
      /// The first event of a stream comes without the ones before it.
      case leavesAGap
      /// Older events of a thread: there is more, and nothing comes.
      case emptyHistory

      /// Those that keep a client from getting through.
      public static let connecting: [Broken] = [.alwaysTooOld, .neverEnds, .closes, .leavesAGap]
    }
    public var broken: Broken?
    /// Those that are kept only with a signature: a rule, a recipe, a change of a bot. A plain fact needs none.
    public var signedProposals: Set<ProposalId> = []
    /// Xinu Host is silent, so what the owner signs counts only when it answers.
    public var countsLater = false
    /// A request whose path begins like this waits for `letGo`, as a large file on a slow line does.
    public var holds: String?
    /// The same, but the answer is made before it waits.
    public var holdsAnswer: String?
    /// The next presence write waits for `letGo` as well.
    var holdsNextPresence = false
    /// How many wait.
    public var waiting: Int { held.count }
    private var held: [CheckedContinuation<Void, Never>] = []
    /// No stream hears of a change of the owner's state.
    public var keepsStateQuiet = false
    /// Another device changes this just before a stream is open.
    public var changesWhileOpening: [String: JSONValue] = [:]
    public var script: Script?
    /// What it says of its build. While `waitsForUpdate` it answers nothing but this and the word for the way back.
    public var update = UpdateStatus(
      current: UpdateCurrent(version: "1.0.0", commit: String(repeating: "a", count: 40)),
      ways: .ready)
    public var waitsForUpdate = false
    /// The bots of a try-out, on a daemon of their own that is reached through this one alone (R-569).
    public var tryOut: FakeDaemon? { tryStatus.state == .on ? currentCopy : nil }
    private var currentCopy: FakeDaemon?
    public var tryStatus = TryStatus(state: .none, limitMicro: 1_000_000)
    private var copies = 0
    /// The copy that the next one is made of. Without it one is never done.
    public var copyToTry: FakeDaemon?
    /// The parts that are on trial, and what is new for a bot whose owner had changed the same.
    public var features: [FeatureState] = []
    public var shippedOffers: [ProposalRecord] = []
    /// How many times a pause took effect.
    public private(set) var pauses = 0
    /// The bodies that were signed for an update or for the way back.
    public private(set) var updates: [OwnerBody] = []
    /// The devices at home. Nil: the module of the house is off.
    public var house: FakeHouse?
    /// The plans that are signed in, with what may use them unasked.
    public var leaves = ModelLeavesAnswer(plans: [], routines: [], suggested: 20, newDayAt: 0)

    /// The day as it puts it together, and what it held back. Nil: it is too old to have one.
    public var today: Today?
    public var heldBack: [HeldBackRow] = []
    /// What bots did without asking.
    public var activity: [ActivityRow] = []
    /// What the owner said about the things that nobody asked for.
    public internal(set) var attention: [AttentionLessRequest] = []
    /// What the owner said to a reminder.
    public internal(set) var reminded: [ReminderStateRequest] = []
    /// What the owner said to a thing that a bot noticed.
    public internal(set) var noticed: [FindStateRequest] = []
    var todayBefore: Today?
    /// Which phones may say where they are.
    public var ownerPlace = FakeOwnerPlace()
    /// The computers of the bots.
    public var computers: [FakeComputer] = []
    var viewers: [UUID: FakeViewer] = [:]
    /// The phone service, and what is said in the calls that run.
    public var phone = FakePhone()
    /// The pages of sites at which the owner signs a bot in.
    public var sites = FakeSites()
    /// It came back from a backup. While nobody has read this, no resume is taken.
    /// Whether all is paused is said in one place, `settings`, as in the daemon.
    public var restored: RestoreView? {
      var view = lastRestore
      view?.paused = settings.isPaused
      return view
    }
    private var lastRestore: RestoreView?
    /// Answers the routes of a lane that brings its own stand-in. Nil leaves them to this one.
    public var beside:
      (@Sendable (_ method: String, _ path: String, _ body: JSONObject) throws -> Data?)?
    /// Changes of the rules that such a stand-in keeps. They stand in the one list beside those of `settings`.
    public var rulesBeside: RulesBeside?
    /// The bytes one message may have as it is sent.
    public var largestMessage = 1_000_000
    /// What it speaks, and what a client said of itself.
    public var range = ProtocolRange.own
    /// Somebody on the way puts this range in the place of the one that was signed.
    public var forgedRange: ProtocolRange?
    public private(set) var ranges: (hello: ProtocolRange?, stream: ProtocolRange?)
    public private(set) var seen: [Seen] = []
    /// Greetings carry nothing but a random number, so they are only counted.
    public private(set) var greetings = 0
    /// Requests that came to an impostor after its greeting had shown what it is.
    public private(set) var strayed = 0
    private var isKnownAsImpostor = false

    /// What it says of its Mac.
    public internal(set) var settings = FakeSettings()
    /// What the bots know.
    public var memory = FakeMemory()
    /// How the owner decides.
    public var ways = FakeWays()
    /// Whom they know.
    public var people = FakePeople()
    public var exports = FakeExports()
    /// The bots that ship, and the one that the owner has wished for.
    public var newBots = FakeBots()
    /// An earlier assistant that comes over.
    public var imports = FakeImports()
    /// What others wrote and the owner has added.
    public var plugIns = FakePlugIns()
    var chipped: [ItemId: FakeItem] = [:]
    var devices: [String: String] = [:]
    var names: [DeviceId: String] = [:]
    var kinds: [DeviceId: DeviceKind] = [:]
    /// What a device will know it by after a restore.
    public private(set) var secrets: [DeviceId: String] = [:]
    /// The devices that a restore cut off, until they have paired again and called.
    private var former: [DeviceId: (signPub: String, secret: String?)] = [:]
    /// Who took the place of one of those and has not called yet.
    private var successors: [DeviceId: DeviceId] = [:]
    /// Why the proof that it gives is none: a true one, of another question, or bytes that nobody made from the secret.
    public enum FalseProof: Sendable { case replayed, forged }
    public var falseProof: FalseProof?
    public private(set) var rePairs: [RePair] = []
    private var policy = FakePolicy()
    /// Nil: it has none, as while the lock is not open to anybody.
    public var lock: FakeLock?
    var room = FakeVault()
    /// The changes of the choice "Full access" that wait for a signature.
    var accessWaiting: [FakeAccess] = []
    /// Whether what full access turns on reaches other people.
    public var reaches = false
    /// Nil: a daemon that has no list of full access yet.
    public var manifest: Sha256? = sha256Hex("the list of this version")
    /// What a change says of itself. The words of the real daemon are its own.
    public var wordsOfChange: @Sendable ([(key: String, value: JSONValue)]) -> String = {
      $0.map { "\($0.key) changes" }.joined(separator: "\n")
    }
    private var prepared: [ActionId: FakePolicy.Offer] = [:]
    private var claim: Claim?
    private struct Claim {
      let key: String
      let approval: String?
      let id: DeviceId
      let former: DeviceId?
      var said = false
    }
    /// What a Mac that was let in by its code hears first.
    private(set) var offered: [DeviceId: (tag: String?, place: LinkPlace?)] = [:]
    /// It has called a Mac whose code the owner's other device is still asked about.
    public var isStillAsked = false
    private var needsLedger: Set<String> = []
    /// What the bots may do alone.
    public var mandates: [MandateView] = []
    /// Sheets that wait without a card.
    public var drafts: [MandateOffer] = []
    /// Those of them that the owner wrote on a page.
    var lists: Set<ProposalId> = []
    public private(set) var ledgers: [[ClientEntry]] = []
    /// It has no key that fits the proof of these.
    public var cannotCheck: Set<String> = []
    private var nonces: Set<String> = []
    private var answers: [String: (digest: String, data: Data)] = [:]
    private var sockets: [UUID: FakeSocket] = [:]
    private var foreground: [DeviceId: UUID] = [:]
    /// The Macs that wait for their notices, each on a line of its own.
    private var listeners: [UUID: FakeSocket] = [:]
    /// What the apps said that they have, by the id under which it was sent.
    public private(set) var gotNotices: [String] = []
    private var counter = 0

    public private(set) var log: [EventFrame] = []
    /// The first event a client may still ask for.
    public var oldest = 1
    public var missed: [MissedEntry] = []
    public private(set) var threads: [ThreadRecord] = []
    /// Messages that no bot has read yet, so that no thread can go on from them.
    public var unread: Set<MessageId> = []
    public private(set) var messages: [MessageRecord] = []
    private var messageIds: Set<MessageId> = []
    public private(set) var cards: [CardRecord] = []
    public var bots: [BotRecord] = []
    /// The relays and the owner's choice. Nil: it knows no such route.
    public private(set) var link: LinkView?
    /// The owner's numbers of Apple Health. Nil: it knows no such route.
    public private(set) var health: FakeHealthDays?
    public private(set) var state: [OwnerStateKey: OwnerStateEntry] = [:]
    private var stateSeq = 0
    public private(set) var blobs: [Sha256: Data] = [:]
    /// Of large files, until they are joined.
    public private(set) var parts: [Sha256: Data] = [:]
    /// Each upload that was taken, also when the same bytes came before.
    public private(set) var taken: [Sha256] = []
    private var memoryPages: [String: Data] = [:]
    /// The owner's files.
    public var home = FakeHome()
    /// The model that the owner chose for one bot alone.
    var botModels: [Slug: JSONObject] = [:]
    /// Suggestions that no card shows, what each stands against, and how they were answered.
    public internal(set) var suggestions: [ProposalRecord] = []
    var believed: [ProposalId: String] = [:]
    public internal(set) var suggestionAnswers: [JSONObject] = []
    private var views: [ViewId: ViewAnswer] = [:]
    /// The views that the owner keeps, and those that they removed.
    public private(set) var keptViews = FakeKeptViews()
    /// The bot is still at an earlier tap, so the next ones start nothing.
    public var holdsTaps: ViewHeld?
    /// So many are taken before that.
    public var tapsBeforeHold = 0
    /// The taps on views that were taken.
    public private(set) var taps: [ViewActRequest] = []
    private var tasks = FakeTasks()
    public var ideas: FakeIdeas?
    public var wishes: [WishRecord] = []
    public var meetings = FakeMeetings()
    var records = FakeRecords()
    var figure: TrackerRow?
    /// By space and name.
    var trackers: [String: TrackerPage] = [:]
    /// Changes of rules that were taken back.
    public private(set) var rulesUndone: [String] = []
    private var runs: [RunId: ThreadId] = [:]
    private var active: [RunId: RunStateChanged] = [:]
    private var startedAt: [RunId: Millis] = [:]
    /// What each device said of the owner, in order.
    public private(set) var presence: [StreamPresence] = []
    private var working: [RunId: Task<Void, Never>] = [:]

    public init(
      host: String = "mac.example.net", now: @escaping @Sendable () -> Date = { Date() }
    ) {
      self.host = host
      pair = P256.Signing.PrivateKey()
      publicKey = base64url(pair.publicKey.x963Representation)
      hostSignPub = base64url(room.signer.publicKey.x963Representation)
      code = Wire.nonce()
      self.now = now
    }

    public nonisolated var transport: any Transport { FakeTransport(daemon: self) }
    /// The way from the client to here.
    public nonisolated let way = FakeWay()

    /// What the QR code of the Mac holds.
    public nonisolated var qr: String {
      let key = bytes(ofBase64url: hostSignPub).flatMap {
        try? P256.Signing.PublicKey(x963Representation: $0)
      }
      let hostSign = key.map { base64url($0.compressedRepresentation) }
      let code = PairingCode(
        .name(host), daemonKeyHash: Wire.keyHash(publicKey) ?? "", code: code, hostSign: hostSign)
      return (try? canonicalJson(code)) ?? ""
    }

    public func turn(_ change: @Sendable (isolated FakeDaemon) -> Void) { change(self) }

    /// A try-out is on, of which each device knows that is paired now.
    public func tries(on other: FakeDaemon, model: Bool = false, version: String? = nil) async {
      await other.knows(devices)
      let ended = tryOut
      currentCopy = other
      copies += 1
      tryStatus = TryStatus(
        state: .on, id: "copy\(copies)", limitMicro: 1_000_000, at: now().millis,
        endsAt: now().addingTimeInterval(7 * 24 * 60 * 60).millis,
        version: version ?? update.current.version,
        model: model, spentMicro: 0)
      // Replacing a copy closes its streams just as deleting it does.
      await ended?.cut(TransportError.closed(1001))
    }
    private func knows(_ devices: [String: String]) { self.devices = devices }
    /// It was paired after the copy was made.
    public func forgets(_ device: DeviceId) { devices[device] = nil }

    /// It is deleted, or stands still.
    public func endTryOut(_ status: TryStatus = TryStatus(state: .none, limitMicro: 1_000_000))
      async
    {
      let ended = tryOut
      // A fixture can start with a stopped copy. Only then does it need its initial devices here.
      let supplied = status.state == .stopped && status.id != tryStatus.id
      if supplied { currentCopy = copyToTry }
      if status.state != .stopped { currentCopy = nil }
      tryStatus = status
      if supplied { await currentCopy?.knows(devices) }
      await ended?.cut(TransportError.closed(1001))
    }

    private static let inTry = "/try/on/"
    /// Of a path below it: the copy that is meant, and the path there.
    private static func named(_ path: String) -> (copy: String, path: String)? {
      guard path.hasPrefix(inTry) else { return nil }
      let rest = path.dropFirst(inTry.count)
      guard let end = rest.firstIndex(of: "/") else { return nil }
      return (String(rest[..<end]), String(rest[end...]))
    }
    private static let notInTry: Set<String> = [
      "accounts", "backup", "computer", "devices", "folders", "hooks", "house", "link", "node",
      "notices", "pair", "push", "restore", "runtime", "secrets", "try", "update", "vault",
    ]

    /// As the gateway does it: this daemon has checked who asks, and signs the answer.
    private func answerInTry(
      _ method: String, _ copy: String, _ path: String, _ body: Data, _ device: String
    ) async throws -> Data {
      let words = path.split(whereSeparator: { "/?".contains($0) }).map(String.init)
      guard !Self.notInTry.contains(words.first ?? ""), !path.hasPrefix("/sync/ledger") else {
        throw refusal(.notFound)
      }
      guard let tryOut, tryStatus.id == copy else {
        throw refusal(.notFound, ["reason": .string("no_try")])
      }
      return try await tryOut.asked(method, path, body, device)
    }

    private func asked(_ method: String, _ path: String, _ body: Data, _ device: String)
      async throws -> Data
    {
      seen.append(
        Seen(
          method: method, path: path, nonce: "", body: body, device: device, greeting: greetings))
      guard devices[device] != nil else {
        throw refusal(.conflict, ["reason": .string("not_in_try")])
      }
      return try await answer(method, path, body, device)
    }

    /// A device that is paired already.
    public func enrol(
      _ id: DeviceId, signPub: String, approvePub: String? = nil, secret: String? = nil
    ) {
      devices[id] = signPub
      if let secret { secrets[id] = secret }
      if let approvePub { policy.take(key: approvePub, of: id) }
    }

    /// The owner's other device has scanned the code of a Mac and let it in. What is said to that Mac proves it, unless
    /// `falseProof` says otherwise.
    @discardableResult
    public func letIn(
      _ code: OfferCode, by place: LinkPlace, as known: DeviceId? = nil
    ) -> PairStatus {
      let device = known ?? id("dev")
      enrol(device, signPub: code.offer.signPub, approvePub: code.offer.approvePub)
      if known == nil, epoch > 1 { needsLedger.insert(device) }
      let tag = falseProof == nil ? code.tag(for: publicKey) : base64url(LinkKeys.newSecret())
      offered[device] = (tag, place)
      isStillAsked = false
      return PairStatus(
        deviceId: device, epoch: epoch, daemonPub: publicKey, hostTag: tag, link: place)
    }

    /// Where a Mac that is let in finds this one.
    public static let place = LinkPlace(
      id: String(repeating: "0b", count: 32),
      relays: [LinkRelay(kind: .free, url: "https://relay.example.net/")])

    /// The same with the owner's signature, as another device sends it.
    private func enrol(_ asked: EnrolRequest, by device: DeviceId) throws -> Data {
      let body = try policy.owner(
        asked.owner, [.device], by: device, epoch: epoch, at: now().millis)
      guard case .device(let new) = body else { throw refusal(.approvalMismatch) }
      let offer = PairingOffer(
        offerId: new.offerId, name: new.name, kind: .init(rawValue: new.deviceKind.rawValue)!,
        signPub: new.signPub, approvePub: new.approvePub, link: new.link,
        hostInstalled: new.hostInstalled, issuedAt: new.offerIssuedAt,
        expiresAt: new.offerExpiresAt, proof: asked.proof)
      guard verifySignature(try offerProofText(offer), offer.proof, offer.signPub) else {
        throw refusal(.badSignature)
      }
      guard offer.expiresAt > now().millis else { throw refusal(.approvalExpired) }
      guard spentOffers.insert(offer.offerId).inserted else { throw refusal(.conflict) }
      // One that is known by its key stays the device that it is.
      let id = devices.first { $0.value == offer.signPub }?.key ?? id("dev")
      if offer.hostInstalled { besideHost.insert(id) }
      enrol(id, signPub: offer.signPub, approvePub: offer.approvePub)
      names[id] = offer.name
      if offer.kind == .node { kinds[id] = .node }
      offered[id] = (asked.hostTag, Self.place)
      isStillAsked = false
      append(
        .deviceEnrolled(DeviceEnrolled(device: record(id), signedBy: asked.owner.keyId)), in: nil)
      return try json(EnrolAnswer(deviceId: id))
    }
    private var spentOffers: Set<String> = []
    /// Devices on which Xinu Host is too, as they said themselves.
    public private(set) var besideHost: Set<DeviceId> = []
    func approvalKey(of device: DeviceId) -> String? { policy.keyId(of: device) }

    /// The Mac shows a code again, after an earlier one was used.
    public func showCode() { claim = nil }

    /// As after a restore: another epoch, and nothing before the ledger.
    public func restore(for device: DeviceId) {
      epoch += 1
      needsLedger.insert(device)
      cut()
    }

    /// What a restore left for the owner. A device that pairs later hears of the pause from its first snapshot too.
    public func cameBack(_ view: RestoreView) {
      (lastRestore, settings.isPaused) = (view, view.paused)
    }

    /// What a backup holds.
    public struct Backup: Sendable {
      fileprivate let devices: [String: String]
      fileprivate let secrets: [DeviceId: String]
      fileprivate let epoch: Int
      fileprivate let bots: [BotRecord]
      fileprivate let threads: [ThreadRecord]
      fileprivate let messages: [MessageRecord]
    }
    public var backup: Backup {
      Backup(
        devices: devices, secrets: secrets, epoch: epoch, bots: bots, threads: threads,
        messages: messages)
    }

    /// This one comes from the backup of another, with its own key and the next epoch. The backup is older than the
    /// talks that are named.
    public func restore(from backup: Backup, without young: Set<ThreadId> = []) {
      epoch = backup.epoch + 1
      bots = backup.bots
      for (id, pub) in backup.devices { former[id] = (pub, backup.secrets[id]) }
      for thread in backup.threads where !young.contains(thread.id) { add(thread: thread) }
      for message in backup.messages where !young.contains(message.threadId) {
        add(message: message)
      }
    }

    public func revoke(signed: Bool = true) {
      let body = ErrorBody(code: .deviceRevoked, message: "revoked", retryable: false)
      refusalsAreSigned = signed
      for path in ["/health", "/sync", "/snapshot", "/stream"] {
        refusals[path] = body
      }
      cut()
    }

    /// A client reads the stream.
    public var isWatched: Bool { sockets.values.contains { !$0.isClosed } }
    /// Streams that were ended here.
    public private(set) var cuts = 0

    public var line = FakeLine()
    private var heldFiles: [CheckedContinuation<Void, Never>] = []

    public func letFilesGo() {
      line.isHeld = false
      for waiter in heldFiles { waiter.resume() }
      heldFiles = []
    }

    fileprivate func carry(
      _ request: WireRequest, _ share: @Sendable (Double) -> Void
    ) async throws {
      if let unreachable { throw unreachable }
      line.signedAt.append(request.headers["X-Xinu-Time"].flatMap { Millis($0) } ?? 0)
      line.now += 1
      line.begun += 1
      line.most = max(line.most, line.now)
      share(0.5)
      if line.isHeld { await withCheckedContinuation { heldFiles.append($0) } }
      do {
        try Task.checkCancellation()
        if !line.cuts.isEmpty {
          share(line.cuts.removeFirst())
          throw TransportError.hostSilent
        }
      } catch {
        line.now -= 1
        throw error
      }
    }

    fileprivate func carried() { line.now -= 1 }

    public func letGo() {
      (holds, holdsAnswer) = (nil, nil)
      for waiting in held { waiting.resume() }
      held = []
    }

    /// The way to the client is gone, and neither side is told.
    public func loseStreams() { sockets = [:] }

    public func cut(_ error: any Error = TransportError.hostSilent) {
      cuts += sockets.count
      for socket in sockets.values { socket.end(error) }
      sockets = [:]
      for line in listeners.values { line.end(error) }
      listeners = [:]
    }

    /// So often the real one says on each open line that it is there.
    public static let pingsEvery: Duration = .seconds(15)

    /// Says so once. A line on which nothing comes for 45 seconds is dead to the app, which then connects anew.
    public func ping() {
      let text = #"{"type":"ping","at":\#(now().millis)}"#
      for line in Array(sockets.values) + Array(listeners.values) where !line.isClosed {
        line.push(text)
      }
    }

    /// So many lines are open on which notices go.
    public var listening: Int { listeners.values.count { !$0.isClosed } }

    /// Says this to each Mac that listens: a `NoticeShow`, a `NoticeGone` or a `NoticeBadge`.
    public func tell(_ frame: some Encodable) {
      guard let text = try? text(frame) else { return }
      for line in listeners.values where !line.isClosed { line.push(text) }
    }

    // MARK: Ids

    public func id(_ prefix: String, at time: Date? = nil) -> String {
      counter += 1
      let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")
      var millis = (time ?? now()).millis
      var clock: [Character] = []
      for _ in 0..<10 {
        clock.insert(alphabet[millis % 32], at: 0)
        millis /= 32
      }
      var rest: [Character] = []
      var number = counter
      for _ in 0..<16 {
        rest.insert(alphabet[number % 32], at: 0)
        number /= 32
      }
      return "\(prefix)_\(String(clock + rest))"
    }

    // MARK: The log

    @discardableResult
    public func append(_ payload: EventFrame.Payload, in thread: ThreadId?) -> EventFrame {
      let event = EventFrame(
        seq: (log.last?.seq ?? 0) + 1, threadId: thread, tseq: nil, at: now().millis,
        payload: payload)
      log.append(event)
      if let text = try? text(event) { pushRaw(text) }
      return event
    }

    /// Sent live, never kept.
    public func say(_ frame: LiveFrame) {
      if let text = try? text(frame) { pushRaw(text) }
    }

    public func pushRaw(_ text: String) {
      for socket in sockets.values { socket.push(text) }
    }

    /// As after a purge, a pin or a word about where it stands.
    func change(_ thread: ThreadRecord) {
      guard let index = threads.firstIndex(where: { $0.id == thread.id }) else { return }
      threads[index] = thread
      append(.threadUpdated(ThreadChanged(thread: thread)), in: thread.id)
    }

    public func add(thread: ThreadRecord) {
      threads.append(thread)
      append(.threadCreated(ThreadChanged(thread: thread)), in: thread.id)
    }

    /// How many files were uploaded or kept here.
    public var uploads: Int { blobs.count }
    public func blob(_ sha: Sha256) -> Data? { blobs[sha] }

    public func add(message: MessageRecord) {
      if !messageIds.insert(message.id).inserted { messages.removeAll { $0.id == message.id } }
      messages.append(message)
      append(.messageCreated(MessageCreated(message: message)), in: message.threadId)
    }

    /// Another text in the first block of a message.
    func rewrite(_ id: MessageId, _ block: TextBlock, _ chips: [VaultChip]? = nil) {
      guard let index = messages.firstIndex(where: { $0.id == id }) else { return }
      messages[index].blocks[0] = .text(block)
      messages[index].chips = chips
      append(
        .messageBlock(MessageBlockDone(messageId: id, blockIndex: 0, block: .text(block))),
        in: messages[index].threadId)
    }

    public func add(card: CardRecord) {
      cards.append(card)
      append(.cardCreated(CardChanged(card: card)), in: card.threadId)
      inboxChanged()
    }

    /// Sheets that wait without a card.
    public func wait(for sheets: [MandateOffer]) { drafts = sheets }

    /// A task that the owner taught or that a bot picked up. Returns the id of the change.
    @discardableResult
    public func keep(_ task: TaskNote, _ what: String, at: Date? = nil) -> String {
      tasks.keep(task, what, at: (at ?? now()).millis)
    }

    /// As after a purge there.
    public func lose(_ sha: Sha256) { blobs[sha] = nil }
    /// A row of a tracker, by what was changed in it.
    public func keep(_ history: RecordHistoryAnswer) { records.keep(history) }

    /// A file that a card or a message names.
    public func keep(_ data: Data) { blobs[sha256Hex(data)] = data }
    /// Other bytes than their name says.
    public func keep(_ data: Data, as sha: Sha256) { blobs[sha] = data }
    /// What a screen gets that reads this path under `/memory`.
    public func keep(_ data: Data, for path: String) { memoryPages[path] = data }

    /// A view that a card in the talk names. A second one with the same id is its next revision.
    public func show(
      _ view: KitView, card: CardId, in thread: ThreadId, changed: String? = nil,
      blocks: [BlockId] = []
    ) {
      let isNew = views[view.id] == nil
      views[view.id] = ViewAnswer(
        view: view, cardId: card,
        changed: changed.map { ViewLastChange(at: now().millis, line: $0) })
      if !isNew {
        append(
          .viewChanged(
            ViewChanged(viewId: view.id, rev: view.rev, blocks: blocks)),
          in: thread)
      }
    }

    /// A purge took words out of the name of one. No event of its own says so.
    public func reword(kept id: ViewId, to name: String) { keptViews.reword(id, to: name) }

    /// What the owner does with a view that they keep.
    private func change(view id: ViewId, _ step: String, _ fields: JSONObject) throws -> Data {
      guard let shown = views[id], let card = cards.first(where: { $0.id == shown.cardId }),
        let bot = threads.first(where: { $0.id == card.threadId })
      else { throw refusal(.notFound) }
      let before = shown.view
      switch step {
      case "bring-back", "simpler":
        var next = before
        next.simple = step == "simpler" ? true : nil
        next.rev += 1
        show(next, card: card.id, in: card.threadId)
        return try json(ViewMovedAnswer(rev: next.rev))
      default:
        let view = keptViews.change(before, of: bot, card: card.id, step, fields, at: now().millis)
        guard let view else { throw refusal(.conflict) }
        append(
          .viewKept(ViewKept(viewId: id, view: view.removedAt == nil ? view : nil)),
          in: card.threadId)
        return try json(KeptViewAnswer(view: view))
      }
    }

    public func update(_ id: CardId, _ change: @Sendable (inout CardRecord) -> Void) {
      guard let index = cards.firstIndex(where: { $0.id == id }) else { return }
      change(&cards[index])
      append(.cardUpdated(CardChanged(card: cards[index])), in: cards[index].threadId)
      inboxChanged()
    }

    func resolve(_ id: CardId, by device: DeviceId) {
      let at = now().millis
      update(id) {
        $0.state = .resolved
        $0.resolvedBy = device
        $0.resolvedAt = at
      }
    }

    private func inboxChanged() {
      append(.inboxChanged(inbox), in: nil)
    }

    var inbox: InboxChanged {
      let open = cards.filter { $0.state == .open }
      return InboxChanged(
        counts: ["cards": .integer(Int64(open.count))], badge: open.count)
    }

    public func set(link: LinkView) {
      self.link = link
      append(.linkChanged(LinkChanged(link: link)), in: nil)
    }

    /// No device hears of it.
    public func quietly(link: LinkView) { self.link = link }
    public func quietly(health: FakeHealthDays?) { self.health = health }

    /// What another device of the owner's does, or the purge.
    public func turnHealthOff() {
      if let state = health?.turnOff() { tell(state) }
    }
    public func purgeHealth(before first: OwnDay) {
      if let state = health?.purge(before: first) { tell(state) }
    }
    private func tell(_ state: HealthState) {
      append(.numbersChanged(NumbersChanged(state: state)), in: nil)
    }

    public func run(
      _ id: RunId, _ state: RunState, needs: Needs? = nil, reason: String? = nil,
      until: Millis? = nil, in thread: ThreadId
    ) {
      runs[id] = thread
      let change = RunStateChanged(
        runId: id, state: state, reason: reason, needs: needs, until: until)
      active[id] = change
      startedAt[id] = startedAt[id] ?? now().millis
      append(.runState(change), in: thread)
      if state == .succeeded { set { $0.hasAsked = true } }
    }

    /// What the engine does with a stop word.
    public func stopRuns(in thread: ThreadId) {
      for id in active.keys where runs[id] == thread && isActive(id) {
        working[id]?.cancel()
        run(id, .cancelled, in: thread)
      }
    }

    /// Its own work, and what answers in it from a thread of its own.
    func isAtWork(_ thread: ThreadId) -> Bool {
      runs.contains { $0.value == thread && isActive($0.key) }
        || messages.contains { $0.threadId == thread && $0.runId.map(isActive) == true }
    }

    /// Where a run works. Of one that answers beside a talk that is not the thread of the question.
    public func thread(of run: RunId) -> ThreadId? { runs[run] }

    private func isActive(_ run: RunId) -> Bool {
      [.queued, .running, .needsOwner].contains(active[run]?.state)
    }

    // MARK: Requests

    fileprivate func take(_ request: WireRequest) async throws -> WireAnswer {
      if let unreachable { throw unreachable }
      if busyFor > 0 {
        busyFor -= 1
        throw TransportError.hostSilent
      }
      let path = request.path.replacingOccurrences(of: "/v1", with: "", options: .anchored)
      if path == "/hello" {
        greetings += 1
        if holds == path { await withCheckedContinuation { held.append($0) } }
        return try hello(request)
      }
      let nonce = request.headers["X-Xinu-Nonce"] ?? ""
      let device = request.headers["X-Xinu-Device"] ?? ""
      // Who took a request answers it, also when another has the port by then.
      let isGenuine = !impostor
      if path == "/pair/successor" {
        seen.append(
          Seen(
            method: request.method, path: path, nonce: nonce, body: try request.body.whole(),
            device: device, greeting: greetings))
        do {
          return try signed(200, prove(request.body.whole()), nonce, isGenuine)
        } catch let error as Refusal {
          return try signed(409, JSONEncoder().encode(error.body), nonce, isGenuine)
        }
      }
      seen.append(
        Seen(
          method: request.method, path: path, nonce: nonce, body: try request.body.whole(),
          device: device, greeting: greetings))
      if impostor, isKnownAsImpostor { strayed += 1 }
      if let holds, path.hasPrefix(holds) { await withCheckedContinuation { held.append($0) } }
      do {
        try check(request, path, nonce, device)
        let body =
          if request.method == "PUT", path.hasPrefix(Self.toStaging) {
            try takePart(
              of: String(path.dropFirst(Self.toStaging.count)), request.body.whole())
          } else {
            try await answer(request.method, path, request.body.whole(), device)
          }
        if let holdsAnswer, path.hasPrefix(holdsAnswer) {
          await withCheckedContinuation { held.append($0) }
        }
        if loseAnswers > 0 {
          loseAnswers -= 1
          throw TransportError.hostSilent
        }
        if let route = lostRoutes.first(where: { $0.value > 0 && path.hasSuffix($0.key) })?.key {
          lostRoutes[route, default: 0] -= 1
          throw TransportError.hostSilent
        }
        return try signed(200, body, nonce, isGenuine, rest: request.headers["Range"])
      } catch let error as Refusal {
        return try signed(409, JSONEncoder().encode(error.body), nonce, isGenuine)
      }
    }

    /// A part of a person's own copy that comes back (R-725). It goes on where the last one ended.
    private func takePart(of address: String, _ piece: Data) throws -> Data {
      guard let part = address.wholeMatch(of: /([^?]+)\?from=([0-9]+)&of=([0-9]+)/),
        let from = Int(part.2), let total = Int(part.3), from + piece.count <= total,
        !piece.isEmpty || from == total
      else { throw refusal(.invalidArgument) }
      let name = String(part.1)
      let held = brought[name] ?? Data()
      guard from == held.count else {
        throw refusal(
          .conflict, ["reason": .string("offset"), "held": .integer(Int64(held.count))])
      }
      let joined = held + piece
      brought[name] = joined
      return try json(RestorePart(held: joined.count, whole: joined.count == total))
    }

    private func prove(_ body: Data) throws -> Data {
      if let refused = refusals["/pair/successor"] { throw Refusal(body: refused) }
      let question = try read(SuccessorRequest.self, body)
      let nonce = falseProof == .replayed ? Wire.nonce() : question.nonce
      let secrets = former.values.compactMap(\.secret).compactMap(bytes(ofBase64url:))
      return try json(
        SuccessorAnswer(
          proofs: secrets.compactMap {
            let secret = falseProof == .forged ? LinkKeys.newSecret() : $0
            return try? successorProof(
              secret, nonce: nonce, daemonKeyHash: Wire.keyHash(publicKey) ?? "")
          }))
    }

    private func hello(_ request: WireRequest) throws -> WireAnswer {
      let greeting = try JSONDecoder().decode(HelloRequest.self, from: request.body.whole())
      ranges.hello = greeting.protocol
      let nonce = greeting.nonce
      isKnownAsImpostor = impostor
      let pair = impostor ? P256.Signing.PrivateKey() : pair
      let refused: HelloAnswer.Refused? =
        switch greeting.protocol.tooOld(against: range) {
        case .app: .clientTooOld
        case .daemon: .daemonTooOld
        case nil: nil
        }
      let text = Wire.hello(nonce: nonce, protocol: range, refused: refused)
      let answer = HelloAnswer(
        daemonPub: base64url(pair.publicKey.x963Representation), protocol: forgedRange ?? range,
        refused: refused,
        signature: try sign(text, pair))
      return WireAnswer(status: 200, headers: [:], body: try JSONEncoder().encode(answer))
    }

    /// Its word that a device was revoked, for whoever calls over the link with the key of that device.
    public func goneWord(_ device: DeviceId) -> String? {
      let entry = ClientEntry(
        kind: .device, id: device, refs: [], proof: Proof(keyId: "", sig: ""))
      return try? sign(proofText(entry), pair)
    }

    private func sign(_ text: String, _ pair: P256.Signing.PrivateKey) throws -> String {
      base64url(try pair.signature(for: Data(text.utf8)).rawRepresentation)
    }

    private func signed(
      _ status: Int, _ body: Data, _ nonce: String, _ isGenuine: Bool, rest range: String? = nil
    ) throws -> WireAnswer {
      let genuine = isGenuine && (status == 200 || refusalsAreSigned)
      // The rest of a file is signed for as the whole.
      let from = range.flatMap { Int($0.dropFirst("bytes=".count).dropLast()) }
      let status = from == nil ? status : 206
      let text = Wire.answer(nonce: nonce, status: status, bodyDigest: sha256Hex(body))
      return WireAnswer(
        status: status, headers: genuine ? ["x-xinu-daemon-sig": try sign(text, pair)] : [:],
        body: from.map { Data(body.dropFirst($0)) } ?? body)
    }

    func refusal(_ code: ErrorCode, _ details: JSONObject? = nil) -> Refusal {
      Refusal(code, nil, details)
    }

    private func check(
      _ request: WireRequest, _ path: String, _ nonce: String, _ device: String
    ) throws {
      let time = Int(request.headers["X-Xinu-Time"] ?? "") ?? 0
      guard abs(time - now().millis) <= 60_000, nonces.insert(nonce).inserted else {
        throw refusal(.unauthenticated, ["now": .integer(Int64(now().millis))])
      }
      let pub =
        devices[device]
        ?? ([claim?.key].compactMap(\.self) + devices.values).first { Wire.keyId($0) == device }
      let text = Wire.request(
        method: request.method, path: request.path, bodyDigest: sha256Hex(try request.body.whole()),
        time: time, nonce: nonce, deviceId: device,
        epoch: request.headers["X-Xinu-Epoch"].flatMap(Int.init))
      if isStillAsked, pub == nil, path == "/pair/status" { throw refusal(.pairingPending) }
      let isClaim = path == "/pair/complete"
      guard isClaim || verifySignature(text, request.headers["X-Xinu-Sig"] ?? "", pub ?? "") else {
        throw refusal(.badSignature)
      }
      called(device)
      if let body = refusals.first(where: { path.hasPrefix($0.key) })?.value {
        throw Refusal(body: body)
      }
      if let hosted, hosted.signed == nil,
        !Self.beforeNotice.contains("\(request.method) \(path)")
      {
        throw refusal(.noticePending)
      }
      if waitsForUpdate,
        !["GET /update", "POST /update/back", "POST /update/again"].contains(
          "\(request.method) \(path)")
      {
        throw refusal(.conflict, ["reason": .string("update_waits")])
      }
      if needsLedger.contains(device), path != "/sync/ledger" {
        throw refusal(.conflict, ["reason": .string("ledger_pending")])
      }
      if let given = request.headers["X-Xinu-Epoch"], Int(given) != epoch, path != "/sync/ledger" {
        throw refusal(.staleEpoch)
      }
    }

    private func answer(
      _ method: String, _ path: String, _ body: Data, _ device: String
    ) async throws -> Data {
      if let named = Self.named(path) {
        return try await answerInTry(method, named.copy, named.path, body, device)
      }
      let fields = (try? JSONDecoder().decode(JSONObject.self, from: body)) ?? [:]
      try checkPlugIn(method, path, fields)
      if let answer = try beside?(method, path, fields) { return answer }
      let parts = path.split(separator: "?", maxSplits: 1).map(String.init)
      let query = URLComponents(string: "x://x?" + (parts.count > 1 ? parts[1] : ""))
      let asked = { (name: String) in query?.queryItems?.first { $0.name == name }?.value }
      let number = { (name: String) in asked(name).flatMap(Int.init) }
      let words = parts[0].split(separator: "/").map(String.init)
      if !words.isEmpty, let answer = try answerPlugIns(method, words, fields) { return answer }
      switch (method, words.first ?? "", words.count) {
      case (_, "house", _): return try await answerHouse(method, words, body, device)
      case (_, "owner-place", _), (_, "place", _):
        return try answerOwnerPlace(method, words, fields, body, device)
      case (_, "models", 2...) where words[1] == "leaves":
        return try answerLeaves(method, body, device)
      case (_, "computers", _): return try answerComputers(method, words)
      case _ where Self.isOfPhone(method, words):
        return try answerPhone(method, words, body, device, after: number("after") ?? 0)
      case _ where Self.isOfSites(method, words):
        return try answerSites(method, words, fields, device)
      case ("GET", "lock", _): return try readLock(words, device)
      case ("GET", "text-orders", 1): return try json(TextWorkList(orders: []))
      case (_, "imports", _):
        return try answerImports(method, words, fields, after: number("after"))
      case ("POST", "pair", _): return try complete(body)
      case ("GET", "pair", _): return try pairStatus(device)
      case ("GET", "installation", 1): return try json(installation)
      case ("POST", "installation", 2) where words[1] == "notice":
        let sent = try read(SignedOperation.self, body)
        guard
          case .hostedNotice(let notice)? = try? parseCanonical(
            sent.authority.body, as: OwnerBody.self, whole: true),
          notice.daemonKeyHash == Wire.keyHash(publicKey)
        else { throw refusal(.approvalMismatch) }
        hosted?.signed = notice
        return try json(installation)
      case ("POST", "recovery", 2):
        return try json(proven(read(RecoveryProofRequest.self, body)))
      case ("GET", "snapshot", _): return try snapshot(part: number("part") ?? 0)
      case ("GET", "sync", _):
        let after = number("after") ?? 0
        guard broken != .alwaysTooOld, number("epoch") == epoch, after + 1 >= oldest,
          after <= log.last?.seq ?? 0
        else {
          throw refusal(.snapshotRequired)
        }
        let events = Array(log.drop { $0.seq <= after }.prefix(500))
        return try json(
          SyncPage(
            epoch: epoch, events: events, next: events.last?.seq ?? after,
            more: broken == .neverEnds || (events.last?.seq ?? after) < log.last?.seq ?? 0,
            nextExpectedAt: .null))
      case ("POST", "sync", 2):
        ledgers.append(try read(LedgerRequest.self, body).entries)
        needsLedger.remove(device)
        let ids = ledgers.last?.map(\.id) ?? []
        return try json(
          LedgerAnswer(
            applied: ids.filter { !cannotCheck.contains($0) },
            open: ids.filter(cannotCheck.contains)))
      case ("GET", "state", _):
        let entries = state.values.filter { $0.stateSeq > number("after") ?? 0 }
          .sorted { $0.stateSeq < $1.stateSeq }
        let page = Array(entries.prefix(partSize))
        let isLast = page.count == entries.count
        return try json(
          StatePage(
            stateSeq: isLast ? stateSeq : page.last?.stateSeq ?? 0, entries: page, more: !isLast))
      case ("PUT", "state", _): return try putState(words[1], read(StatePut.self, body), device)
      case ("GET", "link", 1):
        guard let link else { throw refusal(.notFound) }
        return try json(link)
      case ("GET", "health-days", 1):
        guard let health else { throw refusal(.notFound) }
        let today = CalendarDay.last(1, until: now(), in: .current)
        return try json(health.answer(today: today.first?.name ?? ""))
      case ("GET", "update", _): return try json(update)
      case ("GET", "try", 1): return try json(tryStatus)
      case ("DELETE", "try", 1):
        // One that the page still shows and that is over takes no other with it.
        let id = try read(TryEnd.self, body).id
        let isIt = id == nil || tryStatus.state == .none || id == tryStatus.id
        if isIt { await endTryOut() }
        return try json(["deleted": .bool(isIt)] as JSONObject)
      case ("POST", "try", 1):
        let asked = try read(TryStart.self, body)
        if let id = asked.id, id != tryStatus.id {
          throw refusal(.notFound, ["reason": .string("no_try")])
        }
        if tryStatus.id != nil {
          // Starting it again keeps the same copy, including its deadline and what it has spent.
          guard tryStatus.state == .stopped else { return try json(tryStatus) }
          tryStatus.state = currentCopy == nil ? .making : .on
          tryStatus.fault = nil
          return try json(tryStatus)
        }
        let (model, version) = (asked.model, asked.version)
        tryStatus = TryStatus(
          state: .making, limitMicro: 1_000_000, version: version, model: model)
        if let copyToTry { await tries(on: copyToTry, model: model, version: version) }
        return try json(tryStatus)
      case ("GET", "today", 1):
        guard var today else { throw refusal(.notFound) }
        today.asOf = now().millis
        return try json(today)
      case ("GET", "attention", 2): return try json(HeldBackAnswer(rows: heldBack))
      case ("GET", "activity", 1): return try json(ActivityAnswer(rows: activity))
      case ("GET", "features", 1): return try json(FeaturesAnswer(features: features))
      case ("GET", "alarms", 1): return try json(AlarmsAnswer.demo(at: now().millis))
      case ("GET", "bots", 1): return try json(BotsAnswer(bots: bots))
      case ("GET", "bots", 2): return try botPage(words[1])
      case ("GET", "bots", 3) where words[2] == "share": return try share(words[1])
      case ("POST", "shared-bots", 2) where words[1] == "preview":
        return try preview(shared: read(SharedBotPreviewRequest.self, body))
      case ("GET", "wishes", 1): return try json(WishesAnswer(wishes: wishes))
      case ("GET", "meetings", _): return try readMeetings(words, before: asked("before"))
      case ("POST", "meetings", 2) where words[1] == "answers": return try meetingSaid(body)
      case ("GET", "mandates", 1):
        let asked = cards.filter { $0.state == .open }.flatMap { offers(on: $0) }
        return try json(MandatesAnswer(mandates: mandates, waiting: drafts + asked))
      case ("GET", "restore", 1): return try json(RestoreAnswer(restore: restored))
      case ("GET", "exports", _): return try exported(words)
      case ("GET", "tasks", 2):
        let line = { (note: TaskNote) in
          note.lines.filter { $0.part == .where }.map(\.text).joined(separator: ", ") + "."
        }
        return try json(tasks.list(words[1], line: line))
      case ("GET", "tasks", 3):
        guard let note = tasks.note(words[1], words[2]) else { throw refusal(.notFound) }
        return try json(note)
      case ("GET", "automations", 1):
        guard let ideas else { throw refusal(.notFound) }
        return try json(ideas.sheets())
      case ("GET", "automations", 2) where words[1] == "ready":
        guard let ideas else { throw refusal(.notFound) }
        return try json(ideas.answer)
      case ("GET", "trackers", 1), ("GET", "trackers", 3):
        if let page = tracker(words) { return try json(page) }
        return try figures(words)
      case ("GET", "records", 3):
        guard let page = records.page(words[1], after: number("after")) else {
          throw refusal(.notFound)
        }
        return try json(page)
      case ("GET", "threads", 3) where words[2] == "file":
        return try json(file(of: words[1], after: number("after")))
      case ("GET", "threads", 3):
        if broken == .emptyHistory { return try json(ThreadEventsPage(events: [], more: true)) }
        let before = number("before") ?? .max
        let all = log.filter { $0.threadId == words[1] && $0.seq < before }
        let limit = number("limit") ?? 50
        return try json(
          ThreadEventsPage(events: all.suffix(limit), more: all.count > limit))
      case ("GET", "blobs", _):
        guard let data = blobs[words[1]] else { throw refusal(.notFound) }
        return data
      case ("POST", "blobs", 2) where words[1] == "parts":
        let sha = sha256Hex(body)
        self.parts[sha] = body
        taken.append(sha)
        return try json(BlobAnswer(sha256: sha, size: body.count))
      case ("POST", "blobs", 2):
        let request = try read(JoinBlobs.self, body)
        if let whole = blobs[request.sha256] {
          return try json(BlobAnswer(sha256: request.sha256, size: whole.count))
        }
        let whole = try request.parts.reduce(into: Data()) { whole, part in
          guard let data = self.parts[part] ?? blobs[part] else { throw refusal(.notFound) }
          whole.append(data)
        }
        guard sha256Hex(whole) == request.sha256, whole.count == request.size else {
          throw refusal(.invalidArgument)
        }
        for part in request.parts { self.parts[part] = nil }
        blobs[request.sha256] = whole
        return try json(BlobAnswer(sha256: request.sha256, size: whole.count))
      case ("GET", "starters", _): return try json(StartersAnswer(starters: newBots.starters))
      case ("GET", "proposals", _):
        return try suggested { name in query?.queryItems?.first { $0.name == name }?.value }
      case ("GET", "memory", _):
        if let data = memoryPages[path] { return data }
        return try known { name in query?.queryItems?.first { $0.name == name }?.value }
      case ("GET", "ways", _):
        return try decided { name in query?.queryItems?.first { $0.name == name }?.value }
      case ("GET", "entities", 3) where words[2] == "parts":
        return try split(
          wouldMake: words[1], query?.queryItems?.first { $0.name == "handles" }?.value ?? "")
      case ("GET", "entities", _):
        return try knownPeople { name in query?.queryItems?.first { $0.name == name }?.value }
      case ("GET", "home", 2):
        return try homePage(words[1]) { name in
          query?.queryItems?.first { $0.name == name }?.value
        }
      case ("GET", "views", 1):
        guard settings.keepsViews else { throw refusal(.notFound) }
        let isRemoved = query?.queryItems?.contains { $0.name == "removed" && $0.value == "true" }
        return try json(
          KeptViewsAnswer(views: isRemoved == true ? keptViews.removed : keptViews.all))
      case ("GET", "views", 3):
        guard let shown = views[words[1]]?.view else { throw refusal(.notFound) }
        return try json(keptViews.revisions(of: shown))
      case ("GET", "views", 2):
        guard let answer = views[words[1]] else { throw refusal(.notFound) }
        return try json(answer)
      case ("POST", "blobs", _):
        let sha = sha256Hex(body)
        blobs[sha] = body
        taken.append(sha)
        return try json(BlobAnswer(sha256: sha, size: body.count))
      case ("GET", "vault", _): return try json(vault(words, asked, device))
      case ("GET", "secrets", 3) where words[1] == "once":
        guard let card = cards.first(where: { $0.id == words[2] }) else { throw refusal(.notFound) }
        try requireOpen(card)
        return try json(SecretOnceAnswer(page: "https://sign-in.example/page"))
      case ("GET", _, _):
        guard
          let page = try page(
            words, { name in query?.queryItems?.first { $0.name == name }?.value })
        else { return try once(words, body, device) }
        return page
      default: return try once(words, body, device, method)
      }
    }

    /// A repeat of a `clientOpId` gets the stored answer and does nothing.
    private func once(
      _ words: [String], _ body: Data, _ device: String, _ method: String = "POST"
    ) throws -> Data {
      let fields = try read(JSONObject.self, body)
      guard case .string(let op)? = fields["clientOpId"] else { throw refusal(.invalidArgument) }
      let digest = sha256Hex(Data(words.joined(separator: "/").utf8) + body)
      if let stored = answers["\(device) \(op)"] {
        guard stored.digest == digest else { throw refusal(.conflict) }
        return stored.data
      }
      let answer =
        words[0] == "exports"
        ? try export(method, words, fields, device) : try act(words, fields, body, device, op)
      answers["\(device) \(op)"] = (digest, answer)
      return answer
    }

    private func act(
      _ words: [String], _ fields: JSONObject, _ body: Data, _ device: String, _ op: String
    ) throws -> Data {
      if words[0] == "tasks", words.count > 2 {
        let version: String? =
          if case .string(let id)? = fields["version"] { id } else { nil }
        let answer = tasks.change(
          words[1], words[2], words.count > 3 ? words[3] : "remove", version: version,
          line: words.count > 4 ? words[4] : nil, at: now().millis)
        guard let answer else { throw refusal(.conflict) }
        return try json(answer)
      }
      if words[0] == "automations", words.count == 3, words[1] == "ready" {
        let request = try read(ReadyRequest.self, body)
        guard let done = ideas?.act(words[2], request) else { throw refusal(.notFound) }
        return try json(done)
      }
      if words[0] == "meetings" { return try actMeetings(words, body, device) }
      if words[0] == "lock" { return try changeLock(words, fields, body, device, op) }
      switch (words[0], words.last ?? "") {
      case ("trackers", "records")
      where words == ["trackers", "work", "company-metrics", "records"]:
        let request = try read(TrackerEditRequest.self, body)
        return try decideFigure(request.op, by: device)
      case ("calls", "sign"): return try signCall(words[1], fields, device)
      case ("trackers", "records") where words.count == 4:
        return try editTracker(words, read(TrackerEditRequest.self, body).op)
      case ("records", "undo"):
        let request = try read(RecordUndoRequest.self, body)
        let written = records.undo(
          words[1], rev: request.rev, by: "You, on this device", at: now().millis)
        guard let written else { throw refusal(.conflict) }
        undoRow(written)
        return try json(written)
      case ("pause", _):
        if !settings.isPaused { pauses += 1 }
        _ = try change(words, fields, by: device)
        return try json(["paused": JSONValue.bool(true)])
      case ("devices", "continuity"):
        let secret = try read(ContinuityRequest.self, body).secret
        guard secrets[device] ?? secret == secret else { throw refusal(.conflict) }
        secrets[device] = secret
        return try json(JSONObject())
      case ("rules", "undo"):
        guard case .string(let version)? = fields["version"] else {
          throw refusal(.invalidArgument)
        }
        rulesUndone.append(version)
        return try json(TaskChangeAnswer(version: "\(version)-undone", gone: true))
      case ("rules", "apply"):
        let request = try read(RulesApplyRequest.self, body)
        try said(request.messageId)
        return try json(TaskChangeAnswer(version: "\(request.version)-applied", gone: false))
      case ("vault", "put-back") where fields["valueOnly"] == .bool(true):
        // Under a line of code only the value goes back: the message stays as it is.
        let request = try read(VaultPutBackRequest.self, body)
        return try json(["threadId": JSONValue.string(try said(request.messageId))])
      case ("vault", "use"):
        let request = try read(VaultUseRequest.self, body)
        return try json(["threadId": JSONValue.string(try said(request.messageId))])
      case ("threads", "threads"):
        let request = try read(ThreadRequest.self, body)
        let origin = try request.from.map { try goesOn(from: $0, request) }
        let thread = ThreadRecord(
          id: id("thr"), bot: request.bot, space: request.space,
          title: request.title ?? origin?.title ?? "", sessionNo: 1,
          labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []),
          privateTo: origin?.privateTo, forkedFrom: origin?.fork, createdAt: now().millis)
        add(thread: thread)
        return try json(ThreadAnswer(thread: thread))
      case ("threads", "place"):
        return try json(place(words[1], read(ThreadPlaceRequest.self, body), device))
      case ("threads", "messages"):
        guard body.count <= largestMessage else {
          throw refusal(.invalidArgument, ["maxBytes": .integer(Int64(largestMessage))])
        }
        let request = try read(MessageRequest.self, body)
        guard let thread = threads.first(where: { $0.id == words[1] }) else {
          throw refusal(.notFound)
        }
        guard thread.archivedAt == nil else { throw refusal(.conflict) }
        guard !request.blocks.isEmpty else { throw refusal(.invalidArgument) }
        for case .attachment(let file) in request.blocks where blobs[file.blob] == nil {
          throw refusal(.notFound)
        }
        try prove(request, in: words[1], device, op)
        return try accept(request, in: words[1], device, op)
      case ("views", "act"):
        guard let shown = views[words[1]]?.view else { throw refusal(.notFound) }
        let request = try read(ViewActRequest.self, body)
        guard request.rev == shown.rev else {
          throw refusal(.conflict, ["rev": .integer(Int64(shown.rev))])
        }
        if let holdsTaps, taps.count >= tapsBeforeHold {
          return try json(ViewActAnswer(held: holdsTaps))
        }
        taps.append(request)
        return try json(ViewActAnswer(messageId: id("msg"), runId: id("run"), seq: log.last?.seq))
      case ("views", let step): return try change(view: words[1], step, fields)
      case ("runs", "cancel"):
        guard let thread = runs[words[1]] else { throw refusal(.notFound) }
        if case .integer(let seen)? = fields["knownSeq"],
          isJoined(words[1], in: thread, since: Int(seen), but: device)
        {
          return try json(CancelAnswer(runId: words[1], stopped: false, reason: .newerMessage))
        }
        working[words[1]]?.cancel()
        // A run that has ended stays as it ended.
        if isActive(words[1]) { run(words[1], .cancelled, in: thread) }
        return try json(CancelAnswer(runId: words[1], stopped: true))
      case ("cards", "answer"):
        guard let card = cards.first(where: { $0.id == words[1] }) else { throw refusal(.notFound) }
        if card.body.isProvable, fields["session"] != nil {
          let reply = try read(CardAnswerRequest.self, body)
          if let proof = reply.session {
            try check(proof, op: op, thread: card.id, words: reply.answer, device)
          }
        }
        if card.state == .expired, try comesBack(card, fields["answer"], device) { break }
        try requireOpen(card)
        if putAway(card, fields["answer"], by: device) { break }
        if takeBack(card, fields["answer"]) { break }
        if case .draft(let draft) = card.body, case .object(let answer)? = fields["answer"],
          let done = try byHand(card, draft, answer, device)
        {
          return done
        }
        if case .signIn(let ask) = card.body, ask.of == .site {
          answered(site: card, fields["answer"], by: device)
          break
        }
        try answered(card, fields["answer"], device)
      case ("attention", "less"):
        let request = try read(AttentionLessRequest.self, body)
        attention.append(request)
        return try json(AttentionLessAnswer(word: request.word))
      case ("reminders", "dayparts"): return try json(hour(read(DayPartRequest.self, body), device))
      case ("reminders", "state"):
        return try json(remind(words, read(ReminderStateRequest.self, body), device))
      case ("finds", "noticing"):
        return try json(noticing(read(NoticingRequest.self, body), device))
      case ("finds", _) where words.count == 3:
        return try json(notice(words[1], read(FindStateRequest.self, body), device))
      case ("cards", "notify"):
        guard let card = cards.first(where: { $0.id == words[1] }) else { throw refusal(.notFound) }
        try requireOpen(card)
        let to = devices.keys.sorted().filter {
          $0 != device && !settings.silent.contains($0) && !settings.cannotApprove.contains($0)
        }
        return try json(
          CardNotifyAnswer(sent: to.map { DeviceTime(deviceId: $0, at: now().millis) }))
      case ("cards", "seen"):
        guard let card = cards.first(where: { $0.id == words[1] }) else { throw refusal(.notFound) }
        append(.cardSeen(CardSeen(card: card, deviceId: device)), in: card.threadId)
      case ("actions", "decision"):
        try decide(words[1], read(DecisionRequest.self, body), device)
        return try json(DecisionAnswer())
      case ("bots", "bots"): return try wish(read(NewBotRequest.self, body))
      case ("shared-bots", "shared-bots"):
        return try add(shared: read(SharedBotAddRequest.self, body))
      case ("proposals", "resolve") where newBots.waiting?.id == words[1]:
        return try makeBot(fields, by: device)
      case ("proposals", "resolve") where plugIns.all.contains { $0.proposalId == words[1] }:
        return try answerPlugIn(words[1], fields, by: device)
      case ("proposals", "resolve") where imports.holds(words[1]):
        return try answerImported(words[1], fields, by: device)
      case ("proposals", "resolve") where shippedOffers.contains { $0.id == words[1] }:
        if signedProposals.contains(words[1]), fields["decision"] == .string("accept") {
          guard fields["authority"] != nil else { throw refusal(.needsApproval) }
          guard case .proposal(let signed) = try owner(fields, [.proposal], device),
            signed.proposalId == words[1]
          else { throw refusal(.approvalMismatch) }
        }
        shippedOffers.removeAll { $0.id == words[1] }
        update.bots = update.bots?.map { one in
          var one = one
          one.offers.removeAll { $0 == words[1] }
          return one
        }
      case ("proposals", "resolve"):
        if let done = try answer(proposal: words[1], fields, by: device) { return done }
        guard let card = cards.first(where: { proposal(in: $0) == words[1] }) else {
          throw refusal(.notFound)
        }
        try requireOpen(card)
        // A change of the rules is signed as one, and only `/policy/confirm` takes that.
        if accessWaiting.contains(where: { $0.id == words[1] }) {
          guard fields["decision"] == .string("reject") else {
            throw refusal(.needsApproval, ["pendingId": .string(words[1])])
          }
          dropAccess(words[1])
        }
        if fields["decision"] == .string("accept") {
          guard case .proposal(let shown) = card.body else { throw refusal(.notFound) }
          let replaces = fields["confirmReplace"] == .bool(true)
          if signedProposals.contains(words[1]) || fields["authority"] != nil {
            guard case .proposal(let signed) = try owner(fields, [.proposal], device),
              signed.proposalId == words[1], signed.diffDigest == sha256Hex(shown.diff),
              signed.confirmReplace == replaces
            else { throw refusal(.approvalMismatch) }
          }
          guard shown.contradicts == nil || replaces else { throw refusal(.conflict) }
        }
        resolve(card.id, by: device)
        if countsLater, fields["authority"] != nil {
          return try json(["countsLater": JSONValue.bool(true)])
        }
      case ("policy", "confirm"):
        if let done = try change(words, fields, by: device) { return done }
        let grants: [SignedAuthority] = fields["grants"].flatMap(Lenient.decode) ?? []
        guard !grants.isEmpty else { throw refusal(.invalidArgument) }
        for grant in grants { try renew(grant, device) }
        if countsLater { throw refusal(.timeout, ["reason": .string("counts_later")]) }
      case ("automations", "enable"):
        guard case .automation(let signed) = try owner(fields, [.automation], device)
        else { throw refusal(.approvalMismatch) }
        if ideas?.sign(signed.items) == false { throw refusal(.approvalMismatch) }
      case ("automations", "state") where words.count == 4: ideas?.turnOff(words[2])
      case ("restore", "seen"):
        let request = try read(RestoreSeenRequest.self, body)
        guard let restored else { throw refusal(.notFound) }
        guard restored.id == request.restore else { throw refusal(.conflict) }
        lastRestore?.seen = true
      case ("memory", "purge"):
        guard case .purge(let signed) = try owner(fields, [.purge], device),
          fields["refs"] == .array(signed.refs.map(JSONValue.string))
        else { throw refusal(.approvalMismatch) }
      case ("memory", let act): return try remember(act, fields, op)
      case ("ways", _): return try decide(read(WaysRequest.self, body))
      case ("entities", let act): return try change(person: words[1], act, fields)
      case ("home", let name):
        if let done = try change(home: name, fields, by: device) { return done }
      case ("actions", "resolve"):
        guard case .resolve(let signed) = try owner(fields, [.resolve], device),
          signed.actionId == words[1]
        else { throw refusal(.approvalMismatch) }
      case ("features", let id):
        guard let at = features.firstIndex(where: { $0.id == id }) else { throw refusal(.notFound) }
        features[at].turn(try read(FeatureChange.self, body))
        return try json(features[at])
      case ("bots", "undo") where words.count == 5:
        let isIt = { (one: UpdateOfBot) in
          one.bot == words[1] && one.version == words[3] && one.state == .given
        }
        guard let at = update.bots?.firstIndex(where: isIt) else { throw refusal(.notFound) }
        update.bots?[at].state = .takenBack
        return try json(UpdateUndoAnswer())
      case ("update", "start"):
        let signed = try owner(fields, [.release], device)
        updates.append(signed)
        if case .release(let release) = signed, release.tonight == true {
          update.state = UpdateState(
            state: .tonight, at: now().millis, version: release.version, from: now().millis)
        }
      case ("update", "tonight"):
        guard update.state?.state == .tonight else { throw refusal(.notFound) }
        update.state = nil
      case ("update", "back"): updates.append(try owner(fields, [.rollback], device))
      case ("update", "again"):
        guard let version = update.again else { throw refusal(.notFound) }
        update.again = nil
        update.state = UpdateState(state: .installing, at: now().millis, version: version)
      case ("update", let name):
        guard let asides = update.aside, asides.contains(where: { $0.id == name }) else {
          throw refusal(.notFound)
        }
        let left = asides.filter { $0.id != name }
        update.aside = left.isEmpty ? nil : left
      case ("devices", "enrol"): return try enrol(read(EnrolRequest.self, body), by: device)
      case ("devices", "revoke"):
        let request = try read(RevokeRequest.self, body)
        if words[1] == device { try leave(request.about ?? []) }
        try drop(words[1])
        if request.stop == true { settings.work[words[1]] = nil }
        if request.lost == true { settings.lost.insert(words[1]) }
      case ("vault", "setup"):
        guard case .vaultSetup(let signed) = try owner(fields, [.vaultSetup], device) else {
          throw refusal(.approvalMismatch)
        }
        try room.setUp(signed)
        append(.vaultOpeners(VaultOpeners(change: .newKey)), in: nil)
      case ("vault", "ask"):
        let before = room.asks
        let answer = try room.ask(read(VaultAskRequest.self, body).ask, device)
        if room.asks != before { append(.vaultOpeners(VaultOpeners(change: .asked)), in: nil) }
        return try json(answer)
      case ("vault", "device"):
        guard case .vaultDevice(let signed) = try owner(fields, [.vaultDevice], device) else {
          throw refusal(.approvalMismatch)
        }
        try room.letIn(signed, by: device)
        append(.vaultOpeners(VaultOpeners(change: .letIn)), in: nil)
      case ("vault", "locks"): try room.stage(read(VaultLocksRequest.self, body).locks)
      case ("vault", "rekey"):
        guard case .vaultRekey(let signed) = try owner(fields, [.vaultRekey], device) else {
          throw refusal(.approvalMismatch)
        }
        try room.rekey(signed)
        append(.vaultOpeners(VaultOpeners(change: .newKey)), in: nil)
      case ("vault", "show"):
        guard case .vaultShow(let signed) = try owner(fields, [.vaultShow], device) else {
          throw refusal(.approvalMismatch)
        }
        try showUnseen(signed)
      case ("vault", "throw-away"):
        let said = try read(VaultThrowAwayRequest.self, body)
        guard
          VaultUnseen(items: said.items, digest: said.digest) == FakeVault.counted(room.notYours)
        else { throw refusal(.conflict) }
        room.notYours = []
      case ("vault", "put-back") where chipped[words[2]] == nil:
        try room.putBack(words[2], read(VaultPutBackRequest.self, body).words)
        append(.vaultRemoved(VaultRemoved(item: words[2], why: .forgotten)), in: nil)
      case ("vault", "choice"):
        if fields["authority"] == nil {
          try room.choose(words[2], read(VaultChoiceRequest.self, body))
        } else if case .vaultChoice(let signed) = try owner(fields, [.vaultChoice], device) {
          try room.choose(words[2], signed)
        }
        append(.vaultChanged(try room.chosen(words[2])), in: nil)
        return try json(vault(["vault", "items", words[2]], { _ in nil }, device))
      case ("vault", "forget") where chipped[words[2]] == nil:
        room.kept.remove(at: try room.index(words[2]))
        room.ways[words[2]] = nil
        append(.vaultRemoved(VaultRemoved(item: words[2], why: .forgotten)), in: nil)
        return try json(VaultForgetAnswer(tombstoneId: id("tmb"), backups: room.backups))
      case ("secrets", "vault"):
        let request = try read(VaultAddRequest.self, body)
        let answer = try add(request)
        let chip = answer.chip
        if let id = request.item?.cardId, let card = cards.first(where: { $0.id == id }) {
          try requireOpen(card)
          update(id) {
            if case .secretForm(var form) = $0.body {
              form.saved = chip
              $0.body = .secretForm(form)
            }
          }
          resolve(id, by: device)
        }
        if let words = request.words, let chip { say(words, chip, device, request.clientOpId) }
        return try json(answer)
      case ("secrets", _) where words[1] == "once" && words.count == 3:
        guard let card = cards.first(where: { $0.id == words[2] }) else { throw refusal(.notFound) }
        try requireOpen(card)
        update(card.id) {
          if case .secretForm(var form) = $0.body {
            form.given = true
            $0.body = .secretForm(form)
          }
        }
        resolve(card.id, by: device)
      case ("devices", "drop-approval"):
        let request = try read(DropApprovalRequest.self, body)
        guard words[1] == device, policy.keyId(of: device) == request.keyId else {
          throw refusal(.notFound)
        }
        _ = policy.drop(device)
        if request.hostInstalled == true { besideHost.insert(device) }
        return try json(["deviceId": device])
      case ("mandates", "pending"):
        return try json(redraw(read(MandatePendingRequest.self, body).draft))
      case ("mandates", "confirm"):
        try confirm(read(MandateConfirmRequest.self, body).selections, device)
      case ("mandates", "stop"):
        try changeMandate(words[1]) { [now] in
          ($0.state, $0.stoppedAt) = (.stopped, now().millis)
        }
      case ("mandates", "shrink"):
        let request = try read(MandateShrinkRequest.self, body)
        try changeMandate(words[1], at: request.baseRevision) { mandate in
          try mandate.lower(request)
          mandate.terms.removeAll { request.remove?.contains($0.grant.grantId) == true }
          if mandate.terms.isEmpty { (mandate.state, mandate.why) = (.suspended, "no_terms") }
        }
      case ("link", _): return try json(changeLink(words[1], fields, body, device))
      case ("health-days", _): return try json(changeHealth(words, fields, body, device))
      case ("accounts", "x-looked"):
        return try looked(at: words[1], read(XLookedRequest.self, body), by: device)
      case ("drafts", "prepare"): return try prepare(words[1], read(PrepareRequest.self, body))
      case ("bots", _): if let done = try change(bot: words, fields) { return done }
      case ("models", "choice"): return try choose(model: fields)
      case ("vault", _): if let done = try vaulted(words, body) { return done }
      default: if let done = try change(words, fields, by: device) { return done }
      }
      return Data("{}".utf8)
    }

    private func offers(on card: CardRecord) -> [MandateOffer] {
      switch card.body {
      case .mandate(let body): body.offers
      case .errand(let body): [body.offer].compactMap(\.self)
      default: []
      }
    }

    /// Another number on a sheet that waits, wherever it is shown, or an edit of one that is in force.
    private func redraw(_ draft: MandateDraft) throws -> MandateOffer {
      if let offer = try newNumbers(draft) {
        drafts.removeAll { $0.pendingId == offer.pendingId }
        drafts.append(offer)
        return offer
      }
      // A list that the owner writes on a page is drawn anew under its id, as often as they change it.
      if draft.everyday == true, draft.mandateId == nil {
        let offer = try newList(draft)
        drafts.removeAll { $0.pendingId == offer.pendingId }
        drafts.append(offer)
        return offer
      }
      var drawn: MandateOffer?
      func again(_ offer: MandateOffer) throws -> MandateOffer {
        guard offer.pendingId == draft.pendingId else { return offer }
        let made = try offer.redrawn(draft)
        drawn = made
        return made
      }
      drafts = try drafts.map(again)
      for card in cards where card.state == .open {
        var body = card.body
        switch body {
        case .mandate(var sheets):
          sheets.offers = try sheets.offers.map(again)
          body = .mandate(sheets)
        case .approval(var approval):
          approval.selection = try approval.selection.map(again)
          body = .approval(approval)
        default: continue
        }
        if body != card.body { update(card.id) { [body] in $0.body = body } }
      }
      if let drawn { return drawn }
      guard draft.pendingId == nil, let mandate = draft.mandateId else { throw refusal(.notFound) }
      let offer = try self.drawn(draft, over: mandate)
      drafts.append(offer)
      return offer
    }

    /// All of them or none. A card is done when none of its sheets waits any more.
    private func confirm(_ selections: [MandateSelection], _ device: DeviceId) throws {
      let open = cards.filter { $0.state == .open && !offers(on: $0).isEmpty }
      let waiting = drafts + open.flatMap { offers(on: $0) }
      var next = policy
      let signed = try selections.map { selection in
        guard let offer = waiting.first(where: { $0.pendingId == selection.pendingId }) else {
          throw refusal(.notFound)
        }
        return (
          try next.take(selection, as: offer, by: device, epoch: epoch, at: now().millis), offer
        )
      }
      guard !signed.isEmpty else { throw refusal(.invalidArgument) }
      policy = next
      for (sheet, offer) in signed { keep(sheet, offer) }
      let done = Set(selections.map(\.pendingId))
      drafts.removeAll { done.contains($0.pendingId) }
      for card in open where offers(on: card).allSatisfy({ done.contains($0.pendingId) }) {
        // The card of a form goes on until the form is over.
        if case .errand = card.body { continue }
        resolve(card.id, by: device)
      }
    }

    private func keep(_ sheet: MandateBody, _ offer: MandateOffer) {
      let view = MandateView(sheet, offer.terms.map(\.grant), at: now().millis)
      mandates.removeAll { $0.mandateId == view.mandateId }
      mandates.append(view)
      list(sheet, offer)
      tell(view)
    }

    private func tell(_ view: MandateView) {
      append(
        .mandateChanged(
          MandateChanged(
            mandateId: view.mandateId, bot: view.bot, space: view.space, revision: view.revision,
            state: view.state, notAfter: view.notAfter)), in: nil)
    }

    private func changeMandate(
      _ id: MandateId, at revision: Int? = nil, _ change: (inout MandateView) throws -> Void
    ) throws {
      guard let index = mandates.firstIndex(where: { $0.mandateId == id }) else {
        throw refusal(.notFound)
      }
      guard revision == nil || revision == mandates[index].revision else {
        throw refusal(.conflict)
      }
      try change(&mandates[index])
      mandates[index].revision += 1
      tell(mandates[index])
    }

    private func changeHealth(
      _ words: [String], _ fields: JSONObject, _ body: Data, _ device: String
    ) throws -> HealthState {
      let new: HealthState?
      switch words.last {
      case "kinds":
        guard case .healthKinds(let signed) = try owner(fields, [.healthKinds], device) else {
          throw refusal(.approvalMismatch)
        }
        new = health?.turnOn(signed)
      case "off": new = health?.turnOff()
      default: new = health?.take(try read(HealthDaysReport.self, body))
      }
      guard let new else { throw refusal(health == nil ? .notFound : .conflict) }
      tell(new)
      return new
    }

    /// As `daemon/src/link/choice.ts`.
    private func changeLink(
      _ what: String, _ fields: JSONObject, _ body: Data, _ device: String
    ) throws -> LinkView {
      guard var link else { throw refusal(.notFound) }
      switch what {
      case "choice":
        let request = try read(LinkChoiceRequest.self, body)
        let isThere =
          switch request.choice {
          case .own: link.ownOn == true
          case .free: link.freeOn
          default: true
          }
        guard request.rev == link.rev, isThere else { throw refusal(.conflict) }
        link.choice = request.choice
      case "more":
        let request = try read(LinkMoreRequest.self, body)
        guard request.rev == link.rev, var spend = link.spend, spend.month == request.month,
          spend.limit < spend.most
        else { throw refusal(.conflict) }
        spend.limit = min(spend.limit + 10_000_000_000, spend.most)
        (link.spend, link.spent) = (spend, spend.bytes >= spend.limit)
      default:
        guard case .linkRelay(let signed) = try owner(fields, [.linkRelay], device) else {
          throw refusal(.approvalMismatch)
        }
        let before = link.relays.first { $0.kind == .own }?.url
        link.billDay = signed.billDay
        if signed.url == nil || signed.url != before {
          link.relays.removeAll { $0.kind == .own }
          if let url = signed.url { link.relays.append(LinkRelay(kind: .own, url: url)) }
          (link.ownOn, link.spend, link.spent) = (signed.url.map { _ in false }, nil, false)
          let stays = link.choice == .free && before != nil && signed.url != nil
          link.choice = stays ? .free : .auto
        }
      }
      link.rev += 1
      set(link: link)
      return link
    }

    /// The last one that could answer says first whose the others are (R-541).
    private func leave(_ about: [WhoseDevice]) throws {
      let open = settings.inQuestion.filter { id in !about.contains { $0.deviceId == id } }
      if !open.isEmpty {
        throw refusal(
          .conflict,
          [
            "reason": .string("whose_first"),
            "devices": .array(
              open.map { .object(["id": .string($0), "name": .string(names[$0] ?? "")]) }),
          ])
      }
      for one in about where one.is == .notMe { try drop(one.deviceId) }
      settings.inQuestion.removeAll { id in
        about.contains { $0.deviceId == id && $0.is != .later }
      }
    }

    /// The owner asked this run something more on another device since `seq`.
    private func isJoined(
      _ run: RunId, in thread: ThreadId, since seq: Int, but device: DeviceId
    ) -> Bool {
      log.contains {
        guard $0.seq > seq, case .messageCreated(let new) = $0.payload else { return false }
        return new.message.threadId == thread && new.message.role == .owner
          && new.message.runId == run && new.message.deviceId != device
      }
    }

    /// The thread of a message of the owner. Anything else is refused, as the daemon does.
    @discardableResult
    private func said(_ id: MessageId?) throws -> ThreadId {
      guard let message = messages.first(where: { $0.id == id && $0.role == .owner }) else {
        throw refusal(.notFound)
      }
      return message.threadId
    }

    func proposal(in card: CardRecord) -> ProposalId? {
      if case .proposal(let body) = card.body { body.proposalId } else { nil }
    }

    func owner(
      _ fields: JSONObject, _ kinds: [SignedKind], _ device: DeviceId
    ) throws -> OwnerBody {
      try policy.owner(
        fields["authority"].flatMap(Lenient.decode), kinds, by: device, epoch: epoch,
        at: now().millis)
    }

    /// One signed grant of the open renewal card. The card is done with the last one.
    private func renew(_ signed: SignedAuthority, _ device: DeviceId) throws {
      guard case .grant(let body)? = try? parseSignedBody(signed.body, expected: [.grant]) else {
        throw refusal(.approvalMismatch)
      }
      for card in cards where card.state == .open {
        guard case .grantRenewal(var renewal) = card.body,
          let index = renewal.grants.firstIndex(where: { $0.body.grantId == body.grantId })
        else { continue }
        let offered = renewal.grants[index].body
        let covers =
          (offered.coversTainted ? [GrantSwitch.tainted] : [])
          + (offered.coversDisclosure ? [.disclosure] : [])
        try policy.take(signed, as: offered, covers: covers, by: device, at: now().millis)
        renewal.grants.remove(at: index)
        if renewal.grants.isEmpty {
          resolve(card.id, by: device)
        } else {
          update(card.id) { [renewal] in $0.body = .grantRenewal(renewal) }
        }
        return
      }
      throw refusal(.notFound)
    }

    /// Trust in a device ends: its keys, its streams, and a signed line of the ledger that every device keeps.
    public func drop(_ id: DeviceId) throws {
      guard devices.removeValue(forKey: id) != nil else { throw refusal(.notFound) }
      if room.wraps.removeValue(forKey: id) != nil {
        room.gone[id] = room.ownerPub
        append(.vaultOpeners(VaultOpeners(change: .left)), in: nil)
      }
      room.asks[id] = nil
      let refs = policy.drop(id)
      var entry = ClientEntry(kind: .device, id: id, refs: refs, proof: Proof(keyId: "", sig: ""))
      entry.proof = Proof(
        keyId: Wire.keyId(publicKey) ?? "", sig: try sign(proofText(entry), pair))
      let line = (missed.last?.n ?? 0) + 1
      missed.append(
        MissedEntry(kind: .device, id: id, refs: refs, proof: entry.proof, n: line))
      append(
        .deviceChanged(
          DeviceChanged(
            device: DeviceRecord(
              id: id, name: "Phone", kind: .phone, state: .revoked, revokedAt: now().millis,
              lastSeenAt: 0, canApprove: false, hostInstalled: false, presence: .offline),
            change: .revoked, proof: entry.proof, entry: entry)), in: nil)
      for socket in sockets.values where socket.device == id {
        socket.end(TransportError.closed(4401))
        sockets[socket.id] = nil
      }
    }

    /// The one answer that a card still takes when its time is over. What was asked stands on a new card then, and no
    /// signature of the old one counts for it.
    private func comesBack(_ card: CardRecord, _ answer: JSONValue?, _ device: DeviceId) throws
      -> Bool
    {
      guard case .object(let said)? = answer else { return false }
      var fresh = card
      switch card.body {
      case .approval(var body) where said["action"] == .string("ask_again"):
        body.expiresAt = now().addingTimeInterval(60 * 60).millis
        fresh.body = .approval(body)
      case .draft(var body) where said["action"] == .string("reopen"):
        (body.state, body.rev) = (.open, body.rev + 1)
        fresh.body = .draft(body)
      default: return false
      }
      (fresh.id, fresh.state) = (id("crd"), .open)
      resolve(card.id, by: device)
      add(card: fresh)
      return true
    }

    private func requireOpen(_ card: CardRecord) throws {
      guard card.state == .open else {
        throw refusal(
          .conflict,
          [
            "resolvedBy": .string(card.resolvedBy ?? ""),
            "resolvedAt": .integer(Int64(card.resolvedAt ?? 0)),
          ])
      }
    }

    private func answered(_ card: CardRecord, _ answer: JSONValue?, _ device: String) throws {
      if try inCall(card, answer) { return }
      if case .question(let question) = card.body {
        guard case .object(let fields)? = answer, fields.count == 1 else {
          throw refusal(.invalidArgument)
        }
        switch (fields["option"], fields["text"]) {
        case (.string(let option)?, nil) where question.options?.contains(option) == true: break
        case (nil, .string(let text)?) where question.allowFreeText && !text.isEmpty: break
        default: throw refusal(.invalidArgument)
        }
      }
      guard case .draft(var draft) = card.body, case .object(let fields)? = answer,
        case .string(let action)? = fields["action"], action != "discard"
      else {
        resolve(card.id, by: device)
        return
      }
      if case .integer(let rev)? = fields["rev"], Int(rev) != draft.rev { throw refusal(.conflict) }
      if action == "edit", case .string(let text)? = fields["text"] { draft.text = text }
      if action == "signature", case .bool(let on)? = fields["on"] { draft.withSignature = on }
      draft.rev += 1
      update(card.id) { [draft] in $0.body = .draft(draft) }
    }

    private func accept(
      _ request: MessageRequest, in thread: ThreadId, _ device: String, _ op: String
    ) throws -> Data {
      let asked = asks(request, in: thread)
      let run = asked.first?.run ?? id("run")
      let message = MessageRecord(
        id: id("msg"), threadId: thread, role: .owner, source: .owner, blocks: request.blocks,
        deviceId: device, clientOpId: op, runId: run, origin: .owner,
        beside: asked.isEmpty ? nil : true, createdAt: now().millis)
      add(message: message)
      // Whoever writes in a talk that sleeps has it back.
      if var talk = threads.first(where: { $0.id == thread }), talk.asleepUntil != nil {
        talk.asleepUntil = nil
        change(talk)
      }
      for one in asked { come(one, to: message) }
      let key = "unsent:\(thread)"
      if let rev = request.composerRev, let entry = state[key], entry.rev == rev {
        store(key, .null, device)
      }
      if asked.isEmpty { runs[run] = thread }
      if let script {
        for one in asked.isEmpty ? [run] : asked.map(\.run) {
          working[one] = Task { await script(self, message, one) }
        }
      }
      return try json(MessageAccepted(messageId: message.id, runId: run, seq: log.last?.seq ?? 0))
    }

    /// As `daemon/src/gateway/open-thread.ts`.
    private func goesOn(
      from id: MessageId, _ request: ThreadRequest
    ) throws -> (fork: ThreadFork, title: String, privateTo: DeviceId?) {
      guard let message = messages.first(where: { $0.id == id }),
        [.owner, .bot].contains(message.role), !message.blocks.isEmpty,
        let thread = threads.first(where: { $0.id == message.threadId }),
        let seq = log.last(where: {
          if case .messageCreated(let made) = $0.payload { made.message.id == id } else { false }
        })?.seq
      else { throw refusal(.notFound) }
      guard !unread.contains(id) else { throw refusal(.conflict) }
      guard thread.bot == request.bot, thread.space == request.space else {
        throw refusal(.invalidArgument)
      }
      return (
        ThreadFork(threadId: thread.id, messageId: id, seq: seq), thread.title, thread.privateTo
      )
    }

    private func decide(_ action: ActionId, _ request: DecisionRequest, _ device: String) throws {
      let card = cards.last {
        if case .approval(let body) = $0.body { body.actionId == action } else { false }
      }
      var offer = prepared[action]
      if let card, case .approval(let body) = card.body {
        try requireOpen(card)
        offer = FakePolicy.Offer(body, run: card.runId)
      }
      guard let offer else { throw refusal(.notFound) }
      let sheet = try policy.decide(
        action, offer, request, by: device, epoch: epoch, at: now().millis, isActive: isActive)
      if let sheet, let selection = offer.selection { keep(sheet, selection) }
      prepared[action] = nil
      append(
        .approvalResolved(
          ApprovalResolved(actionId: action, decision: request.decision, deviceId: device)),
        in: card?.threadId)
      let isRefused = request.decision == .deny || request.decision == .never
      append(
        .actionState(
          ActionStateChanged(actionId: action, state: isRefused ? .refused : .confirmed)),
        in: card?.threadId)
      if let card { resolve(card.id, by: device) }
    }

    /// The posts of a text for X, as `daemon/src/outbound/series.ts` makes them. Nil: it is one post.
    private func series(
      of request: PrepareRequest, first answer: PrepareAnswer
    ) throws -> PreparedSeries? {
      let texts = partsOfSeries(request.text)
      guard texts.count > 1, let account = answer.content.target["account"] else { return nil }
      var members: [PreparedPart] = []
      for text in texts {
        var content = answer.content
        content.payloadSha256 = sha256Hex(text)
        if let before = members.last {
          content.target = [
            "channel": .string("x"), "account": account, "attachments": .array([]),
            "follows": .string(before.actionId),
          ]
        }
        members.append(
          PreparedPart(
            actionId: members.isEmpty ? answer.actionId : id("act"), content: content, text: text,
            digest: try actionDigest(content)))
      }
      return PreparedSeries(seriesId: id("ser"), members: members)
    }

    private func prepare(_ draft: DraftId, _ request: PrepareRequest) throws -> Data {
      try requireNotOpen(draft)
      guard case .object(let target) = try value(request.target) else {
        throw refusal(.invalidArgument)
      }
      let text = signsDraftsWith.map { "\(request.text)\n\n\($0)" } ?? request.text
      var content = ActionContent(
        tool: "draft_message", operation: "send", bot: "sage", space: "personal", machine: "host",
        binding: 1, target: target, payloadSha256: sha256Hex(text))
      alterPrepared?(&content)
      var answer = PrepareAnswer(
        actionId: id("act"), content: content, text: text,
        digest: try actionDigest(content), expiresAt: now().millis + 3_600_000, epoch: epoch,
        policyVersion: 3, floor: true,
        rules: .array([]), choices: [.once, .deny], covers: [], earlier: [], flags: [])
      if case .x = request.target { answer.series = try series(of: request, first: answer) }
      if let first = answer.series?.members.first {
        (answer.content, answer.text, answer.digest) = (first.content, first.text, first.digest)
      }
      alterPrepareAnswer?(&answer)
      prepared[answer.actionId] = FakePolicy.Offer(answer)
      if !keepsDraftsQuiet {
        for card in cards where card.state == .open {
          guard case .draft(var body) = card.body, body.draftId == draft, body.rev == request.rev
          else { continue }
          if !body.text.utf8.elementsEqual(request.text.utf8) || body.target != request.target {
            body.rev += 1
            body.text = request.text
            body.target = request.target
            (body.state, body.actionId) = (.open, nil)
            update(card.id) { [body] in $0.body = .draft(body) }
          }
          (body.state, body.actionId) = (.prepared, answer.actionId)
          update(card.id) { [body] in $0.body = .draft(body) }
          break
        }
      }
      return try json(answer)
    }

    /// As `daemon/src/gateway/state.ts`.
    private func putState(_ key: String, _ put: StatePut, _ device: String) throws -> Data {
      let stored = state[key]
      let parts = key.split(separator: ":").map(String.init)
      guard key == "roster" || (parts.count == 2 && ["read", "unsent"].contains(parts[0])) else {
        throw refusal(.invalidArgument)
      }
      if parts.count == 2, !threads.contains(where: { $0.id == parts[1] }) {
        throw refusal(.notFound)
      }
      if parts[0] == "read" {
        guard let mark: ReadMark = Lenient.decode(put.value), mark.seq <= log.last?.seq ?? 0 else {
          throw refusal(.invalidArgument)
        }
        let old: ReadMark? = stored.flatMap { Lenient.decode($0.value) }
        if mark.seq > (old?.seq ?? 0) { store(key, put.value, device) }
      } else if stored?.rev ?? 0 != put.baseRev {
        guard let stored, stored.value == put.value else {
          throw refusal(
            .conflict,
            ["rev": .integer(Int64(stored?.rev ?? 0)), "value": stored?.value ?? .null])
        }
      } else {
        if parts[0] == "unsent", put.value != .null {
          guard let words: UnsentText = Lenient.decode(put.value),
            words.text.utf16.count <= 100_000,
            words.attachments.count <= 100
          else { throw refusal(.invalidArgument) }
          guard words.attachments.allSatisfy({ blobs[$0.blob] != nil }) else {
            throw refusal(.notFound)
          }
        }
        if settings.keepsDraftsApart, parts[0] == "unsent" {
          return try json(
            StatePutAnswer(
              rev: stored?.rev ?? 0, stateSeq: stateSeq, value: put.value, localOnly: true))
        }
        store(key, put.value, device)
      }
      let entry = state[key]
      return try json(
        StatePutAnswer(
          rev: entry?.rev ?? 0, stateSeq: entry?.stateSeq ?? stateSeq, value: entry?.value ?? .null)
      )
    }

    public func store(_ key: String, _ value: JSONValue, _ device: String) {
      stateSeq += 1
      let entry = OwnerStateEntry(
        key: key, rev: (state[key]?.rev ?? 0) + 1, stateSeq: stateSeq, deviceId: device,
        at: now().millis, value: value)
      state[key] = entry
      if !keepsStateQuiet { say(LiveFrame(at: now().millis, payload: .stateChanged(entry))) }
    }

    private func snapshot() -> Snapshot {
      Snapshot(
        epoch: epoch, seq: log.last?.seq ?? 0, stateSeq: stateSeq, ledgerN: missed.last?.n ?? 0,
        missed: missed, nextExpectedAt: .null, paused: settings.isPaused, threads: threads,
        messages: messages, bots: bots, inbox: inbox, cards: cards.filter { $0.state == .open },
        runs: activeRuns, state: Array(state.values), next: .null)
    }

    private var activeRuns: [SnapshotRun] {
      runs.keys.filter(isActive).sorted().map {
        SnapshotRun(threadId: runs[$0]!, startedAt: startedAt[$0] ?? 0, run: active[$0]!)
      }
    }

    /// The messages come in parts and everything else in the first one.
    private func snapshot(part: Int) throws -> Data {
      if part > 0, losesSnapshot {
        losesSnapshot = false
        throw refusal(.snapshotRequired)
      }
      var whole = snapshot()
      let all = whole.messages
      let start = part == 0 ? 0 : min(part * partSize, all.count)
      whole.messages = Array(all[start...].prefix(partSize))
      if part > 0 {
        (whole.threads, whole.bots, whole.cards) = ([], [], [])
        (whole.runs, whole.state) = ([], [])
      }
      let isLast = start + whole.messages.count == all.count
      if !isLast { whole.next = .value("\(part + 1)") }
      return try json(whole)
    }

    // MARK: Pairing

    private func complete(_ body: Data) throws -> Data {
      let signed = try read(SignedPairing.self, body)
      if let pairing = try? parseCanonical(signed.body, as: PairingBody.self, whole: true),
        pairing.kind == "pairing"
      {
        guard claim == nil, pairing.code == code,
          verifySignature(signed.body, signed.signature, pairing.signPub)
        else { throw refusal(.notFound) }
        let silent = pairing.rePair.flatMap { successors[$0.deviceId] }
        guard !devices.contains(where: { $0.value == pairing.signPub && $0.key != silent }) else {
          throw refusal(.conflict)
        }
        if let again = pairing.rePair {
          guard again.epoch < epoch, former[again.deviceId]?.signPub == pairing.signPub else {
            throw refusal(.conflict)
          }
          rePairs.append(again)
        }
        let device = id("dev")
        claim = Claim(
          key: pairing.signPub, approval: pairing.approvePub, id: device,
          former: pairing.rePair?.deviceId)
        return try json(
          PairCompleteAnswer(
            deviceId: device,
            sixDigits: Wire.sixDigits(daemonPub: publicKey, signPub: pairing.signPub),
            daemonPub: publicKey, hosted: hosted.map { _ in true }, fresh: hosted?.isFresh,
            operatorName: hosted?.operatorName))
      }
      let reply = try parseCanonical(signed.body, as: PairingAnswer.self, whole: true)
      guard let waiting = claim, waiting.id == reply.deviceId,
        verifySignature(signed.body, signed.signature, waiting.key)
      else { throw refusal(.notFound) }
      guard !waiting.said else { throw refusal(.conflict) }
      if reply.match {
        claim?.said = true
        enrolClaimed()
      } else {
        claim = nil
      }
      return try json(PairCompleteAnswer())
    }

    private var installation: InstallationView {
      InstallationView(
        hosted: hosted != nil, fresh: hosted?.isFresh ?? false,
        notice: hosted == nil ? .none : hosted?.signed == nil ? .pending : .signed,
        noticeVersion: 1, minNoticeVersion: 1, operatorName: hosted?.operatorName,
        level: hosted.map { _ in .green }, push: .off, operatorActs: [])
    }

    private func proven(_ asked: RecoveryProofRequest) throws -> RecoveryProofAnswer {
      guard let claim, claim.key == asked.signPub, let hosted else { throw refusal(.notFound) }
      if hosted.isFresh || isProven { return RecoveryProofAnswer(needed: false) }
      guard let macKey = hosted.macKey else {
        throw refusal(.conflict, ["reason": .string("no_recovery_key")])
      }
      guard let proof = asked.proof else {
        return RecoveryProofAnswer(needed: true, challenge: Self.challenge)
      }
      let right = try recoveryProof(
        macKey, challenge: Self.challenge, daemonKeyHash: Wire.keyHash(publicKey) ?? "",
        signPub: asked.signPub)
      guard proof == right else { throw refusal(.unauthenticated) }
      isProven = true
      enrolClaimed()
      return RecoveryProofAnswer(needed: false)
    }
    private var needsProof: Bool { hosted?.isFresh == false && !isProven }

    /// Both sides have said yes. The device may never hear of it.
    private func enrolClaimed() {
      guard let claim, claim.said, macSaysYes == true, !needsProof, devices[claim.id] == nil
      else { return }
      enrol(claim.id, signPub: claim.key, approvePub: claim.approval)
      if epoch > 1 { needsLedger.insert(claim.id) }
      guard let before = claim.former else { return }
      if let silent = successors[before] { devices[silent] = nil }
      successors[before] = claim.id
    }

    /// The first word of a device that took the place of one from before a restore: its old secret serves nobody now.
    private func called(_ device: DeviceId) {
      guard let before = successors.first(where: { $0.value == device })?.key else { return }
      (successors[before], former[before]) = (nil, nil)
    }

    private func pairStatus(_ device: String) throws -> Data {
      if let claim, Wire.keyId(claim.key) == device {
        guard claim.said, let macSaysYes else { throw refusal(.pairingPending) }
        guard macSaysYes else {
          self.claim = nil
          throw refusal(.notFound)
        }
      }
      guard let id = devices.first(where: { Wire.keyId($0.value) == device })?.key else {
        throw refusal(.pairingPending)
      }
      let (tag, place) = offered[id] ?? (nil, nil)
      return try json(
        PairStatus(
          deviceId: id, epoch: epoch, daemonPub: publicKey, hostTag: tag, link: place))
    }

    // MARK: The stream

    fileprivate func openAnywhere(_ request: WireRequest) async throws -> any Socket {
      guard let named = Self.named(String(request.path.dropFirst("/v1".count))) else {
        return try open(request)
      }
      guard let tryOut, tryStatus.id == named.copy else { throw TransportError.closed(1001) }
      return try await tryOut.open(request, signedBy: pair.rawRepresentation)
    }

    /// `signedBy`: the key of the daemon through which it is reached, where that is another one.
    private func open(_ request: WireRequest, signedBy other: Data? = nil) throws -> any Socket {
      if let unreachable { throw unreachable }
      let pair = try other.map { try P256.Signing.PrivateKey(rawRepresentation: $0) } ?? pair
      let device = request.headers["X-Xinu-Device"] ?? ""
      if let body = refusals["/stream"], body.code == .deviceRevoked {
        throw TransportError.closed(4401)
      }
      guard let pub = devices[device] else { throw TransportError.closed(4401) }
      called(device)
      let challenge = Wire.nonce()
      let proof = Wire.answer(
        nonce: request.headers["X-Xinu-Nonce"] ?? "", status: 101, bodyDigest: sha256Hex(Data()))
      let headers = impostor || !signsStream ? [:] : ["x-xinu-daemon-sig": try sign(proof, pair)]
      let first = #"{"challenge":"\#(challenge)"}"#
      let toComputer = Daemon.prefix + "/computer/"
      if request.path.hasPrefix(toComputer) {
        let computer = String(request.path.dropFirst(toComputer.count))
        guard computers.contains(where: { $0.info.id == computer }) else {
          throw TransportError.closed(4404)
        }
        let socket = FakeSocket(device, headers) { [weak self] socket, text in
          await self?.heard(socket, text, at: computer, challenge, pub)
        }
        socket.push(first)
        return socket
      }
      let toCalls = Daemon.prefix + "/calls/"
      if request.path.hasPrefix(toCalls), request.path.hasSuffix("/sound") {
        let call = String(request.path.dropFirst(toCalls.count).dropLast("/sound".count))
        let socket = FakeSocket(device, headers) { [weak self] socket, text in
          await self?.hears(socket, text, in: call, challenge, pub)
        }
        socket.push(first)
        return socket
      }
      let isForNotices = request.path.hasSuffix("/notices")
      let socket = FakeSocket(device, headers) { [weak self] socket, text in
        if isForNotices {
          await self?.listen(socket, text, challenge, pub)
        } else {
          await self?.join(socket, text, challenge, pub)
        }
      }
      if !isForNotices { openings += 1 }
      if !isMuteOnStreams { socket.push(first) }
      return socket
    }

    private func listen(_ line: FakeSocket, _ text: String, _ challenge: String, _ pub: String) {
      if let got = try? read(NoticeGot.self, Data(text.utf8)) { return gotNotices.append(got.id) }
      guard let hello = try? read(StreamHello.self, Data(text.utf8)),
        verifySignature(
          Wire.stream(
            challenge: challenge, epoch: hello.epoch, after: hello.after, protocol: hello.protocol),
          hello.signature, pub)
      else { return line.end(TransportError.closed(1008)) }
      line.push(#"{"type":"ping","at":\#(now().millis)}"#)
      listeners[line.id] = line
    }

    private func join(
      _ socket: FakeSocket, _ text: String, _ challenge: String, _ pub: String
    ) async {
      guard let hello = try? read(StreamHello.self, Data(text.utf8)) else {
        if let frame = try? read(StreamPresence.self, Data(text.utf8)) {
          if holdsNextPresence {
            holdsNextPresence = false
            await withCheckedContinuation { held.append($0) }
          }
          guard sockets[socket.id] != nil, !socket.isClosed else { return }
          presence.append(frame)
          // Like PresenceBook, grant a screen only when a socket becomes the foreground.
          let previous = foreground[socket.device]
          foreground[socket.device] = frame.presence == .active ? socket.id : nil
          if frame.presence == .active, previous != socket.id {
            let screen = UUID().uuidString.lowercased()
            socket.push(#"{"type":"ping","at":\#(now().millis),"lookScreen":"\#(screen)"}"#)
          }
        }
        // A client says this as soon as it is live.
        switch broken {
        case .closes: socket.end(TransportError.closed(4409))
        case .leavesAGap:
          let event = EventFrame(
            seq: (log.last?.seq ?? 0) + 2, at: now().millis,
            payload: .systemResumed(PausedOrResumed(by: "dev_2")))
          if let text = try? self.text(event) { socket.push(text) }
        default: break
        }
        return
      }
      ranges.stream = hello.protocol
      guard isSigned(hello, challenge, pub) else {
        socket.end(TransportError.closed(4401))
        return
      }
      if let body = refusals["/stream"], body.tooOld != nil {
        if let body = try? self.text(body) { socket.push(body) }
        socket.end(TransportError.closed(4426))
        return
      }
      guard hello.epoch == epoch, hello.after + 1 >= oldest else {
        if let body = try? self.text(refusal(.snapshotRequired).body) { socket.push(body) }
        socket.end(TransportError.closed(4409))
        return
      }
      for (key, value) in changesWhileOpening { store(key, value, "dev_2") }
      changesWhileOpening = [:]
      socket.push(#"{"type":"ping","at":\#(now().millis)}"#)
      for event in log where event.seq > hello.after {
        if let text = try? self.text(event) { socket.push(text) }
      }
      sockets[socket.id] = socket
    }

    /// What every socket begins with.
    func isSigned(_ hello: StreamHello, _ challenge: String, _ pub: String) -> Bool {
      let signed = Wire.stream(
        challenge: challenge, epoch: hello.epoch, after: hello.after, protocol: hello.protocol)
      return verifySignature(signed, hello.signature, pub)
    }

    // MARK: JSON

    func json(_ value: some Encodable) throws -> Data { try JSONEncoder().encode(value) }
    private func text(_ value: some Encodable) throws -> String {
      String(decoding: try json(value), as: UTF8.self)
    }
    func value(_ value: some Encodable) throws -> JSONValue {
      try JSONDecoder().decode(JSONValue.self, from: json(value))
    }
    func read<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
      do { return try JSONDecoder().decode(type, from: data) } catch {
        throw refusal(.invalidArgument)
      }
    }
  }

  public final class FakeWay: NetworkReport {
    public init() {}
    private let state = Mutex(
      (
        path: PathState.open, isCostly: false, carriesOn: false,
        watchers: [AsyncStream<PathState>.Continuation]()
      ))
    /// As over mobile data.
    public var isCostly: Bool {
      get { state.withLock { $0.isCostly } }
      set { state.withLock { $0.isCostly = newValue } }
    }
    /// As to a host with a name, where the system goes on with uploads. Asked when a workspace opens.
    public var carriesOn: Bool {
      get { state.withLock { $0.carriesOn } }
      set { state.withLock { $0.carriesOn = newValue } }
    }
    public var path: PathState { state.withLock { $0.path } }
    public var changes: AsyncStream<PathState> {
      let (stream, continuation) = AsyncStream.makeStream(of: PathState.self)
      state.withLock { $0.watchers.append(continuation) }
      return stream
    }
    /// Another network, and what is known of the way over it.
    public func change(to path: PathState = .open) {
      state.withLock {
        $0.path = path
        for watcher in $0.watchers { watcher.yield(path) }
      }
    }
  }

  /// How uploads go on the line between the app and the daemon.
  public struct FakeLine: Sendable {
    /// The next uploads break off after this part of their bytes. The daemon keeps nothing of them.
    public var cuts: [Double] = []
    /// Uploads stop here until `letFilesGo`.
    public var isHeld = false
    /// How many were on their way at once, at most, and how many began.
    public internal(set) var most = 0
    public internal(set) var begun = 0
    /// When each of them was signed, in the order in which they began.
    public internal(set) var signedAt: [Millis] = []
    var now = 0
  }

  extension Workspace {
    var usesFakeTransport: Bool { way is FakeTransport }
  }

  private struct FakeTransport: Transport {
    let daemon: FakeDaemon
    var path: PathState { daemon.way.path }
    var pathChanges: AsyncStream<PathState> { daemon.way.changes }
    var isCostly: Bool { daemon.way.isCostly }
    var carriesOn: Bool { daemon.way.carriesOn }
    func send(_ request: WireRequest) async throws -> WireAnswer {
      let answer = try await daemon.take(request)
      if let limit = request.largestAnswer, answer.body.count > limit {
        throw AnswerTooLarge(size: answer.body.count)
      }
      return answer
    }
    func open(_ request: WireRequest) async throws -> any Socket {
      try await daemon.openAnywhere(request)
    }

    func upload(
      _ request: WireRequest, _ file: Store.OwnFile, name: String, nonce: String,
      share: @escaping @Sendable (Double) -> Void
    ) async throws -> (answer: WireAnswer, nonce: String) {
      let request = WireRequest(
        method: request.method, path: request.path, headers: request.headers,
        body: try WireBody(file))
      try await daemon.carry(request, share)
      do {
        let answer = try await daemon.take(request)
        await daemon.carried()
        return (answer, nonce)
      } catch {
        await daemon.carried()
        throw error
      }
    }
    func endUpload(_ name: String) {}
  }

  final class FakeSocket: Socket {
    let id = UUID()
    let device: DeviceId
    private let stream: AsyncThrowingStream<SocketMessage, any Error>
    private let continuation: AsyncThrowingStream<SocketMessage, any Error>.Continuation
    private let onText: @Sendable (FakeSocket, String) async -> Void
    private let headers: [String: String]
    private let closed = Mutex(false)

    init(
      _ device: DeviceId, _ headers: [String: String],
      _ onText: @escaping @Sendable (FakeSocket, String) async -> Void
    ) {
      self.device = device
      self.headers = headers
      (stream, continuation) = AsyncThrowingStream.makeStream()
      self.onText = onText
    }

    func header(_ name: String) -> String? { headers[name] }
    func push(_ text: String) { continuation.yield(.text(text)) }
    func push(_ data: Data) { continuation.yield(.bytes(data)) }
    func end(_ error: any Error) { continuation.finish(throwing: error) }
    func send(_ text: String) async throws { await onText(self, text) }
    /// As that of a URL session, it does not notice that its caller was cancelled. Only `close` ends the wait.
    func receive() async throws -> String {
      switch try await next() {
      case .text(let text): text
      case .bytes(let data): String(decoding: data, as: UTF8.self)
      }
    }
    func next() async throws -> SocketMessage {
      try await Task { [stream] in
        for try await message in stream { return message }
        throw TransportError.hostSilent
      }.value
    }
    func close() {
      closed.withLock { $0 = true }
      continuation.finish()
    }
    /// By the app. The daemon ends one with `end`.
    var isClosed: Bool { closed.withLock { $0 } }
  }

  extension CardRecord.Body {
    /// Whose answer the daemon holds to the proof of an open app: a question, and in which house something is meant.
    fileprivate var isProvable: Bool {
      switch self {
      case .question: true
      case .house(let card): card.ask?.kind == .house
      default: false
      }
    }
  }

  extension FeatureState {
    fileprivate mutating func turn(_ change: FeatureChange) {
      if change.bot == nil { on = change.on }
      for index in bots.indices where change.bot == nil || bots[index].bot == change.bot {
        bots[index].on = change.on
      }
    }
  }
#endif
