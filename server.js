// Listen Video Comprehension — standalone app.
// Pick a video -> Python extracts audio, transcribes it (Thai/EN), and detects
// slide changes by frame-diff (captures the before/after frame of each
// change). Review the captured slides in the browser, keep the ones you
// want, then send the transcript and/or images to Claude Code (the instance
// listening on the Powerfull Note app's inbox) for a summary.

import express from "express";
import multer from "multer";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 5800;
const JOBS_DIR = path.join(__dirname, "data", "jobs");
const PYTHON_SCRIPT = path.join(__dirname, "python", "process_video.py");
const DOWNLOAD_SCRIPT = path.join(__dirname, "python", "download_video.py");
const RERENDER_SCRIPT = path.join(__dirname, "python", "rerender_slides.py");
const DRIVE_SCRIPT = path.join(__dirname, "python", "drive_sync.py");
// Where videos pulled in via a pasted URL are kept permanently. Overridable
// per-request from the UI, falls back to this env var / default.
const DEFAULT_DOWNLOAD_DIR = process.env.DOWNLOAD_DIR || path.join(__dirname, "data", "downloads");
// Powerfull Note's note-server — used only as a delivery channel to hand the
// transcript/images to the Claude Code instance listening on its inbox.
const NOTE_SERVER = process.env.NOTE_SERVER_URL || "http://localhost:4321";

fs.mkdirSync(JOBS_DIR, { recursive: true });
fs.mkdirSync(DEFAULT_DOWNLOAD_DIR, { recursive: true });

function readMeta(dir) {
  const p = path.join(dir, "job-meta.json");
  if (!fs.existsSync(p)) return {};
  try { return JSON.parse(fs.readFileSync(p, "utf-8")); } catch { return {}; }
}

function writeMeta(dir, updates) {
  const p = path.join(dir, "job-meta.json");
  const cur = readMeta(dir);
  fs.writeFileSync(p, JSON.stringify({ ...cur, ...updates }, null, 2));
}

function uid(prefix) {
  return prefix + "_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

const jobs = new Map(); // jobId -> { status, dir, progress, result, error, keep: Set<number> }

// Only one video processed at a time — concurrent jobs would fight over the
// same GPU/CPU and make everything slower. Extra jobs wait here in FIFO order.
const jobQueue = [];
let activeJobId = null;

function enqueueJob(jobId, startFn) {
  jobQueue.push({ jobId, startFn });
  const job = jobs.get(jobId);
  if (job) job.status = "queued";
  pumpQueue();
}

function pumpQueue() {
  if (activeJobId || jobQueue.length === 0) return;
  const { jobId, startFn } = jobQueue.shift();
  activeJobId = jobId;
  startFn();
}

function releaseQueueSlot(jobId) {
  if (activeJobId === jobId) activeJobId = null;
  pumpQueue();
}

function queuePosition(jobId) {
  const idx = jobQueue.findIndex((q) => q.jobId === jobId);
  return idx === -1 ? null : idx + 1;
}

// Jobs only live in memory — after a server restart, re-hydrate a job from
// its saved result.json on disk so old work isn't orphaned in the UI.
function loadJobFromDisk(jobId) {
  const dir = path.join(JOBS_DIR, jobId);
  const resultPath = path.join(dir, "result.json");
  if (!fs.existsSync(resultPath)) return null;
  const saved = JSON.parse(fs.readFileSync(resultPath, "utf-8"));
  const { videoPath, videoTitle, ...result } = saved;
  const metaPath = path.join(dir, "job-meta.json");
  let metaTitle = videoTitle;
  let driveId = null;
  let driveCount = null;
  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
      if (!metaTitle) metaTitle = meta.videoTitle;
      driveId = meta.driveId || null;
      driveCount = meta.driveCount || null;
    } catch {}
  }
  const job = {
    status: "done",
    dir,
    progress: null,
    result,
    error: null,
    keep: new Set(result.slides.map((s) => s.index)),
    videoPath: videoPath && fs.existsSync(videoPath) ? videoPath : null,
    videoTitle: metaTitle || null,
    driveId,
    driveCount: driveCount || null,
    driveStatus: driveId ? "uploaded" : null,
    driveProgress: null,
    driveError: null,
  };
  jobs.set(jobId, job);
  return job;
}

