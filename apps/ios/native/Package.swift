// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "SilverhandNative",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [.library(name: "SilverhandNative", targets: ["SilverhandNative"])],
    dependencies: [
        .package(url: "https://github.com/swiftlang/swift-markdown.git", from: "0.7.0"),
        .package(url: "https://github.com/lukilabs/beautiful-mermaid-swift.git", from: "1.0.4"),
    ],
    targets: [
        .target(
            name: "SilverhandNative",
            dependencies: [
                .product(name: "Markdown", package: "swift-markdown"),
                .product(name: "BeautifulMermaid", package: "beautiful-mermaid-swift"),
            ],
            resources: [.process("Resources")]
        ),
        .testTarget(name: "SilverhandNativeTests", dependencies: ["SilverhandNative"])
    ]
)
