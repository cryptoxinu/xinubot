// swift-tools-version: 6.4
import PackageDescription

// Every block, control and layout of a view that a bot composed. `Model` and `Rules` know nothing of how it looks.
let package = Package(
  name: "XinuKit",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [.library(name: "XinuKit", targets: ["XinuKit"])],
  dependencies: [.package(path: "../XinuProtocol")],
  targets: [
    .target(name: "XinuKit", dependencies: ["XinuProtocol"]),
    .testTarget(name: "XinuKitTests", dependencies: ["XinuKit"]),
  ],
  swiftLanguageModes: [.v6])
