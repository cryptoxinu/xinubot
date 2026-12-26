import Darwin
import Foundation
import HelperCore
import Synchronization
import XPC
import XinuProtocol

/// The words between Xinu Host and the program of root. A message is a dictionary with `call`, its parameters as JSON in
/// `body`, and for `stage` the image as an open file in `image`. The answer has `body`, or the reason in `fault`.
enum PlaceCall: String, Sendable {
  case placement, stage, place, back, again, good, alive, failed, rests
}
struct PlaceWords: Codable, Sendable {
  var release: ReleaseEntry?
  /// The digest for `place`, and a version for the others.
  var name: String?
  var fault: PlaceFault?
}
enum PlaceMessage {
  static let largest = 64 * 1024

  static func data(_ message: xpc_object_t, _ key: String) -> Data? {
    var length = 0
    guard let bytes = xpc_dictionary_get_data(message, key, &length), length <= largest else {
      return nil
    }
    return Data(bytes: bytes, count: length)
  }
  static func set(_ message: xpc_object_t, _ key: String, _ data: Data) {
    data.withUnsafeBytes { bytes in
      if let base = bytes.baseAddress { xpc_dictionary_set_data(message, key, base, bytes.count) }
    }
  }
}

/// Takes the calls of one Xinu Host: signed by this team as Xinu Host, of this account, and started from this place.
/// Everybody else is dropped before a word is read.
public final class PlaceService: Sendable {
  public struct Caller: Sendable {
    public var requirement: String
    public var account: uid_t
    public var app: String
    public init(requirement: String, account: uid_t, app: String) {
      self.requirement = requirement
      self.account = account
      self.app = app
    }
  }
  private let queue = DispatchQueue(label: "xinu.place")
  /// XPC objects may be used from any thread; the Swift overlay only does not say so.
  private nonisolated(unsafe) let listener: xpc_connection_t
  private let caller: Caller
  private let placer: any Placing
  private let isRight: @Sendable (xpc_object_t) -> Bool

  /// `service` nil makes a listener without a name, which only a test can reach.
  public convenience init(service: String?, caller: Caller, placer: any Placing) {
    self.init(service: service, caller: caller, placer: placer) {
      programPath(of: $0) == caller.app
    }
  }
  init(
    service: String?, caller: Caller, placer: any Placing,
    isRight: @escaping @Sendable (xpc_object_t) -> Bool
  ) {
    self.caller = caller
    self.placer = placer
    self.isRight = isRight
    if let service {
      listener = xpc_connection_create_mach_service(
        service, queue, UInt64(XPC_CONNECTION_MACH_SERVICE_LISTENER))
    } else {
      listener = xpc_connection_create(nil, queue)
    }
    xpc_connection_set_event_handler(listener) { [weak self] event in
      if xpc_get_type(event) == XPC_TYPE_CONNECTION { self?.accept(event) }
    }
    xpc_connection_activate(listener)
  }
  deinit { xpc_connection_cancel(listener) }

  var endpoint: xpc_endpoint_t { xpc_endpoint_create(listener) }

  private func accept(_ peer: xpc_connection_t) {
    guard
      caller.requirement.isEmpty
        || xpc_connection_set_peer_code_signing_requirement(peer, caller.requirement) == 0
    else { return xpc_connection_cancel(peer) }
    xpc_connection_set_event_handler(peer) { [self] event in
      guard xpc_get_type(event) == XPC_TYPE_DICTIONARY,
        let peer = xpc_dictionary_get_remote_connection(event)
      else { return }
      guard xpc_connection_get_euid(peer) == caller.account, isRight(event) else {
        return xpc_connection_cancel(peer)
      }
      let answer = Answer(event)
      let call = xpc_dictionary_get_string(event, "call").map { String(cString: $0) }
      let words = PlaceMessage.data(event, "body").flatMap {
        try? JSONDecoder().decode(PlaceWords.self, from: $0)
      }
      let file = xpc_dictionary_dup_fd(event, "image")
      let image = file >= 0 ? FileHandle(fileDescriptor: file, closeOnDealloc: true) : nil
      guard let call = call.flatMap(PlaceCall.init), let words else {
        return answer.send(.failure(.notPlaced))
      }
      Task { [placer] in answer.send(await Self.done(call, words, image, placer)) }
    }
    xpc_connection_activate(peer)
  }

  private static func done(
    _ call: PlaceCall, _ words: PlaceWords, _ image: FileHandle?, _ placer: any Placing
  ) async -> Result<Placement?, PlaceFault> {
    do {
      switch (call, words.name) {
      case (.placement, _): return .success(try await placer.placement())
      case (.stage, _):
        guard let release = words.release, let image else { return .failure(.notPlaced) }
        try await placer.stage(release, image: image)
      case (.place, let digest?): try await placer.place(digest)
      case (.back, let version?): try await placer.back(to: version)
      case (.again, let version?): try await placer.again(version)
      case (.rests, let version?): try await placer.rests(version)
      case (.good, let version?): try await placer.good(version)
      case (.alive, let version?): try await placer.alive(version)
      case (.failed, let version?): try await placer.failed(version, words.fault ?? .notGood)
      default: return .failure(.notPlaced)
      }
      return .success(nil)
    } catch {
      return .failure(error as? PlaceFault ?? .notPlaced)
    }
  }

  private struct Answer: @unchecked Sendable {
    let reply: xpc_object_t?
    let peer: xpc_connection_t?
    init(_ event: xpc_object_t) {
      reply = xpc_dictionary_create_reply(event)
      peer = xpc_dictionary_get_remote_connection(event)
    }
    func send(_ result: Result<Placement?, PlaceFault>) {
      guard let reply, let peer else { return }
      switch result {
      case .success(let now):
        if let now, let data = try? JSONEncoder().encode(now) {
          PlaceMessage.set(reply, "body", data)
        }
      case .failure(let fault): xpc_dictionary_set_string(reply, "fault", fault.rawValue)
      }
      xpc_connection_send_message(peer, reply)
    }
  }
}

