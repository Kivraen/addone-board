import ExpoModulesCore
import MetalKit
import UIKit
import CoreMotion

public final class AddOneBoardModule: Module {
    public func definition() -> ModuleDefinition {
        Name("AddOneBoard")
        Function("measureHomeText") { (lines: [String], size: Double, spacing: Double, title: Bool) -> [Double] in
            let font = UIFont.systemFont(ofSize: CGFloat(size), weight: title ? .semibold : .regular)
            let attributes: [NSAttributedString.Key: Any] = [.font: font, .kern: spacing]
            return lines.map { Double(($0 as NSString).size(withAttributes: attributes).width) }
        }
        View(AddOneBoardView.self) {
            Events("onUnavailable")
            Prop("frameData") { (view: AddOneBoardView, data: [Int]) in view.apply(data) }
            Prop("picture") { (view: AddOneBoardView, lights: [Int]) in view.show(lights) }
            Prop("focused") { (view: AddOneBoardView, enabled: Bool) in
                view.screenActive = enabled
                view.refresh()
            }
            Prop("tilt") { (view: AddOneBoardView, enabled: Bool) in
                view.tilt = enabled
                view.refresh()
            }
            Prop("fadesSides") { (view: AddOneBoardView, enabled: Bool) in
                view.fadesSides = enabled
                view.fadeSides()
            }
            Prop("caseColor") { (view: AddOneBoardView, hex: String?) in
                view.caseColor = hex.flatMap(rgb)
                view.canvas.setNeedsDisplay()
            }
        }
    }
}

/// "#RRGGBB" as three shares of full light.
private func rgb(_ hex: String) -> SIMD3<Float>? {
    guard hex.count == 7, hex.hasPrefix("#"), let value = UInt32(hex.dropFirst(), radix: 16) else { return nil }
    return SIMD3(Float(value >> 16 & 255), Float(value >> 8 & 255), Float(value & 255)) / 255
}

final class AddOneBoardView: ExpoView, MTKViewDelegate {
    let onUnavailable = EventDispatcher()
    let canvas = MTKView(frame: .zero, device: MTLCreateSystemDefaultDevice())
    var screenActive = false
    var tilt = true
    /// Several boards on Home slide past each other: the room around each ends softly, never in a line.
    var fadesSides = false
    /// What the case was printed in; nil is speckled white.
    var caseColor: SIMD3<Float>?
    private var renderer: BoardRenderer?
    private var words = [UInt32]()
    /// 168 colors in place of the days, and whether they are used.
    private var picture = AddOneBoardView.noPicture
    private static let noPicture = [UInt32](repeating: 0, count: 169)
    private var sensors: CMMotionManager?
    private var reference: CMAttitude?
    private var calibration = BoardCalibration()
    // Beside the case there is only about this share of the width.
    private let sideFade: NSNumber = 0.045
    private var link: CADisplayLink?
    private var pose = SIMD2<Float>.zero
    private var target = SIMD2<Float>.zero
    private var previous: CFTimeInterval = 0
    private var checkStart: CFTimeInterval?
    private var moving: Bool {
        screenActive && window?.windowScene?.activationState == .foregroundActive &&
        !UIAccessibility.isReduceMotionEnabled && renderer != nil
    }

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        canvas.isPaused = true
        canvas.enableSetNeedsDisplay = true
        canvas.isUserInteractionEnabled = false
        canvas.depthStencilPixelFormat = .depth32Float
        canvas.sampleCount = canvas.device?.supportsTextureSampleCount(2) == true ? 2 : 1
        canvas.clearColor = MTLClearColorMake(0.04,0.043,0.05,1)
        addSubview(canvas)
        if let device = canvas.device { renderer = try? BoardRenderer(device: device,view: canvas) }
        canvas.delegate = self
        let fade = CAGradientLayer()
        fade.colors = [UIColor.clear.cgColor,UIColor.black.cgColor,UIColor.black.cgColor,UIColor.clear.cgColor]
        fade.locations = [0,0.225,0.86,1]
        canvas.layer.mask = fade
        NotificationCenter.default.addObserver(self, selector: #selector(refresh),
            name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        canvas.frame = bounds
        canvas.layer.mask?.frame = bounds
        fadeSides()
    }

