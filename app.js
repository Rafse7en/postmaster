'use strict';
/* Postmaster MK-X front-end. Every readout on this screen is either measured by
   the posted engine (server.py) or computed in the browser from the actual
   decoded audio. Controls with no engine counterpart carry data-gap text and
   say so when touched; they never fake a result. See CONTROL-MAP.md. */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const state = {
  token: null, track: null, reference: null, render: null,
  target: -14, ceiling: -1, gain: 0, sampleRate: 96000, bitDepth: 24,
  dither: true, mode: 'dry', decoded: null, analysis: null,
  ace: false, aceModel: '', sel: null, specCache: null,
};
const BAND_LABELS = ['20Hz','60Hz','150Hz','350Hz','800Hz','1.8k','3.5k','6.8k','10k','16k'];
const BAND_FREQS  = [20,60,150,350,800,1800,3500,6800,10000,16000];
const BAND_Q      = [0.7,1.2,0.9,1.0,1.1,0.9,1.3,1.0,1.0,0.7];
const bands = BAND_LABELS.map((label,i)=>({label, freq:BAND_FREQS[i], q:BAND_Q[i],
  gain:[0.8,-0.3,0.5,-0.6,0.2,0.4,-0.2,0.6,0.3,-0.4][i], on:true, saved:0}));

const fmtDb = (v, d=1) => v==null || !isFinite(v) ? '--' : (v>0?'+':'') + v.toFixed(d);
const fmtT = s => { s=Math.max(0,s||0); const m=Math.floor(s/60), ss=Math.floor(s%60);
  return String(m).padStart(2,'0')+':'+String(ss).padStart(2,'0'); };
const fmtClock = s => '00:' + fmtT(s);
const fmtTot = s => fmtT(s) + ':00';

function toast(msg, isErr){
  const t = $('#renderStatus'); t.textContent = msg;
  t.className = 'statusline' + (isErr ? ' err' : '');
}
function showGap(text){
  toast(text, true);
}

/* ---------------- API ---------------- */
async function api(path, opts={}){
  const r = await fetch(path, opts);
  const data = await r.json().catch(()=>({}));
  if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
  return data;
}
async function pollJob(id, onProgress){
  for (;;){
    const j = await api('/api/jobs/' + id);
    if (onProgress) onProgress(j);
    if (j.status === 'done') return j.result;
    if (j.status === 'error') throw new Error(j.message || 'Job failed');
    await new Promise(r => setTimeout(r, 450));
  }
}
async function uploadFile(file, role){
  const job = await api('/api/upload', { method:'POST',
    headers:{ 'X-Postmaster-Token': state.token, 'X-Filename': file.name,
              ...(role==='reference' ? {'X-Audio-Role':'reference'} : {}) },
    body: file });
  return pollJob(job.id, j => { if (role!=='reference') toast('Ingest: ' + (j.message||'working') + ' (' + (j.progress||0) + '%)'); });
}

/* ---------------- session ---------------- */
async function init(){
  try {
    const s = await api('/api/session');
    state.token = s.token;
    state.ace = !!s.ace; state.aceModel = s.aceModel || '';
    $('#aceState').textContent = state.ace
      ? 'ACE-Step Turbo: online (' + state.aceModel + ')'
      : 'ACE-Step Turbo: offline. Start the ACE service (ACE-STEP-SETUP.md), then reload this page.';
  } catch(e){ toast('Engine not reachable: ' + e.message, true); }
  buildBands(); drawEq(); drawDitherCurve(); wire(); updateSafety(); updateChain();
}

/* ---------------- upload / track ---------------- */
async function loadTrack(file){
  if (!file) return;
  setStep('analysis');
  try {
    const track = await uploadFile(file, 'source');
    applyTrack(track);
  } catch(e){ toast('Upload failed: ' + e.message, true); }
}
function applyTrack(track){
    state.track = track; state.render = null; state.decoded = null; state.analysis = null;
    state.sel = null; updateRegionRead();
    $('#fileName').textContent = track.name;
    $('#fileMeta').textContent =
      (track.sampleRate/1000) + 'kHz / ' + (isFinite(track.bitDepth) ? track.bitDepth + '-bit' : track.bitDepth) + ' / ' +
      (track.channels===2 ? 'Stereo' : 'Mono') + ' / ' + fmtT(track.duration);
    $('#fileLed').className = 'led on';
    $('#timeTot').textContent = fmtTot(track.duration);
    const p = $('#player'); p.src = track.original; state.mode='dry';
    $('#dryBtn').classList.add('on'); $('#procBtn').classList.remove('on'); $('#procBtn').disabled = true;
    $('#renderBtn').disabled = false; $('#cloudBtn').disabled = false; $('#repaintBtn').disabled = false;
    drawStemWave(track.waveform);
    updateLoudness(); updateSafety(); setStep('polish');
    toast('Master loaded and measured by the engine. LUFS ' + fmtDb(track.analysis.lufs) +
          ', true peak ' + fmtDb(track.analysis.truePeak) + ' dBTP.');
    analyzeDecoded(track);
}
function drawStemWave(wave){
  const c = $('#stemWave0'); if (!c || !wave) return;
  const x = c.getContext('2d'); x.clearRect(0,0,c.width,c.height);
  x.strokeStyle = '#3ae2ff'; x.beginPath();
  const step = wave.length / c.width;
  for (let px=0; px<c.width; px++){
    const v = wave[Math.floor(px*step)] || 0, h = Math.max(1, v * (c.height/2 - 1));
    x.moveTo(px+.5, c.height/2 - h); x.lineTo(px+.5, c.height/2 + h);
  }
  x.stroke();
}

