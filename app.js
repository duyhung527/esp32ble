'use strict';

const BLE_SERVICE_UUID = '4fafc201-1fb5-459e-8fcc-c5c9c331914b';
const CHAR_TELEMETRY_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26a8';
const CHAR_BMS_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26a9';
const CHAR_CLOCK_CMD_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26aa';
const CHAR_CLOCK_REPLY_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26ab';

const BLE_FRAGMENT_MARKER = 0xc3;
const BLE_FRAGMENT_HEADER_SIZE = 4;
const BLE_FRAGMENT_PAYLOAD_SIZE = 16;
const BLE_DATA_STALE_MS = 3000;
const BLE_SETUP_TIMEOUT_MS = 10000;
const CLOCK_WRITE_TIMEOUT_MS = 4000;
const CLOCK_REPLY_TIMEOUT_MS = 1200;
const CLOCK_ACTION = { off: 3, sync: 5, on: 6 };
const VN_OFFSET_SEC = 7 * 3600;
const RTC_STATES = ['Đang đọc giờ', 'Giờ hợp lệ', 'Không kết nối được', 'Cần đặt lại giờ', 'Lỗi ghi hoặc kiểm tra giờ'];
const CAN_FAULTS = [
  'CAN chưa sẵn sàng', 'Lỗi truyền CAN. Đang chờ thử lại', 'Đã dừng phát sau nhiều lần thử',
  'CAN ở trạng thái Bus-Off. Đã dừng phát', 'Không bật được chế độ phát CAN', 'Không gửi được khung CAN'
];
const CLOCK_REPLY_MESSAGES = [
  'Đã thực hiện lệnh',
  'Giờ điện thoại không hợp lệ',
  'Hãy đồng bộ giờ từ điện thoại trước',
  'CAN chưa sẵn sàng. Hãy thử lại sau',
  'ESP32 đã nhận giờ. Chưa xác nhận được giờ trên RTC',
  'Không lưu được cài đặt. Hãy thử lại'
];

const byId = (id) => document.getElementById(id);

let currentTab = 'home';
let peakChgA = 0.0;
let peakDsgA = 0.0;

let bleSession = null;
let bleConnecting = false;
let pendingClockCommand = null;
let nextClockRequestId;
let bleConnected = false;
let wakeLockSentinel = null;

async function acquireWakeLock() {
  if (!bleConnected || document.visibilityState !== 'visible') return;
  if (!('wakeLock' in navigator)) return;
  if (wakeLockSentinel && !wakeLockSentinel.released) return;
  try {
    const session = bleSession;
    const lock = await navigator.wakeLock.request('screen');
    if (bleSession !== session || !bleConnected || wakeLockSentinel) {
      await lock.release();
      return;
    }
    wakeLockSentinel = lock;
    lock.addEventListener('release', () => {
      if (wakeLockSentinel === lock) wakeLockSentinel = null;
    });
  } catch (_) {}
}

async function releaseWakeLock() {
  if (!wakeLockSentinel) return;
  const lock = wakeLockSentinel;
  wakeLockSentinel = null;
  try {
    await lock.release();
  } catch (_) {}
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && bleConnected) {
    expireBleData();
    acquireWakeLock();
  }
});

let demoTimer = null;
let demoTick = 0;

// --- PORTRAIT ---
// Some mobile browsers allow the native lock only in fullscreen or installed apps.
function updatePortraitFallback() {
  const landscape = screen.orientation?.type?.startsWith('landscape') ??
    (Math.abs(window.orientation) === 90);
  const rotate = navigator.maxTouchPoints > 0 && landscape && innerWidth > innerHeight;
  document.body.classList.toggle('portrait-fallback', rotate);
  if (rotate) {
    const angle = screen.orientation?.angle ?? window.orientation;
    document.body.style.setProperty('--portrait-angle', angle === 270 || angle === -90 ? '90deg' : '-90deg');
  } else {
    document.body.style.removeProperty('--portrait-angle');
  }
}

async function lockPortrait() {
  if (document.hidden || !navigator.maxTouchPoints) return;
  updatePortraitFallback();
  try {
    await screen.orientation?.lock?.('portrait-primary');
  } catch (_) {
    // The CSS fallback stays active while the physical display is sideways.
  }
}

window.addEventListener('pageshow', lockPortrait);
window.addEventListener('resize', updatePortraitFallback);
screen.orientation?.addEventListener?.('change', updatePortraitFallback);
document.addEventListener('fullscreenchange', lockPortrait);
document.addEventListener('visibilitychange', lockPortrait);

// --- THEME ---
const ICON_SUN = '<svg class="theme-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M4.93 4.93l1.77 1.77M17.3 17.3l1.77 1.77M2 12h2.5M19.5 12H22M4.93 19.07l1.77-1.77M17.3 6.7l1.77-1.77"/></svg>';
const ICON_MOON = '<svg class="theme-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z"/></svg>';

function applyTheme(light) {
  document.documentElement.classList.toggle('light', light);
  byId('themeBtn').innerHTML = light ? ICON_MOON : ICON_SUN;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', light ? '#ffffff' : '#161b24');
  try { localStorage.setItem('vf_theme', light ? 'light' : 'dark'); } catch (_) {}
}

try {
  if (localStorage.getItem('vf_theme') === 'light') applyTheme(true);
} catch (_) {}

