"""
Speech to text for Zeff's Documents plugin (Settings -> Documents -> transcriber), on this computer only:

    python scripts/transcribe.py "<audio file>" "<output folder>"

Writes <output folder>/<file name>.txt with the transcript (language found by itself: a voice message in
German stays German). Uses faster-whisper (pip install faster-whisper); the model (default "large-v3-turbo", about
1.6 GB, much better with speech in dialect or with names than "small") is downloaded once on first use.
ZEFF_WHISPER_MODEL picks another one (small, medium, large-v3); ZEFF_WHISPER_LANG forces a language ("de"). WhatsApp voice messages (.opus/.ogg), .m4a, .mp3, .wav work.
"""
import os
import sys

from faster_whisper import WhisperModel

if len(sys.argv) < 3:
    sys.exit('usage: transcribe.py "<audio file>" "<output folder>"')

src, out_dir = sys.argv[1], sys.argv[2]
model = WhisperModel(os.environ.get("ZEFF_WHISPER_MODEL", "large-v3-turbo"), device="cpu", compute_type="int8")
segments, info = model.transcribe(
    src,
    language=os.environ.get("ZEFF_WHISPER_LANG") or None,
    beam_size=5,
    vad_filter=True,
    condition_on_previous_text=False,
)
text = "\n".join(s.text.strip() for s in segments if s.text.strip())
os.makedirs(out_dir, exist_ok=True)
with open(os.path.join(out_dir, os.path.basename(src) + ".txt"), "w", encoding="utf-8") as f:
    f.write(text + "\n")
print(text)
