"""
drive_sync.py — called by server.js via spawn.

Usage:
  python drive_sync.py upload   <jobId> <jobDir>
  python drive_sync.py download <driveId> <jobDir>
  python drive_sync.py delete   <driveId>

All output is newline-delimited JSON on stdout.
"""

import sys, os, json, io
from pathlib import Path

SCOPES = ["https://www.googleapis.com/auth/drive"]

def find_credentials():
    candidates = [
        Path(__file__).parent.parent / "credentials.json",
        Path.home() / "Desktop" / "credentials.json",
    ]
    for p in candidates:
        if p.exists():
            return p
    return None

def token_path():
    return Path(__file__).parent.parent / "token.json"

def emit(obj):
    print(json.dumps(obj, ensure_ascii=False), flush=True)

def authenticate():
    from googleapiclient.discovery import build
    from google_auth_oauthlib.flow import InstalledAppFlow
    from google.auth.transport.requests import Request
    from google.oauth2.credentials import Credentials

    tp = token_path()
    creds = None
    if tp.exists():
        creds = Credentials.from_authorized_user_file(str(tp), SCOPES)
    if not creds or not creds.valid:
        if creds and creds.expired and creds.refresh_token:
            creds.refresh(Request())
        else:
            cf = find_credentials()
            if not cf:
                emit({"stage": "error", "msg": "ไม่พบ credentials.json — วางไว้ใน project root หรือ Desktop ก่อนนะครับ"})
                sys.exit(1)
            flow = InstalledAppFlow.from_client_secrets_file(str(cf), SCOPES)
            creds = flow.run_local_server(port=0)
        tp.write_text(creds.to_json())
    return build("drive", "v3", credentials=creds)


PARENT_FOLDER_NAME = "listen-video-comprehension"

def get_or_create_parent_folder(service):
    # Look for existing folder with this name (not trashed)
    q = f"name='{PARENT_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false"
    results = service.files().list(q=q, fields="files(id, name)", pageSize=1).execute()
    files = results.get("files", [])
    if files:
        return files[0]["id"]
    meta = {"name": PARENT_FOLDER_NAME, "mimeType": "application/vnd.google-apps.folder"}
    folder = service.files().create(body=meta, fields="id").execute()
    return folder["id"]

def cmd_upload(job_id, job_dir, title=None):
    from googleapiclient.http import MediaFileUpload

    service = authenticate()
    job_path = Path(job_dir)
    images = sorted(job_path.glob("slide_*_after.jpg"))

    if not images:
        emit({"stage": "error", "msg": "ไม่พบรูป slide_*_after.jpg ใน job นี้"})
        sys.exit(1)

    folder_name = title if title else job_id
    parent_id = get_or_create_parent_folder(service)
    folder_meta = {"name": folder_name, "mimeType": "application/vnd.google-apps.folder", "parents": [parent_id]}
    folder = service.files().create(body=folder_meta, fields="id").execute()
    drive_id = folder["id"]

    total = len(images)
    for i, img in enumerate(images, 1):
        emit({"stage": "upload_progress", "n": i, "total": total, "name": img.name})
        media = MediaFileUpload(str(img), mimetype="image/jpeg", resumable=True)
        file_meta = {"name": img.name, "parents": [drive_id]}
        service.files().create(body=file_meta, media_body=media, fields="id").execute()

    emit({"stage": "done", "driveId": drive_id, "count": total})


def cmd_download(drive_id, job_dir):
    from googleapiclient.http import MediaIoBaseDownload

    service = authenticate()
    job_path = Path(job_dir)
    job_path.mkdir(parents=True, exist_ok=True)

    results = service.files().list(
        q=f"'{drive_id}' in parents and trashed=false",
        fields="files(id, name)",
        pageSize=500,
    ).execute()
    files = results.get("files", [])

    if not files:
        emit({"stage": "error", "msg": "ไม่พบไฟล์ใน Drive folder นี้"})
        sys.exit(1)

    total = len(files)
    for i, f in enumerate(files, 1):
        emit({"stage": "download_progress", "n": i, "total": total, "name": f["name"]})
        req = service.files().get_media(fileId=f["id"])
        dest = job_path / f["name"]
        with io.FileIO(str(dest), "wb") as fh:
            dl = MediaIoBaseDownload(fh, req)
            done = False
            while not done:
                _, done = dl.next_chunk()

    emit({"stage": "done"})


def cmd_verify(drive_id):
    from googleapiclient.errors import HttpError
    service = authenticate()
    try:
        f = service.files().get(fileId=drive_id, fields="id, name, trashed").execute()
        if f.get("trashed"):
            emit({"stage": "done", "exists": False, "count": 0})
            return
        results = service.files().list(
            q=f"'{drive_id}' in parents and trashed=false",
            fields="files(id, name)",
            pageSize=500,
        ).execute()
        count = len(results.get("files", []))
        emit({"stage": "done", "exists": True, "count": count})
    except HttpError as e:
        if e.resp.status == 404:
            emit({"stage": "done", "exists": False, "count": 0})
        else:
            emit({"stage": "error", "msg": f"Drive API error {e.resp.status}: {str(e)}"})
    except Exception as e:
        emit({"stage": "error", "msg": str(e)})

def cmd_delete(drive_id):
    service = authenticate()
    service.files().delete(fileId=drive_id).execute()
    emit({"stage": "done"})


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "upload":
        title = sys.argv[4] if len(sys.argv) > 4 else None
        cmd_upload(sys.argv[2], sys.argv[3], title)
    elif cmd == "download":
        cmd_download(sys.argv[2], sys.argv[3])
    elif cmd == "verify":
        cmd_verify(sys.argv[2])
    elif cmd == "delete":
        cmd_delete(sys.argv[2])
    else:
        emit({"stage": "error", "msg": f"unknown command: {cmd}"})
        sys.exit(1)
