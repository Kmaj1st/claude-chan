// Opt-in e2e for the Live2D (Cubism) renderer in headless Chrome/Edge (puppeteer-core, system browser).
// Nothing third-party is committed: point it at a model folder on disk (the owner's export, or a Live2D sample such as
// Haru from github.com/Live2D/CubismWebSamples, Free Material License) and optionally a local Cubism Core.
//   LIVE2D_MODEL_DIR  folder with one *.model3.json (required, else the test is skipped)
//   LIVE2D_CORE       local live2dcubismcore.min.js (optional; default: the official Live2D CDN, needs network)
//   LIVE2D_EXPRESSION model expression id to map 'smile' onto (optional; default: 'smile' if it has one, else its first)
// Covers: npm-module mount, model + motion + expression, drag/click reactions, console API, fallback to sprites
// (bad model, bad core), and the hot-load loader with renderer 'live2d' (runtime from script tags) vs. default
// sprites (no Live2D request at all), and the parameter values the Core gets with an expression on (E).
// Run: npm run build:loader && npm run test:live2d
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { createServer } from 'vite';
import puppeteer from 'puppeteer-core';

const modelDir = process.env.LIVE2D_MODEL_DIR;
const corePath = process.env.LIVE2D_CORE;
if (!modelDir || !existsSync(modelDir)) {
 console.log('live2d e2e: skipped (set LIVE2D_MODEL_DIR; see docs/LIVE2D.md)');
 process.exit(0);
}
const modelFile = readdirSync(modelDir).find((f) => f.endsWith('.model3.json'));
if (!modelFile) {
 console.error('live2d e2e: no *.model3.json in ' + modelDir);
 process.exit(2);
}
const model3 = JSON.parse(readFileSync(join(modelDir, modelFile), 'utf8'));
const exprs = model3.FileReferences?.Expressions ?? [];
const firstExpr = (exprs.find((e) => e.Name === 'smile') ?? exprs[0])?.Name;
const smileId = process.env.LIVE2D_EXPRESSION || firstExpr || null;
const CANDIDATES = [
 process.env.CHROME_PATH,
 'C:/Program Files/Google/Chrome/Application/chrome.exe',
 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
 '/usr/bin/google-chrome',
 '/usr/bin/chromium',
];
const executablePath = CANDIDATES.find((p) => p && existsSync(p));
if (!executablePath) {
 console.error('live2d e2e: no Chrome/Edge found; set CHROME_PATH');
 process.exit(2);
}
const CORE_URL = corePath && existsSync(corePath) ? '/l2d-core.js' : 'https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js';

const root = process.cwd();
const FILES = {
 '/l2d-core.js': corePath,
 '/l2d-pixi.js': join(root, 'node_modules/pixi.js/dist/browser/pixi.min.js'),
 '/l2d-cubism4.js': join(root, 'node_modules/pixi-live2d-display/dist/cubism4.min.js'),
 '/hotload/loader.js': join(root, 'hotload/loader.js'),
};
const MIME = { '.json': 'application/json', '.js': 'text/javascript', '.png': 'image/png', '.moc3': 'application/octet-stream' };
const serveFixtures = {
 name: 'serve-live2d-fixture',
 configureServer(server) {
 server.middlewares.use((req, res, next) => {
 const url = decodeURIComponent((req.url || '').split('?')[0]);
 if (url === '/blank') {
 res.setHeader('content-type', 'text/html');
 return res.end('<!doctype html><html><head><meta charset="utf-8"><title>blank</title></head><body><h1>blank</h1></body></html>');
 }
 const fixed = FILES[url];
 if (fixed && existsSync(fixed)) {
 res.setHeader('content-type', 'text/javascript');
 return res.end(readFileSync(fixed));
 }
 if (!url.startsWith('/l2d-model/')) return next();
 const file = normalize(join(modelDir, url.slice('/l2d-model/'.length)));
 if (!file.startsWith(normalize(modelDir)) || !existsSync(file) || !statSync(file).isFile()) {
 res.statusCode = 404;
 return res.end('not found');
 }
 res.setHeader('content-type', MIME[extname(file)] || 'application/octet-stream');
 res.end(readFileSync(file));
 });
 },
};

let failures = 0;
const check = (name, ok, extra = '') => {
 console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + extra));
 if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = await createServer({ configFile: 'vite.config.ts', logLevel: 'error', server: { port: 5198 }, plugins: [serveFixtures] });
