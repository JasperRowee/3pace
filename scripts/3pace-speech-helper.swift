import Foundation
import Speech

func writeStderr(_ message: String) {
    if let data = (message + "\n").data(using: .utf8) {
        FileHandle.standardError.write(data)
    }
}

let args = CommandLine.arguments
guard args.count >= 2 else {
    writeStderr("Usage: 3pace-speech-helper <audioFilePath> [locale]")
    exit(2)
}

let audioPath = args[1]
let localeId = args.count >= 3 && !args[2].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    ? args[2].trimmingCharacters(in: .whitespacesAndNewlines)
    : "zh-CN"

guard FileManager.default.fileExists(atPath: audioPath) else {
    writeStderr("Audio file not found: \(audioPath)")
    exit(1)
}

// 1. Request Speech Recognition authorization (timeout 15s)
let authSemaphore = DispatchSemaphore(value: 0)
var authStatus: SFSpeechRecognizerAuthorizationStatus = .notDetermined

SFSpeechRecognizer.requestAuthorization { status in
    authStatus = status
    authSemaphore.signal()
}

let authWait = authSemaphore.wait(timeout: .now() + 15.0)
if authWait == .timedOut {
    writeStderr("SPEECH_PERMISSION_DENIED")
    exit(13)
}

switch authStatus {
case .authorized:
    break
case .denied, .restricted:
    writeStderr("SPEECH_PERMISSION_DENIED")
    exit(13)
case .notDetermined:
    writeStderr("SPEECH_PERMISSION_DENIED")
    exit(13)
@unknown default:
    writeStderr("SPEECH_PERMISSION_DENIED")
    exit(13)
}

// 2. Initialize recognizer with requested locale (fallback to system default)
let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)) ?? SFSpeechRecognizer()
guard let recognizer = recognizer else {
    writeStderr("Speech recognizer unavailable for locale: \(localeId)")
    exit(1)
}

guard recognizer.isAvailable else {
    writeStderr("Speech recognizer is currently unavailable")
    exit(1)
}

// Use a background OperationQueue so callbacks do not deadlock on the main thread
let recognitionQueue = OperationQueue()
recognitionQueue.maxConcurrentOperationCount = 1
recognizer.queue = recognitionQueue

// 3. Configure URL recognition request
let audioURL = URL(fileURLWithPath: audioPath)
let request = SFSpeechURLRecognitionRequest(url: audioURL)
request.shouldReportPartialResults = false
if #available(macOS 13.0, *) {
    request.addsPunctuation = true
}

// 4. Execute recognition task (timeout 60s)
let taskSemaphore = DispatchSemaphore(value: 0)
let stateLock = NSLock()
var finished = false
var finalTranscript: String?
var recognitionError: String?

let task = recognizer.recognitionTask(with: request) { result, error in
    stateLock.lock()
    if finished {
        stateLock.unlock()
        return
    }
    if let error = error {
        finished = true
        recognitionError = error.localizedDescription
        stateLock.unlock()
        taskSemaphore.signal()
        return
    }
    if let result = result, result.isFinal {
        finished = true
        finalTranscript = result.bestTranscription.formattedString
        stateLock.unlock()
        taskSemaphore.signal()
        return
    }
    stateLock.unlock()
}

let taskWait = taskSemaphore.wait(timeout: .now() + 60.0)
if taskWait == .timedOut {
    task.cancel()
    writeStderr("Speech recognition timed out after 60s")
    exit(1)
}

if let err = recognitionError {
    writeStderr(err)
    exit(1)
}

print(finalTranscript ?? "")
exit(0)
