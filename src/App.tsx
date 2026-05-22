import { useState, useEffect, useRef, useCallback } from "react";
import { invoke } from "@tauri-apps/api/tauri";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/api/dialog";
import { homeDir } from "@tauri-apps/api/path";

// ── Types ──────────────────────────────────────────────────────────────────

type Screen   = "loading" | "setup" | "main";
type JobStatus = "queued"|"downloading"|"merging"|"converting"|"done"|"error"|"cancelled";

interface Job {
  id: string; url: string; status: JobStatus;
  percent: number; speed: string; eta: string; message: string;
}
interface ProgressPayload {
  job_id: string; percent: number; speed: string;
  eta: string; message: string; status: string;
}
interface Tools { ytdlp: boolean; ffmpeg: boolean; }

const QUALITIES = [
  { value: "best",  label: "Best Quality (1080p+)" },
  { value: "1080p", label: "1080p" },
  { value: "720p",  label: "720p"  },
  { value: "480p",  label: "480p"  },
  { value: "360p",  label: "360p"  },
  { value: "audio", label: "Audio Only (MP3)" },
];

function uid() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }
function isUrl(s: string) {
  try { const u = new URL(s); return u.protocol==="http:"||u.protocol==="https:"; } catch { return false; }
}
function platform(url: string): "yt"|"ig"|"web" {
  if (url.includes("youtube.com")||url.includes("youtu.be")) return "yt";
  if (url.includes("instagram.com")) return "ig";
  return "web";
}
function shortUrl(url: string) {
  try {
    const u = new URL(url);
    const p = u.pathname.slice(0,38)+(u.pathname.length>38?"…":"");
    return u.hostname.replace("www.","")+p;
  } catch { return url.slice(0,55); }
}

// ── Root ───────────────────────────────────────────────────────────────────

export default function App() {
  const [screen, setScreen] = useState<Screen>("loading");
  const [tools,  setTools]  = useState<Tools>({ ytdlp: false, ffmpeg: false });

  const [jobs,      setJobs]      = useState<Job[]>([]);
  const [quality,   setQuality]   = useState("best");
  const [outputDir, setOutputDir] = useState("");
  const [ppCompat,  setPpCompat]  = useState(true);

  useEffect(() => {
    const saved = localStorage.getItem("outputDir");
    if (saved) {
      setOutputDir(saved);
    } else {
      homeDir().then(h => setOutputDir(h + "Downloads")).catch(() => {});
    }

    invoke<[boolean, boolean]>("check_tools").then(([y, f]) => {
      setTools({ ytdlp: y, ffmpeg: f });
      setScreen(y && f ? "main" : "setup");
    });

    const unsub = listen<ProgressPayload>("dl-progress", ({ payload }) => {
      if (payload.job_id === "__setup__") return;
      setJobs(prev => prev.map(j =>
        j.id === payload.job_id
          ? { ...j, percent: payload.percent, speed: payload.speed,
              eta: payload.eta, message: payload.message,
              status: payload.status as JobStatus }
          : j
      ));
    });
    return () => { unsub.then(f => f()); };
  }, []);

  const handleSetupDone = () => {
    setTools({ ytdlp: true, ffmpeg: true });
    setScreen("main");
  };

  if (screen === "loading") return <LoadingScreen />;
  if (screen === "setup")
    return <SetupScreen tools={tools} onDone={handleSetupDone} />;
  return (
    <MainScreen
      jobs={jobs} setJobs={setJobs}
      quality={quality} setQuality={setQuality}
      outputDir={outputDir} setOutputDir={setOutputDir}
      ppCompat={ppCompat} setPpCompat={setPpCompat}
    />
  );
}

// ── LoadingScreen ──────────────────────────────────────────────────────────

function LoadingScreen() {
  return (
    <div className="loading-screen">
      <div className="spinner" />
    </div>
  );
}

// ── SetupScreen ────────────────────────────────────────────────────────────

