import CryptoKit
import Foundation
import XinuProtocol
import XinuSigning

/// One push on its way to Apple.
public struct AlarmRequest: Sendable, Equatable {
  public var url: URL
  public var headers: [String: String]
  public var body: Data
}

public protocol AlarmSending: Sendable {
  /// The status that Apple answered. Nil when there was no answer.
  func send(_ request: AlarmRequest) async -> Int?
}

/// Follows no other address than the one it was given.
public struct SystemAlarmSender: AlarmSending {
  public init() {}

  public func send(_ request: AlarmRequest) async -> Int? {
    let setup = URLSessionConfiguration.ephemeral
    setup.timeoutIntervalForRequest = 20
    let session = URLSession(configuration: setup, delegate: NoOtherAddress(), delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }
    var out = URLRequest(url: request.url)
    out.httpMethod = "POST"
    out.httpBody = request.body
    for (name, value) in request.headers { out.setValue(value, forHTTPHeaderField: name) }
    guard let (_, answer) = try? await session.data(for: out) else { return nil }
    return (answer as? HTTPURLResponse)?.statusCode
  }

  private final class NoOtherAddress: NSObject, URLSessionTaskDelegate {
    func urlSession(
      _ session: URLSession, task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
    ) async -> URLRequest? { nil }
  }
}

/// Tells the owner's phones that the daemon is down, and that it works again (R-562). Xinu Host says it itself, as nobody
/// looks at the screen of this Mac. The words are fixed, and nothing of the owner's is in them.
public final class AlarmBell: Sendable {
  public enum News: Sendable { case down, back }

  static let servers = [
    "production": "https://api.push.apple.com",
    "development": "https://api.sandbox.push.apple.com",
  ]
  /// Apple tries to deliver it for so long.
  static let lasts: TimeInterval = 24 * 60 * 60
  static let words: [News: String] = [
    .down: "Xinu Bot is not running on your Mac. Xinu Host there says why.",
    .back: "Xinu Bot works again.",
  ]

  private let state: StateBox
  private let secrets: Secrets
  private let sender: any AlarmSending
  private let clock: any HostClock

  public init(
    state: StateBox, secrets: Secrets, clock: any HostClock,
    sender: any AlarmSending = SystemAlarmSender()
  ) {
    self.state = state
    self.secrets = secrets
    self.clock = clock
    self.sender = sender
  }

  /// Rings once for each time that it goes down, also over a restart of Xinu Host. False when it reached no phone; then the
  /// caller tries it again later.
  public func tell(_ news: News) async -> Bool {
    let now = state.now
    // Cut off from the outside means this way too.
    guard (now.alarmRung ?? false) != (news == .down), now.isolated != true else { return true }
    guard await ring(news, now.alarmDevices ?? []) else { return false }
    try? state.change { $0.alarmRung = news == .down }
    return true
  }

  /// False when no phone was reached.
  private func ring(_ news: News, _ devices: [AlarmDevice]) async -> Bool {
    guard !devices.isEmpty, let key = PushKey(try? secrets.get("push.apns")),
      let token = try? key.token(at: clock.now())
    else { return false }
    var hasArrived = false
    for device in devices {
      guard let request = request(news, device, token) else { continue }
      if await sender.send(request) == 200 { hasArrived = true }
    }
    return hasArrived
  }

  private func request(_ news: News, _ device: AlarmDevice, _ token: String) -> AlarmRequest? {
    // The address is one part of a path, so nothing in it can lead elsewhere.
    guard let server = Self.servers[device.environment],
      device.token.wholeMatch(of: /[0-9a-fA-F]{2,1024}/) != nil,
      device.topic.wholeMatch(of: /[A-Za-z0-9.-]{1,255}/) != nil,
      let url = URL(string: "\(server)/3/device/\(device.token)"),
      let body = try? JSONEncoder().encode(
        JSONValue.object([
          "aps": .object([
            "alert": .object([
              "title": .string("Xinu Bot"), "body": .string(Self.words[news] ?? ""),
            ]),
            "sound": .string("default"),
          ])
        ]))
    else { return nil }
    let until = Int(clock.now().addingTimeInterval(Self.lasts).timeIntervalSince1970)
    return AlarmRequest(
      url: url,
      headers: [
        "authorization": "bearer \(token)", "apns-topic": device.topic,
        "apns-push-type": "alert", "apns-priority": "10", "apns-expiration": "\(until)",
        // "Works again" takes the place of "not running".
        "apns-collapse-id": "xinu-host",
      ], body: body)
  }
}

/// The secret `push.apns`: `{ keyId, teamId, key }`, the key as the text of the file that Apple gives.
struct PushKey {
  private let keyId: String
  private let teamId: String
  private let key: P256.Signing.PrivateKey

  init?(_ secret: String?) {
    guard let secret,
      let fields = try? JSONDecoder().decode(JSONValue.self, from: Data(secret.utf8)).fields,
      let keyId = fields["keyId"]?.text, let teamId = fields["teamId"]?.text,
      [keyId, teamId].allSatisfy({ $0.wholeMatch(of: /[A-Z0-9]{10}/) != nil }),
      let key = try? P256.Signing.PrivateKey(pemRepresentation: fields["key"]?.text ?? "")
    else { return nil }
    (self.keyId, self.teamId, self.key) = (keyId, teamId, key)
  }

  /// What Apple takes for an hour as the proof of who asks.
  func token(at now: Date) throws -> String {
    let head = Data(#"{"alg":"ES256","kid":"\#(keyId)"}"#.utf8)
    let claims = Data(#"{"iss":"\#(teamId)","iat":\#(Int(now.timeIntervalSince1970))}"#.utf8)
    let signed = "\(base64url(head)).\(base64url(claims))"
    let signature = try key.signature(for: Data(signed.utf8))
    return "\(signed).\(base64url(signature.rawRepresentation))"
  }
}