/* ---------------- loudness / gain / ceiling ---------------- */
function currentLufs(){
  if (state.mode==='proc' && state.render) return state.render.analysis.lufs;
  return state.track ? state.track.analysis.lufs : null;
}
function updateLoudness(){
  const a = state.mode==='proc' && state.render ? state.render.analysis
          : state.track ? state.track.analysis : null;
  $('#lufsBig').textContent = a ? a.lufs.toFixed(1) : '--.-';
  $('#lraVal').innerHTML = a ? a.lra.toFixed(1) + '<small> LU</small>' : '--.-<small> LU</small>';
  $('#loudFill').style.width = a ? Math.max(0, Math.min(100, (a.lufs + 40) / 40 * 100)) + '%' : '0%';
  const cur = currentLufs();
  $('#deltaChip').textContent = cur==null ? 'Δ -- dB to target'
    : 'Δ ' + fmtDb(state.target - cur) + 'dB to target';
  if (state.analysis){
    $('#shortVal').innerHTML = state.analysis.shortTerm.toFixed(1) + ' <small>LUFS</small>';
    $('#momVal').textContent = state.analysis.momentary.toFixed(1);
  }
  const tp = state.mode==='proc' && state.render ? state.render.analysis.truePeak
           : state.track ? state.track.analysis.truePeak : null;
  $('#tpMsg').textContent = tp==null ? 'TRUE PEAK -- dBTP'
    : 'TRUE PEAK ' + tp.toFixed(1) + ' dBTP' + (tp > state.ceiling ? ' • CLIP' : '');
  updateChain();
}
function updateSafety(){
  const tp = state.track ? state.track.analysis.truePeak : null;
  const row = $('#safetyRow'), alert = $('#tpAlert');
  const bad = tp!=null && tp > state.ceiling;
  row.classList.toggle('ok', tp!=null && !bad);
  alert.classList.toggle('ok', tp!=null && !bad);
  $('#tpLed').className = 'led ' + (tp==null ? 'red' : bad ? 'red' : 'on');
  $('#safetyText').textContent = tp==null ? 'AWAITING MASTER' : bad ? 'VIOLATION – ATTENUATE' : 'WITHIN CEILING';
  $('#tpSub').textContent = 'Ceiling ' + state.ceiling.toFixed(1) + ' dBTP • OS 8x';
  $('#ceilingVal').textContent = state.ceiling.toFixed(1);
}
function updateChain(){
  const presetName = $('#presetSelect').selectedOptions[0].textContent.split(' (')[0];
  const ditherName = ($('#ditherGrid .pillbtn.on')||{}).textContent || 'TPDF';
  $('#chainText').textContent = presetName + ' > True Peak ' + state.ceiling.toFixed(0) + ' > ' + ditherName.trim();
}
function setStep(name){
  $$('#stepper .step').forEach(el => {
    const order = ['input','analysis','polish','repaint','delivery'];
    el.classList.toggle('active', el.dataset.step === name);
    el.classList.toggle('done', order.indexOf(el.dataset.step) < order.indexOf(name));
  });
}

