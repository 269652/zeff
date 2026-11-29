"""
Speech to text for Zeff's Documents plugin (Settings -> Documents -> transcriber), on this computer only:

    python scripts/transcribe.py "<audio file>" "<output folder>"

Writes <output folder>/<file name>.txt with the transcript (language found by itself: a voice message in
German stays German). Uses faster-whisper (pip install faster-whisper); the model ("small", about 500 MB)
is downloaded once on first use. WhatsApp voice messages (.opus/.ogg), .m4a, .mp3, .wav work.
"""
import os
import sys

from faster_whisper import WhisperModel

if len(sys.argv) < 3:
    sys.exit('usage: transcribe.py "<audio file>" "<output folder>"')

src, out_dir = sys.argv[1], sys.argv[2]
model = WhisperModel(os.environ.get("ZEFF_WHISPER_MODEL", "small"), device="cpu", compute_type="int8")
segments, info = model.transcribe(src, vad_filter=True)
text = "\n".join(s.text.strip() for s in segments if s.text.strip())
os.makedirs(out_dir, exist_ok=True)
with open(os.path.join(out_dir, os.path.basename(src) + ".txt"), "w", encoding="utf-8") as f:
    f.write(text + "\n")
print(text)
