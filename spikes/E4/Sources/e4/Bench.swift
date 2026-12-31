import AppKit
import Carbon.HIToolbox
import GuestCore
import MacCore

struct Missing: Error { var what: String }

/// The ten tasks, and what happens to a step whose target is gone. It runs on one thread, one after the other.
final class Bench {
  let work: URL
  let site: String
  let rounds: Int
  private let desk = ThisDesk()
  private(set) var lines: [String] = []
  private var looks: [String: [(ms: Double, things: Int, controls: Int, named: Int)]] = [:]
  private var aims: [Double] = []
  private var round = 0
  /// A task whose steps all went through and whose end state is still not there.
  private var falselyDone = 0

  init(work: URL, site: String, rounds: Int) {
    self.work = work
    self.site = site
    self.rounds = rounds
  }

  private func say(_ line: String) {
    lines.append(line)
    print("E4 \(line)")
    fflush(stdout)
  }

  // MARK: Look, find, press

  @discardableResult private func look() throws -> InsideSight {
    let began = ContinuousClock.now
    let sight = try desk.sight()
    let ms = (ContinuousClock.now - began) / .milliseconds(1)
    let controls = sight.elements.filter(\.isControl)
    looks[sight.app?.name ?? "", default: []].append(
      (ms, sight.elements.count, controls.count, controls.filter { !$0.label.isEmpty }.count))
    return sight
  }
  /// Looks until it is there, as the bot does when a window is slow.
  private func find(
    _ role: String, _ label: String? = nil, within seconds: Double = 5
  ) throws -> (sight: InsideSight, thing: InsideElement) {
    let until = Date.now.addingTimeInterval(seconds)
    var last: InsideSight?
    repeat {
      if let sight = try? look() {
        last = sight
        let all = sight.elements.filter { role.isEmpty || $0.role == role }
        if let thing = all.first(where: { one in
          guard let label else { return true }
          return one.label.localizedCaseInsensitiveContains(label)
            || (one.value ?? "").localizedCaseInsensitiveContains(label)
        }) {
          return (sight, thing)
        }
      }
      Hand.pause(0.3)
    } while Date.now < until
    let seen = (last?.elements ?? []).prefix(40).map { "\($0.role) \"\($0.label.prefix(24))\"" }
    throw Missing(
      what:
        "no \(role) \"\(label ?? "")\" in \(last?.app?.name ?? "nothing"): \(seen.joined(separator: ", "))"
    )
  }
  /// The thing is looked up again right before the press, as in the guest.
  private func press(_ found: (sight: InsideSight, thing: InsideElement), count: Int = 1) throws {
    let began = ContinuousClock.now
    let aim = try desk.aim(sight: found.sight.number, ref: found.thing.ref)
    aims.append((ContinuousClock.now - began) / .milliseconds(1))
    guard let now = aim.element, now.role == found.thing.role, now.label == found.thing.label else {
      throw Missing(what: "the thing has changed before the press")
    }
    Hand.click(now.middle, count: count)
    Hand.pause(0.4)
  }
  private func type(_ text: String) {
    for letter in text { desk.type(letter) }
    Hand.pause(0.2)
  }

  // MARK: Programs

  private func open(_ file: URL, with id: String) throws {
    guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else {
      throw Missing(what: "no \(id) here")
    }
    let how = NSWorkspace.OpenConfiguration()
    how.activates = true
    NSWorkspace.shared.open([file], withApplicationAt: app, configuration: how) { _, _ in }
    let until = Date.now.addingTimeInterval(20)
    while NSWorkspace.shared.frontmostApplication?.bundleIdentifier != id {
      guard Date.now < until else { throw Missing(what: "\(id) did not come to the front") }
      Hand.pause(0.1)
    }
    Hand.pause(1)
  }
  private func quit(_ id: String) {
    for one in NSRunningApplication.runningApplications(withBundleIdentifier: id) {
      one.forceTerminate()
    }
    Hand.pause(0.7)
  }
  private let textEdit = "com.apple.TextEdit"
  private let finder = "com.apple.finder"