byId('themeBtn').onclick = () => {
  applyTheme(!document.documentElement.classList.contains('light'));
};


// --- TABS ---
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.onclick = () => {
    currentTab = btn.dataset.tab;
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
    ['home', 'device', 'clock'].forEach((t) => byId('tab-' + t).classList.toggle('active', t === currentTab));
  };
});

// --- INIT 22 CELL SLOTS ---
const cellsGrid = byId('cellsGrid');
for (let i = 1; i <= 22; i++) {
  const div = document.createElement('div');
  div.className = 'c-row';
  div.id = 'crow-' + i;
  div.style.display = 'none';
  div.innerHTML = `<span class="c-idx">${i}:</span><span id="cpill-${i}" class="c-pill">- V</span>`;
  cellsGrid.appendChild(div);
}

// --- CLOCK HELPERS ---
function updatePhoneClock() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  byId('homeClock').textContent = `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtClock(sec) {
  if (!sec) return '--:--:--';
  const d = new Date(sec * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} · ${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
}

function setSideBars(brake, stand, speed, canOk) {
  const color = !canOk
    ? 'var(--track)'
    : brake
      ? 'var(--red)'
      : stand
        ? 'var(--amber)'
        : speed > 0
          ? 'var(--green)'
          : 'var(--track)';
  ['segL1', 'segL2', 'segR1', 'segR2'].forEach((id) => {
    byId(id).style.background = color;
  });
}

// --- BINARY PARSERS ---
function parseTelemetryPacket(dataView) {
  if (dataView.byteLength < 47 || dataView.getUint8(0) !== 1) return null;
  const flags = dataView.getUint16(1, true);
  const flags2 = dataView.getUint8(3);
  const cFlags = dataView.getUint8(4);
  const bit = (v, b) => (v & (1 << b)) !== 0;

  return {
    canOk: bit(flags, 0),
    liveOk: bit(flags, 1),
    bmsOk: bit(flags, 2),
    ecuOk: bit(flags, 3),
    ready: bit(flags, 4),
    sport: bit(flags, 5),
    stand: bit(flags, 6),
    brake: bit(flags, 7),
    charging: bit(flags, 8),
    rev: bit(flags, 9),
    cruise: bit(flags, 10),
    speed: dataView.getUint8(5),
    volt: bit(flags, 11) ? dataView.getUint16(6, true) / 100 : null,
    curr: bit(flags, 11) ? dataView.getInt16(8, true) / 100 : null,
    power: bit(flags, 11) ? dataView.getInt32(10, true) : null,
    soc: bit(flags, 12) ? dataView.getUint8(14) : null,
    soh: bit(flags, 12) ? dataView.getUint8(15) : null,
    batTemp: bit(flags, 13) ? dataView.getInt8(16) : null,
    ecuTemp: bit(flags, 14) ? dataView.getInt16(17, true) : null,
    odo: bit(flags, 15) ? dataView.getUint32(19, true) / 10 : null,
    trip: bit(flags2, 0) ? dataView.getUint16(23, true) / 10 : null,
    whKm: bit(flags2, 1) ? dataView.getUint16(25, true) / 10 : null,
    rangeKm: bit(flags2, 2) ? dataView.getUint16(27, true) / 10 : null,
    rangeWhKm: bit(flags2, 3) ? dataView.getUint16(29, true) / 10 : null,
    whIn: dataView.getUint32(31, true) / 10,
    whOut: dataView.getUint32(35, true) / 10,
    clock: {
      rtcSupported: bit(flags2, 7),
      phone: bit(flags2, 6),
      autoOn: bit(flags2, 4),
      synced: bit(cFlags, 0),
      enabled: bit(cFlags, 1),
      sending: bit(cFlags, 2),
      waiting: bit(cFlags, 3),
      ready: bit(cFlags, 4),
      stopping: bit(cFlags, 5),
      fault: bit(cFlags, 6),
      normalMode: bit(cFlags, 7),
      frames: dataView.getUint32(39, true),
      nowSec: dataView.getUint32(43, true)
    }
  };
}

function parseBmsPacket(dataView) {
  if (dataView.byteLength < 70 || dataView.getUint8(0) !== 1) return null;
  const flags = dataView.getUint8(1);
  const bit = (b) => (flags & (1 << b)) !== 0;

  const temps = [];
  for (let i = 0; i < 4; i++) {
    const t = dataView.getInt8(14 + i);
    temps.push(t === -128 ? null : t);
  }

  const cells = [];
  for (let i = 0; i < 22; i++) {
    cells.push(dataView.getUint16(26 + i * 2, true) / 10000);
  }

  return {
    bmsOk: bit(0),
    volt: bit(1) ? dataView.getUint16(2, true) / 100 : null,
    curr: bit(1) ? dataView.getInt16(4, true) / 100 : null,
    chgFet: bit(5),
    dsgFet: bit(6),
    preFet: bit(7),
    soc: bit(2) ? dataView.getUint8(6) : null,
    soh: bit(2) ? dataView.getUint8(7) : null,
    fullAh: bit(2) ? dataView.getUint16(8, true) / 10 : null,
    remAh: bit(2) ? dataView.getUint16(10, true) / 10 : null,
    cycles: bit(2) ? dataView.getUint16(12, true) : null,
    temps: bit(3) ? temps : [],
    avgCell: bit(4) ? dataView.getUint16(18, true) / 10000 : null,
    minCell: bit(4) ? dataView.getUint16(20, true) / 10000 : null,
    minCellNo: bit(4) ? dataView.getUint8(22) : 0,
    maxCell: bit(4) ? dataView.getUint16(23, true) / 10000 : null,
    maxCellNo: bit(4) ? dataView.getUint8(25) : 0,
    cells
  };
}

// --- RENDER ---
function renderHomeAndClock(d, online, stale = false) {
  byId('bleDot').classList.toggle('ok', online);

  const canOk = online && Boolean(d.canOk);
  byId('canDot').className = 'ind-dot ' + (canOk ? 'ok' : 'err');
  byId('canLbl').className = 'ind-lbl ' + (canOk ? 'ok' : 'err');
  byId('bleIndDot').className = 'ind-dot ' + (online ? 'ok' : 'err');
  byId('bleIndLbl').className = 'ind-lbl ' + (online ? 'ok' : 'err');

  if (!canOk && !stale) {
    peakChgA = 0.0;
    peakDsgA = 0.0;
  }

  const spd = canOk ? Number(d.speed || 0) : 0;
  byId('valSpeed').textContent = stale ? '—' : Math.round(spd);
  const showPark = canOk && !d.ready && !d.charging;
  const showStand = canOk && d.stand;
  byId('badgePark').style.display = showPark ? 'inline-flex' : 'none';
  byId('badgeStand').style.display = showStand ? 'inline-flex' : 'none';
  setSideBars(d.brake, d.stand, spd, canOk);

  const hasCurr = canOk && d.curr != null;
  const curr = hasCurr ? Number(d.curr) : 0;
  const pwr = canOk && d.power != null ? Number(d.power) : 0;
  byId('valCurr').textContent = (stale ? '—' : hasCurr ? curr.toFixed(1) : '0.0') + ' A';
  byId('valCurr').style.color = hasCurr ? (curr < -0.2 ? 'var(--amber)' : 'var(--green)') : 'var(--text)';
  byId('valPower').textContent = (stale ? '—' : Math.round(pwr)) + ' W';
  // The Pin tab shares the live pack readings; detail packets only update BMS details.
  byId('dVolt').textContent = canOk && d.volt != null ? d.volt.toFixed(2) + ' V' : '- V';
  byId('dCurr').textContent = hasCurr ? curr.toFixed(2) + ' A' : '- A';

  if (hasCurr) {
    if (curr > 0 && curr > peakChgA) peakChgA = curr;
    if (curr < 0 && Math.abs(curr) > peakDsgA) peakDsgA = Math.abs(curr);
  }
  byId('maxChgA').textContent = (stale ? '—' : peakChgA > 0 ? '+' + peakChgA.toFixed(1) : '0.0') + ' A';
  byId('maxDsgA').textContent = (stale ? '—' : peakDsgA > 0 ? '-' + peakDsgA.toFixed(1) : '0.0') + ' A';

  // Match Brolab's independent peak scales, with a 30 A fallback in each direction.
  const peakA = curr < 0 ? peakDsgA : peakChgA;
  const scaleA = peakA > 1 ? peakA : 30;
  const fillPercent = Math.min(1, Math.abs(curr) / scaleA) * 50;
  byId('biFillChg').style.width = (curr > 0 ? fillPercent : 0) + '%';
  byId('biFillDsg').style.width = (curr < 0 ? fillPercent : 0) + '%';

  byId('whIn').textContent = `↗ ${stale ? '—' : (canOk ? Number(d.whIn || 0) : 0).toFixed(1)} Wh`;
  byId('whOut').textContent = `${stale ? '—' : (canOk ? Number(d.whOut || 0) : 0).toFixed(1)} Wh ↙`;
  byId('regenPct').textContent = canOk && d.whOut > 0.1 ? `↺ ${((d.whIn || 0) / d.whOut * 100).toFixed(1)}%` : '↺ --%';

  byId('chKick').classList.toggle('on', canOk && Boolean(d.stand));
  byId('chPark').classList.toggle('on', canOk && !d.ready && !d.charging);
  byId('chReady').classList.toggle('on', canOk && Boolean(d.ready));
  byId('chBrake').classList.toggle('on', canOk && Boolean(d.brake));
  byId('chRev').classList.toggle('on', canOk && Boolean(d.rev));
  byId('chCruise').classList.toggle('on', canOk && Boolean(d.cruise));
  byId('chChg').classList.toggle('on', canOk && Boolean(d.charging));
  byId('chBms').classList.toggle('on', canOk && Boolean(d.bmsOk));

  byId('valTrip').textContent = canOk && d.trip != null ? Number(d.trip).toFixed(1) + ' km' : '-- km';
  byId('valWhKm').textContent = canOk && d.whKm != null ? Math.round(d.whKm) + ' Wh/km' : '-- Wh/km';
  byId('valOdo').textContent = canOk && d.odo != null ? Number(d.odo).toFixed(1) + ' km' : '-- km';

  byId('valIPha').textContent = canOk && d.iPha != null ? Number(d.iPha).toFixed(1) + ' A' : '-- A';
  byId('valVCtl').textContent = canOk && d.vCtl != null ? Number(d.vCtl).toFixed(1) + ' V' : '-- V';
  const ga = canOk && d.throttle != null ? Math.max(0, Math.min(100, Number(d.throttle))) : 0;
  byId('barGa').style.width = ga + '%';
  byId('txtGa').textContent = (stale ? '—' : Math.round(ga)) + '%';

  const brk = canOk && d.brake ? 100 : 0;
  byId('barBrake').style.width = brk + '%';
  byId('txtBrake').textContent = (stale ? '—' : brk) + '%';

  byId('valEcuTemp').textContent = canOk && d.ecuTemp != null ? d.ecuTemp + '°C' : '--°C';
  byId('valMotorTemp').textContent = canOk && d.motorTemp != null ? d.motorTemp + '°C' : '--°C';
  byId('valBatTemp').textContent = canOk && d.batTemp != null ? d.batTemp + '°C' : '--°C';

  const gb = byId('gearBox');
  if (!canOk) { gb.className = 'gear-box na'; gb.textContent = 'N/A'; }
  else if (d.rev) { gb.className = 'gear-box rev'; gb.textContent = 'REV'; }
  else if (d.sport) { gb.className = 'gear-box sport'; gb.textContent = 'SPORT'; }
  else { gb.className = 'gear-box'; gb.textContent = 'ECO'; }

  const soc = canOk && d.soc != null ? Number(d.soc) : 0;
  const batColor = soc > 50 ? 'var(--green)' : soc > 20 ? 'var(--amber)' : 'var(--red)';
  byId('batBox').style.borderColor = batColor;
  byId('batTip').style.background = batColor;
  byId('batFill').style.width = Math.max(0, Math.min(100, soc)) + '%';
  byId('batFill').style.background = batColor;
  byId('batFill').style.opacity = '0.35';
  byId('batPct').textContent = canOk && d.soc != null ? soc + '%' : '--%';
  byId('batVolt').textContent = canOk && d.volt != null ? Number(d.volt).toFixed(1) + 'V' : '--V';
  byId('rangeKm').textContent = canOk && d.rangeKm != null ? Math.round(d.rangeKm) + ' km' : '-- km';
  const rWhKm = d.rangeWhKm != null ? d.rangeWhKm : d.whKm;
  byId('rangeWhKm').textContent = canOk && rWhKm != null ? Math.round(rWhKm) + ' Wh/km' : '-- Wh/km';

  renderClock(d.clock, stale);
}

function renderClock(clock, stale = false) {
  const cl = clock || {};
  const details = demoTimer ? { rtc: 1 } : bleSession?.details;
  const available = clock && !stale;
  const hasRtc = available && cl.rtcSupported;
  byId('cRtc').textContent = hasRtc ? RTC_STATES[details?.rtc] || 'Đang nhận dữ liệu' : '—';
  byId('cSync').textContent = !hasRtc ? '—' : !cl.synced ? 'Chưa có giờ' :
    !cl.phone ? 'DS3231' : details && details.rtc !== 1 ? 'Điện thoại (tạm thời)' : 'Điện thoại';
  // Firmware sends the same UTC+7 seconds used for the CAN frame.
  byId('cTime').textContent = fmtClock(hasRtc ? cl.nowSec : 0);
  byId('cAuto').textContent = !hasRtc ? '—' : details?.saveError ? 'Lỗi lưu cài đặt' : cl.autoOn ? 'Bật' : 'Tắt';
  byId('cSending').textContent = !available ? '—' : cl.stopping ? 'Đang tắt' :
    cl.sending ? 'Đang phát' : !cl.ready ? 'CAN chưa sẵn sàng' : cl.waiting ? 'Chờ tín hiệu từ xe' :
    cl.fault ? (cl.enabled ? 'Chờ thử lại' : 'Đã dừng do lỗi') : cl.enabled && !cl.synced ? 'Chờ đồng bộ giờ' : 'Tắt';
  byId('cFrames').textContent = available ? String(cl.frames || 0) : '—';
  updateClockButtons();
}

function canSendClockCommand(action) {
  const session = bleSession;
  if (!bleConnected || !session?.device.gatt?.connected || demoTimer || pendingClockCommand) return false;

  const cl = session.clock;
  const fresh = cl && !session.clockControlUncertain && performance.now() - session.telemetryAt < BLE_DATA_STALE_MS;
  if (action === CLOCK_ACTION.off) {
    return !fresh || ((cl.enabled || cl.autoOn || cl.sending || cl.waiting || session.details?.saveError) && !cl.stopping);
  }
  if (!fresh || !cl.rtcSupported || cl.stopping) return false;
  if (action === CLOCK_ACTION.on) return cl.synced && cl.ready && !cl.enabled && !cl.sending;
  return action === CLOCK_ACTION.sync;
}

function updateClockButtons() {
  byId('btnSync').disabled = !canSendClockCommand(CLOCK_ACTION.sync);
  byId('btnOn').disabled = !canSendClockCommand(CLOCK_ACTION.on);
  byId('btnOff').disabled = !canSendClockCommand(CLOCK_ACTION.off);
}

function renderBms(b) {
  const ok = Boolean(b && b.bmsOk);
  byId('bmsDot').classList.toggle('ok', ok);
  byId('fetBadges').innerHTML = ok
    ? `<span class="fet-pill ${b.chgFet ? 'on' : ''}">CHG</span><span class="fet-pill ${b.dsgFet ? 'on' : ''}">DSG</span><span class="fet-pill ${b.preFet ? 'on' : ''}">PRE</span>`
    : '';

  const soc = ok && b.soc != null ? Number(b.soc) : 0;
  const socCol = soc < 20 ? 'var(--red)' : soc < 50 ? 'var(--amber)' : 'var(--green)';
  byId('dSocBar').style.width = Math.max(0, Math.min(100, soc)) + '%';
  byId('dSocBar').style.background = socCol;
  byId('dSoh').textContent = ok && b.soh != null ? b.soh + ' %' : '- %';
  byId('dSoc').textContent = ok && b.soc != null ? b.soc + ' %' : '- %';
  byId('dRem').textContent = ok && b.remAh != null && b.fullAh != null
    ? `${Number(b.remAh).toFixed(1)} / ${Number(b.fullAh).toFixed(1)} Ah` : '- / - Ah';
  byId('dCyc').textContent = ok && b.cycles != null ? b.cycles : '-';

  const cells = ok && b.cells ? b.cells : [];
  let validCount = 0, minV = 99, maxV = 0, minI = -1, maxI = -1, sum = 0;
  cells.forEach((v, idx) => {
    if (v > 0.1 && v < 6.0) {
      validCount++;
      sum += v;
      if (v < minV) { minV = v; minI = idx + 1; }
      if (v > maxV) { maxV = v; maxI = idx + 1; }
    }
  });
  const avg = validCount ? sum / validCount : ok ? b.avgCell : null;
  if (ok && maxI < 0 && b.maxCell) { maxV = b.maxCell; maxI = b.maxCellNo || 0; }
  if (ok && minI < 0 && b.minCell) { minV = b.minCell; minI = b.minCellNo || 0; }

  byId('dAvg').textContent = avg != null ? Number(avg).toFixed(3) + ' V' : '- V';
  byId('dMax').textContent = maxV > 0 ? `${Number(maxV).toFixed(3)} V${maxI > 0 ? ' (#' + maxI + ')' : ''}` : '- V';
  byId('dMin').textContent = minV < 99 ? `${Number(minV).toFixed(3)} V${minI > 0 ? ' (#' + minI + ')' : ''}` : '- V';
  byId('dDif').textContent = maxV > 0 && minV < 99 ? (maxV - minV).toFixed(3) + ' V' : '- V';

  const temps = ok && b.temps ? b.temps : [];
  ['dT1', 'dT2', 'dT3', 'dT4'].forEach((id, i) => {
    byId(id).textContent = temps[i] != null && temps[i] !== 0 ? temps[i] + ' °C' : '- °C';
  });

  const cellsCard = byId('cellsCard');
  if (ok && validCount > 0) {
    cellsCard.style.display = 'block';
    byId('dCellCount').textContent = `(${validCount} cell)`;
    for (let i = 1; i <= 22; i++) {
      const v = cells[i - 1];
      const row = byId('crow-' + i);
      const pill = byId('cpill-' + i);
      if (v != null && v > 0.1 && v < 6.0) {
        row.style.display = 'flex';
        pill.textContent = v.toFixed(3) + ' V';
        pill.className = 'c-pill' + (i === maxI ? ' max' : i === minI ? ' min' : '');
      } else {
        row.style.display = 'none';
      }
    }
  } else {
    cellsCard.style.display = 'none';
  }
}

// --- WEB BLUETOOTH ---
function createBlePacketAssembler(payloadLength) {
  let packet = null;
  let sequence;
  let nextIndex = 0;

  return (fragment) => {
    if (fragment.byteLength < BLE_FRAGMENT_HEADER_SIZE ||
        fragment.getUint8(0) !== BLE_FRAGMENT_MARKER ||
        fragment.getUint8(3) !== payloadLength) {
      packet = null;
      return null;
    }

    const fragmentSequence = fragment.getUint8(1);
    const index = fragment.getUint8(2);
    const offset = index * BLE_FRAGMENT_PAYLOAD_SIZE;
    const size = Math.min(BLE_FRAGMENT_PAYLOAD_SIZE, payloadLength - offset);
    if (size <= 0 || fragment.byteLength !== BLE_FRAGMENT_HEADER_SIZE + size) {
      packet = null;
      return null;
    }

    if (index === 0) {
      packet = new Uint8Array(payloadLength);
      sequence = fragmentSequence;
      nextIndex = 0;
    }
    if (!packet || sequence !== fragmentSequence || nextIndex !== index) {
      packet = null;
      return null;
    }

    packet.set(new Uint8Array(fragment.buffer, fragment.byteOffset + BLE_FRAGMENT_HEADER_SIZE, size), offset);
    nextIndex++;
    if (offset + size < payloadLength) return null;

    const complete = new DataView(packet.buffer);
    packet = null;
    return complete;
  };
}

function setBleUiState(state) {
  const btn = byId('btnBle');
  btn.disabled = state === 'connecting';
  btn.classList.toggle('connected', state === 'connected');
  btn.classList.toggle('connecting', state === 'connecting');
  btn.textContent = state === 'connected' ? 'Ngắt BLE' : state === 'connecting' ? 'Đang nối' : 'Kết nối BLE';
}

function clearClockCommand() {
  clearTimeout(pendingClockCommand?.timeout);
  pendingClockCommand = null;
}

const initialClockMessage = byId('cMessage').textContent;

function setClockMessage(text) {
  // Native BLE errors may include trailing punctuation.
  const message = String(text).trim().replace(/[.。…]+$/u, '') || initialClockMessage;
  if (byId('cMessage').textContent !== message) byId('cMessage').textContent = message;
}

function renderClockMessage(session) {
  const cl = session.clock;
  if (pendingClockCommand) return setClockMessage(pendingClockCommand.message);
  if (session.telemetryStale) return setClockMessage('Chưa nhận được dữ liệu từ ESP32');
  if (cl?.fault) {
    return setClockMessage(cl.waiting ? 'Chờ tín hiệu từ xe để thử lại' : CAN_FAULTS[session.details?.fault] || 'Lỗi CAN');
  }
  if (cl && !cl.synced && session.details?.rtc > 1) {
    return setClockMessage('Chưa có giờ hợp lệ. Hãy đồng bộ giờ từ điện thoại');
  }
  setClockMessage(session.clockMessage);
}

function disconnectGatt(device) {
  try {
    device.gatt?.disconnect();
  } catch (_) {
    // A browser can reject disconnect while its GATT state is changing.
  }
}

function endBleSession(session, message) {
  if (!session || bleSession !== session) return;
  bleSession = null;
  bleConnected = false;
  clearClockCommand();
  session.device.removeEventListener('gattserverdisconnected', session.onDisconnect);
  for (const { characteristic, onValue } of session.listeners) {
    characteristic.removeEventListener('characteristicvaluechanged', onValue);
  }
  session.listeners.length = 0;
  disconnectGatt(session.device);
  releaseWakeLock();
  setBleUiState('idle');
  if (!demoTimer) {
    renderHomeAndClock({}, false);
    renderBms(null);
    if (message) setClockMessage(message);
  }
}

function assertBleSetupActive(session) {
  if (bleSession !== session || !session.device.gatt.connected) {
    throw new Error('ESP32 đã ngắt trong lúc thiết lập');
  }
}

async function subscribeToBlePackets(session, service, uuid, payloadLength, onPacket) {
  const characteristic = await service.getCharacteristic(uuid);
  assertBleSetupActive(session);
  const assemble = createBlePacketAssembler(payloadLength);
  const onValue = ({ target }) => {
    // Clock status can arrive during startNotifications(), before setup resolves.
    if (bleSession !== session || (!bleConnected && uuid !== CHAR_CLOCK_REPLY_UUID)) return;
    const packet = assemble(target.value);
    if (packet) onPacket(packet);
  };
  session.listeners.push({ characteristic, onValue });
  characteristic.addEventListener('characteristicvaluechanged', onValue);
  await characteristic.startNotifications();
  assertBleSetupActive(session);
}

function receiveTelemetry(session, packet) {
  const parsed = parseTelemetryPacket(packet);
  if (!parsed) return;
  const faultChanged = session.telemetryStale || !session.clock || parsed.clock.rtcSupported !== session.clock.rtcSupported || parsed.clock.fault !== session.clock.fault ||
    parsed.clock.waiting !== session.clock.waiting || parsed.clock.synced !== session.clock.synced;
  session.clock = parsed.clock;
  session.clockControlUncertain = false;
  session.telemetryAt = performance.now();
  session.telemetryStale = false;
  if (faultChanged) renderClockMessage(session);
  renderHomeAndClock(parsed, true);
}

function receiveBms(session, packet) {
  const parsed = parseBmsPacket(packet);
  if (!parsed) return;
  session.bmsAt = performance.now();
  renderBms(parsed);
}

function expireBleData() {
  if (!bleConnected || !bleSession) return;
  const now = performance.now();
  if (!bleSession.telemetryStale && now - bleSession.telemetryAt >= BLE_DATA_STALE_MS) {
    bleSession.telemetryStale = true;
    renderHomeAndClock({}, true, true);
    renderClockMessage(bleSession);
  }
  if (bleSession.bmsAt !== null && now - bleSession.bmsAt >= BLE_DATA_STALE_MS) {
    bleSession.bmsAt = null;
    renderBms(null);
  }
}

function finishClockCommand(session, message) {
  clearClockCommand();
  session.clockMessage = message;
  renderClockMessage(session);
  updateClockButtons();
}

function receiveClockReply(session, packet) {
  const result = packet.getUint8(4);
  if (result === 0xff) {
    session.details = {
      rtc: packet.getUint8(0), fault: packet.getUint8(2),
      saveError: Boolean(packet.getUint8(3) & 0x80)
    };
    if (bleConnected && !session.telemetryStale) {
      renderClock(session.clock);
      renderClockMessage(session);
    }
    return;
  }
  const request = pendingClockCommand;
  let message = CLOCK_REPLY_MESSAGES[result];
  if (result === 0 && request) {
    if (request.action === CLOCK_ACTION.sync) message = 'Đã đồng bộ giờ cho ESP32 và RTC';
    else if (request.action === CLOCK_ACTION.off) message = 'Đã tắt phát giờ CAN và lưu cài đặt';
    else if (request.action === CLOCK_ACTION.on) message = 'Đã bật tự động phát giờ khi có tín hiệu từ xe';
  }
  if (result === 5 && request?.action === CLOCK_ACTION.off) {
    message = 'Đã tắt phát giờ nhưng chưa lưu được cài đặt. ESP32 có thể phát lại khi bật khóa';
  }
  if (!message || !request || request.reply || packet.getUint32(0, true) !== request.id) return;

  // A reply can arrive while the browser is still completing the GATT write.
  if (result === 0 && request.action !== CLOCK_ACTION.sync) session.clockControlUncertain = true;
  request.reply = message;
  if (request.writeFinished) finishClockCommand(session, message);
}

async function setupBleGatt(session) {
  const { device } = session;
  const server = await device.gatt.connect();
  if (bleSession !== session) {
    const activeDevice = bleSession?.device;
    // A late connection must not close a newer session using the same device.
    if (activeDevice !== device && !(device.id && activeDevice?.id === device.id)) disconnectGatt(device);
    return;
  }
  assertBleSetupActive(session);
  session.gattReady = true;

  const service = await server.getPrimaryService(BLE_SERVICE_UUID);
  assertBleSetupActive(session);
  session.clockCmdChar = await service.getCharacteristic(CHAR_CLOCK_CMD_UUID);
  assertBleSetupActive(session);
  await subscribeToBlePackets(session, service, CHAR_TELEMETRY_UUID, 47, (packet) => receiveTelemetry(session, packet));
  await subscribeToBlePackets(session, service, CHAR_BMS_UUID, 70, (packet) => receiveBms(session, packet));
  await subscribeToBlePackets(session, service, CHAR_CLOCK_REPLY_UUID, 5, (packet) => receiveClockReply(session, packet));
}

async function connectBle() {
  if (bleConnecting) return;
  if (bleSession) {
    endBleSession(bleSession, 'Đã ngắt kết nối BLE với ESP32');
    return;
  }
  if (!('bluetooth' in navigator)) {
    const message = 'Trình duyệt chưa hỗ trợ Web Bluetooth. Hãy dùng Chrome trên Android hoặc Bluefy hay WebBLE trên iPhone';
    setClockMessage(message);
    alert(message);
    return;
  }
  if (demoTimer) toggleDemo(false);

  bleConnecting = true;
  setBleUiState('connecting');
  setClockMessage('Đang tìm thiết bị BLE');
  let session;
  let setupTimeout;
  let failSetup;
  try {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE_SERVICE_UUID] }],
      optionalServices: [BLE_SERVICE_UUID]
    });
    session = {
      device,
      listeners: [],
      gattReady: false,
      clock: null,
      clockControlUncertain: false,
      clockMessage: 'Đã kết nối BLE',
      bmsAt: null,
      telemetryStale: false,
      onDisconnect: () => {
        if (bleSession !== session || device.gatt.connected) return;
        const message = 'Đã ngắt kết nối BLE với ESP32';
        if (bleConnected) endBleSession(session, message);
        else if (session.gattReady) failSetup?.(new Error(message));
      }
    };
    bleSession = session;
    const setupDeadline = new Promise((_, reject) => {
      failSetup = reject;
      setupTimeout = setTimeout(() => reject(new Error('Hết thời gian thiết lập kết nối BLE. Hãy thử kết nối lại')),
        BLE_SETUP_TIMEOUT_MS);
    });
    device.addEventListener('gattserverdisconnected', session.onDisconnect);
    await Promise.race([setupDeadline, setupBleGatt(session)]);
    assertBleSetupActive(session);

    session.telemetryAt = performance.now();
    bleConnected = true;
    renderHomeAndClock({}, true);
    acquireWakeLock();
    setBleUiState('connected');
    renderClockMessage(session);
  } catch (err) {
    endBleSession(session);
    setBleUiState('idle');
    setClockMessage(!session && err?.name === 'NotFoundError'
      ? 'Đã hủy chọn thiết bị BLE'
      : 'Lỗi BLE: ' + (err?.message || err));
  } finally {
    clearTimeout(setupTimeout);
    failSetup = null;
    bleConnecting = false;
  }
}

byId('btnBle').onclick = connectBle;

async function sendClockCommand(action, pendingMsg, seconds) {
  if (!canSendClockCommand(action)) return;
  const session = bleSession;
  const characteristic = session.clockCmdChar;
  nextClockRequestId ??= crypto.getRandomValues(new Uint32Array(1))[0];
  const id = nextClockRequestId;
  nextClockRequestId = (id + 1) >>> 0;

  const command = new Uint8Array(action === CLOCK_ACTION.sync ? 9 : 5);
  const data = new DataView(command.buffer);
  data.setUint32(0, id, true);
  data.setUint8(4, action);
  if (action === CLOCK_ACTION.sync) data.setUint32(5, seconds, true);

  const request = { id, action, message: pendingMsg, writeFinished: false, reply: null, timeout: null };
  pendingClockCommand = request;
  updateClockButtons();
  renderClockMessage(session);

  request.timeout = setTimeout(() => {
    if (pendingClockCommand !== request) return;
    const message = request.reply
      ? 'ESP32 đã phản hồi nhưng thao tác ghi BLE chưa hoàn tất. Hãy kết nối lại'
      : 'Hết thời gian gửi lệnh BLE. Hãy kết nối lại và kiểm tra trạng thái ESP32';
    endBleSession(session, message);
  }, CLOCK_WRITE_TIMEOUT_MS);

  try {
    if (characteristic.writeValueWithoutResponse) {
      await characteristic.writeValueWithoutResponse(command);
    } else {
      await characteristic.writeValue(command);
    }
    if (pendingClockCommand !== request) return;
    clearTimeout(request.timeout);
    request.writeFinished = true;
    if (request.reply) {
      finishClockCommand(session, request.reply);
      return;
    }
    request.timeout = setTimeout(() => {
      if (pendingClockCommand !== request) return;
      if (action !== CLOCK_ACTION.sync) session.clockControlUncertain = true;
      finishClockCommand(session, 'Chưa nhận được xác nhận từ ESP32. Hãy kiểm tra trạng thái trước khi gửi lại');
    }, CLOCK_REPLY_TIMEOUT_MS);
  } catch (err) {
    if (pendingClockCommand !== request) return;
    finishClockCommand(session, request.reply || ('Lỗi gửi lệnh BLE: ' + (err?.message || err)));
  }
}

byId('btnSync').onclick = () => {
  sendClockCommand(CLOCK_ACTION.sync, 'Đang đồng bộ giờ cho ESP32 và RTC', Math.floor(Date.now() / 1000));
};
byId('btnOn').onclick = () => sendClockCommand(CLOCK_ACTION.on, 'Đang bật phát giờ CAN');
byId('btnOff').onclick = () => sendClockCommand(CLOCK_ACTION.off, 'Đang tắt phát giờ CAN');

// --- DEMO MODE ---
function runDemoFrame() {
  const t = demoTick % 40;
  demoTick++;
  const volt = 64.8;

  let speed = 0, curr = -0.3, ready = false, sport = false;
  let stand = false, brake = false, charging = false, rev = false, cruise = false;
  let throttle = 0, iPha = 0.0;

  if (t < 10) {
    speed = 0; curr = -0.2; ready = false; stand = true; brake = true;
  } else if (t < 24) {
    const k = (t - 10) / 13;
    speed = Math.round(10 + k * 44);
    curr = Number((-8 - k * 30).toFixed(1));
    ready = true; sport = speed > 34; cruise = t >= 19 && t <= 22;
    throttle = Math.round(30 + k * 55);
    iPha = Number((18 + k * 40).toFixed(1));
  } else if (t < 32) {
    const k = (t - 24) / 7;
    speed = Math.round(48 - k * 36);
    curr = Number((5 + Math.sin(k * Math.PI) * 10).toFixed(1));
    ready = true; sport = speed > 34; brake = true;
    iPha = -12.5;
  } else if (t < 36) {
    speed = 4; curr = -4.8; ready = true; rev = true; throttle = 18; iPha = 11.2;
  } else {
    speed = 0; curr = 10.5; ready = false; charging = true;
  }

  const power = Math.round(volt * curr);

  renderHomeAndClock({
    canOk: true,
    liveOk: true,
    bmsOk: true,
    ecuOk: true,
    ready,
    sport,
    stand,
    brake,
    charging,
    rev,
    cruise,
    speed,
    volt,
    curr,
    power,
    iPha,
    vCtl: 64.5,
    throttle,
    motorTemp: 43,
    soc: 78,
    soh: 97,
    batTemp: 32,
    ecuTemp: 41,
    odo: 1248.6,
    trip: 14.3,
    whKm: 26.4,
    rangeKm: 56.2,
    rangeWhKm: 27.0,
    whIn: 24.8,
    whOut: 378.2,
    clock: {
      rtcSupported: true, autoOn: true, phone: false,
      synced: true,
      enabled: true,
      sending: true,
      waiting: false,
      ready: true,
      stopping: false,
      fault: false,
      frames: demoTick,
      nowSec: Math.floor(Date.now() / 1000) + VN_OFFSET_SEC
    }
  }, true);

  const baseCells = Array.from({ length: 22 }, (_, i) => Number((3.24 + ((i * 7) % 11) * 0.002).toFixed(4)));
  renderBms({
    bmsOk: true,
    chgFet: true,
    dsgFet: !charging,
    preFet: false,
    soc: 78,
    soh: 97,
    fullAh: 35.0,
    remAh: 27.3,
    cycles: 64,
    temps: [31, 32, 30, 33],
    cells: baseCells
  });
}

function toggleDemo(force) {
  if (bleConnecting) return;
  const enable = force !== undefined ? force : !demoTimer;
  if (enable) {
    if (bleSession) endBleSession(bleSession);
    setClockMessage('Đang hiển thị dữ liệu mô phỏng');
    byId('btnDemo').classList.add('active');
    demoTimer = setInterval(runDemoFrame, 300);
    runDemoFrame();
  } else {
    clearInterval(demoTimer);
    demoTimer = null;
    byId('btnDemo').classList.remove('active');
    if (!bleConnected) {
      setClockMessage(initialClockMessage);
      renderHomeAndClock({}, false);
      renderBms(null);
    }
  }
}

byId('btnDemo').onclick = () => toggleDemo();

// --- PWA SERVICE WORKER ---
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// --- INIT ---
updatePhoneClock();
setInterval(updatePhoneClock, 1000);
setInterval(expireBleData, 250);
renderHomeAndClock({}, false);
renderBms(null);
