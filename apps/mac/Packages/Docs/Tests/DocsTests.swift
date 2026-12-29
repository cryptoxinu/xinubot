import AppKit
import DocsWork
import Foundation
import HelperTestSupport
import PDFKit
import Synchronization
import Testing
import XinuProtocol

@testable import Docs
@testable import HelperCore

private final class Token {}
private let job = "fjb_01JV0000000000000000000000"

/// The data folder with the folder of one job, and the real worker beside the tests.
private final class Lab: Sendable {
  static let tool = Bundle(for: Token.self).bundleURL.deletingLastPathComponent()
    .appending(path: "DocsTool").resolvingSymlinksInPath().path(percentEncoded: false)
  let data: URL
  let folder: URL
  let desk: DocsDesk
  let clock = TestClock()

  init(_ tools: (any DocsTools)? = nil) throws {
    data = URL.forTests.appending(path: "docs-\(UUID().uuidString)")
    folder = data.appending(path: "work/file-jobs/\(job)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    desk = DocsDesk(data: data, tools: tools ?? DocsTool(path: Self.tool), clock: clock)
  }
  deinit { try? FileManager.default.removeItem(at: data) }

  func put(_ bytes: Data, as name: String = "input-1") throws {
    try bytes.write(to: folder.appending(path: name))
  }
  func start(_ ask: DocsStartParams) async throws -> Bool {
    let params = try jsonValue(ask)
    try HelperSchema.shared.check(.docsStart, from: "daemon", params: params)
    return try fromJSON(DocsStarted.self, try await desk.handle(.docsStart, params)).started
  }
  func status() async throws -> DocsStatus {
    let now = try await desk.handle(.docsStatus, .object(["jobId": .string(job)]))
    try HelperSchema.shared.check(.docsStatus, result: now)
    return try fromJSON(DocsStatus.self, now)
  }
  func cancel() async throws -> Bool {
    let said = try await desk.handle(.docsCancel, .object(["jobId": .string(job)]))
    return try fromJSON(DocsCancelled.self, said).ended
  }
  /// One step to its end.
  func run(_ ask: DocsStartParams) async throws -> DocsStatus {
    #expect(try await start(ask))
    while true {
      let now = try await status()
      if now.state != .running { return now }
      try await Task.sleep(for: .milliseconds(20))
    }
  }
  func made(_ path: String) throws -> Data { try Data(contentsOf: folder.appending(path: path)) }
  func sizes(_ step: String) throws -> [[Int]] {
    try JSONDecoder().decode([[Int]].self, from: made("\(step)/sizes.json"))
  }
  func code(_ work: () async throws -> Void) async -> ErrorCode? {
    do { try await work() } catch { return (error as? HelperFailure)?.code }
    return nil
  }
}

private func ask(
  _ op: DocsStartParams.Op, step: String = "one", _ files: [String] = ["input-1"],
  pages: [DocsPage]? = nil, dpi: Int? = nil, edge: Int? = nil, form: DocsStartParams.Form? = nil,
  places: Bool? = nil, languages: [String]? = nil
) -> DocsStartParams {
  DocsStartParams(
    jobId: job, step: step, op: op, files: files, pages: pages, dpi: dpi, edge: edge, form: form,
    places: places, languages: languages)
}

/// The dots of `p-<n>.raw`, as the daemon unpacks them.
private struct Dots {
  let bytes: Data
  let size: [Int]
  init(_ packed: Data, _ size: [Int]) throws {
    bytes = try (packed as NSData).decompressed(using: .zlib) as Data
    self.size = size
    #expect(bytes.count == size[0] * size[1] * 3)
  }
  /// From the upper left corner.
  func at(_ x: Int, _ y: Int) -> [UInt8] {
    let from = (y * size[0] + x) * 3
    return Array(bytes[from..<from + 3])
  }
  func isRed(_ x: Int, _ y: Int) -> Bool {
    let dot = at(x, y)
    return dot[0] > 200 && dot[1] < 60 && dot[2] < 60
  }
  func isWhite(_ x: Int, _ y: Int) -> Bool { at(x, y).allSatisfy { $0 > 250 } }
}

/// A Mac of its own inside another one, as GitHub lends them, has no part that the careful reader of pictures needs.
private let isVirtual: Bool = {
  var (is1, size): (Int32, Int) = (0, 4)
  return sysctlbyname("kern.hv_vmm_present", &is1, &size, nil, 0) == 0 && is1 != 0
}()

@Suite("docs", .serialized) struct DocsTests {
  @Test("pages are drawn as they are seen, with their own turn and the one that was asked for")
  func draws() async throws {
    let lab = try Lab()
    try lab.put(Fixture.two)
    let pages = [
      DocsPage(file: 0, page: 1), DocsPage(file: 0, page: 2), DocsPage(file: 0, page: 1, turn: 180),
    ]
    let end = try await lab.run(ask(.render, pages: pages, dpi: 72, form: .raw))
    #expect(end.state == .done && end.done == 3 && end.step == "one", "\(end)")
    let sizes = try lab.sizes("one")
    #expect(sizes == [[200, 400], [400, 200], [200, 400]])
    let dots = try sizes.enumerated().map {
      try Dots(lab.made("one/p-\($0.offset + 1).raw"), $0.element)
    }
    #expect(dots[0].isRed(100, 50) && dots[0].isWhite(100, 350))
    // Turned clockwise its top is on the right.
    #expect(dots[1].isRed(350, 100) && dots[1].isWhite(50, 20))
    #expect(dots[2].isRed(100, 350) && dots[2].isWhite(100, 50))
  }

