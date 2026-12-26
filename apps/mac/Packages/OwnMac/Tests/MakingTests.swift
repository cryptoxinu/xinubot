import Foundation
import HelperTestSupport
import Synchronization
import Testing

@testable import MacCore
@testable import OwnMac

/// Apple, its image and its installer, as far as a making sees them.
@MainActor private final class FakeTools: MakingTools {
  var offers: AppleImage? = AppleImage(
    url: URL(string: "https://updates.cdn-apple.com/x.ipsw")!, os: "27.0.0")
  var installs = "27.0.0"
  var fault: MakingFault?
  /// Is called in the middle of a step.
  var within: [String: @MainActor () -> Void] = [:]
  var done: [String] = []
  var login: GuestLogin?
  let machine = FakeMachine()
  var ended: @MainActor () -> Void = {}

  func newest() async throws -> AppleImage? {
    done.append("newest")
    if fault == .noImage { throw URLError(.notConnectedToInternet) }
    return offers
  }
  func fetch(_ image: AppleImage, to file: URL, _ percent: @escaping Percent) async throws {
    done.append("fetch")
    try Data("Apple's".utf8).write(to: file)
    percent(50)
    // One that comes too late.
    percent(20)
    within["fetch"]?()
    if fault == .download { throw DownloadFault.short }
  }
  func install(
    _ image: URL, into set: URL, size: GuestSize, _ percent: @escaping Percent
  ) async throws -> String {
    done.append("install")
    for part in GuestFolder.parts { try Data("made".utf8).write(to: set.appending(path: part)) }
    percent(100)
    within["install"]?()
    if fault == .install { throw POSIXError(.EIO) }
    return installs
  }
  func first(
    _ set: URL, kit: URL, size: GuestSize, login: GuestLogin,
    ended: @escaping @MainActor () -> Void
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
  private(set) var maker: GuestMaker!

  init() throws {
    scratch = try Scratch()
    files = GuestFolder(root: scratch.url.appending(path: "vm/work"))
    maker = GuestMaker(
      .init(
        tools: tools, clock: clock,
        hostOs: OperatingSystemVersion(majorVersion: 27, minorVersion: 1, patchVersion: 0),
        report: { [weak self] in self?.reports.append($0) },
        leave: { [weak self] in self?.hasLeft += 1 }))
  }

  func make() {
    maker.take(
      .make(
        attempt: 3, folder: files.root.path(), size: GuestSize(memoryMb: 4096, cpus: 2),
        kit: "/kit.cdr", login: login))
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
        helper: "1", os: "27.0.0", isSignedIn: true, hasDesktop: true, now: clock.millis()))
  }
  /// Nothing of the making is left, and it was said once why.
  func isGone(_ fault: MakingFault) -> Bool {
    let left =
      (try? FileManager.default.contentsOfDirectory(
        atPath: scratch.url.appending(path: "vm").path())) ?? []
    return left.isEmpty && hasLeft == 1 && reports.last == .notMade(attempt: 3, fault: fault)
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
    lab.tools.ended()
    await lab.inTime { lab.hasLeft == 1 }
    #expect(
      lab.reports == [
        .making(attempt: 3, step: .image, percent: nil),
        .making(attempt: 3, step: .download, percent: 0),
        .making(attempt: 3, step: .download, percent: 50),
        .making(attempt: 3, step: .install, percent: 0),
        .making(attempt: 3, step: .install, percent: 100),
        .making(attempt: 3, step: .setUp, percent: nil),
        .making(attempt: 3, step: .shutDown, percent: nil), .made(attempt: 3, os: "27.0.0"),
      ])
    #expect(lab.tools.done == ["newest", "fetch", "install", "first .new-live kit.cdr"])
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

  @Test func onlyApplesImageForThisMacIsTaken() async throws {
    let cases: [(offers: AppleImage?, fault: MakingFault)] = [
      (nil, .noImage),
      (AppleImage(url: URL(string: "https://apple.com.example/x")!, os: "27.0.0"), .noImage),
      (AppleImage(url: URL(string: "https://updates.cdn-apple.com/x")!, os: "27.1.1"), .newer),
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
    lab.tools.ended()
    await lab.inTime { lab.hasLeft > 0 }
    #expect(lab.isGone(.closed))

    let other = try Lab()
    other.make()
    await other.eventually { other.tools.machine.done == ["start"] }
    other.maker.alone()
    #expect(other.isGone(.closed))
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
    try FrameworkTools.makeDisk(file)
    let values = try file.resourceValues(forKeys: [.fileSizeKey, .totalFileAllocatedSizeKey])
    #expect(values.fileSize == 53_687_091_200 && (values.totalFileAllocatedSize ?? 0) < 1 << 20)
    #expect(throws: POSIXError.self) { try FrameworkTools.makeDisk(file) }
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
  private func fetch(_ answers: [PlayedServer.Answer]) async throws -> [Int] {
    PlayedServer.answers.withLock { $0 = answers }
    PlayedServer.asked.withLock { $0 = [] }
    let settings = URLSessionConfiguration.ephemeral
    settings.protocolClasses = [PlayedServer.self]
    let waits = Mutex<[Int]>([])
    let download = try Download(
      URL(string: "https://apple.com/image")!, to: place, isAllowed: AppleImage.isApples
    ) { _ in PlayedServer.arrived.withLock { $0 += 1 } }
    try await download.run(settings) { number in waits.withLock { $0.append(number) } }
    return waits.withLock { $0 }
  }
  private func answer(
    _ body: String, length: Int, code: Int = 200, tag: String = "\"a\"", breaks: Bool = false
  ) -> PlayedServer.Answer {
    .init(
      code: code,
      // With a type that is known nobody holds the first bytes back to guess it.
      headers: [
        "ETag": tag, "Content-Length": "\(length)", "Content-Type": "application/x-apple-image",
      ], body: Data(body.utf8), breaks: breaks)
  }
  private var got: String { (try? String(contentsOf: place, encoding: .utf8)) ?? "nothing" }

  @Test func whereTheConnectionBrokeItGoesOn() async throws {
    let waits: [Int]
    do {
      waits = try await fetch([
        answer("Apple", length: 10, breaks: true), answer("s mac", length: 5, code: 206),
      ])
    } catch {
      Issue.record("\(error) after \(PlayedServer.asked.withLock { $0 }), and the file has \(got)")
      return
    }
    #expect(got == "Apples mac" && waits == [1])
    let second = PlayedServer.asked.withLock { $0.last }
    #expect(second?["Range"] == "bytes=5-" && second?["If-Range"] == "\"a\"")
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
        URL(string: "http://apple.com/image")!, to: place, isAllowed: AppleImage.isApples
      ) { _ in }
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
