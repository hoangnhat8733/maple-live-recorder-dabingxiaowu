const { app, BrowserWindow, Menu, session, ipcMain, shell } = require('electron');
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } = require('node:fs');
const { open, rename } = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const inMacBundle = process.platform === 'darwin'
  && path.relative(process.resourcesPath, __dirname) === 'app';
const root = inMacBundle
  ? path.resolve(process.execPath, '../../../..')
  : path.resolve(__dirname, '..');
const output = path.join(root, '录制文件');
const collector = readFileSync(path.join(__dirname, 'collector.js'), 'utf8');
const platforms = {
  douyin: { name: '抖音', domain: 'douyin.com', hint: 'live.douyin.com/房间号' },
  kuaishou: { name: '快手', domain: 'kuaishou.com', hint: 'live.kuaishou.com/u/主播号' }
};
const slots = new Map(Object.keys(platforms).map((key) => [key, { key, phase: 'idle', count: 0 }]));
const now = () => performance.timeOrigin + performance.now();
const iso = (timestamp) => new Date(timestamp).toISOString();
const timestamp = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit'
});
const recorderWindows = new Map();
let dashboard;
let quitting = false;

app.setName('直播录制');

function timecode(milliseconds) {
  const value = Math.max(0, Math.round(milliseconds));
  const units = [Math.floor(value / 3600000), Math.floor(value / 60000) % 60, Math.floor(value / 1000) % 60];
  return units.map((unit) => String(unit).padStart(2, '0')).join(':') + '.' + String(value % 1000).padStart(3, '0');
}

function publicState() {
  return Object.fromEntries([...slots].map(([key, slot]) => [key, {
    phase: slot.phase,
    hasRoom: !!slot.room && !slot.room.isDestroyed(),
    address: slot.address,
    title: slot.title,
    playing: slot.playing,
    muted: slot.muted,
    chatArea: slot.chatArea,
    metrics: slot.metrics,
    initialViews: slot.initialViews,
    status: slot.status,
    folder: slot.folder,
    count: slot.count,
    lastComment: slot.lastComment,
    startedAt: slot.record?.startedAt,
    savedDuration: slot.savedDuration
  }]));
}

function publish() {
  if (dashboard && !dashboard.isDestroyed()) dashboard.webContents.send('dashboard:update', publicState());
}

function restrictPermissions(ses, allowCapture = false) {
  ses.setPermissionRequestHandler((contents, permission, callback) => {
    callback(allowCapture && permission === 'display-capture' && !!contents && recorderWindows.has(contents.id));
  });
  ses.setPermissionCheckHandler((contents, permission) => {
    return allowCapture && permission === 'display-capture' && !!contents && recorderWindows.has(contents.id);
  });
}