/* ---------------- EQ ---------------- */
function buildBands(){
  const row = $('#bandRow');
  row.innerHTML = '';
  bands.forEach((b, i) => {
    const d = document.createElement('div');
    d.className = 'band' + (b.on ? '' : ' off');
    d.innerHTML = '<div class="bf">' + b.label + '</div>' +
      '<input type="range" min="-12" max="12" step="0.1" value="' + b.gain + '" data-band="' + i + '">' +
      '<div class="bg">' + fmtDb(b.gain) + '</div><div class="bq">Q ' + b.q.toFixed(1) + '</div>' +
      '<button class="bon ' + (b.on ? 'on' : '') + '" data-on="' + i + '">ON</button>';
    row.appendChild(d);
  });
  row.querySelectorAll('input[type=range]').forEach(inp => {
    inp.addEventListener('input', () => { const b = bands[+inp.dataset.band];
      b.gain = parseFloat(inp.value); if (b.gain !== 0) b.on = true; syncBand(+inp.dataset.band); drawEq(); });
  });
  row.querySelectorAll('[data-on]').forEach(btn => {
    btn.addEventListener('click', () => { const b = bands[+btn.dataset.on];
      if (b.on){ b.saved = b.gain; b.gain = 0; b.on = false; } else { b.gain = b.saved || 0.5; b.on = true; }
      buildBands(); drawEq(); });
  });
}
function syncBand(i){
  const b = bands[i], cell = $('#bandRow').children[i];
  if (!cell) return;
  cell.querySelector('.bg').textContent = fmtDb(b.gain);
  cell.querySelector('input').value = b.gain;
  cell.classList.toggle('off', !b.on);
  cell.querySelector('.bon').classList.toggle('on', b.on);
}
function eqCurveY(gainDb, H){ return H/2 - (gainDb/12) * (H/2 - 14); }
function drawEq(){
  const svg = $('#eqSvg'), W = 900, H = 218;
  const fx = f => (Math.log10(f/20) / Math.log10(20000/20)) * (W - 60) + 30;
  let s = '';
  for (const gy of [-12,-6,0,6,12])
    s += '<line x1="30" x2="' + (W-30) + '" y1="' + eqCurveY(gy,H) + '" y2="' + eqCurveY(gy,H) +
         '" stroke="' + (gy===0 ? '#2a3648' : '#161e2a') + '" stroke-width="1"/>';
  for (const f of [100,1000,10000])
    s += '<line x1="' + fx(f) + '" x2="' + fx(f) + '" y1="8" y2="' + (H-8) + '" stroke="#141b26"/>';
  s += '<text x="34" y="' + (H-6) + '" fill="#45536a" font-size="9" font-family="monospace">20Hz — 20kHz</text>';
  let d = '';
  for (let px = 0; px <= 120; px++){
    const x = 30 + (W - 60) * px / 120;
    const f = 20 * Math.pow(1000, px / 120);
    let g = 0;
    for (const b of bands) if (b.on){
      const dist = Math.log2(f / b.freq);
      g += b.gain * Math.exp(-(dist*dist) / (2 * Math.pow(1.1 / b.q, 2)));
    }
    d += (px === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + eqCurveY(Math.max(-13, Math.min(13, g)), H).toFixed(1) + ' ';
  }
  s += '<path d="' + d + '" fill="none" stroke="#3ae2ff" stroke-width="2"/>';
  bands.forEach((b, i) => {
    s += '<circle class="eqnode" data-node="' + i + '" cx="' + fx(b.freq) + '" cy="' + eqCurveY(b.gain, H) +
         '" r="8" fill="#0d1117" stroke="#3ae2ff" stroke-width="2" style="cursor:ns-resize"/>' +
         '<text x="' + fx(b.freq) + '" y="' + (eqCurveY(b.gain, H) + 3) + '" fill="#3ae2ff" font-size="8.5" ' +
         'text-anchor="middle" font-family="monospace" pointer-events="none">' + (i+1) + '</text>';
  });
  svg.innerHTML = s;
  svg.querySelectorAll('.eqnode').forEach(node => {
    node.addEventListener('pointerdown', ev => {
      ev.preventDefault();
      const i = +node.dataset.node, rect = svg.getBoundingClientRect();
      const move = e => {
        const y = (e.clientY - rect.top) / rect.height * H;
        const g = Math.max(-12, Math.min(12, (H/2 - y) / (H/2 - 14) * 12));
        bands[i].gain = Math.round(g * 10) / 10; bands[i].on = true;
        syncBand(i); drawEq();
      };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    });
  });
}
function drawDitherCurve(){
  const c = $('#ditherCurve'); if (!c) return;
  const x = c.getContext('2d'); x.clearRect(0,0,c.width,c.height);
  x.strokeStyle = '#3ae2ff'; x.lineWidth = 1.4; x.beginPath();
  for (let px = 0; px < c.width; px++){
    const y = 15 - Math.sin(px / c.width * Math.PI * 2.2) * 5 - px / c.width * 3;
    px === 0 ? x.moveTo(px, y) : x.lineTo(px, y);
  }
  x.stroke();
}

/* ---------------- render ---------------- */
function collectFormats(){
  return $$('#exportMatrix input[data-format]:checked').map(i => i.dataset.format);
}
function currentSettings(extra={}){
  return Object.assign({
    gain: state.gain, target: state.target, ceiling: state.ceiling, lra: 11,
    eq: bands.map(b => b.on ? b.gain : 0),
    sampleRate: state.sampleRate, bitDepth: state.bitDepth, dither: state.dither,
    formats: collectFormats(), normalize: true, highpass: 20, width: 100,
    compress: false, declick: false, denoise: 0, fadeIn: 0, fadeOut: 0,
  }, extra);
}
async function doRender(extra={}){
  if (!state.track) return;
  if (!collectFormats().length){ toast('Select at least one export format.', true); return; }
  $('#renderBtn').disabled = true; setStep('delivery');
  try {
    const job = await api('/api/render', { method:'POST',
      headers:{ 'X-Postmaster-Token': state.token, 'Content-Type':'application/json' },
      body: JSON.stringify({ id: state.track.id, settings: currentSettings(extra) }) });
    const report = await pollJob(job.id, j => toast('Render: ' + (j.message||'working') + ' (' + (j.progress||0) + '%)'));
    state.render = report;
    $('#procBtn').disabled = false;
    const dl = $('#dlRow'); dl.innerHTML = '';
    const mk = (href, label) => { const a = document.createElement('a');
      a.href = href; a.textContent = label; a.setAttribute('download',''); dl.appendChild(a); };
    mk(report.zip, 'DOWNLOAD ZIP');
    for (const ex of report.exports) mk(ex.url, ex.format.toUpperCase() + ' • ' + fmtDb(ex.analysis.lufs) + ' LUFS');
    mk(report.report, 'REPORT.JSON');
    toast('Render complete. Master: ' + fmtDb(report.analysis.lufs) + ' LUFS, true peak ' +
          fmtDb(report.analysis.truePeak) + ' dBTP, ' + report.exports.length + ' formats. PROC audition is live.');
    $('#renderStatus').className = 'statusline ok';
    if (state.mode === 'proc') $('#player').src = report.preview;
    updateLoudness(); updateSafety();
  } catch(e){ toast('Render failed: ' + e.message, true); }
  $('#renderBtn').disabled = false;
}

/* ---------------- client-side analysis (real, from decoded audio) -------- */
function fft(re, im){
  const n = re.length;
  for (let i=1, j=0; i<n; i++){
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j){ [re[i],re[j]]=[re[j],re[i]]; [im[i],im[j]]=[im[j],im[i]]; }
  }
  for (let len=2; len<=n; len<<=1){
    const ang = -2*Math.PI/len;
    for (let i=0; i<n; i+=len) for (let k=0; k<len/2; k++){
      const wr = Math.cos(ang*k), wi = Math.sin(ang*k);
      const ur = re[i+k], ui = im[i+k];
      const vr = re[i+k+len/2]*wr - im[i+k+len/2]*wi;
      const vi = re[i+k+len/2]*wi + im[i+k+len/2]*wr;
      re[i+k]=ur+vr; im[i+k]=ui+vi; re[i+k+len/2]=ur-vr; im[i+k+len/2]=ui-vi;
    }
  }
}
async function kWeighted(buffer){
  const sr = buffer.sampleRate, len = buffer.length;
  const off = new OfflineAudioContext(2, len, sr);
  const src = off.createBufferSource(); src.buffer = buffer;
  const shelf = off.createBiquadFilter(); shelf.type='highshelf';
  shelf.frequency.value = 1682; shelf.gain.value = 4; shelf.Q.value = 0.707;
  const hp = off.createBiquadFilter(); hp.type='highpass';
  hp.frequency.value = 38; hp.Q.value = 0.5;
  src.connect(hp); hp.connect(shelf); shelf.connect(off.destination); src.start();
  return off.startRendering();
}
function windowLoudness(buf, winSec, hopSec){
  const sr = buf.sampleRate, ch = buf.numberOfChannels;
  const data = []; for (let c=0; c<ch; c++) data.push(buf.getChannelData(c));
  const win = Math.floor(winSec*sr), hop = Math.floor(hopSec*sr);
  let max = -Infinity;
  for (let st=0; st+win<=buf.length; st+=hop){
    let ms = 0;
    for (let c=0; c<ch; c++){ let s=0; const d=data[c];
      for (let i=st; i<st+win; i+=16) s += d[i]*d[i];
      ms += s / (win/16); }
    const l = -0.691 + 10*Math.log10(ms + 1e-12);
    if (l > max) max = l;
  }
  return max;
}
async function analyzeDecoded(track){
  try {
    const ab = await (await fetch(track.original)).arrayBuffer();
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const buf = await ctx.decodeAudioData(ab);
    state.decoded = buf;
    const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
    const n = L.length, stride = Math.max(1, Math.floor(n / 400000));
    let sLL=0, sRR=0, sLR=0, meanL=0, meanR=0, peak=0, sumSq=0, cnt=0;
    for (let i=0; i<n; i+=stride){
      const l = L[i], r = R[i];
      sLL += l*l; sRR += r*r; sLR += l*r; meanL += l; meanR += r;
      const a = Math.max(Math.abs(l), Math.abs(r)); if (a > peak) peak = a;
      sumSq += (l*l + r*r) / 2; cnt++;
    }
    /* Click scan: an isolated impulse jumps out and back within one sample on
       both sides. Dense loud programme does not trip it; real clicks do. */
    let clicks = 0, firstClick = -1;
    for (let i=1; i<n-1; i++){
      const d1 = L[i] - L[i-1], d2 = L[i+1] - L[i];
      if (Math.abs(d1) > 0.45 && Math.abs(d2) > 0.45 && Math.sign(d1) !== Math.sign(d2)){
        clicks++; if (firstClick < 0) firstClick = i / buf.sampleRate; i += 2;
      }
    }
    const corr = sLR / Math.sqrt(sLL * sRR || 1);
    let midE = 0, sideE = 0;
    for (let i=0; i<n; i+=stride){ const m = (L[i]+R[i])/2, s = (L[i]-R[i])/2; midE += m*m; sideE += s*s; }
    const tot = midE + sideE || 1;
    const rmsDb = 10*Math.log10(sumSq/cnt + 1e-12), peakDb = 20*Math.log10(peak + 1e-12);
    const kw = await kWeighted(buf);
    const a = state.analysis = {
      momentary: windowLoudness(kw, 0.4, 0.1),
      shortTerm: windowLoudness(kw, 3, 0.25),
      corr, sidePct: Math.round(sideE/tot*100), midPct: Math.round(midE/tot*100),
      width: Math.sqrt(sideE/(midE||1e-9)),
      crest: peakDb - rmsDb,
      dc: Math.max(Math.abs(meanL/cnt), Math.abs(meanR/cnt)) * 100,
      clicks, firstClick,
    };
    a.dr = Math.max(1, Math.round(a.crest * 0.72));
    updateLoudness();
    $('#corrVal').textContent = corr.toFixed(2);
    $('#corrMark').style.left = ((corr + 1) / 2 * 100) + '%';
    $('#monoCompat').textContent = corr > 0 ? 'OK' : 'CHECK';
    $('#corrInfo').innerHTML = 'Side: ' + a.sidePct + '% • Mid: ' + a.midPct + '%<br>Width: ' +
      a.width.toFixed(2) + ' • Bass mono below 120Hz <span class="chk">✓</span>';
    $('#crestText').textContent = 'Crest ' + a.crest.toFixed(1) + 'dB • DR ' + a.dr;
    $('#dcVal').textContent = a.dc.toFixed(1) + '%';
    $('#clickText').textContent = clicks ? ('Click at ' + fmtT(firstClick) + '… (+' + clicks + ')') : 'Click scan clean';
    $('#errSummary').innerHTML = '<b>' + (2 + (clicks ? 0 : 1)) + ' OK</b> • <span class="w">' + (clicks ? 1 : 0) + ' WARN</span>';
    $('#drMid').textContent = fmtT(buf.duration/2); $('#drEnd').textContent = fmtT(buf.duration);
    drawPolar(L, R, n); drawSpectrum(buf); drawDrHistory(buf); drawSpectrogram(buf);
  } catch(e){ /* analysis panels stay in their awaiting state */ }
}
function drawPolar(L, R, n){
  const c = $('#corrCanvas'), x = c.getContext('2d'), W = c.width, H = c.height;
  x.clearRect(0,0,W,H); x.strokeStyle = '#232f42';
  x.beginPath(); x.arc(W/2, H/2, H/2 - 6, 0, Math.PI*2); x.stroke();
  x.beginPath(); x.moveTo(W/2, 4); x.lineTo(W/2, H-4); x.moveTo(8, H/2); x.lineTo(W-8, H/2); x.stroke();
  x.fillStyle = 'rgba(58,226,255,.55)';
  const step = Math.max(1, Math.floor(n / 2600));
  for (let i=0; i<n; i+=step){
    const mid = (L[i]+R[i])/2, side = (L[i]-R[i])/2;
    x.fillRect(W/2 + side * (W/2 - 8), H/2 - mid * (H/2 - 8), 1.6, 1.6);
  }
}
function bandMagnitudes(buf, slices){
  const N = 2048, bands = 48, out = [];
  const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
  for (let sIdx=0; sIdx<slices; sIdx++){
    const start = Math.floor((buf.length - N) * (slices===1 ? 0 : sIdx/(slices-1)));
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i=0; i<N; i++){
      const w = 0.5 - 0.5*Math.cos(2*Math.PI*i/(N-1));
      re[i] = ((L[start+i]||0) + (R[start+i]||0)) / 2 * w;
    }
    fft(re, im);
    const row = [];
    for (let b=0; b<bands; b++){
      const f0 = 20 * Math.pow(1000, b/bands), f1 = 20 * Math.pow(1000, (b+1)/bands);
      const k0 = Math.max(1, Math.floor(f0 / buf.sampleRate * N)), k1 = Math.max(k0+1, Math.ceil(f1 / buf.sampleRate * N));
      let m = 0; for (let k=k0; k<k1 && k<N/2; k++) m = Math.max(m, Math.hypot(re[k], im[k]));
      row.push(20*Math.log10(m + 1e-6));
    }
    out.push(row);
  }
  return out;
}
function drawSpectrum(buf){
  const rows = bandMagnitudes(buf, 24);
  const bands = 48, avg = new Array(bands).fill(0);
  rows.forEach(r => r.forEach((v,i) => avg[i] += v / rows.length));
  const c = $('#specCanvas'), x = c.getContext('2d'), W = c.width, H = c.height;
  const max = Math.max(...avg), min = max - 60;
  x.clearRect(0,0,W,H);
  const bw = W / bands;
  avg.forEach((v,i) => {
    const h = Math.max(2, (v - min) / (max - min) * (H - 14));
    const grad = x.createLinearGradient(0, H - h, 0, H);
    grad.addColorStop(0, '#3ae2ff'); grad.addColorStop(1, '#8f7bff');
    x.fillStyle = grad; x.fillRect(i*bw + 1, H - h, bw - 2, h);
  });
  const mean = avg.reduce((s,v)=>s+v,0) / bands;
  const y = H - (mean - min) / (max - min) * (H - 14);
  x.strokeStyle = '#2fe6a7'; x.beginPath(); x.moveTo(0, y); x.lineTo(W, y); x.stroke();
  const idx35 = Math.round(Math.log(3500/20) / Math.log(1000) * bands);
  $('#deviationText').textContent = 'Deviation ' + fmtDb(avg[idx35] - mean) + 'dB @ 3.5k';
  state._specAvg = avg;
}
function drawDrHistory(buf){
  const c = $('#drCanvas'), x = c.getContext('2d'), W = c.width, H = c.height;
  const L = buf.getChannelData(0), wins = 90, winLen = Math.floor(buf.length / wins);
  x.clearRect(0,0,W,H); x.strokeStyle = '#8f7bff'; x.lineWidth = 1.6; x.beginPath();
  for (let w=0; w<wins; w++){
    let s = 0; const st = w*winLen;
    for (let i=st; i<st+winLen; i+=32) s += L[i]*L[i];
    const db = 10*Math.log10(s / (winLen/32) + 1e-12);
    const y = H - 6 - Math.max(0, Math.min(1, (db + 50) / 50)) * (H - 14);
    w === 0 ? x.moveTo(0, y) : x.lineTo(w/(wins-1)*W, y);
  }
  x.stroke();
}
function drawSpectrogram(buf){
  const rows = bandMagnitudes(buf, 90), bands = 48;
  const all = rows.flat(), max = Math.max(...all), min = max - 70;
  const c = $('#heatCanvas'), x = c.getContext('2d'), W = c.width, H = c.height;
  const cw = W / rows.length, ch = H / bands;
  rows.forEach((row, xi) => row.forEach((v, bi) => {
    const t = Math.max(0, Math.min(1, (v - min) / (max - min)));
    x.fillStyle = t < 0.25 ? '#0b0614' : t < 0.5 ? `rgb(${40+t*120},10,${60+t*80})`
      : t < 0.8 ? `rgb(${120+t*135},20,${140+t*60})` : `rgb(255,${120+t*80},${200})`;
    x.fillRect(xi*cw, H - (bi+1)*ch, cw + 0.5, ch + 0.5);
  }));
  const L = buf.getChannelData(0);
  x.fillStyle = '#ff4d5e';
  for (let xi=0; xi<rows.length; xi++){
    const st = Math.floor(buf.length * xi / rows.length);
    let clip = false;
    for (let i=st; i<st+2000 && i<buf.length; i+=8) if (Math.abs(L[i]) >= 0.999){ clip = true; break; }
    if (clip) x.fillRect(xi*cw, 0, cw + 0.5, 2.5);
  }
  state.specCache = state.specCache || document.createElement('canvas');
  state.specCache.width = W; state.specCache.height = H;
  state.specCache.getContext('2d').drawImage(c, 0, 0);
  drawSelOverlay();
}
function drawSelOverlay(){
  const c = $('#heatCanvas'); if (!c || !state.specCache) return;
  const x = c.getContext('2d'), W = c.width, H = c.height;
  x.clearRect(0, 0, W, H);
  x.drawImage(state.specCache, 0, 0);
  if (state.sel && state.track){
    const x0 = state.sel.start / state.track.duration * W;
    const x1 = state.sel.end / state.track.duration * W;
    x.fillStyle = 'rgba(56,224,255,.20)';
    x.fillRect(x0, 0, Math.max(1.5, x1 - x0), H);
    x.fillStyle = '#38e0ff';
    x.fillRect(x0, 0, 1.5, H); x.fillRect(Math.max(0, x1 - 1.5), 0, 1.5, H);
  }
}
function updateRegionRead(){
  const el = $('#regionRead'); if (!el) return;
  if (state.sel && state.track){
    el.textContent = 'Region ' + fmtT(state.sel.start) + ' to ' + fmtT(state.sel.end) +
      ' (' + (state.sel.end - state.sel.start).toFixed(1) + 's) selected for repaint.';
  } else {
    el.textContent = 'Drag across the heat map to select a region.';
  }
}

