let jobId = null;
let lastResult = null;
const kept = new Set();

function setJobId(id) {
  jobId = id;
  if (id) localStorage.setItem("lvc_jobId", id);
  else localStorage.removeItem("lvc_jobId");
}

const statusEl = document.getElementById("status");
const resultCard = document.getElementById("result-card");
const slidesCard = document.getElementById("slides-card");
const sendCard = document.getElementById("send-card");
const driveCard = document.getElementById("drive-card");
const driveStatusEl = document.getElementById("drive-status");
const transcriptEl = document.getElementById("transcript");
const galleryEl = document.getElementById("gallery");
const sendStatusEl = document.getElementById("send-status");
const currentJobTitleEl = document.getElementById("current-job-title");

function setCurrentJobTitle(title) {
  if (currentJobTitleEl) currentJobTitleEl.textContent = title ? `📹 ${title}` : "";
}

document.getElementById("btn-upload").addEventListener("click", async () => {
  const file = document.getElementById("video-file").files[0];
  if (!file) return alert("เลือกไฟล์วิดีโอก่อนครับ");
  const language = document.getElementById("language").value;

  const fd = new FormData();
  fd.append("video", file);
  fd.append("language", language);

  statusEl.textContent = "กำลังอัปโหลด...";
  resultCard.classList.add("hidden");
  slidesCard.classList.add("hidden");
  sendCard.classList.add("hidden");
  driveCard.classList.add("hidden");

  const res = await fetch("/api/jobs", { method: "POST", body: fd });
  const data = await res.json();
  if (!res.ok) {
    statusEl.textContent = "ผิดพลาด: " + (data.error || res.status);
    return;
  }
  setJobId(data.jobId);
  poll();
});

document.getElementById("btn-download").addEventListener("click", async () => {
  const url = document.getElementById("video-url").value.trim();
  if (!url) return alert("วางลิงก์วิดีโอก่อนครับ");
  const language = document.getElementById("language").value;
  const destDir = document.getElementById("dest-dir").value.trim();

  statusEl.textContent = "กำลังส่งลิงก์...";
  resultCard.classList.add("hidden");
  slidesCard.classList.add("hidden");
  sendCard.classList.add("hidden");
  driveCard.classList.add("hidden");

  const res = await fetch("/api/jobs/from-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, language, destDir: destDir || undefined }),
  });
  const data = await res.json();
  if (!res.ok) {
    statusEl.textContent = "ผิดพลาด: " + (data.error || res.status);
    return;
  }
  setJobId(data.jobId);
  poll();
});

function poll() {
  const t = setInterval(async () => {
    const res = await fetch(`/api/jobs/${jobId}`);
    if (res.status === 404) {
      clearInterval(t);
      statusEl.textContent = "ไม่พบ job นี้แล้ว (เซิร์ฟเวอร์รีสตาร์ทไปหรือเปล่า?)";
      setJobId(null);
      return;
    }
    const data = await res.json();
    if (data.status === "error") {
      clearInterval(t);
      statusEl.textContent = "ผิดพลาด: " + data.error;
      setJobId(null);
      return;
    }
    if (data.status === "done") {
      clearInterval(t);
      statusEl.textContent = "เสร็จแล้ว ✅";
      setCurrentJobTitle(data.videoTitle || null);
      showResult(data.result, data);
      return;
    }
    statusEl.textContent = "กำลังประมวลผล... " + describeProgress(data.progress);
  }, 1500);
}

const historyCard = document.getElementById("history-card");
const historyListEl = document.getElementById("history-list");

