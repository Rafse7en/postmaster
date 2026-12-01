"""Postmaster — local, dependency-free Python + FFmpeg mastering service."""
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse, unquote, quote
from concurrent.futures import ThreadPoolExecutor
import array, json, math, mimetypes, os, re, secrets, shutil, subprocess, sys, threading, time, webbrowser, zipfile

ROOT = Path(__file__).resolve().parent
DATA = ROOT / 'sessions'
DATA.mkdir(exist_ok=True)
FFMPEG = shutil.which('ffmpeg')
FFPROBE = shutil.which('ffprobe')
TOKEN = secrets.token_urlsafe(32)
JOBS = {}
POOL = ThreadPoolExecutor(max_workers=1)
PORT = int(os.environ.get('POSTMASTER_PORT', '8776'))
BASE = f'http://127.0.0.1:{PORT}'

# --- ACE-Step repaint integration (MK-X build addition; the engine above and
# below is the posted Local Edition 1.0 code, unchanged). ACE-Step v1.5 runs
# as its own local API service; Postmaster only speaks HTTP to it.
sys.path.insert(0, str(ROOT))
import ace_client
ACE_BASE = os.environ.get('POSTMASTER_ACESTEP_URL', ace_client.DEFAULT_BASE)
ACE_KEY = os.environ.get('POSTMASTER_ACESTEP_KEY') or None
ACE_MODEL = os.environ.get('POSTMASTER_ACESTEP_MODEL', ace_client.DEFAULT_MODEL)
ACE = ace_client.AceClient(ACE_BASE, ACE_KEY)

def run(args):
    p = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                       creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0), timeout=7200)
    if p.returncode:
        raise ValueError(p.stderr.decode(errors='replace')[-2500:])
    return p

def ff(source, args):
    if str(args[-1]).lower().endswith('.wav'):
        args = [*args[:-1], '-rf64', 'auto', args[-1]]
    return run([FFMPEG, '-hide_banner', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe',
                '-i', str(source), '-map', '0:a:0', '-vn', *args])

def probe(path):
    d = json.loads(run([FFPROBE, '-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_streams',
                        '-show_format', '-of', 'json', str(path)]).stdout)
    streams = [s for s in d['streams'] if s['codec_type'] == 'audio']
    if not streams: raise ValueError('This file has no audio stream.')
    s = streams[0]
    duration = float(s.get('duration', d['format'].get('duration', 0)))
    if not 0 < duration <= 7200: raise ValueError('Use audio between 0 and 120 minutes long.')
    if s['channels'] > 2: raise ValueError('Please supply a mono or stereo mix. Surround mastering is not supported.')
    return dict(duration=duration, sampleRate=int(s['sample_rate']), channels=s['channels'],
                bitDepth=s.get('bits_per_raw_sample') or s.get('bits_per_sample') or 'Lossy', codec=s['codec_name'])

def measure(path, target=-14, ceiling=-1, lra=11):
    p = ff(path, ['-af', f'loudnorm=I={target}:TP={ceiling}:LRA={lra}:print_format=json', '-f', 'null', '-'])
    text = p.stderr.decode(errors='replace')
    blocks = re.findall(r'\{[^{}]*"input_i"[^{}]*\}', text)
    if not blocks: raise ValueError('Loudness analysis failed.')
    return json.loads(blocks[-1])

def metrics(m):
    def finite(k):
        v = float(m[k]); return v if math.isfinite(v) else None
    return dict(lufs=finite('input_i'), truePeak=finite('input_tp'), lra=finite('input_lra'))

def waveform(path, duration):
    # Low-rate waveform is for navigation, never used for peak/loudness reporting.
    p = ff(path, ['-ac', '1', '-ar', '2000', '-f', 'f32le', 'pipe:1'])
    values = array.array('f'); values.frombytes(p.stdout)
    if sys.byteorder != 'little': values.byteswap()
    step = max(1, math.ceil(len(values)/1200))
    return [round(max(abs(v) for v in values[i:i+step]), 5) for i in range(0,len(values),step)]

def save_track(folder, data):
    (folder/'track.json').write_text(json.dumps(data, allow_nan=False), encoding='utf-8')

def track(ident):
    if not re.fullmatch(r'[a-f0-9]{24}', ident): raise ValueError('Invalid track ID.')
    folder = DATA / ident
    return folder, json.loads((folder/'track.json').read_text(encoding='utf-8'))

def job(fn, *args):
    ident = secrets.token_hex(12)
    state = dict(id=ident, status='queued', progress=0, message='Queued')
    JOBS[ident] = state
    def work():
        try:
            state.update(status='working')
            result = fn(state, *args)
            state.update(status='done', progress=100, message='Complete', result=result)
        except Exception as e:
            state.update(status='error', message=str(e))
    POOL.submit(work)
    return state.copy()