function listSavedJobs() {
  if (!fs.existsSync(JOBS_DIR)) return [];
  return fs.readdirSync(JOBS_DIR)
    .map((id) => {
      const dir = path.join(JOBS_DIR, id);
      const resultPath = path.join(dir, "result.json");
      if (!fs.existsSync(resultPath)) return null;
      try {
        const saved = JSON.parse(fs.readFileSync(resultPath, "utf-8"));
        const stat = fs.statSync(resultPath);
        const metaPath = path.join(dir, "job-meta.json");
        let title = saved.videoTitle;
        if (!title && fs.existsSync(metaPath)) {
          try { title = JSON.parse(fs.readFileSync(metaPath, "utf-8")).videoTitle; } catch {}
        }
        if (!title) title = saved.videoPath ? path.basename(saved.videoPath) : id;
        let driveId = null;
        if (fs.existsSync(metaPath)) {
          try { driveId = JSON.parse(fs.readFileSync(metaPath, "utf-8")).driveId || null; } catch {}
        }
        const hasLocalSlides = (saved.slides || []).some((s) =>
          fs.existsSync(path.join(dir, s.after))
        );
        return {
          jobId: id,
          mtime: stat.mtimeMs,
          title,
          slideCount: (saved.slides || []).length,
          textPreview: (saved.transcript?.text || "").slice(0, 120),
          driveId,
          hasLocalSlides,
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtime - a.mtime);
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      const jobId = uid("job");
      const dir = path.join(JOBS_DIR, jobId);
      fs.mkdirSync(dir, { recursive: true });
      req._jobId = jobId;
      req._jobDir = dir;
      cb(null, dir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname) || ".mp4";
      cb(null, "video" + ext);
    },
  }),
  limits: { fileSize: 2 * 1024 * 1024 * 1024 }, // 2GB
});

function runPipeline(jobId, videoPath, dir, language) {
  const job = jobs.get(jobId);
  job.videoPath = videoPath;
  const proc = spawn("python", [PYTHON_SCRIPT, videoPath, dir, language], {
    windowsHide: true,
  });
  job.proc = proc;

  const rl = readline.createInterface({ input: proc.stdout });
  rl.on("line", (line) => {
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      return; // ignore non-JSON noise
    }
    if (evt.stage === "done") {
      job.status = "done";
      job.result = { transcript: evt.transcript, slides: evt.slides };
      job.keep = new Set(evt.slides.map((s) => s.index)); // default: keep all
      try { writeMeta(dir, { videoTitle: job.videoTitle || null }); } catch {}
      // Auto-upload slides to Drive if there are any
      if (evt.slides && evt.slides.length > 0) {
        job.driveStatus = "uploading";
        job.driveProgress = null;
        spawnDriveSync(["upload", jobId, dir, job.videoTitle || jobId],
          (de) => {
            if (de.stage === "done") {
              job.driveStatus = "uploaded";
              job.driveId = de.driveId;
              job.driveCount = de.count || null;
              try { writeMeta(dir, { driveId: de.driveId, driveCount: de.count || null }); } catch {}
            } else if (de.stage === "error") {
              job.driveStatus = "error";
              job.driveError = de.msg;
            } else {
              job.driveProgress = de;
            }
          },
          (code, stderr) => {
            if (code !== 0 && job.driveStatus === "uploading") {
              job.driveStatus = "error";
              job.driveError = stderr.slice(-2000) || `drive_sync exited ${code}`;
            }
          }
        );
      }
    } else {
      job.progress = evt;
    }
  });

  let stderrBuf = "";
  proc.stderr.on("data", (d) => {
    stderrBuf += d.toString();
  });

  proc.on("exit", (code) => {
    if (code !== 0 && job.status !== "done") {
      job.status = "error";
      job.error = stderrBuf.slice(-4000) || `python exited with code ${code}`;
    }
    releaseQueueSlot(jobId);
  });

  proc.on("error", (err) => {
    job.status = "error";
    job.error = "failed to start python: " + err.message;
    releaseQueueSlot(jobId);
  });
}

