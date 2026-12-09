import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const IDLE_EXPIRE_MS = 25000;

/**
 * Dispatcharr-style On-Demand FFmpeg Web-Remux Previewer.
 * Converts raw MPEG-TS / AC3 / non-browser Live TV streams into browser-playable HLS (AAC audio)
 * on demand inside a private temp directory, automatically shutting down 25s after last poll.
 */
export class WebRemuxManager {
  constructor({ config, logActivity = null }) {
    this.config = config;
    this.logActivity = logActivity;
    // Map<sourceId, { dir, proc, lastTouch, readyPromise, cancelPoll }>
    this.sessions = new Map();
    this.sweeper = setInterval(() => this._sweepIdle(), 8000);
    this.sweeper.unref?.();
  }

  _sweepIdle() {
    const now = Date.now();
    for (const [sid, s] of this.sessions.entries()) {
      if (now - s.lastTouch > IDLE_EXPIRE_MS) {
        this.stop(sid);
      }
    }
  }

  stop(sourceId, { sync = false } = {}) {
    const key = String(sourceId);
    const s = this.sessions.get(key);
    if (!s) return;
    this.sessions.delete(key);
    try {
      s.cancelPoll?.();
    } catch {
      // ignore
    }
    try {
      s.proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    if (sync) {
      try { s.proc.kill('SIGKILL'); } catch { /* ignore */ }
      try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch { /* ignore */ }
      return;
    }
    const killTimer = setTimeout(() => {
      if (s.proc.exitCode === null && s.proc.signalCode === null) {
        try { s.proc.kill('SIGKILL'); } catch { /* ignore */ }
      }
      try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }, 600);
    killTimer.unref?.();
  }

  stopAll({ sync = false } = {}) {
    clearInterval(this.sweeper);
    for (const sid of [...this.sessions.keys()]) {
      this.stop(sid, { sync });
    }
  }

  async ensureSession(sourceId, localStreamUrl) {
    const key = String(sourceId);
    const existing = this.sessions.get(key);
    if (existing) {
      existing.lastTouch = Date.now();
      await existing.readyPromise;
      return existing;
    }

    // Limit max simultaneous web remux sessions to 2 so CPU stays low
    if (this.sessions.size >= 2) {
      const oldestKey = [...this.sessions.entries()].sort((a, b) => a[1].lastTouch - b[1].lastTouch)[0]?.[0];
      if (oldestKey) this.stop(oldestKey);
    }

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `doc-iptv-remux-${key}-`));
    const playlistPath = path.join(dir, 'index.m3u8');
    const segPattern = path.join(dir, 'seg_%04d.ts');

    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-protocol_whitelist', 'http,tcp,crypto',
      '-reconnect', '1',
      '-reconnect_streamed', '1',
      '-reconnect_delay_max', '3',
      '-i', localStreamUrl,
      '-map', '0:v:0?',
      '-map', '0:a:0?',
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-ac', '2',
      '-b:a', '128k',
      '-f', 'hls',
      '-hls_time', '2',
      '-hls_list_size', '5',
      '-hls_flags', 'delete_segments+append_list',
      '-hls_segment_filename', segPattern,
      playlistPath
    ];

    const ffmpegBin = this.config?.ffmpegPath || 'ffmpeg';
    const proc = spawn(ffmpegBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderrTail = '';
    let spawnErr = null;
    let procClosed = false;
    let wakePoll = null;

    proc.stderr?.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-400);
    });

    const session = {
      dir,
      playlistPath,
      proc,
      lastTouch: Date.now(),
      readyPromise: null,
      cancelPoll: null
    };

    const cleanupOnEnd = () => {
      if (this.sessions.get(key) === session) {
        this.sessions.delete(key);
        const t = setTimeout(() => {
          try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        }, 800);
        t.unref?.();
      }
    };

    proc.on('error', (err) => {
      spawnErr = err;
      wakePoll?.();
      cleanupOnEnd();
    });

    proc.on('close', () => {
      procClosed = true;
      wakePoll?.();
      cleanupOnEnd();
    });

    // Register the session BEFORE polling so the initial synchronous poll sees this session as active.
    this.sessions.set(key, session);

    session.readyPromise = new Promise((resolve, reject) => {
      const deadline = Date.now() + 12000;
      let timer = null;
      let settled = false;

      const finish = (err) => {
        if (settled) return;
        settled = true;
        wakePoll = null;
        if (timer) clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };

      session.cancelPoll = () => finish(new Error('Web remux session stopped'));

      const poll = () => {
        if (settled) return;
        if (spawnErr) {
          finish(new Error(`Could not spawn ${ffmpegBin}: ${spawnErr.message}`));
          this.stop(key);
          return;
        }
        if (procClosed || this.sessions.get(key) !== session) {
          finish(new Error(stderrTail.trim() || `FFmpeg exited (${proc.exitCode ?? proc.signalCode})`));
          if (this.sessions.get(key) === session) this.stop(key);
          return;
        }
        try {
          if (fs.existsSync(playlistPath) && fs.statSync(playlistPath).size > 20) {
            finish(null);
            return;
          }
        } catch {
          // Ignore transient ENOENT during FFmpeg atomic playlist rename
        }
        if (Date.now() > deadline) {
          finish(new Error('FFmpeg web remux timed out waiting for HLS segments'));
          this.stop(key);
          return;
        }
        if (timer) clearTimeout(timer);
        timer = setTimeout(poll, 250);
      };
      wakePoll = poll;
      poll();
    });

    this.logActivity?.(`Started on-demand FFmpeg Web-Remux preview for source #${key}`, 'info');
    try {
      await session.readyPromise;
    } catch (err) {
      if (this.sessions.get(key) === session) this.stop(key);
      throw err;
    }
    return session;
  }

  getSegmentPath(sourceId, filename) {
    const key = String(sourceId);
    const s = this.sessions.get(key);
    if (!s) return null;
    const safe = path.basename(String(filename || ''));
    if (!/^seg_\d+\.ts$/.test(safe)) return null;
    s.lastTouch = Date.now();
    const full = path.resolve(s.dir, safe);
    if (!full.startsWith(path.resolve(s.dir) + path.sep) || !fs.existsSync(full)) return null;
    return full;
  }
}