async function loadHistory() {
  const res = await fetch("/api/jobs");
  if (!res.ok) return;
  const { jobs: items } = await res.json();
  if (!items.length) return;
  historyCard.classList.remove("hidden");
  historyListEl.innerHTML = "";
  for (const item of items) {
    const div = document.createElement("div");
    div.className = "history-item";
    const date = new Date(item.mtime).toLocaleString("th-TH");
    const driveBadge = item.driveId
      ? `<span class="badge badge-drive">☁️ Drive</span>`
      : `<span class="badge badge-local">📁 Local</span>`;
    const uploadBtnHtml = item.driveId ? "" : `<button class="h-btn-upload" style="font-size:12px; padding:4px 10px;">⬆ อัพ Drive</button>`;
    div.innerHTML = `
      <div class="h-open-area" style="cursor:pointer">
        <div class="h-title-row" style="display:flex; align-items:center; gap:6px;">
          <span class="h-title">${item.title}</span>
          <button class="h-btn-rename" title="แก้ไขชื่อ" style="font-size:12px; padding:2px 6px; background:transparent; border:none; cursor:pointer; color:#9aa1b2;">✏️</button>
        </div>
        <div class="h-meta">${date} · สไลด์ ${item.slideCount} ภาพ · ${driveBadge}</div>
        <div class="h-preview">${item.textPreview || ""}</div>
      </div>
      <div class="h-actions">
        ${uploadBtnHtml}
        <button class="h-btn-delete danger" style="font-size:12px; padding:4px 10px;">🗑 ลบ</button>
      </div>
    `;
    const openItem = async () => {
      const r = await fetch(`/api/jobs/${item.jobId}`);
      if (!r.ok) return alert("เปิดงานนี้ไม่ได้แล้ว");
      const data = await r.json();
      setJobId(item.jobId);
      setCurrentJobTitle(data.videoTitle || item.title);
      statusEl.textContent = "เสร็จแล้ว ✅ (งานเก่า)";
      showResult(data.result, data);
      // Auto-download if Drive exists but slides missing locally
      if (data.driveId && !item.hasLocalSlides && data.driveStatus !== "uploading" && data.driveStatus !== "downloading") {
        driveStatusEl.textContent = "⬇ พบรูปบน Drive — กำลังดาวน์โหลดอัตโนมัติ...";
        const dl = await fetch(`/api/jobs/${item.jobId}/drive-download`, { method: "POST" });
        if (dl.ok) {
          updateDriveUI({ driveStatus: "downloading", driveProgress: null });
          startDrivePolling();
        }
      }
    };

    div.querySelector(".h-open-area").addEventListener("click", (e) => {
      if (e.target.closest(".h-btn-rename")) return;
      openItem();
    });

    div.querySelector(".h-btn-rename").addEventListener("click", async (e) => {
      e.stopPropagation();
      const titleEl = div.querySelector(".h-title");
      const cur = titleEl.textContent;
      const input = document.createElement("input");
      input.value = cur;
      input.style.cssText = "font-size:14px; font-weight:600; background:#0f1117; border:1px solid #4f6df5; border-radius:4px; color:#e6e8ee; padding:2px 6px; width:100%;";
      titleEl.replaceWith(input);
      input.focus(); input.select();
      const commit = async () => {
        const newTitle = input.value.trim() || cur;
        const span = document.createElement("span");
        span.className = "h-title";
        span.textContent = newTitle;
        input.replaceWith(span);
        if (newTitle !== cur) {
          await renameJob(item.jobId, newTitle);
          item.title = newTitle;
          if (jobId === item.jobId) setCurrentJobTitle(newTitle);
        }
      };
      input.addEventListener("blur", commit);
      input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") input.blur(); if (ev.key === "Escape") { input.value = cur; input.blur(); } });
    });

    const uploadBtn = div.querySelector(".h-btn-upload");
    if (uploadBtn) {
      uploadBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        uploadBtn.disabled = true;
        uploadBtn.textContent = "⬆ กำลังอัพ...";
        // Open item first so jobId is set, then trigger upload
        await openItem();
        const res = await fetch(`/api/jobs/${item.jobId}/drive-upload`, { method: "POST" });
        if (res.ok) {
          updateDriveUI({ driveStatus: "uploading", driveProgress: null });
          startDrivePolling();
        }
      });
    }

    div.querySelector(".h-btn-delete").addEventListener("click", async (e) => {
      e.stopPropagation();
      const hasDrive = !!item.driveId;
      const msg = hasDrive
        ? `ลบ "${item.title}" ?\n\nลบแค่ในเครื่อง (OK) หรือลบทั้ง Drive ด้วย (กด Cancel แล้วเลือก Drive)?`
        : `ลบ "${item.title}" ออกจากเครื่อง?`;
      if (!confirm(msg)) return;
      const deleteDrive = hasDrive && confirm("ลบออกจาก Google Drive ด้วยไหม?");
      const url = `/api/jobs/${item.jobId}${deleteDrive ? "?drive=true" : ""}`;
      const r = await fetch(url, { method: "DELETE" });
      if (r.ok) {
        if (jobId === item.jobId) {
          setJobId(null);
          resultCard.classList.add("hidden");
          slidesCard.classList.add("hidden");
          sendCard.classList.add("hidden");
          driveCard.classList.add("hidden");
          statusEl.textContent = "";
        }
        loadHistory();
      } else {
        alert("ลบไม่สำเร็จ");
      }
    });

    historyListEl.appendChild(div);
  }
}
loadHistory();

