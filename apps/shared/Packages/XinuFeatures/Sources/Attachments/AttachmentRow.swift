import Look
import SwiftUI
import XinuCompat
import XinuProtocol

/// What goes with the message, each with a mark that takes it away again.
struct AttachmentRow: View {
  let model: ThreadModel
  @State private var end = ScrollPosition(edge: .trailing)

  var body: some View {
    ScrollView(.horizontal) {
      // Not a lazy one: there are twelve at most, and VoiceOver names those out of view too.
      HStack(spacing: Space.s) {
        ForEach(Array(model.attachments.enumerated()), id: \.offset) { index, file in
          AttachmentTile(file: file, index: index, model: model)
        }
        ForEach(0..<model.attaching, id: \.self) { _ in
          AttachedTile(.waits).accessibilityLabel("Adding a file")
        }
      }
    }
    .frame(height: Size.attached)
    .scrollIndicators(.hidden)
    .scrollPosition($end)
    // The newest one is in view.
    .onChange(of: model.attachments.count) { old, new in
      if new > old { end.scrollTo(edge: .trailing) }
    }
    .clipShape(.rect(cornerRadius: Corner.face))
    .padding(.top, Space.m)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text("\(model.attachments.count) files"))
    .accessibilityIdentifier("composer.files")
  }
}

private struct AttachmentTile: View {
  let file: AttachmentBlock
  let index: Int
  let model: ThreadModel
  @State private var image: Image?

  var body: some View {
    Group {
      if model.hasOriginal(at: index) {
        Menu {
          Toggle("Send original", systemImage: "camera.aperture", isOn: original)
          Button("Remove", systemImage: "trash", role: .destructive) { model.remove(at: index) }
        } label: {
          tile
        }
        .buttonStyle(.plain)
        .accessibilityHint("Offers to send the original")
      } else {
        tile
      }
    }
    .accessibilityLabel(Text(file.name))
    .accessibilityValue(isOriginal ? Text("Original") : Text(verbatim: ""))
    .accessibilityIdentifier("composer.file.\(index)")
    .overlay(alignment: .topTrailing) { RemoveMark(file.name) { model.remove(at: index) } }
    .task(id: file.blob) {
      image = nil
      guard ShownFile(file).isPicture, let data = await model.workspace.ownFile(file.blob)
      else { return }
      image = await Compat.picture(data, longest: Int(Size.attached) * 3)
    }
  }

  private var tile: some View {
    AttachedTile(
      image.map(AttachedTile.Face.picture) ?? .file(name: file.name, mime: file.mediaType),
      isOriginal: isOriginal)
  }

  private var isOriginal: Bool { model.isOriginal(at: index) }
  private var original: Binding<Bool> {
    Binding(get: { isOriginal }, set: { model.send(original: $0, at: index) })
  }
}
