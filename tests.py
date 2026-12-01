"""Signal-based integration tests. Temporary audio is removed on completion."""
import array, http.client, json, math, tempfile, threading, unittest, wave
from pathlib import Path
import server as app

class MasteringTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp=tempfile.TemporaryDirectory(prefix='postmaster-test-',dir=app.ROOT)
        assert Path(cls.temp.name).resolve().is_relative_to(app.ROOT)
        cls.old_data=app.DATA; app.DATA=Path(cls.temp.name)
        cls.ident='a'*24; cls.folder=app.DATA/cls.ident; cls.folder.mkdir()
        # Distinct stereo tones with slow amplitude modulation exercise the chain.
        rate=48000; data=array.array('h')
        for i in range(rate*8):
            t=i/rate; env=.6+.3*math.sin(2*math.pi*.8*t)
            data.extend([int(6000*env*math.sin(2*math.pi*350*t)),int(5000*env*math.sin(2*math.pi*1800*t))])
        with wave.open(str(cls.folder/'source'),'wb') as w:
            w.setnchannels(2);w.setsampwidth(2);w.setframerate(rate);w.writeframes(data.tobytes())
        cls.track=app.ingest({},cls.folder,'Test mix.wav')
    @classmethod
    def tearDownClass(cls):
        app.DATA=cls.old_data;cls.temp.cleanup()
    def test_01_import_measures_signal(self):
        t=self.track
        self.assertEqual(t['channels'],2);self.assertAlmostEqual(t['duration'],8,places=2)
        self.assertTrue(-30<t['analysis']['lufs']<-10)
        self.assertLess(t['analysis']['truePeak'],0)
        self.assertGreater(max(t['waveform']),0)
    def test_02_full_chain_all_exports(self):
        r=app.render({},self.ident,dict(formats=['wav','flac','mp3','m4a','opus'],eq=[0,0,0,2,0,-1,0,0,0,0],compress=True,
                    width=85,fadeIn=.1,fadeOut=.2,target=-14,ceiling=-1.5,denoise=3,declick=True))
        self.assertEqual(len(r['exports']),5)
        self.assertLess(abs(r['analysis']['lufs']+14),.6)
        self.assertLessEqual(r['analysis']['truePeak'],-1.3)
        for f in r['exports']:
            p=app.DATA/f['url'].removeprefix('/media/')
            self.assertGreater(p.stat().st_size,1000)
            self.assertEqual(app.probe(p)['channels'],2)
            self.assertLess(abs(app.probe(p)['duration']-8),.2)
            self.assertIsNotNone(f['analysis']['truePeak'])
        self.assertTrue((app.DATA/r['zip'].removeprefix('/media/')).is_file())
    def test_03_manual_gain_is_real(self):
        a=app.render({},self.ident,dict(normalize=False,gain=-6,highpass=0,bitDepth=32))
        self.assertAlmostEqual(a['analysis']['lufs'],self.track['analysis']['lufs']-6,delta=.15)
    def test_04_width_zero_collapses_stereo(self):
        r=app.render({},self.ident,dict(normalize=False,width=0,highpass=0))
        raw=app.ff(app.DATA/r['preview'].removeprefix('/media/'),['-f','f32le','pipe:1']).stdout
        values=array.array('f');values.frombytes(raw)
        self.assertLess(max(abs(values[i]-values[i+1]) for i in range(0,len(values),2)),1e-5)
    def test_05_silence_and_mono(self):
        folder=app.DATA/('b'*24);folder.mkdir()
        with wave.open(str(folder/'source'),'wb') as w:
            w.setnchannels(1);w.setsampwidth(2);w.setframerate(44100);w.writeframes(bytes(44100*2*4))
        t=app.ingest({},folder,'Silence.wav');self.assertIsNone(t['analysis']['lufs'])
        r=app.render({},t['id'],dict(bitDepth=16,sampleRate=44100))
        self.assertIsNone(r['analysis']['lufs'])
        self.assertEqual(app.probe(app.DATA/r['exports'][0]['url'].removeprefix('/media/'))['channels'],1)
    def test_06_invalid_settings(self):
        for s in [dict(target=float('nan')),dict(eq=[0]),dict(formats=['exe']),dict(sampleRate=1),dict(gain=100)]:
            with self.assertRaises(ValueError):app.settings(s)
        with self.assertRaises(ValueError):app.track('../secret')
    def test_07_http_security_and_ranges(self):
        server=app.ThreadingHTTPServer(('127.0.0.1',0),app.Handler)
        old_port=app.PORT;app.PORT=server.server_address[1]
        th=threading.Thread(target=server.serve_forever,daemon=True);th.start()
        try:
            def request(method,path,headers=None,body=None):
                c=http.client.HTTPConnection('127.0.0.1',app.PORT);c.request(method,path,body=body,headers=headers or {});r=c.getresponse();result=(r.status,dict(r.headers),r.read());c.close();return result
            status,headers,body=request('GET','/api/session');self.assertEqual(status,200);self.assertIn('token',json.loads(body))
            self.assertEqual(request('GET','/api/session',{'Host':'evil.example'})[0],403)
            self.assertEqual(request('POST','/api/render',body='{}')[0],403)
            self.assertEqual(request('GET','/media/../server.py')[0],404)
            status,headers,body=request('GET',f'/media/{self.ident}/original.wav',{'Range':'bytes=0-43'})
            self.assertEqual(status,206);self.assertEqual(len(body),44);self.assertEqual(body[:4],b'RIFF')
        finally:
            server.shutdown();server.server_close();app.PORT=old_port

if __name__=='__main__':unittest.main(verbosity=2)
