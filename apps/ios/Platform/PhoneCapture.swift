@preconcurrency import AVFoundation
import Look
import SwiftUI
import UniformTypeIdentifiers
import VisionKit
import XinuFeatures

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
      guard let photo = info[.originalImage] as? UIImage,
        let data = photo.jpegData(compressionQuality: PhotoCamera.quality)
      else { return hand([]) }
      hand([PickedItem(PickedFile(data: data, name: "Photo.jpg", type: .jpeg, isPhoto: true))])
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { hand([]) }
  }

  /// The copy that is sent is made from this, so it keeps nearly all of the photo.
  private static let quality = 0.95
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
      let pages = (0..<scan.pageCount).map(scan.imageOfPage)
      guard !pages.isEmpty else { return hand([]) }
      hand([
        PickedItem { PickedFile(data: await paper(pages), name: "Scan.pdf", type: .pdf) }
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

/// Each page is as large as its picture, and the pictures lie in it as JPEGs, so that ten pages are a few megabytes.
@concurrent private func paper(_ pages: [UIImage]) async -> Data {
  UIGraphicsPDFRenderer(bounds: .zero).pdfData { context in
    for page in pages {
      let small = page.jpegData(compressionQuality: 0.7).flatMap(UIImage.init(data:)) ?? page
      let whole = CGRect(origin: .zero, size: small.size)
      context.beginPage(withBounds: whole, pageInfo: [:])
      small.draw(in: whole)
    }
  }
}
