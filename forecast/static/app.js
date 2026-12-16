const byId = id => document.getElementById(id);
const number = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long" });
const fmt = v => v == null || !Number.isFinite(Number(v)) ? "—" : number.format(Number(v));

const targets = [
  { key: "P_in", chart: "chart-inlet", color: "#c2410c", band: "rgba(194,65,12,.14)" },
  { key: "P_out", chart: "chart-outlet", color: "#0f766e", band: "rgba(15,118,110,.14)" }
];
let modelKey = "randomforest";
let activeRows = null;
let activeRequest = null;

function status(message = "", error = false) {
  const node = byId("status");
  node.textContent = message;
  node.classList.toggle("error", error);
}

function showResult(result) {
  const date = dateFormat.format(new Date(result.date + "T12:00:00"));
  byId("result-title").textContent = `${result.station} · ${date}`;

  const parts = ["Random Forest"];
  for (const [key, label] of [["P_in", "P_in"], ["P_out", "P_out"]]) {
    const s = result.metrics?.[key];
    if (s?.points) parts.push(`${label}: MAPE ${fmt(s.mape)}%, MAE ${fmt(s.mae)}`);
  }
  if (parts.length === 1) parts.push("фактических замеров за эти сутки пока нет");
  byId("result-info").textContent = parts.join(" · ");

  const body = byId("forecast-rows");
  body.replaceChildren();
  for (const item of result.rows ?? []) {
    const row = body.insertRow();
    const hour = document.createElement("th");
    hour.scope = "row";
    hour.textContent = item.DateTime.slice(11, 16) + (item.source === "interpolated" ? " *" : "");
    if (item.source === "interpolated") hour.classList.add("interpolated");
    row.append(hour);
    for (const { key } of targets) {
      row.insertCell().textContent = fmt(item[key]);
      row.insertCell().textContent = fmt(item[key + "_actual"]);
    }
  }
  activeRows = result.rows ?? [];
  byId("results").hidden = false;
  requestAnimationFrame(drawCharts);
}

function drawCharts() {
  if (!activeRows?.length) return;
  for (const t of targets) drawChart(activeRows, t);
}

function drawChart(rows, { key, chart, color, band }) {
  const canvas = byId(chart);
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const dpi = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpi);
  canvas.height = Math.round(height * dpi);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpi, 0, 0, dpi, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const values = rows.flatMap(r => [r[key], r[key + "_lower"], r[key + "_upper"], r[key + "_actual"]]).filter(Number.isFinite);
  if (!values.length) {
    ctx.fillStyle = "#8a8279"; ctx.font = "13px system-ui, sans-serif"; ctx.textAlign = "center";
    ctx.fillText("Нет данных", width / 2, height / 2);
    return;
  }
  const min = Math.min(...values), max = Math.max(...values);
  const pad = Math.max((max - min) * .1, .2);
  const low = min - pad, high = max + pad;
  const left = 46, right = width - 8, top = 8, bottom = height - 22;
  const x = i => left + (right - left) * i / Math.max(rows.length - 1, 1);
  const y = v => bottom - (bottom - top) * (v - low) / (high - low);

  // grid + y labels
  ctx.font = "11px system-ui, sans-serif";
  ctx.lineWidth = 1;
  ctx.strokeStyle = "#ece6db";
  ctx.fillStyle = "#8a8279";
  ctx.textAlign = "right";
  for (let i = 0; i <= 4; i++) {
    const v = low + (high - low) * i / 4;
    const py = Math.round(y(v)) + .5;
    ctx.beginPath(); ctx.moveTo(left, py); ctx.lineTo(right, py); ctx.stroke();
    ctx.fillText(fmt(v), left - 6, py + 4);
  }
  // x labels
  ctx.textAlign = "center";
  const step = width < 450 ? 6 : 3;
  for (let h = 0; h < rows.length; h += step) ctx.fillText(String(h).padStart(2, "0"), x(h), height - 6);

  // 90% band
  const up = rows.map((r, i) => Number.isFinite(r[key + "_upper"]) ? [x(i), y(r[key + "_upper"])] : null);
  const lo = rows.map((r, i) => Number.isFinite(r[key + "_lower"]) ? [x(i), y(r[key + "_lower"])] : null);
  if (up.every(Boolean) && lo.every(Boolean)) {
    ctx.beginPath();
    up.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
    for (let i = lo.length - 1; i >= 0; i--) ctx.lineTo(lo[i][0], lo[i][1]);
    ctx.closePath(); ctx.fillStyle = band; ctx.fill();
  }

  // forecast line (step-like smoothness not needed, plain polyline)
  ctx.beginPath();
  let started = false;
  rows.forEach((r, i) => {
    if (!Number.isFinite(r[key])) return;
    if (started) ctx.lineTo(x(i), y(r[key])); else { ctx.moveTo(x(i), y(r[key])); started = true; }
  });
  ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.stroke();

  // actual: small diamonds
  ctx.fillStyle = "#2a2622";
  rows.forEach((r, i) => {
    const a = r[key + "_actual"];
    if (!Number.isFinite(a)) return;
    const cx = x(i), cy = y(a), s = 3.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy - s); ctx.lineTo(cx + s, cy); ctx.lineTo(cx, cy + s); ctx.lineTo(cx - s, cy);
    ctx.closePath(); ctx.fill();
  });
}

async function initialize() {
  const response = await fetch("/api/stations");
  if (!response.ok) throw new Error("Не удалось загрузить список станций.");
  const { stations = [], default_date, models = {} } = await response.json();
  const keys = Object.keys(models);
  modelKey = keys.find(k => /random/i.test(k)) || keys[0] || "randomforest";
  const select = byId("station");
  select.replaceChildren();
  for (const s of stations) select.add(new Option(s, s));
  if (default_date) byId("date").value = default_date;
  if (!stations.length) status("Список станций пуст.", true);
}

byId("forecast-form").addEventListener("submit", async event => {
  event.preventDefault();
  const submit = byId("submit");
  submit.disabled = true;
  status("Выполняется расчёт…");
  const query = new URLSearchParams({ station: byId("station").value, date: byId("date").value, model: modelKey });
  try {
    const response = await fetch("/api/forecast?" + query, { method: "POST" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось построить прогноз.");
    showResult(result);
    activeRequest = { query, filename: "pressure-" + result.station.slice(3) + "-" + result.date + ".csv" };
    status();
  } catch (error) {
    byId("results").hidden = true; activeRows = null; activeRequest = null;
    status(error.message || "Не удалось построить прогноз.", true);
  } finally { submit.disabled = false; }
});

byId("download").addEventListener("click", async () => {
  if (!activeRequest) return;
  const { query, filename } = activeRequest;
  const button = byId("download");
  button.disabled = true;
  try {
    const response = await fetch("/api/export?" + query, { method: "POST" });
    if (!response.ok) {
      let message = "Не удалось скачать файл.";
      try { message = (await response.json()).error || message; } catch {}
      throw new Error(message);
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { status(error.message || "Не удалось скачать файл.", true); }
  finally { button.disabled = false; }
});

window.addEventListener("resize", drawCharts);
initialize().catch(error => status(error.message || "Ошибка инициализации.", true));
