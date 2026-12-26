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
    /// Changes the size of everything in the window once it stands, as a factor: "1.4".
    let size: CGFloat?
    /// What the window shows: "bot.mara", "inbox", "vault", "can-do.atlas".
    let place: String?
    /// "computer", "computer.full", "comparison", "sign", "search", "sidebar" or "held.Big lamp", a thing of the rooms,
    /// with commas between them. Alone: "offer", the code of this Mac, or "digits-here", the number that Xinu Host on
    /// it shows too, or "tryout", the copy of the bots.
    let layers: [Substring]
    let picture: WindowPicture?

    @MainActor static let asked: DemoStart? = {
      let environment = ProcessInfo.processInfo.environment
      guard let scenario = environment["XINU_DEMO"].flatMap(Demo.Scenario.init) else { return nil }
      return DemoStart(
        scenario: scenario, trouble: Demo.Trouble(environment["XINU_TROUBLE"] ?? ""),
        pace: .milliseconds(environment["XINU_PACE"].flatMap(Int.init) ?? 60),
        isDark: environment["XINU_DARK"].map { $0 == "1" },
        size: environment["XINU_TEXT"].flatMap(Double.init).map { CGFloat($0) },
        place: environment["XINU_PLACE"],
        layers: (environment["XINU_LAYER"] ?? "").split(separator: ","),
        picture: WindowPicture(environment))
    }()
  }

  struct DemoRoot: View {
    let start: DemoStart
    let desk: Desk
    @State private var demo: Demo?

    var body: some View {
      if let demo {
        AppView(
          client: demo.client, scanner: demo.scanner, desk: desk, extras: demo.screens
        )
        .preferredColorScheme(start.isDark.map { $0 ? .dark : .light })
        .environment(\.inventedCode, start.picture == nil ? nil : Demo.inventedCode)
        .task { await arrange() }
      } else {
        Tint.canvas.task {
          demo = try? await Demo(
            start.scenario, trouble: start.trouble, biometry: .touchID, pace: start.pace)
        }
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
      for layer in start.layers where !pairs && !tries { desk.show(layer: String(layer)) }
      await start.picture?.take()
    }

    private func wait(for isDone: () -> Bool) async {
      for _ in 0..<200 where !isDone() { try? await Task.sleep(for: .milliseconds(25)) }
    }
  }
#endif
