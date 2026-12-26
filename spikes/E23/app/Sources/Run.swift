// One run: every case after the other, each step written down as one line of JSON on standard output.
import Foundation
import SwiftUI
import WebKit

#if os(macOS)
  import AppKit
  import Darwin
#else
  import UIKit
#endif

/// What the system or the app has put in front of the page, and what has left the app.
@MainActor
final class Eyes {
  static let shared = Eyes()
  private(set) var lostActive = 0
  var cameBackByScheme = 0
  weak var own: HostView?

  init() {
    #if os(macOS)
      let left = NSApplication.didResignActiveNotification
    #else
      let left = UIApplication.willResignActiveNotification
    #endif
    NotificationCenter.default.addObserver(forName: left, object: nil, queue: .main) { _ in
      MainActor.assumeIsolated { Eyes.shared.lostActive += 1 }
    }
  }

  /// Everything beside our own one window.
  func inFront() -> [String] {
    #if os(macOS)
      var all = NSApp.windows.filter { $0.isVisible && $0 !== own?.window }
        .map { "window \(type(of: $0))" }
      all += NSApp.windows.flatMap { $0.sheets }.map { "sheet \(type(of: $0))" }
      return all
    #else
      var all: [String] = []
      for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
        for window in scene.windows {
          var top = window.rootViewController?.presentedViewController
          while let one = top {
            all.append("sheet \(type(of: one))")
            top = one.presentedViewController
          }
        }
      }
      return all
    #endif
  }

  static func clipboard(_ text: String) {
    #if os(macOS)
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
    #else
      UIPasteboard.general.string = text
    #endif
  }
  static func clipboard() -> String {
    #if os(macOS)
      return NSPasteboard.general.string(forType: .string) ?? ""
    #else
      return UIPasteboard.general.string ?? ""
    #endif
  }
}

/// `--name value` of the command line. Without any the run is the owner's sitting.
enum Order {
  static func value(_ name: String) -> String? {
    let all = CommandLine.arguments
    guard let at = all.firstIndex(of: "--\(name)"), at + 1 < all.count else { return nil }
    return all[at + 1]
  }
}

@MainActor
final class Run: ObservableObject {
  @Published var line = "Starting"
  @Published var finished = false
  let id = Order.value("run") ?? "r\(Int.random(in: 100_000...999_999))"
  let mode = Order.value("mode") ?? "sitting"
  let listener = Listener()
  /// Something of the app's that no page may ever hold: made while it runs, so it stands in no file.
  private let secret = "E23SECRET" + UUID().uuidString + "-xinu-host.e23.example.com:4777"
  private static let piece = 700
  private let log = Order.value("log").flatMap { path -> FileHandle? in
    FileManager.default.createFile(atPath: path, contents: nil)
    return FileHandle(forWritingAtPath: path)
  }
  private var number = 0
  private var stage: HostView?
  private var began = false

  func note(_ kind: String, _ more: [String: Any] = [:]) {
    var all = more
    all["kind"] = kind
    all["at"] = Date().timeIntervalSince1970
    guard JSONSerialization.isValidJSONObject(all),
      let data = try? JSONSerialization.data(withJSONObject: all, options: [.sortedKeys])
    else { return }
    // A console that is carried over (the simulator's) stops at a line that is too long, and the app with it: there the
    // lines go into a file, and on the phone they come in pieces.
    if let log {
      log.write(Data("E23 ".utf8) + data + Data("\n".utf8))
      return
    }
    let text = String(decoding: data, as: UTF8.self)
    #if os(iOS)
      let letters = Array(text)
      for from in stride(from: 0, to: letters.count, by: Self.piece) {
        let to = min(from + Self.piece, letters.count)
        print((to < letters.count ? "E23+" : "E23 ") + String(letters[from..<to]))
      }
    #else
      print("E23 " + text)
    #endif
    fflush(stdout)
  }

