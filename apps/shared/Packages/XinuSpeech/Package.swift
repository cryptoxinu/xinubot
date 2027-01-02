// swift-tools-version: 6.4
import PackageDescription

// XinuSpeech decides and names no framework for sound. XinuSpeechSystem is the only target that imports one, and
// `BannedApiTests` looks at that.
let package = Package(
  name: "XinuSpeech",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [
    .library(name: "XinuSpeech", targets: ["XinuSpeech"]),
    .library(name: "XinuSpeechSystem", targets: ["XinuSpeechSystem"]),
    .library(name: "XinuSpeechTesting", targets: ["XinuSpeechTesting"]),
  ],
  dependencies: [.package(path: "../XinuProtocol")],
  targets: [
    .target(name: "XinuSpeech", dependencies: ["XinuProtocol"], path: "Sources/Core"),
    .target(name: "XinuSpeechSystem", dependencies: ["XinuSpeech"], path: "Sources/System"),
    // Speech that a test or the demo makes up. It is empty in a release build.
    .target(name: "XinuSpeechTesting", dependencies: ["XinuSpeech"], path: "Sources/Testing"),
    .testTarget(
      name: "XinuSpeechTests", dependencies: ["XinuSpeech", "XinuSpeechTesting", "XinuProtocol"]),
  ],
  swiftLanguageModes: [.v6]
)
