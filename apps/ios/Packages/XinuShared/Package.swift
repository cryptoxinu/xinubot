// swift-tools-version: 6.4
import PackageDescription

// What the app of the iPhone and its extensions share. It names nothing that signs and nothing that opens the store.
let package = Package(
  name: "XinuShared",
  platforms: [.iOS("27.0")],
  products: [.library(name: "XinuShared", targets: ["XinuShared"])],
  dependencies: [
    .package(path: "../../../shared/Packages/XinuProtocol"),
    .package(path: "../../../shared/Packages/XinuPlatform"),
    .package(path: "../../../shared/Packages/Look"),
  ],
  targets: [
    .target(
      name: "XinuShared",
      dependencies: [
        "Look",
        .product(name: "XinuProtocol", package: "XinuProtocol"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
        .product(name: "XinuPlatform", package: "XinuPlatform"),
      ])
  ],
  swiftLanguageModes: [.v6]
)
