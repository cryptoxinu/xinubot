#if DEBUG
  import Foundation
  import Synchronization
  import XinuCards
  import XinuCompat
  import XinuFeatures
  import XinuPlatform
  import XinuProtocol
  import XinuSecurity
  import XinuSigning
  import XinuStore
  import XinuSync
  import XinuVerify

  /// The app on a daemon in its own process, with invented bots and talks. For the simulator, the UI tests and the
  /// screenshots.
  @MainActor
  public final class Demo {
    /// What the app starts with.
    public enum Scenario: Equatable, Sendable {
      case talks
      case empty
      case unpaired
      /// Paired a moment ago: one bot, no talk, and nothing is set up. `new` is not even paired.
      case fresh
      case new
      /// Atlas was taught a trip search, and has picked up one thing by itself.
      case tasks
      /// Under an answer: a newer password, one in other people's words, and a rule that one bot has of its own.
      case receipts
      /// Rows of a tracker behind a table, with what was changed in them, and values to tick.
      case tracker
      /// A screen of the design with its own talk.
      case scene(String)
      /// One thread with the first sample of a kind, or with all of them, the hostile ones included.
      case card(CardKind)
      case cards(CardKind)

      /// Nil when nobody asked for the demo.
      public init?(_ name: String) {
        switch name {
        case "talks": self = .talks
        case "empty": self = .empty
        case "unpaired": self = .unpaired
        case "fresh": self = .fresh
        case "new": self = .new
        case "tasks": self = .tasks
        case "receipts": self = .receipts
        case "tracker": self = .tracker
        case _ where name.hasPrefix("scene."): self = .scene(String(name.dropFirst(6)))
        case _ where name.hasPrefix("card."):
          self = .card(CardKind(rawValue: String(name.dropFirst(5))))
        case _ where name.hasPrefix("cards."):
          self = .cards(CardKind(rawValue: String(name.dropFirst(6))))
        default: return nil
        }
      }
    }

    /// What goes wrong from the start, by the names that a UI test puts into the environment.
    public struct Trouble: OptionSet, Sendable {
      public let rawValue: Int
      public init(rawValue: Int) { self.rawValue = rawValue }
      /// The person at the Mac says no to the six digits, or nothing.
      public static let macSaysNo = Trouble(rawValue: 1)
      public static let macIsSilent = Trouble(rawValue: 2)
      /// Another program answers in place of the daemon.
      public static let impostor = Trouble(rawValue: 4)
      public static let noInternet = Trouble(rawValue: 8)
      /// The first answers get lost after the daemon did what was asked.
      public static let lostAnswers = Trouble(rawValue: 16)
      /// The enrolled face changed.
      public static let otherFace = Trouble(rawValue: 32)
      /// The code on the Mac has been used, or its time is over.
      public static let oldCode = Trouble(rawValue: 64)
      /// What an earlier pairing left goes only at the second try.
      public static let stuckData = Trouble(rawValue: 128)
      /// There is internet, and no way to the Mac.
      public static let noWay = Trouble(rawValue: 256)

      /// The Mac was there, and then goes to sleep.
      public static let goesAway = Trouble(rawValue: 512)
      /// The first list never comes, as over a very slow line.
      public static let slowList = Trouble(rawValue: 1024)
      /// Another device is let in while the app is open.
      public static let newDevice = Trouble(rawValue: 2048)
      /// The phone belongs to a Mac before this one, with words that were not sent, and this one cannot prove anything.
      public static let anotherMac = Trouble(rawValue: 4096)
      /// The owner has not said yet whose the new device is, and no other could ask.
      public static let whose = Trouble(rawValue: 8192)
      /// The Mac is gone for good, and the other one was made from its backup.
      public static let replacedMac = Trouble(rawValue: 16384)
      /// The other one was made from its backup, and the first still answers.
      public static let twoMacs = Trouble(rawValue: 32768)
      /// The backup of which the other one was made has no talk with the first bot yet.
      public static let oldBackup = Trouble(rawValue: 65536)
      /// Xinu Bot did not come up on the first Mac, and it says so.
      public static let earlierDown = Trouble(rawValue: 131072)
      /// The app stands on the Mac that Xinu Host runs on.
      public static let hostHere = Trouble(rawValue: 262144)
      /// The disk of this Mac is not encrypted.
      public static let openDisk = Trouble(rawValue: 524288)
      /// The owner chose that nothing goes over the free relay.
      public static let ownOnly = Trouble(rawValue: 1_048_576)
      /// Touch ID cannot be reached for now.
      public static let closedLid = Trouble(rawValue: 2_097_152)
      /// Another device let this one in, and the owner has not said yet that it is theirs.
      public static let inQuestion = Trouble(rawValue: 4_194_304)
      /// Xinu Host does not answer, so what the owner signs counts later.
      public static let countsLater = Trouble(rawValue: 8_388_608)
      /// A picked photo lies in iCloud and does not come.
      public static let stuckPhoto = Trouble(rawValue: 16_777_216)

      /// The backup came back on another Mac, one device was lost, and another asks to be let into the vault.
      public static let restored = Trouble(rawValue: 65536)

      private static let names: [String: Trouble] = [
        "mac-says-no": .macSaysNo, "mac-is-silent": .macIsSilent, "impostor": .impostor,
        "no-internet": .noInternet, "no-way": .noWay, "lost-answers": .lostAnswers,
        "other-face": .otherFace,
        "old-code": .oldCode, "stuck-data": .stuckData, "goes-away": .goesAway,
        "slow-list": .slowList, "new-device": .newDevice,
        "another-mac": .anotherMac, "whose": .whose, "restored": .restored,
        "replaced-mac": .replacedMac, "two-macs": .twoMacs,
        "old-backup": .oldBackup, "earlier-down": .earlierDown, "host-here": .hostHere,
        "open-disk": .openDisk,
        "own-only": .ownOnly, "closed-lid": .closedLid, "in-question": .inQuestion,
        "counts-later": .countsLater, "stuck-photo": .stuckPhoto,
      ]

      public init(_ text: String) {
        self = text.split(separator: ",").reduce(into: []) {
          $0.formUnion(Self.names[String($1)] ?? [])
        }
      }
    }

    public let daemon: FakeDaemon
    /// Knows nothing of this device, unless it was made from the backup of the first.
    public let otherMac = FakeDaemon(host: "other.example.net")
    public let client: Client
    public let vault: SoftwareVault
    public let identities = MemoryIdentityStore()
    public let notifier = TestNotifier()
    public let links = TestLinks()
    /// Made-up days. Nothing is read of them before the owner switches it on.
    public let health = TestHealth(DemoHealth.days(until: Date()))
    public let desk: NoticeDesk
    public let connections: DemoConnections
    let scenario: Scenario
    public let models: DemoModels
    private static let first = "dev_01JZ0000000000000000000001"
    nonisolated public static let otherPhone = "dev_garden"
    /// As the daemon says it to a device in question.
    nonisolated public static let sayFirst =
      "First say on your other device that this Mac is yours. Open “Needs you” on your phone"

    private static let relays = LinkView(
      choice: .auto, rev: 1,
      relays: [
        LinkRelay(kind: .free, url: "https://free.example.net/"),
        LinkRelay(kind: .own, url: "https://relay.example.net/"),
      ], freeOn: true, ownOn: true, spent: false,
      spend: LinkSpend(
        month: "2026-12", bytes: 3_200_000_000, limit: 20_000_000_000, most: 40_000_000_000,
        cents: 108, moreCents: 50), billDay: 12)

    nonisolated private static let otherPlace = HostPlace.name("other.example.net")

    /// `beside`: another device of the same owner, on the same daemon. This one brings nothing of its own.
    public init(
      _ scenario: Scenario = .talks, beside other: Demo? = nil, trouble: Trouble = [],
      session: any SessionGuard = TestSession(),
      mirror: any MirrorVault = MemoryVault(persistent: true), biometry: Biometry = .faceID,
      pace: Duration = .milliseconds(60), clock: any Clock<Duration> = ContinuousClock(),
      alarms: TestAlarms? = nil
    ) async throws {
      let daemon = other?.daemon ?? FakeDaemon(now: SampleTime.now)
      let device = other == nil ? Self.first : "dev_01JZ0000000000000000000002"
      self.daemon = daemon
      self.scenario = scenario
      connections = DemoConnections(daemon)
      models = DemoModels(daemon)
      vault = SoftwareVault(biometry: biometry)
      let pinned = trouble.contains(.anotherMac) ? otherMac.publicKey : daemon.publicKey
      var mirror = mirror
      let keys = KeyRef(with: pinned)
      if ![.unpaired, .new].contains(scenario) {
        let signer = vault.makeDeviceKey(keys)
        let approval = try vault.makeApprovalKey(keys)
        await daemon.enrol(
          device, signPub: signer.publicKey, approvePub: approval.publicKey,
          secret: base64url(vault.continuitySecret(keys)))
        var identity = Identity(
          // A device has no other way to the bots. Only a development daemon has a name.
          place: .link(FakeDaemon.place),
          daemonPub: pinned, deviceId: device, epoch: 1, keys: keys,
          hostSignPub: daemon.hostSignPub)
        identity.gaveSecret = true
        if trouble.contains(.ownOnly) {
          identity.link = Self.relays
          identity.link?.choice = .own
        }
        if scenario == .scene("back") || !trouble.isDisjoint(with: [.replacedMac, .twoMacs]) {
          identity.auditN = Samples.auditBefore
        }
        identities.save(.paired(identity))
        if trouble.contains(.anotherMac) {
          mirror = Self.onDisk()
          try await Self.write(to: mirror.open(keys.pairing), of: keys.pairing)
        }
      }
      // What was written here is there after the move only when it lies on the disk.
      if trouble.contains(.oldBackup) { mirror = Self.onDisk() }
      if trouble.contains(.openDisk) { mirror = MemoryVault() }
      client = Client(
        platform: Platform(
          keys: vault,
          mirror: trouble.contains(.stuckData) ? StuckVault(inner: mirror) : mirror,
          notifier: notifier, links: links, session: session,
          whereabouts: Compat.isPhone ? TestWhereabouts() : nil, alarms: alarms,
          health: biometry == .faceID ? health : nil),
        identities: identities,
        transport: { [otherMac] place, _ in
          place == Self.otherPlace ? otherMac.transport : daemon.transport
        },
        // The one whose code this is has called already, and waits for the word of the owner's iPhone.
        offers: OfferWays(
          place: { FakePlace(secret: $0, called: [daemon.transport]) },
          hasHost: { trouble.contains(.hostHere) },
          hand: {
            let desk = FakeHostDesk($0, $1, daemon)
            desk.open()
            return desk
          }),
        clock: clock, now: SampleTime.now, setsUpVault: true)
      desk = NoticeDesk(client: client, catalog: Catalog(registrations))
      desk.open()
      if other != nil { return }
      for mac in [daemon, otherMac] {
        Task { [weak mac] in
          while true {
            try? await Task.sleep(for: FakeDaemon.pingsEvery)
            guard let mac else { return }
            await mac.ping()
          }
        }
      }
      // First the usual ones: a scene can have some of its own.
      let isNew = [.fresh, .new].contains(scenario)
      await daemon.set { $0 = isNew ? .fresh : Self.settings }
      switch scenario {
      case .empty: await daemon.turn { $0.bots = [] }
      case .talks, .unpaired: await DemoTalks(daemon).fill()
      case .fresh, .new: await DemoTalks(daemon).begin()
      case .tasks: await DemoTalks(daemon).teach()
      case .receipts: await DemoTalks(daemon).receipts()
      case .tracker: await DemoTalks(daemon).tracker()
      case .scene(let name): await DemoScenes(daemon).fill(name)
      case .card(let kind): await DemoTalks(daemon).show(kind, all: false)
      case .cards(let kind): await DemoTalks(daemon).show(kind, all: true)
      }
      await daemon.turn {
        $0.wordsOfChange = { settings in
          let isFull = settings.contains { $0.key.hasSuffix("full_access") && $0.value != .null }
          return isFull ? Samples.access : settings.map(\.key).joined(separator: "\n")
        }
      }
      if scenario != .unpaired, !isNew {
        try await daemon.setUpVault(for: device, vaultPub: vault.vaultKey(keys))
      }
      if scenario != .empty, !isNew, scenario != .scene("one") {
        try await DemoVault(daemon).fill()
      }
      await daemon.name(device, "Sam’s iPhone")
      if trouble.contains(.restored) {
        await daemon.addDevice("dev_3", "Old iPhone", isGone: true)
        await daemon.makePaper()
        await daemon.restoreVault()
        await daemon.addDevice("dev_2", "Sam’s MacBook", .mac)
      }
      if trouble.contains(.inQuestion) { await daemon.set { $0.sayFirst = Self.sayFirst } }
      if !isNew, scenario != .empty {
        await DemoTalks(daemon).know()
        await daemon.turn {
          $0.ideas = FakeIdeas(Samples.ideas, signed: Samples.ideaTexts)
          $0.meetings = DemoMeetings.all(now: Date())
        }
      }
      await daemon.quietly(link: Self.relays)
      await daemon.quietly(health: FakeHealthDays())
      if trouble.contains(.otherFace) { vault.state.withLock { $0.changeFaces() } }
      if trouble.contains(.closedLid) { vault.state.withLock { $0.isResting = true } }
      // One that can sign in its place.
      if !trouble.isDisjoint(with: [.otherFace, .closedLid, .hostHere, .inQuestion]),
        ![.unpaired, .new].contains(scenario),
        trouble.isDisjoint(with: [.replacedMac, .twoMacs])
      {
        await daemon.enrol(other: Self.otherPhone, name: "Garden iPhone")
      }
      await connections.install(links: links)
      await models.install()
      if isNew { models.fill("models_none") }
      if case .scene(let name) = scenario {
        connections.fill(name)
        models.fill(name)
      }
      if !models.turn({ $0.signIns.isEmpty }) {
        await daemon.turn { $0.leaves = DemoModels.leaves(now: SampleTime.now()) }
      }
      let answers = DemoAnswers(pace: pace)
      await daemon.turn { daemon in
        daemon.script = { await answers.answer($0, $1, $2) }
        daemon.macSaysYes =
          trouble.contains(.macSaysNo) ? false : trouble.contains(.macIsSilent) ? nil : true
        daemon.isStillAsked = [.unpaired, .new].contains(scenario)
        daemon.impostor = trouble.contains(.impostor)
        daemon.countsLater = trouble.contains(.countsLater)
        daemon.unreachable =
          trouble.contains(.noInternet)
          ? .noInternet
          : trouble.isDisjoint(with: [.noWay, .replacedMac]) ? nil : .unreachable
        daemon.holds = trouble.contains(.slowList) ? "/snapshot" : nil
        if trouble.contains(.oldCode) {
          daemon.refusals["/pair"] = ErrorBody(
            code: .notFound, message: "no such code", retryable: false)
        }
        if trouble.contains(.goesAway) {
          Task {
            while !daemon.isWatched { try? await Task.sleep(for: .milliseconds(20)) }
            // The house and the permissions are read once before, however slow the computer is, and the rest has some
            // time.
            while daemon.house?.reads == 0 || !daemon.seen.contains(where: { $0.path == "/policy" })
            {
              try? await Task.sleep(for: .milliseconds(20))
            }
            try? await Task.sleep(for: .milliseconds(700))
            daemon.unreachable = .hostSilent
            daemon.cut()
          }
        }
        if trouble.contains(.whose) {
          daemon.enrol(other: "dev_kitchen", name: "Kitchen iPhone")
          daemon.set {
            $0.inQuestion = ["dev_kitchen"]
            $0.work["dev_kitchen"] = [
              DeviceWork(
                bot: "poppy", threadId: "thr_dinner", title: "Dinner for the club on Friday")
            ]
          }
        }
        if trouble.contains(.newDevice) {
          Task {
            // Whoever is there at the first look is no news.
            while !daemon.seen.contains(where: { $0.path == "/devices" }) {
              try? await Task.sleep(for: .milliseconds(20))
            }
            try? await Task.sleep(for: .milliseconds(300))
            daemon.enrol(other: "dev_kitchen", name: "Kitchen iPhone")
          }
        }
        daemon.lostRoutes = trouble.contains(.lostAnswers) ? ["/decision": 2, "/messages": 2] : [:]
        if trouble.contains(.earlierDown) {
          daemon.refusals["/pause"] = ErrorBody(
            code: .conflict, message: "", retryable: false,
            details: ["reason": .string("update_waits")])
        }
      }
      if !trouble.isDisjoint(with: [.replacedMac, .twoMacs]) {
        let young =
          await trouble.contains(.oldBackup)
          ? daemon.threads.filter { $0.bot == "poppy" }.map(\.id) : []
        await otherMac.restore(from: daemon.backup, without: Set(young))
        await otherMac.cameBack(Samples(now: SampleTime.now()).restored())
        await otherMac.turn { $0.macSaysYes = true }
      }
    }
  }

  extension Demo {
    private static func onDisk() -> FolderVault {
      FolderVault(
        folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
    }

    /// Words that did not go out before the Mac was another.
    private static func write(to place: StoreLocation, of pairing: PairingId) async throws {
      let store = try Store(place, of: pairing)
      for text in [
        "Please move the dentist to Friday, any time after 14:00.",
        "And remind me to bring the old pictures.",
      ] {
        let block: JSONValue = .object([
          "type": .string("text"), "text": .string(text), "inputKind": .string("typed"),
        ])
        try await store.enqueue(
          Mutation(
            kind: .message, route: "POST /threads/thr_before/messages",
            body: ["blocks": .array([block])], threadId: "thr_before"),
          id: UUID(), at: SampleTime.now().millis)
      }
      try store.close()
    }

    /// A Mac in the middle of an ordinary month.
    nonisolated private static var settings: FakeSettings {
      var all = FakeSettings()
      let day: TimeInterval = 24 * 60 * 60
      all.waiting = [
        .init(id: "prp_1", diff: Samples.ruleDiff, words: Samples.ruleWords)
      ]
      (all.folders, all.grants) = (Samples.folders, Samples(now: SampleTime.now()).grants)
      all.limits["month"]?.reachedOn = FakeDaemon.day(SampleTime.now() + 9 * day)
      all.askedMost = (6, "create events in your calendar")
      (all.items, all.denials) = (Samples.rulesInForce, Samples.denials)
      all.dates = [
        DateRow(
          kind: "connection", name: "Sign-in of me@example.com",
          at: (SampleTime.now() + 9 * day).millis,
          action: "Open Connections and sign in again."),
        DateRow(
          kind: "build", name: "The app on your phone", at: (SampleTime.now() + 41 * day).millis,
          action: "Install the newer one before then."),
        DateRow(
          kind: "certificate", name: "Xinu Host", at: (SampleTime.now() + 220 * day).millis,
          action: "Update it on your Mac."),
      ]
      let run = "act_01JZ0000000000000000000001"
      all.note(
        "decision",
        [
          "tool": .string("calendar"), "operation": .string("create"), "actionId": .string(run),
          "answer": .string("ask"), "rules": .array([.string("mode.ask")]),
        ], at: (SampleTime.now() - 3_600).millis)
      all.note(
        "approval", ["actionId": .string(run), "decision": .string("once")],
        at: (SampleTime.now() - 3_500).millis)
      all.faults = [
        HealthComponent(component: "permission.calendar", state: "missing"),
        HealthComponent(
          component: "web", state: "off",
          detail: "Reading websites does not work right now. The rest works."),
      ]
      return all
    }
  }

  /// Fails to remove its folder once.
  private final class StuckVault: MirrorVault {
    private let inner: any MirrorVault
    private let tries = Mutex(0)
    init(inner: any MirrorVault) { self.inner = inner }
    var persistent: Bool { inner.persistent }
    func open(_ pairing: PairingId) throws -> StoreLocation { try inner.open(pairing) }
    func move(_ pairing: PairingId, to other: PairingId) throws {
      try inner.move(pairing, to: other)
    }
    func lock() { inner.lock() }
    func destroy() throws {
      let isFirst = tries.withLock {
        $0 += 1
        return $0 == 1
      }
      if isFirst { throw CocoaError(.fileWriteNoPermission) }
      try inner.destroy()
    }
  }
#endif
