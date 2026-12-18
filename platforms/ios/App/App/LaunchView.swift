import UIKit
import Capacitor

/// The launch animation, drawn natively so it shows from the app's first frame
/// and keeps its pace while the wallet starts in the web view behind it. It is
/// the neuron's unlocking screen (satori-lite web/templates/login.html): the
/// same traced outline, the same timings. The mark is an enso brushed in one
/// stroke around a seated figure; one outline serves both parts, the circle
/// is what lies outside a radius, the figure what lies inside it. Seven rings,
/// each a little out of step, uncover the circle like the bristles of a brush.
///
/// It leaves when the page says its first screen is up (LaunchPlugin.ready),
/// and not before the brush, the figure and the light have shown. A tap skips
/// it. With Reduce Motion the mark stands still, lit.
final class LaunchView: UIView {
    /// Shortest time on screen: the brush, the figure and the first rise of light.
    private static let shortest: CFTimeInterval = 2.1
    /// Longest wait for the page, so a page that never says so cannot keep it up.
    private static let longest: CFTimeInterval = 6
    private static let fade: TimeInterval = 0.38

    private var started = false
    private var leaving = false
    private var pageReady = false
    private var startedAt: CFTimeInterval = 0
    private var whenGone: [() -> Void] = []
    private(set) var gone = false

    private let reduced = UIAccessibility.isReduceMotionEnabled
    private static let glow = UIColor(red: 90 / 255, green: 90 / 255, blue: 1, alpha: 1)

