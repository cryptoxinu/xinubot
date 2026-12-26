import CoreGraphics
import Foundation
import Vision

/// What the system's own recogniser reads in a picture, on this Mac and with no network.
public struct Words: Equatable, Sendable {
  public let text: String
  /// 0 to 100: how sure the recogniser is, each line as much as it is long.
  public let confidence: Int
  /// 0 to 100: how much of the picture the lines take.
  public let coverage: Int
}

/// Where one line stands, from the lower left corner, each side from 0 to 1.
public struct FoundLine: Sendable {
  public let text: String
  public let box: CGRect
  public let confidence: Double
  public init(text: String, box: CGRect, confidence: Double) {
    self.text = text
    self.box = box
    self.confidence = confidence
  }
}

/// How sure the quick reader may be at most. It takes letters for others and says that it is certain.
private let quickConfidence = 0.5

/// `quick`: with the smaller reader, which needs nothing but the processor. The careful one waits for a part of the Mac
/// that others use too, and its first use on a Mac takes a while.
public func words(in image: CGImage, quick: Bool) throws -> Words {
  guard image.height > MediaLimits.longShape * image.width else {
    return arranged(try lines(in: image, quick: quick))
  }
  // The recogniser makes a picture small before it reads, and a long one so small that nothing is left. So it reads one
  // piece after the other, and each line counts in the piece that has its middle.
  let (height, step, lap) = (Double(image.height), 2 * image.width, image.width / 10)
  var found: [FoundLine] = []
  for start in stride(from: 0, to: image.height, by: step) {
    let top = max(0, start - lap)
    let bottom = min(image.height, start + step + lap)
    guard
      let piece = image.cropping(to: CGRect(x: 0, y: top, width: image.width, height: bottom - top))
    else { continue }
    let share = Double(bottom - top) / height
    for line in try lines(in: piece, quick: quick) {
      let middle = top + Int((1 - line.box.midY) * Double(bottom - top))
      guard middle >= start, middle < start + step else { continue }
      let box = CGRect(
        x: line.box.minX, y: 1 - Double(bottom) / height + line.box.minY * share,
        width: line.box.width, height: line.box.height * share)
      found.append(FoundLine(text: line.text, box: box, confidence: line.confidence))
    }
  }
  return arranged(found)
}

private func lines(in image: CGImage, quick: Bool) throws -> [FoundLine] {
  // Not `RecognizeTextRequest`: with `.fast` it finds nothing at all on macOS 27.3.
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = quick ? .fast : .accurate
  request.automaticallyDetectsLanguage = !quick
  request.usesLanguageCorrection = true
  try VNImageRequestHandler(cgImage: image).perform([request])
  return (request.results ?? []).compactMap { one in
    one.topCandidates(1).first.map {
      FoundLine(
        text: $0.string, box: one.boundingBox,
        confidence: min(Double($0.confidence), quick ? quickConfidence : 1))
    }
  }
}

/// How long a piece may be that belongs to the line on its left: an amount, a date, a tick. A longer one is a column.
private let cellLength = 24

/// The lines in the order in which they were found. A short piece at the height of the one before goes beside it, so
/// that the total of a receipt stays with its word.
public func arranged(_ lines: [FoundLine]) -> Words {
  var rows: [(text: String, box: CGRect)] = []
  for line in lines {
    let text = line.text.split(whereSeparator: \.isNewline).joined(separator: " ")
    if text.isEmpty { continue }
    let beside = rows.lastIndex { row in
      let shared = min(row.box.maxY, line.box.maxY) - max(row.box.minY, line.box.minY)
      return shared > 0.5 * min(row.box.height, line.box.height) && line.box.minX >= row.box.maxX
        && text.count <= cellLength
    }
    if let beside {
      rows[beside].text += "  \(text)"
      rows[beside].box = rows[beside].box.union(line.box)
    } else {
      rows.append((text, line.box))
    }
  }
  let letters = lines.reduce(0) { $0 + $1.text.count }
  let sure = lines.reduce(0) { $0 + $1.confidence * Double($1.text.count) }
  let area = lines.reduce(0) { $0 + $1.box.width * $1.box.height }
  return Words(
    text: rows.map(\.text).joined(separator: "\n"),
    confidence: letters == 0 ? 0 : min(100, max(0, Int((100 * sure / Double(letters)).rounded()))),
    coverage: min(100, max(0, Int((100 * area).rounded()))))
}
