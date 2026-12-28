"""Opens the live website in real browsers and records what happened. Signs in to nothing, sends nothing."""
import sys, time, json, os, io
from selenium import webdriver
from PIL import Image, ImageChops
URL = "https://research274.github.io/jnn-outreach-tracker/?v=25"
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

STATE = """var r=document.querySelector('#ride');return {ride:r&&r.className,how:window.WORLD&&WORLD.how(),page:!!window.JNN_OK,
 reduce:matchMedia('(prefers-reduced-motion: reduce)').matches,wide:document.documentElement.scrollWidth-document.documentElement.clientWidth,
 size:innerWidth+'x'+innerHeight,motion:(document.querySelector('.motion')||{}).textContent,ua:navigator.userAgent}"""

def shot(d, name):
    b = d.get_screenshot_as_png(); im = Image.open(io.BytesIO(b)).convert("RGB")
    s = im.copy(); s.thumbnail((1000, 1000)); s.save("out/%s.jpg" % name, quality=78); return im

def moved(a, b):
    if a.size != b.size: return -1
    d = ImageChops.difference(a, b).convert("L").resize((200, 200)); h = d.histogram()
    return round(100 * sum(h[12:]) / sum(h), 1)

for kind in sys.argv[1:]:
    res = {"browser": kind}
    try:
        d = None
        for k in range(3):
            try: d = opts(kind); break
            except Exception as e: res["start"] = str(e)[:300]; time.sleep(20)
        if d is None: raise Exception("could not start: " + res["start"])
        if not kind.startswith("ios"): d.set_window_size(1280, 860)
        d.set_script_timeout(20); d.get(URL); time.sleep(9)
        res.update(d.execute_script(STATE)); res["version"] = d.capabilities.get("browserVersion")
        a = shot(d, kind + "-1-top"); time.sleep(2); b = shot(d, kind + "-2-two-seconds-later"); res["moved_by_itself_%"] = moved(a, b)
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