def ingest(j, folder, name, role='source'):
    source = folder/'source'
    j.update(message='Reading audio metadata', progress=10)
    info = probe(source)
    j.update(message='Measuring integrated loudness and true peak', progress=20)
    m = metrics(measure(source))
    j.update(message='Building playback and waveform', progress=65)
    ff(source, ['-c:a', 'pcm_s16le', '-ar', '48000', str(folder/'original.wav')])
    result = dict(id=folder.name, name=name, role=role, **info, analysis=m,
                  waveform=waveform(source, info['duration']), original=f'/media/{folder.name}/original.wav', renders=[])
    save_track(folder, result)
    return result

def number(s, key, default, lo, hi):
    v = float(s.get(key, default))
    if not math.isfinite(v) or not lo <= v <= hi: raise ValueError(f'{key} must be between {lo} and {hi}.')
    return v

def settings(s):
    o = {k:number(s,k,d,a,b) for k,d,a,b in [
        ('gain',0,-24,24),('highpass',20,0,200),('width',100,0,150),
        ('threshold',-18,-40,0),('ratio',1.5,1,8),('attack',30,1,200),('release',200,20,1000),
        ('target',-14,-24,-5),('ceiling',-1,-9,-0.1),('lra',11,1,20),
        ('fadeIn',0,0,10),('fadeOut',0,0,20),('denoise',0,0,24)]}
    o.update(compress=bool(s.get('compress',False)), normalize=bool(s.get('normalize',True)),
             declick=bool(s.get('declick',False)), dither=bool(s.get('dither',True)))
    o['sampleRate'] = int(s.get('sampleRate',48000))
    o['bitDepth'] = int(s.get('bitDepth',24))
    if o['sampleRate'] not in [44100,48000,88200,96000]: raise ValueError('Unsupported sample rate.')
    if o['bitDepth'] not in [16,24,32]: raise ValueError('Unsupported bit depth.')
    eq = s.get('eq',[0]*10)
    if not isinstance(eq,list) or len(eq)!=10: raise ValueError('Expected ten EQ gains.')
    o['eq'] = [number({'v':v},'v',0,-12,12) for v in eq]
    formats = s.get('formats',['wav'])
    if not isinstance(formats,list) or not formats or any(f not in ['wav','flac','mp3','m4a','opus'] for f in formats):
        raise ValueError('Select at least one supported output format.')
    o['formats'] = list(dict.fromkeys(formats))
    return o

FREQS = [30,60,150,350,800,1800,3500,6000,10000,16000]

