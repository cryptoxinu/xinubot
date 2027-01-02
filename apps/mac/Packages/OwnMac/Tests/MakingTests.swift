import Foundation
import HelperTestSupport
import Synchronization
import Testing

@testable import MacCore
@testable import OwnMac

/// Apple, its image and its installer, as far as a making sees them.
private let least = GuestSize(memoryMb: 4096, cpus: 2)

@MainActor private final class FakeTools: MakingTools {
  var offers: AppleImage? = AppleImage(
    url: URL(string: "https://updates.cdn-apple.com/x.ipsw")!, os: "27.0.0", needs: least)
  var installs = "27.0.0"
  var fault: MakingFault?
  /// What a step throws, when it is no fault of a making.
  var error: (any Error)?
  /// This step never ends by itself.
  var hangs: String?
  /// Is called in the middle of a step.
  var within: [String: @MainActor () -> Void] = [:]
  var done: [String] = []
  var login: GuestLogin?
  var diskBytes: Int?
  let machine = FakeMachine()
  var ended: @MainActor (FirstEnd) -> Void = { _ in }

  private func hang(at step: String) async throws {
    while hangs == step { try await Task.sleep(for: .milliseconds(5)) }
  }

  func newest() async throws -> AppleImage? {
    done.append("newest")
    try await hang(at: "newest")
    if fault == .noImage { throw URLError(.notConnectedToInternet) }
    return offers
  }
  func fetch(_ image: AppleImage, to file: URL, _ percent: @escaping Percent) async throws {
    done.append("fetch")
    try Data("Apple's".utf8).write(to: file)
    percent(50)
    // One that comes too late.
    percent(20)
    percent(0)
    percent(10)
    within["fetch"]?()
    try await hang(at: "fetch")
    if let error { throw error }
    if fault == .download { throw DownloadFault.short }
  }
  func install(
    _ image: URL, into set: URL, size: GuestSize, diskBytes: Int, _ percent: @escaping Percent
  ) async throws -> String {
    done.append("install")
    self.diskBytes = diskBytes
    for part in GuestFolder.parts { try Data("made".utf8).write(to: set.appending(path: part)) }
    percent(100)
    within["install"]?()
    try await hang(at: "install")
    if fault == .install { throw POSIXError(.EIO) }
    return installs
  }
  func first(
    _ set: URL, kit: URL, size: GuestSize, login: GuestLogin,
    ended: @escaping @MainActor (FirstEnd) -> Void
  ) throws -> any GuestMachine {
    done.append("first \(set.lastPathComponent) \(kit.lastPathComponent)")
    if fault == .start { throw ConfigurationFault.storage }
    self.login = login
    self.ended = ended
    return machine
  }
}

@MainActor private final class Lab {
  let clock = TestClock()
  let tools = FakeTools()
  let scratch: Scratch
  let files: GuestFolder
  let login = GuestLogin.new()
  var reports: [Report] = []
  var hasLeft = 0
  var free: Int? = 60_000_000_000
  private(set) var maker: GuestMaker!

  init() throws {
    scratch = try Scratch()
    files = GuestFolder(root: scratch.url.appending(path: "vm/work"))
    maker = GuestMaker(
      .init(
        tools: tools, clock: clock,
        free: { [weak self] _ in self?.free }, report: { [weak self] in self?.reports.append($0) },
        leave: { [weak self] in self?.hasLeft += 1 }))
  }

