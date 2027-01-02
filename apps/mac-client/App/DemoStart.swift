#if DEBUG
  import Look
  import SwiftUI
  import XinuCards
  import XinuCompat
  import XinuDemo
  import XinuFeatures
  import XinuPlatform
  import XinuSync

  /// Reads from the environment how a picture or a look at the app wants it to start. No release build has it.
  struct DemoStart {
    let scenario: Demo.Scenario
    let trouble: Demo.Trouble
    let pace: Duration
    let isDark: Bool?
    /// Faces that move all the time would keep a test waiting for a quiet window.
    let isStill: Bool
    /// As the owner asks for it in the settings of the system.
    let wantsContrast: Bool
    /// Changes the size of everything in the window once it stands, as a factor: "1.4".
    let size: CGFloat?
    /// What the window shows: "bot.mara", "inbox", "vault", "can-do.atlas".
    let place: String?
    /// "computer", "computer.full", "comparison", "sign", "search", "sidebar" or "held.Big lamp", a thing of the rooms,
    /// or "meeting" and "wake", the two that listen, with commas between them. Alone: "offer", the code of this Mac, or
    /// "digits-here", the number that Xinu Host on it shows too, or "tryout", the copy of the bots.
    let layers: [Substring]
    /// The microphone hears these words. Without them there is no button to talk.
    let hears: String?
    let showsFacts: Bool
    /// What stands outside of the window too, with commas between them: "item", "keys", and at once "menu" or "quick".
    let around: Set<String>
    let picture: WindowPicture?
    static let go = Notification.Name("dev.example.xinubot.demo.go")
    static let there = Notification.Name("dev.example.xinubot.demo.there")

    @MainActor static let asked: DemoStart? = {
      let environment = ProcessInfo.processInfo.environment
      guard let scenario = environment["XINU_DEMO"].flatMap(Demo.Scenario.init) else { return nil }
      if environment["XINU_CONTRAST"] == "1" { Compat.showsMoreContrast.withLock { $0 = true } }
      return DemoStart(
        scenario: scenario, trouble: Demo.Trouble(environment["XINU_TROUBLE"] ?? ""),
        pace: .milliseconds(environment["XINU_PACE"].flatMap(Int.init) ?? 60),
        isDark: environment["XINU_DARK"].map { $0 == "1" },
        isStill: environment["XINU_STILL"] == "1",
        wantsContrast: environment["XINU_CONTRAST"] == "1",
        size: environment["XINU_TEXT"].flatMap(Double.init).map { CGFloat($0) },
        place: environment["XINU_PLACE"],
        layers: (environment["XINU_LAYER"] ?? "").split(separator: ","),
        hears: environment["XINU_HEARS"], showsFacts: environment["XINU_FACTS"] == "1",
        around: Set(
          (environment["XINU_AROUND"] ?? "").split(separator: ",").map(String.init)),
        picture: WindowPicture(environment))
    }()
  }

  struct DemoRoot: View {
    let start: DemoStart
    let delegate: MacDelegate
    private var desk: Desk { delegate.window }
    @State private var demo: Demo?
    @State private var windows = KeptWindows(defaults: nil)
    @State private var meetings: MeetingDesk?
    @State private var wake: WakeDesk?
    @Environment(\.openWindow) private var openWindow

    var body: some View {
      if let demo {
        AppView(
          client: demo.client, scanner: demo.scanner, desk: desk, extras: demo.screens
        )
        .environment(\.openKeptWindow, { [windows] in windows.open($0) })
        .environment(
          \.macOptions, start.around.isEmpty ? nil : delegate.presence.around.options
        )
        .environment(\.saidHere, { [delegate] in delegate.presence.said($0) })
        .environment(\.takesFile, { [delegate] in delegate.presence.take(files: [$0]) })
        .onAppear {
          windows.start(client: demo.client, desk: desk) { [openWindow] in openWindow(id: "main") }
          standAround(demo)
        }
        .preferredColorScheme(start.isDark.map { $0 ? .dark : .light })
        // For what is drawn with a line instead of glass. The colours have a switch of their own.
        .transformEnvironment(\._colorSchemeContrast) { if start.wantsContrast { $0 = .increased } }
        .environment(\.avatarsHoldStill, start.isStill)
        .environment(\.talkGear, demo.gear(hearing: start.hears))
        .environment(\.meetingDesk, meetings)
        .environment(\.wakeDesk, wake)
        .overlay(alignment: .top) {
          if start.showsFacts { DemoFacts(demo, looksForSound: start.hears != nil) }
        }
        .environment(\.inventedCode, start.picture == nil ? nil : Demo.inventedCode)
        .task { await arrange() }
      } else {
        Tint.canvas.task {
          demo = try? await Demo(
            start.scenario, trouble: start.trouble, biometry: .touchID, pace: start.pace)
          (meetings, wake) = (demo?.meetings(), demo?.wake())
        }
      }
    }

    /// The item, the quick question and the windows of their own, with the invented talks in them.
    private func standAround(_ demo: Demo) {
      guard !start.around.isEmpty, delegate.presence.around.client !== demo.client else { return }
      let presence = MacPresence(
        client: demo.client, desk: desk, options: MacOptions(defaults: nil, login: .none),
        keepsWindows: false)
      delegate.show(presence)
      presence.mainWindow { [openWindow] in openWindow(id: "main") }
      presence.start(holdsKeys: start.around.contains("keys"))
      if start.around.contains("item") { presence.menuBar.start() }
    }

    private func open(around part: String) async {
      let presence = delegate.presence
      switch part {
      case "menu": presence.menuBar.show()
      case "quick": await presence.quick.open()
      default:
        presence.menuBar.close()
        presence.quick.close()
      }
    }

    private func arrange() async {
      await wait { desk.spot != nil || [.empty, .unpaired].contains(start.scenario) }
      let pairs = [["offer"], ["digits-here"]].contains(start.layers)
      let tries = start.layers == ["tryout"]
      if pairs { await demo?.pair(upTo: String(start.layers[0])) }
      if let place = start.place { desk.show(place) }
      try? await Task.sleep(for: .milliseconds(600))
      if let size = start.size { TextSize.shared.show(size) }
      if tries {
        try? await demo?.client.openTryOut()
        await wait { demo?.client.tryOut?.link.isLive == true }
      }
      if start.layers.contains("meeting"), let demo {
        await meetings?.start(with: demo.client)
        try? await meetings?.begin(title: "The kitchen, with the carpenter")
      }
      if start.layers.contains("wake") { wake?.set(all: true) }
      for layer in start.layers where !pairs && !tries { desk.show(layer: String(layer)) }
      for part in start.around.sorted() where ["menu", "quick"].contains(part) {
        await open(around: part)
      }
      await start.picture?.take()
      await follow()
    }

    /// A test looks at one page after the other: "bot.mara+sign@2" is a page, what lies beside it or over it, and the
    /// size of the letters. "around.quick" opens what stands outside of the window. The same words come back once it
    /// stands there, and "ready" when the first one may come.
    private func follow() async {
      let center = DistributedNotificationCenter.default()
      let (orders, send) = AsyncStream<String>.makeStream()
      let observer = center.addObserver(forName: DemoStart.go, object: nil, queue: nil) { note in
        if let order = note.object as? String { send.yield(order) }
      }
      defer { center.removeObserver(observer) }
      center.postNotificationName(
        DemoStart.there, object: "ready", userInfo: nil, deliverImmediately: true)
      for await order in orders {
        if order.hasPrefix("around.") {
          await open(around: String(order.dropFirst(7)))
          center.postNotificationName(
            DemoStart.there, object: order, userInfo: nil, deliverImmediately: true)
          continue
        }
        let (page, size) = Self.halves(order, "@")
        let (place, layer) = Self.halves(page, "+")
        desk.clear()
        TextSize.shared.show(Double(size).map { CGFloat($0) } ?? 1)
        desk.show(place)
        try? await Task.sleep(for: .milliseconds(600))
        if !layer.isEmpty {
          desk.show(layer: layer)
          try? await Task.sleep(for: .milliseconds(700))
        }
        center.postNotificationName(
          DemoStart.there, object: order, userInfo: nil, deliverImmediately: true)
      }
    }

    private static func halves(_ words: String, _ mark: Character) -> (String, String) {
      let parts = words.split(separator: mark, maxSplits: 1).map(String.init)
      return (parts.first ?? "", parts.count > 1 ? parts[1] : "")
    }

    private func wait(for isDone: () -> Bool) async {
      for _ in 0..<200 where !isDone() { try? await Task.sleep(for: .milliseconds(25)) }
    }
  }
#endif
