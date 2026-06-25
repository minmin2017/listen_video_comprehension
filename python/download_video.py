"""Download a video from (almost) any site via yt-dlp into a destination
folder, keeping a permanent copy there.

Usage:
    python download_video.py <url> <dest_dir> [job_id]

Prints one JSON line per progress event, same convention as process_video.py.
The final line is {"stage":"download_done", "path": "<absolute file path>"}.
"""
import sys
import os
import json

import yt_dlp
import imageio_ffmpeg


def emit(stage, **kw):
    print(json.dumps({"stage": stage, **kw}), flush=True)


def progress_hook(d):
    if d.get("status") == "downloading":
        pct = d.get("_percent_str", "").strip()
        emit("download_progress", pct=pct)


def resolve_info(info):
    """If yt-dlp returned a playlist wrapper, return the first real video entry."""
    if info.get("_type") == "playlist":
        for entry in info.get("entries") or []:
            if entry and entry.get("_type") != "playlist":
                return entry
    return info


def main():
    url = sys.argv[1]
    dest_dir = sys.argv[2]
    job_id = sys.argv[3] if len(sys.argv) > 3 else None

    os.makedirs(dest_dir, exist_ok=True)

    # Include job_id in the filename so parallel/sequential downloads of the
    # same URL never collide on disk (each job keeps its own copy).
    suffix = f"_{job_id}" if job_id else ""
    outtmpl = os.path.join(dest_dir, f"%(title).80B [%(id)s]{suffix}.%(ext)s")

    emit("download_start")
    ydl_opts = {
        "outtmpl": outtmpl,
        "format": "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b",
        "merge_output_format": "mp4",
        "progress_hooks": [progress_hook],
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "ffmpeg_location": imageio_ffmpeg.get_ffmpeg_exe(),
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        raw_info = ydl.extract_info(url, download=True)
        info = resolve_info(raw_info)
        path = ydl.prepare_filename(info)
        # merge_output_format may rename .webm/.mkv -> .mp4 after the fact
        base, _ = os.path.splitext(path)
        mp4_path = base + ".mp4"
        if os.path.exists(mp4_path):
            path = mp4_path

    emit("download_done", path=os.path.abspath(path), title=info.get("title", ""))


if __name__ == "__main__":
    main()
