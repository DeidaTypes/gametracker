import UIKit
import WebKit
import Capacitor

/// Bridges the native launch screen to the web content with no frame in
/// between that differs from it.
///
/// `CAPBridgeViewController` makes the WKWebView its own `view`. On a cold
/// start the first frame the app draws is that view: LaunchBackground navy
/// with a transparent web page and no mascot (index.html's splash image has
/// not decoded yet), and iOS cross-fades the launch screen into it. So a
/// native cover, identical to LaunchScreen.storyboard, sits on top of the web
/// view from its first frame. index.html's #boot-splash is the same picture
/// in web content; once it has painted, it posts "bootCover" and the cover
/// is removed at once. Nothing on screen changes at that moment.
///
/// The launch screen is in the saved theme, not always navy: the web app posts
/// its theme to "cpTheme" on every launch and change, this saves it, and
/// LaunchScreenCache repaints iOS's cached launch images in that base color.
/// The cover, root view, web view, and scroll view use the same saved base, so
/// the first frame the app draws equals the repainted launch image. Setting
/// them also keeps anything behind the web content from flashing white.
class ViewController: CAPBridgeViewController {
    private static let coverHandlerName = "bootCover"
    private static let themeHandlerName = "cpTheme"
    private static let swipeHandlerName = "cpSwipeBack"
    private static let keyboardRideHandlerName = "cpKeyboardRide"
    /// If the page never reports in (offline, a hung load), the cover goes anyway.
    private static let coverFailsafe: TimeInterval = 5

    /// The saved theme's base, or LaunchBackground (navy) before one is saved.
    /// Fixed for this launch: the cover must equal the launch image iOS showed.
    private let launchBackgroundColor: UIColor = {
        if let base = LaunchScreenCache.savedBase, let color = LaunchScreenCache.color(fromBase: base) {
            return color
        }
        return UIColor(named: "LaunchBackground")
            ?? UIColor(red: 0x0A / 255.0, green: 0x0F / 255.0, blue: 0x1F / 255.0, alpha: 1.0)
    }()

    private var launchCover: UIView?
    private var coverHandlerRegistered = false
    private var themeHandlerRegistered = false
    private var swipeHandlerRegistered = false
    private var keyboardRideHandlerRegistered = false
    private var keyboardRide: KeyboardRide?

    /// Latest { enabled } from the page. Default false: no swipe until the page says so.
    fileprivate var swipeBackEnabled = false
    private var swipeSession: SwipeBackSession?
    private var edgePan: UIScreenEdgePanGestureRecognizer?

    override func viewDidLoad() {
        // Reading `view` builds the web view (CAPBridgeViewController.loadView).
        view.backgroundColor = launchBackgroundColor

        // First frame status bar text from the saved theme (dark text on the
        // light themes). The StatusBar plugin sets the same value once the app
        // runs, through the same property, so the two never fight.
        if let id = LaunchScreenCache.savedThemeId {
            setStatusBarStyle(LaunchScreenCache.lightThemeIds.contains(id) ? .darkContent : .lightContent)
        }

        // Registered before super.viewDidLoad() starts the page load, so the
        // page can never run its script ahead of a handler.
        registerCoverHandler()
        registerThemeHandler()
        registerSwipeBackHandler()
        registerKeyboardRideHandler()

        super.viewDidLoad()

        webView?.isOpaque = false
        webView?.backgroundColor = launchBackgroundColor
        webView?.scrollView.backgroundColor = launchBackgroundColor

        installLaunchCover()
        installSwipeBackRecognizer()
    }