  @Test("a picture for a person has the long side that was asked for")
  func pictures() async throws {
    let lab = try Lab()
    try lab.put(Fixture.two)
    let pages = [DocsPage(file: 0, page: 2)]
    #expect(
      try await lab.run(ask(.render, pages: pages, edge: 1000, form: .png)).state == .done)
    #expect(try lab.sizes("one") == [[1000, 500]])
    let image = try #require(NSBitmapImageRep(data: lab.made("one/p-1.png")))
    #expect(image.pixelsWide == 1000 && image.pixelsHigh == 500)
  }

  @Test("a signature and a file that hangs on a page are not drawn, and a field is")
  func leftOut() async throws {
    let lab = try Lab()
    try lab.put(Fixture.fields)
    let pages = [DocsPage(file: 0, page: 1)]
    #expect(try await lab.run(ask(.render, pages: pages, form: .raw)).state == .done)
    let dots = try Dots(lab.made("one/p-1.raw"), try lab.sizes("one")[0])
    // The framework draws a field in a way of its own, so its colour is not that of the fixture.
    #expect(!dots.isWhite(100, 75), "the field")
    #expect(dots.isWhite(100, 175), "the signature: \(dots.at(100, 175))")
    #expect(dots.isWhite(100, 275), "the file: \(dots.at(100, 275))")
  }

  private struct Found: Decodable {
    struct Page: Decodable {
      let width: Double
      let height: Double
      let text: String
    }
    struct Field: Decodable, Equatable {
      let name: String
      let value: String
    }
    let pages: [Page]
    let fields: [Field]
    let comments: [String]
  }

  @Test("the words of each page, the fields and the comments are read")
  func reads() async throws {
    let lab = try Lab()
    try lab.put(Fixture.two)
    try lab.put(Fixture.fields, as: "input-2")
    #expect(try await lab.run(ask(.read)).done == 2)
    let two = try JSONDecoder().decode(Found.self, from: lab.made("one/read.json"))
    #expect(two.pages.map(\.width) == [200, 400] && two.pages.map(\.height) == [400, 200])
    #expect(two.pages.allSatisfy { $0.text.contains("The heron waits") })
    #expect(try await lab.run(ask(.read, step: "two", ["input-2"])).state == .done)
    let form = try JSONDecoder().decode(Found.self, from: lab.made("two/read.json"))
    #expect(form.fields.contains(.init(name: "Name", value: "Wren Alderlake")))
    #expect(form.comments == ["a list"])
  }

  /// A word of `read.json` and its place.
  private struct Placed: Decodable {
    struct Page: Decodable { let words: [Word]? }
    struct Word: Decodable {
      let text: String
      let area: PageArea?
    }
    let pages: [Page]
  }

