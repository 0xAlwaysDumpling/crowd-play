// Hidden window: turns the Android phone's H.264 video (from scrcpy) into JPEG frames
// for the room. WebCodecs decodes in hardware; only the newest picture is encoded, so a
// slow moment drops frames instead of falling behind.
"use strict";
const api = window.phDecoder;
const streams = new Map();

/** "avc1.PPCCLL" from the first SPS in an Annex-B buffer, or null. */
function codecFromSps(data) {
  for (let i = 0; i + 7 < data.length; i++) {
    const three = data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1;
    if (!three) continue;
    if ((data[i + 3] & 0x1f) === 7) {
      const hex = (b) => b.toString(16).padStart(2, "0");
      return `avc1.${hex(data[i + 4])}${hex(data[i + 5])}${hex(data[i + 6])}`;
    }
  }
  return null;
}

function start(id) {
  stop(id);
  const s = { decoder: null, waitingForKey: true, pending: null, encoding: false, canvas: null, quality: 0.72 };
  streams.set(id, s);
  s.decoder = new VideoDecoder({
    output: (frame) => {
      // Keep only the newest picture while one is being encoded.
      if (s.pending) s.pending.close();
      s.pending = frame;
      if (!s.encoding) void encodeNext(id, s);
    },
    error: (e) => {
      api.error(id, String(e && e.message ? e.message : e));
      stop(id);
    },
  });
}

async function encodeNext(id, s) {
  s.encoding = true;
  try {
    while (s.pending && streams.get(id) === s) {
      const frame = s.pending;
      s.pending = null;
      const w = frame.displayWidth;
      const h = frame.displayHeight;
      if (!s.canvas || s.canvas.width !== w || s.canvas.height !== h) s.canvas = new OffscreenCanvas(w, h);
      s.canvas.getContext("2d").drawImage(frame, 0, 0, w, h);
      frame.close();
      const blob = await s.canvas.convertToBlob({ type: "image/jpeg", quality: s.quality });
      if (streams.get(id) !== s) break;
      api.frame(id, new Uint8Array(await blob.arrayBuffer()));
    }
  } catch (e) {
    api.error(id, String(e && e.message ? e.message : e));
  } finally {
    s.encoding = false;
  }
}

function decode(id, packet) {
  const s = streams.get(id);
  if (!s) return;
  const data = packet.data;
  if (s.waitingForKey) {
    if (!packet.keyFrame) return;
    const codec = codecFromSps(data);
    if (!codec) return;
    s.decoder.configure({ codec, optimizeForLatency: true, hardwareAcceleration: "prefer-hardware" });
    s.waitingForKey = false;
  }
  if (s.decoder.state !== "configured") return;
  s.decoder.decode(new EncodedVideoChunk({ type: packet.keyFrame ? "key" : "delta", timestamp: packet.pts, data }));
}

function stop(id) {
  const s = streams.get(id);
  if (!s) return;
  streams.delete(id);
  if (s.pending) s.pending.close();
  try {
    if (s.decoder.state !== "closed") s.decoder.close();
  } catch {}
}

api.onStart(start);
api.onPacket(decode);
api.onStop(stop);
api.ready();