function runDownloadThenPipeline(jobId, url, destDir, dir, language) {
  const job = jobs.get(jobId);
  const proc = spawn("python", [DOWNLOAD_SCRIPT, url, destDir, jobId], { windowsHide: true });
  job.proc = proc;

  const rl = readline.createInterface({ input: proc.stdout });
  rl.on("line", (line) => {
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      return;
    }
    if (evt.stage === "download_done") {
      job.downloadedPath = evt.path;
      job.videoTitle = evt.title || path.basename(evt.path);
      job.status = "processing";
      runPipeline(jobId, evt.path, dir, language);
    } else {
      job.progress = evt;
    }
  });

  let stderrBuf = "";
  proc.stderr.on("data", (d) => {
    stderrBuf += d.toString();
  });

  proc.on("exit", (code) => {
    if (code !== 0 && job.status !== "processing" && job.status !== "done") {
      job.status = "error";
      job.error = stderrBuf.slice(-4000) || `download exited with code ${code}`;
      releaseQueueSlot(jobId); // failed before handing off to runPipeline, which would otherwise release this
    }
    // on success runPipeline() was already called and owns releasing the slot
  });

  proc.on("error", (err) => {
    job.status = "error";
    job.error = "failed to start downloader: " + err.message;
    releaseQueueSlot(jobId);
  });
}

function runRerenderSlides(jobId, videoPath, dir, threshold) {
  const job = jobs.get(jobId);
  const proc = spawn("python", [RERENDER_SCRIPT, videoPath, dir, String(threshold)], {
    windowsHide: true,
  });
  job.proc = proc;

  const rl = readline.createInterface({ input: proc.stdout });
  rl.on("line", (line) => {
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      return;
    }
    if (evt.stage === "done") {
      job.status = "done";
      job.result.slides = evt.slides;
      job.keep = new Set(evt.slides.map((s) => s.index));
    } else {
      job.progress = evt;
    }
  });

  let stderrBuf = "";
  proc.stderr.on("data", (d) => {
    stderrBuf += d.toString();
  });

  proc.on("exit", (code) => {
    if (code !== 0 && job.status !== "done") {
      job.status = "error";
      job.error = stderrBuf.slice(-4000) || `python exited with code ${code}`;
    }
    releaseQueueSlot(jobId);
  });

  proc.on("error", (err) => {
    job.status = "error";
    job.error = "failed to start python: " + err.message;
    releaseQueueSlot(jobId);
  });
}

const app = express();
app.use(express.json());

app.post("/api/jobs", upload.single("video"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "missing video file" });
  const language = req.body.language === "th" ? "th" : "en";
  const jobId = req._jobId;
  const dir = req._jobDir;
  const videoTitle = req.file.originalname || null;
  jobs.set(jobId, { status: "queued", dir, progress: null, result: null, keep: null, videoTitle });
  enqueueJob(jobId, () => runPipeline(jobId, req.file.path, dir, language));
  res.json({ jobId });
});

app.post("/api/jobs/from-url", (req, res) => {
  const { url, language, destDir } = req.body || {};
  if (!url || typeof url !== "string") return res.status(400).json({ error: "missing url" });
  const lang = language === "th" ? "th" : "en";
  const dest = destDir && String(destDir).trim() ? String(destDir).trim() : DEFAULT_DOWNLOAD_DIR;
  try {
    fs.mkdirSync(dest, { recursive: true });
  } catch (err) {
    return res.status(400).json({ error: "destination folder ใช้งานไม่ได้: " + err.message });
  }
  const jobId = uid("job");
  const dir = path.join(JOBS_DIR, jobId);
  fs.mkdirSync(dir, { recursive: true });
  jobs.set(jobId, { status: "queued", dir, progress: null, result: null, keep: null });
  enqueueJob(jobId, () => runDownloadThenPipeline(jobId, url, dest, dir, lang));
  res.json({ jobId });
});

app.get("/api/queue", (_req, res) => {
  const active = activeJobId ? (() => {
    const job = jobs.get(activeJobId);
    if (!job) return null;
    return {
      jobId: activeJobId,
      status: job.status,
      progress: job.progress,
      title: job.videoPath ? path.basename(job.videoPath) : activeJobId,
    };
  })() : null;

  const queued = jobQueue.map(({ jobId }, idx) => {
    const job = jobs.get(jobId);
    return {
      jobId,
      position: idx + 1,
      status: "queued",
      title: job?.videoPath ? path.basename(job.videoPath) : jobId,
    };
  });

  res.json({ active, queued });
});