def render(j, ident, raw):
    s = settings(raw)
    folder, t = track(ident)
    rid = secrets.token_hex(8)
    out = folder/rid; out.mkdir()
    pre, master = out/'pre.wav', out/'master-float.wav'
    filters = [f"volume={s['gain']}dB"]
    if s['declick']: filters += ['adeclick']
    if s['denoise']: filters += [f"afftdn=nr={max(0.01,s['denoise'])}:nf=-50"]
    if s['highpass']: filters += [f"highpass=f={s['highpass']}:p=2"]
    for hz,g in zip(FREQS,s['eq']):
        if g and hz < t['sampleRate']/2: filters += [f'equalizer=f={hz}:t=q:w=1:g={g}']
    if t['channels']==2:
        w=s['width']/100; a=(1+w)/2; b=(1-w)/2
        filters += [f'pan=stereo|c0={a}*c0+{b}*c1|c1={b}*c0+{a}*c1']
    if s['compress']:
        filters += [f"acompressor=threshold={10**(s['threshold']/20)}:ratio={s['ratio']}:attack={s['attack']}:release={s['release']}:link=maximum:makeup=1"]
    if s['fadeIn']: filters += [f"afade=t=in:d={min(s['fadeIn'],t['duration'])}"]
    if s['fadeOut']: filters += [f"afade=t=out:st={max(0,t['duration']-s['fadeOut'])}:d={min(s['fadeOut'],t['duration'])}"]
    try:
        j.update(message='Applying restoration, EQ and dynamics', progress=8)
        ff(folder/'source', ['-af', ','.join(filters), '-c:a','pcm_f32le',str(pre)])
        j.update(message='Loudness pass 1 / measuring processed audio', progress=30)
        measured = measure(pre,s['target'],s['ceiling'],s['lra'])
        af = 'anull'
        if s['normalize'] and metrics(measured)['lufs'] is not None:
            af = f"loudnorm=I={s['target']}:TP={s['ceiling']}:LRA={s['lra']}:linear=true"
            for field,key in [('measured_I','input_i'),('measured_TP','input_tp'),('measured_LRA','input_lra'),('measured_thresh','input_thresh'),('offset','target_offset')]:
                value = float(measured[key])
                if not math.isfinite(value): raise ValueError('Audio is too quiet or short for normalization. Disable normalization and retry.')
                af += f':{field}={value}'
        j.update(message='Loudness pass 2 / rendering master', progress=45)
        ff(pre, ['-af',af,'-ar',str(s['sampleRate']),'-c:a','pcm_f32le',str(master)])
        stem = re.sub(r'[^\w .-]','_',Path(t['name']).stem)[:90] or 'Master'
        exports=[]
        # Always keep a browser-compatible PCM audition copy.
        ff(master, ['-c:a','pcm_s16le','-ar','48000',str(out/'preview.wav')])
        for i,fmt in enumerate(s['formats']):
            j.update(message=f'Encoding and verifying {fmt.upper()}',progress=58+int(i/len(s['formats'])*30))
            name=f'{stem}_MASTER.{fmt}'; path=out/name
            args=[]
            if fmt in ['wav','flac']:
                bits = min(s['bitDepth'],24) if fmt=='flac' else s['bitDepth']
                if bits < 32:
                    args += ['-af',f"aresample=osf={'s16' if bits==16 else 's32'}:output_sample_bits={bits}:dither_method={'triangular' if s['dither'] else 'none'}"]
                args += ['-c:a',('pcm_s16le' if bits==16 else 'pcm_s24le' if bits==24 else 'pcm_f32le') if fmt=='wav' else 'flac']
                if fmt=='flac': args += ['-sample_fmt','s16' if bits==16 else 's32']
            elif fmt=='mp3': args += ['-c:a','libmp3lame','-b:a','320k','-ar','48000']
            elif fmt=='m4a': args += ['-c:a','aac','-b:a','256k','-ar','48000','-movflags','+faststart']
            else: args += ['-c:a','libopus','-b:a','192k','-ar','48000']
            ff(master,[*args,str(path)])
            exports.append(dict(format=fmt,name=name,url=f'/media/{ident}/{rid}/{name}',bytes=path.stat().st_size,
                                analysis=metrics(measure(path))))
        j.update(message='Writing analysis report and delivery package',progress=92)
        report=dict(id=rid,created=time.strftime('%Y-%m-%d %H:%M:%S'),settings=s,source=t['analysis'],
                    analysis=metrics(measure(master)),exports=exports,
                    preview=f'/media/{ident}/{rid}/preview.wav',waveform=waveform(master,t['duration']))
        (out/'report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
        with zipfile.ZipFile(out/'masters.zip','w',zipfile.ZIP_STORED) as z:
            z.write(out/'report.json','report.json')
            for item in exports: z.write(out/item['name'],item['name'])
        report.update(zip=f'/media/{ident}/{rid}/masters.zip',report=f'/media/{ident}/{rid}/report.json')
        t['renders'].append(report); save_track(folder,t)
        return report
    finally:
        pre.unlink(missing_ok=True); master.unlink(missing_ok=True)

def repaint(j, ident, region):
    """Send the track's working audio to ACE-Step Turbo, repaint one region,
    and ingest the result as a new take. The source track is never modified."""
    folder, t = track(ident)
    start, end = ace_client.validate_region(region.get('start'), region.get('end'), t['duration'])
    prompt = str(region.get('prompt') or '').strip()[:500]
    source = folder / 'original.wav'
    j.update(message='Sending the region to ACE-Step Turbo', progress=10)
    task_id = ACE.release_repaint(source.read_bytes(), 'postmaster-source.wav',
                                  start, end, prompt, ACE_MODEL)
    deadline = time.time() + 15 * 60
    path = None
    while time.time() < deadline:
        status, path = ACE.query(task_id)
        if status == 1: break
        j.update(message='ACE-Step is repainting the region', progress=40)
        time.sleep(3)
    if not path: raise ValueError('ACE-Step did not finish the repaint within 15 minutes.')
    j.update(message='Downloading the repainted audio', progress=75)
    audio = ACE.download(path)
    new_folder = DATA / secrets.token_hex(12); new_folder.mkdir()
    try:
        (new_folder / 'source').write_bytes(audio)
        label = f'repaint {start:.1f}s to {end:.1f}s'
        return ingest(j, new_folder, f"{t['name']} ({label})", role='repaint')
    except Exception:
        shutil.rmtree(new_folder); raise

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def send_json(self,data,status=200):
        payload=json.dumps(data,allow_nan=False).encode()
        self.send_response(status); self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(payload))); self.send_header('Cache-Control','no-store')
        self.end_headers(); self.wfile.write(payload)
    def valid_host(self):
        return self.headers.get('Host') in [f'127.0.0.1:{PORT}',f'localhost:{PORT}']
    def do_GET(self):
        if not self.valid_host(): return self.send_json({'error':'Invalid host'},403)
        path=unquote(urlparse(self.path).path)
        try:
            if path=='/api/session':
                tracks=[]
                for f in DATA.glob('*/track.json'):
                    try: tracks.append(json.loads(f.read_text(encoding='utf-8')))
                    except (ValueError,OSError): pass
                return self.send_json(dict(token=TOKEN,tracks=tracks,engine='FFmpeg',version=1,
                                           ace=ACE.health(),aceModel=ACE_MODEL))
            if path.startswith('/api/jobs/'):
                state=JOBS.get(path.rsplit('/',1)[-1])
                return self.send_json(state or {'error':'Job not found'},200 if state else 404)
            if path.startswith('/media/'):
                file=(DATA/path[7:]).resolve()
                if not file.is_relative_to(DATA.resolve()) or file.name in ['source','track.json']: raise ValueError('Invalid path')
            else:
                if path not in ['/','/index.html','/app.js','/style.css']: return self.send_json({'error':'Not found'},404)
                file=ROOT/('index.html' if path=='/' else path[1:])
            return self.send_file(file)
        except (ValueError,OSError) as e: self.send_json({'error':str(e)},404)
    def send_file(self,file):
        size=file.stat().st_size; start=0; end=size-1
        partial=self.headers.get('Range')
        if partial:
            m=re.fullmatch(r'bytes=(\d+)-(\d*)',partial)
            if not m: return self.send_json({'error':'Unsupported range'},416)
            start=int(m[1]); end=min(int(m[2]),end) if m[2] else end
            if start>end or start>=size:
                self.send_response(416); self.send_header('Content-Range',f'bytes */{size}'); self.end_headers(); return
        self.send_response(206 if partial else 200)
        self.send_header('Content-Type',mimetypes.guess_type(file.name)[0] or 'application/octet-stream')
        if file.is_relative_to(DATA) and file.name not in ['preview.wav','original.wav']:
            self.send_header('Content-Disposition',"attachment; filename*=UTF-8''"+quote(file.name))
        self.send_header('Accept-Ranges','bytes'); self.send_header('Content-Length',str(end-start+1))
        self.send_header('X-Content-Type-Options','nosniff')
        if partial: self.send_header('Content-Range',f'bytes {start}-{end}/{size}')
        self.end_headers()
        try:
            with file.open('rb') as f:
                f.seek(start); left=end-start+1
                while left:
                    chunk=f.read(min(left,65536))
                    if not chunk: break
                    self.wfile.write(chunk); left-=len(chunk)
        except (ConnectionAbortedError,ConnectionResetError,BrokenPipeError): pass
    def do_POST(self):
        if not self.valid_host() or self.headers.get('X-Postmaster-Token')!=TOKEN:
            return self.send_json({'error':'Refresh the app to reconnect.'},403)
        origin=self.headers.get('Origin')
        if origin and origin not in [BASE,f'http://localhost:{PORT}']: return self.send_json({'error':'Invalid origin'},403)
        try:
            length=int(self.headers.get('Content-Length','0'))
            if self.path=='/api/upload':
                if not 0<length<=2*1024**3: raise ValueError('Files must be between 1 byte and 2 GB.')
                folder=DATA/secrets.token_hex(12); folder.mkdir()
                name=unquote(self.headers.get('X-Filename','Audio'))
                try:
                    with (folder/'source').open('wb') as f:
                        left=length
                        while left:
                            b=self.rfile.read(min(left,1024*1024))
                            if not b: raise ValueError('Upload interrupted.')
                            f.write(b); left-=len(b)
                    role='reference' if self.headers.get('X-Audio-Role')=='reference' else 'source'
                    return self.send_json(job(ingest,folder,name,role),202)
                except Exception:
                    shutil.rmtree(folder); raise
            if length>100000: raise ValueError('Request too large.')
            data=json.loads(self.rfile.read(length))
            if self.path=='/api/render':
                clean=settings(data['settings']); track(data['id'])
                return self.send_json(job(render,data['id'],clean),202)
            if self.path=='/api/repaint':
                track(data['id'])
                return self.send_json(job(repaint,data['id'],data.get('region') or {}),202)
            return self.send_json({'error':'Not found'},404)
        except (ValueError,KeyError,OSError) as e: self.send_json({'error':str(e)},400)

if __name__=='__main__':
    if not FFMPEG or not FFPROBE: sys.exit('Install FFmpeg and put ffmpeg and ffprobe on PATH.')
    server=ThreadingHTTPServer(('127.0.0.1',PORT),Handler)
    print(f'Postmaster ready: {BASE}',flush=True)
    if '--no-browser' not in sys.argv: threading.Timer(0.6,lambda:webbrowser.open(BASE)).start()
    try: server.serve_forever()
    except KeyboardInterrupt: pass
    finally: server.server_close(); POOL.shutdown(wait=False,cancel_futures=True)
