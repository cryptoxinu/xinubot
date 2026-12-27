import Foundation
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuProtocol
import XinuSync

/// A whole talk as a Markdown file. The Mac writes it when it is asked for, one part after another.
struct TalkFile: Equatable {
  let name: String
  let data: Data

  @MainActor static func read(_ thread: ThreadId, from host: any StageHost) async throws -> TalkFile
  {
    var name = ""
    var data = Data()
    var after: Int?
    repeat {
      try Task.checkCancellation()
      let query = after.map { "?after=\($0)" } ?? ""
      let bytes = try await host.read("/threads/\(thread)/file\(query)")
      let part = try JSONDecoder().decode(ThreadFilePart.self, from: bytes)
      if name.isEmpty { name = part.name }
      data.append(Data(part.text.utf8))
      // A part that does not lead on would be asked for without an end.
      if let next = part.next, next <= after ?? -1 { throw DaemonError.unreadable }
      after = part.next
    } while after != nil
    return TalkFile(name: ShownFile(name: name, blob: "").name, data: data)
  }

  @MainActor static func finished(_ result: Result<URL, any Error>, on stage: Stage) {
    guard case .failure(let error) = result, !(error is CancellationError),
      (error as? CocoaError)?.code != .userCancelled
    else { return }
    // The system's error may name the talk and the folder the owner picked.
    stage.problem = "The file could not be put there. Try another place."
  }
}

extension View {
  /// Reads the talk that is named here, and lets the owner say where its file goes.
  func savesTalk(_ thread: Binding<ThreadId?>, _ stage: Stage) -> some View {
    modifier(TalkSaver(thread: thread, stage: stage))
  }
}

private struct TalkSaver: ViewModifier {
  @Binding var thread: ThreadId?
  let stage: Stage
  @State private var file: TalkFile?

  func body(content: Content) -> some View {
    content
      .task(id: thread) {
        guard let thread else { return }
        do { file = try await TalkFile.read(thread, from: stage.host) } catch is CancellationError {
          return
        } catch { stage.problem = Words.problem(error) }
        self.thread = nil
      }
      .fileExporter(
        isPresented: Binding(get: { file != nil }, set: { if !$0 { file = nil } }),
        document: file.map { SavedFile(data: $0.data) }, contentType: .data,
        defaultFilename: file?.name
      ) { result in
        file = nil
        TalkFile.finished(result, on: stage)
      }
  }
}