document.getElementById("btn-verify-all").addEventListener("click", async () => {
  const btn = document.getElementById("btn-verify-all");
  const vaStatusEl = document.getElementById("verify-all-status");
  btn.disabled = true;
  btn.textContent = "🔍 กำลังตรวจ...";

  const res = await fetch("/api/drive-verify-all", { method: "POST" });
  const data = await res.json();
  if (!data.total) {
    vaStatusEl.textContent = "ไม่มี job ที่อัพ Drive";
    btn.disabled = false;
    btn.textContent = "🔍 ตรวจสอบ Drive ทั้งหมด";
    return;
  }
  vaStatusEl.textContent = `กำลังตรวจ 0/${data.total}...`;

  const t = setInterval(async () => {
    const r = await fetch("/api/drive-verify-all/status");
    if (!r.ok) return;
    const s = await r.json();
    const done = data.total - s.pending;
    vaStatusEl.textContent = `ตรวจแล้ว ${done}/${data.total}`;
    if (s.pending === 0) {
      clearInterval(t);
      const missing = s.results.filter((j) => j.driveStatus === "missing").length;
      const ok = s.results.filter((j) => j.driveStatus === "uploaded").length;
      vaStatusEl.textContent = `✅ ${ok} อยู่บน Drive · ⚠️ ${missing} หายไปแล้ว`;
      btn.disabled = false;
      btn.textContent = "🔍 ตรวจสอบ Drive ทั้งหมด";
      loadHistory();
    }
  }, 1200);
});

(async function resumeJobOnLoad() {
  const saved = localStorage.getItem("lvc_jobId");
  if (!saved) return;
  const res = await fetch(`/api/jobs/${saved}`);
  if (!res.ok) {
    localStorage.removeItem("lvc_jobId");
    return;
  }
  const data = await res.json();
  jobId = saved;
  if (data.status === "done") {
    statusEl.textContent = "เสร็จแล้ว ✅";
    setCurrentJobTitle(data.videoTitle || null);
    showResult(data.result, data);
  } else if (data.status === "error") {
    statusEl.textContent = "ผิดพลาด: " + data.error;
    setJobId(null);
  } else {
    statusEl.textContent = "กำลังประมวลผล... " + describeProgress(data.progress);
    poll();
  }
})();

function describeProgress(p) {
  if (!p) return "";
  if (p.stage === "download_start") return "กำลังดาวน์โหลดวิดีโอ...";
  if (p.stage === "download_progress") return `ดาวน์โหลด ${p.pct || ""}...`;
  if (p.stage === "audio_extract_start") return "แยกเสียง...";
  if (p.stage === "transcribe_start") return "เริ่มถอดเสียงเป็นข้อความ...";
  if (p.stage === "transcribe_progress") return `ถอดเสียง ${p.pct ?? ""}% (${Math.round(p.end)}/${Math.round(p.total)} วินาที)...`;
  if (p.stage === "frames_start") return "กำลังหาจุดเปลี่ยนสไลด์...";
  if (p.stage === "frames_progress") return `สแกนวิดีโอ ${p.pct}%...`;
  return p.stage || "";
}

