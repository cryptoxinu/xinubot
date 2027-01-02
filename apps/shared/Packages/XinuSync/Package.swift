// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "XinuSync",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [.library(name: "XinuSync", targets: ["XinuSync"])],
  dependencies: [
    .package(path: "../XinuProtocol"),
    .package(path: "../XinuPlatform"),
    .package(path: "../XinuSecurity"),
    .package(path: "../XinuStore"),
  ],
  targets: [
    .target(
      name: "XinuSync",
      dependencies: [
        "XinuStore",
        .product(name: "XinuProtocol", package: "XinuProtocol"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
        .product(name: "XinuVaultBox", package: "XinuProtocol"),
        .product(name: "XinuPlatform", package: "XinuPlatform"),
        .product(name: "XinuCompat", package: "XinuPlatform"),
        .product(name: "XinuSecurity", package: "XinuSecurity"),
        .product(name: "XinuVerify", package: "XinuSecurity"),
      ]),
    .testTarget(
      name: "XinuSyncTests",
      dependencies: ["XinuSync", .product(name: "XinuVaultBox", package: "XinuProtocol")]),
    // Alone, as it measures time. The two linked files are those of the target above.
    .testTarget(name: "XinuSyncOneSecondTests", dependencies: ["XinuSync"]),
  ],
  swiftLanguageModes: [.v6]
)
