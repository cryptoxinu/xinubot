import CoreGraphics
import Foundation
import Vision

/// Lines with their four corners, from the upper left one clockwise, each from 0 to 1 with 0 at the top.
func recognised(_ image: CGImage, languages: [String]) throws -> [[String: Any]] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = true
  if languages.isEmpty {
    request.automaticallyDetectsLanguage = true
  } else {
    request.recognitionLanguages = languages
  }
  try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
  var lines: [[String: Any]] = []
  for one in request.results ?? [] {
    guard let best = one.topCandidates(1).first else { continue }
    let corners = [one.topLeft, one.topRight, one.bottomRight, one.bottomLeft]
      .map { [Double($0.x), 1 - Double($0.y)] }
    lines.append(["text": best.string, "corners": corners, "sure": Double(best.confidence)])
  }
  return lines
}

func languagesHere() throws -> [String] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  return try request.supportedRecognitionLanguages()
}
