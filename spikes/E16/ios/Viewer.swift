import ImageIO
import UIKit

// The viewer of `scenes.ts` as an app: it shows each picture, reads its mark and says what it saw when it is asked.
// It is given the address as its first argument, so nothing of it is kept.

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
  func application(
    _ application: UIApplication, configurationForConnecting session: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    let made = UISceneConfiguration(name: nil, sessionRole: session.role)
    made.delegateClass = SceneDelegate.self
    return made
  }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  func scene(
    _ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions
  ) {
    guard let scene = scene as? UIWindowScene else { return }
    let window = UIWindow(windowScene: scene)
    window.rootViewController = Viewer()
    window.makeKeyAndVisible()
    self.window = window
  }
}

struct Picture: Sendable {
  let image: CGImage
  let mark: (time: Int, taps: Int)?
}

/// Decodes away from the screen's thread and reads the cells of `mark.ts`.
func decode(_ data: Data, wide: Double) -> Picture? {
  guard let source = CGImageSourceCreateWithData(data as CFData, nil),
    let image = CGImageSourceCreateImageAtIndex(
      source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
  else { return nil }
  let scale = Double(image.width) / wide
  let width = Int((256 * scale).rounded(.up))
  let height = Int((32 * scale).rounded(.up))
  var pixels = [UInt8](repeating: 0, count: width * height)
  let drawn = pixels.withUnsafeMutableBytes { raw -> Bool in
    guard
      let context = CGContext(
        data: raw.baseAddress, width: width, height: height, bitsPerComponent: 8,
        bytesPerRow: width,
        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
    else { return false }
    // The first row of the memory is the top of the picture.
    context.draw(
      image, in: CGRect(x: 0, y: height - image.height, width: image.width, height: image.height))
    return true
  }
  guard drawn else { return Picture(image: image, mark: nil) }
  var time = 0
  var rest = 0
  for index in 0..<32 {
    let x = Int((Double(index % 16) + 0.5) * 16 * scale)
    let y = Int((Double(index / 16) + 0.5) * 16 * scale)
    let bit = pixels[y * width + x] > 127 ? 1 : 0
    if index < 24 { time = time << 1 | bit } else { rest = rest << 1 | bit }
  }
  let taps = rest >> 4
  var sum = taps + 5
  var left = time
  while left > 0 {
    sum += left & 15
    left >>= 4
  }
  return Picture(image: image, mark: sum & 15 == rest & 15 ? (time, taps) : nil)
}

@MainActor
final class Viewer: UIViewController {
  private struct Meta {
    let number: Int
    let arrived: Double
    let wide: Double
  }
  private let screen = CALayer()
  private var socket: URLSessionWebSocketTask?
  private var offset = 0.0
  private var bestTrip = Double.infinity
  private var opened = 0.0
  private var first: Int?
  private var seen: [[Int]] = []
  private var taps: [[Int]] = []
  private var tap: (at: Double, was: Int)?
  private var lastTaps = 0
  private var waiting: CheckedContinuation<Void, Never>?
  private var link: CADisplayLink?

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    screen.contentsGravity = .resizeAspect
    view.layer.addSublayer(screen)
    UIApplication.shared.isIdleTimerDisabled = true
    guard let last = CommandLine.arguments.last, let url = URL(string: last), url.scheme == "ws"
    else { return }
    let link = CADisplayLink(target: self, selector: #selector(turn))
    link.add(to: .main, forMode: .common)
    self.link = link
    Task { await run(url) }
  }
  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    screen.frame = view.bounds
  }
  @objc private func turn() {
    waiting?.resume()
    waiting = nil
  }
  private var clock: Double { Date().timeIntervalSince1970 * 1000 }
  private var now: Double { clock + offset }
  private func low(_ value: Double) -> Int { Int(value.rounded()) & 0xffffff }
  private func since(_ mark: Int, _ value: Double) -> Int { (low(value) - mark) & 0xffffff }

  private func say(_ message: [String: Any]) async {
    guard let data = try? JSONSerialization.data(withJSONObject: message) else { return }
    try? await socket?.send(.string(String(decoding: data, as: UTF8.self)))
  }
  private func run(_ url: URL) async {
    opened = clock
    let socket = URLSession.shared.webSocketTask(with: url)
    socket.maximumMessageSize = 8 << 20
    self.socket = socket
    socket.resume()
    Task {
      for _ in 0..<6 {
        await say(["kind": "time", "asked": clock])
        try? await Task.sleep(for: .milliseconds(150))
      }
    }
    var meta: Meta?
    while let message = try? await socket.receive() {
      switch message {
      case .data(let data):
        if let meta { await show(data, meta, at: now) }
      case .string(let text):
        guard let said = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
        else { continue }
        let number = { (key: String) in (said[key] as? NSNumber)?.doubleValue ?? 0 }
        switch said["kind"] as? String {
        case "frame":
          meta = Meta(number: Int(number("n")), arrived: number("arrived"), wide: number("wide"))
        case "time":
          let trip = clock - number("asked")
          if trip < bestTrip {
            bestTrip = trip
            offset = number("at") + trip / 2 - clock
          }
        case "tap":
          tap = (now, lastTaps)
          await say(["kind": "input", "x": number("x"), "y": number("y")])
        case "clear":
          seen = []
          taps = []
        case "tell":
          await say([
            "kind": "told", "id": number("id"), "seen": seen, "taps": taps, "bestTrip": bestTrip,
            "first": first.map { $0 as Any } ?? NSNull(),
          ])
        default: break
        }
      @unknown default: break
      }
    }
  }
  private func show(_ data: Data, _ meta: Meta, at: Double) async {
    let wide = meta.wide
    guard let picture = await Task.detached(operation: { decode(data, wide: wide) }).value else {
      return
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    screen.contents = picture.image
    CATransaction.commit()
    // It is on the glass at the turn of the display after the one that takes it.
    await withCheckedContinuation { waiting = $0 }
    let shown = now
    if first == nil { first = Int(clock - opened) }
    await say(["kind": "ack", "n": meta.number])
    let mark = picture.mark
    let read = { (value: Double) in mark.map { self.since($0.time, value) } ?? -1 }
    seen.append([meta.number, data.count, read(shown), read(at), read(meta.arrived), Int(shown)])
    guard let mark else { return }
    if let tap, mark.taps != tap.was {
      taps.append([Int(shown - tap.at), (mark.time - low(tap.at)) & 0xffffff])
      self.tap = nil
    }
    lastTaps = mark.taps
  }
}
