@preconcurrency import AVFoundation
import Look
import SwiftUI
import UniformTypeIdentifiers
import VisionKit
import XinuFeatures
import XinuSync

/// The camera and the scanner of the system, for the plus of the composer. Both make something for one message and keep
/// nothing in the photo library.
extension AttachmentSources {
  static var phone: AttachmentSources {
    AttachmentSources(
      camera: UIImagePickerController.isSourceTypeAvailable(.camera)
        ? Page { hand in
          CameraAllowed {
            PhotoCamera(hand: hand)
          } close: {
            hand([])
          }
        } : nil,
      scanner: VNDocumentCameraViewController.isSupported
        ? Page { hand in
          CameraAllowed {
            PaperScanner(hand: hand)
          } close: {
            hand([])
          }
        } : nil)
  }
}

/// Asks at the first use. Once the owner said no, only the settings of the system can change it, and it says so.
private struct CameraAllowed<Camera: View>: View {
  @ViewBuilder let camera: () -> Camera
  let close: () -> Void
  @State private var permission = AVCaptureDevice.authorizationStatus(for: .video)
  @Environment(\.openURL) private var openURL

  var body: some View {
    Group {
      switch permission {
      case .authorized: camera().ignoresSafeArea()
      case .notDetermined: Tint.camera.ignoresSafeArea()
      default: refused
      }
    }
    .task {
      guard permission == .notDetermined else { return }
      permission = await AVCaptureDevice.requestAccess(for: .video) ? .authorized : .denied
    }
  }

  private var refused: some View {
    VStack(spacing: Space.l) {
      Text("Xinu Bot may not use the camera. Settings can change that.")
        .font(Letters.message).foregroundStyle(Tint.onCamera).multilineTextAlignment(.center)
      Pill("Open Settings", id: "camera.settings") {
        if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) }
      }
      Pill("Close", id: "camera.close", action: close)
    }
    .padding(.horizontal, Space.xxl)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Tint.camera.ignoresSafeArea())
  }
}

private struct PhotoCamera: UIViewControllerRepresentable {
  let hand: @MainActor ([PickedItem]) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(hand) }
  func makeUIViewController(context: Context) -> UIImagePickerController {
    let camera = UIImagePickerController()
    camera.sourceType = .camera
    camera.mediaTypes = [UTType.image.identifier]
    camera.delegate = context.coordinator
    return camera
  }
  func updateUIViewController(_ camera: UIImagePickerController, context: Context) {}

  final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate
  {
    private let hand: @MainActor ([PickedItem]) -> Void
    init(_ hand: @escaping @MainActor ([PickedItem]) -> Void) { self.hand = hand }

    func imagePickerController(
      _ picker: UIImagePickerController,
      didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
    ) {
      guard let photo = info[.originalImage] as? UIImage else { return hand([]) }
      hand([PickedItem(isPhoto: true) { try await PhotoCamera.file(photo) }])
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { hand([]) }
  }

  /// The copy that is sent is made from this, so it keeps nearly all of the photo.
  nonisolated private static let quality = 0.95

  /// Beside the main actor, for a photo of many points takes a while.
  @concurrent nonisolated private static func file(_ photo: UIImage) async throws -> PickedFile {
    guard let data = photo.jpegData(compressionQuality: quality) else {
      throw CocoaError(.fileReadCorruptFile)
    }
    return PickedFile(data: data, name: "Photo.jpg", type: .jpeg, isPhoto: true)
  }
}

/// Some pages of paper become one PDF, which goes as it is.
private struct PaperScanner: UIViewControllerRepresentable {
  let hand: @MainActor ([PickedItem]) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(hand) }
  func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
    let scanner = VNDocumentCameraViewController()
    scanner.delegate = context.coordinator
    return scanner
  }
  func updateUIViewController(_ scanner: VNDocumentCameraViewController, context: Context) {}

  @MainActor final class Coordinator: NSObject, @MainActor VNDocumentCameraViewControllerDelegate {
    private let hand: @MainActor ([PickedItem]) -> Void
    init(_ hand: @escaping @MainActor ([PickedItem]) -> Void) { self.hand = hand }

    func documentCameraViewController(
      _ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan
    ) {
      guard scan.pageCount > 0 else { return hand([]) }
      let scanned = Scanned(scan: scan)
      hand([
        PickedItem { PickedFile(data: await paper(scanned), name: "Scan.pdf", type: .pdf) }
      ])
    }

    func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
      hand([])
    }
    func documentCameraViewController(
      _ controller: VNDocumentCameraViewController, didFailWithError error: any Error
    ) { hand([PickedItem { throw error }]) }
  }
}

/// The scanner is closed when its pages are read, and nobody else holds them.
private struct Scanned: @unchecked Sendable {
  let scan: VNDocumentCameraScan
}

/// Each page is as large as its picture, and the pictures lie in it as JPEGs, so that ten pages are a few megabytes. One
/// page is drawn after the other, so they are never in memory together. A paper that is too large to be sent is made
/// once more with smaller pages, for the owner cannot scan it again.
@concurrent private func paper(_ scanned: Scanned) async -> Data {
  let whole = paper(scanned.scan, share: 1, quality: 0.7)
  return whole.count <= Workspace.largestFile
    ? whole : paper(scanned.scan, share: 0.6, quality: 0.5)
}

nonisolated private func paper(
  _ scan: VNDocumentCameraScan, share: CGFloat, quality: CGFloat
) -> Data {
  UIGraphicsPDFRenderer(bounds: .zero).pdfData { context in
    for index in 0..<scan.pageCount {
      autoreleasepool {
        let page = scan.imageOfPage(at: index)
        let size = CGSize(width: page.size.width * share, height: page.size.height * share)
        let drawn = share == 1 ? page : page.preparingThumbnail(of: size) ?? page
        let small =
          drawn.jpegData(compressionQuality: quality).flatMap(UIImage.init(data:)) ?? drawn
        let whole = CGRect(origin: .zero, size: small.size)
        context.beginPage(withBounds: whole, pageInfo: [:])
        small.draw(in: whole)
      }
    }
  }
}