function SetupScreen({ tools, onDone }: { tools: Tools; onDone: () => void }) {
  const [busy,    setBusy]    = useState(false);
  const [percent, setPercent] = useState(0);
  const [message, setMessage] = useState("");
  const [localTools, setLocalTools] = useState(tools);
  const [finished, setFinished] = useState(false);
  const [error,   setError]   = useState("");

  const allReady = localTools.ytdlp && localTools.ffmpeg;

  useEffect(() => {
    if (allReady) return;
    const unsub = listen<ProgressPayload>("dl-progress", ({ payload }) => {
      if (payload.job_id !== "__setup__") return;
      setPercent(payload.percent);
      setMessage(payload.message);
      if (payload.status === "setup_done") {
        setLocalTools({ ytdlp: true, ffmpeg: true });
        setFinished(true);
        setTimeout(onDone, 1800);
      }
    });
    return () => { unsub.then(f => f()); };
  }, [allReady, onDone]);

  const handleInstall = async () => {
    setBusy(true); setError(""); setPercent(0);
    setMessage("Preparing install...");
    try { await invoke("download_tools"); }
    catch (e) { setError(String(e)); setBusy(false); }
  };

  return (
    <div className="setup-screen">
      <div className="setup-card">

        <div className="setup-logo">
          <svg width="36" height="36" fill="none" viewBox="0 0 24 24">
            <path d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M8 12l4 4 4-4M12 4v12"
              stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>

        <h1 className="setup-title">Video Downloader</h1>
        <p className="setup-subtitle">YouTube · Instagram</p>

        <div className="setup-divider" />

        <p className="setup-desc">
          {allReady ? "All tools are ready." : "Required tools need to be installed before use."}
        </p>

        <div className="setup-list">
          <SetupItem
            label="yt-dlp"
            desc="Video download engine"
            ok={localTools.ytdlp}
            installing={busy && !localTools.ytdlp}
          />
          <SetupItem
            label="ffmpeg"
            desc="Video conversion / Premiere Pro compatibility"
            ok={localTools.ffmpeg}
            installing={busy && localTools.ytdlp && !localTools.ffmpeg}
          />
        </div>

        {busy && (
          <div className="setup-progress">
            <div className="setup-bar-wrap">
              <div className="setup-bar" style={{ width: `${percent}%` }} />
            </div>
            <p className="setup-progress-msg">{message}</p>
          </div>
        )}

        {error && <p className="setup-error">{error}</p>}

        {finished ? (
          <div className="setup-done">
            <svg width="18" height="18" fill="none" viewBox="0 0 24 24">
              <path d="M20 6L9 17l-5-5" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            Installation complete — starting shortly
          </div>
        ) : allReady ? (
          <button className="setup-btn" onClick={onDone}>Get Started →</button>
        ) : (
          <button className="setup-btn" onClick={handleInstall} disabled={busy}>
            {busy ? "Installing..." : "Auto Install"}
          </button>
        )}

        <p className="setup-note">
          yt-dlp · ffmpeg are saved to the app folder<br/>and won't need to be reinstalled.
        </p>
      </div>
    </div>
  );
}

function SetupItem({ label, desc, ok, installing }:
  { label: string; desc: string; ok: boolean; installing: boolean }) {
  return (
    <div className={`setup-item ${ok ? "ok" : installing ? "active" : "pending"}`}>
      <div className="setup-item-icon">
        {ok
          ? <svg width="13" height="13" fill="none" viewBox="0 0 24 24">
              <path d="M20 6L9 17l-5-5" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          : installing
          ? <div className="mini-spinner" />
          : <div className="item-dot" />
        }
      </div>
      <div>
        <strong>{label}</strong>
        <span>{desc}</span>
      </div>
    </div>
  );
}

// ── MainScreen ─────────────────────────────────────────────────────────────

interface MainProps {
  jobs: Job[]; setJobs: React.Dispatch<React.SetStateAction<Job[]>>;
  quality: string; setQuality: (v: string) => void;
  outputDir: string; setOutputDir: (v: string) => void;
  ppCompat: boolean; setPpCompat: (v: boolean) => void;
}

