import CoreGraphics
import DocsAsk
import Foundation
import ImageIO
import Vision

/// A line of words and its four corners, from the upper left one clockwise, each from 0 to 1 with 0 at the top.
public struct FoundLine: Encodable, Equatable, Sendable {
  public let text: String
  public let corners: [[Double]]
}

/// `words.json`: the lines in each picture. It takes a PNG alone, which is what the closed worker draws.
func recognise(_ step: Step) throws {
  let languages = try known(step.ask.languages ?? [])
  var pages: [[FoundLine]] = []
  for n in step.ask.files.indices {
    try autoreleasepool {
      pages.append(try lines(in: picture(step.file(n)), languages: languages))
      try step.ready()
    }
  }
  try step.keep(pages, as: "words.json")
}

private func picture(_ file: URL) throws -> CGImage {
  guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
    CGImageSourceGetType(source) as String? == "public.png",
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
  else { throw DocsEnd.notAFile }
  return image
}

/// The languages in the names that this Mac has for them: `de` is `de-DE` here.
private func known(_ asked: [String]) throws -> [String] {
  if asked.isEmpty { return [] }
  let here = try VNRecognizeTextRequest().supportedRecognitionLanguages()
  return try asked.map { one in
    guard
      let name = here.first(where: { $0 == one }) ?? here.first(where: { $0.hasPrefix("\(one)-") })
    else { throw DocsEnd.language }
    return name
  }
}

/// `quick`: the smaller reader, which needs nothing but the processor. It takes letters for others, so no job uses it; a
/// virtual Mac has no other.
public func lines(in image: CGImage, languages: [String], quick: Bool = false) throws -> [FoundLine]
{
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = quick ? .fast : .accurate
  request.usesLanguageCorrection = true
  if !languages.isEmpty {
    request.recognitionLanguages = languages
  } else if !quick {
    request.automaticallyDetectsLanguage = true
  }
  try VNImageRequestHandler(cgImage: image).perform([request])
  return (request.results ?? []).compactMap { one in
    one.topCandidates(1).first.map { best in
      FoundLine(
        text: best.string,
        corners: [one.topLeft, one.topRight, one.bottomRight, one.bottomLeft]
          .map { [Double($0.x), 1 - Double($0.y)] })
    }
  }
}
