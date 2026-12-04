/**
 * The sample phone screen for the Smoke_Run: an iOS Settings list like the one in the
 * Reference_Images, as a standalone HTML page. shots.ts renders it once in a hidden
 * window and uses the capture as the phone frame for the Host and the viewer.
 */
export const PHONE_SCREEN_SIZE = { width: 390, height: 844 } as const;

const ROWS: readonly (readonly [label: string, color: string, value?: string])[][] = [
  [
    ["Airplane Mode", "#ff9500"],
    ["Wi-Fi", "#007aff", "Home"],
    ["Bluetooth", "#007aff", "On"],
    ["Cellular", "#34c759"],
  ],
  [
    ["Notifications", "#ff3b30"],
    ["Sounds & Haptics", "#ff2d55"],
    ["Focus", "#5856d6"],
    ["Screen Time", "#5856d6"],
  ],
  [["General", "#8e8e93"]],
];

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

export function phoneScreenHtml(): string {
  const groups = ROWS.map(
    (rows) =>
      `<div class="group">${rows
        .map(([label, color, value]) => `<div class="row"><i style="background:${color}"></i><span>${esc(label)}</span><em>${value ? esc(value) + " " : ""}›</em></div>`)
        .join("")}</div>`,
  ).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:${PHONE_SCREEN_SIZE.width}px;height:${PHONE_SCREEN_SIZE.height}px;overflow:hidden;background:#f2f2f7;font-family:-apple-system,system-ui,sans-serif;color:#000}
.status{display:flex;justify-content:space-between;padding:18px 32px 0;font-weight:600;font-size:16px}
h1{font-size:34px;margin:44px 20px 12px}
.search{margin:0 16px 20px;height:36px;border-radius:10px;background:#e3e3e8}
.group{margin:0 16px 28px;background:#fff;border-radius:12px;overflow:hidden}
.row{display:flex;align-items:center;gap:14px;height:46px;padding:0 14px;border-bottom:1px solid #e5e5ea;font-size:17px}
.row:last-child{border-bottom:0}
.row i{width:28px;height:28px;border-radius:7px}
.row span{flex:1}
.row em{font-style:normal;color:#c7c7cc}
</style></head><body><div class="status"><span>9:41</span><span>●●● 100%</span></div><h1>Settings</h1><div class="search"></div>${groups}</body></html>`;
}
/**
 * The sample profile on the swipe-night phone screen (swipe-night Req 10.1): a made-up person
 * drawn with shapes, no photo, in the made-up dating app "kindling".
 */
export const KINDLING_PROFILE = {
  app: "kindling",
  name: "Jordan",
  age: 29,
  bio: "Climbs on weekends. Will judge your coffee order.",
  chips: ["3 miles away", "Bouldering", "Dogs"],
} as const;
/**
 * The swipe-night sample phone screen: a generic dating app profile card mid-swipe, after
 * the prototype's `.date` screen (the swipe-night prototype, prototype.html?app=dating). Same size as the
 * Settings screen; one prototype `cqw` is 1% of the screen width.
 */
export function kindlingScreenHtml(): string {
  const u = (n: number) => `${Math.round(n * PHONE_SCREEN_SIZE.width) / 100}px`;
  const p = KINDLING_PROFILE;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:${PHONE_SCREEN_SIZE.width}px;height:${PHONE_SCREEN_SIZE.height}px;overflow:hidden;background:#fff;color:#111;font-family:-apple-system,system-ui,Helvetica,Arial,sans-serif}
.date{height:100%;display:flex;flex-direction:column;font-size:${u(4)};position:relative}
.bar{display:flex;justify-content:space-between;align-items:center;padding:${u(12)} ${u(5)} ${u(2)};font-weight:800;font-size:${u(6)};letter-spacing:-.03em;color:#e8505b}
.bar i{width:${u(7)};height:${u(7)};border-radius:50%;background:#eee;display:block}
.card{position:relative;flex:1;margin:${u(1)} ${u(3)} 0;border-radius:${u(5)};overflow:hidden;background:linear-gradient(160deg,#f6c177 0%,#e8505b 55%,#6b2d5c 100%);transform:rotate(7deg) translateX(${u(6)});transform-origin:50% 120%;box-shadow:0 ${u(2)} ${u(6)} rgb(0 0 0 / .18)}
.sun{position:absolute;width:${u(46)};height:${u(46)};border-radius:50%;background:#ffe3a3;left:${u(22)};top:${u(18)};opacity:.9}
.hill{position:absolute;left:-10%;right:-10%;height:50%;bottom:18%;border-radius:50% 50% 0 0;background:#3b1d3f;opacity:.55}
.fig{position:absolute;left:50%;bottom:18%;transform:translateX(-50%);width:${u(30)};height:${u(52)}}
.fig .h{position:absolute;left:${u(7)};top:0;width:${u(16)};height:${u(16)};border-radius:50%;background:#2a1330}
.fig .b{position:absolute;left:0;top:${u(15)};width:${u(30)};height:${u(40)};border-radius:${u(14)} ${u(14)} 0 0;background:#2a1330}
.info{position:absolute;left:0;right:0;bottom:0;padding:${u(16)} ${u(5)} ${u(5)};background:linear-gradient(transparent,rgb(0 0 0 / .75));color:#fff}
.info b{font-size:${u(7.5)};font-weight:700}
.info span{font-size:${u(7)};font-weight:300}
.info p{margin:${u(1.5)} 0 0;font-size:${u(3.6)};opacity:.9}
.chips{display:flex;gap:${u(1.5)};margin-top:${u(2)};flex-wrap:wrap}
.chips em{font-style:normal;font-size:${u(3.2)};padding:${u(1)} ${u(2.5)};border-radius:${u(4)};background:rgb(255 255 255 / .22)}
.stamp{position:absolute;top:${u(10)};left:${u(6)};border:${u(1)} solid #3ddc84;color:#3ddc84;font-weight:800;font-size:${u(8)};padding:${u(1)} ${u(3)};border-radius:${u(2)};transform:rotate(-14deg);letter-spacing:.05em}
.acts{display:flex;justify-content:center;align-items:center;gap:${u(6)};padding:${u(4)} 0 ${u(7)}}
.acts span{width:${u(14)};height:${u(14)};border-radius:50%;display:grid;place-items:center;background:#fff;box-shadow:0 ${u(1)} ${u(4)} rgb(0 0 0 / .15);font-size:${u(6.5)};font-weight:700}
.acts span.sm{width:${u(11)};height:${u(11)};font-size:${u(5)}}
.undo{color:#f5a623}.no{color:#e8505b}.star{color:#3b82f6}.yes{color:#3ddc84}
</style></head><body><div class="date">
<div class="bar"><i></i><span>${esc(p.app)}</span><i></i></div>
<div class="card"><span class="sun"></span><span class="hill"></span><span class="fig"><span class="h"></span><span class="b"></span></span><span class="stamp">LIKE</span>
<div class="info"><b>${esc(p.name)}</b> <span>${p.age}</span><p>${esc(p.bio)}</p><div class="chips">${p.chips.map((c) => `<em>${esc(c)}</em>`).join("")}</div></div></div>
<div class="acts"><span class="sm undo">↺</span><span class="no">✕</span><span class="sm star">★</span><span class="yes">♥</span></div>
</div></body></html>`;
}
