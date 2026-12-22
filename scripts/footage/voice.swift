// Speaks every line in script.json with an on-device system voice and records
// the exact word markers the synthesizer reports. No network, no transcription.
//   swift scripts/footage/voice.swift scripts/footage/script.json <outDir>
import AVFoundation

struct Line: Codable { let line: String; let text: String; let gap: Double? }
struct Take: Codable { let id: String; let rate: Float; let pitch: Float; let lines: [Line] }
struct Script: Codable { let voice: String; let takes: [Take] }
struct Word: Codable { let text: String; let start: Double }
struct Spoken: Codable { let take: String; let line: String; let index: Int; let file: String; let duration: Double; let words: [Word] }

let args = CommandLine.arguments
let script = try JSONDecoder().decode(Script.self, from: Data(contentsOf: URL(fileURLWithPath: args[1])))
let out = URL(fileURLWithPath: args[2])
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)

var jobs: [(Take, Int)] = []
for t in script.takes { for i in t.lines.indices { jobs.append((t, i)) } }
var spoken: [Spoken] = []
let synth = AVSpeechSynthesizer()

func next() {
  guard !jobs.isEmpty else {
    let enc = JSONEncoder(); enc.outputFormatting = [.prettyPrinted, .sortedKeys]
    try! enc.encode(spoken).write(to: out.appendingPathComponent("spoken.json"))
    exit(0)
  }
  let (take, i) = jobs.removeFirst()
  let line = take.lines[i]
  let u = AVSpeechUtterance(string: line.text)
  u.voice = AVSpeechSynthesisVoice(identifier: script.voice)
  u.rate = take.rate
  u.pitchMultiplier = take.pitch
  var frames = 0, rate = 22050.0, bytesPerFrame = 4
  var marks: [(NSRange, Int)] = []
  var file: AVAudioFile?
  let name = "\(take.id)-\(i).caf"
  var idle: DispatchWorkItem?
  func finish() {
    file = nil
    let ns = line.text as NSString
    let words = marks.map { Word(text: ns.substring(with: $0.0), start: Double($0.1 / bytesPerFrame) / rate) }
    spoken.append(Spoken(take: take.id, line: line.line, index: i, file: name, duration: Double(frames) / rate, words: words))
    print(take.id, line.line, Double(frames) / rate, words.count)
    next()
  }
  synth.write(u, toBufferCallback: { b in
    guard let p = b as? AVAudioPCMBuffer, p.frameLength > 0 else { return }
    if file == nil {
      rate = p.format.sampleRate
      bytesPerFrame = Int(p.format.streamDescription.pointee.mBytesPerFrame)
      file = try! AVAudioFile(forWriting: out.appendingPathComponent(name), settings: p.format.settings,
                              commonFormat: p.format.commonFormat, interleaved: p.format.isInterleaved)
    }
    frames += Int(p.frameLength)
    try! file!.write(from: p)
    DispatchQueue.main.async {
      idle?.cancel()
      let w = DispatchWorkItem { finish() }
      idle = w
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.4, execute: w)
    }
  }, toMarkerCallback: { ms in
    for m in ms where m.mark == .word { marks.append((m.textRange, Int(m.byteSampleOffset))) }
  })
}
DispatchQueue.main.async { next() }
RunLoop.main.run()
