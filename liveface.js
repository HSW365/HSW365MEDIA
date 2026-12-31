/* LiveFace365 looks inside HSW365 Stream: the same six color looks as the LiveFace365 studio,
 * applied to the camera before it is streamed. The look and strength can change while live.
 *   HSWLook.wrap(cameraTrack, fps) -> MediaStreamTrack with the look applied
 */
(function () {
  'use strict';
  var KEY = 'hswlook';
  var LOOKS = [
    { id: '', name: 'No look' },
    { id: 'studio', name: 'Studio glow', f: function (k) { return 'brightness(' + (1 + .06 * k) + ') contrast(' + (1 + .04 * k) + ') saturate(' + (1 + .08 * k) + ')'; } },
    { id: 'cosmic', name: 'Cosmic', f: function (k) { return 'hue-rotate(' + (24 * k) + 'deg) saturate(' + (1 + .32 * k) + ') contrast(' + (1 + .06 * k) + ')'; } },
    { id: 'pop', name: 'Pop color', f: function (k) { return 'saturate(' + (1 + .65 * k) + ') contrast(' + (1 + .12 * k) + ')'; } },
    { id: 'comic', name: 'Comic', f: function (k) { return 'saturate(' + (1 + .9 * k) + ') contrast(' + (1 + .24 * k) + ')'; } },
    { id: 'retro', name: 'Retro film', f: function (k) { return 'sepia(' + (.32 * k) + ') saturate(' + (1 + .2 * k) + ') contrast(' + (1 + .04 * k) + ')'; } },
    { id: 'dream', name: 'Dream', f: function (k) { return 'hue-rotate(' + (-18 * k) + 'deg) saturate(' + (1 + .28 * k) + ') brightness(' + (1 + .08 * k) + ')'; } }
  ];
  var saved = {}; try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
  var cur = { id: saved.id || '', amt: saved.amt == null ? 1 : Number(saved.amt) };
  function save() { try { localStorage.setItem(KEY, JSON.stringify(cur)); } catch (e) {} }
  function filter() {
    var L = LOOKS.filter(function (l) { return l.id === cur.id; })[0];
    return L && L.f ? L.f(Math.max(0, Math.min(1.5, cur.amt))) : '';
  }

  // Chrome/Edge: process every camera frame off the page timer, so the look keeps running when the tab is in the background.
  function wrapFast(track) {
    var proc = new MediaStreamTrackProcessor({ track: track });
    var gen = new MediaStreamTrackGenerator({ kind: 'video' });
    var oc = null, g = null;
    proc.readable.pipeThrough(new TransformStream({
      transform: function (frame, ctl) {
        var f = filter();
        if (!f) { ctl.enqueue(frame); return; }
        var w = frame.displayWidth, h = frame.displayHeight;
        if (!oc || oc.width !== w || oc.height !== h) { oc = new OffscreenCanvas(w, h); g = oc.getContext('2d'); }
        g.filter = f; g.drawImage(frame, 0, 0, w, h);
        var out = new VideoFrame(oc, { timestamp: frame.timestamp, duration: frame.duration || undefined });
        frame.close(); ctl.enqueue(out);
      }
    })).pipeTo(gen.writable).catch(function () {});
    var stop = gen.stop.bind(gen);
    gen.stop = function () { try { track.stop(); } catch (e) {} stop(); };
    return gen;
  }
  function wrapCanvas(track, fps) {
    var v = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = new MediaStream([track]); v.play().catch(function () {});
    var s = track.getSettings ? track.getSettings() : {};
    var c = document.createElement('canvas'); c.width = s.width || 1280; c.height = s.height || 720; var g = c.getContext('2d');
    var iv = setInterval(function () {
      if (v.videoWidth && (c.width !== v.videoWidth || c.height !== v.videoHeight)) { c.width = v.videoWidth; c.height = v.videoHeight; }
      g.filter = filter() || 'none'; g.drawImage(v, 0, 0, c.width, c.height);
    }, 1000 / (fps || 30));
    var out = c.captureStream(fps || 30).getVideoTracks()[0], stop = out.stop.bind(out);
    out.stop = function () { clearInterval(iv); try { track.stop(); } catch (e) {} stop(); };
    track.addEventListener('ended', function () { out.stop(); });
    return out;
  }
  function wrap(track, fps) {
    try { if (window.MediaStreamTrackProcessor && window.MediaStreamTrackGenerator && window.OffscreenCanvas && window.VideoFrame) return wrapFast(track); } catch (e) {}
    return wrapCanvas(track, fps);
  }
  window.HSWLook = {
    looks: LOOKS, wrap: wrap, filter: filter,
    get: function () { return { id: cur.id, amt: cur.amt }; },
    set: function (id, amt) { if (id != null) cur.id = id; if (amt != null) cur.amt = Number(amt); save(); }
  };
})();