function roomURL(value, key) {
  const { name, domain, hint } = platforms[key];
  const candidate = String(value || '').match(/https?:\/\/[^\s<>"，。！、）》）]+/i)?.[0]
    || 'https://' + String(value || '').trim();
  let url;
  try { url = new URL(candidate); } catch { throw new Error('请输入' + name + '直播间链接，如 ' + hint); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
      || !(url.hostname === domain || url.hostname.endsWith('.' + domain))) {
    throw new Error('请粘贴' + name + '的 HTTPS 直播间链接。');
  }
  return url;
}

function isLiveRoom(slot) {
  try {
    const url = roomURL(slot.room.webContents.getURL(), slot.key);
    if (slot.key === 'douyin') {
      return (url.hostname === 'live.douyin.com' && /^\/[\w.-]+\/?$/.test(url.pathname))
        || /^\/live\/[\w.-]+\/?$/.test(url.pathname);
    }
    return url.hostname === 'live.kuaishou.com' && /^\/u\/[\w-]+(?:\/[\w-]+)?\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

function safePage(url) {
  try { return new URL(url).protocol === 'https:'; } catch { return false; }
}

function script(slot, expression) {
  const contents = slot.room?.webContents;
  if (!contents || contents.isDestroyed()) return Promise.reject(new Error('直播窗口未打开。'));
  return contents.executeJavaScriptInIsolatedWorld(1001, [{ code: collector + '\n' + expression }]);
}

async function inspect(slot, forceCounters = false) {
  if (slot.inspectTask) {
    if (!forceCounters) return slot.inspectTask;
    while (slot.inspectTask) await slot.inspectTask;
  }
  const room = slot.room;
  if (!room || room.isDestroyed() || room.webContents.isLoadingMainFrame() || !isLiveRoom(slot)) return;
  const record = slot.record;
  const readCounters = forceCounters || now() - (slot.lastCounter || 0) >= 5000;
  slot.inspectTask = (async () => {
    let data;
    try {
      data = await script(slot, 'liveCollector.inspect(' + readCounters + ')');
    } catch {
      return; // The page may be navigating.
    }
    if (slot.room !== room || room.isDestroyed()) return;
    slot.title = data.title;
    slot.playing = data.playing;
    slot.muted = data.muted;
    slot.chatArea = data.chatArea;
    slot.initialViews = data.initialViews;
    slot.issue = data.issue;
    if (slot.phase === 'preview') {
      slot.status = data.issue || '直播间打开后，确认画面正常并开启声音。';
    }
    if (readCounters) {
      slot.metrics = data.metrics;
      slot.lastCounter = now();
    }
    if (!record || !record.handle || !record.startedAt || record.finalized || slot.phase === 'starting') return;
    try {
      for (const { observedAt, sender, text } of data.comments) {
        if (observedAt < record.startedAt) continue;
        addEvent(record, 'comment', observedAt, { sender, text }, record.comments, [sender, text]);
        slot.count++;
        slot.lastComment = { sender, text };
      }
      if (data.metrics) {
        const { online, likes, views } = data.metrics;
        saveMetrics(record, { online, likes, views }, '网页实时', now());
        if (!record.initialViewsSaved && views === null && data.initialViews) {
          record.initialViewsSaved = true;
          const { value, loadedAt } = data.initialViews;
          saveMetrics(record, { online: null, likes: null, views: value }, '网页打开时的快照', now(), loadedAt);
        }
      }
      if (data.ended && slot.phase === 'recording') void stop(slot, '直播已结束，录像已保存。');
    } catch (error) {
      record.dataError = '弹幕或指标写入失败：' + error.message;
      slot.status = record.dataError;
      void stop(slot);
    }
  })();
  try {
    await slot.inspectTask;
  } finally {
    slot.inspectTask = null;
    publish();
  }
}

function csv(values) {
  return values.map((value) => {
    let text = String(value ?? '');
    if (/^[\s\u0000-\u001f]*[=+@-]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  }).join(',') + '\r\n';
}

function addEvent(record, type, time, payload, file, values) {
  const elapsedMs = Math.max(0, Math.round(time - record.startedAt));
  const observedAt = iso(time);
  const videoTime = timecode(elapsedMs);
  appendFileSync(record.timeline, JSON.stringify({ type, observedAt, elapsedMs, videoTime, ...payload }) + '\n');
  appendFileSync(file, csv([observedAt, elapsedMs, videoTime, ...values]));
}

function saveMetrics(record, { online, likes, views }, source, timestamp, capturedAt = timestamp) {
  const sourceTime = iso(capturedAt);
  addEvent(record, 'metrics', timestamp, { online, likes, views, source, sourceTime },
    record.metrics, [online, likes, views, source, sourceTime]);
}

async function openRoom(slot, address) {
  if (slot.record || ['starting', 'stopping'].includes(slot.phase)) throw new Error('请先停止当前录制。');
  const url = roomURL(address, slot.key);
  if (!slot.room || slot.room.isDestroyed()) {
    const partition = 'persist:room-' + slot.key;
    restrictPermissions(session.fromPartition(partition));
    const room = new BrowserWindow({
      width: 1160, height: 800, minWidth: 650, minHeight: 470,
      title: platforms[slot.key].name + '直播间', backgroundColor: '#11121a',
      webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
    });
    slot.room = room;
    room.webContents.setWindowOpenHandler(({ url: target, referrer }) => {
      if (safePage(target)) setImmediate(() => {
        if (!room.isDestroyed() && !slot.record) void room.loadURL(target, { httpReferrer: referrer }).catch(() => {});
      });
      return { action: 'deny' };
    });
    room.webContents.on('will-navigate', (event) => {
      if (!safePage(event.url) || slot.record) event.preventDefault();
    });
    room.webContents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      if (slot.record && slot.phase === 'recording') void stop(slot, '直播页面已跳转，已保存跳转前的录像。');
      slot.playing = false;
      slot.metrics = null;
      slot.initialViews = null;
      slot.issue = null;
      slot.lastCounter = 0;
      publish();
    });
    room.webContents.on('page-title-updated', (_, title) => { slot.title = title; publish(); });
    room.on('close', (event) => {
      if (!slot.record) return;
      event.preventDefault();
      void stop(slot, '直播窗口已关闭，已保存录制。').then(() => {
        if (!room.isDestroyed()) room.destroy();
      });
    });
    room.on('closed', () => {
      slot.room = null;
      slot.playing = false;
      slot.muted = null;
      slot.chatArea = false;
      if (slot.phase === 'preview') slot.phase = 'idle';
      publish();
    });
  }
  slot.phase = 'preview';
  slot.status = '直播间打开后，确认画面正常并开启声音。';
  slot.playing = false;
  slot.metrics = null;
  slot.initialViews = null;
  slot.issue = null;
  slot.title = '';
  slot.address = url.href;
  slot.room.show();
  publish();
  try {
    const current = slot.room.webContents.getURL();
    const referrer = safePage(current) && new URL(current).origin === url.origin ? current : undefined;
    await slot.room.loadURL(url.href, { httpReferrer: referrer });
    await inspect(slot, true);
  } catch (error) {
    if (!/ERR_ABORTED|Object has been destroyed/.test(error.message)) {
      slot.status = '网页打开失败，请检查链接或网络后重试。';
      publish();
    }
  }
}

function sessionMetadata(record, status, endedAt = null, reason = null) {
  const data = {
    version: 1,
    platform: record.key,
    roomUrl: record.roomUrl,
    title: record.title,
    status,
    videoFile: path.basename(status === 'complete' ? record.video : record.partial),
    mimeType: record.info.mimeType,
    audioTrack: record.info.audioTrack,
    dimensions: { width: record.info.video?.width, height: record.info.video?.height },
    startedAt: iso(record.startedAt),
    endedAt: endedAt ? iso(endedAt) : null,
    elapsedMs: endedAt ? Math.round(endedAt - record.startedAt) : null,
    timeAlignment: 'elapsedMs 与 videoTime 从录像开头 00:00:00.000 起算。observedAt 是工具采集时刻（UTC），可用于跨平台对齐。',
    metricsSource: '网页实时采样、网页打开时的快照或手动补记。sourceTime 是指标原始采集时间。空值表示此条记录未取得该指标。单位和简写按网页保留。',
    commentsSource: '直播间网页在录制期间显示的新弹幕。',
    reason
  };
  writeFileSync(record.metadata, JSON.stringify(data, null, 2) + '\n');
}

function createRecord(slot) {
  return {
    key: slot.key,
    roomUrl: slot.room.webContents.getURL().split(/[?#]/)[0],
    title: slot.title || platforms[slot.key].name + '直播',
    done: null,
    bytes: 0,
    finalized: false
  };
}

async function start(slot) {
  if (slot.record || slot.phase === 'starting') return;
  if (!isLiveRoom(slot)) throw new Error('请在直播窗口进入具体直播间，再点开始录制。');
  slot.phase = 'starting';
  slot.savedDuration = null;
  slot.status = '正在检查直播画面…';
  publish();
  let record;
  try {
    await inspect(slot, true);
    if (!slot.playing) throw new Error(slot.issue || '还没有播放中的直播画面。请查看直播窗口并开始播放。');
    record = createRecord(slot);
    slot.record = record;
    record.done = new Promise((resolve) => { record.resolve = resolve; });
    const recorder = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'recorder-preload.js'), sandbox: true, contextIsolation: true,
        nodeIntegration: false, backgroundThrottling: false
      }
    });
    record.window = recorder;
    recorderWindows.set(recorder.webContents.id, slot);
    const recorderId = recorder.webContents.id;
    recorder.webContents.on('render-process-gone', () => void finalize(slot, record, '录制进程中断。'));
    recorder.on('closed', () => {
      recorderWindows.delete(recorderId);
      if (!record.finalized) void finalize(slot, record, '录制进程已关闭。');
    });
    await recorder.loadFile(path.join(__dirname, 'recorder.html'));
    await script(slot, 'liveCollector.start()');
    const info = await recorder.webContents.executeJavaScript('captureStart()', true);
    record.startedAt = info.startedAt;
    if (record.finalized || slot.phase === 'stopping') return;
    sessionMetadata(record, 'recording');
    slot.phase = 'recording';
    slot.status = info.audioTrack ? '正在保存直播窗口的画面和声音。' : '正在录制画面，未获取直播声音轨。';
    slot.count = 0;
    slot.lastComment = null;
    slot.folder = record.folder;
    await inspect(slot, true);
  } catch (error) {
    if (record) await finalize(slot, record, error.message);
    else {
      slot.phase = slot.room ? 'preview' : 'idle';
      slot.status = error.message;
    }
  } finally {
    publish();
  }
}

async function finalize(slot, record, error = '') {
  if (record.finalized) return record.done;
  record.finalized = true;
  try {
    clearTimeout(record.stopTimeout);
    if (record.handle) {
      await record.handle.sync();
      await record.handle.close();
      record.handle = null;
    }
    if (record.folder) {
      const problem = error || record.dataError || (record.bytes ? '' : '未写入录像，请检查直播是否正常播放。');
      const complete = !problem;
      if (complete) await rename(record.partial, record.video);
      const stoppedAt = record.stoppedAt || now();
      sessionMetadata(record, complete ? 'complete' : 'partial', stoppedAt, problem || record.note);
      slot.savedDuration = stoppedAt - record.startedAt;
      slot.folder = record.folder;
      slot.phase = complete ? 'saved' : 'error';
      slot.status = complete ? record.note || '已保存录像、弹幕和数据。' : problem;
    } else {
      slot.phase = 'error';
      slot.status = error || '未能启动录像。';
    }
  } catch (exception) {
    if (record.handle) await record.handle.close().catch(() => {});
    slot.phase = 'error';
    slot.status = '保存时出错：' + exception.message;
  } finally {
    if (record.window && !record.window.isDestroyed()) record.window.destroy();
    if (slot.room && !slot.room.isDestroyed()) void script(slot, 'liveCollector.stop()').catch(() => {});
    slot.record = null;
    record.resolve();
    publish();
  }
}

async function stop(slot, note = '') {
  const record = slot.record;
  if (!record) return;
  if (!record.stopTimeout && !record.finalized) {
    record.note = note;
    slot.phase = 'stopping';
    slot.status = '正在写入最后一段录像…';
    publish();
    record.stopTimeout = setTimeout(() => void finalize(slot, record, '封存超时，已保留部分录像。'), 15000);
    try {
      await inspect(slot, true);
      record.stoppedAt = now();
      await record.window.webContents.executeJavaScript('captureStop()');
    } catch (error) {
      await finalize(slot, record, error.message);
    }
  }
  await record.done;
}

function trustedDashboard(event) {
  if (!dashboard || event.sender !== dashboard.webContents || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('无权操作录制控制台。');
  }
}

function dashboardCall(name, fn) {
  ipcMain.handle('dashboard:' + name, async (event, platform, ...args) => {
    trustedDashboard(event);
    try {
      return { data: await fn(slots.get(platform), ...args) };
    } catch (error) {
      return { error: error.message };
    }
  });
}

function trustedRecorder(event) {
  const record = recorderWindows.get(event.sender.id)?.record;
  if (!record || event.senderFrame !== event.sender.mainFrame || record.finalized) throw new Error('录制已结束。');
  return record;
}

ipcMain.handle('record:started', async (event, info) => {
  const record = trustedRecorder(event);
  if (record.handle) throw new Error('录像已启动。');
  record.info = info;
  record.startedAt = info.startedAt;
  const title = record.title.replace(/[\\/:"*?<>|\x00-\x1f]/g, '').trim().slice(0, 65);
  const folderName = timestamp.format(info.startedAt).replaceAll(':', '-').replace(' ', '_');
  mkdirSync(output, { recursive: true });
  record.folder = mkdtempSync(path.join(output, folderName + '_' + platforms[record.key].name + '_' + title + '_'));
  const ext = info.mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
  record.video = path.join(record.folder, '录像.' + ext);
  record.partial = path.join(record.folder, '录像-未封存.' + ext);
  record.comments = path.join(record.folder, '弹幕.csv');
  record.metrics = path.join(record.folder, '数据.csv');
  record.timeline = path.join(record.folder, '时间线.jsonl');
  record.metadata = path.join(record.folder, '场次.json');
  writeFileSync(record.comments, '\ufeff' + csv(['采集时间 UTC', '录像毫秒', '录像时间', '观众', '弹幕']));
  writeFileSync(record.metrics, '\ufeff' + csv(['记录时间 UTC', '录像毫秒', '录像时间', '在线人数', '点赞', '累计观看', '来源', '来源时间 UTC']));
  writeFileSync(record.timeline, '');
  record.handle = await open(record.partial, 'wx');
  sessionMetadata(record, 'recording');
});

ipcMain.handle('record:append', async (event, bytes) => {
  const record = trustedRecorder(event);
  const buffer = Buffer.from(bytes);
  if (!buffer.length || !record.handle) throw new Error('录像文件未建立。');
  await record.handle.writeFile(buffer);
  record.bytes += buffer.length;
});

ipcMain.handle('record:finished', (event, error) => {
  const record = trustedRecorder(event);
  const slot = recorderWindows.get(event.sender.id);
  void finalize(slot, record, error);
});

function showDashboard() {
  if (dashboard && !dashboard.isDestroyed()) {
    dashboard.show();
    return;
  }
  dashboard = new BrowserWindow({
    width: 1000, height: 739, minWidth: 740, minHeight: 640, show: false,
    title: '枫下直播录制台', backgroundColor: '#f5eedf', titleBarStyle: 'hiddenInset',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true }
  });
  dashboard.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  dashboard.webContents.on('will-navigate', (event) => event.preventDefault());
  dashboard.once('ready-to-show', () => dashboard.show());
  void dashboard.loadFile(path.join(__dirname, 'dashboard.html'));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showDashboard);
  app.on('activate', showDashboard);
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', (event) => {
    if (quitting) return;
    const active = [...slots.values()].filter((slot) => slot.record);
    if (!active.length) return;
    event.preventDefault();
    void Promise.all(active.map((slot) => stop(slot))).finally(() => {
      quitting = true;
      app.quit();
    });
  });
  app.whenReady().then(() => {
    restrictPermissions(session.defaultSession, true);
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
      const slot = request.frame && [...recorderWindows.values()].find((candidate) => {
        return candidate.record?.window.webContents.mainFrame === request.frame;
      });
      const frame = slot?.room?.webContents.mainFrame;
      if (!frame || !isLiveRoom(slot)) return callback(null);
      callback({ video: frame, audio: frame, enableLocalEcho: true });
    });
    dashboardCall('state', publicState);
    dashboardCall('open', openRoom);
    dashboardCall('show', (slot) => {
      if (!slot.room || slot.room.isDestroyed()) throw new Error('请先打开直播间。');
      if (slot.room.isMinimized()) slot.room.restore();
      slot.room.show();
    });
    dashboardCall('start', start);
    dashboardCall('stop', stop);
    dashboardCall('note', (slot, input) => {
      if (slot.phase !== 'recording' || !slot.record || slot.record.finalized) throw new Error('请在录制时补记数据。');
      const counts = Object.fromEntries(['online', 'likes', 'views'].map((key) => {
        const value = String(input?.[key] || '').trim();
        if (value && !/^\d[\d,，]*(?:\.\d+)?\s*[万亿wWkK]?\+?$/.test(value)) {
          throw new Error('请输入平台显示的数字，例如 1280 或 1.2万。');
        }
        return [key, value || null];
      }));
      if (Object.values(counts).every((value) => value === null)) throw new Error('请至少填写一项数据。');
      saveMetrics(slot.record, counts, '手动补记', now());
    });
    dashboardCall('folder', async (slot) => {
      mkdirSync(output, { recursive: true });
      const error = await shell.openPath(slot?.folder || output);
      if (error) throw new Error(error);
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: '直播录制', submenu: [{ label: '显示录制台', click: showDashboard }, { type: 'separator' }, { role: 'quit', label: '退出直播录制' }] },
      { label: '编辑', submenu: [{ role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' }, { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }] },
      { label: '窗口', submenu: [{ label: '录制台', accelerator: 'CmdOrCtrl+1', click: showDashboard }, { role: 'minimize', label: '最小化' }] }
    ]));
    setInterval(() => {
      for (const slot of slots.values()) if (slot.room) void inspect(slot);
    }, 1000).unref();
    showDashboard();
  });
}
