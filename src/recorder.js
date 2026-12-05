let current;

window.captureStart = async () => {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { ideal: 30, max: 30 } },
    audio: true
  });
  try {
    const formats = ['video/mp4;codecs=avc1.420034,mp4a.40.2', 'video/webm;codecs=vp8,opus'];
    const mimeType = formats.find((format) => MediaRecorder.isTypeSupported(format));
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_000_000 });
    let writes = Promise.resolve();
    let pendingBytes = 0;
    let failure = '';
    const fail = (message) => {
      failure ||= message;
      if (recorder.state !== 'inactive') recorder.stop();
    };
    recorder.ondataavailable = ({ data }) => {
      if (!data.size || failure) return;
      pendingBytes += data.size;
      if (pendingBytes > 96 * 1024 * 1024) {
        fail('写盘速度不足，已停止，保留已写入的部分。');
        return;
      }
      writes = writes.then(async () => {
        try {
          if (!failure) await window.disk.append(await data.arrayBuffer());
        } catch {
          fail('写入录像失败，已保留可写入的部分。');
        } finally {
          pendingBytes -= data.size;
        }
      });
    };
    recorder.onerror = ({ error }) => fail(error?.message || '浏览器录制出错。');
    for (const track of stream.getVideoTracks()) {
      track.onended = () => fail('直播窗口已断开。');
    }
    recorder.onstop = async () => {
      for (const track of stream.getTracks()) track.stop();
      await writes;
      await window.disk.finished(failure);
    };
    const info = {
      mimeType: recorder.mimeType,
      startedAt: performance.timeOrigin + performance.now(),
      audioTrack: stream.getAudioTracks().length > 0,
      video: stream.getVideoTracks()[0]?.getSettings()
    };
    await window.disk.started(info);
    info.startedAt = performance.timeOrigin + performance.now();
    recorder.start(1000);
    current = recorder;
    return info;
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }
};

window.captureStop = () => {
  if (current?.state === 'recording') current.stop();
};