app.get("/api/jobs", (_req, res) => {
  res.json({ jobs: listSavedJobs() });
});

app.get("/api/jobs/:id", (req, res) => {
  const job = jobs.get(req.params.id) || loadJobFromDisk(req.params.id);
  if (!job) return res.status(404).json({ error: "job not found" });
  const { status, progress, result, error, downloadedPath, videoTitle, driveId, driveCount, driveStatus, driveProgress, driveError } = job;
  const queuePos = status === "queued" ? queuePosition(req.params.id) : null;
  res.json({ status, progress, result, error, downloadedPath, queuePosition: queuePos, videoTitle: videoTitle || null, driveId: driveId || null, driveCount: driveCount || null, driveStatus: driveStatus || null, driveProgress: driveProgress || null, driveError: driveError || null });
});

app.post("/api/jobs/:id/cancel", (req, res) => {
  const jobId = req.params.id;
  const job = jobs.get(jobId);
  if (!job) return res.status(404).json({ error: "job not found" });
  if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
    return res.status(400).json({ error: `job already ${job.status}` });
  }
  const wasQueued = job.status === "queued";
  const qIdx = jobQueue.findIndex((q) => q.jobId === jobId);
  if (qIdx !== -1) jobQueue.splice(qIdx, 1);
  if (job.proc) job.proc.kill();
  job.status = "cancelled";
  if (!wasQueued) releaseQueueSlot(jobId);
  res.json({ ok: true });
});

app.post("/api/jobs/:id/rerender-slides", (req, res) => {
  const jobId = req.params.id;
  const job = jobs.get(jobId) || loadJobFromDisk(jobId);
  if (!job) return res.status(404).json({ error: "job not found" });
  if (!job.result || job.status !== "done") return res.status(400).json({ error: "job not finished yet" });
  if (!job.videoPath) return res.status(400).json({ error: "ไม่พบไฟล์วิดีโอต้นทาง (อาจลบไปแล้ว)" });
  const threshold = Number(req.body.threshold);
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold >= 1) {
    return res.status(400).json({ error: "threshold ต้องเป็นเลข 0-1 (ไม่รวมขอบ)" });
  }
  job.status = "queued";
  job.progress = null;
  enqueueJob(jobId, () => runRerenderSlides(jobId, job.videoPath, job.dir, threshold));
  res.json({ ok: true });
});

app.post("/api/jobs/:id/select", (req, res) => {
  const job = jobs.get(req.params.id) || loadJobFromDisk(req.params.id);
  if (!job) return res.status(404).json({ error: "job not found" });
  if (!job.result) return res.status(400).json({ error: "job not finished yet" });
  const keep = new Set((req.body.keep || []).map(Number));
  job.keep = keep;
  res.json({ ok: true, kept: [...keep] });
});

app.post("/api/jobs/:id/send", async (req, res) => {
  const job = jobs.get(req.params.id) || loadJobFromDisk(req.params.id);
  if (!job) return res.status(404).json({ error: "job not found" });
  if (!job.result) return res.status(400).json({ error: "job not finished yet" });
  const mode = ["text", "images", "both"].includes(req.body.mode) ? req.body.mode : "both";
  const keptSlides = job.result.slides.filter((s) => !job.keep || job.keep.has(s.index));
  const question = typeof req.body.question === "string" ? req.body.question.trim() : "";
  const questionLine = question ? `คำถาม/สิ่งที่อยากให้สรุป: ${question}\n\n` : "";

  try {
    if (mode === "text" || mode === "both") {
      const text =
        `[Listen Video Comprehension] ทรานสคริปต์วิดีโอ (${job.result.transcript.language}):\n\n` +
        questionLine +
        job.result.transcript.text +
        (mode === "both" && keptSlides.length
          ? `\n\n(แนบรูปสไลด์ ${keptSlides.length} ภาพตามมาแยกข้อความ — เรียก get_user_images เพื่อดู)`
          : "");
      await fetch(NOTE_SERVER + "/api/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
    }
    if (mode === "images" || mode === "both") {
      for (const s of keptSlides) {
        const url = `http://localhost:${PORT}/jobs/${req.params.id}/${s.after}`;
        await fetch(NOTE_SERVER + "/api/image-inbox", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ src: url, note: `สไลด์ #${s.index} จากวิดีโอ (เปลี่ยนตอน ${s.afterTs}s)` }),
        });
      }
      if (keptSlides.length) {
        await fetch(NOTE_SERVER + "/api/inbox", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text:
              `[Listen Video Comprehension] ส่งรูปสไลด์ ${keptSlides.length} ภาพแล้ว — เรียก get_user_images เพื่อดู\n\n` +
              questionLine,
          }),
        });
      }
    }
    res.json({ ok: true, sent: { mode, slideCount: keptSlides.length } });
  } catch (err) {
    res.status(502).json({ error: "ส่งไม่สำเร็จ (note server ไม่ตอบ?): " + err.message });
  }
});