    /// A view that looks exactly like LaunchScreen.storyboard: the launch base
    /// over the full view, LaunchLogo 51x84 aspect fit with its center 24 pt
    /// above the view's center, and the wordmark 159x32 aspect fit with its
    /// center 50 pt below (the storyboard centers on the view, not the safe
    /// area). Light themes use the dark-ink wordmark.
    private func installLaunchCover() {
        guard launchCover == nil else { return }

        let cover = UIView()
        cover.translatesAutoresizingMaskIntoConstraints = false
        cover.backgroundColor = launchBackgroundColor
        cover.isUserInteractionEnabled = true

        let logo = UIImageView(image: UIImage(named: "LaunchLogo"))
        logo.translatesAutoresizingMaskIntoConstraints = false
        logo.contentMode = .scaleAspectFit
        logo.clipsToBounds = true
        logo.isUserInteractionEnabled = false
        cover.addSubview(logo)

        let lightTheme = LaunchScreenCache.lightThemeIds.contains(LaunchScreenCache.savedThemeId ?? "")
        let wordmark = UIImageView(image: UIImage(named: lightTheme ? "LaunchWordmarkLight" : "LaunchWordmark"))
        wordmark.translatesAutoresizingMaskIntoConstraints = false
        wordmark.contentMode = .scaleAspectFit
        wordmark.clipsToBounds = true
        wordmark.isUserInteractionEnabled = false
        cover.addSubview(wordmark)

        view.addSubview(cover)
        NSLayoutConstraint.activate([
            cover.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            cover.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            cover.topAnchor.constraint(equalTo: view.topAnchor),
            cover.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            logo.widthAnchor.constraint(equalToConstant: 51),
            logo.heightAnchor.constraint(equalToConstant: 84),
            logo.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
            logo.centerYAnchor.constraint(equalTo: cover.centerYAnchor, constant: -24),
            wordmark.widthAnchor.constraint(equalToConstant: 159),
            wordmark.heightAnchor.constraint(equalToConstant: 32),
            wordmark.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
            wordmark.centerYAnchor.constraint(equalTo: cover.centerYAnchor, constant: 50),
        ])
        launchCover = cover

        DispatchQueue.main.asyncAfter(deadline: .now() + Self.coverFailsafe) { [weak self] in
            self?.removeLaunchCover()
        }
    }

    private func registerCoverHandler() {
        guard !coverHandlerRegistered, let controller = webView?.configuration.userContentController else { return }
        controller.add(BootCoverMessageProxy(owner: self), name: Self.coverHandlerName)
        coverHandlerRegistered = true
    }