  @Test("words are read with their places on the page as it is seen, and a note without one")
  func places() async throws {
    let lab = try Lab()
    try lab.put(Fixture.two)
    #expect(try await lab.run(ask(.read, places: true)).state == .done)
    let found = try JSONDecoder().decode(Placed.self, from: lab.made("one/read.json"))
    for page in found.pages {
      #expect(page.words?.map(\.text) == ["The", "heron", "waits"])
    }
    // Written at half the height of an upright sheet: `heron` stands in the middle of the page.
    let upright = try #require(found.pages[0].words?[1].area)
    #expect(upright.top > 0.4 && upright.bottom < 0.55 && upright.left > 0.2 && upright.right < 0.7)
    // The same sheet turned to its right side: what was from the left is now from the top.
    let turned = try #require(found.pages[1].words?[1].area)
    #expect(abs(turned.top - upright.left) < 0.001 && abs(turned.bottom - upright.right) < 0.001)
    #expect(abs(turned.left - (1 - upright.bottom)) < 0.001)

    try lab.put(Fixture.fields, as: "input-2")
    #expect(try await lab.run(ask(.read, step: "two", ["input-2"], places: true)).state == .done)
    let noted = try JSONDecoder().decode(Placed.self, from: lab.made("two/read.json"))
    let name = try #require(noted.pages[0].words?.first { $0.text == "Wren Alderlake" })
    #expect(name.area == PageArea(left: 0.25, top: 0.125, right: 0.75, bottom: 0.25))
    let list = try #require(noted.pages[0].words?.first { $0.text == "a list" })
    #expect(list.area == nil)
    // Nobody is told of places who has not asked.
    #expect(try await lab.run(ask(.read, step: "three")).state == .done)
    let plain = try JSONDecoder().decode(Placed.self, from: lab.made("three/read.json"))
    #expect(plain.pages.allSatisfy { $0.words == nil })
  }

  @Test("a new file is made of pictures alone, and what was marked is black in them")
  func rebuilds() async throws {
    let lab = try Lab()
    try lab.put(Fixture.two)
    let gone = PageArea(left: 0.05, top: 0.4, right: 0.95, bottom: 0.6)
    let pages = [DocsPage(file: 0, page: 1, areas: [gone]), DocsPage(file: 0, page: 2)]
    let done = try await lab.run(ask(.rebuild, pages: pages, dpi: 144))
    #expect(done.state == .done && done.done == 2)
    #expect(try lab.sizes("one") == [[400, 800], [800, 400]])
    let bytes = try lab.made("one/rebuilt.pdf")
    let made = try #require(PDFDocument(data: bytes))
    #expect(made.pageCount == 2)
    #expect(made.page(at: 0)?.bounds(for: .mediaBox).size == CGSize(width: 200, height: 400))
    #expect(made.page(at: 1)?.bounds(for: .mediaBox).size == CGSize(width: 400, height: 200))
    for n in 0..<2 { #expect((made.page(at: n)?.string ?? "").isEmpty) }
    #expect(bytes.range(of: Data("Helvetica".utf8)) == nil)

    try lab.put(bytes, as: "input-3")
    let both = [DocsPage(file: 0, page: 1), DocsPage(file: 0, page: 2)]
    let drawn = ask(.render, step: "two", ["input-3"], pages: both, dpi: 144, form: .raw)
    #expect(try await lab.run(drawn).state == .done)
    let first = try Dots(lab.made("two/p-1.raw"), lab.sizes("two")[0])
    #expect(first.isRed(200, 100) && first.isWhite(200, 300) && first.isWhite(200, 600))
    for y in stride(from: 322, to: 478, by: 4) {
      for x in stride(from: 22, to: 378, by: 4) {
        #expect(first.at(x, y).allSatisfy { $0 < 16 }, "\(x) \(y)")
      }
    }
    // The other page is as it was: red at its right side, and nothing on it was painted.
    let second = try Dots(lab.made("two/p-2.raw"), lab.sizes("two")[1])
    #expect(second.isRed(700, 200) && second.isWhite(100, 200))
  }

  @Test("a new file that nobody could read back ends as too large, and with fewer dots it is made")
  func stopsLarge() async throws {
    let lab = try Lab()
    try lab.put(Fixture.noise(pages: 8))
    let pages = (1...8).map { DocsPage(file: 0, page: $0) }
    let large = try await lab.run(ask(.rebuild, pages: pages, dpi: 300))
    let size = (try? lab.made("one/rebuilt.pdf").count) ?? 0
    #expect(large.state == .failed && large.code == .tooLarge, "\(large), \(size) bytes")
    // It ended on the way, and not after the last page.
    #expect(large.done < 8)
    let small = try await lab.run(ask(.rebuild, step: "two", pages: pages, dpi: 150))
    #expect(small.state == .done && small.done == 8)
    #expect(try lab.made("two/rebuilt.pdf").count <= 50 * 1024 * 1024)
  }

  @Test("what cannot be opened or drawn says why, in words that hold nothing of the file")
  func refuses() async throws {
    let lab = try Lab()
    let first = [DocsPage(file: 0, page: 1)]
    try lab.put(Data("%PDF-1.7 broken".utf8), as: "broken")
    try lab.put(Fixture.vast, as: "vast")
    try lab.put(Fixture.two, as: "two")
    let locked = lab.folder.appending(path: "locked")
    #expect(
      PDFDocument(data: Fixture.two)!.write(
        to: locked, withOptions: [.userPasswordOption: "x", .ownerPasswordOption: "y"]))
    let broken = try await lab.run(ask(.read, step: "a", ["broken"]))
    #expect(broken.state == .failed && broken.code == .invalidFile)
    let password = try await lab.run(ask(.read, step: "b", ["locked"]))
    #expect(password.code == .invalidFile && password.message == "the file asks for a password")
    let vast = try await lab.run(ask(.render, step: "c", ["vast"], pages: first, dpi: 300))
    #expect(vast.code == .tooLarge)
    let missing = [DocsPage(file: 0, page: 3)]
    let page = try await lab.run(ask(.render, step: "d", ["two"], pages: missing))
    #expect(page.code == .invalidArgument && page.message == "the file has no such page")
    let absent = try await lab.run(ask(.read, step: "e", ["nothing"]))
    #expect(absent.code == .invalidFile)
  }

