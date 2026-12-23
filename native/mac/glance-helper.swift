// macOS counterpart of src/win-worker.ps1: Vision OCR + Accessibility selected text.
// Speaks the same line-delimited JSON protocol over stdin/stdout.
import AppKit
import ApplicationServices
import Vision

struct HelperError: Error { let message: String }

func recognize(_ image: CGImage) throws -> [VNRecognizedTextObservation] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false // "correcting" code and identifiers breaks them
    request.automaticallyDetectsLanguage = true
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    return request.results ?? []
}

func runOcr(path: String, cursorX: Double?, cursorY: Double?) throws -> [String: Any] {
    let started = Date()
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else { throw HelperError(message: "Could not read the captured image.") }

    let width = Double(image.width)
    let height = Double(image.height)
    var lines: [String] = []
    var bestIndex = -1
    var bestDistance = Double.infinity

    for observation in try recognize(image) {
        guard let text = observation.topCandidates(1).first?.string.trimmingCharacters(in: .whitespaces),
              !text.isEmpty else { continue }

        if let cx = cursorX, let cy = cursorY {
            // Vision boxes are normalised with a bottom-left origin; the cursor is top-left pixels.
            let box = observation.boundingBox
            let minX = box.minX * width, maxX = box.maxX * width
            let minY = (1 - box.maxY) * height, maxY = (1 - box.minY) * height
            let dx = max(minX - cx, 0, cx - maxX)
            let dy = max(minY - cy, 0, cy - maxY)
            // Same vertical weighting as the Windows helper, so the cursor picks the reading line.
            let distance = (dx * dx + dy * dy * 2.2).squareRoot()
            if distance < bestDistance {
                bestDistance = distance
                bestIndex = lines.count
            }
        }
        lines.append(text)
    }

    var cursorLine = ""
    var nearby: [String] = []
    if bestIndex >= 0 {
        cursorLine = lines[bestIndex]
        for i in max(0, bestIndex - 4)...min(lines.count - 1, bestIndex + 4) {
            nearby.append(i == bestIndex ? ">>> [LINE AT CURSOR] \(lines[i])" : lines[i])
        }
    }

    return [
        "text": lines.joined(separator: "\n"),
        "cursorLine": cursorLine,
        "nearbyText": nearby.joined(separator: "\n"),
        "lineCount": lines.count,
        "ms": Int(Date().timeIntervalSince(started) * 1000),
    ]
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func selectedText() -> String {
    guard AXIsProcessTrusted(), let app = NSWorkspace.shared.frontmostApplication else { return "" }
    let appElement = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(appElement, 0.5)
    // Electron apps (VS Code, Slack, ...) expose their text only after this is switched on.
    AXUIElementSetAttributeValue(appElement, "AXManualAccessibility" as CFString, kCFBooleanTrue)

    guard let focused = attribute(appElement, kAXFocusedUIElementAttribute),
          CFGetTypeID(focused) == AXUIElementGetTypeID() else { return "" }
    let element = focused as! AXUIElement
    AXUIElementSetMessagingTimeout(element, 0.5)

    var text = attribute(element, kAXSelectedTextAttribute) as? String ?? ""
    if text.isEmpty, let range = attribute(element, "AXSelectedTextMarkerRange") {
        // Web pages report selections as text-marker ranges.
        var value: CFTypeRef?
        if AXUIElementCopyParameterizedAttributeValue(
            element, "AXStringForTextMarkerRange" as CFString, range, &value) == .success {
            text = value as? String ?? ""
        }
    }
    return String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(1500))
}

func send(_ payload: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
    FileHandle.standardOutput.write(data + Data([0x0A]))
}

func handle(_ line: String) {
    guard let request = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any],
          let id = request["id"] else { return }
    do {
        let data: [String: Any]
        switch request["op"] as? String {
        case "ocr":
            guard let path = request["imagePath"] as? String else { throw HelperError(message: "Missing imagePath.") }
            data = try runOcr(path: path, cursorX: request["cursorX"] as? Double, cursorY: request["cursorY"] as? Double)
        case "selection":
            data = ["selectedText": selectedText()]
        case "ping":
            data = ["pong": true]
        case let op:
            throw HelperError(message: "Unsupported on macOS: \(op ?? "none")")
        }
        send(["id": id, "ok": true, "data": data])
    } catch {
        send(["id": id, "ok": false, "error": (error as? HelperError)?.message ?? error.localizedDescription])
    }
}

// The first Vision call loads its model (~1s), so spend that at launch and not on the first hotkey.
DispatchQueue.global(qos: .utility).async {
    let context = CGContext(data: nil, width: 64, height: 64, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    if let image = context?.makeImage() { _ = try? recognize(image) }
}

Thread.detachNewThread {
    while let line = readLine() { handle(line) }
    exit(0)
}

send(["ready": true, "hasOcr": true, "hasStt": false])
RunLoop.main.run() // NSWorkspace only tracks the frontmost app while the main run loop is running