    private func unregisterCoverHandler() {
        guard coverHandlerRegistered else { return }
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: Self.coverHandlerName)
        coverHandlerRegistered = false
    }

    private func registerThemeHandler() {
        guard !themeHandlerRegistered, let controller = webView?.configuration.userContentController else { return }
        controller.add(ThemeMessageProxy(owner: self), name: Self.themeHandlerName)
        themeHandlerRegistered = true
    }

    /// The web app's theme, posted on every launch and every change. Only a
    /// known id with a #RRGGBB base is accepted; anything else is ignored.
    fileprivate func receiveTheme(_ body: Any) {
        guard let message = body as? [String: Any],
              let id = message["id"] as? String, LaunchScreenCache.knownThemeIds.contains(id),
              let base = LaunchScreenCache.normalizedBase(message["base"]),
              let color = LaunchScreenCache.color(fromBase: base)
        else { return }

        UserDefaults.standard.set(id, forKey: LaunchScreenCache.themeIdKey)
        UserDefaults.standard.set(base, forKey: LaunchScreenCache.themeBaseKey)

        // Behind the web content (the scroll bounce area) follows the theme.
        // The launch cover is left alone: it holds the picture iOS showed.
        view.backgroundColor = color
        webView?.backgroundColor = color
        webView?.scrollView.backgroundColor = color

        // Repaint the cached launch images. Files already in this base are skipped.
        LaunchScreenCache.repaint(base: base)
    }

    /// No animation: the web splash under the cover is identical to it.
    fileprivate func removeLaunchCover() {
        guard Thread.isMainThread else {
            DispatchQueue.main.async { [weak self] in self?.removeLaunchCover() }
            return
        }
        launchCover?.removeFromSuperview()
        launchCover = nil
        unregisterCoverHandler()
    }

    // MARK: - Keyboard ride

    private func registerKeyboardRideHandler() {
        guard !keyboardRideHandlerRegistered, let web = webView else { return }
        let ride = KeyboardRide(web: web)
        keyboardRide = ride
        web.configuration.userContentController.add(KeyboardRideMessageProxy(ride: ride), name: Self.keyboardRideHandlerName)
        keyboardRideHandlerRegistered = true
    }

    // MARK: - Swipe back

    // The finger path of "swipe back from the left edge". The web view caps
    // finger-driven motion at 60 updates per second; this does not. Native owns
    // the gesture, the moving picture, the dim, the parallax and the finish
    // animation. The page owns what is under the picture, and navigation: it
    // gets window.__cpNativeBack('begin' | 'commit' | 'cancel') and posts
    // { enabled }, { ready } and { restored } to "cpSwipeBack".

    /// Same numbers the web reveal used: the screen underneath sits 30% of the
    /// width to the left at rest and is dimmed 12%.
    private static let swipeParallax: CGFloat = 0.3
    private static let swipeDim: CGFloat = 0.12
    private static let swipeCommitProgress: CGFloat = 0.35
    private static let swipeCommitVelocity: CGFloat = 500
    private static let swipeFinishDuration: TimeInterval = 0.35
    /// Longest the cover waits for the page's { ready } before lifting anyway.
    private static let swipeCoverFailsafe: TimeInterval = 0.15
    /// Longest a cancelled swipe waits for the page's { restored }.
    private static let swipeRestoreFailsafe: TimeInterval = 0.2

    private func registerSwipeBackHandler() {
        guard !swipeHandlerRegistered, let controller = webView?.configuration.userContentController else { return }
        controller.add(SwipeBackMessageProxy(owner: self), name: Self.swipeHandlerName)
        swipeHandlerRegistered = true
    }

    private func installSwipeBackRecognizer() {
        guard edgePan == nil, let web = webView else { return }
        let pan = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(handleSwipeBack(_:)))
        pan.edges = .left
        pan.delegate = self
        view.addGestureRecognizer(pan)
        // A vertical scroll that starts near the left edge waits for the edge
        // pan to fail (it fails at once when the swipe is not allowed).
        web.scrollView.panGestureRecognizer.require(toFail: pan)
        edgePan = pan
    }

    fileprivate func receiveSwipeBack(_ body: Any) {
        guard let message = body as? [String: Any] else { return }
        if let enabled = message["enabled"] as? Bool {
            swipeBackEnabled = enabled
        }
        if message["ready"] as? Bool == true {
            swipeSession?.removeCover()
        }
        if message["restored"] as? Bool == true {
            finishRestore()
        }
    }

    @objc private func handleSwipeBack(_ gesture: UIScreenEdgePanGestureRecognizer) {
        switch gesture.state {
        case .began:
            beginSwipeBack(gesture)
        case .changed:
            updateSwipeBack(gesture)
        case .ended:
            endSwipeBack(gesture, cancelled: false)
        case .cancelled, .failed:
            endSwipeBack(gesture, cancelled: true)
        default:
            break
        }
    }

    private func callPage(_ phase: String) {
        webView?.evaluateJavaScript("window.__cpNativeBack&&window.__cpNativeBack('\(phase)')", completionHandler: nil)
    }

    private func beginSwipeBack(_ gesture: UIScreenEdgePanGestureRecognizer) {
        guard swipeSession == nil, let web = webView, let container = web.superview, web.bounds.width > 0,
              let picture = web.snapshotView(afterScreenUpdates: false)
        else {
            // Nothing to show: let go of the touch so the page keeps it.
            gesture.isEnabled = false
            gesture.isEnabled = true
            return
        }

        let frame = web.frame

        // Hides the web view until the page has put the previous screen under it.
        let cover = UIView(frame: frame)
        cover.backgroundColor = view.backgroundColor ?? launchBackgroundColor
        cover.isUserInteractionEnabled = false

        let dim = UIView(frame: frame)
        dim.backgroundColor = .black
        dim.alpha = Self.swipeDim
        dim.isUserInteractionEnabled = false

        picture.frame = frame
        picture.isUserInteractionEnabled = false
        // Soft shadow on the leading (left) edge, like the page edge it replaces.
        picture.layer.shadowColor = UIColor.black.cgColor
        picture.layer.shadowOpacity = 0.28
        picture.layer.shadowRadius = 15
        picture.layer.shadowOffset = CGSize(width: -10, height: 0)
        picture.layer.shadowPath = UIBezierPath(rect: picture.bounds).cgPath

        container.insertSubview(cover, aboveSubview: web)
        container.insertSubview(dim, aboveSubview: cover)
        container.insertSubview(picture, aboveSubview: dim)

        let session = SwipeBackSession(container: container, width: frame.width, snapshot: picture, dim: dim, cover: cover)
        swipeSession = session

        // The refresh rate comes from CADisableMinimumFrameDurationOnPhone in
        // Info.plist: with it, UIKit's animations and the direct writes above
        // run at the display's full rate. CALayer has no frame-rate-range
        // property, and UIViewPropertyAnimator does not expose its animations.

        session.interruption = NotificationCenter.default.addObserver(
            forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
        ) { [weak self] _ in
            self?.abortSwipeBack()
        }
        session.coverFailsafe = schedule(after: Self.swipeCoverFailsafe) { [weak session] in
            session?.removeCover()
        }

        callPage("begin")
    }

    private func updateSwipeBack(_ gesture: UIScreenEdgePanGestureRecognizer) {
        guard let session = swipeSession, !session.finishing else { return }
        let travel = gesture.translation(in: session.container).x
        session.progress = min(max(travel / session.width, 0), 1)
        applySwipe(progress: session.progress, session: session)
    }

    /// Set directly, in the gesture handler: no animation block, no display link.
    private func applySwipe(progress: CGFloat, session: SwipeBackSession) {
        session.snapshot.transform = CGAffineTransform(translationX: progress * session.width, y: 0)
        view.transform = CGAffineTransform(translationX: -Self.swipeParallax * (1 - progress) * session.width, y: 0)
        session.dim.alpha = Self.swipeDim * (1 - progress)
    }

    private func endSwipeBack(_ gesture: UIScreenEdgePanGestureRecognizer, cancelled: Bool) {
        guard let session = swipeSession, !session.finishing else { return }
        session.finishing = true
        let velocity = cancelled ? 0 : gesture.velocity(in: session.container).x
        let commit = !cancelled && (session.progress > Self.swipeCommitProgress || velocity > Self.swipeCommitVelocity)
        finishSwipeBack(session, commit: commit, velocity: velocity)
    }

    /// Spring with no bounce, leaving at the finger's own speed.
    private func finishSwipeBack(_ session: SwipeBackSession, commit: Bool, velocity: CGFloat) {
        let target: CGFloat = commit ? 1 : 0
        let distance = (target - session.progress) * session.width
        var initial = CGVector.zero
        if abs(distance) > 1 {
            // Relative to the distance still to travel, per second.
            initial = CGVector(dx: min(max(velocity / distance, -20), 20), dy: 0)
        }
        let timing = UISpringTimingParameters(dampingRatio: 1, initialVelocity: initial)
        let animator = UIViewPropertyAnimator(duration: Self.swipeFinishDuration, timingParameters: timing)
        animator.addAnimations { [weak self, weak session] in
            guard let self, let session else { return }
            self.applySwipe(progress: target, session: session)
        }
        animator.addCompletion { [weak self, weak session] _ in
            guard let self, let session else { return }
            session.animator = nil
            if commit {
                self.completeCommit(session)
            } else {
                self.completeCancel(session)
            }
        }
        session.animator = animator
        animator.startAnimation()
    }

    /// Picture, dim and cover go in the same turn the web view is put back,
    /// and the page takes over: the previous screen is already under them.
    private func completeCommit(_ session: SwipeBackSession) {
        session.webNotified = true
        view.transform = .identity
        endSwipe(session)
        callPage("commit")
    }

    /// The picture stays until the page confirms it is back at rest, so the
    /// screen underneath never shows at the end of a cancelled swipe.
    private func completeCancel(_ session: SwipeBackSession) {
        session.webNotified = true
        session.awaitingRestored = true
        view.transform = .identity
        callPage("cancel")
        session.restoreFailsafe = schedule(after: Self.swipeRestoreFailsafe) { [weak self] in
            self?.finishRestore()
        }
    }

    private func finishRestore() {
        guard let session = swipeSession, session.awaitingRestored else { return }
        endSwipe(session)
    }

    /// The app is leaving the foreground mid-swipe: drop everything now and, if
    /// the page was never told how it ended, tell it to put itself back.
    private func abortSwipeBack() {
        guard let session = swipeSession else { return }
        session.animator?.stopAnimation(true)
        session.animator = nil
        let needsCancel = !session.webNotified
        view.transform = .identity
        endSwipe(session)
        if needsCancel { callPage("cancel") }
    }

    private func endSwipe(_ session: SwipeBackSession) {
        session.tearDown()
        if swipeSession === session { swipeSession = nil }
    }

    private func schedule(after delay: TimeInterval, _ work: @escaping () -> Void) -> DispatchWorkItem {
        let item = DispatchWorkItem(block: work)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
        return item
    }
}

