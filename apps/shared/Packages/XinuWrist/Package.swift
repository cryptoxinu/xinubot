// swift-tools-version: 6.4
import PackageDescription

// What the iPhone and the Watch say to each other, and what the Watch does with it. It needs nothing of the other packages,
// as none of them runs on a Watch.
let package = Package(
  name: "XinuWrist",
  platforms: [.iOS("27.0"), .macOS("27.0"), .watchOS("27.0")],
  products: [.library(name: "XinuWrist", targets: ["XinuWrist"])],
  targets: [
    .target(name: "XinuWrist"),
    .testTarget(name: "XinuWristTests", dependencies: ["XinuWrist"]),
  ],
  swiftLanguageModes: [.v6]
)
