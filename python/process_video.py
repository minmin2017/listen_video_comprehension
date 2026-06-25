"""Video comprehension pipeline: extract audio -> transcript, detect slide
changes via frame diff, save before/after frames as candidate images.

Usage:
    python process_video.py <video_path> <out_dir> <language: th|en>

Prints one JSON line per progress event to stdout so the Node server can
stream status to the browser. The final line is {"stage":"done", ...result}.
"""
import sys
import os

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS", "1")  # Windows needs admin/dev-mode for symlinks

import json
import subprocess
import threading
import wave

import cv2
import imageio_ffmpeg
from faster_whisper import WhisperModel

from slide_detect import emit, detect_slide_changes

CPU_THREADS = os.cpu_count() or 8
cv2.setNumThreads(CPU_THREADS)


def wav_duration(path):
    with wave.open(path, "rb") as f:
        return f.getnframes() / f.getframerate()


def extract_audio(video_path, out_dir):
    audio_path = os.path.join(out_dir, "audio.wav")
    ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    cmd = [
        ffmpeg_exe, "-y", "-i", video_path,
        "-vn", "-ac", "1", "-ar", "16000",
        audio_path,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError("ffmpeg failed: " + proc.stderr[-2000:])
    return audio_path


def load_model():
    try:
        return WhisperModel("large-v3", device="cuda", compute_type="float16")
    except Exception as e:
        emit("gpu_unavailable", error=str(e))
        return WhisperModel("large-v3", device="cpu", compute_type="int8", cpu_threads=CPU_THREADS)


def transcribe(audio_path, language):
    model = load_model()
    lang = "th" if language == "th" else "en"
    total = wav_duration(audio_path)
    segments, info = model.transcribe(audio_path, language=lang, beam_size=5,
                                       vad_filter=True, vad_parameters={"min_silence_duration_ms": 500})
    out_segments = []
    full_text = []
    for seg in segments:
        out_segments.append({"start": seg.start, "end": seg.end, "text": seg.text.strip()})
        full_text.append(seg.text.strip())
        pct = round(min(seg.end / total, 1.0) * 100, 1) if total else 0
        emit("transcribe_progress", end=seg.end, total=round(total, 1), pct=pct)
    return {"language": lang, "text": " ".join(full_text).strip(), "segments": out_segments}


def main():
    video_path, out_dir, language = sys.argv[1], sys.argv[2], sys.argv[3]
    os.makedirs(out_dir, exist_ok=True)

    result = {}
    errors = []

    def run_transcribe():
        try:
            emit("audio_extract_start")
            audio_path = extract_audio(video_path, out_dir)
            emit("audio_extract_done")
            emit("transcribe_start")
            result["transcript"] = transcribe(audio_path, language)
            emit("transcribe_done")
        except Exception as e:
            errors.append(e)

    def run_frames():
        try:
            emit("frames_start")
            slides = detect_slide_changes(video_path, out_dir)
            result["slides"] = slides
            emit("frames_done", count=len(slides))
        except Exception as e:
            errors.append(e)

    # Transcription is GPU-bound, slide detection is CPU/ffmpeg-bound —
    # run them side by side so wall-clock time is roughly max() not sum().
    t1 = threading.Thread(target=run_transcribe)
    t2 = threading.Thread(target=run_frames)
    t1.start()
    t2.start()
    t1.join()
    t2.join()

    if errors:
        raise errors[0]

    result["videoPath"] = os.path.abspath(video_path)
    with open(os.path.join(out_dir, "result.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    emit("done", **result)


if __name__ == "__main__":
    main()