extension ViewController: UIGestureRecognizerDelegate {
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard gestureRecognizer === edgePan else { return true }
        return swipeBackEnabled && swipeSession == nil && launchCover == nil && view.superview != nil
    }
}

/// Everything one swipe puts on screen. Nothing outlives tearDown().
private final class SwipeBackSession {
    let container: UIView
    let width: CGFloat
    let snapshot: UIView
    let dim: UIView
    var cover: UIView?
    var progress: CGFloat = 0
    var finishing = false
    var webNotified = false
    var awaitingRestored = false
    var animator: UIViewPropertyAnimator?
    var coverFailsafe: DispatchWorkItem?
    var restoreFailsafe: DispatchWorkItem?
    var interruption: NSObjectProtocol?

    init(container: UIView, width: CGFloat, snapshot: UIView, dim: UIView, cover: UIView) {
        self.container = container
        self.width = width
        self.snapshot = snapshot
        self.dim = dim
        self.cover = cover
    }

    func removeCover() {
        coverFailsafe?.cancel()
        coverFailsafe = nil
        cover?.removeFromSuperview()
        cover = nil
    }

    func tearDown() {
        coverFailsafe?.cancel()
        restoreFailsafe?.cancel()
        coverFailsafe = nil
        restoreFailsafe = nil
        if let token = interruption {
            NotificationCenter.default.removeObserver(token)
            interruption = nil
        }
        animator = nil
        removeCover()
        dim.removeFromSuperview()
        snapshot.removeFromSuperview()
    }
}

