// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "XinuLink",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [
    // For the apps: what they dial through.
    .library(name: "XinuLink", targets: ["XinuLink"]),
    // For Xinu Host, which starts `xinu-link` and has no part of the library itself.
    .library(name: "LinkCore", targets: ["LinkCore"]),
    // For `xinu-link`, which knows nothing of the apps.
    .library(name: "LinkReal", targets: ["LinkReal"]),
  ],
  dependencies: [
    .package(path: "../XinuPlatform"),
    .package(path: "../XinuProtocol"),
    .package(path: "../XinuSecurity"),
    .package(path: "../XinuStore"),
    .package(path: "../XinuSync"),
  ],
  targets: [
    .target(
      name: "LinkCore",
      dependencies: [
        .product(name: "XinuProtocol", package: "XinuProtocol"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
      ]),
    .target(name: "LinkReal", dependencies: ["LinkCore"]),
    .target(
      name: "XinuLink",
      dependencies: [
        "LinkCore", "LinkReal", .product(name: "XinuProtocol", package: "XinuProtocol"),
        .product(name: "XinuSync", package: "XinuSync"),
        .product(name: "XinuVerify", package: "XinuSecurity"),
      ]),
    .testTarget(
      name: "XinuLinkTests",
      dependencies: [
        "LinkCore", "LinkReal", "XinuLink", .product(name: "XinuPlatform", package: "XinuPlatform"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
        .product(name: "XinuSecurity", package: "XinuSecurity"),
        .product(name: "XinuStore", package: "XinuStore"),
        .product(name: "XinuVerify", package: "XinuSecurity"),
      ]),
  ],
  swiftLanguageModes: [.v6]
)
