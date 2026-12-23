#if DEBUG
  import SwiftUI
  import XinuCards
  import XinuFeatures
  import XinuProtocol
  import XinuSync

  /// What the daemon of the demo saw, as one line for UI tests: `messages=3 decisions=1 …`. Nobody else asks for it.
  public struct DemoFacts: View {
    private let demo: Demo
    @State private var line = ""

    public init(_ demo: Demo) { self.demo = demo }

    public var body: some View {
      Text(verbatim: line).font(.caption2).foregroundStyle(.clear).lineLimit(1)
        .accessibilityLabel(line).accessibilityIdentifier("demo.facts")
        .allowsHitTesting(false)
        .task {
          while !Task.isCancelled {
            line = await read()
            try? await Task.sleep(for: .milliseconds(200))
          }
        }
    }

    private func read() async -> String {
      let seen = await demo.daemon.seen
      let owner = await demo.daemon.messages.filter { $0.role == .owner && $0.deviceId != nil }
      let nonces = seen.map(\.nonce)
      let resolved = await demo.daemon.log.count {
        if case .approvalResolved = $0.payload { true } else { false }
      }
      let facts: [(String, Int)] = [
        ("messages", owner.count), ("different", Set(owner.compactMap(\.clientOpId)).count),
        ("decisions", resolved),
        ("tries", seen.count { $0.path.hasSuffix("/decision") }),
        ("requests", seen.count), ("repeated", nonces.count - Set(nonces).count),
        ("uploads", await demo.daemon.uploads), ("links", demo.links.opened.withLock { $0.count }),
        ("faces", demo.vault.state.withLock { $0.prompts.count }),
        ("keys", demo.vault.state.withLock { $0.device == nil ? 0 : 1 }),
      ]
      return facts.map { "\($0)=\($1)" }.joined(separator: " ")
    }
  }

  extension Demo {
    /// Stands in for the camera: one tap reads what the camera would have read.
    public var scanner: CodeScanner {
      CodeScanner { [daemon] found in
        ZStack {
          Color.black
          VStack(spacing: Space.l) {
            Button("Read the code") { found(daemon.qr) }.accessibilityIdentifier("demo.code")
            Button("Read a link") { found("https://pair.example/code") }
              .accessibilityIdentifier("demo.link")
          }
          .buttonStyle(.bordered).tint(.white)
        }
      }
    }
  }
#endif