function showResult(result, jobData) {
  lastResult = result;
  transcriptEl.textContent = result.transcript.text || "(ไม่พบเสียงพูด)";
  resultCard.classList.remove("hidden");

  kept.clear();
  result.slides.forEach((s) => kept.add(s.index));
  renderGallery();
  slidesCard.classList.toggle("hidden", result.slides.length === 0);
  sendCard.classList.remove("hidden");
  driveCard.classList.remove("hidden");
  if (jobData) updateDriveUI(jobData);
}

function updateDriveUI(data) {
  const { driveId, driveStatus, driveProgress, driveError } = data;
  const uploadBtn = document.getElementById("btn-drive-upload");
  const downloadBtn = document.getElementById("btn-drive-download");

  if (driveStatus === "uploading") {
    const p = driveProgress;
    const pct = p ? Math.round((p.n / p.total) * 100) : 0;
    driveStatusEl.innerHTML = p
      ? `⬆ กำลังอัพโหลด... <b>${pct}%</b> (${p.n}/${p.total}) <span style="color:#9aa1b2">${p.name}</span>`
      : "⬆ กำลังอัพโหลด...";
    uploadBtn.disabled = true;
    downloadBtn.disabled = true;
  } else if (driveStatus === "downloading") {
    const p = driveProgress;
    const pct = p ? Math.round((p.n / p.total) * 100) : 0;
    driveStatusEl.innerHTML = p
      ? `⬇ กำลังดาวน์โหลด... <b>${pct}%</b> (${p.n}/${p.total}) <span style="color:#9aa1b2">${p.name}</span>`
      : "⬇ กำลังดาวน์โหลด...";
    uploadBtn.disabled = true;
    downloadBtn.disabled = true;
  } else if (driveStatus === "verifying") {
    driveStatusEl.textContent = "🔍 กำลังตรวจสอบกับ Google Drive...";
    uploadBtn.disabled = true;
    downloadBtn.disabled = true;
  } else if (driveStatus === "missing") {
    driveStatusEl.innerHTML = `<span style="color:#f87171">⚠️ ไม่พบ folder ใน Drive แล้ว — ถูกลบไปแล้ว กดอัพใหม่ได้เลย</span>`;
    uploadBtn.disabled = false;
    downloadBtn.disabled = true;
  } else if (driveStatus === "uploaded") {
    const { driveId, driveCount } = data;
    const countText = driveCount ? ` · ${driveCount} รูป` : "";
    const link = driveId ? `<a href="https://drive.google.com/drive/folders/${driveId}" target="_blank" style="color:#4f6df5; margin-left:10px;">🔗 เปิดใน Drive</a>` : "";
    driveStatusEl.innerHTML = `<span class="badge badge-drive">✅ อยู่บน Drive แล้ว${countText}</span>${link}`;
    uploadBtn.disabled = true;
    downloadBtn.disabled = false;
  } else if (driveStatus === "error") {
    driveStatusEl.textContent = `❌ ผิดพลาด: ${driveError || "ไม่ทราบสาเหตุ"}`;
    uploadBtn.disabled = false;
    downloadBtn.disabled = !driveId;
  } else {
    driveStatusEl.innerHTML = `<span class="badge badge-local">📁 ยังไม่ได้อัพขึ้น Drive</span>`;
    uploadBtn.disabled = false;
    downloadBtn.disabled = true;
  }
}

let drivePolling = null;
function startDrivePolling() {
  if (drivePolling) return;
  drivePolling = setInterval(async () => {
    if (!jobId) return;
    const res = await fetch(`/api/jobs/${jobId}`);
    if (!res.ok) return;
    const data = await res.json();
    updateDriveUI(data);
    if (!["uploading", "downloading", "verifying"].includes(data.driveStatus)) {
      clearInterval(drivePolling);
      drivePolling = null;
      loadHistory();
    }
  }, 1200);
}

// ── Collapse / expand slides ──────────────────────────────────────────────
let slidesCollapsed = false;
document.getElementById("btn-toggle-slides").addEventListener("click", () => {
  slidesCollapsed = !slidesCollapsed;
  const body = document.getElementById("slides-body");
  const btn = document.getElementById("btn-toggle-slides");
  body.style.display = slidesCollapsed ? "none" : "";
  btn.textContent = slidesCollapsed ? "▼ ขยาย" : "▲ ย่อ";
});