await server.listen();
const url = server.resolvedUrls.local[0];
const MODEL = '/l2d-model/' + modelFile;
const browser = await puppeteer.launch({
 executablePath,
 headless: true,
 args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

async function newPage() {
 const page = await browser.newPage();
 await page.setViewport({ width: 900, height: 700 });
 const log = { errors: [], warns: [], requests: [] };
 page.on('pageerror', (e) => log.errors.push(String(e)));
 page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'warn' || m.type() === 'error') log.warns.push(m.text()); });
 page.on('request', (r) => log.requests.push(r.url()));
 return { page, log };
}

// Waits in the page until the mascot reports ready (or 25 s).
const WAIT_READY = `(c) => new Promise((res) => { let done = false; c.on('ready', () => { done = true; res(true); }); c.ready.then(() => setTimeout(() => res(done || true), 50)); setTimeout(() => res(false), 25000); })`;

try {
 const entry = '/@fs/' + root.split(String.fromCharCode(92)).join('/') + '/src/index.ts';

 // A. npm module: renderer live2d, model, motion, expression, console API, drag and click reactions.
 {
 const { page, log } = await newPage();
 await page.goto(url, { waitUntil: 'networkidle0' });
 const res = await page.evaluate(async (entry, model, coreUrl, smileId, waitReady) => {
 const { mount } = await import(entry);
 document.querySelectorAll('claude-chan,claude-chan-host').forEach((n) => n.remove());
 for (const k of Object.keys(window)) if (k === 'claudeChan') delete window[k];
 const c = mount(document.body, { renderer: 'live2d', model, coreUrl, position: 'bottom-right', size: 300, consoleApi: 'claudeChanL2D',
 expressions: smileId ? { smile: smileId } : undefined });
 await (0, eval)(waitReady)(c);
 const host = [...document.querySelectorAll('claude-chan-host')].pop();
 const sr = host.shadowRoot;
 const cv = sr.querySelector('canvas');
 const holder = () => sr.querySelector('[data-l2d-motion],[data-l2d-expression]') || (cv && cv.parentElement);
 const started = [];
 c.on('motionstart', (d) => started.push(d.motion));
 c.act({ motion: 'wave', expression: 'smile', priority: 'high' });
 await new Promise((r) => setTimeout(r, 900));
 const api = window.claudeChanL2D;
 const lines = api.help();
 const before = api.getPosition();
 api.setPosition({ x: 50, y: 60 });
 const moved = api.getPosition();
 api.resetPosition();
 const reset = api.getPosition();
 api.hide(); const hidden = c.isHidden(); api.show(); const shown = !c.isHidden();
 const t1 = api.toggle(); const t2 = api.toggle();
 const stage = sr.querySelector('.stage');
 const b = stage.getBoundingClientRect();
 window.__l2d = { c, started };
 return {
 renderer: api.renderer, simplified: api.isSimplified, ctrlRenderer: c.renderer,
 canvas: !!cv, w: cv ? cv.width : 0, core: !!window.Live2DCubismCore,
 motion: holder()?.dataset.l2dMotion ?? null, expression: holder()?.dataset.l2dExpression ?? null,
 helpOk: Array.isArray(lines) && lines.some((l) => String(l).includes('live2d')),
 before, moved, reset, hidden, shown, t1, t2, started: [...started],
 stage: { x: b.left + b.width / 2, y: b.top + b.height / 2 },
 };
 }, entry, MODEL, CORE_URL, smileId, WAIT_READY);
 check('A renderer reports live2d (console API and controller)', res.renderer === 'live2d' && res.ctrlRenderer === 'live2d' && res.simplified === false, JSON.stringify(res));
 check('A Cubism Core loaded (' + CORE_URL + ')', res.core, JSON.stringify(res));
 check('A model renders into a canvas', res.canvas && res.w > 0, JSON.stringify(res));
 check('A act({motion:"wave"}) starts a model motion group', res.started.includes('wave') && !!res.motion, JSON.stringify(res));
 check('A act({expression:"smile"}) applies the mapped expression' + (smileId ? '' : ' (model has no expressions: skipped)'), !smileId || res.expression === smileId, JSON.stringify(res));
 check('A help() mentions the renderer', res.helpOk, JSON.stringify(res));
 check('A setPosition/getPosition/resetPosition', res.moved.x === 50 && res.moved.y === 60 && res.reset.x === res.before.x && res.reset.y === res.before.y, JSON.stringify(res));
 check('A hide/show/toggle', res.hidden && res.shown && res.t1 === false && res.t2 === true, JSON.stringify(res));

 // Drag the character (headless browser mouse, not the user's input) and click it.
 await page.evaluate(() => window.__l2d.c.stop());
 await page.mouse.move(res.stage.x, res.stage.y);
 await page.mouse.down();
 for (let i = 1; i <= 8; i++) await page.mouse.move(res.stage.x - i * 20, res.stage.y - i * 10);
 await page.mouse.up();
 await sleep(400);
 const afterDrag = await page.evaluate(() => ({ pos: window.claudeChanL2D.getPosition(), started: [...window.__l2d.started] }));
 check('A drag moves the mascot', afterDrag.pos.x < res.reset.x - 100, JSON.stringify(afterDrag));
 check('A drag reaction plays (surprised)', afterDrag.started.includes('surprised'), JSON.stringify(afterDrag));
 await page.evaluate(() => window.__l2d.c.stop());
 const s2 = await page.evaluate(() => { const b = [...document.querySelectorAll('claude-chan-host')].pop().shadowRoot.querySelector('.stage').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
 await page.mouse.click(s2.x, s2.y);
 await sleep(300);
 const afterClick = await page.evaluate(() => [...window.__l2d.started]);
 check('A click reaction plays (wave)', afterClick.filter((m) => m === 'wave').length >= 2, JSON.stringify(afterClick));

 // Whole-body stand-in (motions.json "wholeBody": true, for a moc without body deformers): the model must keep moving
 // while idle (breathing) and sway when a motion animates the body parameters.
 let wholeBody = false;
 try { wholeBody = JSON.parse(readFileSync(join(modelDir, 'motions.json'), 'utf8')).wholeBody === true; } catch { /* no motions.json */ }
 if (wholeBody) {
 const sampleBody = async (ms) => {
 const seen = new Set();
 for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
 seen.add(await page.evaluate(() => [...document.querySelectorAll('claude-chan-host')].pop().shadowRoot.querySelector('[data-l2d-body]')?.dataset.l2dBody ?? null));
 }
 return [...seen].filter((v) => v && v !== 'on').map((v) => v.split(' ').map(Number));
 };
 await page.evaluate(() => window.__l2d.c.stop());
 await sleep(600);
 const idle = await sampleBody(1800);
 check('A whole-body stand-in breathes while idle', new Set(idle.map((v) => v[3])).size >= 3 && idle.every((v) => v[3] >= 1 && v[3] <= 1.02), JSON.stringify(idle.slice(0, 6)));
 await page.evaluate(() => window.__l2d.c.act({ motion: 'happy', priority: 'high' }));
 const happy = await sampleBody(2000);
 check('A whole-body stand-in sways during a body motion (happy)', happy.some((v) => Math.abs(v[0]) > 0.3) && happy.every((v) => Math.abs(v[0]) <= 8), JSON.stringify(happy.slice(0, 6)));
 } else console.log('SKIP whole-body stand-in (motions.json has no "wholeBody": true)');
 check('A no page errors', log.errors.length === 0, log.errors.join(' | '));
 check('A no fallback warning', !log.warns.some((w) => w.includes('failed to load')), log.warns.join(' | '));
 await page.evaluate(() => window.__l2d.c.destroy());
 await page.close();
 }

 // B/C. Fallback to sprites when the model or the Cubism Core cannot load.
 for (const [name, opts] of [['B missing model', { model: '/l2d-model/missing.model3.json', coreUrl: CORE_URL }], ['C blocked Cubism Core', { model: MODEL, coreUrl: '/no-such-core.js' }]]) {
 const { page, log } = await newPage();
 await page.goto(url, { waitUntil: 'networkidle0' });
 const res = await page.evaluate(async (entry, opts, waitReady) => {
 const { mount } = await import(entry);
 document.querySelectorAll('claude-chan,claude-chan-host').forEach((n) => n.remove());
 const c = mount(document.body, { renderer: 'live2d', ...opts, sprites: '/chars/', consoleApi: false });
 const ok = await (0, eval)(waitReady)(c);
 await new Promise((r) => setTimeout(r, 300));
 const sr = [...document.querySelectorAll('claude-chan-host')].pop().shadowRoot;
 return { ok, renderer: c.renderer, canvas: !!sr.querySelector('canvas'), img: !!sr.querySelector('img') };
 }, entry, opts, WAIT_READY);
 check(name + ': falls back to sprites, mascot still shown', res.renderer === 'sprites' && !res.canvas && res.img, JSON.stringify(res));
 check(name + ': warns once with the fallback message', log.warns.some((w) => w.includes('Live2D model failed to load')), log.warns.join(' | '));
 await page.close();
 }

 // D. Hot-load loader: renderer live2d (runtime via script tags), then default sprites must fetch nothing Live2D.
 if (!existsSync(FILES['/hotload/loader.js'])) {
 check('D hot-load (run npm run build:loader first)', false);
 } else {
 const inject = async (page, cfg) => page.evaluate(async (cfg, waitReady) => {
 window.claudeChanConfig = cfg;
 await new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/hotload/loader.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
 const inst = window.__claudeChanLoader;
 if (!inst) return { mounted: false };
 await (0, eval)(waitReady)(inst.controller);
 await new Promise((r) => setTimeout(r, 300));
 const r = { mounted: true, renderer: window.claudeChan.renderer, simplified: window.claudeChan.isSimplified };
 window.claudeChan.unload();
 r.unloaded = !document.querySelector('claude-chan-loader') && window.claudeChan === undefined;
 return r;
 }, cfg, WAIT_READY);
 const runtime = { pixi: '/l2d-pixi.js', live2d: '/l2d-cubism4.js' };
 {
 const { page, log } = await newPage();
 await page.goto(url + 'blank', { waitUntil: 'networkidle0' });
 const res = await inject(page, { renderer: 'live2d', model: MODEL, coreUrl: CORE_URL, live2dRuntime: runtime, sprites: '/chars/' });
 check('D hot-load renderer:"live2d" shows the Live2D model', res.mounted && res.renderer === 'live2d', JSON.stringify(res) + ' ' + log.warns.join(' | '));
 check('D hot-load unload() removes it', res.unloaded === true, JSON.stringify(res));
 check('D hot-load no page errors', log.errors.length === 0, log.errors.join(' | '));
 await page.close();
 }
 {
 const { page, log } = await newPage();
 await page.goto(url + 'blank', { waitUntil: 'networkidle0' });
 const res = await inject(page, { renderer: 'live2d', model: '/l2d-model/missing.model3.json', coreUrl: CORE_URL, live2dRuntime: runtime, sprites: '/chars/' });
 check('D hot-load live2d with a missing model falls back to sprites', res.mounted && res.renderer === 'sprites', JSON.stringify(res) + ' ' + log.warns.join(' | '));
 await page.close();
 }
 {
 const { page, log } = await newPage();
 await page.goto(url + 'blank', { waitUntil: 'networkidle0' });
 const res = await inject(page, { sprites: '/chars/' });
 const l2dReq = log.requests.filter((u) => /pixi|cubism|live2d|l2d-/i.test(u));
 check('D hot-load default is sprites', res.mounted && res.renderer === 'sprites', JSON.stringify(res));
 check('D hot-load default fetches nothing Live2D', l2dReq.length === 0, l2dReq.join(' | '));
 await page.close();
 }
 }

 // E. Expression against the shared pose: parameter values at the moment the Core computes the model (coreModel.update),
 // at idle, with the real expression manager. Values, not pixels, so an unrigged parameter counts too.
 if (!smileId) console.log('SKIP E expression values (the model has no expressions)');
 else {
 const file = model3.FileReferences.Expressions.find((e) => e.Name === smileId)?.File;
 const own = file ? JSON.parse(readFileSync(join(modelDir, file), 'utf8')).Parameters ?? [] : [];
 const otherId = exprs.find((e) => e.Name !== smileId)?.Name ?? null;
 const { page, log } = await newPage();
 await page.goto(url + 'blank', { waitUntil: 'networkidle0' });
 const r = await page.evaluate(async (dir, model, coreUrl, smileId, otherId) => {
 const [{ Live2DPuppet }, { Engine }, { neutralPose, PARAMS }] = await Promise.all(['live2d', 'engine', 'types'].map((f) => import(dir + f + '.ts')));
 const p = new Live2DPuppet({ model, coreUrl, map: { expressions: { smile: smileId, sad: 'e2e-multiply', angry: 'e2e-overwrite', blush: 'e2e-add', surprised: otherId ?? 'e2e-none', neutral: 'e2e-none' }, motions: {} } });
 p.element.style.cssText = 'width:300px;height:450px';
 document.body.appendChild(p.element);
 await p.init();
 const im = p.model.internalModel;
 const em = im.motionManager.expressionManager;
 // One expression per blend type, built by the library itself, so the check does not depend on the model.
 const P = (Id, Value, Blend) => ({ Id, Value, Blend });
 for (const [Name, Parameters] of Object.entries({
 'e2e-add': [P('ParamBrowLY', 0.5, 'Add'), P('ParamEyeLOpen', 0.2, 'Add'), P('ParamMouthOpenY', 0.2, 'Add')],
 'e2e-multiply': [P('ParamEyeLOpen', 0.5, 'Multiply')],
 'e2e-overwrite': [P('ParamBrowLY', -0.5, 'Overwrite'), P('ParamEyeLOpen', 0.6, 'Overwrite'), P('ParamMouthOpenY', 0.3, 'Overwrite')],
 })) {
 em.expressions[em.definitions.length] = em.createExpression({ FadeInTime: 0.2, FadeOutTime: 0.2, Parameters });
 em.definitions.push({ Name, File: '' });
 }
 let frame = null;
 let onFrame = null;
 const update = im.coreModel.update;
 im.coreModel.update = function () {
 frame = Object.fromEntries(PARAMS.map((id) => [id, Math.round(this.getParameterValueById(id) * 1000) / 1000]));
 onFrame?.(frame);
 return update.apply(this, arguments);
 };
 const wait = (ms) => new Promise((res) => setTimeout(res, ms));
 const at = async (expression, over, ms) => { p.render({ ...neutralPose(), ...over }, expression); await wait(ms); return frame; };
 const blink = { ParamEyeLOpen: 0, ParamEyeROpen: 0 };
 const out = { plain: await at('neutral', {}, 300), smile: await at('smile', {}, 1600) };
 out.cleared = await at('neutral', {}, 1600);
 out.again = await at('smile', {}, 1600);
 // Another expression is asked for and withdrawn before its file has loaded: it must not appear later.
 at('surprised', {}, 0);
 await at('smile', {}, 800);
 out.kept = em.currentExpression === em.expressions[em.getExpressionIndex(smileId)];
 for (const [name, e] of [['add', 'blush'], ['multiply', 'sad'], ['overwrite', 'angry']]) {
 out[name] = await at(e, {}, 1600);
 out[name + 'Blink'] = await at(e, blink, 200);
 out[name + 'Talk'] = await at(e, { ParamMouthOpenY: 0.6 }, 200);
 }
 // During a model motion the expression comes on top of the motion's own values: fades in, and never adds up over frames.
 let motionBrow = 0;
 const added = [];
 im.on('afterMotionUpdate', () => { motionBrow = im.coreModel.getParameterValueById('ParamBrowLY'); });
 await at('neutral', {}, 600);
 p.setMotion('wave');
 out.motion = p.playingAuthoredMotion;
 onFrame = (f) => added.push(f.ParamBrowLY - motionBrow);
 await at('blush', {}, 1000);
 onFrame = null;
 p.setMotion(null);
 out.added = { faded: added.some((v) => v > 0.02 && v < 0.48), max: Math.max(...added), last: added.at(-1) };
 // The real engine on top: one blink (at 2 s) and a spoken line while the expression is on.
 const engine = new Engine(p, { random: () => 0 });
 engine.act({ expression: 'smile', duration: 9000 });
 engine.say('x'.repeat(60));
 const seen = { eyeMin: 9, eyeMax: -9, mouthMin: 9, mouthMax: -9 };
 const t0 = performance.now();
 onFrame = (f) => {
 if (performance.now() - t0 < 1500) return;
 seen.eyeMin = Math.min(seen.eyeMin, f.ParamEyeLOpen); seen.eyeMax = Math.max(seen.eyeMax, f.ParamEyeLOpen);
 seen.mouthMin = Math.min(seen.mouthMin, f.ParamMouthOpenY); seen.mouthMax = Math.max(seen.mouthMax, f.ParamMouthOpenY);
 };
 while (performance.now() - t0 < 4000) { engine.tick(performance.now() - t0); await new Promise((res) => requestAnimationFrame(res)); }
 p.destroy();
 return { ...out, seen };
 }, '/@fs/' + root.split(String.fromCharCode(92)).join('/') + '/src/', MODEL, CORE_URL, smileId, otherId);
 const near = (a, b) => Math.abs(a - b) < 0.011;
 const pick = (f, ...ids) => ids.map((id) => id.slice(5) + '=' + f[id]).join(' ');
 const EBM = ['ParamBrowLY', 'ParamEyeLOpen', 'ParamMouthOpenY'];
 const shared = own.filter((q) => q.Id in r.plain && !near(q.Value, q.Blend === 'Multiply' ? 1 : q.Blend === 'Overwrite' ? r.plain[q.Id] : 0));
 const ids = shared.map((q) => q.Id);
 console.log('INFO E neutral: ' + pick(r.plain, ...ids) + ' | ' + smileId + ': ' + pick(r.smile, ...ids));
 for (const n of ['add', 'multiply', 'overwrite']) console.log('INFO E ' + n + ': ' + [n, n + 'Blink', n + 'Talk'].map((k) => pick(r[k], ...EBM)).join(' | '));
 console.log('INFO E engine with ' + smileId + ': ' + JSON.stringify(r.seen));
 const moved = (f) => shared.length > 0 && shared.every((q) => Math.sign(f[q.Id] - r.plain[q.Id]) === Math.sign(q.Blend === 'Multiply' ? q.Value - 1 : q.Blend === 'Overwrite' ? q.Value - r.plain[q.Id] : q.Value));
 if (!shared.length) console.log('SKIP E model expression ' + smileId + ' (changes no shared parameter)');
 else {
 check('E the model expression "' + smileId + '" reaches the Core at idle', moved(r.smile), JSON.stringify(r.smile));
 check('E neutral without a model expression clears it, and it can be shown again', ids.every((id) => near(r.cleared[id], r.plain[id])) && moved(r.again), JSON.stringify([r.cleared, r.again]));
 }
 const is = (f, brow, eye, mouth) => near(f.ParamBrowLY, brow) && near(f.ParamEyeLOpen, eye) && near(f.ParamMouthOpenY, mouth);
 check('E Add blends over the pose', is(r.add, 0.5, r.add.ParamEyeLOpen, 0.2) && r.add.ParamEyeLOpen >= 1, JSON.stringify(r.add));
 check('E Multiply blends over the pose', is(r.multiply, 0, 0.5, 0), JSON.stringify(r.multiply));
 check('E Overwrite wins over the pose', is(r.overwrite, -0.5, 0.6, 0.3), JSON.stringify(r.overwrite));
 check('E a blink closes the eyes under every blend', ['add', 'multiply', 'overwrite'].every((n) => near(r[n + 'Blink'].ParamEyeLOpen, 0)), JSON.stringify([r.addBlink, r.multiplyBlink, r.overwriteBlink]));
 check('E lip-sync opens the mouth under every blend', near(r.addTalk.ParamMouthOpenY, 0.8) && near(r.multiplyTalk.ParamMouthOpenY, 0.6) && near(r.overwriteTalk.ParamMouthOpenY, 0.6), JSON.stringify([r.addTalk, r.multiplyTalk, r.overwriteTalk]));
 if (otherId) check('E an expression withdrawn while it loads does not appear later', r.kept);
 if (!r.motion) console.log('SKIP E expression during a motion (the model has no wave or TapBody group)');
 else check('E during a model motion the expression fades in on top and does not add up', r.added.faded && near(r.added.max, 0.5) && near(r.added.last, 0.5), JSON.stringify(r.added));
 check('E engine blink and speech still move the model', r.seen.eyeMin < 0.4 && r.seen.eyeMax > r.seen.eyeMin + 0.4 && r.seen.mouthMax - r.seen.mouthMin > 0.2, JSON.stringify(r.seen));
 check('E no page errors', log.errors.length === 0, log.errors.join(' | '));
 await page.close();
 }
} finally {
 await browser.close();
 await server.close();
}
console.log(failures ? failures + ' live2d check(s) failed' : 'live2d e2e: all checks passed');
process.exit(failures ? 1 : 0);