  func make() {
    maker.take(
      .make(
        attempt: 3, folder: files.root.path(), size: GuestSize(memoryMb: 4096, cpus: 2),
        diskBytes: 60 << 30, kit: "/kit.cdr", login: login))
  }
  func eventually(_ holds: () -> Bool) async {
    while !holds(), !Task.isCancelled { try? await Task.sleep(for: .milliseconds(1)) }
  }
  func inTime(_ holds: () -> Bool) async {
    while !holds(), !Task.isCancelled {
      clock.advance(1)
      try? await Task.sleep(for: .milliseconds(1))
    }
  }
  /// The owner has installed the helper, and it speaks.
  func helperSpeaks() async throws {
    await eventually { self.tools.machine.heard.contains { $0.now != nil } }
    try tools.machine.says(
      GuestWord(
        helper: HelperKit.version, os: "27.0.0", isSignedIn: true, hasDesktop: true,
        now: clock.millis()))
  }
  /// It has left, and it was said once why. Its files are no guest, and Xinu Host takes them away.
  func isGone(_ fault: MakingFault) -> Bool {
    !files.isMade && hasLeft == 1 && reports.last == .notMade(attempt: 3, fault: fault)
  }
  /// Ten seconds go by whenever the watch waits for them.
  func hours(_ hours: Double, until holds: () -> Bool) async {
    for _ in 0..<Int(hours * 360) where !holds() && !Task.isCancelled {
      await eventually { self.clock.waits(GuestMaker.watchEvery) || holds() }
      clock.advance(GuestMaker.watchEvery)
    }
  }
}

