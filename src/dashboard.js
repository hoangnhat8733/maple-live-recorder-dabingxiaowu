const platforms = {
  douyin: { name: '抖音', icon: '抖', example: 'live.douyin.com/房间号' },
  kuaishou: { name: '快手', icon: '快', example: 'live.kuaishou.com/u/主播号' }
};

const cards = {};
let states = {};
const control = window.live;
const overall = document.querySelector('#overall');
const overallText = document.querySelector('#overall-text');
const scene = document.querySelector('#scene');
const sceneCaption = document.querySelector('#scene-caption');
const template = document.querySelector('#room-template');
const alerts = document.querySelector('#global-alert');
const noteDialog = document.querySelector('#note-dialog');
const noteForm = document.querySelector('#note-form');
let notePlatform;

function setError(element, message) {
  element.textContent = message;
  element.hidden = !message;
}

async function act(card, call) {
  if (card?.busy) return;
  if (card) {
    card.busy = true;
    card.error = '';
    render(states);
  }
  try {
    const response = await call();
    if (response?.error) throw new Error(response.error);
    if (!card) setError(alerts, '');
  } catch (error) {
    if (card) card.error = error.message;
    else setError(alerts, error.message);
  } finally {
    if (card) {
      card.busy = false;
      render(states);
    }
  }
}

for (const [key, platform] of Object.entries(platforms)) {
  const room = template.content.firstElementChild.cloneNode(true);
  const elements = { room };
  for (const selector of ['input', 'form', 'label', 'time', '.room-title', '.room-status span', '.start', '.start-text', '.show', '.saved', '.help', '.count', '.chat-line', '.note-button']) {
    elements[selector] = room.querySelector(selector);
  }
  cards[key] = elements;
  room.dataset.platform = key;
  room.querySelector('h2').textContent = platform.name;
  room.querySelector('.platform-icon').textContent = platform.icon;
  elements.input.id = key + '-address';
  elements.input.placeholder = platform.example;
  elements.label.htmlFor = elements.input.id;
  elements.label.textContent = platform.name + '直播间链接';
  elements.form.addEventListener('submit', (event) => {
    event.preventDefault();
    act(elements, () => control.open(key, elements.input.value));
  });
  elements['.show'].onclick = () => act(null, () => control.show(key));
  elements['.start'].onclick = () => act(elements, () => states[key]?.phase === 'recording' ? control.stop(key) : control.start(key));
  elements['.saved'].onclick = () => act(null, () => control.folder(key));
  elements['.note-button'].onclick = () => {
    notePlatform = key;
    noteForm.reset();
    setError(document.querySelector('#note-error'), '');
    noteDialog.showModal();
  };
  document.querySelector('#rooms').append(room);
}

function render(state) {
  states = state;
  let recording = 0;
  let saving = 0;
  let saved = 0;
  for (const [key, elements] of Object.entries(cards)) {
    const info = state[key] || {};
    const active = info.phase === 'recording';
    const working = elements.busy || ['starting', 'stopping'].includes(info.phase);
    const locked = working || active;
    if (active) recording++;
    if (info.phase === 'stopping') saving++;
    if (info.phase === 'saved') saved++;
    elements.room.dataset.phase = info.phase || 'idle';
    elements.room.dataset.playing = !!info.playing;
    elements['.room-title'].textContent = info.title || (info.hasRoom ? '正在打开直播间' : '尚未打开直播间');
    elements['.room-status span'].textContent =
      ({ starting: '启动中', stopping: '保存中', recording: '录制中', saved: '已保存', error: '请检查' })[info.phase]
      || (info.playing && !info.muted ? '可录制' : info.playing ? '播放中' : info.hasRoom ? '等待播放' : '未连接');
    if (!elements.input.value && info.address) elements.input.value = info.address;
    elements.input.disabled = locked;
    elements.form.querySelector('button').disabled = locked;
    elements['.show'].disabled = !info.hasRoom;
    elements['.start'].disabled = working || (!active && !info.hasRoom);
    elements['.start-text'].textContent = active ? '停止并保存'
      : ({ starting: '启动中…', stopping: '保存中…' })[info.phase] || '开始录制';
    elements['.saved'].hidden = !info.folder || active || working;
    elements['.note-button'].hidden = !active;
    for (const reading of elements.room.querySelectorAll('[data-metric]')) {
      const value = info.metrics?.[reading.dataset.metric];
      const snapshot = reading.dataset.metric === 'views' && value == null ? info.initialViews?.value : null;
      reading.textContent = value ?? snapshot ?? '—';
      reading.classList.toggle('snapshot', !!snapshot);
      reading.title = snapshot ? '打开直播间时的数值' : reading.textContent;
    }
    elements['.count'].textContent = info.count || '0';
    const message = info.lastComment ? info.lastComment.sender + '：' + info.lastComment.text : '';
    elements['.chat-line'].textContent = message || (active ? '等待新的弹幕…' : '录制开始后显示新弹幕');
    elements['.chat-line'].title = message;
    elements['.help'].classList.toggle('has-error', !!elements.error);
    elements['.help'].textContent = elements.error
      || (info.playing && info.muted && ['preview', 'recording'].includes(info.phase) ? '直播当前静音，请在直播窗口开启声音。' : info.status)
      || '打开直播间，确认画面和声音后开始录制。';
  }
  overall.classList.toggle('recording', recording > 0);
  const overallMessage = recording ? recording + ' 路录制中' : saving ? '保存中' : saved ? '录制已保存' : '待录制';
  if (overallText.textContent !== overallMessage) overallText.textContent = overallMessage;
  scene.dataset.active = String(recording > 0);
  const caption = recording ? '小嘻帮你守着录制。'
    : saving ? '正在保存本场录像和时间线。'
      : saved ? '本场录像和时间线已保存。' : '圈圈和小嘻在枫树下等开播。';
  if (sceneCaption.textContent !== caption) sceneCaption.textContent = caption;
  updateClocks();
}

function updateClocks() {
  for (const [key, elements] of Object.entries(cards)) {
    const startedAt = states[key]?.startedAt;
    const milliseconds = startedAt ? Date.now() - startedAt : states[key]?.savedDuration || 0;
    const elapsed = Math.max(0, Math.floor(milliseconds / 1000));
    elements.time.textContent = [Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60, elapsed % 60]
      .map((value) => String(value).padStart(2, '0')).join(':');
  }
}

document.querySelector('#root-folder').onclick = () => act(null, () => control.folder());
document.querySelector('#cancel-note').onclick = () => noteDialog.close();
noteForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = noteForm.querySelector('[type=submit]');
  submit.disabled = true;
  try {
    const { error } = await control.note(notePlatform, Object.fromEntries(new FormData(noteForm)));
    if (error) throw new Error(error);
    noteDialog.close();
  } catch (error) {
    setError(document.querySelector('#note-error'), error.message);
  } finally {
    submit.disabled = false;
  }
});
control.onUpdate(render);
control.state().then(({ data }) => render(data || {}));
setInterval(updateClocks, 250);