  @Test("the page of Xinu Bot is printed on A4, and nothing that it names is loaded")
  func prints() async throws {
    let lab = try Lab()
    let secret = lab.data.appending(path: "secret.txt")
    try Data("a line of another file".utf8).write(to: secret)
    let rows = (1...60).map { "<p>Paragraph \($0) of the letter</p>" }.joined()
    let html = """
      <meta charset="utf-8"><h1>To the harbour office</h1>\(rows)
      <iframe src="\(secret.absoluteString)"></iframe><script>document.write("run")</script>
      """
    try lab.put(Data(html.utf8), as: "page")
    let end = try await lab.run(ask(.print, ["page"]))
    #expect(end.state == .done, "\(end)")
    let file = try #require(PDFDocument(data: lab.made("one/print.pdf")))
    let size = try #require(file.page(at: 0)).bounds(for: .mediaBox).size
    #expect(file.pageCount > 1 && abs(size.width - 595) < 2 && abs(size.height - 842) < 2)
    let text = file.string ?? ""
    #expect(text.contains("To the harbour office") && text.contains("Paragraph 60 of the letter"))
    #expect(!text.contains("another file") && !text.contains("run"))
    let left = try FileManager.default.contentsOfDirectory(
      atPath: lab.folder.appending(path: "one").path(percentEncoded: false))
    #expect(Set(left) == [".done", "print.pdf"])
  }

  @Test("lines and their corners are found in a picture")
  func finds() throws {
    let image = Fixture.picture(["Harbour ledger 1928", "Total 10.70"])
    let found = try lines(in: image, languages: [], quick: isVirtual)
    let last = try #require(found.last)
    #expect(last.text.contains("10.70"), "\(found)")
    let (left, top, low) = (last.corners[0][0], last.corners[0][1], last.corners[3][1])
    #expect(abs(left - 0.1) < 0.03 && top > 0.25 && low < 0.5 && top < low, "\(last.corners)")
  }