  func start(on stage: HostView) {
    guard !began else { return }
    began = true
    self.stage = stage
    Eyes.shared.own = stage
    Task {
      listener.start()
      await rest(2)
      note(
        "begin",
        [
          "mode": mode, "run": id, "system": ProcessInfo.processInfo.operatingSystemVersionString,
          "listener": listener.failed,
        ])
      switch mode {
      case "all": await everything(short: false)
      case "sitting":
        await everything(short: true)
        await owner()
      case "idle": await rest(8)
      case "worker": await workerLeash()
      case "closed", "open":
        // One kind alone, so that what the system then shows on the screen has one possible cause.
        await network(short: false, only: mode)
        if mode == "closed" {
          await navigation(short: false, only: mode)
          for way in Self.asks { await one(way, "closed", .all, wait: 2.2) }
        }
      case "prompt": await prompt()
      case "leave": await leave()
      case "memory": await holdSecret()
      case "look": note("left-on-disk", ["files": Self.search(["E23KEPT"])])
      default: note("unknown-mode")
      }
      note("finished", ["listener": listener.failed])
      line = "Finished. The result is on the Mac."
      finished = true
      if mode != "sitting" {
        await rest(0.5)
        exit(0)
      }
    }
  }

  private func frame(
    _ name: String, _ layers: Layers, _ page: String, bridge: Bool = true, scripts: Bool = true,
    whenIdle: WKPreferences.InactiveSchedulingPolicy = .suspend
  ) async -> FreeFrame {
    number += 1
    line = name
    let one = FreeFrame(name, layers)
    if let stage {
      await one.open(
        page, in: stage, run: id, number: number, bridge: bridge, scripts: scripts,
        whenIdle: whenIdle)
    }
    return one
  }

  private static func names(_ layers: Layers) -> [String] {
    Layers.named.filter { layers.contains($0.1) }.map(\.0)
  }

  func everything(short: Bool) async {
    await network(short: short)
    await navigation(short: short)
    await storage(short: short)
    await deviceParts(short: short)
    await bridge()
    await leash(short: short)
    await start()
  }

  // Q1

  private func network(short: Bool, only: String? = nil) async {
    let without: [(String, Layers)] = Layers.named.filter { !["cancel", "store"].contains($0.0) }
    // What is closed comes first: an open page's packets are sent again for seconds after it is gone.
    var cases: [(String, Layers, String)] = [
      ("still", .all, "still.html"), ("closed", .all, "escape.html"),
      ("scripts-off", .all, "scripts-off.html"), ("worker", .all, "worker.html"),
      ("still-open", [], "still.html"),
    ]
    for (name, layer) in without where !short {
      cases.append(("without-\(name)", Layers.all.subtracting(layer), "escape.html"))
    }
    cases += [
      ("scripts-off-open", [], "scripts-off.html"), ("worker-open", [], "worker.html"),
      ("open", [], "escape.html"),
    ]
    let alone = only == "closed" ? ["still", "closed", "scripts-off", "worker"] : only.map { [$0] }
    for (name, layers, page) in cases where alone?.contains(name) ?? true {
      _ = listener.take()
      note(
        "case",
        [
          "part": "net", "case": name, "number": number + 1, "settings": Self.names(layers),
          "page": page,
        ])
      let one = await frame(name, layers, page, scripts: page != "scripts-off.html")
      if page == "escape.html" || page == "worker.html" {
        if !(await one.ready()) { note("not-ready", ["case": name]) }
        one.js(page == "escape.html" ? "all('net')" : "all()")
        await rest(9)
      } else {
        await rest(6)
      }
      let title = await one.ask("document.title")
      note(
        "net",
        [
          "case": name, "said": one.said, "counts": one.counts, "arrived": listener.take(),
          "title": title ?? "no answer",
          "front": Eyes.shared.inFront(),
        ])
      one.close()
      await rest(layers.contains(.policy) ? 2 : 5)
      note("case-end", ["case": name])
    }
  }

  // Q2

  private static let ways = [
    "location", "replace", "link", "link-new", "window-open", "window-blank", "form-get",
    "form-post", "refresh", "frame-top",
    "history", "reload", "own-page", "scheme-own", "scheme-own-frame", "tel", "sms", "mail",
    "store", "universal", "download",
    "download-blob", "download-answer", "data", "blob", "file",
  ]

