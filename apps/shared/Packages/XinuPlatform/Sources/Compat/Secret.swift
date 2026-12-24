import SwiftUI

#if canImport(UIKit)
  import UIKit
#else
  import AppKit
#endif

extension Compat {
  /// What managers of the pasteboard know a password by, so that they keep none.
  private static let concealed = "org.nspasteboard.ConcealedType"

  #if canImport(UIKit)
    public typealias Board = UIPasteboard
  #else
    public typealias Board = NSPasteboard
  #endif

  /// Puts a value of the vault on the pasteboard: concealed, for this device alone, and gone after a while. Only what was
  /// put there itself is ever taken away again. The answer takes it away at once.
  @MainActor @discardableResult
  public static func copySecret(
    _ text: String, for time: Duration, on board: Board = .general,
    clock: any Clock<Duration> = ContinuousClock()
  ) -> @MainActor () -> Void {
    #if canImport(UIKit)
      let end = Date.now.addingTimeInterval(Double(time.components.seconds))
      board.setItems(
        [["public.utf8-plain-text": text, concealed: Data()]],
        options: [.localOnly: true, .expirationDate: end])
      let mine = board.changeCount
      return { if board.changeCount == mine { board.items = [] } }
    #else
      board.prepareForNewContents(with: .currentHostOnly)
      board.setString(text, forType: .string)
      board.setData(Data(), forType: .init(concealed))
      let mine = board.changeCount
      let clear: @MainActor () -> Void = {
        if board.changeCount == mine { board.clearContents() }
      }
      ending?.task.cancel()
      if ending == nil {
        // The value does not outlive the app either.
        NotificationCenter.default.addObserver(
          forName: NSApplication.willTerminateNotification, object: nil, queue: .main
        ) { _ in MainActor.assumeIsolated { ending?.clear() } }
      }
      let task = Task {
        try? await clock.sleep(for: time)
        if !Task.isCancelled { clear() }
      }
      ending = (task, clear)
      return clear
    #endif
  }

  #if !canImport(UIKit)
    @MainActor private static var ending: (task: Task<Void, Never>, clear: @MainActor () -> Void)?
  #endif
}

extension View {
  /// Leaves this view out of screenshots, recordings and shared screens where the system can do that. The size stays that
  /// of the view. `DeviceFacts.picturesThatShow` says where it cannot.
  public func keptOutOfPictures() -> some View { modifier(KeptOutOfPictures()) }
}

private struct KeptOutOfPictures: ViewModifier {
  #if DEBUG
    @Environment(\.secretsAreDrawn) private var secretsAreDrawn
  #else
    private let secretsAreDrawn = false
  #endif

  func body(content: Content) -> some View {
    if secretsAreDrawn {
      content
    } else {
      #if os(iOS)
        content.hidden().overlay { SecureCanvas { content } }
      #else
        content.background(UnsharedWindow())
      #endif
    }
  }
}

#if DEBUG
  extension EnvironmentValues {
    /// For pictures of the design with made-up values. No released app has it.
    @Entry public var secretsAreDrawn = false
  }
#endif

#if os(iOS)
  /// The system leaves out of pictures what a secure text field draws in. That is written down nowhere, so when the view
  /// is not there any more the value is not drawn at all, and the screen offers "Copy" alone.
  private struct SecureCanvas<Content: View>: UIViewRepresentable {
    @ViewBuilder let content: () -> Content

    @MainActor final class Keeper {
      let field = UITextField()
      var host: UIHostingController<Content>?
    }

    func makeCoordinator() -> Keeper { Keeper() }

    func makeUIView(context: Context) -> UIView {
      let keeper = context.coordinator
      keeper.field.isSecureTextEntry = true
      guard let canvas = keeper.field.subviews.first else { return UIView() }
      for view in canvas.subviews { view.removeFromSuperview() }
      let host = UIHostingController(rootView: content())
      host.view.backgroundColor = .clear
      host.sizingOptions = []
      host.safeAreaRegions = []
      host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      host.view.frame = canvas.bounds
      canvas.addSubview(host.view)
      canvas.isUserInteractionEnabled = true
      keeper.host = host
      return canvas
    }

    func updateUIView(_ view: UIView, context: Context) {
      context.coordinator.host?.rootView = content()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UIView, context: Context) -> CGSize? {
      proposal.replacingUnspecifiedDimensions()
    }
  }
#else
  /// Asks that the window stays out of what other programs take, for as long as the value is in it.
  private struct UnsharedWindow: NSViewRepresentable {
    final class Mark: NSView {
      private var before: (window: NSWindow, type: NSWindow.SharingType)?

      override func viewWillMove(toWindow next: NSWindow?) {
        super.viewWillMove(toWindow: next)
        if let before { before.window.sharingType = before.type }
        before = next.map { ($0, $0.sharingType) }
        next?.sharingType = .none
      }
    }

    func makeNSView(context: Context) -> Mark { Mark() }
    func updateNSView(_ view: Mark, context: Context) {}
  }
#endif