  @Test(
    "the worker reads the words of a picture in its sandbox",
    .disabled(
      if: isVirtual,
      "a virtual Mac cannot read them; runs by hand: the tests of Docs on a real Mac"))
  func readsPictures() async throws {
    let lab = try Lab()
    let image = Fixture.picture(["Harbour ledger 1928", "Total 10.70"])
    try FileManager.default.createDirectory(
      at: lab.folder.appending(path: "drawn"), withIntermediateDirectories: false)
    try lab.put(Fixture.encoded(image, as: "public.png"), as: "drawn/p-1.png")
    let end = try await lab.run(ask(.ocr, ["drawn/p-1.png"], languages: ["en"]))
    #expect(end.state == .done && end.done == 1, "\(end)")
    #expect(String(decoding: try lab.made("one/words.json"), as: UTF8.self).contains("10.70"))
  }

  @Test("the reader of pictures takes what was drawn here and nothing else")
  func onlyDrawn() async throws {
    let lab = try Lab()
    let image = Fixture.picture(["Harbour ledger"])
    try lab.put(Fixture.encoded(image, as: "public.jpeg"), as: "photo")
    try lab.put(Fixture.two, as: "paper")
    for name in ["photo", "paper"] {
      let end = try await lab.run(ask(.ocr, step: "of-\(name)", [name]))
      #expect(end.state == .failed && end.code == .invalidFile, "\(name): \(end)")
    }
    let klingon = try await lab.run(ask(.ocr, ["photo"], languages: ["tlh"]))
    #expect(klingon.code == .invalidArgument)
  }

  @Test(
    "one step at a time; a cancelled one has ended when that is said, and is not known any more")
  func oneAtATime() async throws {
    let tools = Tools()
    let lab = try Lab(tools)
    #expect(try await lab.status().state == .gone)
    #expect(try await lab.start(ask(.read)))
    #expect(try await lab.start(ask(.read, step: "two")) == false)
    #expect(try await lab.status().state == .running)
    try Data([1, 1, 1]).write(to: lab.folder.appending(path: "one/.done"))
    #expect(try await lab.status().done == 3)
    #expect(try await lab.cancel())
    #expect(tools.runs.withLock { $0.map(\.wasStopped) } == [true])
    #expect(try await lab.status().state == .gone)
    #expect(try await lab.cancel(), "nothing is left of what nobody knows")
    #expect(try await lab.start(ask(.read, step: "two")))
  }

  @Test("the end of a step is known for a day")
  func aDay() async throws {
    let tools = Tools()
    let lab = try Lab(tools)
    #expect(try await lab.start(ask(.read)))
    tools.runs.withLock { $0[0] }.end(0)
    while try await lab.status().state == .running { await Task.yield() }
    #expect(try await lab.status().state == .done)
    lab.clock.advance(DocsDesk.kept + 1)
    // Old ones go when the next one comes, of whatever job: with none, nothing here works.
    let other = "fjb_01JV0000000000000000000001"
    try FileManager.default.createDirectory(
      at: lab.data.appending(path: "work/file-jobs/\(other)"), withIntermediateDirectories: false)
    var next = ask(.read)
    next.jobId = other
    #expect(try await lab.start(next))
    #expect(try await lab.status().state == .gone)
  }

