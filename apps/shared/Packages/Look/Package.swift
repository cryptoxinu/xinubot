// swift-tools-version: 6.4
import PackageDescription

// Colours, letters, distances, movement, the avatar and every shared part. The app's mark is not here: `XinuSeal`.
let package = Package(
  name: "Look",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [.library(name: "Look", targets: ["Look"])],
  dependencies: [.package(path: "../XinuProtocol"), .package(path: "../XinuPlatform")],
  targets: [
    .target(
      name: "Look",
      dependencies: ["XinuProtocol", .product(name: "XinuCompat", package: "XinuPlatform")]),
    .testTarget(
      name: "LookTests",
      dependencies: ["Look", .product(name: "XinuCompat", package: "XinuPlatform")],
      exclude: ["Pictures"]),
  ],
  swiftLanguageModes: [.v6])
