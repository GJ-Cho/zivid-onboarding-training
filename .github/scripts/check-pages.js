// 교육 페이지 자동 검사. 실행: node .github/scripts/check-pages.js [페이지.html ...]
//  1. 옛 내용: SDK 2.10 이하, Zivid One+
//  2. 축 색: X 빨강, Y 초록, Z 파랑 (SVG 글자와, 스크립트가 그리는 3D 이름표)
//  3. PC·휴대폰 너비에서 가로 넘침, 스크립트 오류
// 규칙에 맞는데도 걸리면 그 요소에 data-check-skip="이유"를 붙인다. (3D 이름표에는 통하지 않는다)
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../..');
const VIEWS = [
  { width: 1100, height: 800, colorScheme: 'light' },
  { width: 390, height: 800, colorScheme: 'dark' },
];
const HUES = { X: [345, 12], Y: [100, 170], Z: [200, 235] };

function axisColorOk(axis, [r, g, b]) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (min === 255) return true; // 색 배지 위의 흰 글자
  if (d < 40) return false; // 회색
  const h = (60 * (max === r ? (g - b) / d : max === g ? 2 + (b - r) / d : 4 + (r - g) / d) + 360) % 360;
  const [from, to] = HUES[axis];
  return from > to ? h >= from || h <= to : h >= from && h <= to;
}

// 페이지 안에서 실행된다
function readPage() {
  const old = /(?:SDK|버전)\s*v?2\.(?:\d|10)(?!\d)|One\s?\+/;
  const found = { old: [], axes: [], overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  const skip = (el) => el.closest('script, style, [data-check-skip]');
  const oldBlocks = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walker.nextNode()); ) {
    const el = n.parentElement;
    if (!n.data.trim() || skip(el)) continue;
    // <b>SDK</b> 2.6처럼 나뉜 글자도 잡도록 문단째 본다
    const block = el.closest('p, li, td, th, h1, h2, h3, h4, summary, pre, text') || el;
    if (oldBlocks.has(block)) continue;
    oldBlocks.add(block);
    const t = block.textContent.replace(/\s+/g, ' ').trim();
    const m = t.match(old);
    if (m) found.old.push(t.slice(Math.max(0, m.index - 20), m.index + 40));
  }
  const axisOf = (label) => (label.match(/^([XYZ])(?![A-Za-z0-9])(?!\s*[·,/]\s*[XYZ])/) || [])[1]; // "X · Y · Z"는 축 하나가 아니다
  for (const [label, fill] of window.__canvasText) {
    const hex = fill.match(/^#(..)(..)(..)$/);
    if (axisOf(label)) found.axes.push({ axis: axisOf(label), label, fill, rgb: hex ? hex.slice(1).map((x) => parseInt(x, 16)) : fill.match(/[\d.]+/g).slice(0, 3).map(Number) });
  }
  for (const text of document.querySelectorAll('svg text')) {
    const label = text.textContent.trim();
    const axis = axisOf(label);
    if (!axis || skip(text)) continue;
    const w = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    let n = w.nextNode();
    while (!n.data.trim()) n = w.nextNode();
    const fill = getComputedStyle(n.parentElement).fill;
    found.axes.push({ axis, label, fill, rgb: (fill.match(/[\d.]+/g) || []).slice(0, 3).map(Number) });
  }
  return found;
}

// 3D 이름표는 캔버스에 글자를 써서 만든다. 실제로 쓴 글자와 색을 적어 둔다 (페이지 안에서 실행)
function recordCanvasText() {
  window.__canvasText = [];
  const draw = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (t, ...rest) {
    window.__canvasText.push([String(t).trim(), this.fillStyle]);
    return draw.call(this, t, ...rest);
  };
}

(async () => {
  const files = process.argv.length > 2 ? process.argv.slice(2) : fs.readdirSync(root).filter((f) => f.endsWith('.html')).sort();
  if (!files.length) throw new Error('검사할 페이지가 없습니다');
  const problems = new Set();
  const browser = await chromium.launch();
  for (const file of files) {
    const checkAxes = (labels) => {
      for (const a of labels) if (!axisColorOk(a.axis, a.rgb)) problems.add(`${file}: 축 색 "${a.label}" ${a.fill}`);
    };
    for (const { colorScheme, ...viewport } of VIEWS) {
      const page = await browser.newPage({ viewport, colorScheme });
      page.on('pageerror', (e) => problems.add(`${file}: 스크립트 오류 ${e.message}`));
      await page.route(/^https?:/, (r) => r.abort()); // 바깥 글꼴 없이도 넘치지 않아야 한다
      await page.addInitScript(recordCanvasText);
      await page.goto('file://' + path.resolve(root, file));
      await page.waitForTimeout(300);
      const r = await page.evaluate(readPage);
      for (const t of r.old) problems.add(`${file}: 옛 내용 "${t}"`);
      if (r.overflow > 0) problems.add(`${file}: ${viewport.width}px에서 가로로 ${r.overflow}px 넘침`);
      checkAxes(r.axes);
      await page.close();
    }
  }
  await browser.close();
  for (const p of problems) console.log(p);
  console.log(`페이지 ${files.length}개, 문제 ${problems.size}개`);
  process.exitCode = problems.size ? 1 : 0;
})();