/// Carries a comment bar up and down with the keyboard.
///
/// The keyboard moves at the display's full rate; web content is drawn at 60
/// updates per second, so a bar moved by the page never quite sits on it. Here
/// the page only says where its bar is (services/keyboardRide.js). A picture of
/// the bar is animated by UIKit with the keyboard's own duration and curve, from
/// the keyboard's own notification, while the page puts the real bar in its new
/// place, hidden. Then the picture comes off.
///
/// The page posts { kind: "open" | "close" | "shown" | "cancel" } and gets
/// window.__cpKeyboardRide("covered" | "done" | "skip").
private final class KeyboardRide {
    private struct Bar {
        let frame: CGRect
        let color: UIColor
        let fade: Bool
        /// open: how much of the keyboard's height the bar does not travel.
        let rest: CGFloat
        /// close: how far it is above its resting place.
        let lift: CGFloat
    }

    private static let fadeHeight: CGFloat = 28
    private static let tailHeight: CGFloat = 700
    /// Longest the picture may outlive its animation if the page never answers.
    private static let failsafe: TimeInterval = 1.2

    private weak var web: WKWebView?
    private var armed: Bar?
    private var closing: Bar?
    private var overlay: UIView?
    private var generation = 0
    private var keyboardIsUp = false
    private var tokens: [NSObjectProtocol] = []

