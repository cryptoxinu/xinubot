#if DEBUG
  import AVFoundation
  import CoreMedia
  import Foundation

  extension DemoPictures {
    /// Where a film can tell its place.
    public enum FilmPlace: Sendable {
      /// As a phone writes it.
      case film
      /// In the notes of its only track, as few programs do.
      case track
    }

    /// A second of the hills in changing light.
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
      // The simulator may have no JPEG video encoder. Let ImageIO make the JPEGs
      // and have the writer put them straight into the movie.
      let width = 320
      let height = 240
      let format = try CMVideoFormatDescription(videoCodecType: .jpeg, width: width, height: height)
      let input = AVAssetWriterInput(
        mediaType: .video, outputSettings: nil, sourceFormatHint: format)
      if told == .track {
        let item = AVMutableMetadataItem()
        item.identifier = .quickTimeUserDataLocationISO6709
        item.dataType = kCMMetadataBaseDataType_UTF8 as String
        item.value = "+12.5000+045.5000/" as NSString
        input.metadata = [item]
      }
      let frames = writer.inputReceiver(for: input)
      try writer.start()
      defer { if writer.status == .writing { writer.cancelWriting() } }
      writer.startSession(atSourceTime: .zero)
      let duration = CMTime(value: 1, timescale: 10)
      for number in 0..<10 {
        let jpeg = photo(number, width: width, height: height, notes: .init(hasPlace: false))
        guard !jpeg.isEmpty else { throw CocoaError(.fileWriteUnknown) }
        let time = CMTime(value: Int64(number), timescale: duration.timescale)
        let frame = CMReadySampleBuffer(
          dataBuffer: CMReadOnlyDataBlockBuffer(jpeg), formatDescription: format,
          sampleProperties: .init(
            sampleCount: 1, sizes: .uniform(jpeg.count),
            timings: .sequential(presentationTimeOfFirstSample: time, uniformDuration: duration)))
        try await frames.append(.init(frame))
      }
      frames.finish()
      await writer.finishWriting()
      guard writer.status == .completed else { throw writer.error ?? CocoaError(.fileWriteUnknown) }
      return try Data(contentsOf: place)
    }
  }
#endif