// ── Rename job title ──────────────────────────────────────────────────────
async function renameJob(jId, newTitle) {
  const res = await fetch(`/api/jobs/${jId}/rename`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: newTitle }),
  });
  return res.ok;
}

document.getElementById("btn-drive-upload").addEventListener("click", async () => {
  const res = await fetch(`/api/jobs/${jobId}/drive-upload`, { method: "POST" });
  const data = await res.json();
  if (!res.ok) { driveStatusEl.textContent = "❌ " + data.error; return; }
  updateDriveUI({ driveStatus: "uploading", driveProgress: null });
  startDrivePolling();
});

document.getElementById("btn-drive-download").addEventListener("click", async () => {
  const res = await fetch(`/api/jobs/${jobId}/drive-download`, { method: "POST" });
  const data = await res.json();
  if (!res.ok) { driveStatusEl.textContent = "❌ " + data.error; return; }
  updateDriveUI({ driveStatus: "downloading", driveProgress: null });
  startDrivePolling();
});

document.getElementById("btn-drive-verify").addEventListener("click", async () => {
  const btn = document.getElementById("btn-drive-verify");
  btn.disabled = true;
  btn.textContent = "🔍 กำลังตรวจ...";
  updateDriveUI({ driveStatus: "verifying" });
  await fetch(`/api/jobs/${jobId}/drive-verify`, { method: "POST" });

  // Poll until verifying is done
  const t = setInterval(async () => {
    const r = await fetch(`/api/jobs/${jobId}`);
    if (!r.ok) { clearInterval(t); btn.disabled = false; btn.textContent = "🔍 ตรวจสอบ Drive"; return; }
    const data = await r.json();
    if (data.driveStatus !== "verifying") {
      clearInterval(t);
      updateDriveUI(data);
      loadHistory();
      btn.disabled = false;
      btn.textContent = "🔍 ตรวจสอบ Drive";
    }
  }, 1000);
});

function renderGallery() {
  galleryEl.innerHTML = "";
  for (const s of lastResult.slides) {
    const div = document.createElement("div");
    div.className = "slide" + (kept.has(s.index) ? " kept" : "");
    div.innerHTML = `
      <img src="/jobs/${jobId}/${s.after}" />
      <span class="tag">#${s.index} · ${s.afterTs}s</span>
      <span class="check">${kept.has(s.index) ? "✅" : "⬜"}</span>
    `;
    div.addEventListener("click", () => {
      if (kept.has(s.index)) kept.delete(s.index);
      else kept.add(s.index);
      renderGallery();
    });
    galleryEl.appendChild(div);
  }
}

document.getElementById("btn-save-images").addEventListener("click", async () => {
  const res = await fetch(`/api/jobs/${jobId}/select`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keep: [...kept] }),
  });
  const data = await res.json();
  if (res.ok) alert(`บันทึกแล้ว: เก็บ ${data.kept.length} รูป`);
  else alert("ผิดพลาด: " + data.error);
});