@Suite("machine.make", .timeLimit(.minutes(2))) @MainActor struct MakingTests {
  private let lab: Lab
  init() throws { lab = try Lab() }

  @Test func fromApplesImageToTheCopyThatItCanGoBackTo() async throws {
    lab.make()
    try await lab.helperSpeaks()
    await lab.eventually { lab.tools.machine.heard.contains(HostWord(stop: true)) }
    #expect(!lab.files.isMade, "it still runs, so it is none")
    lab.tools.ended(.off)
    await lab.inTime { lab.hasLeft == 1 }
    #expect(
      lab.reports == [
        .making(attempt: 3, step: .image, percent: nil),
        .making(attempt: 3, step: .download, percent: 0),
        .making(attempt: 3, step: .download, percent: 50),
        .making(attempt: 3, step: .download, percent: 0),
        .making(attempt: 3, step: .download, percent: 10),
        .making(attempt: 3, step: .install, percent: 0),
        .making(attempt: 3, step: .install, percent: 100),
        .making(attempt: 3, step: .setUp, percent: nil),
        .making(attempt: 3, step: .shutDown, percent: nil), .made(attempt: 3, os: "27.0.0"),
      ])
    #expect(lab.tools.done == ["newest", "fetch", "install", "first .new-live kit.cdr"])
    #expect(lab.tools.diskBytes == 60 << 30, "as long as Xinu Host said")
    #expect(lab.tools.login == lab.login && lab.files.isMade && lab.files.kept == [.setup])
    #expect(!FileManager.default.fileExists(atPath: lab.files.image.path()))
  }

  @Test(arguments: [MakingFault.noImage, .download, .install, .start])
  func whateverGoesWrongLeavesNothing(_ fault: MakingFault) async {
    lab.tools.fault = fault
    lab.make()
    await lab.eventually { lab.hasLeft > 0 }
    #expect(lab.isGone(fault))
  }

  @Test func whatTheOwnerCanDoSomethingAboutHasItsOwnWords() async throws {
    let cases: [(any Error, MakingFault)] = [
      (DownloadFault.write(ENOSPC), .full), (DownloadFault.write(EIO), .files),
      (DownloadFault.size, .larger), (POSIXError(.ENOSPC), .full), (DownloadFault.short, .download),
      (URLError(.notConnectedToInternet), .download),
    ]
    for (error, fault) in cases {
      let lab = try Lab()
      lab.tools.error = error
      lab.make()
      await lab.eventually { lab.hasLeft > 0 }
      #expect(lab.isGone(fault), "\(error)")
    }
  }

  /// Whatever hangs ends with the program, and so does whatever fills the disk.
  @Test(arguments: [("newest", MakingStep.image), ("fetch", .download), ("install", .install)])
  func noStepTakesForEver(_ step: String, _ now: MakingStep) async {
    lab.tools.hangs = step
    lab.make()
    await lab.eventually { lab.tools.done.last == step }
    let limit = GuestMaker.longest(now) / 3600
    await lab.hours(limit) { lab.hasLeft > 0 }
    #expect(lab.hasLeft == 0, "it still has its time")
    await lab.hours(0.01) { lab.hasLeft > 0 }
    #expect(lab.isGone(.late))
    lab.tools.hangs = nil
  }

  @Test func aDiskThatRunsFullEndsIt() async {
    lab.tools.hangs = "fetch"
    lab.make()
    await lab.eventually { lab.tools.done.last == "fetch" }
    await lab.hours(0.05) { lab.hasLeft > 0 }
    #expect(lab.hasLeft == 0)
    lab.free = GuestMaker.leastFree - 1
    await lab.hours(0.01) { lab.hasLeft > 0 }
    #expect(lab.isGone(.full))
    lab.tools.hangs = nil
  }

  /// A connection at which nobody says anything is no helper, and does not hold up the next one.
  @Test func aHelperThatSaysNothingIsCalledAnew() async throws {
    lab.make()
    await lab.eventually { lab.tools.machine.heard.contains { $0.now != nil } }
    await lab.eventually { lab.clock.waits(GuestMaker.answer) }
    #expect(lab.tools.machine.calls == 1)
    lab.clock.advance(GuestMaker.answer)
    await lab.inTime { lab.tools.machine.calls == 2 }
    try await lab.helperSpeaks()
    await lab.eventually { lab.tools.machine.heard.contains(HostWord(stop: true)) }
    lab.tools.ended(.off)
    await lab.inTime { lab.hasLeft == 1 }
    #expect(lab.files.isMade)
  }

  @Test func onlyApplesImageForThisMacIsTaken() async throws {
    let cases: [(offers: AppleImage?, fault: MakingFault)] = [
      (nil, .noImage),
      (image("https://apple.com.example/x"), .noImage),
      // Apple's framework says that it does not run here, however old it is.
      (image("https://x.apple.com", "26.0", needs: nil), .refused),
      // With more than was kept free for it nothing is made.
      (image("https://x.apple.com", needs: GuestSize(memoryMb: 8192, cpus: 2)), .larger),
      (image("https://x.apple.com", needs: GuestSize(memoryMb: 4096, cpus: 4)), .larger),
    ]
    for (offers, fault) in cases {
      let lab = try Lab()
      lab.tools.offers = offers
      lab.make()
      await lab.eventually { lab.hasLeft > 0 }
      #expect(lab.isGone(fault) && lab.tools.done == ["newest"])
    }
    lab.tools.installs = "27.1.0"
    lab.make()
    await lab.eventually { lab.hasLeft > 0 }
    #expect(lab.isGone(.install), "it is not the one that was looked at")
  }

  @Test("a Mac behind the newest image makes the guest that Apple's framework runs there")
  func newerThanThisMac() async throws {
    // Newer than any Mac that this test runs on.
    lab.tools.offers = image("https://x.apple.com", "99.3.1")
    lab.tools.installs = "99.3.1"
    lab.make()
    try await lab.helperSpeaks()
    await lab.eventually { lab.tools.machine.heard.contains(HostWord(stop: true)) }
    lab.tools.ended(.off)
    await lab.inTime { lab.hasLeft == 1 }
    #expect(lab.files.isMade && lab.reports.last == .made(attempt: 3, os: "99.3.1"))
  }

  @Test("the page hears only of an image that runs here", arguments: [true, false])
  func looksForOne(_ runs: Bool) async throws {
    lab.tools.offers = image("https://x.apple.com", "99.3.1", needs: runs ? least : nil)
    lab.maker.take(.look)
    await lab.eventually { lab.hasLeft > 0 }
    #expect(lab.reports == [.image(os: runs ? "99.3.1" : nil)])
  }

  private func image(
    _ url: String, _ os: String = "27.0.0", needs: GuestSize? = least
  ) -> AppleImage { AppleImage(url: URL(string: url)!, os: os, needs: needs) }

  @Test(arguments: ["fetch", "install"])
  func aStopOrAPauseInTheMiddleEndsItAtOnce(_ step: String) async throws {
    lab.tools.within[step] = { [weak lab] in
      guard let lab else { return }
      lab.maker.take(.stop(attempt: 2))
      #expect(lab.hasLeft == 0, "that was another one")
      lab.maker.take(step == "fetch" ? .stop(attempt: 3) : .pause(attempt: 3))
      #expect(lab.hasLeft == 1)
    }
    lab.make()
    await lab.eventually { lab.hasLeft > 0 }
    try? await Task.sleep(for: .milliseconds(30))
    #expect(lab.isGone(.closed) && !lab.tools.done.contains { $0.hasPrefix("first") })
  }

  @Test func aWindowThatIsClosedEndsItAndNobodyWhoSpeaksWithItToo() async throws {
    lab.tools.machine.hasHelper = false
    lab.make()
    await lab.eventually { lab.tools.machine.done == ["start"] }
    lab.tools.ended(.closed)
    #expect(lab.isGone(.closed), "at once: the guest still runs")

    let other = try Lab()
    other.make()
    await other.eventually { other.tools.machine.done == ["start"] }
    other.maker.alone()
    #expect(other.isGone(.closed))
    let left = try FileManager.default.contentsOfDirectory(
      atPath: other.scratch.url.appending(path: "vm").path())
    #expect(left == [other.files.root.lastPathComponent])
    #expect(try GuestFolder.sweep(other.files.root.deletingLastPathComponent()) == left)
    #expect(!FileManager.default.fileExists(atPath: other.files.root.path()))
  }

  /// Only one that was asked to shut down after its helper had spoken, and did it in order, is a guest.
  @Test(arguments: [
    (false, FirstEnd.off, MakingFault.closed), (false, .failed, .start), (true, .closed, .closed),
    (true, .failed, .shutDown),
  ])
  func anyOtherEndIsNoGuest(_ hasSpoken: Bool, _ end: FirstEnd, _ fault: MakingFault) async throws {
    lab.make()
    if hasSpoken {
      try await lab.helperSpeaks()
      await lab.eventually { lab.tools.machine.heard.contains(HostWord(stop: true)) }
    } else {
      await lab.eventually { lab.tools.machine.heard.contains { $0.now != nil } }
    }
    lab.tools.ended(end)
    if !hasSpoken { lab.tools.machine.hangsUp() }
    await lab.inTime { lab.hasLeft > 0 }
    try? await Task.sleep(for: .milliseconds(20))
    #expect(lab.isGone(fault))
  }

  @Test func aGuestThatDoesNotShutDownIsNothingToGoBackTo() async throws {
    lab.make()
    try await lab.helperSpeaks()
    await lab.inTime { lab.hasLeft > 0 }
    #expect(lab.isGone(.shutDown))
  }

  @Test func oneThatStandsIsNeverTouched() async throws {
    try FileManager.default.createDirectory(at: lab.files.live, withIntermediateDirectories: true)
    for part in GuestFolder.parts {
      try Data("mine".utf8).write(to: lab.files.live.appending(path: part))
    }
    lab.make()
    await lab.eventually { lab.hasLeft > 0 }
    lab.maker.alone()
    #expect(lab.reports.last == .notMade(attempt: 3, fault: .files))
    #expect(lab.files.isMade && lab.tools.done.isEmpty)
  }

  @Test func whoOnlyLooksStartsNothing() async {
    lab.maker.take(.look)
    await lab.eventually { lab.hasLeft > 0 }
    #expect(lab.reports == [.image(os: "27.0.0")] && lab.tools.done == ["newest"])
    #expect(!FileManager.default.fileExists(atPath: lab.files.root.path()))
  }

  @Test func whatIsAnAddressOfApple() {
    for good in ["https://updates.cdn-apple.com/a", "https://apple.com/a", "https://x.apple.com"] {
      #expect(AppleImage.isApples(URL(string: good)!), "\(good)")
    }
    for bad in [
      "http://updates.cdn-apple.com/a", "https://cdn-apple.com.example/a", "https://notapple.com",
      "https://apple.com@example.org/", "file:///apple.com",
    ] { #expect(!AppleImage.isApples(URL(string: bad)!), "\(bad)") }
  }

  @Test func thePasswordIsLongAndCanBeTypedOnAnyKeyboard() {
    let (one, other) = (GuestLogin.new(), GuestLogin.new())
    #expect(one != other && one.password.count == 24 && !"\(one)".contains(one.password))
    let keys = Typing.keys(for: one.password)
    #expect(keys.map(\.text).joined() == one.password + "\r")
    #expect(Set(GuestLogin.letters) == Set(Typing.codes.keys))
    #expect(Set(Typing.codes.values).count == Typing.codes.count)
  }

  @Test func theDiskIsSparseAndNeverMadeOverAnother() throws {
    let file = lab.scratch.url.appending(path: "disk.img")
    try FrameworkTools.makeDisk(file, 223 << 30)
    let values = try file.resourceValues(forKeys: [.fileSizeKey, .totalFileAllocatedSizeKey])
    #expect(values.fileSize == 223 << 30 && (values.totalFileAllocatedSize ?? 0) < 1 << 20)
    #expect(throws: POSIXError.self) { try FrameworkTools.makeDisk(file, 1) }
  }
}