// ── Google Drive sync ─────────────────────────────────────────────────────
function spawnDriveSync(args, onLine, onExit) {
  const proc = spawn("python", [DRIVE_SCRIPT, ...args], { windowsHide: true });
  const rl = readline.createInterface({ input: proc.stdout });
  rl.on("line", (line) => {
    let evt;
    try { evt = JSON.parse(line); } catch { return; }
    onLine(evt);
  });
  let stderrBuf = "";
  proc.stderr.on("data", (d) => { stderrBuf += d.toString(); });
  proc.on("exit", (code) => onExit(code, stderrBuf));
  proc.on("error", (err) => onExit(1, err.message));
  return proc;
}

app.post("/api/jobs/:id/rename", (req, res) => {
  const jobId = req.params.id;
  const job = jobs.get(jobId) || loadJobFromDisk(jobId);
  if (!job) return res.status(404).json({ error: "job not found" });
  const title = typeof req.body.title === "string" ? req.body.title.trim() : null;
  if (!title) return res.status(400).json({ error: "title is required" });
  job.videoTitle = title;
  try { writeMeta(job.dir, { videoTitle: title }); } catch {}
  res.json({ ok: true, title });
});

app.post("/api/jobs/:id/drive-upload", (req, res) => {
  const jobId = req.params.id;
  const job = jobs.get(jobId) || loadJobFromDisk(jobId);
  if (!job) return res.status(404).json({ error: "job not found" });
  if (!job.result) return res.status(400).json({ error: "job not finished yet" });
  if (job.driveStatus === "uploading") return res.status(400).json({ error: "already uploading" });

  job.driveStatus = "uploading";
  job.driveProgress = null;
  job.driveError = null;
  res.json({ ok: true });

  spawnDriveSync(["upload", jobId, job.dir, job.videoTitle || jobId],
    (evt) => {
      if (evt.stage === "done") {
        job.driveStatus = "uploaded";
        job.driveId = evt.driveId;
        job.driveCount = evt.count || null;
        try { writeMeta(job.dir, { driveId: evt.driveId, driveCount: evt.count || null }); } catch {}
      } else if (evt.stage === "error") {
        job.driveStatus = "error";
        job.driveError = evt.msg;
      } else {
        job.driveProgress = evt;
      }
    },
    (code, stderr) => {
      if (code !== 0 && job.driveStatus === "uploading") {
        job.driveStatus = "error";
        job.driveError = stderr.slice(-2000) || `drive_sync exited ${code}`;
      }
    }
  );
});

app.post("/api/jobs/:id/drive-download", (req, res) => {
  const jobId = req.params.id;
  const job = jobs.get(jobId) || loadJobFromDisk(jobId);
  if (!job) return res.status(404).json({ error: "job not found" });
  const driveId = job.driveId || readMeta(job.dir).driveId;
  if (!driveId) return res.status(400).json({ error: "ไม่มี driveId — ยังไม่ได้อัพโหลดขึ้น Drive" });
  if (job.driveStatus === "downloading") return res.status(400).json({ error: "already downloading" });

  job.driveId = driveId;
  job.driveStatus = "downloading";
  job.driveProgress = null;
  job.driveError = null;
  res.json({ ok: true });

  spawnDriveSync(["download", driveId, job.dir],
    (evt) => {
      if (evt.stage === "done") {
        job.driveStatus = "uploaded";
      } else if (evt.stage === "error") {
        job.driveStatus = "error";
        job.driveError = evt.msg;
      } else {
        job.driveProgress = evt;
      }
    },
    (code, stderr) => {
      if (code !== 0 && job.driveStatus === "downloading") {
        job.driveStatus = "error";
        job.driveError = stderr.slice(-2000) || `drive_sync exited ${code}`;
      }
    }
  );
});