  @Test("it works in the folder of the job and in no other")
  func onlyThere() async throws {
    let tools = Tools()
    let lab = try Lab(tools)
    #expect(try await lab.start(ask(.read)))
    #expect(try await lab.cancel())
    #expect(await lab.code { _ = try await lab.start(ask(.read)) } == .conflict)
    let pages = [DocsPage(file: 1, page: 1)]
    #expect(
      await lab.code { _ = try await lab.start(ask(.render, step: "two", pages: pages)) }
        == .invalidArgument)
    for files in [["../secret"], ["/etc/hosts"], [".hidden"]] {
      #expect(throws: HelperFailure.self) {
        try HelperSchema.shared.check(
          .docsStart, from: "daemon", params: try jsonValue(ask(.read, files)))
      }
    }
    // The folder of the job is a link to another one.
    let away = lab.data.appending(path: "away")
    try FileManager.default.moveItem(at: lab.folder, to: away)
    #expect(await lab.code { _ = try await lab.start(ask(.read, step: "three")) } == .notFound)
    try FileManager.default.createSymbolicLink(at: lab.folder, withDestinationURL: away)
    #expect(await lab.code { _ = try await lab.start(ask(.read, step: "three")) } == .notFound)
    #expect(tools.runs.withLock { $0.count } == 1)
  }

  @Test("a process that takes too long, or is stopped, is ended by force")
  func ends() async throws {
    let slow = try DocsRun("/bin/sleep", ["60"], patience: 0.2)
    #expect(await slow.ended() == nil)
    let long = try DocsRun("/bin/sleep", ["60"], patience: 60)
    long.stop()
    #expect(await long.ended() == nil)
    let quick = try DocsRun("/usr/bin/false", [], patience: 60)
    #expect(await quick.ended() == 1)
  }

  @Test(
    "whoever opens a file reaches no file of the owner, no network, no other program, and leaves no link",
    arguments: [DocsTool.closed, DocsTool.withoutNetwork])
  func sandbox(_ rules: String) async throws {
    let lab = try Lab()
    let out = lab.folder.appending(path: "out")
    try FileManager.default.createDirectory(at: out, withIntermediateDirectories: false)
    try lab.put(Data("x".utf8))
    let (job, own) = (try #require(real(lab.folder)), try #require(real(out)))
    let home = lab.data.appending(path: "home")
    try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
    let secret = home.appending(path: "secret")
    try Data("x".utf8).write(to: secret)
    /// The same rules with another program in the place of ours.
    func isLet(_ program: String, _ arguments: String...) async throws -> Bool {
      let run = try DocsRun(
        "/usr/bin/sandbox-exec",
        ["-p", rules, "-D", "TOOL=\(program)", "-D", "JOB=\(job)", "-D", "OUT=\(own)"]
          + ["-D", "HOME=\(try #require(real(home)))", program] + arguments, patience: 20)
      return await run.ended() == 0
    }
    #expect(try await isLet("/usr/bin/true"))
    #expect(try await isLet("/bin/cat", "\(job)/input-1"))
    #expect(try await isLet("/usr/bin/touch", "\(own)/new"))
    #expect(try await !isLet("/bin/cat", try #require(real(secret))))
    #expect(try await !isLet("/usr/bin/touch", "\(job)/new"))
    #expect(try await !isLet("/bin/ln", "-s", "/etc/hosts", "\(own)/link"))
    #expect(try await !isLet("/bin/ln", "\(job)/input-1", "\(own)/link"))
    let server = try Listening()
    let call = ["-z", "-w", "2", "127.0.0.1", "\(server.port)"]
    let outside = try DocsRun("/usr/bin/nc", call, patience: 20)
    #expect(await outside.ended() == 0, "without the rules it answers")
    #expect(try await !isLet("/usr/bin/nc", "-z", "-w", "2", "127.0.0.1", "\(server.port)"))
    #expect(try await !isLet("/usr/bin/env", "/usr/bin/true"))
  }
}

/// A port of this machine that takes calls.
private final class Listening {
  private let socket: Int32
  let port: UInt16
  init() throws {
    let own = Darwin.socket(AF_INET, SOCK_STREAM, 0)
    socket = own
    var place = sockaddr_in()
    place.sin_family = sa_family_t(AF_INET)
    place.sin_addr.s_addr = inet_addr("127.0.0.1")
    var size = socklen_t(MemoryLayout<sockaddr_in>.size)
    let isOpen = withUnsafeMutablePointer(to: &place) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { at in
        bind(own, at, size) == 0 && listen(own, 4) == 0 && getsockname(own, at, &size) == 0
      }
    }
    try #require(isOpen)
    port = UInt16(bigEndian: place.sin_port)
  }
  deinit { close(socket) }
}

/// Steps that end when a test says so.
private final class Tools: DocsTools {
  final class Run: DocsRunning {
    private let state = Mutex<(status: Int32?, isOver: Bool, wasStopped: Bool)>((nil, false, false))
    var wasStopped: Bool { state.withLock { $0.wasStopped } }
    func end(_ status: Int32) { state.withLock { $0 = (status, true, $0.wasStopped) } }
    func stop() { state.withLock { $0 = (nil, true, true) } }
    func ended() async -> Int32? {
      while !state.withLock({ $0.isOver }) { await Task.yield() }
      return state.withLock { $0.status }
    }
  }
  let runs = Mutex<[Run]>([])
  func start(_ ask: DocsStartParams, job: String, out: String) throws -> any DocsRunning {
    let run = Run()
    runs.withLock { $0.append(run) }
    return run
  }
}