/// A server that a test plays: each request takes the next answer.
private final class PlayedServer: URLProtocol, @unchecked Sendable {
  struct Answer: Sendable {
    var code = 200
    var headers: [String: String] = ["ETag": "\"a\""]
    var body = Data()
    /// The connection breaks after the body.
    var breaks = false
    var goesTo: String?
  }
  static let answers = Mutex<[Answer]>([])
  static let asked = Mutex<[[String: String]]>([])
  /// How often a part has reached the file.
  static let arrived = Mutex(0)

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}
  override func startLoading() {
    Self.asked.withLock { $0.append(request.allHTTPHeaderFields ?? [:]) }
    let answer = Self.answers.withLock { $0.isEmpty ? Answer(code: 404) : $0.removeFirst() }
    let response = HTTPURLResponse(
      url: request.url!, statusCode: answer.code, httpVersion: "HTTP/1.1",
      headerFields: answer.headers)!
    if let to = answer.goesTo.flatMap({ URL(string: $0) }) {
      client?.urlProtocol(self, wasRedirectedTo: URLRequest(url: to), redirectResponse: response)
      return
    }
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    let before = Self.arrived.withLock { $0 }
    client?.urlProtocol(self, didLoad: answer.body)
    guard answer.breaks else {
      client?.urlProtocolDidFinishLoading(self)
      return
    }
    // What is still on its way when a connection breaks is lost. So it breaks once the part has reached the file.
    Thread.detachNewThread { [self] in
      let latest = ContinuousClock.now + .seconds(5)
      while Self.arrived.withLock({ $0 }) == before, ContinuousClock.now < latest { usleep(1000) }
      client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
    }
  }
}

