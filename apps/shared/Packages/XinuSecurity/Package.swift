// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "XinuSecurity",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [
    .library(name: "XinuVerify", targets: ["XinuVerify"]),
    .library(name: "XinuSecurity", targets: ["XinuSecurity"]),
  ],
  dependencies: [.package(path: "../XinuProtocol"), .package(path: "../XinuPlatform")],
  targets: [
    // Checks what came from the daemon. It holds no key, so the screens may use it.
    .target(
      name: "XinuVerify",
      dependencies: [
        .product(name: "XinuProtocol", package: "XinuProtocol"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
      ]),
    // Holds the keys. No screen may import it (`FrameworkContract` checks that).
    .target(
      name: "XinuSecurity",
      dependencies: [
        "XinuVerify", .product(name: "XinuPlatform", package: "XinuPlatform"),
        .product(name: "XinuCompat", package: "XinuPlatform"),
        .product(name: "XinuVaultBox", package: "XinuProtocol"),
      ]),
    .testTarget(
      name: "XinuSecurityTests",
      dependencies: ["XinuSecurity", .product(name: "XinuVaultBox", package: "XinuProtocol")]),
  ],
  swiftLanguageModes: [.v6]
)
