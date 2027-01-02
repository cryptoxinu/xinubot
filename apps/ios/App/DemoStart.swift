#if DEBUG
  import Look
  import SwiftUI
  import UIKit
  import UIKit.UIGestureRecognizerSubclass
  import XinuDemo
  import XinuFeatures
  import XinuPlatform
  import XinuShared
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
    /// So many touches find the app at work for a second, as on a phone that has much to do.
    let busyTouches: Int
    /// The microphone hears these words. Without them there is no button to talk.
    let hears: String?
    /// So many seconds an answer in "Needs you" can be taken back. Nil: as long as in the app.
    let undo: Int?
    /// Something was shared from another app and waits.
    let hasShared: Bool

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
        picks: environment["XINU_PICKS"].flatMap(Int.init) ?? 3,
        busyTouches: environment["XINU_BUSY"].flatMap(Int.init) ?? 0,
        hears: environment["XINU_HEARS"], undo: environment["XINU_UNDO"].flatMap(Int.init),
        hasShared: environment["XINU_SHARED"] == "1")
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
          .modifier(DemoShared(demo: demo, isThere: start.hasShared))
          .preferredColorScheme(start.isDark ? .dark : .light)
          .environment(\.opensAtStart, start.opens)
          .environment(
            \.attachmentSources, Demo.sources(picking: start.picks, trouble: start.trouble)
          )
          .environment(\.avatarsHoldStill, start.isStill)
          .environment(\.talkGear, demo.gear(hearing: start.hears))
          .transformEnvironment(\.inboxUndo) { time in
            if let undo = start.undo { time = .seconds(undo) }
          }
          .task { await demo.pair(upTo: start.opens) }
          .overlay(alignment: .top) {
            if start.showsFacts { DemoFacts(demo, looksForSound: start.hears != nil) }
          }
          .background { if start.busyTouches > 0 { BusyAtTouches(count: start.busyTouches) } }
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

  /// Seals a photo, an address and a few words as the share page does it, and asks about them as the app does.
  private struct DemoShared: ViewModifier {
    private static let name = "demo.shared"
    let demo: Demo
    let isThere: Bool
    @State private var desk: ShareDesk
    private let folder: SharedFolder

    init(demo: Demo, isThere: Bool) {
      self.demo = demo
      self.isThere = isThere
      let folder = SharedFolder(root: .temporaryDirectory.appending(path: Self.name))
      self.folder = folder
      _desk = State(
        initialValue: ShareDesk(
          client: demo.client, folder: folder, identities: demo.identities, keys: demo.vault,
          defaults: UserDefaults(suiteName: Self.name) ?? .standard))
    }

    func body(content: Content) -> some View {
      content.modifier(ShareLayer(desk: desk, client: demo.client))
        .task {
          guard isThere else { return }
          try? FileManager.default.removeItem(at: folder.root)
          UserDefaults.standard.removePersistentDomain(forName: Self.name)
          try? FileManager.default.createDirectory(
            at: folder.root, withIntermediateDirectories: true)
          while await demo.client.bots().isEmpty || folder.shareAddress() == nil {
            await desk.look()
            guard (try? await Task.sleep(for: .milliseconds(50))) != nil else { return }
          }
          try? seal()
          await desk.look()
        }
    }

    private func seal() throws {
      guard let address = folder.shareAddress(),
        let link = URL(string: "https://market.example/stalls/saturday")
      else { return }
      let writer = try folder.outbox.begin(to: address.key, on: address.device)
      let photo = FileManager.default.temporaryDirectory.appending(path: "Market.jpeg")
      try DemoPictures.photo(1).write(to: photo)
      try writer.add(file: photo, name: "Market.jpeg", type: "image/jpeg")
      try writer.add(link)
      try writer.finish(comment: "Can we go here on Saturday?")
    }
  }

  /// Holds up the main thread for a second as a touch begins, so that the app hears of its beginning and its end late and
  /// together.
  private struct BusyAtTouches: UIViewRepresentable {
    let count: Int

    func makeUIView(context: Context) -> Holder {
      let holder = Holder()
      holder.touches.left = count
      return holder
    }
    func updateUIView(_ view: Holder, context: Context) {}

    final class Holder: UIView {
      let touches = Touches(target: nil, action: nil)

      override func didMoveToWindow() {
        super.didMoveToWindow()
        window?.addGestureRecognizer(touches)
      }
    }

    final class Touches: UIGestureRecognizer {
      var left = 0

      override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        state = .failed
        guard left > 0 else { return }
        left -= 1
        Thread.sleep(forTimeInterval: 1)
      }
    }
  }
#endif
