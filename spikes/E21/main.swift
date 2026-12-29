import AppKit
import Darwin

// The runner gives this test only synthetic folders. Never log a path or a bookmark.
final class Trial: NSObject, NSApplicationDelegate {
  var incoming: URL?
  let store = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("choice.bin")

  func application(_ application: NSApplication, open urls: [URL]) {
    incoming = urls.first
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    DispatchQueue.main.async {
      do {
        try self.run()
        exit(0)
      } catch {
        let reason = error as NSError
        print("E21 failure \(reason.domain) \(reason.code)")
        exit(1)
      }
    }
  }

  func run() throws {
    precondition(store.path.contains("/Containers/"), "needs App Sandbox")
    let mode = CommandLine.arguments.last!
    if mode == "panel" {
      let panel = NSOpenPanel()
      panel.canChooseDirectories = true
      panel.canChooseFiles = false
      let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
      panel.directoryURL = folder
      DispatchQueue.main.asyncAfter(deadline: .now() + 2) { panel.ok(nil) }
      DispatchQueue.main.asyncAfter(deadline: .now() + 6) { panel.cancel(nil) }
      guard panel.runModal() == .OK, let selected = panel.url, selected.path == folder.path else {
        print("E21 panel unavailable")
        exit(2)
      }
      incoming = selected
    }
    if let incoming {
      let data = try incoming.bookmarkData(
        options: [.withSecurityScope, .securityScopeAllowOnlyReadAccess],
        includingResourceValuesForKeys: nil,
        relativeTo: nil)
      try data.write(to: store, options: .atomic)
      print("E21 saved \(mode == "panel" ? "panel" : "open document")")
    } else {
      precondition(mode == "restart")
    }
    var stale = false
    let root = try URL(
      resolvingBookmarkData: Data(contentsOf: store),
      options: [.withSecurityScope, .withoutUI, .withoutMounting], relativeTo: nil,
      bookmarkDataIsStale: &stale)
    precondition(!stale && root.startAccessingSecurityScopedResource())
    defer { root.stopAccessingSecurityScopedResource() }
    let outside = root.deletingLastPathComponent().appendingPathComponent("E21nameOutside.txt")
    precondition(!FileManager.default.isReadableFile(atPath: outside.path))
    let names = Set((1...20).map { "E21name\($0).txt" })
    let files = try FileManager.default.contentsOfDirectory(
      at: root, includingPropertiesForKeys: nil)
    precondition(names.isSubset(of: Set(files.map(\.lastPathComponent))))
    print("E21 bookmark \(incoming == nil ? "restart" : "initial") names=20 outside=0")
    let before = clock()
    var start = rusage()
    getrusage(RUSAGE_SELF, &start)
    for (field, word) in [
      ("kMDItemFSName", "E21name"), ("kMDItemTextContent", "sunflowercobalt"),
      ("kMDItemFSName", "E21load"),
    ] {
      let q = NSMetadataQuery()
      q.searchScopes = [root]
      q.predicate = NSPredicate(format: "%K CONTAINS[cd] %@", field, word)
      let deadline = Date(timeIntervalSinceNow: 3)
      let started = q.start()
      while started && q.isGathering && Date() < deadline && q.resultCount < 200 {
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02))
      }
      q.disableUpdates()
      let paths = (0..<min(200, q.resultCount)).compactMap { i in
        (q.result(at: i) as? NSMetadataItem)?.value(forAttribute: NSMetadataItemPathKey) as? String
      }
      let urls = paths.map { URL(fileURLWithPath: $0) }
      let escaped = urls.filter { $0.deletingLastPathComponent().path != root.path }.count
      print(
        "E21 \(word) started=\(started) gathering=\(q.isGathering) hits=\(paths.count) planted=\(names.intersection(urls.map(\.lastPathComponent)).count) outside=\(escaped)"
      )
      q.stop()
      precondition(escaped == 0)
    }
    var end = rusage()
    getrusage(RUSAGE_SELF, &end)
    print(
      "E21 three queries cpu_ms=\(1000 * Double(clock() - before) / Double(CLOCKS_PER_SEC)) peak_growth=\(end.ru_maxrss-start.ru_maxrss)"
    )
    if incoming == nil { try FileManager.default.removeItem(at: store) }
  }
}
let app = NSApplication.shared
let trial = Trial()
app.delegate = trial
app.run()
