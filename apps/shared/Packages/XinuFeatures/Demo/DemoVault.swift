#if DEBUG
  import Foundation
  import XinuFeatures
  import XinuProtocol
  import XinuSync

  /// An invented vault. No number, name or address in it is anybody's: the card's number fails its own check digit.
  public struct DemoVault: Sendable {
    let daemon: FakeDaemon
    let now: Date

    public init(_ daemon: FakeDaemon, now: Date = SampleTime.now()) {
      self.daemon = daemon
      self.now = now
    }

    private typealias Value = (name: String, secret: Bool, value: String)

    private struct Entry {
      let item: VaultItem
      let values: [Value]
      var log: [VaultUse] = []
    }

    public func fill() async throws {
      for entry in entries { try await daemon.keep(entry.item, entry.values, log: entry.log) }
    }

    /// The same without a daemon, for pictures.
    public static func items(now: Date) -> [VaultItem] {
      DemoVault(FakeDaemon(), now: now).entries.map {
        var item = $0.item
        item.isProvisional = false
        return item
      }
    }
    public static func log(_ item: ItemId, now: Date) -> [VaultUse] {
      DemoVault(FakeDaemon(), now: now).entries.first { $0.item.id == item }?.log ?? []
    }

    public static func id(_ number: Int) -> ItemId {
      "itm_01JZ000000000000000000000\(number)"
    }

    private static func site(_ host: String) -> VaultPlace {
      .site(SitePlace(origin: "https://\(host)"))
    }

    private func entry(
      _ number: Int, _ kind: VaultKind, _ title: String, _ hint: VaultHint, _ values: [Value],
      places: [VaultPlace] = [], choice: VaultChoice = .ask, bots: [Slug] = [],
      limit: CardLimit? = nil, log: [VaultUse] = []
    ) -> Entry {
      let time = (now - 86_400 * 30).millis
      return Entry(
        item: VaultItem(
          id: Self.id(number), space: "personal", kind: kind, title: title, hint: hint,
          fields: values.map {
            VaultFieldShown(name: $0.name, secret: $0.secret, value: $0.secret ? nil : $0.value)
          }, places: places, everyBot: bots.isEmpty, bots: bots, version: 1, choice: choice,
          limit: limit, count: choice == .ask ? 0 : 1,
          lastSigned: choice == .always
            ? VaultSignedScope(places: places, everyBot: bots.isEmpty, bots: bots) : nil,
          isProvisional: true, uses: log.count, lastUse: log.first,
          createdAt: time, updatedAt: time), values: values, log: log)
    }

    private func use(
      _ hours: Double, _ bot: Slug, _ place: String, _ end: VaultUseEnd = .done,
      _ amount: Int? = nil
    ) -> VaultUse {
      VaultUse(
        at: (now - hours * 3600).millis, bot: bot, place: place, end: end, amount: amount,
        currency: amount == nil ? nil : "EUR")
    }

    private var entries: [Entry] {
      [
        entry(
          1, .login, "Northern Market", VaultHint(user: "sam@example.com"),
          [
            ("user", false, "sam@example.com"), ("password", true, "Heron#Mast77"),
            ("seed", true, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"),
          ], places: [Self.site("market.example")], choice: .always, bots: ["poppy"],
          log: [use(3, "poppy", "market.example"), use(51, "poppy", "market.example")]),
        entry(
          2, .login, "Harbour Cinema", VaultHint(user: "sam"),
          [("user", false, "sam"), ("password", true, "lantern-otter-9")],
          places: [Self.site("cinema.example")]),
        entry(
          3, .card, "Visa", VaultHint(brand: "Visa", ending: "9010"),
          [
            ("number", true, "4000123456789010"), ("code", true, "000"),
            ("expiry", false, "09/29"),
          ], places: [Self.site("market.example"), Self.site("rail.example")], choice: .always,
          bots: ["poppy", "post", "atlas"],
          limit: CardLimit(perPurchase: 10_000, perMonth: 50_000, currency: "EUR"),
          log: [
            use(1, "post", "rail.example", .pending, 8_400),
            use(2, "poppy", "market.example", .done, 3_250),
            use(4, "poppy", "market.example", .notPaid, 21_000),
          ]),
        entry(
          4, .bank, "Northbank", VaultHint(ending: "7700"),
          [("number", true, "00 1234 7700"), ("routing", false, "NBKX00")], choice: .never),
        entry(
          5, .identity, "Passport", VaultHint(ending: "K81P"), [("number", true, "XK00K81P")]),
        entry(
          6, .wifi, "Cabin", VaultHint(),
          [("network", false, "Cabin"), ("password", true, "quillmast8")]),
        entry(7, .code, "Alarm", VaultHint(), [("code", true, "0000")], choice: .never),
      ]
    }
  }
#endif