function MainScreen({ jobs, setJobs, quality, setQuality, outputDir, setOutputDir, ppCompat, setPpCompat }: MainProps) {
  const [urlInput, setUrlInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const startJob = useCallback((job: Job, q: string, dir: string, pp: boolean) => {
    invoke("download_video", {
      jobId: job.id, url: job.url, quality: q,
      outputDir: dir, premiereCompat: pp,
    }).catch(e => setJobs(prev => prev.map(j =>
      j.id === job.id ? { ...j, status: "error", message: String(e) } : j
    )));
  }, [setJobs]);

  const addUrls = useCallback((raw: string) => {
    const urls = raw.split(/[\n\r\s]+/).filter(isUrl);
    if (!urls.length) return;
    const newJobs: Job[] = urls.map(url => ({
      id: uid(), url, status: "downloading",
      percent: 0, speed: "", eta: "", message: "Starting...",
    }));
    setJobs(prev => [...prev, ...newJobs]);
    newJobs.forEach(j => startJob(j, quality, outputDir, ppCompat));
    setUrlInput("");
  }, [quality, outputDir, ppCompat, startJob, setJobs]);

  const handleAdd = () => { if (urlInput.trim()) addUrls(urlInput); };

  const handlePaste = async () => {
    try { const t = await navigator.clipboard.readText(); if (t) setUrlInput(t); }
    catch { inputRef.current?.focus(); }
  };

  const handleInputPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (text.split(/[\n\r]+/).filter(isUrl).length > 1) {
      e.preventDefault(); addUrls(text);
    }
  };

  const handleBrowse = async () => {
    const sel = await open({ directory: true, multiple: false, defaultPath: outputDir });
    if (typeof sel === "string") {
      setOutputDir(sel);
      localStorage.setItem("outputDir", sel);
    }
  };

  const cancelJob = (id: string) => {
    invoke("cancel_job", { jobId: id });
    setJobs(prev => prev.map(j =>
      j.id === id ? { ...j, status: "cancelled", message: "Cancelled" } : j
    ));
  };
  const cancelAll = () => {
    invoke("cancel_all");
    setJobs(prev => prev.map(j =>
      ["downloading","merging","converting","queued"].includes(j.status)
        ? { ...j, status: "cancelled", message: "Cancelled" } : j
    ));
  };
  const clearDone = () =>
    setJobs(prev => prev.filter(j => !["done","error","cancelled"].includes(j.status)));

  const activeCount = jobs.filter(j => ["downloading","merging","converting","queued"].includes(j.status)).length;
  const doneCount   = jobs.filter(j => ["done","error","cancelled"].includes(j.status)).length;

  return (
    <div className="app">
      <header className="header">
        <svg width="17" height="17" fill="none" viewBox="0 0 24 24">
          <path d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M8 12l4 4 4-4M12 4v12"
            stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
        <span className="header-title">Video Downloader</span>
        <span className="header-sep" />
        <span className="header-sub">YouTube · Instagram</span>
      </header>

      <div className="body">
        <div className={`url-box${isUrl(urlInput) ? " valid" : urlInput ? " invalid" : ""}`}>
          <span className="url-icon">
            <svg width="14" height="14" fill="none" viewBox="0 0 24 24">
              <path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
              <path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
            </svg>
          </span>
          <input
            ref={inputRef}
            className="url-input"
            placeholder="Paste URL (separate multiple URLs with newlines)"
            value={urlInput}
            onChange={e => setUrlInput(e.target.value)}
            onKeyDown={e => e.key === "Enter" && handleAdd()}
            onPaste={handleInputPaste}
            spellCheck={false}
          />
          {urlInput && <button className="url-clear" onClick={() => setUrlInput("")}>×</button>}
          <button className="url-paste-btn" onClick={handlePaste}>
            <svg width="13" height="13" fill="none" viewBox="0 0 24 24">
              <rect x="9" y="2" width="13" height="13" rx="2" stroke="currentColor" strokeWidth="2"/>
              <path d="M5 6H4a2 2 0 00-2 2v12a2 2 0 002 2h12a2 2 0 002-2v-1" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
            </svg>
            Paste
          </button>
          <button className="url-add-btn" onClick={handleAdd} disabled={!isUrl(urlInput)}>Add</button>
        </div>

        <div className="settings-row">
          <div className="sg">
            <label className="sg-label">Quality</label>
            <select className="sg-select" value={quality} onChange={e => setQuality(e.target.value)}>
              {QUALITIES.map(q => <option key={q.value} value={q.value}>{q.label}</option>)}
            </select>
          </div>

          <div className="sg sg-folder">
            <label className="sg-label">Save to</label>
            <div className="folder-row">
              <input className="folder-input" readOnly value={outputDir} title={outputDir} />
              <button className="btn-sm ghost" onClick={handleBrowse}>Browse</button>
              <button className="btn-sm ghost icon" onClick={() => invoke("open_in_explorer", { path: outputDir })} title="Open folder">
                <svg width="13" height="13" fill="none" viewBox="0 0 24 24">
                  <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"/>
                </svg>
              </button>
            </div>
          </div>

          <div className="sg">
            <label className="sg-label">Post-process</label>
            <button className={`pp-btn${ppCompat ? " on" : ""}`} onClick={() => setPpCompat(!ppCompat)}
              title="Prevent Premiere Pro echo (VFR→CFR + AAC re-encode)">
              <span className="pp-dot" />
              {ppCompat ? "PP Compat ON" : "PP Compat OFF"}
            </button>
          </div>
        </div>

        {jobs.length > 0 && (
          <div className="queue-hd">
            <span className="queue-title">
              Queue
              {activeCount > 0 && <span className="queue-badge active">{activeCount}</span>}
              {doneCount   > 0 && <span className="queue-badge done">{doneCount}</span>}
            </span>
            <div className="queue-acts">
              {doneCount > 0 && <button className="btn-xs ghost" onClick={clearDone}>Clear Done</button>}
              {activeCount > 0 && <button className="btn-xs danger" onClick={cancelAll}>Cancel All</button>}
            </div>
          </div>
        )}

        <div className="queue">
          {jobs.length === 0 ? (
            <div className="queue-empty">
              <svg width="38" height="38" fill="none" viewBox="0 0 24 24" opacity=".2">
                <path d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M8 12l4 4 4-4M12 4v12"
                  stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              <p>Paste a URL to start downloading</p>
              <p className="empty-sub">Paste multiple URLs at once to download simultaneously</p>
            </div>
          ) : (
            jobs.map(job => <JobCard key={job.id} job={job} onCancel={cancelJob} />)
          )}
        </div>
      </div>

      <footer className="footer">
        <span className="footer-note">yt-dlp · ffmpeg installed</span>
      </footer>
    </div>
  );
}