    init(web: WKWebView) {
        self.web = web
        let center = NotificationCenter.default
        tokens.append(center.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: nil) { [weak self] note in
            self?.keyboardWillShow(note)
        })
        tokens.append(center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: nil) { [weak self] note in
            self?.keyboardWillHide(note)
        })
        tokens.append(center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: nil) { [weak self] _ in
            self?.abort()
        })
    }

    deinit {
        tokens.forEach { NotificationCenter.default.removeObserver($0) }
    }

    func receive(_ body: Any) {
        guard let message = body as? [String: Any], let kind = message["kind"] as? String else { return }
        switch kind {
        case "open":
            closing = nil
            removeOverlay(animated: false)
            // The keyboard was faster than this message: the page moves the bar.
            guard !keyboardIsUp, let bar = parseBar(message) else {
                callPage("skip")
                return
            }
            armed = bar
        case "close":
            armed = nil
            removeOverlay(animated: false)
            guard let bar = parseBar(message), cover(bar) else {
                callPage("skip")
                return
            }
            closing = bar
            callPage("covered")
        case "shown":
            removeOverlay(animated: true)
        case "cancel":
            armed = nil
            closing = nil
            removeOverlay(animated: false)
        default:
            break
        }
    }

    private func number(_ value: Any?) -> CGFloat? {
        guard let number = value as? NSNumber else { return nil }
        return CGFloat(number.doubleValue)
    }

    private func parseBar(_ message: [String: Any]) -> Bar? {
        guard let x = number(message["x"]), let y = number(message["y"]),
              let width = number(message["width"]), let height = number(message["height"]),
              width > 0, height > 0,
              let rgb = message["color"] as? [NSNumber], rgb.count >= 3
        else { return nil }
        let color = UIColor(
            red: CGFloat(rgb[0].doubleValue) / 255.0,
            green: CGFloat(rgb[1].doubleValue) / 255.0,
            blue: CGFloat(rgb[2].doubleValue) / 255.0,
            alpha: 1.0
        )
        return Bar(
            frame: CGRect(x: x, y: y, width: width, height: height),
            color: color,
            fade: (message["fade"] as? NSNumber)?.boolValue ?? false,
            rest: number(message["rest"]) ?? 0,
            lift: number(message["lift"]) ?? 0
        )
    }

    /// The picture, exactly over the real bar. The page's color carries on below
    /// it, over the place the real bar is leaving and behind the keyboard's
    /// rounded corners.
    ///
    /// Without animation, and that matters: iOS posts keyboardWillShow from
    /// inside the keyboard's own animation, so anything given a frame there is
    /// animated to it from zero. The picture slid from the top of the page to the
    /// bar behind its window instead of sitting still in it.
    private func cover(_ bar: Bar) -> Bool {
        var covered = false
        UIView.performWithoutAnimation {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            covered = placeCover(bar)
            CATransaction.commit()
        }
        return covered
    }

    private func placeCover(_ bar: Bar) -> Bool {
        guard let web = web, let container = web.superview,
              let picture = web.snapshotView(afterScreenUpdates: false)
        else { return false }

        let holder = UIView(frame: bar.frame.offsetBy(dx: web.frame.minX, dy: web.frame.minY))
        holder.isUserInteractionEnabled = false

        let tail = UIView(frame: CGRect(x: 0, y: bar.frame.height - 1, width: bar.frame.width, height: Self.tailHeight))
        tail.backgroundColor = bar.color
        holder.addSubview(tail)

        if bar.fade {
            let fade = CAGradientLayer()
            fade.frame = CGRect(x: 0, y: -Self.fadeHeight, width: bar.frame.width, height: Self.fadeHeight)
            fade.colors = [bar.color.withAlphaComponent(0).cgColor, bar.color.cgColor]
            holder.layer.addSublayer(fade)
        }

        let clip = UIView(frame: CGRect(origin: .zero, size: bar.frame.size))
        clip.clipsToBounds = true
        picture.frame = CGRect(x: -bar.frame.minX, y: -bar.frame.minY, width: web.bounds.width, height: web.bounds.height)
        clip.addSubview(picture)
        holder.addSubview(clip)

        container.insertSubview(holder, aboveSubview: web)
        holder.layoutIfNeeded()
        overlay = holder
        generation += 1
        let current = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.failsafe) { [weak self] in
            guard let self = self, self.generation == current else { return }
            self.removeOverlay(animated: false)
        }
        return true
    }

    private func keyboardWillShow(_ note: Notification) {
        keyboardIsUp = true
        closing = nil
        guard let bar = armed else { return }
        armed = nil
        guard let end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue,
              cover(bar)
        else {
            callPage("skip")
            return
        }
        ride(by: -max(0, end.height - bar.rest), with: note)
    }

    private func keyboardWillHide(_ note: Notification) {
        keyboardIsUp = false
        armed = nil
        guard let bar = closing, overlay != nil else { return }
        closing = nil
        ride(by: bar.lift, with: note)
    }

    /// The keyboard's duration and its private curve, as the notification gives
    /// them: the documented way to move with it.
    private func ride(by distance: CGFloat, with note: Notification) {
        guard let holder = overlay else { return }
        let info = note.userInfo
        let duration = (info?[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0.25
        let curve = (info?[UIResponder.keyboardAnimationCurveUserInfoKey] as? NSNumber)?.uintValue ?? 7
        let current = generation
        UIView.animate(
            withDuration: duration,
            delay: 0,
            options: UIView.AnimationOptions(rawValue: curve << 16),
            animations: {
                holder.transform = CGAffineTransform(translationX: 0, y: distance)
            },
            completion: { [weak self] _ in
                guard let self = self, self.generation == current else { return }
                self.callPage("done")
            }
        )
    }

    private func abort() {
        guard overlay != nil || armed != nil || closing != nil else { return }
        armed = nil
        closing = nil
        removeOverlay(animated: false)
        callPage("skip")
    }

    private func removeOverlay(animated: Bool) {
        guard let holder = overlay else { return }
        overlay = nil
        generation += 1
        guard animated else {
            holder.removeFromSuperview()
            return
        }
        UIView.animate(withDuration: 0.08, animations: {
            holder.alpha = 0
        }, completion: { _ in
            holder.removeFromSuperview()
        })
    }

    private func callPage(_ phase: String) {
        web?.evaluateJavaScript("window.__cpKeyboardRide&&window.__cpKeyboardRide('\(phase)')", completionHandler: nil)
    }
}

/// WKUserContentController retains its handlers strongly; this keeps that from
/// retaining the view controller.
private final class BootCoverMessageProxy: NSObject, WKScriptMessageHandler {
    private weak var owner: ViewController?

    init(owner: ViewController) {
        self.owner = owner
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.removeLaunchCover()
    }
}

/// Same as BootCoverMessageProxy, for the saved-theme messages.
private final class ThemeMessageProxy: NSObject, WKScriptMessageHandler {
    private weak var owner: ViewController?

    init(owner: ViewController) {
        self.owner = owner
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.receiveTheme(message.body)
    }
}

/// Same as BootCoverMessageProxy, for the swipe-back messages.
private final class SwipeBackMessageProxy: NSObject, WKScriptMessageHandler {
    private weak var owner: ViewController?

    init(owner: ViewController) {
        self.owner = owner
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.receiveSwipeBack(message.body)
    }
}

/// Same as BootCoverMessageProxy, for the keyboard ride.
private final class KeyboardRideMessageProxy: NSObject, WKScriptMessageHandler {
    private weak var ride: KeyboardRide?

    init(ride: KeyboardRide) {
        self.ride = ride
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        ride?.receive(message.body)
    }
}