@Suite("machine.fetch", .serialized, .timeLimit(.minutes(1))) struct FetchTests {
  private let scratch: Scratch
  private var place: URL { scratch.url.appending(path: "image") }
  init() throws { scratch = try Scratch() }

  /// The numbers of the tries that brought nothing, before each new one.
  private func fetch(_ answers: [PlayedServer.Answer], most: Int = 1000) async throws -> [Int] {
    PlayedServer.answers.withLock { $0 = answers }
    PlayedServer.asked.withLock { $0 = [] }
    let settings = URLSessionConfiguration.ephemeral
    settings.protocolClasses = [PlayedServer.self]
    let waits = Mutex<[Int]>([])
    let download = try Download(
      URL(string: "https://apple.com/image")!, to: place, most: most,
      isAllowed: AppleImage.isApples
    ) { _ in PlayedServer.arrived.withLock { $0 += 1 } }
    try await download.run(settings) { number in waits.withLock { $0.append(number) } }
    return waits.withLock { $0 }
  }
  private func answer(
    _ body: String, length: Int, code: Int = 200, range: String? = nil, tag: String = "\"a\"",
    breaks: Bool = false
  ) -> PlayedServer.Answer {
    var answer = PlayedServer.Answer(
      code: code,
      // With a type that is known nobody holds the first bytes back to guess it.
      headers: [
        "ETag": tag, "Content-Length": "\(length)", "Content-Type": "application/x-apple-image",
      ], body: Data(body.utf8), breaks: breaks)
    answer.headers["Content-Range"] = range
    return answer
  }
  private var got: String { (try? String(contentsOf: place, encoding: .utf8)) ?? "nothing" }

  @Test func whereTheConnectionBrokeItGoesOn() async throws {
    let waits: [Int]
    do {
      waits = try await fetch([
        answer("Apple", length: 10, breaks: true),
        answer("s mac", length: 5, code: 206, range: "bytes 5-9/10"),
      ])
    } catch {
      Issue.record("\(error) after \(PlayedServer.asked.withLock { $0 }), and the file has \(got)")
      return
    }
    #expect(got == "Apples mac" && waits == [1])
    let second = PlayedServer.asked.withLock { $0.last }
    #expect(second?["Range"] == "bytes=5-" && second?["If-Range"] == "\"a\"")
  }

  @Test func shorterRestartTruncatesThePartialFile() async throws {
    _ = try await fetch([
      answer("partial", length: 10, breaks: true), answer("new", length: 3),
    ])
    #expect(got == "new")
  }

  @Test(arguments: ["bytes 0-4/10", "bytes 5-8/10", "bytes 5-9/20", ""])
  func wrongRange(_ range: String) async {
    await #expect(throws: DownloadFault.answer(206)) {
      try await fetch([
        answer("Apple", length: 10, breaks: true),
        answer("wrong", length: 5, code: 206, range: range),
      ])
    }
    #expect(got == "Apple")
  }

  @Test func anotherFileIsNeverPutBehindTheFirstPart() async throws {
    _ = try await fetch([
      answer("Apple", length: 10, breaks: true), answer("another on", length: 10, tag: "\"b\""),
    ])
    #expect(got == "another on")
    await #expect(throws: DownloadFault.self) {
      try await fetch([
        answer("Apple", length: 10, breaks: true),
        answer("other", length: 5, code: 206, tag: "\"b\""),
      ])
    }
  }

  @Test func itLeavesNoAddressOfApple() async {
    await #expect(throws: DownloadFault.address) {
      try await fetch([.init(code: 302, headers: [:], goesTo: "https://example.org/image")])
    }
    #expect(PlayedServer.asked.withLock { $0.count } == 1)
    #expect(throws: DownloadFault.address) {
      try Download(
        URL(string: "http://apple.com/image")!, to: place, most: 1000,
        isAllowed: AppleImage.isApples
      ) { _ in }
    }
  }

  /// Neither what it says it will send nor what it sends without a word goes beyond the room that was made for it.
  @Test func moreThanThereIsRoomForIsNotLoaded() async throws {
    _ = try await fetch([answer("Apple", length: 5)], most: 5)
    #expect(got == "Apple")
    var silent = answer("Apples", length: 6)
    silent.headers["Content-Length"] = nil
    for long in [answer("Apples", length: 6), silent] {
      await #expect(throws: DownloadFault.size) { try await fetch([long, long], most: 5) }
      #expect(PlayedServer.asked.withLock { $0.count } == 1 && got.count <= 5)
    }
  }

  @Test func whatIsRefusedIsNotAskedForAgainAndTroubleIsOnlySoOften() async {
    await #expect(throws: DownloadFault.answer(403)) { try await fetch([.init(code: 403)]) }
    #expect(PlayedServer.asked.withLock { $0.count } == 1)
    await #expect(throws: DownloadFault.short) {
      try await fetch(Array(repeating: .init(code: 503), count: 20))
    }
    #expect(PlayedServer.asked.withLock { $0.count } == Download.tries)
  }
}
