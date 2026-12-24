// 교육 페이지 자동 검사. 실행: node .github/scripts/check-pages.js [페이지.html ...]
//  1. 옛 내용: SDK 2.10 이하, Zivid One+
//  2. 축 색: X 빨강, Y 초록, Z 파랑 (SVG 글자와, 스크립트가 그리는 3D 이름표)
//  3. PC·휴대폰 너비에서 가로 넘침, 스크립트 오류, 없는 파일. 접힌 글을 펴고 버튼을 한 번씩 누르며 본다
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
  const old = /SDK[^\d]{0,8}(?:1\.\d+|2\.(?:\d|10))(?!\d)|(?<![\d.])(?:1\.\d+|2\.(?:\d|10))(?:\.\d+)?\s*SDK|One\s?\+|One Plus|Zivid\s?1\+/i;
  const found = { old: [], axes: [] };
  const skip = (el) => el.closest('script, style, [data-check-skip]');
  const checkOld = (raw) => {
    const t = raw.replace(/\s+/g, ' ').trim();
    const m = t.match(old);
    if (m) found.old.push(t.slice(Math.max(0, m.index - 20), m.index + 40));
  };
  const oldBlocks = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walker.nextNode()); ) {
    const el = n.parentElement;
    if (!n.data.trim() || skip(el)) continue;
    // <b>SDK</b> 2.6처럼 나뉜 글자도 잡도록 문단째 본다
    const block = el.closest('p, li, td, th, h1, h2, h3, h4, summary, pre, text') || el;
    if (oldBlocks.has(block)) continue;
    oldBlocks.add(block);
    checkOld(block.textContent);
  }
  for (const el of document.querySelectorAll('[alt], [aria-label], [title]')) {
    if (!skip(el)) for (const a of ['alt', 'aria-label', 'title']) checkOld(el.getAttribute(a) || '');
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

// 접힌 글을 모두 펴고 버튼을 한 번씩 누르며, 가장 많이 넘친 순간을 돌려준다 (페이지 안에서 실행)
function widestOverflow() {
  const doc = document.documentElement;
  let worst = { px: 0, when: '' };
  const measure = (when) => {
    const px = doc.scrollWidth - doc.clientWidth;
    if (px > worst.px) worst = { px, when };
  };
  measure('처음 화면');
  for (const d of document.querySelectorAll('details')) d.open = true;
  measure('접힌 글을 폈을 때');
  for (const b of document.querySelectorAll('button, [role=tab], input[type=radio], input[type=checkbox]')) {
    b.click();
    measure(`"${(b.textContent || b.id).trim().slice(0, 20)}" 누른 뒤`);
  }
  return worst;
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
      page.on('requestfailed', (r) => r.url().startsWith('file:') && problems.add(`${file}: 없는 파일 ${path.basename(r.url())}`));
      await page.route(/^https?:/, (r) => r.abort()); // 바깥 글꼴 없이도 넘치지 않아야 한다
      await page.addInitScript(recordCanvasText);
      await page.goto('file://' + path.resolve(root, file));
      await page.waitForTimeout(300);
      const before = await page.evaluate(readPage);
      const overflow = await page.evaluate(widestOverflow);
      await page.waitForTimeout(300);
      const after = await page.evaluate(readPage); // 버튼을 눌러야 나오는 글자까지 본다
      for (const t of [...before.old, ...after.old]) problems.add(`${file}: 옛 내용 "${t}"`);
      if (overflow.px > 0) problems.add(`${file}: ${viewport.width}px에서 가로로 ${overflow.px}px 넘침 (${overflow.when})`);
      checkAxes([...before.axes, ...after.axes]);
      await page.close();
    }
  }
  await browser.close();
  for (const p of problems) console.log(p);
  console.log(`페이지 ${files.length}개, 문제 ${problems.size}개`);
  process.exitCode = problems.size ? 1 : 0;
})();