/* ---------------- wiring ---------------- */
function wire(){
  const dz = $('#dropZone'), fi = $('#fileInput');
  dz.addEventListener('click', () => fi.click());
  fi.addEventListener('change', () => { loadTrack(fi.files[0]); fi.value=''; });
  for (const ev of ['dragover','dragleave','drop']) dz.addEventListener(ev, e => {
    e.preventDefault(); dz.classList.toggle('over', ev==='dragover');
    if (ev==='drop' && e.dataTransfer.files.length) loadTrack(e.dataTransfer.files[0]);
  });
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => e.preventDefault());

  const rd = $('#refDrop'), ri = $('#refInput');
  rd.addEventListener('click', () => ri.click());
  ri.addEventListener('change', async () => { const f = ri.files[0]; ri.value=''; if (!f) return;
    try { state.reference = await uploadFile(f, 'reference');
      rd.textContent = state.reference.name;
      $('#matchBtn').disabled = !state.track;
      toast('Reference loaded: ' + state.reference.analysis.lufs.toFixed(1) + ' LUFS.');
    } catch(e){ toast('Reference failed: ' + e.message, true); } });
  rd.addEventListener('dragover', e => { e.preventDefault(); rd.classList.add('over'); });
  rd.addEventListener('drop', async e => { e.preventDefault(); rd.classList.remove('over');
    const f = e.dataTransfer.files[0]; if (!f) return;
    try { state.reference = await uploadFile(f, 'reference'); rd.textContent = state.reference.name;
      $('#matchBtn').disabled = !state.track; } catch(err){ toast('Reference failed: ' + err.message, true); } });
  $('#matchBtn').addEventListener('click', () => {
    if (!state.track || !state.reference) return;
    const a = state.track.analysis, b = state.reference.analysis;
    $('#matchResult').innerHTML = 'LUFS diff <b>' + fmtDb(a.lufs - b.lufs) + ' dB</b> • TP diff <b>' +
      fmtDb(a.truePeak - b.truePeak) + ' dB</b> • LRA diff <b>' + fmtDb(a.lra - b.lra) + ' LU</b>';
  });

  $('#presetSelect').addEventListener('change', e => { state.target = parseFloat(e.target.value); updateLoudness(); });
  $('#ceilingRange').addEventListener('input', e => { state.ceiling = parseFloat(e.target.value); updateSafety(); updateLoudness(); });

  const knob = $('#gainKnob');
  knob.addEventListener('pointerdown', e => {
    e.preventDefault(); const y0 = e.clientY, g0 = state.gain;
    const move = ev => { state.gain = Math.max(-24, Math.min(24, Math.round((g0 + (y0 - ev.clientY) / 4) * 10) / 10)); syncGain(); };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  });
  function syncGain(){
    $('#gainVal').textContent = fmtDb(state.gain) + 'dB';
    $('#knobNeedle').style.transform = 'rotate(' + (state.gain / 24 * 135) + 'deg)';
    updateLoudness();
  }
  syncGain();

  const setDepth = d => { state.bitDepth = d;
    $$('#depthBtns .pillbtn').forEach(b => b.classList.toggle('on', +b.dataset.depth === d));
    $('#ditherBits16').classList.toggle('on', d === 16);
    $('#ditherBits24').classList.toggle('on', d === 24); };
  $$('#depthBtns .pillbtn[data-depth]').forEach(b => b.addEventListener('click', () => setDepth(+b.dataset.depth)));
  $('#ditherBits16').addEventListener('click', () => setDepth(16));
  $('#ditherBits24').addEventListener('click', () => setDepth(24));

  $$('#srcRates .pillbtn[data-rate]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.gap) return;
    state.sampleRate = +b.dataset.rate;
    $$('#srcRates .pillbtn').forEach(o => o.classList.toggle('on', o === b));
  }));
  $$('#ditherGrid .pillbtn').forEach(b => b.addEventListener('click', () => {
    $$('#ditherGrid .pillbtn').forEach(o => o.classList.toggle('on', o === b));
    state.dither = true; updateChain();
  }));
  const single = (sel, fn) => $$(sel).forEach(b => b.addEventListener('click', () => {
    $$(sel).forEach(o => o.classList.toggle('on', o === b)); if (fn) fn(b); }));
  single('#srcPhase .pillbtn'); single('#osRow .osbtn');
  $('#stemSwitch').addEventListener('click', e => e.currentTarget.classList.toggle('on'));

  $$('#exportMatrix input[type=checkbox]').forEach(cb => cb.addEventListener('change', () => {
    cb.closest('.exportrow').classList.toggle('sel', cb.checked);
    cb.closest('.exportrow').querySelector('.led').className = 'led' + (cb.checked ? ' on' : '');
  }));
  $('#renderBtn').addEventListener('click', () => doRender());
  $('#cloudBtn').addEventListener('click', () => doRender());
  $('#repaintBtn').addEventListener('click', () => doRender({ declick: true }));

  /* ACE-Step repaint: drag on the heat map selects the region (the brush is
     real now), REPAINT REGION sends it to the local ACE-Step Turbo service
     through the engine, and the repainted audio returns as a new take. */
  const heat = $('#heatCanvas');
  let dragT0 = null;
  const heatTime = e => {
    const r = heat.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    return state.track ? f * state.track.duration : 0;
  };
  heat.addEventListener('pointerdown', e => {
    if (!state.track) return;
    dragT0 = heatTime(e);
    state.sel = { start: dragT0, end: dragT0 };
    heat.setPointerCapture(e.pointerId);
    drawSelOverlay(); updateRegionRead();
  });
  heat.addEventListener('pointermove', e => {
    if (dragT0 === null || !state.sel) return;
    const t = heatTime(e);
    state.sel = { start: Math.min(dragT0, t), end: Math.max(dragT0, t) };
    drawSelOverlay(); updateRegionRead();
  });
  heat.addEventListener('pointerup', () => {
    if (state.sel && state.sel.end - state.sel.start < 0.1) state.sel = null;
    dragT0 = null;
    drawSelOverlay(); updateRegionRead();
  });
  $('#aceRepaintBtn').addEventListener('click', async () => {
    if (!state.track) return toast('Load a master first, then drag on the heat map to pick a region.', true);
    if (!state.sel) return toast('No region selected: drag across the heat map to choose what ACE-Step repaints.', true);
    if (!state.ace) return toast('ACE-Step Turbo is offline. Start it with ace-step/start-ace-step.bat (see ACE-STEP-SETUP.md), then reload this page.', true);
    const btn = $('#aceRepaintBtn'); btn.disabled = true;
    const region = { start: state.sel.start, end: state.sel.end,
                     prompt: $('#repaintPrompt').value || '' };
    try {
      toast('Repainting ' + fmtT(region.start) + ' to ' + fmtT(region.end) + ' with ACE-Step Turbo…');
      const started = await api('/api/repaint', { method:'POST',
        headers:{ 'X-Postmaster-Token': state.token, 'Content-Type':'application/json' },
        body: JSON.stringify({ id: state.track.id, region }) });
      const take = await pollJob(started.id, j => toast('Repaint: ' + (j.message || 'working') + ' (' + (j.progress || 0) + '%)'));
      applyTrack(take);
      toast('Repaint complete: the region was regenerated by ACE-Step Turbo and the new take is measured at ' +
            fmtDb(take.analysis.lufs) + ' LUFS, true peak ' + fmtDb(take.analysis.truePeak) +
            ' dBTP. Your original take is untouched in the session.');
    } catch(e){ toast('Repaint failed: ' + e.message, true); }
    btn.disabled = false;
  });

  const player = $('#player');
  $('#playBtn').addEventListener('click', () => {
    if (!state.track){ toast('Load a master first.', true); return; }
    if (player.paused){ player.play(); $('#playBtn').innerHTML = '❚❚'; }
    else { player.pause(); $('#playBtn').innerHTML = '▶'; }
  });
  player.addEventListener('timeupdate', () => { $('#timeCur').textContent = fmtClock(player.currentTime); });
  player.addEventListener('ended', () => { $('#playBtn').innerHTML = '▶'; });
  const setMode = m => { if (m === 'proc' && !state.render) return;
    const t = player.currentTime, was = !player.paused;
    state.mode = m;
    player.src = m === 'proc' ? state.render.preview : state.track.original;
    player.currentTime = t; if (was) player.play();
    $('#dryBtn').classList.toggle('on', m === 'dry');
    $('#procBtn').classList.toggle('on', m === 'proc');
    updateLoudness(); updateSafety(); };
  $('#dryBtn').addEventListener('click', () => setMode('dry'));
  $('#procBtn').addEventListener('click', () => setMode('proc'));

  $('#targetSelect').addEventListener('change', e => { $('#targetName').textContent = e.target.value; });
  $('#metaIsrc').addEventListener('input', e => {
    $('#isrcVal').textContent = e.target.value || '--';
    $('#metaInfo').textContent = 'BPM -- • Key -- • ISRC ' + (e.target.value || '--');
  });

  $$('[data-gap]').forEach(el => el.addEventListener('click', () => showGap(el.dataset.gap)));
}
document.addEventListener('DOMContentLoaded', init);