/// The side of Xinu Host. Where no administrator has installed the program of root, every call says `updaterMissing`.
public final class PlacerClient: Placing {
  /// The build is copied, opened and checked in this time, also on a slow disk.
  static let stagePatience: Double = 9 * 60
  static let patience: Double = 30

  /// XPC objects may be used from any thread; the Swift overlay only does not say so.
  struct Line: @unchecked Sendable {
    let object: xpc_connection_t
    /// Nil when nobody can be meant by this requirement.
    init?(service: String, requirement: String) {
      object = xpc_connection_create_mach_service(
        service, nil, UInt64(XPC_CONNECTION_MACH_SERVICE_PRIVILEGED))
      let isRight = xpc_connection_set_peer_code_signing_requirement(object, requirement) == 0
      open()
      guard isRight else {
        xpc_connection_cancel(object)
        return nil
      }
    }
    init(endpoint: xpc_endpoint_t) {
      object = xpc_connection_create_from_endpoint(endpoint)
      open()
    }
    private func open() {
      xpc_connection_set_event_handler(object) { _ in }
      xpc_connection_activate(object)
    }
  }
  /// One that has found nobody once is dead, also when the program of root is there again (`XPC_ERROR_CONNECTION_INVALID`).
  /// Then another one takes its place.
  private let line: Mutex<Line>
  private let lays: @Sendable () -> Line?
  private let clock: any HostClock

  /// `requirement`: who the other side has to be. Nil when the names of this build could not say it.
  public convenience init?(service: String, requirement: String?, clock: any HostClock) {
    guard let requirement else { return nil }
    self.init(clock: clock) { Line(service: service, requirement: requirement) }
  }
  init?(clock: any HostClock, lays: @escaping @Sendable () -> Line?) {
    guard let first = lays() else { return nil }
    self.clock = clock
    self.lays = lays
    line = Mutex(first)
  }
  deinit { line.withLock { xpc_connection_cancel($0.object) } }

  private func replace(_ dead: Line) {
    line.withLock { line in
      // Another question may have done it already.
      guard line.object === dead.object, let new = lays() else { return }
      xpc_connection_cancel(line.object)
      line = new
    }
  }

  public func placement() async throws -> Placement {
    guard let now = try await ask(.placement, .init()) else { throw PlaceFault.notPlaced }
    return now
  }
  public func stage(_ release: ReleaseEntry, image: FileHandle) async throws {
    _ = try await ask(.stage, .init(release: release), image)
  }
  public func place(_ digest: String) async throws {
    _ = try await ask(.place, .init(name: digest))
  }
  public func back(to version: String) async throws {
    _ = try await ask(.back, .init(name: version))
  }
  public func again(_ version: String) async throws {
    _ = try await ask(.again, .init(name: version))
  }
  public func rests(_ version: String) async throws {
    _ = try await ask(.rests, .init(name: version))
  }
  public func good(_ version: String) async throws {
    _ = try await ask(.good, .init(name: version))
  }
  public func alive(_ version: String) async throws {
    _ = try await ask(.alive, .init(name: version))
  }
  public func failed(_ version: String, _ why: PlaceFault) async throws {
    _ = try await ask(.failed, .init(name: version, fault: why))
  }

  private func ask(_ call: PlaceCall, _ words: PlaceWords, _ image: FileHandle? = nil) async throws
    -> Placement?
  {
    let message = Message(object: xpc_dictionary_create(nil, nil, 0))
    xpc_dictionary_set_string(message.object, "call", call.rawValue)
    guard let body = try? JSONEncoder().encode(words) else { throw PlaceFault.notPlaced }
    PlaceMessage.set(message.object, "body", body)
    if let image { xpc_dictionary_set_fd(message.object, "image", image.fileDescriptor) }
    let line = line.withLock { $0 }
    do {
      return try await within(
        seconds: call == .stage ? Self.stagePatience : Self.patience, clock
      ) {
        // A wait that ends with the time limit, whatever the other side does.
        let answers = AsyncStream<Result<Placement?, any Error>> { sink in
          xpc_connection_send_message_with_reply(line.object, message.object, nil) { reply in
            sink.yield(Self.read(reply))
            sink.finish()
          }
        }
        for await answer in answers { return try answer.get() }
        throw CancellationError()
      }
    } catch let fault as PlaceFault {
      if fault == .updaterMissing { replace(line) }
      throw fault
    } catch {
      throw HelperFailure(.outcomeUnknown, "the program that puts builds in place did not answer")
    }
  }

  private static func read(_ reply: xpc_object_t) -> Result<Placement?, any Error> {
    guard xpc_get_type(reply) == XPC_TYPE_DICTIONARY else {
      // Nobody listens at this name, or it is another program than ours. Neither may put a build in place.
      return .failure(
        reply === XPC_ERROR_CONNECTION_INTERRUPTED
          ? HelperFailure(.outcomeUnknown, "the program that puts builds in place ended")
          : PlaceFault.updaterMissing)
    }
    if let word = xpc_dictionary_get_string(reply, "fault") {
      return .failure(PlaceFault(rawValue: String(cString: word)) ?? .notPlaced)
    }
    return .success(
      PlaceMessage.data(reply, "body").flatMap {
        try? JSONDecoder().decode(Placement.self, from: $0)
      })
  }

  private struct Message: @unchecked Sendable { let object: xpc_object_t }
}