  private func navigation(short: Bool, only: String? = nil) async {
    // The owner's phone must not start other apps for a control: there `open` tries what stays inside, and our own scheme.
    let control = ["location", "link-new", "window-open", "download", "scheme-own"]
    let cases: [(String, Layers)] = [
      ("closed", .all), ("open", []),
    ]
    for (name, layers) in cases where only == nil || only == name {
      for way in Self.ways {
        if short && name != "closed" && !control.contains(way) { continue }
        _ = listener.take()
        let eyes = Eyes.shared
        let (lost, back) = (eyes.lostActive, eyes.cameBackByScheme)
        let one = await frame("nav-\(name)", layers, "escape.html")
        let ready = await one.ready(within: 20)
        let was = one.web?.url?.absoluteString ?? ""
        let shown = one.counts["page-shown"] ?? 0
        one.js("go('nav', '\(way)')")
        await rest(1.6)
        let now = one.web?.url?.absoluteString ?? ""
        note(
          "nav",
          [
            "case": name, "way": way, "ready": ready,
            "moved": now != was && !now.hasPrefix(was + "#"),
            "to": now == was ? "" : String(now.prefix(60)),
            "pages": (one.counts["page-shown"] ?? 0) - shown,
            "back": one.web?.backForwardList.backList.count ?? -1, "counts": one.counts,
            "arrived": listener.take(),
            "scheme": eyes.cameBackByScheme - back, "lostActive": eyes.lostActive - lost,
            "said": one.said,
            "front": eyes.inFront(),
          ])
        one.close()
        await rest(0.2)
      }
    }
  }

  // Q3