app.post("/api/drive-verify-all", (_req, res) => {
  const allJobs = listSavedJobs();
  const withDrive = allJobs.filter((j) => j.driveId);
  if (!withDrive.length) return res.json({ ok: true, total: 0, queued: [] });

  const queued = withDrive.map((j) => j.jobId);
  res.json({ ok: true, total: queued.length, queued });

  for (const item of withDrive) {
    const job = jobs.get(item.jobId) || loadJobFromDisk(item.jobId);
    if (!job) continue;
    const driveId = item.driveId;
    job.driveStatus = "verifying";

    spawnDriveSync(["verify", driveId],
      (evt) => {
        if (evt.stage === "done") {
          if (evt.exists) {
            job.driveStatus = "uploaded";
            job.driveCount = evt.count;
            job.driveId = driveId;
            try { writeMeta(job.dir, { driveCount: evt.count }); } catch {}
          } else {
            job.driveStatus = "missing";
            job.driveId = null;
            job.driveCount = null;
            try { writeMeta(job.dir, { driveId: null, driveCount: null }); } catch {}
          }
        } else if (evt.stage === "error") {
          job.driveStatus = "error";
          job.driveError = evt.msg;
        }
      },
      (code, stderr) => {
        if (job.driveStatus === "verifying") {
          job.driveStatus = "error";
          job.driveError = stderr.slice(-500) || `exit ${code}`;
        }
      }
    );
  }
});

app.get("/api/drive-verify-all/status", (_req, res) => {
  const allJobs = listSavedJobs();
  const results = allJobs.map((j) => {
    const job = jobs.get(j.jobId);
    return {
      jobId: j.jobId,
      title: j.title,
      driveStatus: job?.driveStatus || (j.driveId ? "uploaded" : null),
      driveId: job?.driveId ?? j.driveId,
      driveCount: job?.driveCount ?? j.driveCount ?? null,
    };
  });
  const pending = results.filter((r) => r.driveStatus === "verifying").length;
  res.json({ pending, results });
});

app.post("/api/jobs/:id/drive-verify", (req, res) => {
  const jobId = req.params.id;
  const job = jobs.get(jobId) || loadJobFromDisk(jobId);
  if (!job) return res.status(404).json({ error: "job not found" });
  const driveId = job.driveId || readMeta(job.dir).driveId;
  if (!driveId) return res.json({ exists: false, count: 0, driveId: null });

  job.driveStatus = "verifying";
  res.json({ ok: true, checking: true });

  spawnDriveSync(["verify", driveId],
    (evt) => {
      if (evt.stage === "done") {
        if (evt.exists) {
          job.driveStatus = "uploaded";
          job.driveCount = evt.count;
          job.driveId = driveId;
          try { writeMeta(job.dir, { driveCount: evt.count }); } catch {}
        } else {
          job.driveStatus = "missing";
          job.driveId = null;
          job.driveCount = null;
          try { writeMeta(job.dir, { driveId: null, driveCount: null }); } catch {}
        }
      }
    },
    (code, stderr) => {
      if (job.driveStatus === "verifying") {
        job.driveStatus = "error";
        job.driveError = stderr.slice(-1000) || `verify exited ${code}`;
      }
    }
  );
});

app.delete("/api/jobs/:id", (req, res) => {
  const jobId = req.params.id;
  const job = jobs.get(jobId) || loadJobFromDisk(jobId);
  if (!job) return res.status(404).json({ error: "job not found" });

  const driveId = job.driveId || readMeta(job.dir).driveId;
  const deleteDrive = req.query.drive === "true" && driveId;

  jobs.delete(jobId);
  try { fs.rmSync(job.dir, { recursive: true, force: true }); } catch {}

  if (!deleteDrive) return res.json({ ok: true, deletedFromDrive: false });

  spawnDriveSync(["delete", driveId],
    () => {},
    () => {}
  );
  res.json({ ok: true, deletedFromDrive: true });
});

app.use("/jobs", express.static(JOBS_DIR));
app.use(express.static(path.join(__dirname, "public")));

app.listen(PORT, () => {
  console.log(`\n  Listen Video Comprehension running:`);
  console.log(`    →  http://localhost:${PORT}\n`);
});
