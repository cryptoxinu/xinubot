#if DEBUG
  import CoreGraphics
  import Foundation
  import ImageIO
  import Look
  import SwiftUI
  import Synchronization
  import UniformTypeIdentifiers
  import XinuFeatures

  /// Invented photos, drawn by code: hills under a sky, each with another light. They carry what a real camera writes
  /// into its files, so that a test can see it go.
  public enum DemoPictures {
    /// What the camera wrote.
    public struct Notes: Sendable {
      /// How the camera was held, as `CGImagePropertyOrientation` counts.
      public var orientation = 1
      public var hasPlace = true
      public init(orientation: Int = 1, hasPlace: Bool = true) {
        self.orientation = orientation
        self.hasPlace = hasPlace
      }
    }
    public static let takenAt = "2026:06:21 19:30:00"

    public static func photo(
      _ number: Int, width: Int = 1200, height: Int = 900, type: UTType = .jpeg,
      notes: Notes = Notes()
    ) -> Data {
      let isOnItsSide = notes.orientation == 6
      let upright =
        isOnItsSide
        ? draw(number, width: height, height: width, clear: false)
        : draw(number, width: width, height: height, clear: false)
      guard let upright, let image = isOnItsSide ? onItsSide(upright) : upright else {
        return Data()
      }
      var about: [CFString: Any] = [
        kCGImagePropertyOrientation: notes.orientation,
        kCGImagePropertyExifDictionary: [kCGImagePropertyExifDateTimeOriginal: takenAt],
        kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFModel: "Invented Camera"],
      ]
      if notes.hasPlace {
        about[kCGImagePropertyGPSDictionary] = [
          kCGImagePropertyGPSLatitude: 12.5, kCGImagePropertyGPSLatitudeRef: "N",
          kCGImagePropertyGPSLongitude: 45.5, kCGImagePropertyGPSLongitudeRef: "E",
        ]
      }
      return write(image, type, about)
    }

    /// As a camera stores a photo that was taken upright: turned to the left, and the note says so.
    private static func onItsSide(_ image: CGImage) -> CGImage? {
      let (width, height) = (image.height, image.width)
      guard let space = image.colorSpace,
        let context = CGContext(
          data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
          space: space, bitmapInfo: image.bitmapInfo.rawValue)
      else { return nil }
      context.translateBy(x: CGFloat(width), y: 0)
      context.rotate(by: .pi / 2)
      context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
      return context.makeImage()
    }

    /// Three pages that are no picture.
    public static let paper = DemoPaper.renewal

    /// A drawing on a ground that lets through what is behind it.
    public static func clearPNG(width: Int = 400, height: Int = 300) -> Data {
      draw(1, width: width, height: height, clear: true).map { write($0, .png, [:]) } ?? Data()
    }

    /// Several pictures in one file: the pages of a fax, or a picture that moves.
    public static func pages(_ count: Int, type: UTType) -> Data {
      let data = NSMutableData()
      guard
        let file = CGImageDestinationCreateWithData(data, type.identifier as CFString, count, nil)
      else { return Data() }
      let about: [CFString: Any] =
        type == .gif
        ? [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: 0.1]]
        : [kCGImagePropertyDPIWidth: 144, kCGImagePropertyDPIHeight: 144]
      if type == .gif {
        CGImageDestinationSetProperties(
          file,
          [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)
      }
      for number in 0..<count {
        guard let page = draw(number, width: 400, height: 300, clear: false) else { return Data() }
        CGImageDestinationAddImage(file, page, about as CFDictionary)
      }
      return CGImageDestinationFinalize(file) ? data as Data : Data()
    }

    private static func write(_ image: CGImage, _ type: UTType, _ about: [CFString: Any]) -> Data {
      let data = NSMutableData()
      guard
        let file = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)
      else { return Data() }
      CGImageDestinationAddImage(file, image, about as CFDictionary)
      return CGImageDestinationFinalize(file) ? data as Data : Data()
    }

    private static let lights: [(sky: [CGFloat], ground: [CGFloat], sun: [CGFloat])] = [
      ([0.98, 0.72, 0.45], [0.27, 0.36, 0.33], [1, 0.93, 0.7]),
      ([0.56, 0.78, 0.92], [0.33, 0.5, 0.31], [1, 0.97, 0.82]),
      ([0.35, 0.36, 0.6], [0.14, 0.17, 0.3], [0.96, 0.94, 0.88]),
      ([0.93, 0.62, 0.66], [0.42, 0.29, 0.4], [1, 0.88, 0.76]),
      ([0.72, 0.86, 0.83], [0.23, 0.43, 0.45], [1, 0.98, 0.9]),
    ]

    private static func draw(_ number: Int, width: Int, height: Int, clear: Bool) -> CGImage? {
      let light = lights[number % lights.count]
      let info = clear ? CGImageAlphaInfo.premultipliedLast : .noneSkipLast
      guard let space = CGColorSpace(name: CGColorSpace.sRGB),
        let context = CGContext(
          data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
          space: space, bitmapInfo: info.rawValue)
      else { return nil }
      let (w, h) = (CGFloat(width), CGFloat(height))
      func fill(_ colour: [CGFloat], _ part: CGFloat = 1) {
        context.setFillColor(
          red: colour[0] * part, green: colour[1] * part, blue: colour[2] * part, alpha: 1)
      }
      if !clear {
        for band in 0..<24 {
          fill(light.sky, 0.82 + CGFloat(band) * 0.0075)
          context.fill(CGRect(x: 0, y: h * CGFloat(23 - band) / 24, width: w, height: h / 24 + 1))
        }
      }
      fill(light.sun)
      let sun = min(w, h) * 0.18
      let at = w * (0.2 + 0.6 * CGFloat(number * 37 % 100) / 100)
      context.fillEllipse(in: CGRect(x: at - sun / 2, y: h * 0.6, width: sun, height: sun))
      for hill in 0..<3 {
        fill(light.ground, 1.35 - CGFloat(hill) * 0.2)
        let top = h * (0.5 - CGFloat(hill) * 0.14)
        let shift = CGFloat((number * 53 + hill * 91) % 100) / 100 * 2 * .pi
        context.move(to: .zero)
        for step in 0...48 {
          let x = CGFloat(step) / 48
          let y = top + h * 0.07 * sin(x * (3 + CGFloat(hill)) * .pi + shift)
          context.addLine(to: CGPoint(x: x * w, y: y))
        }
        context.addLine(to: CGPoint(x: w, y: 0))
        context.closePath()
        context.fillPath()
      }
      return context.makeImage()
    }
  }

  extension Demo {
    /// Stand in for the photo picker, the camera and the scanner, which no test reaches. `count` photos are picked at
    /// once, the first of them a live one that was taken on its side. With `trouble` the last one lies in iCloud, and
    /// nothing comes of it at the first try.
    public static func sources(picking count: Int, trouble: Trouble = []) -> AttachmentSources {
      let isStuck = Mutex(trouble.contains(.stuckPhoto))
      return AttachmentSources(
        camera: .init { hand in
          DemoCapture(name: "camera") {
            hand([
              PickedItem(
                PickedFile(
                  data: DemoPictures.photo(1, width: 3000, height: 2000), name: "Photo.jpg",
                  type: .jpeg, isPhoto: true))
            ])
          } close: {
            hand([])
          }
        },
        scanner: .init { hand in
          DemoCapture(name: "scanner") {
            hand([
              PickedItem(PickedFile(data: DemoPaper.renewal, name: "Scan.pdf", type: .pdf))
            ])
          } close: {
            hand([])
          }
        },
        photos: {
          (0..<count).map { number in
            PickedItem(isPhoto: true) {
              if number == count - 1,
                isStuck.withLock({ now in
                  defer { now = false }
                  return now
                })
              {
                try await Task.sleep(for: .seconds(3600))
              }
              return PickedFile(
                data: DemoPictures.photo(
                  number, notes: .init(orientation: number == 0 ? 6 : 1)),
                name: "IMG_\(1001 + number).jpeg", type: .jpeg, isLive: number == 0, isPhoto: true)
            }
          }
        })
    }
  }

  private struct DemoCapture: View {
    let name: String
    let take: () -> Void
    let close: () -> Void

    var body: some View {
      ZStack {
        Tint.camera.ignoresSafeArea()
        VStack(spacing: Space.l) {
          Button("Take", action: take).accessibilityIdentifier("demo.\(name).take")
          Button("Close", action: close).accessibilityIdentifier("demo.\(name).close")
        }
        .buttonStyle(.bordered).tint(Tint.onCamera)
      }
    }
  }
#endif