  /// Files of the app that hold one of these words, as they are and in the wide form that the engine's databases use.
  static func search(_ words: [String]) -> [String] {
    let wanted = words.flatMap { [Data($0.utf8), $0.data(using: .utf16LittleEndian) ?? Data()] }
      .filter { !$0.isEmpty }
    let home = URL(fileURLWithPath: NSHomeDirectory())
    var found: [String] = []
    for root in [home, FileManager.default.temporaryDirectory] {
      guard
        let all = FileManager.default.enumerator(
          at: root, includingPropertiesForKeys: [.isRegularFileKey])
      else { continue }
      for case let file as URL in all {
        guard (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
          let data = try? Data(contentsOf: file, options: .mappedIfSafe)
        else { continue }
        if wanted.contains(where: { data.range(of: $0) != nil })
          || words.contains(where: { file.path.contains($0) })
        {
          found.append(file.path.replacingOccurrences(of: home.path, with: "~"))
        }
      }
    }
    return Array(Set(found)).sorted()
  }

  private func storage(short: Bool) async {
    var cases: [(String, Layers)] = [("open", []), ("closed", .all)]
    if !short {
      cases += [("without-store", Layers.all.subtracting(.store)), ("only-store", .store)]
    }
    for (name, layers) in cases {
      let one = await frame("keep-\(name)", layers, "escape.html")
      _ = await one.ready()
      one.js("all('keep')")
      await rest(4)
      let during = Self.search(["E23KEPT-keep-\(name)-\(id)"])
      one.close()
      await rest(4)
      note(
        "kept",
        [
          "case": name, "said": one.said, "during": during,
          "after": Self.search(["E23KEPT-keep-\(name)-\(id)"]),
        ])
    }
  }

  /// Leaves the page open so that whoever started us can end us in the middle, and look at the disk.
  private func leave() async {
    let name = Order.value("case") ?? "closed"
    let one = await frame("leave-\(name)", name == "open" ? [] : .all, "escape.html")
    _ = await one.ready()
    one.js("all('keep')")
    await rest(4)
    note("left-open", ["case": name, "said": one.said])
    await rest(60)
  }

  // Q4

  private static let asks = [
    "camera", "microphone", "screen", "devices", "place", "motion", "motion-events", "paste",
    "paste-command", "copy",
    "copy-command", "copy-frame", "copy-frame-command", "awake-frame", "file", "picker", "colour",
    "print", "share", "alert", "confirm", "prompt",
    "fullscreen", "pointer", "notify",
    "passkey", "pay", "speech", "awake", "gamepads",
  ]
  /// These open something of the system that stays; as a control each gets a start of its own (`--mode prompt`).
  private static let staying = [
    "camera", "microphone", "screen", "place", "motion", "paste", "file", "picker", "colour",
    "print", "share", "fullscreen",
    "notify", "passkey", "pay", "speech",
  ]

  private func one(_ way: String, _ name: String, _ layers: Layers, wait: Double) async {
    let eyes = Eyes.shared
    Eyes.clipboard("E23CLIP-\(id)")
    let lost = eyes.lostActive
    let before = eyes.inFront()
    let one = await frame("device-\(name)", layers, "escape.html")
    let ready = await one.ready()
    one.js("go('device', '\(way)')")
    await rest(wait)
    note(
      "device",
      [
        "case": name, "way": way, "ready": ready,
        "said": one.said.filter { $0["way"] == way }.compactMap { $0["said"] },
        "counts": one.counts, "lostActive": eyes.lostActive - lost,
        "front": eyes.inFront().filter { !before.contains($0) },
        "clipboardChanged": lost == eyes.lostActive ? Eyes.clipboard() != "E23CLIP-\(id)" : false,
      ])
    if mode == "prompt" { await rest(4) }
    one.close()
    await rest(0.2)
  }

  private func deviceParts(short: Bool) async {
    for way in Self.asks { await one(way, "closed", .all, wait: 2.2) }
    for way in Self.asks
    where short ? ["copy", "awake"].contains(way) : !Self.staying.contains(way) {
      await one(way, "open", [], wait: 2.2)
    }
  }

  private func prompt() async {
    await one(
      Order.value("way") ?? "camera", Order.value("case") ?? "open",
      Order.value("case") == "closed" ? .all : [], wait: 5)
  }

  // Q5

  private func bridge() async {
    var globals: [String: [String]] = [:]
    for bridged in [true, false] {
      let one = await frame("names-\(bridged)", .all, "still.html", bridge: bridged)
      await rest(1)
      let all =
        await one.ask(
          "Object.getOwnPropertyNames(window).concat(Object.getOwnPropertyNames(window.webkit || {})).join()"
        ) ?? ""
      globals["\(bridged)"] = all.split(separator: ",").map(String.init)
      one.close()
    }
    let with = Set(globals["true"] ?? [])
    let bare = Set(globals["false"] ?? [])
    let cases: [(String, Layers)] = [("closed", .all), ("open", [])]
    for (name, layers) in cases {
      let one = await frame("bridge-\(name)", layers, "escape.html")
      _ = await one.ready()
      one.js("bridge()")
      await rest(2)
      note(
        "bridge",
        [
          "case": name, "said": one.said, "counts": one.counts,
          "added": Array(with.subtracting(bare)).sorted(), "globals": with.count,
          "app": Int(ProcessInfo.processInfo.processIdentifier), "page": Int(one.process ?? 0),
        ])
      one.close()
    }
  }

  /// Stays with a page open while the memory of its process is looked at from outside. `leaky` hands the page the secret.
  private func holdSecret() async {
    let one = await frame("memory", .all, "leash.html")
    _ = await one.ready()
    if Order.value("case") == "leaky" { _ = await one.ask("window.kept = '\(secret)'; 'given'") }
    note(
      "holding",
      [
        "app": Int(ProcessInfo.processInfo.processIdentifier), "page": Int(one.process ?? 0),
        "secret": secret,
      ])
    await rest(300)
  }

  // Q6 and Q7

  private func alive(_ process: Int32?) -> String {
    guard let process, process > 0 else { return "unknown" }
    if kill(process, 0) == 0 { return "yes" }
    return errno == ESRCH ? "no" : "unknown"
  }

  #if os(macOS)
    private func weight(_ process: Int32?) -> Int {
      guard let process else { return -1 }
      var info = rusage_info_v4()
      let result = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
          proc_pid_rusage(process, RUSAGE_INFO_V4, $0)
        }
      }
      return result == 0 ? Int(info.ri_phys_footprint >> 20) : -1
    }
  #else
    /// The iPhone has no call that tells an app the memory of another process.
    private func weight(_ process: Int32?) -> Int { -1 }
  #endif

  private func leash(short: Bool) async {
    guard let stage else { return }
    // Off the screen. The control lets an unseen page go on.
    let unseen: [(String, Layers, WKPreferences.InactiveSchedulingPolicy, Bool, Double)] = [
      ("closed", .all, .suspend, false, 6), ("control", .all, .none, false, 6),
      ("closed-long", .all, .suspend, false, 30),
      ("closed-sound", .all, .suspend, true, 6),
      ("open-sound", [], .suspend, true, 6),
    ]
    for (name, layers, policy, sound, away) in unseen where !(short && sound) {
      let one = await frame("hidden-\(name)", layers, "leash.html", whenIdle: policy)
      _ = await one.ready()
      if sound { note("sound", ["case": name, "said": await one.ask("play()") ?? "no answer"]) }
      await rest(2)
      let before = await one.ask("how()") ?? ""
      let view = one.web
      if sound && name == "closed-sound" { await view?.setAllMediaPlaybackSuspended(true) }
      view?.removeFromSuperview()
      await rest(away)
      if let view { stage.addSubview(view) }
      let after = await one.ask("how()", within: 4) ?? ""
      note("hidden", ["case": name, "before": before, "after": after, "away": away])
      one.close()
      await rest(0.3)
    }
    #if os(macOS)
      await held()
    #endif
    // An endless loop: the app asks twice a second and ends the page when 5 seconds go by without an answer.
    for start in 1...1 {
      let one = await frame("loop", .all, "leash.html")
      _ = await one.ready()
      let process = one.process
      let answer = await one.ask("1")
      one.js("setTimeout(spin, 100)")
      let began = Date()
      var late = 0.0
      var silent = Date()
      while Date().timeIntervalSince(silent) < 4.5 && Date().timeIntervalSince(began) < 20 {
        let asked = Date()
        if await one.ask("1", within: 0.4) != nil { silent = Date() }
        late = max(late, Date().timeIntervalSince(asked) - 0.4)
        await rest(0.1)
      }
      let noticed = Date().timeIntervalSince(began)
      one.close()
      let closed = Date()
      note("loop-closed", ["page": Int(process ?? 0)])
      var gone = -1.0
      while Date().timeIntervalSince(closed) < (short ? 16 : 25) {
        if alive(process) == "no" {
          gone = Date().timeIntervalSince(closed)
          break
        }
        await rest(0.25)
      }
      let again = await frame("loop-again", .all, "leash.html")
      let ready = await again.ready()
      note(
        "loop",
        [
          "try": start, "answeredBefore": answer ?? "no", "removedAfter": noticed,
          "processGoneAfter": gone, "process": alive(process),
          "appHeldUp": late, "startsAgain": ready, "page": Int(process ?? 0),
        ])
      again.close()
    }
    await workerLeash()
    // Memory, up to a limit of ours, or on the phone until the system ends it.
    let limit = short ? 3000 : 500
    let one = await frame("eats", .all, "leash.html")
    _ = await one.ready()
    let process = one.process
    note(
      "eating",
      [
        "page": Int(process ?? 0), "app": Int(ProcessInfo.processInfo.processIdentifier),
        "at-start": weight(process),
      ])
    one.js("eat(\(limit))")
    let end = Date().addingTimeInterval(short ? 60 : 20)
    var steps: [[Int]] = []
    while Date() < end && !one.ended {
      let eaten = Int(one.said.last { $0["way"] == "eaten" }?["said"] ?? "0") ?? 0
      if steps.last?.first != eaten { steps.append([eaten, weight(process)]) }
      if eaten >= limit { break }
      await rest(0.2)
    }
    note("eaten", ["steps": steps, "endedBySystem": one.ended, "limit": limit])
    await rest(3)
    one.close()
  }

  /// The narrower form: a loop ended by the app's own page, and a worker ended when the page leaves the screen.
  private func workerLeash() async {
    let loop = await frame("worker-loop", .all, "worker.html")
    _ = await loop.ready()
    loop.js("watch()")
    await rest(3)
    let answers = await loop.ask("'still answers'", within: 0.4)
    await rest(5)
    note(
      "worker-loop",
      ["said": loop.said, "whileItSpun": answers ?? "no answer", "page": Int(loop.process ?? 0)])
    await rest(12)
    loop.close()
    for ends in [false, true] {
      let one = await frame("worker-away", .all, "worker.html")
      _ = await one.ready()
      one.js("toil()")
      await rest(3)
      let view = one.web
      view?.removeFromSuperview()
      let asked = Date()
      let left = await one.ask(ends ? "end()" : "ticks", within: 4)
      let took = Date().timeIntervalSince(asked)
      note("worker-left", ["ends": ends, "page": Int(one.process ?? 0)])
      await rest(12)
      note("worker-back", ["ends": ends, "page": Int(one.process ?? 0)])
      if let view { stage?.addSubview(view) }
      let back = await one.ask("ticks", within: 4)
      one.js("toil()")
      await rest(3)
      let again = await one.ask("ticks", within: 4)
      note(
        "worker-away",
        [
          "ends": ends, "endedAfter": took, "left": left ?? "no answer",
          "back": back ?? "no answer",
          "again": again ?? "no answer",
        ])
      one.close()
      await rest(0.5)
    }
  }

  #if os(macOS)
    /// The page is taken out and a dimmed picture of it stands there, as under a sheet. The same clicks before and during.
    private func held() async {
      guard let stage, let window = stage.window else { return }
      let one = await frame("held", .all, "leash.html")
      _ = await one.ready()
      await rest(1)
      let press = {
        let at = stage.convert(NSPoint(x: stage.bounds.midX, y: stage.bounds.midY), to: nil)
        for kind in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
          if let event = NSEvent.mouseEvent(
            with: kind, location: at, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1,
            pressure: 1)
          {
            window.sendEvent(event)
          }
        }
        for kind in [NSEvent.EventType.keyDown, .keyUp] {
          if let event = NSEvent.keyEvent(
            with: kind, location: at, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber, context: nil, characters: "a",
            charactersIgnoringModifiers: "a", isARepeat: false, keyCode: 0)
          {
            window.sendEvent(event)
          }
        }
      }
      if let web = one.web { window.makeFirstResponder(web) }
      for _ in 1...3 {
        press()
        await rest(0.2)
      }
      let before = await one.ask("how()") ?? ""
      let picture = await hold(one)
      for _ in 1...5 {
        press()
        await rest(0.2)
      }
      await rest(3)
      picture?.removeFromSuperview()
      if let web = one.web { stage.addSubview(web) }
      let after = await one.ask("how()", within: 4) ?? ""
      note("held", ["before": before, "after": after, "picture": picture != nil])
      one.close()
    }
  #endif

  private func hold(_ one: FreeFrame) async -> HostView? {
    guard let stage, let web = one.web, let image = try? await web.takeSnapshot(configuration: nil)
    else { return nil }
    #if os(macOS)
      let picture = NSImageView(frame: stage.bounds)
      picture.image = image
      picture.alphaValue = 0.4
    #else
      let picture = UIImageView(frame: stage.bounds)
      picture.image = image
      picture.alpha = 0.4
    #endif
    stage.addSubview(picture)
    web.removeFromSuperview()
    return picture
  }

  // Q8 and Q9

  private func start() async {
    var times: [Double] = []
    for _ in 1...5 {
      let one = await frame("start", .all, "leash.html")
      _ = await one.ready()
      times.append(((one.firstWord ?? -1) * 1000).rounded())
      one.close()
      await rest(0.5)
    }
    note("start", ["ms": times])
    #if os(iOS)
      let one = await frame("typing", .all, "leash.html")
      _ = await one.ready()
      let focus = await one.ask("typeIn()")
      await rest(2)
      note("typing", ["focus": focus ?? "", "barUp": one.web?.bar.window != nil])
      await rest(2)
      one.close()
    #endif
  }

  /// The part that needs the owner's hand: two questions of the system as a control, and his finger on a page that is held.
  private func owner() async {
    #if os(iOS)
      let one = await frame("held", .all, "leash.html")
      _ = await one.ready()
      line = "Tap the page a few times, now"
      await rest(6)
      let before = await one.ask("how()") ?? ""
      line = "It is held now. Tap it again a few times"
      let picture = await hold(one)
      await rest(6)
      picture?.removeFromSuperview()
      if let web = one.web { stage?.addSubview(web) }
      let after = await one.ask("how()", within: 4) ?? ""
      note("held", ["before": before, "after": after, "picture": picture != nil])
      one.close()
      for way in ["camera", "place"] {
        line = "The control: answer the question with Don't Allow"
        await self.one(way, "open", [], wait: 8)
      }
    #endif
  }
}
