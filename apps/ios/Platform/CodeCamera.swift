@preconcurrency import AVFoundation
import Look
import SwiftUI
import XinuFeatures

/// Reads QR codes with the camera and nothing else: no picture is kept, and there is no way to paste a code.
struct CodeCamera: View {
  let found: (String) -> Void
  @State private var permission = AVCaptureDevice.authorizationStatus(for: .video)
  @Environment(\.openURL) private var openURL

  var body: some View {
    Group {
      switch permission {
      case .authorized: CameraView(found: found)
      case .notDetermined: Tint.camera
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
      Text(
        "Xinu Bot needs the camera to read a code: that of your Mac, or that of a device for Rooms."
      )
      .font(Letters.message).foregroundStyle(Tint.onCamera).multilineTextAlignment(.center)
      Pill("Open Settings", id: "camera.settings") {
        if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) }
      }
    }
    .padding(.horizontal, Space.xxl)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Tint.camera)
    .preference(key: CameraRefused.self, value: true)
  }
}

private struct CameraView: UIViewRepresentable {
  let found: (String) -> Void

  func makeUIView(context: Context) -> CodePreview { CodePreview(found: found) }
  func updateUIView(_ view: CodePreview, context: Context) { view.found = found }
  static func dismantleUIView(_ view: CodePreview, coordinator: ()) { view.stop() }
}

private final class CodePreview: UIView, AVCaptureMetadataOutputObjectsDelegate {
  var found: (String) -> Void
  // The session is started and stopped on this queue only, because both block.
  private let session = AVCaptureSession()
  private let queue = DispatchQueue(label: "camera")
  private var last: String?

  override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }

  init(found: @escaping (String) -> Void) {
    self.found = found
    super.init(frame: .zero)
    backgroundColor = .black
    guard let preview = layer as? AVCaptureVideoPreviewLayer,
      let camera = AVCaptureDevice.default(for: .video),
      let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input)
    else { return }
    preview.session = session
    preview.videoGravity = .resizeAspectFill
    session.addInput(input)
    let output = AVCaptureMetadataOutput()
    guard session.canAddOutput(output) else { return }
    session.addOutput(output)
    output.setMetadataObjectsDelegate(self, queue: .main)
    if output.availableMetadataObjectTypes.contains(.qr) { output.metadataObjectTypes = [.qr] }
    queue.async { [session] in session.startRunning() }
  }

  required init?(coder: NSCoder) { nil }

  func stop() { queue.async { [session] in session.stopRunning() } }

  nonisolated func metadataOutput(
    _ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
    from connection: AVCaptureConnection
  ) {
    let texts = objects.compactMap { ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }
    MainActor.assumeIsolated {
      // The same code is seen many times a second.
      guard let text = texts.first, text != last else { return }
      last = text
      found(text)
    }
  }
}
