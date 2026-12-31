'use strict';
// The worker receives the drawing surface alone. Nothing from it is interpreted as markup.
(() => {
  const bar = window.webkit.messageHandlers.free;
  const notify = (call) => bar.postMessage(JSON.stringify(call));
  const code = `
    "use strict";
    const page = (() => {
      for (const key of ["fetch","XMLHttpRequest","WebSocket","EventSource","WebTransport","Worker",
        "SharedWorker","importScripts","FontFace","RTCPeerConnection","indexedDB","caches","BroadcastChannel"]) {
        Object.defineProperty(self,key,{value:undefined,writable:false,configurable:false});
      }
      const handlers = new Map();
      let state={};
      const send = postMessage.bind(self);
      addEventListener("message", ({data})=>{
        if(data.kind==="ping"){ send({pong:true}); return; }
        if(data.kind==="start" || data.kind==="state") state=data.event.state;
        handlers.get(data.kind)?.(data.event);
      });
      return Object.freeze({
        on:(kind,fn)=>handlers.set(kind,fn),
        get:()=>{send({op:"get"});return structuredClone(state)},
        set:values=>send({op:"set",values}),
        size:height=>send({op:"size",height}),
        act:(name,values={})=>send({op:"act",name,values}),
        field:name=>send({op:"field",name}),
        link:name=>send({op:"link",name})
      });
    })();
  `;
  let worker;
  let blocked = false;
  let heartbeat;
  let last;
  const moves = new Map();
  const allowed = new Set(['get', 'set', 'act', 'size', 'field', 'link']);
  const send = (kind, event) => worker?.postMessage({ kind, event });
  const size = () => ({ width: innerWidth, height: innerHeight, scale: devicePixelRatio });
  window.finishPage = () => {
    clearInterval(heartbeat);
    worker?.terminate();
    worker = undefined;
    moves.clear();
  };
  window.pausePage = (value) => {
    blocked = value;
    if (value) {
      document.activeElement?.blur();
      moves.clear();
    }
  };
  window.pageState = (state) => send('state', { state });
  window.startPage = (source, state, look) => {
    window.finishPage();
    const canvas = document.createElement('canvas');
    canvas.tabIndex = 0;
    document.querySelector('canvas').replaceWith(canvas);
    const url = URL.createObjectURL(new Blob([code, '\n', source], { type: 'text/javascript' }));
    worker = new Worker(url);
    const current = worker;
    const accepted = [];
    URL.revokeObjectURL(url);
    last = performance.now();
    worker.onmessage = ({ data }) => {
      if (worker !== current) return;
      if (data?.pong === true) {
        last = performance.now();
        return;
      }
      if (blocked || !allowed.has(data?.op)) return;
      const now = performance.now();
      while (accepted.length && now - accepted[0] >= 1000) accepted.shift();
      if (accepted.length >= 10) return;
      accepted.push(now);
      try {
        const text = JSON.stringify(data);
        if (text.length <= 68 * 1024) bar.postMessage(text);
      } catch {
        window.finishPage();
        notify('loop');
      }
    };
    worker.onerror = () => {
      if (worker !== current) return;
      window.finishPage();
      notify('loop');
    };
    const surface = canvas.transferControlToOffscreen();
    worker.postMessage({ kind: 'start', event: { ...size(), canvas: surface, look, state } }, [surface]);
    heartbeat = setInterval(() => {
      if (performance.now() - last >= 5000) {
        window.finishPage();
        notify('loop');
        return;
      }
      send('ping', {});
    }, 250);
    for (const [kind, phase] of Object.entries({
      pointerdown: 'down',
      pointermove: 'move',
      pointerup: 'up',
      pointercancel: 'gone',
    })) {
      canvas.addEventListener(kind, (e) => {
        if (blocked || !e.isTrusted) return;
        const event = { phase, id: e.pointerId, x: e.clientX, y: e.clientY };
        if (phase === 'down') {
          canvas.setPointerCapture(e.pointerId);
          canvas.focus();
          notify('touched');
        }
        if (phase === 'move') {
          if (!moves.size)
            requestAnimationFrame(() => {
              if (!blocked) for (const move of moves.values()) send('touch', move);
              moves.clear();
            });
          moves.set(e.pointerId, event);
        } else {
          moves.delete(e.pointerId);
          send('touch', event);
        }
      });
    }
    for (const phase of ['down', 'up'])
      canvas.addEventListener('key' + phase, (e) => {
        if (!blocked && !e.metaKey && !e.ctrlKey && e.isTrusted) send('key', { phase, key: e.key });
      });
  };
  addEventListener('resize', () => send('size', size()));
  window.pageAlive = () => notify('alive');
  notify('ready');
})();