document.querySelectorAll("#send-card button[data-mode]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    sendStatusEl.textContent = "กำลังส่ง...";
    const question = document.getElementById("send-question").value.trim();
    const res = await fetch(`/api/jobs/${jobId}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: btn.dataset.mode, question }),
    });
    const data = await res.json();
    if (res.ok) sendStatusEl.textContent = `ส่งแล้ว (${data.sent.mode}, รูป ${data.sent.slideCount} ภาพ) — รอ Claude อ่านจากแชทหลัก`;
    else sendStatusEl.textContent = "ส่งไม่สำเร็จ: " + data.error;
  });
});

// ── Queue status polling ─────────────────────────────────────────────────────
const queueCard    = document.getElementById("queue-card");
const queueActive  = document.getElementById("queue-active");
const queueList    = document.getElementById("queue-list");

function describeProgressShort(p) {
  if (!p) return "กำลังประมวลผล...";
  if (p.stage === "download_start" || p.stage === "download_progress") {
    return `ดาวน์โหลด ${p.pct ? p.pct : ""}...`;
  }
  if (p.stage === "audio_extract_start") return "แยกเสียง...";
  if (p.stage === "transcribe_start")    return "เริ่มถอดเสียง...";
  if (p.stage === "transcribe_progress") {
    return `ถอดเสียง ${p.pct ?? 0}% (${Math.round(p.end || 0)}/${Math.round(p.total || 0)} วินาที)`;
  }
  if (p.stage === "frames_start")    return "หาจุดเปลี่ยนสไลด์...";
  if (p.stage === "frames_progress") return `สแกนวิดีโอ ${p.pct}%`;
  return p.stage || "กำลังประมวลผล...";
}

function progressPct(p) {
  if (!p) return null;
  if (p.stage === "transcribe_progress" && p.total) return Math.round((p.end / p.total) * 100);
  if (p.stage === "frames_progress" && p.pct)       return Math.round(p.pct);
  if (p.stage === "download_progress" && p.pct)     return Math.round(p.pct);
  return null;
}

function renderQueue({ active, queued }) {
  const hasActivity = active || queued.length > 0;
  queueCard.classList.toggle("hidden", !hasActivity);

  // Active job
  if (active) {
    const pct = progressPct(active.progress);
    const barHtml = pct != null
      ? `<div class="qa-bar-wrap"><div class="qa-bar" style="width:${pct}%"></div></div>`
      : "";
    queueActive.innerHTML = `
      <div class="queue-active">
        <div class="qa-label">กำลังประมวลผล</div>
        <div class="qa-title" title="${active.title}">${active.title}</div>
        <div class="qa-progress">${describeProgressShort(active.progress)}${pct != null ? ` · ${pct}%` : ""}</div>
        ${barHtml}
      </div>`;
  } else {
    queueActive.innerHTML = "";
  }

  // Queued jobs
  if (queued.length) {
    queueList.innerHTML = queued.map(q => `
      <div class="queue-item">
        <span class="qi-pos">#${q.position}</span>
        <span class="qi-title" title="${q.title}">${q.title}</span>
        <span style="font-size:11px; color:#9aa1b2; white-space:nowrap;">รอคิว</span>
      </div>`).join("");
  } else {
    queueList.innerHTML = "";
  }
}

async function pollQueue() {
  try {
    const res = await fetch("/api/queue");
    if (res.ok) renderQueue(await res.json());
  } catch { /* server offline — ignore */ }
}

pollQueue();
setInterval(pollQueue, 3000);
// ────────────────────────────────────────────────────────────────────────────

const thresholdInput = document.getElementById("threshold-input");
const thresholdValueEl = document.getElementById("threshold-value");
thresholdInput.addEventListener("input", () => {
  thresholdValueEl.textContent = thresholdInput.value + "%";
});

document.getElementById("btn-rerender").addEventListener("click", async () => {
  const threshold = Number(thresholdInput.value) / 100;
  statusEl.textContent = "กำลัง re-render สไลด์ด้วย threshold ใหม่...";
  const res = await fetch(`/api/jobs/${jobId}/rerender-slides`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ threshold }),
  });
  const data = await res.json();
  if (!res.ok) {
    statusEl.textContent = "ผิดพลาด: " + data.error;
    return;
  }
  pollRerender();
});

function pollRerender() {
  const t = setInterval(async () => {
    const res = await fetch(`/api/jobs/${jobId}`);
    const data = await res.json();
    if (data.status === "error") {
      clearInterval(t);
      statusEl.textContent = "ผิดพลาด: " + data.error;
      return;
    }
    if (data.status === "done") {
      clearInterval(t);
      statusEl.textContent = "re-render เสร็จแล้ว ✅";
      lastResult.slides = data.result.slides;
      kept.clear();
      data.result.slides.forEach((s) => kept.add(s.index));
      renderGallery();
      slidesCard.classList.toggle("hidden", data.result.slides.length === 0);
      updateDriveUI(data);
      return;
    }
    statusEl.textContent = "กำลัง re-render... " + describeProgress(data.progress);
  }, 1200);
}