    override init(frame: CGRect) {
        super.init(frame: frame)
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(skip)))
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    // MARK: Leaving

    /// The page has drawn its first screen.
    func markPageReady() {
        pageReady = true
        leaveWhenDue()
    }

    /// Runs `done` once the view is gone (at once if it already is).
    func onGone(_ done: @escaping () -> Void) {
        if gone { done() } else { whenGone.append(done) }
    }

    @objc private func skip() { leave() }

    private func leaveWhenDue() {
        guard started, pageReady, !leaving else { return }
        let wait = max(0, (reduced ? 0.5 : Self.shortest) - (CACurrentMediaTime() - startedAt))
        DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self] in self?.leave() }
    }

    private func leave() {
        guard !leaving else { return }
        leaving = true
        UIView.animate(withDuration: Self.fade, delay: 0, options: [.curveEaseInOut, .beginFromCurrentState], animations: {
            self.alpha = 0
        }, completion: { _ in
            self.removeFromSuperview()
            self.gone = true
            self.whenGone.forEach { $0() }
            self.whenGone.removeAll()
        })
    }

    // MARK: Drawing

    override func layoutSubviews() {
        super.layoutSubviews()
        guard !started, bounds.width > 0, bounds.height > 0 else { return }
        started = true
        startedAt = CACurrentMediaTime()
        build()
        leaveWhenDue()
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.longest) { [weak self] in self?.leave() }
    }

    private func build() {
        let size = bounds.size
        // The background, also painted into the launch image (scripts/generate-ios-icons.mjs).
        let backdrop = CAGradientLayer()
        backdrop.type = .radial
        backdrop.frame = bounds
        backdrop.colors = [Self.rgb(0x171b30), Self.rgb(0x0d0d0d), Self.rgb(0x080808)]
        backdrop.locations = [0, 0.6, 1]
        backdrop.startPoint = CGPoint(x: 0.5, y: 0.44)
        backdrop.endPoint = CGPoint(x: 0.5 + 0.8, y: 0.44 + 0.62)
        layer.addSublayer(backdrop)

        let m = min(max(176, min(size.width, size.height) * 0.46), 260)
        let mark = CALayer()
        mark.bounds = CGRect(x: 0, y: 0, width: m, height: m)
        mark.position = CGPoint(x: size.width / 2, y: size.height * 0.47)
        layer.addSublayer(mark)

        // The light behind the sitter.
        let nimbus = CAGradientLayer()
        nimbus.type = .radial
        nimbus.bounds = CGRect(x: 0, y: 0, width: m * 0.92, height: m * 0.92)
        nimbus.position = CGPoint(x: m / 2, y: m * 0.44)
        nimbus.colors = [Self.rgb(0x909fff), Self.glow.withAlphaComponent(0.62).cgColor,
                         Self.glow.withAlphaComponent(0.2).cgColor, Self.glow.withAlphaComponent(0).cgColor]
        nimbus.locations = [0, 0.26, 0.58, 1]
        nimbus.startPoint = CGPoint(x: 0.5, y: 0.5)
        nimbus.endPoint = CGPoint(x: 1, y: 1)
        nimbus.opacity = 0.62
        mark.addSublayer(nimbus)

        // Rings let go from the circle, one each breath.
        var ripples: [CAShapeLayer] = []
        for _ in 0..<2 {
            let r = m * 0.444
            let ring = CAShapeLayer()
            ring.bounds = CGRect(x: 0, y: 0, width: r * 2, height: r * 2)
            ring.position = CGPoint(x: m / 2, y: m / 2)
            ring.path = UIBezierPath(ovalIn: ring.bounds).cgPath
            ring.fillColor = nil
            ring.strokeColor = Self.rgb(0x9caaff)
            ring.lineWidth = 1
            ring.opacity = 0
            mark.addSublayer(ring)
            ripples.append(ring)
        }

        // The mark, drawn in its own 1098 unit square scaled to the mark.
        let k = m / 1098
        var scale = CGAffineTransform(scaleX: k, y: k)
        let outline = Self.outline.copy(using: &scale) ?? Self.outline
        let ink = mark.bounds
        let enso = CALayer()
        enso.frame = ink
        enso.shadowColor = Self.glow.cgColor
        enso.shadowOpacity = 0.38
        enso.shadowRadius = m * 0.03
        enso.shadowOffset = .zero
        mark.addSublayer(enso)

        // The circle: the outline outside a radius, uncovered by the brush.
        let outside = CAShapeLayer()
        outside.frame = ink
        let outsidePath = UIBezierPath(rect: ink)
        outsidePath.append(UIBezierPath(arcCenter: CGPoint(x: 548.5 * k, y: 548.5 * k), radius: 386 * k, startAngle: 0, endAngle: .pi * 2, clockwise: true))
        outside.path = outsidePath.cgPath
        outside.fillRule = .evenOdd
        let circleClip = CALayer()
        circleClip.frame = ink
        circleClip.mask = outside
        enso.addSublayer(circleClip)

        let brush = CALayer()
        brush.frame = ink
        let brushed = CALayer()
        brushed.frame = ink
        brushed.mask = brush
        circleClip.addSublayer(brushed)
        brushed.addSublayer(Self.inkLayer(ink, outline))

        // Each bristle: radius, delay (s), duration (s). The stroke starts at
        // the lower right and runs clockwise.
        let bristles: [(CGFloat, Double, Double)] = [
            (381.5, 0.0, 1.3), (400.5, 0.03, 1.33), (419.5, 0.012, 1.31), (438.5, 0.055, 1.36),
            (457.5, 0.03, 1.33), (476.5, 0.075, 1.39), (495.5, 0.05, 1.35),
        ]
        let start = 38 * CGFloat.pi / 180
        var bristleLayers: [(CAShapeLayer, Double, Double)] = []
        for (r, delay, duration) in bristles {
            let b = CAShapeLayer()
            b.frame = ink
            b.path = UIBezierPath(arcCenter: CGPoint(x: 548.5 * k, y: 548.5 * k), radius: r * k,
                                  startAngle: start, endAngle: start + .pi * 2, clockwise: true).cgPath
            b.fillColor = nil
            b.strokeColor = UIColor.white.cgColor
            b.lineWidth = 27 * k
            brush.addSublayer(b)
            bristleLayers.append((b, delay, duration))
        }
        // The ink settles: once brushed, the whole circle is solid.
        let settle = CALayer()
        settle.frame = ink
        settle.backgroundColor = UIColor.white.cgColor
        brush.addSublayer(settle)

        // The figure: the outline inside a radius.
        let inside = CAShapeLayer()
        inside.frame = ink
        inside.path = UIBezierPath(arcCenter: CGPoint(x: 548.5 * k, y: 548.5 * k), radius: 392 * k, startAngle: 0, endAngle: .pi * 2, clockwise: true).cgPath
        let figure = CALayer()
        figure.anchorPoint = CGPoint(x: 0.5, y: 0.56)
        figure.frame = ink
        figure.mask = inside
        figure.addSublayer(Self.inkLayer(ink, outline))
        enso.addSublayer(figure)

        if reduced { return }

        // The timings of login.html, from the moment the view is first drawn.
        let t0 = CACurrentMediaTime()
        for (b, delay, duration) in bristleLayers {
            b.add(Self.anim("strokeEnd", from: 0, to: 1, at: t0 + 0.12 + delay, for: duration, curve: (0.5, 0, 0.14, 1)), forKey: "brush")
        }
        settle.add(Self.anim("opacity", from: 0, to: 1, at: t0 + 1.5, for: 0.35, curve: (0, 0, 0.58, 1)), forKey: "settle")
        let arrive: (Float, Float, Float, Float) = (0.2, 0.7, 0.2, 1)
        figure.add(Self.anim("opacity", from: 0, to: 1, at: t0 + 0.85, for: 0.85, curve: arrive), forKey: "arrive")
        figure.add(Self.anim("transform.scale", from: 0.965, to: 1, at: t0 + 0.85, for: 0.85, curve: arrive), forKey: "arrive-scale")
        nimbus.add(Self.anim("opacity", from: 0, to: 0.62, at: t0 + 1.05, for: 1.1, curve: (0, 0, 0.58, 1)), forKey: "rise")
        nimbus.add(Self.anim("transform.scale", from: 0.7, to: 1, at: t0 + 1.05, for: 1.1, curve: (0, 0, 0.58, 1)), forKey: "rise-scale")
        let breathe = CAAnimationGroup()
        let breatheOpacity = CABasicAnimation(keyPath: "opacity")
        breatheOpacity.fromValue = 0.62
        breatheOpacity.toValue = 0.95
        let breatheScale = CABasicAnimation(keyPath: "transform.scale")
        breatheScale.fromValue = 1
        breatheScale.toValue = 1.12
        breathe.animations = [breatheOpacity, breatheScale]
        breathe.duration = 2.6
        breathe.autoreverses = true
        breathe.repeatCount = .infinity
        breathe.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        breathe.beginTime = t0 + 2.15
        nimbus.add(breathe, forKey: "breathe")
        for (i, ring) in ripples.enumerated() {
            let out = CAMediaTimingFunction(controlPoints: 0.2, 0.6, 0.3, 1)
            let fade = CAKeyframeAnimation(keyPath: "opacity")
            fade.values = [0, 0.55, 0, 0]
            fade.keyTimes = [0, 0.12, 0.7, 1]
            fade.timingFunctions = [out, out, out]
            let grow = CAKeyframeAnimation(keyPath: "transform.scale")
            grow.values = [1, 1.5, 1.5]
            grow.keyTimes = [0, 0.7, 1]
            grow.timingFunctions = [out, out]
            let group = CAAnimationGroup()
            group.animations = [fade, grow]
            group.duration = 5.2
            group.repeatCount = .infinity
            group.beginTime = t0 + (i == 0 ? 1.5 : 4.1)
            ring.add(group, forKey: "ripple")
        }
    }

    /// The ink of the mark: the outline, filled white to a pale indigo.
    private static func inkLayer(_ frame: CGRect, _ outline: CGPath) -> CALayer {
        let shape = CAShapeLayer()
        shape.frame = frame
        shape.path = outline
        let ink = CAGradientLayer()
        ink.frame = frame
        ink.colors = [UIColor.white.cgColor, rgb(0xd8daff)]
        ink.locations = [0.1, 1]
        ink.startPoint = CGPoint(x: 0.5, y: 0)
        ink.endPoint = CGPoint(x: 0.5, y: 1)
        ink.mask = shape
        return ink
    }

    /// Holds `from` until `at`, then runs to `to`, which the layer keeps.
    private static func anim(_ key: String, from: Double, to: Double, at: CFTimeInterval, for duration: Double,
                             curve: (Float, Float, Float, Float)) -> CABasicAnimation {
        let a = CABasicAnimation(keyPath: key)
        a.fromValue = from
        a.toValue = to
        a.beginTime = at
        a.duration = duration
        a.fillMode = .both
        a.isRemovedOnCompletion = false
        a.timingFunction = CAMediaTimingFunction(controlPoints: curve.0, curve.1, curve.2, curve.3)
        return a
    }

    private static func rgb(_ hex: UInt32) -> CGColor {
        UIColor(red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
                blue: CGFloat(hex & 0xff) / 255, alpha: 1).cgColor
    }

    /// The traced outline of the Satori mark, in a 1098 unit square
    /// (login.html's `ensoOutline`, unchanged).
    private static let outline: CGPath = {
        let path = CGMutablePath()
        let points = outlinePoints.split(whereSeparator: { $0 == " " || $0 == "\n" }).compactMap { pair -> CGPoint? in
            let xy = pair.split(separator: ",")
            guard xy.count == 2, let x = Double(xy[0]), let y = Double(xy[1]) else { return nil }
            return CGPoint(x: x, y: y)
        }
        path.addLines(between: points)
        path.closeSubpath()
        return path
    }()

    private static let outlinePoints = """
        541.5,62.5 572.5,63.0 590.5,64.2 609.5,66.2 623.5,68.2 650.5,73.2 679.5,80.3 702.5,87.3
        729.5,97.2 748.5,105.3 780.5,121.2 801.5,133.2 824.5,148.2 845.5,163.4 867.5,181.3 886.3,198.5
        906.9,219.5 922.7,237.5 940.7,260.5 956.0,282.5 970.8,306.5 983.7,330.5 994.9,354.5 1004.9,379.5
        1014.6,408.5 1021.9,435.5 1026.8,458.5 1030.8,482.5 1033.8,509.5 1035.2,536.5 1034.8,574.5
        1032.8,599.5 1029.8,622.5 1023.8,654.5 1015.8,685.5 1010.9,701.5 1004.9,718.5 996.9,738.5
        990.7,752.5 981.9,770.5 972.8,787.5 963.7,802.5 961.4,804.5 958.5,805.9 952.5,806.1 949.5,805.0
        946.5,802.5 943.3,797.5 942.1,793.5 941.8,786.5 942.2,782.5 944.2,772.5 949.2,758.5 954.2,747.5
        959.8,736.5 965.8,722.5 973.8,700.5 978.8,683.5 983.8,663.5 986.8,648.5 989.8,630.5 992.8,606.5
        995.8,564.5 995.5,530.5 994.9,525.5 994.1,523.5 995.5,522.5 994.2,516.5 994.5,511.5 994.0,504.5
        989.8,469.5 981.8,434.5 975.9,416.5 969.1,401.5 964.9,395.5 962.5,393.7 961.3,394.5 959.8,396.5
        967.8,426.5 969.6,439.5 972.8,456.5 974.2,470.5 975.8,480.5 979.0,524.5 979.5,551.5 978.8,577.5
        976.8,602.5 974.8,617.5 970.8,636.5 966.7,649.5 963.8,656.5 961.0,661.5 958.8,664.5 955.5,667.9
        953.5,669.0 950.5,669.2 947.5,667.9 946.4,666.5 945.8,664.5 946.2,658.5 950.9,643.5 952.8,635.5
        955.7,620.5 957.8,605.5 959.8,581.5 960.2,541.5 958.8,506.5 957.2,494.5 955.8,478.5 951.8,452.5
        944.8,422.5 931.8,388.5 923.9,370.5 908.8,340.5 894.8,316.5 880.9,295.5 866.7,276.5 849.9,257.5
        835.5,244.1 822.5,234.2 813.5,229.0 811.5,228.7 809.7,229.5 808.1,231.5 808.1,233.5 809.7,235.5
        825.5,250.1 845.1,269.5 856.7,282.5 863.7,291.5 871.8,303.5 873.0,306.5 872.9,308.5 870.9,311.5
        868.5,312.7 866.5,312.8 863.5,311.1 841.7,285.5 832.3,275.5 813.5,257.1 793.5,240.1 777.5,228.2
        753.5,212.2 726.5,197.2 697.5,183.3 682.5,177.1 666.5,171.3 650.5,166.3 638.5,163.1 610.5,157.3
        597.5,155.2 580.5,153.2 548.5,151.5 541.5,151.8 536.5,151.5 532.5,152.0 522.5,152.2 493.5,155.2
        462.5,160.2 437.5,166.2 423.5,170.4 409.5,175.3 383.5,186.1 354.5,201.2 333.5,214.1 321.5,222.2
        306.5,233.2 285.5,250.4 274.5,260.3 262.1,272.5 243.1,293.5 225.2,316.5 209.2,340.5 195.2,365.5
        184.1,389.5 173.2,418.5 170.1,428.5 165.1,447.5 160.2,471.5 156.2,502.5 155.0,524.5 155.0,547.5
        156.2,567.5 160.2,600.5 170.2,644.5 175.4,660.5 183.3,682.5 192.2,703.5 202.1,723.5 209.2,736.5
        218.2,751.5 226.0,763.5 235.2,776.5 248.3,793.5 262.1,809.5 272.5,820.4 273.5,821.0 277.9,815.5
        283.5,810.2 290.5,805.2 294.5,803.1 301.5,800.2 309.5,798.2 320.5,797.5 345.5,800.8 351.5,801.0
        352.5,801.5 356.3,808.5 361.2,815.5 367.5,822.7 375.9,829.5 384.5,834.8 391.5,837.8 397.5,839.8
        406.5,841.8 414.5,842.8 426.5,843.0 437.5,841.8 441.5,840.5 426.5,836.9 414.5,832.9 404.5,828.5
        394.5,823.0 388.5,818.8 379.3,810.5 373.3,802.5 369.2,793.5 369.2,756.5 370.2,713.5 372.2,666.5
        373.2,651.5 375.0,633.5 376.2,626.5 378.2,619.5 382.1,610.5 388.5,600.5 391.9,596.5 397.5,591.2
        404.5,586.3 415.5,581.2 425.5,578.1 434.5,576.2 460.5,571.8 475.5,567.7 482.5,564.8 487.5,561.9
        491.5,558.3 496.8,551.5 501.9,541.5 504.8,532.5 504.8,525.5 502.6,515.5 501.3,515.5 496.9,533.5
        494.9,538.5 493.5,540.0 491.5,540.8 489.5,540.0 488.1,538.5 487.8,514.5 485.8,501.5 479.8,484.5
        467.2,455.5 466.2,452.5 465.2,446.5 465.1,441.5 466.9,438.5 469.5,437.2 471.5,437.2 475.5,438.9
        477.5,438.9 477.8,438.5 477.5,418.5 478.2,409.5 479.3,405.5 483.3,397.5 488.2,390.5 496.1,381.5
        514.9,362.5 520.8,354.5 522.8,349.5 523.2,335.5 524.1,330.5 526.3,324.5 528.2,321.5 532.5,317.1
        539.5,313.3 545.5,312.0 552.5,312.0 558.5,313.3 562.5,315.2 566.5,318.1 571.0,323.5 573.8,330.5
        574.8,336.5 575.1,349.5 577.1,354.5 584.0,363.5 604.7,384.5 609.8,390.5 615.8,399.5 617.7,403.5
        619.5,408.5 619.9,411.5 620.2,438.5 621.5,439.0 625.5,437.4 628.5,437.2 631.0,438.5 632.8,441.5
        632.8,445.5 631.7,452.5 630.7,455.5 618.1,484.5 612.1,501.5 610.2,513.5 609.8,538.5 608.5,540.0
        606.5,540.8 604.5,540.1 603.0,538.5 601.1,533.5 597.6,518.5 596.5,515.5 595.5,515.0 595.3,515.5
        593.2,524.5 593.2,532.5 594.1,536.5 598.3,546.5 603.2,554.5 605.5,557.3 610.5,561.9 617.5,565.8
        622.5,567.8 632.5,570.8 642.5,572.8 663.5,576.2 676.5,579.2 689.5,584.2 696.5,588.2 705.1,595.5
        708.7,599.5 713.0,605.5 717.8,614.5 721.7,626.5 722.8,632.5 724.8,652.5 726.8,688.5 728.8,762.5
        728.6,793.5 725.8,800.5 721.9,806.5 717.7,811.5 709.5,818.8 703.5,822.9 692.5,828.9 683.5,832.8
        671.5,836.9 656.5,840.5 660.5,841.8 668.5,842.8 680.5,843.0 691.5,841.8 703.5,838.9 715.5,833.7
        721.5,830.0 728.3,824.5 736.7,815.5 742.8,806.5 745.5,801.3 752.5,800.8 769.5,798.2 777.5,797.5
        788.5,798.3 793.5,799.4 801.5,802.2 810.5,807.2 819.1,814.5 822.6,818.5 826.8,824.5 828.8,830.5
        829.8,836.5 833.0,869.5 833.5,870.0 839.5,866.2 845.5,863.1 854.5,860.1 861.5,859.0 868.5,859.0
        875.5,860.2 882.5,863.2 885.5,865.1 889.8,869.5 892.0,873.5 893.0,876.5 893.5,881.5 892.8,886.5
        889.9,893.5 885.7,899.5 881.5,903.9 870.5,913.9 857.5,924.9 842.5,936.8 824.5,949.8 812.5,957.8
        786.5,973.8 759.5,987.9 726.5,1001.7 701.5,1010.7 677.5,1017.9 644.5,1025.8 614.5,1030.8
        587.5,1033.8 572.5,1034.8 558.5,1035.2 524.5,1034.8 498.5,1032.8 482.5,1030.8 463.5,1027.8
        430.5,1020.7 402.5,1012.8 371.5,1001.8 345.5,990.7 321.5,978.8 293.5,962.8 266.5,944.8
        246.5,929.8 236.5,921.7 220.5,907.7 202.5,890.3 183.1,869.5 164.2,846.5 145.4,820.5 130.2,796.5
        118.0,774.5 103.1,743.5 96.1,726.5 89.1,707.5 81.3,682.5 74.2,654.5 68.2,622.5 65.2,599.5
        63.0,570.5 62.5,545.5 63.2,522.5 64.2,507.5 68.2,474.5 73.2,446.5 79.2,421.5 87.3,395.5
        97.2,368.5 108.1,343.5 121.2,317.5 138.2,288.5 158.1,259.5 176.1,236.5 190.1,220.5 197.5,212.7
        220.5,190.1 243.5,170.3 267.5,152.1 294.5,134.2 313.5,123.2 338.5,110.3 368.5,97.2 398.5,86.4
        426.5,78.2 452.5,72.2 481.5,67.2 507.5,64.2 521.5,63.2
        """
}

/// The page's side of the launch animation: it says when its first screen is
/// up, and waits for the animation to be gone before asking for Face ID.
@objc(LaunchPlugin)
public class LaunchPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LaunchPlugin"
    public let jsName = "Launch"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "ready", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "settled", returnType: CAPPluginReturnPromise)
    ]

    weak var launchView: LaunchView?

    @objc func ready(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.launchView?.markPageReady()
            call.resolve()
        }
    }

    @objc func settled(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let view = self.launchView else { return call.resolve() }
            view.onGone { call.resolve() }
        }
    }
}
