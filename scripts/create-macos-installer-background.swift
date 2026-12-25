import AppKit

let size = CGSize(width: 640, height: 380)
let image = NSImage(size: size, flipped: true) { bounds in
    let top = NSColor(srgbRed: 0.974, green: 0.975, blue: 0.982, alpha: 1)
    let bottom = NSColor(srgbRed: 0.905, green: 0.921, blue: 0.955, alpha: 1)
    NSGradient(starting: top, ending: bottom)?.draw(in: bounds, angle: 90)

    func centered(_ text: String, at y: CGFloat, font: NSFont, color: NSColor) {
        let value = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color])
        value.draw(at: CGPoint(x: (bounds.width - value.size().width) / 2, y: y))
    }

    centered("FlowNotes", at: 42, font: .systemFont(ofSize: 29, weight: .semibold),
             color: NSColor(srgbRed: 0.08, green: 0.10, blue: 0.15, alpha: 1))
    centered("Arrastra FlowNotes a Aplicaciones", at: 293,
             font: .systemFont(ofSize: 15, weight: .medium),
             color: NSColor(srgbRed: 0.23, green: 0.28, blue: 0.37, alpha: 1))

    let arrow = NSBezierPath()
    arrow.move(to: CGPoint(x: 294, y: 193))
    arrow.line(to: CGPoint(x: 344, y: 193))
    arrow.move(to: CGPoint(x: 332, y: 181))
    arrow.line(to: CGPoint(x: 344, y: 193))
    arrow.line(to: CGPoint(x: 332, y: 205))
    arrow.lineWidth = 2
    arrow.lineCapStyle = .round
    arrow.lineJoinStyle = .round
    NSColor(srgbRed: 0.28, green: 0.35, blue: 0.47, alpha: 1).setStroke()
    arrow.stroke()
    return true
}

let output = URL(fileURLWithPath: "src-tauri/installer/macos-background.png")
let bitmap = NSBitmapImageRep(data: image.tiffRepresentation!)!
try FileManager.default.createDirectory(at: output.deletingLastPathComponent(), withIntermediateDirectories: true)
try bitmap.representation(using: .png, properties: [:])!.write(to: output, options: .atomic)
