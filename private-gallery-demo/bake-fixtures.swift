import AppKit
import ImageIO

let arguments = CommandLine.arguments
precondition(arguments.count == 3 || arguments.count == 5, "Usage: swift bake-fixtures.swift CONTACT_SHEET OUTPUT_DIR [ROWS FIRST_PHOTO]")
let sourceURL = URL(fileURLWithPath: arguments[1]) as CFURL
let source = CGImageSourceCreateWithURL(sourceURL, nil)!
if arguments.count == 5 && arguments[3] == "single" {
    let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
    let width = properties?[kCGImagePropertyPixelWidth] as? Int ?? 0
    let height = properties?[kCGImagePropertyPixelHeight] as? Int ?? 0
    guard width > 0, height > 0, width <= 10000, height <= 10000, width * height <= 44000000 else { exit(2) }
    let edited = arguments[4] == "edited"
    let output = URL(fileURLWithPath: arguments[2], isDirectory: true)
    for (name, limit) in (edited ? [("edited", 10000)] : [("preview", 1400), ("thumb", 400)]) {
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: min(limit, max(width, height))] as CFDictionary
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { exit(2) }
        guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: image.width, pixelsHigh: image.height, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0), let graphics = NSGraphicsContext(bitmapImageRep: bitmap) else { exit(2) }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = graphics
        let w = CGFloat(image.width), h = CGFloat(image.height)
        graphics.cgContext.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        if !edited {
            let label = "CLARISA ROJAS / PRUEBA" as NSString
            let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: min(w, h) * 0.064, weight: .heavy), .foregroundColor: NSColor.white.withAlphaComponent(0.83), .strokeColor: NSColor.black, .strokeWidth: -1.5]
            let size = label.size(withAttributes: attrs)
            for y in [0.24, 0.52, 0.8] {
                graphics.cgContext.saveGState()
                graphics.cgContext.translateBy(x: w / 2, y: h * y)
                graphics.cgContext.rotate(by: .pi / 14)
                label.draw(at: CGPoint(x: -size.width / 2, y: -size.height / 2), withAttributes: attrs)
                graphics.cgContext.restoreGState()
            }
        }
        NSGraphicsContext.restoreGraphicsState()
        try bitmap.representation(using: .jpeg, properties: [.compressionFactor: edited ? 0.94 : 0.82])!.write(to: output.appendingPathComponent("\(name).jpg"))
    }
    exit(0)
}
let sheet = CGImageSourceCreateImageAtIndex(source, 0, nil)!
let output = URL(fileURLWithPath: arguments[2], isDirectory: true)
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
let rows = arguments.count == 5 ? Int(arguments[3])! : 2
let first = arguments.count == 5 ? Int(arguments[4])! : 1
precondition(rows > 0 && first > 0)
let width = sheet.width / 3
let height = sheet.height / rows

for index in 0..<(3 * rows) {
    let rect = CGRect(x: index % 3 * width + 3, y: index / 3 * height + 3, width: width - 6, height: height - 6)
    let tile = sheet.cropping(to: rect)!
    for proof in [true, false] {
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(rect.width), pixelsHigh: Int(rect.height), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        let graphics = NSGraphicsContext(bitmapImageRep: bitmap)!
        NSGraphicsContext.current = graphics
        graphics.cgContext.draw(tile, in: CGRect(origin: .zero, size: rect.size))
        if proof {
            let label = "CLARISA ROJAS  /  PRUEBA" as NSString
            let fontSize = rect.width * 0.059
            let attributes: [NSAttributedString.Key: Any] = [
                .font: NSFont.systemFont(ofSize: fontSize, weight: .heavy),
                .foregroundColor: NSColor.white.withAlphaComponent(0.82),
                .strokeColor: NSColor.black.withAlphaComponent(0.70),
                .strokeWidth: -2
            ]
            let size = label.size(withAttributes: attributes)
            for fraction in [0.24, 0.52, 0.80] {
                graphics.cgContext.saveGState()
                graphics.cgContext.translateBy(x: rect.width / 2, y: rect.height * fraction)
                graphics.cgContext.rotate(by: .pi / 14)
                label.draw(at: CGPoint(x: -size.width / 2, y: -size.height / 2), withAttributes: attributes)
                graphics.cgContext.restoreGState()
            }
        }
        NSGraphicsContext.restoreGraphicsState()
        let name = "\(proof ? "proof" : "final")-\(index + first).jpg"
        try bitmap.representation(using: .jpeg, properties: [.compressionFactor: 0.84])!.write(to: output.appendingPathComponent(name))
    }
}