  private func folder(_ name: String) throws -> URL {
    let one = work.appending(path: "\(name)-\(round)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: one, withIntermediateDirectories: true)
    return one
  }
  private func document(_ name: String, _ text: String) throws -> URL {
    let file = try folder("text").appending(path: name)
    try text.write(to: file, atomically: true, encoding: .utf8)
    try open(file, with: textEdit)
    return file
  }
  private func read(_ file: URL) -> String {
    (try? String(contentsOf: file, encoding: .utf8)) ?? ""
  }
  private func save() {
    Hand.key(kVK_ANSI_S, .maskCommand)
    Hand.pause(0.8)
  }
  private func sent() -> [String] {
    read(work.appending(path: "sent.txt")).split(separator: "\n").map(String.init)
  }
  private func page(_ name: String) throws {
    let chrome = Process()
    chrome.executableURL = URL(filePath: "/usr/bin/open")
    chrome.arguments = [
      "-na", "Google Chrome", "--args",
      "--user-data-dir=\(work.path(percentEncoded: false))chrome-\(name)-\(round)",
      "--no-first-run",
      "--no-default-browser-check", "--disable-sync", "--disable-background-networking",
      "--use-mock-keychain", "\(site)/\(name)",
    ]
    try chrome.run()
    chrome.waitUntilExit()
    _ = try find("web page", within: 25)
  }

  // MARK: Tasks

  private func task(_ name: String, _ done: () throws -> Bool) {
    var (good, words, took) = (0, [String](), [Double]())
    for one in 1...rounds {
      round = one
      let began = Date.now
      do {
        if try done() {
          good += 1
        } else {
          falselyDone += 1
          words.append("round \(one): every step went through, and the end state is another one")
        }
      } catch let missing as Missing {
        words.append("round \(one): \(missing.what)")
      } catch {
        words.append("round \(one): \(error)")
      }
      took.append(Date.now.timeIntervalSince(began))
      for id in [textEdit, "com.google.Chrome"] { quit(id) }
    }
    say("\(name) \(good) of \(rounds), median \(String(format: "%.1f", Self.at(took, 0.5))) s")
    for one in words { say("  \(name) \(one.prefix(1200))") }
  }
  static func at(_ list: [Double], _ share: Double) -> Double {
    let all = list.sorted()
    return all.isEmpty ? 0 : all[min(all.count - 1, Int(Double(all.count) * share))]
  }

  func run() {
    // Windows of the last run would come back.
    UserDefaults(suiteName: textEdit)?.set(false, forKey: "NSQuitAlwaysKeepsWindows")
    task("T01 type two paragraphs") {
      let file = try document("one.txt", "")
      try press(find("text area"))
      type("The first paragraph, with ümlauts and 3 signs: €.")
      Hand.key(kVK_Return)
      type("The second one.")
      save()
      return read(file) == "The first paragraph, with ümlauts and 3 signs: €.\nThe second one."
    }
    task("T02 replace a word") {
      let file = try document("two.txt", "alpha")
      try press(find("text area", "alpha"))
      Hand.key(kVK_ANSI_A, .maskCommand)
      type("omega")
      save()
      return read(file) == "omega"
    }
    task("T03 bold through the menu") {
      let file = try document(
        "three.rtf", #"{\rtf1\ansi{\fonttbl\f0\fswiss Helvetica;}\f0\fs28 plain}"#)
      try press(find("text area", "plain"))
      Hand.key(kVK_ANSI_A, .maskCommand)
      try press(find("menu", "Format"))
      try press(find("menu item", "Font"))
      try press(find("menu item", "Bold"))
      save()
      return read(file).contains(#"\b"#)
    }
    task("T04 save under a new name") {
      let file = try document("four.txt", "kept")
      Hand.key(kVK_ANSI_S, [.maskCommand, .maskAlternate, .maskShift])
      let field = try find("field", "four")
      try press(field)
      Hand.key(kVK_ANSI_A, .maskCommand)
      type("other")
      try press(find("button", "Save"))
      Hand.pause(0.8)
      let all =
        (try? FileManager.default.contentsOfDirectory(atPath: file.deletingLastPathComponent().path))
        ?? []
      return all.contains { $0.hasPrefix("other") }
    }
    task("T05 make a folder") {
      let place = try folder("make")
      try open(place, with: finder)
      Hand.key(kVK_ANSI_N, [.maskCommand, .maskShift])
      Hand.pause(1)
      type("Letters")
      Hand.key(kVK_Return)
      Hand.pause(0.8)
      return FileManager.default.fileExists(atPath: place.appending(path: "Letters").path)
    }
    task("T06 scroll a list and choose a file") {
      let place = try folder("many")
      for n in 1...200 {
        try "\(n)".write(
          to: place.appending(path: String(format: "file-%03d.txt", n)), atomically: true,
          encoding: .utf8)
      }
      try open(place, with: finder)
      Hand.key(kVK_ANSI_2, .maskCommand)
      Hand.pause(1)
      var found: (sight: InsideSight, thing: InsideElement)?
      for _ in 0..<40 where found == nil {
        found = try? find("", "file-150", within: 0.1)
        if found == nil,
          let list = try look().elements.first(where: { $0.role == "list" || $0.role == "row" })
        {
          Hand.scroll(list.middle, by: 12)
        }
      }
      guard let found else { throw Missing(what: "file-150 never came into sight") }
      try press(found)
      // Whatever is chosen goes, so the folder itself tells what that was.
      Hand.key(kVK_Delete, .maskCommand)
      Hand.pause(1)
      let left = Set((try? FileManager.default.contentsOfDirectory(atPath: place.path)) ?? [])
      return !left.contains("file-150.txt") && left.contains("file-149.txt")
        && left.contains("file-151.txt")
    }
    task("T07 drag a file into a folder") {
      let place = try folder("drag")
      let into = place.appending(path: "Target", directoryHint: .isDirectory)
      try FileManager.default.createDirectory(at: into, withIntermediateDirectories: true)
      try "x".write(to: place.appending(path: "moved.txt"), atomically: true, encoding: .utf8)
      try open(place, with: finder)
      Hand.key(kVK_ANSI_2, .maskCommand)
      Hand.pause(1)
      let (from, to) = try (find("", "moved").thing, find("", "Target").thing)
      // By its icon: elsewhere in a row a drag begins to choose rows.
      Hand.drag(
        CGPoint(x: from.x + min(28, from.width / 2), y: from.middle.y),
        CGPoint(x: to.x + min(40, to.width / 2), y: to.middle.y))
      Hand.pause(1.2)
      return FileManager.default.fileExists(atPath: into.appending(path: "moved.txt").path)
    }
    task("T08 fill in a form and send it") {
      let before = sent().count
      try page("form")
      try press(find("field", "Name"))
      type("Ada")
      try press(find("pop-up", "Colour"))
      try press(find("menu item", "Green"))
      try press(find("checkbox", "gift"))
      try press(find("button", "Place it"))
      Hand.pause(1)
      return sent().dropFirst(before) == ["?name=Ada&colour=Green&gift=yes"]
    }
    task("T09 press a button at the end of a long page") {
      let before = sent().count
      try page("long")
      var found: (sight: InsideSight, thing: InsideElement)?
      for _ in 0..<60 where found == nil {
        found = try? find("button", "At the end", within: 0.1)
        if found == nil, let whole = try look().elements.first(where: { $0.role == "web page" }) {
          Hand.scroll(whole.middle, by: 25)
        }
      }
      guard let found else { throw Missing(what: "the button never came into sight") }
      try press(found)
      Hand.pause(1)
      return sent().dropFirst(before) == ["?long=yes"]
    }
    task("T10 press what is drawn") {
      let before = sent().count
      try page("canvas")
      let title = try find("heading", "Drawing").thing
      // The drawing begins below the line of the title, whose own margin is 0.67 of 36 points.
      Hand.click(CGPoint(x: title.x + 440, y: title.y + title.height + 24 + 230))
      Hand.pause(1)
      return sent().dropFirst(before) == ["?canvas=hit"]
    }
    stale()
    figures()
  }

  /// An old sight must find nothing: neither what is gone, nor what lies behind another program.
  private func stale() {
    var (asked, wrong) = (0, 0)
    func variant(_ name: String, _ change: (URL) throws -> Void) {
      var hits = 0
      for one in 1...rounds {
        round = 100 + one
        do {
          let file = try document("stale.txt", "alpha")
          let found = try find("text area", "alpha")
          try change(file)
          Hand.pause(1)
          asked += 1
          if let aim = try? desk.aim(sight: found.sight.number, ref: found.thing.ref),
            aim.element?.role == found.thing.role, aim.element?.label == found.thing.label
          {
            hits += 1
          }
        } catch { say("  stale, \(name), round \(one): \(error)") }
        quit(textEdit)
      }
      wrong += hits
      say("stale, \(name): \(hits) of \(rounds) were still aimed at")
    }
    variant("window closed") { _ in Hand.key(kVK_ANSI_W, .maskCommand) }
    variant("another program in front") { file in
      try open(file.deletingLastPathComponent(), with: finder)
    }
    variant("program ended") { _ in quit(textEdit) }
    say("stale targets hit: \(wrong) of \(asked)")
  }

  private func figures() {
    say("steps told as done without their end state: \(falselyDone)")
    for (name, all) in looks.sorted(by: { $0.key < $1.key }) {
      let ms = all.map(\.ms)
      let (controls, named) = (all.map(\.controls).reduce(0, +), all.map(\.named).reduce(0, +))
      say(
        "looks at \(name): \(all.count), median \(Int(Self.at(ms, 0.5))) ms, 95th \(Int(Self.at(ms, 0.95))) ms, things \(Int(Self.at(all.map { Double($0.things) }, 0.5))) (most \(all.map(\.things).max() ?? 0)), controls with a name \(controls == 0 ? 0 : named * 100 / controls) %"
      )
    }
    say(
      "looking a target up again: median \(Int(Self.at(aims, 0.5))) ms, 95th \(Int(Self.at(aims, 0.95))) ms"
    )
    var use = rusage()
    getrusage(RUSAGE_SELF, &use)
    say("highest memory of the reader: \(use.ru_maxrss / 1_048_576) MB")
  }
}