// ── JobCard ────────────────────────────────────────────────────────────────

function JobCard({ job, onCancel }: { job: Job; onCancel: (id: string) => void }) {
  const isActive = ["downloading","merging","converting"].includes(job.status);
  const isIndet  = ["merging","converting"].includes(job.status);
  const barColor =
    job.status==="done"      ? "var(--green)" :
    job.status==="error"||job.status==="cancelled" ? "var(--red)" :
    job.status==="converting"? "var(--yellow)" : "var(--accent)";

  const BADGE: Record<JobStatus,[string,string]> = {
    queued:      ["Queued",      "b-idle"],
    downloading: ["Downloading", "b-act"],
    merging:     ["Merging",     "b-act"],
    converting:  ["Converting",  "b-warn"],
    done:        ["Done",        "b-done"],
    error:       ["Error",       "b-err"],
    cancelled:   ["Cancelled",   "b-err"],
  };
  const [blabel, bcls] = BADGE[job.status] ?? ["?","b-idle"];
  const p = platform(job.url);

  return (
    <div className={`job ${job.status}`}>
      <span className={`pf pf-${p}`}>
        {p==="yt" && <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M23.5 6.2a3 3 0 00-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 00.5 6.2C0 8.1 0 12 0 12s0 3.9.5 5.8a3 3 0 002.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 002.1-2.1C24 15.9 24 12 24 12s0-3.9-.5-5.8zM9.75 15.6V8.4l6.25 3.6-6.25 3.6z"/></svg>}
        {p==="ig" && <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z"/></svg>}
        {p==="web" && <svg width="11" height="11" fill="none" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2"/><path d="M2 12h20M12 2a15.3 15.3 0 010 20M12 2a15.3 15.3 0 000 20" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>}
      </span>

      <div className="job-main">
        <div className="job-top">
          <span className="job-url">{shortUrl(job.url)}</span>
          <span className={`badge ${bcls}`}>{blabel}</span>
        </div>
        <div className="job-bar-bg">
          <div className={`job-bar${isIndet?" indet":""}`}
            style={{ width: isIndet ? undefined : `${job.percent}%`, background: barColor }} />
        </div>
        <div className="job-bottom">
          <span className="job-msg">{job.message}</span>
          <span className="job-stats">
            {job.speed && job.speed!=="Unknown" && job.speed}
            {job.eta && job.eta!=="Unknown" && job.eta!=="00:00" && ` · ${job.eta}`}
            {!isIndet && job.percent>0 && job.percent<100 && ` · ${job.percent.toFixed(1)}%`}
          </span>
        </div>
      </div>

      {isActive && (
        <button className="job-cancel" onClick={() => onCancel(job.id)} title="Cancel">
          <svg width="11" height="11" fill="none" viewBox="0 0 24 24">
            <path d="M18 6L6 18M6 6l12 12" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"/>
          </svg>
        </button>
      )}
      {job.status==="done" && (
        <span className="job-done-icon">
          <svg width="13" height="13" fill="none" viewBox="0 0 24 24">
            <path d="M20 6L9 17l-5-5" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </span>
      )}
    </div>
  );
}
