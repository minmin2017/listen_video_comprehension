"""Shared slide-change detection: sample frames via ffmpeg, diff consecutive
samples, save before/after frames for any change past a diff-ratio threshold.

Used by process_video.py (first pass, default threshold) and
rerender_slides.py (re-run with a user-chosen threshold against an
already-downloaded video, without re-doing transcription).
"""
import json
import os
import shutil
import subprocess

import cv2
import numpy as np
import imageio_ffmpeg

FRAME_SAMPLE_FPS = 2  # sample 2 frames/sec when scanning for slide changes
DIFF_THRESHOLD = 0.30  # default: 30% of pixels changed beyond a per-pixel threshold


def emit(stage, **kw):
    print(json.dumps({"stage": stage, **kw}), flush=True)


def frame_diff_ratio(prev_gray, gray):
    diff = cv2.absdiff(prev_gray, gray)
    changed = np.count_nonzero(diff > 30)  # per-pixel intensity delta threshold
    return changed / diff.size


def extract_sample_frames(video_path, out_dir):
    # Let ffmpeg do the decoding/sampling natively instead of decoding every
    # frame of the source video through OpenCV in a Python loop — ffmpeg's
    # fps filter only decodes what it needs to produce the sampled frames
    # and is far faster than a frame-by-frame cv2.VideoCapture.grab() scan.
    frames_dir = os.path.join(out_dir, "_frames")
    os.makedirs(frames_dir, exist_ok=True)
    ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    pattern = os.path.join(frames_dir, "f_%06d.jpg")
    cmd = [
        ffmpeg_exe, "-y", "-i", video_path,
        "-vf", f"fps={FRAME_SAMPLE_FPS}",
        "-qscale:v", "3",
        pattern,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError("ffmpeg frame sampling failed: " + proc.stderr[-2000:])
    files = sorted(os.listdir(frames_dir))
    return frames_dir, files


def detect_slide_changes(video_path, out_dir, threshold=DIFF_THRESHOLD, reuse_frames_dir=None):
    frames_dir, files = (reuse_frames_dir, sorted(os.listdir(reuse_frames_dir))) \
        if reuse_frames_dir else extract_sample_frames(video_path, out_dir)
    try:
        slides = []
        prev_gray = None
        prev_frame = None
        prev_t = 0.0
        slide_idx = 0
        total = len(files)

        for i, fname in enumerate(files):
            frame = cv2.imread(os.path.join(frames_dir, fname))
            if frame is None:
                continue
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            t = i / FRAME_SAMPLE_FPS
            if prev_gray is not None:
                ratio = frame_diff_ratio(prev_gray, gray)
                if ratio > threshold:
                    slide_idx += 1
                    before_path = os.path.join(out_dir, f"slide_{slide_idx:03d}_before.jpg")
                    after_path = os.path.join(out_dir, f"slide_{slide_idx:03d}_after.jpg")
                    cv2.imwrite(before_path, prev_frame)
                    cv2.imwrite(after_path, frame)
                    slides.append({
                        "index": slide_idx,
                        "beforeTs": round(prev_t, 2),
                        "afterTs": round(t, 2),
                        "diffRatio": round(ratio, 3),
                        "before": os.path.basename(before_path),
                        "after": os.path.basename(after_path),
                    })
            prev_gray, prev_frame, prev_t = gray, frame, t
            if total:
                emit("frames_progress", pct=round((i + 1) / total * 100, 1))
        return slides
    finally:
        if not reuse_frames_dir:
            shutil.rmtree(frames_dir, ignore_errors=True)


def clear_old_slide_images(out_dir):
    for fname in os.listdir(out_dir):
        if fname.startswith("slide_") and fname.endswith(".jpg"):
            os.remove(os.path.join(out_dir, fname))
