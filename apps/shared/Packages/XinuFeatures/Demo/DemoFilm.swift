#if DEBUG
  import AVFoundation
  import CoreVideo
  import Foundation

  extension DemoPictures {
    /// Where a film can tell its place.
    public enum FilmPlace: Sendable {
      /// As a phone writes it.
      case film
      /// In the notes of its only track, as few programs do.
      case track
    }

    /// A second of a film in grey.
    public static func film(place told: FilmPlace? = nil) async throws -> Data {
      let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      defer { try? FileManager.default.removeItem(at: folder) }
      let place = folder.appending(path: "film.mov")
      let writer = try AVAssetWriter(outputURL: place, fileType: .mov)
      if told == .film {
        let item = AVMutableMetadataItem()
        item.identifier = .quickTimeMetadataLocationISO6709
        item.dataType = kCMMetadataDataType_QuickTimeMetadataLocation_ISO6709 as String
        item.value = "+12.5000+045.5000/" as NSString
        writer.metadata = [item]
      }
      // Each frame is a JPEG, which needs no video hardware.
      let input = AVAssetWriterInput(
        mediaType: .video,
        outputSettings: [
          AVVideoCodecKey: AVVideoCodecType.jpeg, AVVideoWidthKey: 320, AVVideoHeightKey: 240,
        ])
      if told == .track {
        let item = AVMutableMetadataItem()
        item.identifier = .quickTimeUserDataLocationISO6709
        item.dataType = kCMMetadataBaseDataType_UTF8 as String
        item.value = "+12.5000+045.5000/" as NSString
        input.metadata = [item]
      }
      let frames = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input)
      writer.add(input)
      guard writer.startWriting() else { throw writer.error ?? CocoaError(.fileWriteUnknown) }
      writer.startSession(atSourceTime: .zero)
      for number in 0..<10 {
        var buffer: CVPixelBuffer?
        CVPixelBufferCreate(nil, 320, 240, kCVPixelFormatType_32BGRA, nil, &buffer)
        guard let buffer else { throw CocoaError(.fileWriteUnknown) }
        CVPixelBufferLockBaseAddress(buffer, [])
        if let base = CVPixelBufferGetBaseAddress(buffer) {
          memset(base, Int32(20 * number), CVPixelBufferGetDataSize(buffer))
        }
        CVPixelBufferUnlockBaseAddress(buffer, [])
        while !input.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(1)) }
        frames.append(buffer, withPresentationTime: CMTime(value: Int64(number), timescale: 10))
      }
      input.markAsFinished()
      await writer.finishWriting()
      return try Data(contentsOf: place)
    }
  }
#endif
