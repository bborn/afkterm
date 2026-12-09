import AVFoundation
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
// {action: "hold", on} plays hands-free's holding notes while the agent works. The
// page can't play them itself: its audio is silent while recognition has the mic.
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
    private let hold = HoldTone()

    func receive(_ body: Any) {
        guard let body = body as? [String: Any], let action = body["action"] as? String else { return }
        switch action {
        case "start": start(locale: body["locale"] as? String)
        case "stop": stop()
        case "cancel": cancel()
        case "hold": setHold(body["on"] as? Bool ?? false)
        default: break
        }
    }

    private func start(locale: String?) {
        cancel()
        let id = session
        authorize { [weak self] problem in
            guard let self, id == self.session else { return }
            if let problem { return self.send(["type": "error", "message": problem]) }
            do {
                try self.begin(locale: locale, id: id)
            } catch {
                self.cancel()
                self.send(["type": "error", "message": "Couldn't start listening. \(error.localizedDescription)"])
            }
        }
    }

    private func authorize(_ done: @escaping (String?) -> Void) {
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

    // Changing the category while the holding notes play would stop them, so only when it differs.
    private func activateSession() throws {
        let audio = AVAudioSession.sharedInstance()
        if audio.category != .playAndRecord || audio.mode != .measurement {
            try audio.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker, .allowBluetoothHFP, .duckOthers])
        }
        try audio.setActive(true, options: .notifyOthersOnDeactivation)
    }

    private func setHold(_ on: Bool) {
        if on {
            do {
                try activateSession()
                try hold.start()
            } catch {
                hold.stop()
            }
        } else {
            hold.stop()
            if request == nil { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        }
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
        if !hold.isPlaying { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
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

// Soft, slow notes from a pentatonic scale, an octave above middle C so a phone's
// speaker plays them: a small random walk, one note about every second.
final class HoldTone {
    private let engine = AVAudioEngine()
    private var node: AVAudioSourceNode?
    var isPlaying: Bool { engine.isRunning }

    private final class Voice {
        let notes: [Double] = [523.25, 587.33, 659.25, 783.99, 880, 1046.5]
        var index = 2
        var phase = 0.0
        var time = 0.0
    }

    func start() throws {
        if engine.isRunning { return }
        if node == nil {
            let rate = engine.outputNode.outputFormat(forBus: 0).sampleRate
            let format = AVAudioFormat(standardFormatWithSampleRate: rate > 0 ? rate : 44100, channels: 1)!
            let voice = Voice()
            let step = 1 / format.sampleRate
            let source = AVAudioSourceNode(format: format) { _, _, frameCount, buffers -> OSStatus in
                let list = UnsafeMutableAudioBufferListPointer(buffers)
                for frame in 0..<Int(frameCount) {
                    if voice.time >= 1.1 {
                        voice.time = 0
                        let moves = [-2, -1, 1, 2]
                        voice.index = max(0, min(voice.notes.count - 1, voice.index + moves[Int.random(in: 0..<moves.count)]))
                    }
                    let t = voice.time
                    let envelope = t < 0.06 ? t / 0.06 : exp(-(t - 0.06) * 3)
                    let triangle = 4 * abs(voice.phase - 0.5) - 1
                    let sample = Float(triangle * envelope * 0.09)
                    voice.phase += voice.notes[voice.index] * step
                    if voice.phase >= 1 { voice.phase -= 1 }
                    voice.time += step
                    for buffer in list { buffer.mData?.assumingMemoryBound(to: Float.self)[frame] = sample }
                }
                return noErr
            }
            engine.attach(source)
            engine.connect(source, to: engine.mainMixerNode, format: format)
            node = source
        }
        engine.prepare()
        try engine.start()
    }

    func stop() {
        if engine.isRunning { engine.stop() }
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