    // The room around the board ends at the screen's sides. Where the page is narrower than the
    // screen (iPhone Duo), and between boards that slide, it fades out instead. The canvas already has the mask for top and bottom.
    fileprivate func fadeSides() {
        let insets = window?.safeAreaInsets ?? .zero
        let hasSpareWidth = insets.left + insets.right > 0 || (window?.bounds.width ?? 0) > 520
        guard fadesSides || hasSpareWidth, bounds.width > 0 else {
            layer.mask = nil
            return
        }
        let fade = layer.mask as? CAGradientLayer ?? CAGradientLayer()
        fade.startPoint = CGPoint(x: 0, y: 0.5)
        fade.endPoint = CGPoint(x: 1, y: 0.5)
        fade.colors = [UIColor.clear.cgColor,UIColor.black.cgColor,UIColor.black.cgColor,UIColor.clear.cgColor]
        fade.locations = [0,sideFade,NSNumber(value: 1 - sideFade.doubleValue),1]
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        fade.frame = bounds
        CATransaction.commit()
        layer.mask = fade
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        fadeSides()
        let center = NotificationCenter.default
        center.removeObserver(self, name: UIScene.didActivateNotification, object: nil)
        center.removeObserver(self, name: UIScene.willDeactivateNotification, object: nil)
        if let scene = window?.windowScene {
            center.addObserver(self, selector: #selector(refresh), name: UIScene.didActivateNotification, object: scene)
            center.addObserver(self, selector: #selector(stop), name: UIScene.willDeactivateNotification, object: scene)
        }
        refresh()
    }

    func apply(_ data: [Int]) {
        guard renderer != nil, data.count == 25 else { onUnavailable([:]); return }
        let next = data.map { UInt32(clamping: $0) }
        guard next != words else { return }
        let today = Int(next[24])
        if moving, words.count == 25, words[24] == next[24], today < 147 {
            let bit = UInt32(1) << (today % 7)
            if words[today / 7] & bit == 0 && next[today / 7] & bit != 0 {
                checkStart = CACurrentMediaTime()
                wake()
            }
        }
        words = next
        canvas.setNeedsDisplay()
    }

    /// A celebration or art on the board's own lights, so that it tilts along. Empty: the days.
    func show(_ lights: [Int]) {
        let next = lights.count == 168 ? lights.map { UInt32(clamping: $0) } + [1] : Self.noPicture
        guard next != picture else { return }
        picture = next
        canvas.setNeedsDisplay()
    }

    @objc func refresh() {
        guard moving && tilt else { stop(); return }
        guard sensors?.isDeviceMotionActive != true else { return }
        stop()
        let manager = CMMotionManager()
        guard manager.isDeviceMotionAvailable else { return }
        sensors = manager
        manager.deviceMotionUpdateInterval = 1.0/60
        manager.startDeviceMotionUpdates(using: .xArbitraryZVertical, to: .main) { [weak self, weak manager] data,_ in
            guard let self, let manager, self.sensors === manager, let data else { return }
            let rate = data.rotationRate
            let speedSquared = rate.x * rate.x + rate.y * rate.y + rate.z * rate.z
            guard let reference = self.reference else {
                guard self.calibration.ready(normalZ: nil, speedSquared: speedSquared, time: data.timestamp) else { return }
                self.reference = data.attitude.copy() as? CMAttitude
                return
            }
            // Keep the original attitude intact for recalibration after picking up the phone.
            guard let relative = data.attitude.copy() as? CMAttitude else { return }
            relative.multiply(byInverseOf: reference)
            let rotation = relative.rotationMatrix
            if self.calibration.ready(normalZ: rotation.m33, speedSquared: speedSquared, time: data.timestamp) {
                self.reference = data.attitude.copy() as? CMAttitude
                self.updateTarget(.zero)
                return
            }
            self.updateTarget(SIMD2(Float(rotation.m13), -Float(rotation.m23)))
        }
    }

    private func updateTarget(_ normal: SIMD2<Float>) {
        var input = normal
        switch window?.windowScene?.interfaceOrientation {
        case .landscapeLeft: input = SIMD2(input.y,-input.x)
        case .landscapeRight: input = SIMD2(-input.y,input.x)
        default: break
        }
        let magnitude = simd_length(input)
        let next = magnitude < 0.006 ? SIMD2<Float>.zero : input * (tanh((magnitude-0.006)*7)/magnitude)
        if simd_distance(next, target) > 0.004 {
            target = next
            wake()
        }
    }

    @objc private func stop() {
        sensors?.stopDeviceMotionUpdates()
        sensors = nil
        reference = nil
        calibration = BoardCalibration()
        link?.invalidate()
        link = nil
        target = .zero
        pose = .zero
        checkStart = nil
        canvas.setNeedsDisplay()
    }

    private func wake() {
        guard link == nil else { return }
        let driver = CADisplayLink(target:self,selector:#selector(step))
        driver.preferredFrameRateRange = CAFrameRateRange(minimum:30,maximum:60,preferred:60)
        driver.add(to:.main,forMode:.common)
        previous = CACurrentMediaTime()
        link = driver
    }

    @objc private func step() {
        let time = CACurrentMediaTime()
        let dt = min(0.08,max(0,time-previous))
        previous = time
        pose += (target-pose)*Float(1-exp(-dt/0.085))
        if let start = checkStart, time-start > 0.48 { checkStart = nil }
        if simd_distance(pose,target)<0.001 && checkStart == nil {
            pose = target
            link?.invalidate()
            link = nil
        }
        canvas.setNeedsDisplay()
    }

    func mtkView(_ view: MTKView,drawableSizeWillChange size: CGSize) { view.setNeedsDisplay() }
    func draw(in view: MTKView) {
        guard words.count == 25 else { return }
        let elapsed = checkStart.map { CACurrentMediaTime()-$0 } ?? 1
        let pulse = elapsed < 0.48 ? Float(sin(Double.pi*elapsed/0.48)) : 0
        renderer?.draw(pose:pose,brightness:1,pulse:pulse,weeks:words,picture:picture,caseColor:caseColor)
    }
}

// Wait for the phone to settle on entry. Rebase only outside the useful
// camera range so holding a normal tilt never pulls the board back to center.
struct BoardCalibration {
    private var firstSample: TimeInterval?
    private var steadySince: TimeInterval?

    mutating func ready(normalZ: Double?, speedSquared: Double, time: TimeInterval) -> Bool {
        if firstSample == nil { firstSample = time }
        let starting = normalZ == nil
        let timeout = starting && time - (firstSample ?? time) >= 1.2
        if !timeout {
            guard speedSquared < 0.12 * 0.12,
                  starting || (normalZ ?? 1) < cos(14 * Double.pi / 180) else {
                steadySince = nil
                return false
            }
            guard let start = steadySince else { steadySince = time; return false }
            guard time - start >= (starting ? 0.20 : 0.45) else { return false }
        }
        self = BoardCalibration()
        return true
    }
}
