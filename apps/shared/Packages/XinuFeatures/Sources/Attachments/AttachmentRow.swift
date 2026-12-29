import Look
import SwiftUI
import XinuCompat
import XinuProtocol

/// What goes with the message, each with a mark that takes it away again.
struct AttachmentRow: View {
  let composer: ComposerState
  @State private var end = ScrollPosition(edge: .trailing)

  var body: some View {
    ScrollView(.horizontal) {
      // Not a lazy one: there are thirty at most, and VoiceOver names those out of view too.
      HStack(spacing: Space.s) {
        ForEach(Array(composer.attachments.enumerated()), id: \.offset) { index, file in
          AttachmentTile(file: file, index: index, composer: composer)
        }
        ForEach(composer.readings) { ReadingTile(reading: $0, composer: composer) }
      }
    }
    .frame(height: Size.attached)
    .scrollIndicators(.hidden)
    .scrollPosition($end)
    // The newest one is in view.
    .onChange(of: composer.attachments.count) { old, new in
      if new > old { end.scrollTo(edge: .trailing) }
    }
    .clipped(to: .attached)
    .padding(.top, Space.m)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text("\(composer.attachments.count) files"))
    .accessibilityIdentifier("composer.files")
  }
}

struct AttachmentTile: View {
  let file: AttachmentBlock
  let index: Int
  let composer: ComposerState
  @State private var image: Image?
  @Environment(\.showPoint) private var showPoint

  var body: some View {
    Group {
      if composer.hasOriginal(at: index) {
        Menu {
          Toggle(isOn: original) {
            Label("Send original", systemImage: "camera.aperture")
            if composer.hasPlace(at: index) {
              Text(composer.isUnsure(at: index) ? Self.maybePlace : Self.withPlace)
            } else if composer.hasNotes(at: index) {
              Text(Self.withNotes)
            }
          }
          points
          Button("Remove", systemImage: "trash", role: .destructive) { composer.remove(at: index) }
        } label: {
          tile
        }
        .buttonStyle(.plain)
        .accessibilityHint("Offers to send the original")
      } else if image != nil {
        Menu {
          points
          Button("Remove", systemImage: "trash", role: .destructive) { composer.remove(at: index) }
        } label: {
          tile
        }
        .buttonStyle(.plain)
        .accessibilityHint("Offers to mark a place in it")
      } else {
        tile
      }
    }
    .accessibilityLabel(Text(file.name))
    .accessibilityValue(state)
    .accessibilityIdentifier("composer.file.\(index)")
    .overlay(alignment: .topTrailing) { RemoveMark(file.name) { composer.remove(at: index) } }
    .task(id: file.blob) {
      image = nil
      guard ShownFile(file).isPicture, let data = await composer.workspace.ownFile(file.blob)
      else { return }
      image = await Compat.picture(data, longest: Int(Size.attached) * 3)
    }
  }

  private var tile: some View {
    AttachedTile(
      image.map(AttachedTile.Face.picture) ?? .file(name: file.name, mime: file.mediaType),
      isOriginal: isOriginal
    )
    .overlay(alignment: .bottomTrailing) {
      if file.point != nil { PlaceRing().padding(Space.xs) }
    }
  }

  @ViewBuilder private var points: some View {
    if image != nil, let showPoint {
      Button("Point at something", systemImage: "scope") {
        Task {
          if let request = await composer.pointRequest(for: file, at: index) { showPoint(request) }
        }
      }
      .accessibilityIdentifier("composer.point")
    }
  }

  static let withPlace: LocalizedStringKey = "The place where it was taken goes along."
  static let maybePlace: LocalizedStringKey =
    "The place where it was taken may go along. It could not be checked."
  static let withNotes: LocalizedStringKey = "What the camera noted about itself goes along."

  private var state: Text {
    file.point == nil ? about : Text("\(about) A place is marked")
  }

  private var about: Text {
    if composer.goesWithPlace(at: index), composer.isUnsure(at: index) {
      return isOriginal
        ? Text("Original, perhaps with the place where it was taken")
        : Text("Perhaps with the place where it was taken")
    }
    if composer.goesWithPlace(at: index) {
      return isOriginal
        ? Text("Original, with the place where it was taken")
        : Text("With the place where it was taken")
    }
    if composer.goesWithNotes(at: index) {
      return isOriginal
        ? Text("Original, with what the camera noted about itself")
        : Text("With what the camera noted about itself")
    }
    return isOriginal ? Text("Original") : Text(verbatim: "")
  }

  private var isOriginal: Bool { composer.isOriginal(at: index) }
  private var original: Binding<Bool> {
    Binding(get: { isOriginal }, set: { composer.send(original: $0, at: index) })
  }
}

extension ComposerState {
  private static let pointingEdge = 2048

  func pointRequest(for file: AttachmentBlock, at index: Int) async -> PointRequest? {
    guard let data = await workspace.ownFile(file.blob),
      let picture = await Compat.talkPicture(data, longest: Self.pointingEdge),
      attachments.indices.contains(index), attachments[index] == file
    else { return nil }
    let pointing = Pointing(
      image: picture.image,
      size: CGSize(width: picture.facts.width, height: picture.facts.height),
      place: file.point.map { CGPoint(x: $0.x, y: $0.y) })
    return PointRequest(picture: pointing) { [weak self] place in
      guard let self, attachments.indices.contains(index), attachments[index] == file else {
        return
      }
      mark(place, at: index)
    }
  }

  /// What is said of the places that go along. That one does comes before that one may.
  var placeNote: LocalizedStringKey? {
    let telling = attachments.indices.filter(goesWithPlace)
    guard !telling.isEmpty else { return nil }
    return telling.allSatisfy(isUnsure) ? AttachmentTile.maybePlace : AttachmentTile.withPlace
  }
}

/// A file that is on its way. One that takes too long can be asked for again, and each can be let go.
private struct ReadingTile: View {
  let reading: PickedReading
  let composer: ComposerState

  var body: some View {
    Group {
      if reading.state == .late {
        Button {
          composer.readAgain(reading.id)
        } label: {
          AttachedTile(.late)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("composer.late")
      } else {
        AttachedTile(.waits).accessibilityLabel("Adding a file")
      }
    }
    .overlay(alignment: .topTrailing) {
      RemoveMark(String(localized: "the file that is not here yet")) {
        composer.stopReading(reading.id)
      }
    }
  }
}
