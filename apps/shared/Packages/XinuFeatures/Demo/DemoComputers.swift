#if DEBUG
  import CoreGraphics
  import CoreText
  import Foundation
  import ImageIO
  import UniformTypeIdentifiers
  import XinuFeatures
  import XinuProtocol
  import XinuSync

  /// Two computers of the invented bots: on one a table is being booked, and the other sleeps.
  public struct DemoComputers: Sendable {
    let daemon: FakeDaemon
    public static let booking: ComputerId = "cmp_browser_personal"
    public static let asleep: ComputerId = "cmp_browser_work"
    public static let mac: ComputerId = "cmp_mac_personal"
    public static let size = (width: 1280, height: 800)

    /// `kind`: "taken", "check", "waits" and "away" stand for another device, a check of the site, a computer that has
    /// to be given back, and one that cannot start. "mac.<how it is>" adds the own Mac of the bots.
    func fill(_ kind: String, run: RunId) async {
      let now = SampleTime.now().millis
      let work = ComputerWork(bot: "poppy", runId: run, task: "Booking the table")
      let control = ControlState(holder: .agent, gen: 3, since: now)
      let still = ControlState(holder: .none, gen: 1, since: now)
      let picture = Self.page
      var booking = FakeComputer(
        ComputerInfo(
          id: Self.booking, source: "browser", space: "personal", name: "Poppy’s computer",
          machine: "Mac", state: .awake, control: control, work: work), picture: picture,
        size: Self.size)
      booking.origin = "https://www.trattoria.example"
      booking.step = "Choosing 19:00 for four"
      booking.next = "Add it to your calendar"
      booking.cursor = ComputerCursor(x: 612, y: 470)
      booking.also = [ComputerTab(at: "lse_01JZ0000000000000000000002", name: "maps.example")]
      booking.steps = ["Opened trattoria.example", "Looked for Friday evening"].enumerated().map {
        (
          ComputerStep(n: $0.offset + 1, at: now - 60_000 * (2 - $0.offset), label: $0.element),
          picture
        )
      }
      switch kind {
      case "taken":
        booking.info.control = ControlState(
          holder: .owner, gen: 4, since: now, deviceId: "dev_2", scope: .full)
      case "waits":
        booking.info.control = ControlState(holder: .none, gen: 5, since: now, waits: true)
      case "check":
        booking.challenge = ComputerChallenge(
          at: "lse_01JZ0000000000000000000001", name: "trattoria.example", signed: false)
      default: break
      }
      var other = FakeComputer(
        ComputerInfo(
          id: Self.asleep, source: "browser", space: "work", name: "The computer for work",
          machine: "Mac", state: .asleep, control: still), picture: picture, size: Self.size)
      if kind == "away" { (other.info.state, other.info.reason) = (.unavailable, .diskLow) }
      let mac = kind.hasPrefix("mac.") ? [Self.own(String(kind.dropFirst(4)), still)] : []
      let all = [booking, other] + mac
      await daemon.turn { $0.computers = all }
    }

    /// As `daemon/src/desk/source.ts` tells of it, in each of its states.
    private static func own(_ kind: String, _ control: ControlState) -> FakeComputer {
      let (state, reason): (ComputerState, ErrorCode?) =
        switch kind {
        case "starting": (.starting, nil)
        case "awake": (.awake, nil)
        case "busy": (.asleep, .hostBusy)
        case "failed": (.unavailable, .toolFailed)
        case "no_view": (.unavailable, .unsupported)
        default: (.asleep, nil)
        }
      return FakeComputer(
        ComputerInfo(
          id: mac, source: "mac", space: "personal", name: "Mac (Personal)", machine: mac,
          state: state, reason: reason, startsWithinMs: 60_000,
          size: ComputerSize(width: 1440, height: 900, scale: 1), control: control), picture: page,
        size: size)
    }

    /// A page on which a table is chosen, as large as the window of the bot.
    static let page: Data = {
      let (width, height) = (CGFloat(size.width), CGFloat(size.height))
      guard
        let context = CGContext(
          data: nil, width: size.width, height: size.height, bitsPerComponent: 8, bytesPerRow: 0,
          space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
      else { return Data() }
      func fill(_ grey: CGFloat, _ box: CGRect, round: CGFloat = 0) {
        context.setFillColor(gray: grey, alpha: 1)
        let place = CGRect(
          x: box.minX, y: height - box.maxY, width: box.width, height: box.height)
        context.addPath(
          CGPath(roundedRect: place, cornerWidth: round, cornerHeight: round, transform: nil))
        context.fillPath()
      }
      func write(_ text: String, x: CGFloat, y: CGFloat, size: CGFloat, grey: CGFloat = 0.12) {
        let font = CTFontCreateWithName("Helvetica" as CFString, size, nil)
        let line = CTLineCreateWithAttributedString(
          NSAttributedString(
            string: text,
            attributes: [
              NSAttributedString.Key(kCTFontAttributeName as String): font,
              NSAttributedString.Key(kCTForegroundColorAttributeName as String):
                CGColor(gray: grey, alpha: 1),
            ]))
        context.textPosition = CGPoint(x: x, y: height - y)
        CTLineDraw(line, context)
      }
      fill(0.99, CGRect(x: 0, y: 0, width: width, height: height))
      fill(0.95, CGRect(x: 0, y: 0, width: width, height: 88))
      write("Trattoria Example", x: 64, y: 56, size: 30)
      write("Menu      Tables      Find us", x: 860, y: 54, size: 22, grey: 0.35)
      write("Book a table", x: 64, y: 180, size: 48)
      write("Friday · 4 people", x: 64, y: 232, size: 26, grey: 0.4)
      for (index, time) in ["18:00", "18:30", "19:00", "19:30", "20:00", "20:30"].enumerated() {
        let (column, row) = (CGFloat(index % 3), CGFloat(index / 3))
        let isPicked = index == 2
        let box = CGRect(x: 64 + column * 200, y: 290 + row * 92, width: 176, height: 68)
        fill(isPicked ? 0.12 : 0.91, box, round: 34)
        write(time, x: box.minX + 54, y: box.minY + 43, size: 26, grey: isPicked ? 1 : 0.12)
      }
      write("Name", x: 64, y: 536, size: 22, grey: 0.4)
      fill(0.94, CGRect(x: 64, y: 552, width: 576, height: 64), round: 14)
      fill(0.12, CGRect(x: 64, y: 656, width: 280, height: 72), round: 36)
      write("Book the table", x: 118, y: 700, size: 24, grey: 1)
      fill(0.88, CGRect(x: 760, y: 150, width: 456, height: 578), round: 24)
      write("Via Example 12", x: 800, y: 440, size: 24, grey: 0.45)
      let data = NSMutableData()
      guard let image = context.makeImage(),
        let target = CGImageDestinationCreateWithData(
          data, UTType.jpeg.identifier as CFString, 1, nil)
      else { return Data() }
      CGImageDestinationAddImage(target, image, nil)
      CGImageDestinationFinalize(target)
      return data as Data
    }()
  }
#endif
