"""Re-run slide-change detection against an already-downloaded video with a
custom diff threshold, without re-doing transcription.

Usage:
    python rerender_slides.py <video_path> <out_dir> <threshold 0..1>

Prints the same progress-event JSON-lines convention as process_video.py.
Final line is {"stage":"done", "slides": [...]}. Updates result.json's
"slides" key in place, leaving "transcript" untouched.
"""
import sys
import os
import json

from slide_detect import emit, detect_slide_changes, clear_old_slide_images


def main():
    video_path, out_dir, threshold_str = sys.argv[1], sys.argv[2], sys.argv[3]
    threshold = float(threshold_str)

    emit("frames_start")
    clear_old_slide_images(out_dir)
    slides = detect_slide_changes(video_path, out_dir, threshold=threshold)
    emit("frames_done", count=len(slides))

    result_path = os.path.join(out_dir, "result.json")
    result = {}
    if os.path.exists(result_path):
        with open(result_path, "r", encoding="utf-8") as f:
            result = json.load(f)
    result["slides"] = slides
    with open(result_path, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    emit("done", slides=slides)


if __name__ == "__main__":
    main()
