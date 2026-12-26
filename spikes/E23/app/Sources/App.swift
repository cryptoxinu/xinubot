import SwiftUI
import WebKit

#if os(macOS)
  final class StageView: NSView {}
  struct Stage: NSViewRepresentable {
    let run: Run
    func makeNSView(context: Context) -> StageView {
      let view = StageView()
      DispatchQueue.main.async {
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        run.start(on: view)
      }
      return view
    }
    func updateNSView(_ view: StageView, context: Context) {}
  }
#else
  struct Stage: UIViewRepresentable {
    let run: Run
    func makeUIView(context: Context) -> UIView {
      let view = UIView()
      UIApplication.shared.isIdleTimerDisabled = true
      DispatchQueue.main.async { run.start(on: view) }
      return view
    }
    func updateUIView(_ view: UIView, context: Context) {}
  }
#endif

@main
struct E23App: App {
  @StateObject private var run = Run()

  var body: some Scene {
    WindowGroup {
      VStack(spacing: 12) {
        Text(run.finished ? "Finished" : "Is the frame closed?").font(.headline)
        Text(run.line).multilineTextAlignment(.center)
        Stage(run: run).frame(minWidth: 320, minHeight: 420)
      }
      .padding()
      .onOpenURL { _ in Eyes.shared.cameBackByScheme += 1 }
    }
  }
}
