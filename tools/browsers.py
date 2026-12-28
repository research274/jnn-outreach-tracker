"""Opens the live website in real browsers and records what happened. Signs in to nothing, sends nothing."""
import sys, time, json, os, io
from selenium import webdriver
from PIL import Image, ImageChops
URL = "https://research274.github.io/jnn-outreach-tracker/?v=27"
os.makedirs("out", exist_ok=True)

def opts(kind):
    if kind == "safari": return webdriver.Safari()
    if kind.startswith("ios"):
        o = webdriver.SafariOptions()
        o.set_capability("platformName", "iOS"); o.set_capability("safari:useSimulator", True)
        o.set_capability("safari:deviceType", "iPad" if "ipad" in kind else "iPhone")
        return webdriver.Safari(options=o)
    if kind == "chrome": return webdriver.Chrome()
    if kind == "edge": return webdriver.Edge()
    if kind == "firefox": return webdriver.Firefox()

STATE = """var r=document.querySelector('#ride');return {ride:r&&r.className,how:window.WORLD&&WORLD.how(),ms:window.WORLD&&WORLD.ms(),page:!!window.JNN_OK,
 reduce:matchMedia('(prefers-reduced-motion: reduce)').matches,wide:document.documentElement.scrollWidth-document.documentElement.clientWidth,
 size:innerWidth+'x'+innerHeight,motion:(document.querySelector('.motion')||{}).textContent,ua:navigator.userAgent}"""

def shot(d, name):
    b = d.get_screenshot_as_png(); im = Image.open(io.BytesIO(b)).convert("RGB")
    s = im.copy(); s.thumbnail((1000, 1000)); s.save("out/%s.jpg" % name, quality=78); return im

def moved(a, b):
    if a.size != b.size: return -1
    d = ImageChops.difference(a, b).convert("L").resize((200, 200)); h = d.histogram()
    return round(100 * sum(h[12:]) / sum(h), 1)

def full(im):
    """How much of the picture is not one flat colour."""
    g = im.convert("L").resize((300, 300)); h = g.histogram(); return round(100 - 100 * max(h) / sum(h), 1)

GRID = """document.body.innerHTML='<style>body{margin:0;background:#fff}td{width:300px;height:190px;font:16px Arial;vertical-align:top}canvas,.x{display:block;width:280px;height:150px}</style><table><tr id=a></tr><tr id=b></tr></table>';
var V=[['gl',function(c){return c.getContext('webgl')}],['gl opaque',function(c){return c.getContext('webgl',{alpha:false})}],['gl keep',function(c){return c.getContext('webgl',{preserveDrawingBuffer:true})}],['gl low',function(c){return c.getContext('webgl',{powerPreference:'low-power',antialias:false})}],
['2d',function(c){return c.getContext('2d')}],['2d opaque',function(c){return c.getContext('2d',{alpha:false})}],['2d soft',function(c){return c.getContext('2d',{willReadFrequently:true})}],['css',null]];
var run=[];V.forEach(function(v,i){var t=document.createElement('td');t.innerHTML=v[0];document.getElementById(i<4?'a':'b').appendChild(t);var c=document.createElement(v[1]?'canvas':'div');t.appendChild(c);
if(!v[1]){c.className='x';c.style.background='green';run.push(function(n){c.style.transform='rotate('+(n%20)+'deg)'});return}
c.width=280;c.height=150;var g=v[1](c);run.push(function(n){if(g.clearColor){g.clearColor(0,.5+.3*Math.sin(n/9),0,1);g.clear(g.COLOR_BUFFER_BIT)}else{g.fillStyle='rgb(0,'+Math.round(128+76*Math.sin(n/9))+',0)';g.fillRect(0,0,280,150)}})});
var n=0;(function f(){n++;run.forEach(function(r){r(n)});requestAnimationFrame(f)})()"""

def again(kind):
    for k in range(4):
        try: return opts(kind)
        except Exception as e: print(str(e)[:120]); time.sleep(25)
    return opts(kind)

def controls(kind):
    """The ways of drawing, side by side, as the browser and as the screen itself show them."""
    out = {}; d = again("safari")
    def take(n):
        out[n] = full(shot(d, "%s-c-%s" % (kind, n))); f = "out/%s-c-%s-screen.png" % (kind, n)
        if os.system("screencapture -x " + f) == 0 and os.path.exists(f):
            im = Image.open(f).convert("RGB"); out[n + "_screen"] = full(im); im.thumbnail((1000, 1000)); im.save(f.replace("png", "jpg"), quality=75); os.remove(f)
    try:
        d.set_window_size(1280, 860); d.get(URL.split("?")[0] + "privacy.html"); time.sleep(3); d.execute_script(GRID); time.sleep(3); take("grid")
        for w in ("soft", "dom", "gl", "2d"):
            d.get(URL + "&draw=" + w); time.sleep(9); take("top-" + w); d.execute_script("scrollTo(0,innerHeight*2.7)"); time.sleep(3); take("scroll-" + w)
            out["how-" + w] = d.execute_script("return WORLD.how()+' '+WORLD.ms()+' ms a frame'")
            out["fps-" + w] = d.execute_async_script("var cb=arguments[0],n=0,t=performance.now();(function f(){n++;performance.now()-t>2000?cb(Math.round(n/2)):requestAnimationFrame(f)})()")
    except Exception as e: out["error"] = str(e)[:300]
    try: d.quit()
    except Exception: pass
    json.dump(out, open("out/%s-controls.json" % kind, "w"), indent=1); print(json.dumps(out), flush=True)

for kind in sys.argv[1:]:
    if kind.endswith("+"): controls(kind[:-1]); continue
    res = {"browser": kind}
    try:
        d = None
        for k in range(5):
            try: d = opts(kind); break
            except Exception as e: res["start"] = str(e)[:300]; time.sleep(20)
        if d is None: raise Exception("could not start: " + res["start"])
        if not kind.startswith("ios"): d.set_window_size(1280, 860)
        d.set_script_timeout(20); d.get(URL); time.sleep(9)
        res.update(d.execute_script(STATE)); res["version"] = d.capabilities.get("browserVersion")
        a = shot(d, kind + "-1-top"); time.sleep(2); b = shot(d, kind + "-2-two-seconds-later"); res["moved_by_itself_%"] = moved(a, b); res["not_blank_%"] = full(a)
        res["frames_per_second"] = d.execute_async_script("var cb=arguments[0],n=0,t=performance.now();(function f(){n++;performance.now()-t>2000?cb(Math.round(n/2)):requestAnimationFrame(f)})()")
        for i, k in enumerate((1.5, 2.9, 4.9)):
            d.execute_script("window.scrollTo(0,innerHeight*%s)" % k); time.sleep(3); c = shot(d, "%s-%d-scroll" % (kind, i + 3)); res["changed_after_scroll_%d_%%" % (i + 1)] = moved(b, c); b = c
        d.execute_script("window.scrollTo(0,0)"); time.sleep(1)
        d.execute_script("document.querySelector('#mOpen')&&document.querySelector('#mOpen').click()"); time.sleep(1)
        res["code_form_opens"] = d.execute_script("return !document.querySelector('#mForm').hidden"); shot(d, kind + "-6-code-form")
        d.quit()
    except Exception as e:
        res["error"] = str(e)[:400]
        try: d.quit()
        except Exception: pass
    json.dump(res, open("out/%s.json" % kind, "w"), indent=1); print(json.dumps(res), flush=True)
