(() => {
  if (globalThis.liveCollector) return;
  const labels = {
    online: '实时在线人数|当前在线人数|在线观众人数|当前在线观众|当前在线|实时在线|在线人数|在线观众|观众在线|在线',
    likes: '本场直播点赞|本场点赞|累计获赞|直播点赞数|点赞总量|点赞次数|累计点赞|总点赞|直播间获赞|点赞数|获赞|点赞',
    views: '本场直播累计观看|直播累计观看人数|累计观看人数|累计观看人次|累计观众人数|累计观看|累计观众|累计场观|本场场观|本场观看人数|本场观看人次|观看总人数|总观看人数|观看总人次|累计看过|总观看|场观|看过'
  };
  const numeric = '(\\d[\\d,，]*(?:\\.\\d+)?\\s*[万亿wWkK]?\\+?)';
  const numberOnly = new RegExp('^' + numeric + '(?:人次|次|人|赞)?$');
  const patterns = Object.fromEntries(Object.entries(labels).map(([key, value]) => {
    const label = '(?:' + value + ')';
    const unit = '(?:人次|次|人|赞)?';
    return [key, [
      new RegExp('^' + label + '\\s*[:：]?\\s*' + numeric + unit + '$'),
      new RegExp('^' + numeric + unit + '\\s*' + label + '$'),
      new RegExp('^' + label + '$')
    ]];
  }));
  const rowSelector = [
    '[data-e2e="chat-message"]', '[data-e2e="live-chat-item"]', '[data-testid="chat-message"]',
    '[data-message-id]', '[data-msg-id]', '[role="log"] > *',
    '[class*="comment-item" i]', '[class*="chat-item" i]', '[class*="chat-message-item" i]',
    '[class*="chatroom-item" i]', '[class*="message-item" i]', '[class*="commentItem"]',
    '.chat-history .comment-cell', '#chatroom [class*="message" i]',
    '[class*="chatItem"]', '[class*="danmakuItem"]', '[class*="danmu-item" i]'
  ].join(',');
  const containerSelector = [
    '[class*="chatroom" i]', '[class*="chat-list" i]', '[class*="comment-list" i]',
    '[class*="message-list" i]', '[class*="chat-panel" i]', '[class*="live-chat" i]',
    '[data-e2e*="chat"]', '[role="log"]', '[class*="danmaku-list" i]', '.chat-history', '#chatroom'
  ].join(',');
  const nameSelector = '[data-e2e*="nickname"],[class*="nickname" i],[class*="user-name" i],[class*="username" i],[class*="sender" i]';
  const contentSelector = '[data-e2e*="comment-content"],[class*="comment-content" i],[class*="message-content" i],[class*="commentContent"],[class*="messageContent"],[class*="chat-content" i],.comment-cell > .comment';
  const clean = (text) => text?.replace(/\s+/g, ' ').trim() || '';
  const visible = (element) => {
    if (!element?.isConnected || !element.getClientRects().length) return false;
    const style = getComputedStyle(element);
    return style.visibility === 'visible' && style.opacity !== '0';
  };

  function elementNumber(selector) {
    const element = document.querySelector(selector);
    return visible(element) ? clean(element.innerText).match(numberOnly)?.[1] || null : null;
  }

  let initialViews;
  function douyinInitialViews() {
    if (initialViews !== undefined) return initialViews;
    initialViews = null;
    for (const script of document.scripts) {
      const text = script.textContent.trim();
      const prefix = 'self.__pace_f.push(';
      if (!text.startsWith(prefix) || !text.includes('total_user_str')) continue;
      try {
        const chunk = JSON.parse(text.slice(prefix.length, text.lastIndexOf(')')))[1];
        for (const line of chunk.split('\n')) {
          if (!line.includes('total_user_str')) continue;
          const payload = JSON.parse(line.slice(line.indexOf(':') + 1));
          const room = payload[3]?.state?.roomStore?.roomInfo?.room;
          const value = room?.stats?.total_user_str;
          if (room?.status === 2 && typeof value === 'string' && numberOnly.test(value)) {
            initialViews = { value, loadedAt: performance.timeOrigin };
            return initialViews;
          }
        }
      } catch {
        // A missing or changed bootstrap record leaves the field empty.
      }
    }
    return initialViews;
  }

  function readMetrics() {
    const result = { online: null, likes: null, views: null };
    if (location.hostname === 'live.douyin.com') {
      result.online = elementNumber('[data-e2e="live-room-audience"]');
    } else if (location.hostname === 'live.kuaishou.com') {
      result.online = elementNumber('.top-count');
      result.likes = elementNumber('.like-group');
    }
    const root = document.body;
    if (!root) return result;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = clean(node.nodeValue);
      if (!text || text.length > 60 || !/在线|观看|场观|点赞|获赞|看过/.test(text)) continue;
      const parent = node.parentElement;
      if (!parent || parent.closest('script, style, template, input, textarea,' + rowSelector + ',' + containerSelector) || !visible(parent)) continue;
      const values = [text, clean(parent.innerText), clean(parent.parentElement?.innerText)];
      const siblings = [parent.nextElementSibling, parent.previousElementSibling, parent.parentElement?.nextElementSibling];
      for (const [key, [prefix, suffix, labelOnly]] of Object.entries(patterns)) {
        if (result[key] !== null) continue;
        for (const value of values) {
          const match = value.match(prefix) || value.match(suffix);
          if (match) {
            result[key] = match[1];
            break;
          }
        }
        if (result[key] === null && labelOnly.test(text)) {
          const sibling = siblings.find((element) => visible(element) && numberOnly.test(clean(element.innerText)));
          if (sibling) result[key] = clean(sibling.innerText).match(numberOnly)[1];
        }
      }
      if (Object.values(result).every((value) => value !== null)) break;
    }
    return result;
  }

  function message(row) {
    if (!visible(row)) return null;
    const name = row.querySelector(nameSelector);
    const content = row.querySelector(contentSelector);
    const plain = clean(row.innerText);
    if (!plain || plain.length > 2500) return null;
    const structuredName = clean(name?.innerText).replace(/[:：]$/, '');
    let sender = structuredName;
    let text = clean(content?.innerText);
    if (sender && !text) {
      const index = plain.indexOf(sender);
      if (index !== -1) text = plain.slice(index + sender.length).replace(/^\s*[:：]\s*/, '').trim();
    }
    if (!sender || !text) {
      const parts = plain.match(/^(.{1,70}?)[：:]\s*(.{1,2000})$/);
      if (!parts) return null;
      [, sender, text] = parts;
    }
    if (/^(系统|系统消息|直播公告|直播助手|管理员提醒|平台提醒|直播间公告)$/.test(sender)) return null;
    return { sender: sender.slice(0, 100), text: text.slice(0, 2000) };
  }

  const last = new WeakMap();
  const ids = new Set();
  const queue = [];
  let observer;
  let chatArea = false;
  function douyinRows(root, rows) {
    if (!root.closest('#chatroom')) return;
    const nodes = [root, ...root.querySelectorAll('span')];
    for (const node of nodes) {
      if (node.childElementCount || !/^.{1,70}[：:]$/.test(clean(node.innerText))) continue;
      for (let parent = node.parentElement, depth = 0; parent && depth < 4; parent = parent.parentElement, depth++) {
        if (parent.id === 'chatroom' || parent.querySelector('button, input, textarea, [data-e2e="live-room-audience"]')) break;
        const lines = parent.innerText?.trim().split('\n') || [];
        if (lines.length > 3) break;
        if (message(parent)) {
          if (!parent.closest(rowSelector) && !parent.querySelector(rowSelector)) rows.add(parent);
          break;
        }
      }
    }
  }

  function readRows(root, emit = true) {
    if (!root || root.nodeType !== Node.ELEMENT_NODE) return;
    const rows = new Set();
    if (root.matches(rowSelector)) rows.add(root);
    const nearest = root.closest(rowSelector);
    if (nearest) rows.add(nearest);
    for (const row of root.querySelectorAll(rowSelector)) rows.add(row);
    if (location.hostname === 'live.douyin.com') {
      const chat = root.closest('#chatroom') ? root : root.querySelector('#chatroom');
      if (chat) douyinRows(chat, rows);
    }

    // Some rooms use unnamed rows inside a named chat list.
    const container = root.closest(containerSelector);
    if (container && !nearest && container !== root) {
      for (let candidate = root, depth = 0; candidate !== container && depth < 4; candidate = candidate.parentElement, depth++) {
        if (candidate.querySelector(nameSelector) && !candidate.querySelector(rowSelector)) {
          rows.add(candidate);
          break;
        }
      }
    }
    for (const row of rows) {
      if (row.querySelector(rowSelector)) continue;
      const parsed = message(row);
      if (!parsed) continue;
      chatArea = true;
      const signature = JSON.stringify(parsed);
      if (last.get(row) === signature) continue;
      last.set(row, signature);
      const id = row.getAttribute('data-message-id') || row.getAttribute('data-msg-id');
      if (id && ids.has(id)) continue;
      if (id) ids.add(id);
      if (ids.size > 5000) ids.delete(ids.values().next().value);
      if (emit) queue.push({ ...parsed, observedAt: performance.timeOrigin + performance.now() });
    }
  }

  // Closing or reloading a room also removes its observer.
  function begin() {
    if (observer) return;
    readRows(document.body, false);
    observer = new MutationObserver((mutations) => {
      for (const change of mutations) {
        const target = change.target.nodeType === Node.ELEMENT_NODE ? change.target : change.target.parentElement;
        if (target?.closest(containerSelector + ',' + rowSelector)) readRows(target);
        for (const node of change.addedNodes) readRows(node);
      }
      if (queue.length > 10000) queue.splice(0, queue.length - 10000);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }

  globalThis.liveCollector = {
    start() { begin(); queue.length = 0; },
    stop() { observer?.disconnect(); observer = undefined; queue.length = 0; },
    inspect(readCounters = true) {
      const videos = [...document.querySelectorAll('video')].filter(visible);
      const pageText = document.body?.innerText || '';
      const roomEnded = /(?:^|\n)(?:直播已结束|主播已下播|主播暂时不在直播)(?:\n|$)/.test(pageText);
      const video = !roomEnded && videos.find((item) => !item.paused && !item.ended && item.readyState >= 2 && item.videoWidth);
      let issue = null;
      if (!video && /请求过快[，,]请稍后重试/.test(pageText)) {
        issue = '平台暂未提供播放。请稍后重新打开，或在直播窗口登录后重试。';
      }
      if (roomEnded) issue = '直播间当前已下播。';
      return {
        title: document.title,
        playing: !!video,
        ended: roomEnded,
        issue,
        muted: video ? video.muted || video.volume === 0 : null,
        chatArea: chatArea || !!document.querySelector(containerSelector + ',' + rowSelector),
        metrics: readCounters ? readMetrics() : null,
        initialViews: location.hostname === 'live.douyin.com' ? douyinInitialViews() : null,
        comments: queue.splice(0)
      };
    }
  };
})();
