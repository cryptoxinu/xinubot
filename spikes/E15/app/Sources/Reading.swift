import FoundationModels
import SwiftUI
import UniformTypeIdentifiers
import Vision
import VaultKit

/// Q4 in the installation's own account: only whether the model is there. The sets run with `reader`.
struct ReaderScreen: View {
  @Environment(Results.self) private var results

  var body: some View {
    Form {
      Button("Ask the system") { ask() }
      ResultLines(q: .q4)
    }
    .formStyle(.grouped)
    .task { if CommandLine.arguments.contains("--auto") { ask() } }
  }

  private func ask() { results.add(.q4, "on-device model: \(SystemLanguageModel.default.availability)") }
}

/// Q9: the system's text reader on the five printed specimens. No picture is kept.
struct PaperScreen: View {
  @Environment(Results.self) private var results
  @State private var which = Specimen.all[0].id
  @State private var picking = false
  @State private var camera = false

  private var specimen: Specimen { Specimen.all.first { $0.id == which } ?? Specimen.all[0] }

  var body: some View {
    Form {
      Section {
        Picker("Paper", selection: $which) { ForEach(Specimen.all) { Text($0.id).tag($0.id) } }
        #if os(iOS)
          Button("Take the picture") { camera = true }
            .disabled(!UIImagePickerController.isSourceTypeAvailable(.camera))
        #endif
        Button("Read a picture file") { picking = true }
        Button("Read the drawing below, without paper") { Task { await drawing(specimen) } }
      }
      Section { Paper(specimen: specimen) }
      ResultLines(q: .q9)
    }
    .formStyle(.grouped)
    .fileImporter(isPresented: $picking, allowedContentTypes: [.image]) { picked in
      guard case .success(let url) = picked, url.startAccessingSecurityScopedResource() else { return }
      defer { url.stopAccessingSecurityScopedResource() }
      guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
        let image = CGImageSourceCreateThumbnailAtIndex(
          source, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 4000] as CFDictionary)
      else { return }
      Task { await read(image, specimen, "file") }
    }
    #if os(iOS)
      .fullScreenCover(isPresented: $camera) {
        Camera { image in
          camera = false
          if let image { Task { await read(image, specimen, "camera") } }
        }
        .ignoresSafeArea()
      }
    #endif
    .task { if CommandLine.arguments.contains("--auto") { for s in Specimen.all { await drawing(s) } } }
  }

  private func drawing(_ s: Specimen) async {
    let renderer = ImageRenderer(content: Paper(specimen: s).frame(width: 520))
    renderer.scale = 3
    if let image = renderer.cgImage { await read(image, s, "drawing") }
  }

  private func read(_ image: CGImage, _ s: Specimen, _ from: String) async {
    var request = RecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    let start = ContinuousClock.now
    do {
      let lines = try await request.perform(on: image).compactMap { $0.topCandidates(1).first?.string }
      let ms = Int((ContinuousClock.now - start) / .milliseconds(1))
      if CommandLine.arguments.contains("--print") { print("E15LINES \(lines)") } // Specimens only, in a test run.
      let (number, date) = Found(lines: lines).matches(s.looked)
      results.add(.q9, "\(s.id), \(from): number \(number ? "yes" : "no"), date \(date ? "yes" : "no"), \(ms) ms")
    } catch { results.add(.q9, "\(s.id), \(from): \(words(error))") }
  }
}

struct Paper: View {
  let specimen: Specimen

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("SPECIMEN, MADE UP").font(.caption2)
      ForEach(specimen.lines, id: \.self) {
        Text($0).font(.system(size: $0.count > 40 ? 16 : 24, design: .monospaced)).lineLimit(1).minimumScaleFactor(0.3)
      }
    }
    .foregroundStyle(.black)
    .padding()
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(.white)
  }
}

#if os(iOS)
  struct Camera: UIViewControllerRepresentable {
    let done: @MainActor (CGImage?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
      let picker = UIImagePickerController()
      picker.sourceType = .camera
      picker.delegate = context.coordinator
      return picker
    }
    func updateUIViewController(_: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
      let done: @MainActor (CGImage?) -> Void
      init(done: @escaping @MainActor (CGImage?) -> Void) { self.done = done }

      func imagePickerControllerDidCancel(_: UIImagePickerController) { done(nil) }
      func imagePickerController(
        _: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
      ) {
        guard let taken = info[.originalImage] as? UIImage else { return done(nil) }
        // Drawn upright, since the reader gets no orientation.
        done(UIGraphicsImageRenderer(size: taken.size).image { _ in taken.draw(at: .zero) }.cgImage)
      }
    }
  }
#endif
