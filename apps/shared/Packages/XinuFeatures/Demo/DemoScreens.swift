#if DEBUG
  import Look
  import SwiftUI
  import XinuCards
  import XinuFeatures
  import XinuRooms

  /// Screens whose data no host sends yet, with invented content. Only the demo registers them, so no other build has a
  /// button that leads to them.
  extension Demo {
    public var screens: [Registration] {
      let all: [Registration] = [
        .surface(SampleComputer.self), .surface(SampleComparison.self), .surface(SampleVault.self),
        .surface(SampleCanDo.self),
      ]
      return scenario == .scene("mac.many") ? all + [.surface(SampleRoutines.self)] : all
    }
  }

  private enum SampleComputer: Surface {
    static let id = Desk.computer
    static var place: SurfacePlace { .beside(width: Size.panel, least: Size.Mac.computer) }

    static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> Screen {
      Screen()
    }

    struct Screen: View {
      @Environment(Desk.self) private var desk

      var body: some View {
        let shops = desk.bot == "mara"
        ComputerPanel(
          desk.face(desk.bot), state: .working, work: shops ? Self.basket : Self.table,
          stop: desk.closePanel
        ) {
          DrawnScreen(
            page: shops ? .checkout : .book, hour: desk.isFull ? .dusk : .day,
            cursor: desk.isFull ? CGPoint(x: 190, y: 118) : nil)
        }
      }

      private static let table = ComputerWork(
        site: "trattoria.example",
        steps: [
          .init("Found Trattoria Example", .done),
          .init("Friday evening is free in your calendar", .done),
          .init("Choosing 19:00 for four", .now), .init("Add it to your calendar", .toCome),
        ])

      private static let basket = ComputerWork(
        site: "shop.example",
        steps: [
          .init("Opened the shop", .done), .init("Put the usual in the basket", .done),
          .init("Waiting for your yes", .waiting), .init("Pay and keep the receipt", .toCome),
        ])
    }
  }

  private enum SampleComparison: Surface {
    static let id = Desk.comparison
    static var place: SurfacePlace { .beside() }

    static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> Screen {
      Screen()
    }

    struct Screen: View {
      @Environment(Desk.self) private var desk
      var body: some View {
        ComparisonPanel(desk.face(desk.bot), .lisbon) { desk.write() }
      }
    }
  }

  private enum SampleVault: Surface {
    static let id = Desk.vault
    static let place = SurfacePlace.middle

    static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> Screen {
      Screen()
    }

    struct Screen: View {
      @Environment(Desk.self) private var desk
      var body: some View {
        VaultPlace(.sample(bots: ["mara", "poppy"].map { desk.face($0) }), picked: "visa") { _ in }
      }
    }
  }

  /// The foot of the sidebar with every mark that it will have. The page behind this one comes with its lane.
  private enum SampleRoutines: Surface {
    static let id = Desk.routines
    static let place = SurfacePlace.middle

    static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> Color {
      Tint.canvas
    }
  }

  private enum SampleCanDo: Surface {
    static let id = Desk.canDo
    static let place = SurfacePlace.middle

    static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> Screen {
      Screen(bot: parameters["bot"])
    }

    struct Screen: View {
      let bot: String?
      @Environment(Desk.self) private var desk
      var body: some View {
        CanDoPlace(desk.face(bot), .atlas) { act in
          if case .tell = act { desk.back() }
        }
      }
    }
  }

  extension Comparison {
    fileprivate static let lisbon = Comparison(
      task: "Trip search", line: "Lisbon · 12 to 19 March · 8 rows, seen 9:49 to 9:52",
      pick: "Fly Larkwing on points and take the Rondo car.",
      reason:
        "The points save 145 EUR against the cheapest fare. Rondo is 40 EUR under Wayline with your code.",
      groups: [
        Group(
          "Flights, return",
          [
            Offer(
              "Larkwing award", source: "larkwing.example · direct, 2 h 50", price: "42,000 pts",
              fees: "96 EUR", total: "42,000 pts + 96 EUR", seen: "9:52", isPick: true),
            Offer(
              "Via Madrid, basic economy", source: "farefinch.example · 1 stop, 6 h 05",
              price: "241 EUR", fees: "in price", total: "241 EUR", seen: "9:49"),
            Offer(
              "Larkwing direct, economy", source: "farefinch.example · direct, 2 h 50",
              price: "318 EUR", fees: "in price", total: "318 EUR", seen: "9:49"),
            Offer(
              "Larkwing direct, flexible", source: "farefinch.example · direct, 2 h 50",
              price: "402 EUR", fees: "in price", total: "402 EUR", seen: "9:49"),
          ]),
        Group(
          "Cars, 7 days",
          [
            Offer(
              "Rondo, compact", source: "rondo.example · code ••42", price: "198 EUR",
              fees: "14 EUR", total: "212 EUR", seen: "9:50", isPick: true),
            Offer(
              "Wayline, compact", source: "wayline.example · code ••17", price: "240 EUR",
              fees: "12 EUR", total: "252 EUR", seen: "9:51"),
            Offer(
              "Rondo, estate", source: "rondo.example · code ••42", price: "251 EUR",
              fees: "14 EUR", total: "265 EUR", seen: "9:50"),
            Offer(
              "Kestrel", source: "kestrelrent.example · code ••08", seen: "9:51",
              notChecked: "Not checked: it refused your code today."),
          ]),
      ])
  }

  extension VaultShelf {
    fileprivate static func sample(bots: [BotFace]) -> VaultShelf {
      VaultShelf(
        groups: [
          Group(
            "Logins",
            [
              Item(
                "northbank", "Northbank", line: "customer 7700…", face: .letter("N", 0x1F4FA8),
                rule: .ask),
              Item(
                "streamhouse", "Streamhouse", line: "sam", face: .letter("S", 0xB3264F),
                rule: .always),
              Item(
                "power", "Northern Regional Power and Water", line: "sam.rivera@…",
                face: .letter("P", 0x0B7A5C), rule: .ask),
            ]),
          Group(
            "Cards",
            [
              Item(
                "visa", "Visa", line: "ending 1111", face: .card, rule: .always, ending: "1111",
                until: "08/29")
            ]),
          Group(
            "Papers and codes",
            [
              Item("passport", "Passport", line: "ending 4567", face: .paper, rule: .ask),
              Item("alarm", "Alarm code", line: "home", face: .code, rule: .never),
            ]),
          Group(
            "Forms",
            [
              Item(
                "forms", "Sending forms", line: "Can bots submit forms for you?", face: .form,
                rule: .ask)
            ]),
        ],
        uses: [
          "visa": [
            Use("19 Dec · shop.example", "Paid", "18.40 EUR"),
            Use("12 Dec · shop.example", "Paid", "21.90 EUR"),
            Use("5 Dec · shop.example", "Paid", "20.90 EUR"), Use("December", "", "61.20 EUR"),
          ]
        ], sums: ["visa": "61.20 of 300 EUR"], bots: bots)
    }
  }

  extension Abilities {
    fileprivate static let atlas = Abilities(
      taught: [
        Task(
          "trip-search", "🧭", "Trip search", line: "Award seats, fares and cars, compared",
          used: "twice",
          note: Note(
            origin: "You taught Atlas this on Monday. Used twice, last today at 9:53.",
            opening: "When you give me a place and dates:",
            steps: [
              "Award seats at Larkwing with your points. You sign in there yourself.",
              "Fares on Farefinch.",
              NoteStep(
                "Cars at Rondo, Kestrel and Wayline with your company codes", fromVault: "3 codes"),
              "I compare it all and name the best, with the reason.",
            ], added: ("I skip basic economy.", "Added today"),
            earlier: [
              .init("Monday, 21:10", "Wayline added"),
              .init("Monday, 21:04", "As you first said it"),
            ])),
        Task(
          "trip-receipts", "🧾", "Trip receipts", line: "Receipts to Ledger with the project",
          used: "6 times",
          note: Note(
            origin: "You taught Atlas this in October. Used 6 times.",
            opening: "After a trip I send the receipts to Ledger with the right project.")),
      ],
      pickedUp: [
        Task(
          "train-first", "🚆", "Train first", line: "A train before a flight under six hours",
          used: "4 trips",
          note: Note(
            origin: "Atlas worked this out from 4 trips.",
            opening: "Under six hours I look for a train before a flight.")),
        Task(
          "your-seat", "💺", "Your seat", line: "Aisle, near the front", used: "bookings",
          note: Note(
            origin: "Atlas worked this out from your bookings.",
            opening: "Aisle, near the front, never the last row.")),
        Task(
          "papers-check", "🛂", "Papers check", line: "Passport dates and visa rules",
          used: "October",
          note: Note(
            origin: "Atlas does this since October.",
            opening: "Before I book, I check passport dates and visa rules.")),
      ])
  }

  extension Desk {
    /// Opens what a picture asks for: "bot.mara", "inbox", "vault" or "can-do.atlas".
    public func show(_ place: String) {
      let parts = place.split(separator: ".", maxSplits: 1).map(String.init)
      switch (parts.first, parts.count > 1 ? parts[1] : nil) {
      case ("bot", let bot?): open(bot)
      case ("inbox", _): go(.inbox)
      case ("page", let bot?): go(to: .bot(bot))
      case ("today", _): go(to: .today)
      case ("held_back", _): go(to: .heldBack)
      case ("rooms", _): go(to: .rooms)
      case ("you", _): go(to: .you)
      case ("mac", _): go(to: .mac)
      case ("device", _): go(to: .device)
      case ("update", _): go(to: .update)
      case ("update_offer", _):
        go(
          .screen(
            SurfaceRoute(
              surface: "update_offer",
              parameters: ["title": "New for Atlas", "offers": DemoScenes.newWords.id])))
      case ("setup", _): go(to: .setUp)
      case ("models", _): go(to: .models)
      case ("limits", _): go(to: .limits)
      case ("waiting", _): go(to: .waiting)
      case ("folder", _): go(to: .folder)
      case ("kept", _): go(to: .kept)
      case ("left", _): go(to: .leftOver)
      case ("connection", _): go(to: .connection)
      case ("relay", _): go(to: .ownRelay)
      case ("access", let bot): go(to: .access(bot))
      case ("new_bot", _): go(to: .newBot)
      case ("memory", let bot): go(to: .memory(bot))
      case ("connections", _): go(to: .surface(SurfaceRoute(surface: "connections")))
      case (let surface?, let bot):
        go(.screen(SurfaceRoute(surface: surface, parameters: bot.map { ["bot": $0] } ?? [:])))
      default: break
      }
    }

    /// Opens what lies beside the talk or over it.
    public func show(layer: String) {
      switch layer {
      case _ where layer.hasSuffix(".full"):
        togglePanel(String(layer.dropLast(5)))
        fill(true)
      case "search": search()
      case "item": openItem()
      case _ where layer.hasPrefix("held."):
        let name = String(layer.dropFirst(5))
        let part = rooms?.rooms.flatMap(\.parts).first { $0.name == name }
        if let part { rooms?.open(part.id) }
      case "sidebar": toggleSidebar()
      case "sign": signFirst()
      case "card": openCard()
      default: togglePanel(layer)
      }
    }
  }
#endif
