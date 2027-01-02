import CoreGraphics
import CoreML
import Foundation
import Vision

/// Lines with their four corners, from the upper left one clockwise, each from 0 to 1 with 0 at the top.
/// `careful` is the reader of the product. `processor` is the same one, kept off every other part of the Mac, and `quick`
/// the smaller one: both are for a virtual Mac, which has no such parts.
func recognised(_ image: CGImage, languages: [String], reader: String) throws -> [[String: Any]] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = reader == "quick" ? .fast : .accurate
  request.usesLanguageCorrection = true
  if !languages.isEmpty {
    request.recognitionLanguages = languages
  } else if reader != "quick" {
    request.automaticallyDetectsLanguage = true
  }
  if reader == "processor" {
    for (stage, devices) in try request.supportedComputeStageDevices {
      let processor = devices.first { if case .cpu = $0 { true } else { false } }
      if let processor { request.setComputeDevice(processor, for: stage) }
    }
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

func languagesHere(reader: String) throws -> [String] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = reader == "quick" ? .fast : .accurate
  return try request.supportedRecognitionLanguages()
}
