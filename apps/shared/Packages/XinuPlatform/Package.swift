// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "XinuPlatform",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [
    .library(name: "XinuPlatform", targets: ["XinuPlatform"]),
    .library(name: "XinuCompat", targets: ["XinuCompat"]),
  ],
  dependencies: [.package(path: "../XinuProtocol")],
  targets: [
    .target(
      name: "XinuPlatform",
      dependencies: [
        .product(name: "XinuProtocol", package: "XinuProtocol"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
        .product(name: "XinuVaultBox", package: "XinuProtocol"),
      ]),
    // The only shared folder that may name a platform, UIKit or AppKit.
    .target(
      name: "XinuCompat",
      dependencies: [.product(name: "XinuProtocol", package: "XinuProtocol")],
      path: "Sources/Compat", resources: [.copy("Free")]),
    .testTarget(name: "XinuPlatformTests", dependencies: ["XinuPlatform", "XinuCompat"]),
  ],
  swiftLanguageModes: [.v6]
)
