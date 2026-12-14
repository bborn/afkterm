import AVFoundation
import UIKit
import Speech
import WebKit

// Apple's speech recognition for the page's voice button. The page posts
// {action: "start" | "stop" | "cancel", locale?} to `afktermSpeech`, and gets
// back `afkterm-speech` events on window with detail:
//   {type: "started"}               listening
//   {type: "level", level}          mic loudness 0...1, about 15 times a second
//   {type: "partial", text}         the words so far
//   {type: "final", text}           after stop; "" if nothing was heard
//   {type: "error", message}        listening ended with a problem
//   {type: "released"}              after release: the recording session is off
// release turns the recording session off now, before the page plays speech. While
// it's on, playback goes through playAndRecord in measurement mode, which is quiet,
// and turning it off partway through a reply makes the rest suddenly loud.
// start can carry buzz: true for a small tap on the phone once it's recording.
// Everything here runs on the main thread; audio and recognition callbacks hop back to it.
final class SpeechBridge {
    weak var webView: WKWebView?
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var transcript = ""
    // Set between stop and the final result, with a deadline in case it never comes.
    private var finishing: DispatchWorkItem?
    private var lastLevel = Date.distantPast
    // Each start gets a new number, so callbacks from an older recording are ignored.
    private var session = 0
    // Turns the audio session off a few seconds after the last recording.
    private var idle: DispatchWorkItem?
    private let buzz = UIImpactFeedbackGenerator(style: .light)

    init() {
        // Set up front, so a press only has to switch it on. Setting the category
        // without activating it leaves other apps' audio alone.
        try? AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker, .allowBluetoothHFP, .duckOthers])
    }

    func receive(_ body: Any) {
        guard let body = body as? [String: Any], let action = body["action"] as? String else { return }
        switch action {
        case "start": start(locale: body["locale"] as? String, buzz: body["buzz"] as? Bool ?? false)
        case "stop": stop()
        case "cancel": cancel()
        case "release": release()
        default: break
        }
    }

    private func start(locale: String?, buzz: Bool) {
        cancel()
        idle?.cancel()
        let id = session
        if buzz { self.buzz.prepare() }
        authorize { [weak self] problem in
            guard let self, id == self.session else { return }
            if let problem { return self.send(["type": "error", "message": problem]) }
            do {
                try self.begin(locale: locale, id: id)
                // Felt the moment the mic is recording, so you know when to start talking.
                if buzz { self.buzz.impactOccurred() }
            } catch {
                self.cancel()
                self.send(["type": "error", "message": "Couldn't start listening. \(error.localizedDescription)"])
            }
        }
    }

    private func authorize(_ done: @escaping (String?) -> Void) {
        // Already allowed: go straight on, without the round trips of asking.
        if SFSpeechRecognizer.authorizationStatus() == .authorized && AVAudioApplication.shared.recordPermission == .granted {
            return done(nil)
        }
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                guard status == .authorized else {
                    return done("Speech recognition is off for afkterm. You can turn it on in Settings → afkterm.")
                }
                AVAudioApplication.requestRecordPermission { granted in
                    DispatchQueue.main.async {
                        done(granted ? nil : "Microphone access is off for afkterm. You can turn it on in Settings → afkterm.")
                    }
                }
            }
        }
    }

    private func begin(locale: String?, id: Int) throws {
        let chosen = locale.flatMap { SFSpeechRecognizer(locale: Locale(identifier: $0)) } ?? SFSpeechRecognizer()
        guard let recognizer = chosen, recognizer.isAvailable else {
            throw SpeechProblem.unavailable
        }
        try activateSession()

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        // On the phone when it can: no time limit, and nothing leaves the device.
        if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }

        let input = engine.inputNode
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0), block: makeTap(request) { [weak self] level in
            DispatchQueue.main.async { self?.heard(level, id: id) }
        })
        engine.prepare()
        try engine.start()

        transcript = ""
        self.request = request
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let final = result?.isFinal ?? false
            DispatchQueue.main.async { self?.recognized(text: text, final: final, error: error, id: id) }
        }
        send(["type": "started"])
    }

    // Only changes the category when it differs: setting it again interrupts audio already playing.
    private func activateSession() throws {
        let audio = AVAudioSession.sharedInstance()
        if audio.category != .playAndRecord || audio.mode != .measurement {
            try audio.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker, .allowBluetoothHFP, .duckOthers])
        }
        try audio.setActive(true, options: .notifyOthersOnDeactivation)
    }

    private func heard(_ level: Float, id: Int) {
        guard id == session, request != nil, finishing == nil else { return }
        let now = Date()
        guard now.timeIntervalSince(lastLevel) > 0.066 else { return }
        lastLevel = now
        send(["type": "level", "level": Double(level)])
    }

    private func recognized(text: String?, final: Bool, error: Error?, id: Int) {
        guard id == session else { return }
        if let text {
            transcript = text
            if finishing == nil { send(["type": "partial", "text": text]) }
        }
        if final || (error != nil && finishing != nil) { return finish(id: id) }
        // Recognition gave up while you were still talking.
        if let error, request != nil {
            let words = transcript
            cancel()
            if words.isEmpty {
                send(["type": "error", "message": "Listening stopped. \(error.localizedDescription)"])
            } else {
                send(["type": "final", "text": words])
            }
        }
    }

    private func stop() {
        guard let request else { return send(["type": "final", "text": ""]) }
        stopAudio()
        request.endAudio()
        let id = session
        let deadline = DispatchWorkItem { [weak self] in self?.finish(id: id) }
        finishing = deadline
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5, execute: deadline)
    }

    private func finish(id: Int) {
        guard id == session, let deadline = finishing else { return }
        deadline.cancel()
        let text = transcript
        reset()
        send(["type": "final", "text": text])
    }

    private func cancel() {
        session += 1
        reset()
    }

    private func reset() {
        finishing?.cancel()
        finishing = nil
        stopAudio()
        task?.cancel()
        task = nil
        request = nil
        transcript = ""
        // Left on for a little while, so the next press starts recording sooner.
        idle?.cancel()
        let off = DispatchWorkItem { [weak self] in
            guard let self, self.request == nil else { return }
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
        idle = off
        DispatchQueue.main.asyncAfter(deadline: .now() + 8, execute: off)
    }

    private func release() {
        if request == nil {
            idle?.cancel()
            idle = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
        send(["type": "released"])
    }

    private func stopAudio() {
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
    }

    private func send(_ detail: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: detail),
              let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('afkterm-speech',{detail:\(json)}))", completionHandler: nil)
    }
}

enum SpeechProblem: LocalizedError {
    case unavailable
    var errorDescription: String? { "Speech recognition isn't available right now." }
}

// Built outside the class so the audio thread's closure carries no main-thread assumptions.
private func makeTap(_ request: SFSpeechAudioBufferRecognitionRequest, level: @escaping (Float) -> Void) -> AVAudioNodeTapBlock {
    return { buffer, _ in
        request.append(buffer)
        guard let samples = buffer.floatChannelData?[0] else { return }
        var peak: Float = 0
        for i in 0..<Int(buffer.frameLength) { peak = max(peak, abs(samples[i])) }
        level(min(1, peak * 2))
    }
}
