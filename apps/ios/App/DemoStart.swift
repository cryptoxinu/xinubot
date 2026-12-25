#if DEBUG
  import Look
  import SwiftUI
  import XinuDemo
  import XinuFeatures
  import XinuPlatform
  import XinuSync

  /// Reads from the environment how a UI test or a screenshot wants the app to start. No release build has it.
  struct DemoStart {
    let scenario: Demo.Scenario
    let trouble: Demo.Trouble
    let ownerIsThere: Bool
    let showsFacts: Bool
    let pace: Duration
    /// The waits between two connections pass this many times faster.
    let hurry: Int
    /// Keeps the store on disk, so that the app can be ended and started again.
    let store: String?
    let isDark: Bool
    /// The page that is open at the start, and no movement: for pictures.
    let opens: String?
    let isStill: Bool
    /// So many photos are picked by one tap on "Photos".
    let picks: Int

    @MainActor static let asked: DemoStart? = {
      let environment = ProcessInfo.processInfo.environment
      guard let scenario = environment["XINU_DEMO"].flatMap(Demo.Scenario.init) else { return nil }
      return DemoStart(
        scenario: scenario, trouble: Demo.Trouble(environment["XINU_TROUBLE"] ?? ""),
        ownerIsThere: environment["XINU_OWNER"] != "no",
        showsFacts: environment["XINU_FACTS"] == "1",
        pace: .milliseconds(environment["XINU_PACE"].flatMap(Int.init) ?? 60),
        hurry: environment["XINU_HURRY"].flatMap(Int.init) ?? 1,
        store: environment["XINU_STORE"], isDark: environment["XINU_DARK"] == "1",
        opens: environment["XINU_OPEN"], isStill: environment["XINU_STILL"] == "1",
        picks: environment["XINU_PICKS"].flatMap(Int.init) ?? 3)
    }()
  }

  struct DemoRoot: View {
    let start: DemoStart
    @State private var demo: Demo?

    var body: some View {
      if let page = start.opens.flatMap(DemoPage.init) {
        page.view.tint(Tint.ink)
          .preferredColorScheme(start.isDark ? .dark : .light)
          .environment(\.avatarsHoldStill, start.isStill)
      } else if let demo {
        AppView(client: demo.client, scanner: demo.scanner)
          .preferredColorScheme(start.isDark ? .dark : .light)
          .environment(\.opensAtStart, start.opens)
          .environment(
            \.attachmentSources, Demo.sources(picking: start.picks, trouble: start.trouble)
          )
          .environment(\.avatarsHoldStill, start.isStill)
          .task { await demo.pair(upTo: start.opens) }
          .overlay(alignment: .top) { if start.showsFacts { DemoFacts(demo) } }
      } else {
        Color.clear.task {
          let session = TestSession(opens: start.ownerIsThere)
          let mirror: any MirrorVault =
            start.store.map { PhoneVault(folder: .temporaryDirectory.appending(path: $0)) }
            ?? MemoryVault()
          demo = try? await Demo(
            start.scenario, trouble: start.trouble, session: session, mirror: mirror,
            pace: start.pace, clock: QuickClock(times: start.hurry))
        }
      }
    }
  }
#endif
