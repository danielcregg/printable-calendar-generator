// Printable Calendar Generator — single-file engine for the static web app.
//
// The file is organised top-down into focused sections, each marked by a
// section banner. The two rendering paths (canvas preview and jsPDF export)
// duplicate work on purpose, so they always agree pixel-for-pixel; see
// AGENTS.md for the dual-render-path rationale.

// ============================================================================
// Constants
// ============================================================================

// Calendar-grid display names by language. UI controls and the Today
// page stay in English; only month and weekday names on the rendered
// calendar switch when the user picks a different language.
const MONTH_NAMES = {
  en: ["January", "February", "March", "April", "May", "June",
       "July", "August", "September", "October", "November", "December"],
  ga: ["Eanáir", "Feabhra", "Márta", "Aibreán", "Bealtaine", "Meitheamh",
       "Iúil", "Lúnasa", "Meán Fómhair", "Deireadh Fómhair", "Samhain", "Nollaig"],
};
const WEEKDAYS = {
  en: ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"],
  ga: ["LUA", "MÁI", "CÉA", "DÉA", "AOI", "SAT", "DOM"],
};
const FULL_WEEKDAYS = {
  en: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"],
  ga: ["LUAN", "MÁIRT", "CÉADAOIN", "DÉARDAOIN", "AOINE", "SATHARN", "DOMHNACH"],
};
const FULL_YEAR_LABELS = { en: "Print Year", ga: "An bhliain ar fad" };

// Year-picker range: from the current year through 2099. MIN_YEAR is
// captured at page load and is shared by the dropdown, the month stepper
// and the saved-calendar loader.
const MIN_YEAR = new Date().getFullYear();
const MAX_YEAR = 2099;

// Opt-in colour presets. The defaults (grey shading, black labels) keep the
// printed calendar black and white.
const SHADE_THEMES = {
  grey:  { weekend: [241, 241, 241], zebra: [247, 247, 247] },
  blue:  { weekend: [229, 238, 248], zebra: [241, 245, 251] },
  green: { weekend: [232, 241, 232], zebra: [243, 247, 243] },
  warm:  { weekend: [249, 240, 228], zebra: [251, 246, 238] },
};
const LABEL_COLOURS = {
  black:  [0, 0, 0],
  blue:   [26, 86, 219],
  green:  [21, 128, 61],
  red:    [220, 38, 38],
  orange: [234, 88, 12],
  purple: [124, 58, 237],
  pink:   [219, 39, 119],
};

// localStorage keys for the two stores below.
const STORAGE_KEY = "printableCalendars";
const GROUPS_KEY = "printableCustomDateGroups";

// ============================================================================
// Small utilities
// ============================================================================

function rgbCss(rgb) {
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

// Briefly disable a button after click so a rapid second tap (common on
// mobile when the user can't tell if the first one worked) can't fire the
// action twice. The button re-enables itself after `ms` milliseconds.
function flashDisable(id, ms) {
  const btn = document.getElementById(id);
  if (!btn) return;
  btn.disabled = true;
  setTimeout(() => { btn.disabled = false; }, ms);
}

// Floating confirmation message at the bottom of the viewport. Mobile
// browsers stash download notifications in a tiny status-bar pill that's
// easy to miss — this puts a visible "Downloaded X" toast right above the
// button the user just tapped so they know it worked. Created lazily on
// first call and reused across calls.
function showToast(message) {
  let toast = document.getElementById("toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "toast";
    toast.className = "toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  // requestAnimationFrame so the class change actually animates on the
  // first invocation (otherwise the browser batches the create + add).
  requestAnimationFrame(() => toast.classList.add("show"));
  clearTimeout(toast._hideTimer);
  toast._hideTimer = setTimeout(() => toast.classList.remove("show"), 2500);
}

// Shading-intensity slider modifier. `rgb` is a SHADE_THEMES tuple,
// `intensity` is 0-100 (50 = passthrough). The adjustment runs in HSL so
// the hue and saturation are preserved — a pale blue at intensity 100
// becomes a stronger blue, NOT a dark grey (which is what happens if you
// just multiply RGB channels uniformly: all colours converge on grey).
// Below 50 lerps the lightness toward white. Above 50 lerps it toward
// `original L - 0.30`, floored at 0.20 so the calendar never becomes
// unreadable. Returns a new [r, g, b] tuple — source array untouched.
function applyShadeIntensity(rgb, intensity) {
  const i = Math.max(0, Math.min(100, Number(intensity)));
  if (Number.isNaN(i) || i === 50) return rgb;
  const hsl = rgbToHsl(rgb);
  let newL;
  if (i < 50) {
    const t = i / 50;
    newL = 1 - (1 - hsl.l) * t;
  } else {
    const t = (i - 50) / 50;
    const targetL = Math.max(0.2, hsl.l - 0.30);
    newL = hsl.l + (targetL - hsl.l) * t;
  }
  return hslToRgb({ h: hsl.h, s: hsl.s, l: newL });
}

function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return { h, s, l };
}

function hslToRgb({ h, s, l }) {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(h + 1 / 3) * 255),
    Math.round(hue2rgb(h) * 255),
    Math.round(hue2rgb(h - 1 / 3) * 255),
  ];
}

// Repaint each swatch in the Calendar Shading palette to reflect the
// current intensity slider. Called whenever the slider moves and after
// settings load so the swatch you'd pick previews what you'd actually
// see on the calendar.
function updateShadeSwatches() {
  const intensity = document.getElementById("shadeIntensity")?.value ?? 50;
  for (const sw of document.querySelectorAll("#shadeColourPalette .label-colour-swatch")) {
    const base = SHADE_THEMES[sw.dataset.shade];
    if (!base) continue;
    const [r, g, b] = applyShadeIntensity(base.weekend, intensity);
    sw.style.background = `rgb(${r}, ${g}, ${b})`;
  }
}

// Looks up a SHADE_THEMES entry and applies the intensity-slider modifier
// to both its weekend and zebra tones in one go.
function readShade(shadeColour, intensity) {
  const base = SHADE_THEMES[shadeColour] || SHADE_THEMES.grey;
  return {
    weekend: applyShadeIntensity(base.weekend, intensity),
    zebra: applyShadeIntensity(base.zebra, intensity),
  };
}

// ============================================================================
// Date math (Monday-first weeks, Easter, ISO formatting)
// ============================================================================

function mondayIndex(date) {
  return (date.getDay() + 6) % 7;
}

function firstMonday(year, monthIndex) {
  const d = new Date(year, monthIndex, 1);
  d.setDate(d.getDate() + ((7 - mondayIndex(d)) % 7));
  return d;
}

function lastMonday(year, monthIndex) {
  const d = new Date(year, monthIndex + 1, 0);
  d.setDate(d.getDate() - mondayIndex(d));
  return d;
}

// Anonymous Gregorian algorithm — returns the Date of Easter Sunday for `year`.
function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1;
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month, day);
}

function addDays(date, days) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function isoDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// ============================================================================
// Irish public/bank holidays
// ============================================================================

function stBrigidsDay(year) {
  const feb1 = new Date(year, 1, 1);
  if (feb1.getDay() === 5) return feb1;
  return firstMonday(year, 1);
}

function ukHolidays(year) {
  // UK (England & Wales) bank holidays. Scotland and NI differ slightly but
  // share most of these — split into separate handlers later if needed.
  const easter = easterSunday(year);
  const labels = new Map();
  labels.set(`${year}-01-01`, "New Year's Day");
  const jan1 = new Date(year, 0, 1);
  if (jan1.getDay() === 6) labels.set(`${year}-01-03`, "New Year observed");
  else if (jan1.getDay() === 0) labels.set(`${year}-01-02`, "New Year observed");
  labels.set(isoDate(addDays(easter, -2)), "Good Friday");
  labels.set(isoDate(addDays(easter, 1)), "Easter Monday");
  labels.set(isoDate(firstMonday(year, 4)), "May Bank Holiday");
  labels.set(isoDate(lastMonday(year, 4)), "Spring Bank Holiday");
  labels.set(isoDate(lastMonday(year, 7)), "Summer Bank Holiday");
  labels.set(`${year}-12-25`, "Christmas Day");
  labels.set(`${year}-12-26`, "Boxing Day");
  const christmas = new Date(year, 11, 25);
  const boxing = new Date(year, 11, 26);
  if (christmas.getDay() === 6) {
    labels.set(`${year}-12-27`, "Christmas observed");
    labels.set(`${year}-12-28`, "Boxing observed");
  } else if (christmas.getDay() === 0) {
    labels.set(`${year}-12-27`, "Christmas observed");
  } else if (boxing.getDay() === 6 || boxing.getDay() === 0) {
    labels.set(`${year}-12-28`, "Boxing observed");
  }
  return labels;
}

function irelandHolidays(year) {
  const easter = easterSunday(year);
  const labels = new Map();
  labels.set(`${year}-01-01`, "New Year's Day");
  labels.set(isoDate(stBrigidsDay(year)), "St Brigid's Day");
  labels.set(`${year}-03-17`, "St Patrick's Day");
  labels.set(isoDate(addDays(easter, -2)), "Good Friday");
  labels.set(isoDate(easter), "Easter Sunday");
  labels.set(isoDate(addDays(easter, 1)), "Easter Monday");
  labels.set(isoDate(firstMonday(year, 4)), "May Bank Holiday");
  labels.set(isoDate(firstMonday(year, 5)), "June Bank Holiday");
  labels.set(isoDate(firstMonday(year, 7)), "August Bank Holiday");
  labels.set(isoDate(lastMonday(year, 9)), "October Bank Holiday");
  labels.set(`${year}-12-25`, "Christmas Day");
  labels.set(`${year}-12-26`, "St Stephen's Day");

  const christmas = new Date(year, 11, 25);
  const stephens = new Date(year, 11, 26);
  if (christmas.getDay() === 6) {
    labels.set(`${year}-12-27`, "Christmas observed");
    labels.set(`${year}-12-28`, "St Stephen's observed");
  } else if (christmas.getDay() === 0) {
    labels.set(`${year}-12-27`, "Christmas observed");
  } else if (stephens.getDay() === 6 || stephens.getDay() === 0) {
    labels.set(`${year}-12-28`, "St Stephen's observed");
  }
  return labels;
}

// ============================================================================
// Custom dates: parsing and recurrence expansion
// ============================================================================

// Parses a recurrence rule into { unit, n, count, until } or null if it
// cannot be parsed. Accepts the shortcuts daily/weekly/monthly/yearly and
// Maps used by the "nth weekday of month" parser. Weekday indices match
// mondayIndex: Mon=0 … Sun=6.
const RULE_ORDINALS = {
  first: 1, "1st": 1, second: 2, "2nd": 2, third: 3, "3rd": 3, fourth: 4, "4th": 4, last: -1,
};
const RULE_WEEKDAYS = {
  mon: 0, monday: 0,
  tue: 1, tues: 1, tuesday: 1,
  wed: 2, wednesday: 2,
  thu: 3, thur: 3, thurs: 3, thursday: 3,
  fri: 4, friday: 4,
  sat: 5, saturday: 5,
  sun: 6, sunday: 6,
};

// Accepts a date string in ISO `YYYY-MM-DD` or Irish `DD-MM-YYYY` /
// `DD/MM/YYYY` form and normalises to ISO. Returns null on no match. Used
// at every input boundary (textarea parsing, until/except clauses) so the
// internal representation can stay ISO everywhere downstream.
function parseInputDate(s) {
  if (typeof s !== "string") return null;
  const trimmed = s.trim();
  const iso = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  const irish = trimmed.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/);
  if (irish) return `${irish[3]}-${irish[2].padStart(2, "0")}-${irish[1].padStart(2, "0")}`;
  return null;
}

// ISO `YYYY-MM-DD` -> Irish `DD-MM-YYYY` for everything written back into
// the textarea (quick-add form, day editor, addExceptionToRecurrence).
function formatInputDate(iso) {
  const m = typeof iso === "string" && iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : iso;
}

// Shared sub-pattern: either ISO or Irish format. Used by parseRule's
// `until` / `except` matchers so users can type either style anywhere.
const DATE_PATTERN_SRC = "(?:\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}[-\\/]\\d{1,2}[-\\/]\\d{4})";

// "every N <day|week|month|year>" or "<first|2nd|last> <weekday> of [every [N]]
// month[s]", optionally followed by "x N" (occurrence count), "until DATE"
// (end date) and/or "except DATE, DATE, …" (skipped dates). DATE may be ISO
// or Irish format and is normalised to ISO internally. Suffixes may appear
// in any order. Unparseable rules return null and the caller falls back to
// a one-off date.
function parseRule(text) {
  const r = text.toLowerCase().trim();
  if (!r) return null;
  let body = r, count = null, until = null, exceptions = [];
  let progress = true;
  const exceptRe = new RegExp(`\\s+except\\s+(${DATE_PATTERN_SRC}(?:\\s*,\\s*${DATE_PATTERN_SRC})*)$`);
  const untilRe = new RegExp(`\\s+until\\s+(${DATE_PATTERN_SRC})$`);
  while (progress) {
    progress = false;
    const exm = body.match(exceptRe);
    if (exm) {
      exceptions = exm[1].split(/\s*,\s*/).map(parseInputDate).filter(Boolean);
      body = body.slice(0, exm.index);
      progress = true;
      continue;
    }
    const um = body.match(untilRe);
    if (um) { until = parseInputDate(um[1]); body = body.slice(0, um.index); progress = true; continue; }
    const cm = body.match(/\s+x\s*(\d+)$/);
    if (cm) { count = Number(cm[1]); body = body.slice(0, cm.index); progress = true; }
  }
  body = body.trim();
  const aliases = { daily: "day", weekly: "week", monthly: "month", yearly: "year", birthday: "year" };
  if (aliases[body]) {
    return { unit: aliases[body], n: 1, count, until, exceptions, birthday: body === "birthday" };
  }
  const interval = body.match(/^every\s+(?:(\d+)\s+)?(day|days|week|weeks|month|months|year|years)$/);
  if (interval) {
    const n = interval[1] ? Number(interval[1]) : 1;
    const unit = interval[2].replace(/s$/, "");
    return { unit, n, count, until, exceptions };
  }
  // "first tuesday of month", "last friday of every month", "2nd monday of every 3 months"
  const nth = body.match(/^(\S+)\s+(\S+)\s+of\s+(?:every\s+)?(?:(\d+)\s+)?months?$/);
  if (nth) {
    const ordinal = RULE_ORDINALS[nth[1]];
    const weekday = RULE_WEEKDAYS[nth[2]];
    if (ordinal !== undefined && weekday !== undefined) {
      const n = nth[3] ? Number(nth[3]) : 1;
      return { unit: "nthWeekdayOfMonth", ordinal, weekday, n, count, until, exceptions };
    }
  }
  return null;
}

// Returns the Date for the ordinal-th occurrence of `targetWeekday` (0=Mon
// … 6=Sun) in the given month, or null when no such date exists (e.g. a
// fifth Tuesday in a month that doesn't have one). `ordinal` is 1..4 for
// first/second/third/fourth, or -1 for the last occurrence.
function nthWeekdayOfMonth(year, monthIndex, ordinal, targetWeekday) {
  if (ordinal === -1) {
    const last = new Date(year, monthIndex + 1, 0);
    const diff = (mondayIndex(last) - targetWeekday + 7) % 7;
    return new Date(year, monthIndex, last.getDate() - diff);
  }
  const first = new Date(year, monthIndex, 1);
  const dayOfFirstMatch = ((targetWeekday - mondayIndex(first) + 7) % 7) + 1;
  const day = dayOfFirstMatch + (ordinal - 1) * 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  return day > daysInMonth ? null : new Date(year, monthIndex, day);
}

// The step-th date of a rule, always worked out from the start date so one
// short month can't shift every later date (31 Jan, 28 Feb, 31 Mar). A yearly
// 29 February falls on 1 March in ordinary years and 29 February in leap years.
function occurrenceAt(start, rule, step) {
  const y = start.getFullYear();
  const m = start.getMonth();
  const d = start.getDate();
  const k = step * rule.n;
  if (rule.unit === "day") return new Date(y, m, d + k);
  if (rule.unit === "week") return new Date(y, m, d + k * 7);
  if (rule.unit === "year") return new Date(y + k, m, d);
  return new Date(y, m + k, Math.min(d, new Date(y, m + k + 1, 0).getDate()));
}

// Yields ISO dates of a recurrence starting at startISO. Bounded by the
// rule's count, its until date, and the start of year + 2 (the calendar
// only ever renders one year at a time). MAX_RULE_STEPS (over 130 years of
// a daily rule) ends inputs that never advance, such as "every 0 weeks".
const MAX_RULE_STEPS = 50_000;
function* expandRule(startISO, rule, year) {
  if (!rule) { yield startISO; return; }
  const start = new Date(startISO + "T00:00:00");
  if (Number.isNaN(start.getTime())) return;
  const untilDate = rule.until ? new Date(rule.until + "T00:00:00") : null;
  const stopAt = new Date(year + 2, 0, 1);
  const maxCount = rule.count != null ? rule.count : Infinity;
  const exceptions = new Set(rule.exceptions || []);

  // "Nth weekday of month" rules ignore the literal start date and yield
  // the computed Nth weekday of each month from the start's month onward.
  if (rule.unit === "nthWeekdayOfMonth") {
    const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
    let i = 0;
    for (let step = 0; i < maxCount && step < MAX_RULE_STEPS; step++) {
      if (cursor >= stopAt) break;
      const target = nthWeekdayOfMonth(cursor.getFullYear(), cursor.getMonth(), rule.ordinal, rule.weekday);
      if (target) {
        if (untilDate && target > untilDate) break;
        const iso = isoDate(target);
        if (!exceptions.has(iso)) { yield iso; i++; }
      }
      cursor.setMonth(cursor.getMonth() + rule.n);
    }
    return;
  }

  let i = 0;
  for (let step = 0; i < maxCount && step < MAX_RULE_STEPS; step++) {
    const current = occurrenceAt(start, rule, step);
    if (untilDate && current > untilDate) break;
    if (current >= stopAt) break;
    const iso = isoDate(current);
    if (!exceptions.has(iso)) { yield iso; i++; }
  }
}

// Parses the Custom dates textarea into a Map of ISO date -> array of labels.
// Lines look like "DD-MM-YYYY | Label [| rule]". ISO "YYYY-MM-DD" is also
// accepted on the date prefix for backwards-compatibility with older saved
// data. Recurring rules are expanded into every occurrence that falls inside
// the rendered year (± a small buffer). Lines starting with # are comments.
// How a birthday label renders. Called by parseCustomDates for any line
// whose rule is `birthday`. Tweak this one line to change the format —
// e.g. `${name} (${age})`, `${name} 🎂 ${age}`, `${name}'s ${age}th`.
// Day-box space is tight; keep it short.
function formatBirthdayLabel(name, age) {
  return `${name} ${age}`;
}

// Splits an optional `colour <name>` clause out of a rule. Unknown names
// fall back to black.
function splitColour(ruleText) {
  const m = ruleText.match(/\bcolou?r\s+(\w+)\b/i);
  if (!m) return { colour: "black", rule: ruleText };
  const name = m[1].toLowerCase();
  return {
    colour: Object.hasOwn(LABEL_COLOURS, name) ? name : "black",
    rule: (ruleText.slice(0, m.index) + ruleText.slice(m.index + m[0].length)).trim(),
  };
}

function parseCustomDates(text, year) {
  const labels = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split("|");
    const rawDate = (parts[0] || "").trim();
    const label = (parts[1] || "").trim();
    const date = parseInputDate(rawDate);
    if (!date || !label) continue;
    const { colour, rule: ruleText } = splitColour(parts.slice(2).join("|").trim());
    const rule = ruleText ? parseRule(ruleText) : null;
    const birthYear = rule?.birthday ? Number(date.slice(0, 4)) : null;
    for (const occ of expandRule(date, rule, year)) {
      if (!labels.has(occ)) labels.set(occ, []);
      // For `birthday` rules, append the age the person TURNS on this
      // specific occurrence. Birth year comes from the line's date prefix;
      // the occurrence's year is the first 4 chars of the ISO date.
      const text = birthYear != null
        ? formatBirthdayLabel(label, Number(occ.slice(0, 4)) - birthYear)
        : label;
      // Drop exact-duplicate labels on the same day. Same date + same
      // rendered text = the same entry as far as the printed cell is
      // concerned, so an accidental paste of the same line 20 times
      // collapses back to one stack entry. Different label text on the
      // same day still stacks (two people sharing a birthday are not
      // duplicates).
      const dayLabels = labels.get(occ);
      if (dayLabels.some((entry) => entry.text === text)) continue;
      dayLabels.push({ text, colour });
    }
  }
  return labels;
}

// ============================================================================
// Day-cell labels: build per-date entries and order them for stacking
// ============================================================================

// Merges the holiday Map and custom-dates Map into a single Map of ISO date ->
// { holiday: string|null, custom: string[] }. Each day cell consults this for
// what to draw at the bottom of its box.
function buildLabels(year) {
  const labels = new Map();
  const entryFor = (date) => {
    if (!labels.has(date)) labels.set(date, { holiday: null, custom: [] });
    return labels.get(date);
  };
  const country = document.getElementById("country").value;
  if (country === "IE") {
    for (const [d, label] of irelandHolidays(year)) entryFor(d).holiday = label;
  } else if (country === "GB") {
    for (const [d, label] of ukHolidays(year)) entryFor(d).holiday = label;
  }
  for (const [d, list] of parseCustomDates(document.getElementById("customDates").value, year)) {
    entryFor(d).custom = list;
  }
  return labels;
}

// Text of a label as printed: at most 32 characters, with "…" when cut.
const shortLabel = (text) => {
  const chars = [...text];  // by character, so an emoji isn't cut in half
  return chars.length > 32 ? chars.slice(0, 31).join("").trimEnd() + "…" : text;
};

// Orders a day's labels into stacked lines, top to bottom: custom dates
// first (italic, optionally coloured), then the holiday (bold, black) at the
// bottom. Returns an array of { text, custom: boolean }.
function labelStack(entry) {
  if (!entry) return [];
  const stack = entry.custom.map((item) => ({
    text: item.text,
    custom: true,
    colour: item.colour || "black",
  }));
  if (entry.holiday) {
    const holidayColour = document.getElementById("holidayColour")?.value || "black";
    stack.push({ text: entry.holiday, custom: false, colour: holidayColour });
  }
  return stack;
}

// ============================================================================
// Teaching weeks (W1..W13 per semester, with break weeks skipped)
// ============================================================================

// Fills the teaching-week schedule fields with the standard ATU dates
// computed from the calendar year.
function autoFillTeachingDates() {
  const year = Number(document.getElementById("year").value) || new Date().getFullYear();
  const octBreak = lastMonday(year, 9);
  const easterBreak = addDays(easterSunday(year), -6);
  document.getElementById("s1Start").value = isoDate(addDays(octBreak, -42));
  document.getElementById("s1Break").value = isoDate(octBreak);
  document.getElementById("s2Start").value = isoDate(addDays(firstMonday(year, 0), 14));
  document.getElementById("s2Break").value = isoDate(easterBreak);
}

// Hand-edited schedules by year, so stepping to another year and back
// doesn't throw them away. Cleared when another calendar is loaded.
const TEACHING_DATE_IDS = ["s1Start", "s1Break", "s2Start", "s2Break"];
const editedSchedules = new Map();

function rememberTeachingDates() {
  editedSchedules.set(
    document.getElementById("year").value,
    TEACHING_DATE_IDS.map((id) => document.getElementById(id).value),
  );
}

// Shows the selected year's schedule: the edited one if there is one,
// otherwise the automatic dates.
function showTeachingDates() {
  const edited = editedSchedules.get(document.getElementById("year").value);
  if (!edited) { autoFillTeachingDates(); return; }
  TEACHING_DATE_IDS.forEach((id, i) => { document.getElementById(id).value = edited[i]; });
}

// Maps each teaching week's Monday (ISO date) to its label, W1..W13 per
// semester, read from the schedule fields, skipping the break weeks.
function teachingWeekMap() {
  const map = new Map();
  const toMonday = (iso) => {
    const d = new Date(iso + "T00:00:00");
    return isoDate(addDays(d, -mondayIndex(d)));
  };
  const fill = (startISO, breakISOs) => {
    if (!startISO) return;
    const startMonday = new Date(toMonday(startISO) + "T00:00:00");
    const breaks = new Set(breakISOs.filter(Boolean).map(toMonday));
    let count = 1;
    for (let i = 0; count <= 13 && i < 30; i++) {
      const key = isoDate(addDays(startMonday, i * 7));
      if (breaks.has(key)) continue;
      map.set(key, "W" + count);
      count++;
    }
  };
  const s2Break = document.getElementById("s2Break").value;
  const s2Break2 = s2Break ? isoDate(addDays(new Date(toMonday(s2Break) + "T00:00:00"), 7)) : "";
  fill(document.getElementById("s1Start").value, [document.getElementById("s1Break").value]);
  fill(document.getElementById("s2Start").value, [s2Break, s2Break2]);
  return map;
}

// True if any row of (year, monthIndex) carries a teaching-week label. Used
// to skip the 13 mm left gutter on months that have nothing to show.
function monthHasTeachingWeeks(teachingWeeks, year, monthIndex, rows) {
  if (!teachingWeeks) return false;
  const monthFirst = new Date(year, monthIndex, 1);
  const row0Monday = addDays(monthFirst, -mondayIndex(monthFirst));
  for (let r = 0; r < rows; r++) {
    if (teachingWeeks.get(isoDate(addDays(row0Monday, r * 7)))) return true;
  }
  return false;
}

// Marks one swatch of a palette as the chosen one.
function selectSwatch(palette, chosen) {
  for (const sw of palette.querySelectorAll(".label-colour-swatch")) {
    sw.classList.toggle("active", sw === chosen);
    sw.setAttribute("aria-checked", String(sw === chosen));
  }
}

// Single-select swatches. With a hidden input id, the pick is written there
// (from the swatch's data-<key>) and `change` re-renders the calendar.
function wirePalette(paletteId, inputId, key) {
  const palette = document.getElementById(paletteId);
  for (const sw of palette.querySelectorAll(".label-colour-swatch")) {
    sw.setAttribute("role", "radio");
    sw.setAttribute("aria-checked", String(sw.classList.contains("active")));
    sw.addEventListener("click", () => {
      selectSwatch(palette, sw);
      if (!inputId) return;
      const input = document.getElementById(inputId);
      input.value = sw.dataset[key];
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
}

function updateTeachingPanel() {
  document.getElementById("teachingPanel").hidden = !document.getElementById("teachingWeeks").checked;
}

// Rewrites the visible text of the Month dropdown options to match the
// current Language selection. Option values stay numeric so saved
// calendars and the renderer don't care about the UI language.
function applyLanguage() {
  const lang = document.getElementById("language").value || "en";
  const months = MONTH_NAMES[lang] || MONTH_NAMES.en;
  const fullYear = FULL_YEAR_LABELS[lang] || FULL_YEAR_LABELS.en;
  for (const opt of document.getElementById("month").options) {
    if (opt.value === "all") opt.textContent = fullYear;
    // Only re-label numeric month indexes (0–11). The year-at-a-glance
    // overview options have non-numeric values and keep their HTML labels.
    else if (/^\d+$/.test(opt.value)) opt.textContent = months[Number(opt.value)];
  }
}

// ============================================================================
// Layout geometry — A4 landscape, row count, guide-line plan
// ============================================================================

function monthRows(year, monthIndex) {
  const first = new Date(year, monthIndex, 1);
  const days = new Date(year, monthIndex + 1, 0).getDate();
  return mondayIndex(first) + days <= 35 ? 5 : 6;
}

function layout(scale = 1) {
  const w = 297 * scale;
  const h = 210 * scale;
  const margin = 7 * scale;
  const headerH = 22 * scale;
  const gridX = margin;
  const gridY = margin + headerH;
  const gridW = w - 2 * margin;
  const gridH = h - 2 * margin - headerH;
  return { w, h, margin, headerH, gridX, gridY, gridW, gridH };
}

// Canvas uses px, while PDF fonts use points. Convert pt -> mm -> scaled px.
function pt(points, scale = 1) {
  return points * (25.4 / 72) * scale;
}

// 3 guide lines in 5-row months, 2 (respaced) in 6-row months so the
// per-line writing gap stays roughly the same.
function baseGuideLines(rows) {
  return rows === 6 ? 2 : 3;
}

// Row-by-row runs of empty day cells: at most one leading run on row 0 and
// one trailing run from the last-day row onward (which may span more than
// one row). Empties on a single row are returned as one run.
function computeEmptyRuns(leadingCount, trailingStart, rows) {
  const runs = [];
  if (leadingCount > 0) runs.push({ row: 0, colStart: 0, colEnd: leadingCount - 1, type: "leading" });
  const lastDayOffset = trailingStart - 1;
  const lastDayRow = Math.floor(lastDayOffset / 7);
  const lastDayCol = lastDayOffset % 7;
  if (lastDayCol < 6) runs.push({ row: lastDayRow, colStart: lastDayCol + 1, colEnd: 6, type: "trailing" });
  for (let r = lastDayRow + 1; r < rows; r++) runs.push({ row: r, colStart: 0, colEnd: 6, type: "trailing" });
  return runs;
}

// ============================================================================
// Canvas renderer (on-screen preview)
// ============================================================================

function drawCalendar(ctx, year, monthIndex, labels, scale = 1, options = {}) {
  const { shadeWeekends, zebraWeeks, zebraColumns, guideLines, fullDayNames, teachingWeeks, notesArea } = options;
  const shade = readShade(options.shadeColour, options.shadeIntensity);
  const lang = options.lang || "en";
  const monthNames = MONTH_NAMES[lang] || MONTH_NAMES.en;
  const weekdayNames = WEEKDAYS[lang] || WEEKDAYS.en;
  const fullWeekdayNames = FULL_WEEKDAYS[lang] || FULL_WEEKDAYS.en;
  const base = layout(scale);
  const { w, h, margin, headerH, gridY, gridH } = base;
  const rows = monthRows(year, monthIndex);
  const hasWeeksHere = monthHasTeachingWeeks(teachingWeeks, year, monthIndex, rows);
  const gutter = hasWeeksHere ? 13 * scale : 0;
  const gridX = base.gridX + gutter;
  const gridW = base.gridW - gutter;
  const cols = 7;
  const colW = gridW / cols;
  const rowH = gridH / rows;
  const leadingCount = mondayIndex(new Date(year, monthIndex, 1));
  const trailingStart = leadingCount + new Date(year, monthIndex + 1, 0).getDate();
  const emptyRuns = computeEmptyRuns(leadingCount, trailingStart, rows);
  const emptyCells = new Set();
  for (const run of emptyRuns) for (let c = run.colStart; c <= run.colEnd; c++) emptyCells.add(run.row * cols + c);

  // Background.
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, w, h);

  // Title — bold month centred as the hero of the page. The year is lifted
  // to the top-right corner as a small stamp (16 pt regular, baseline at
  // margin + 4 mm) so it stops competing with the bold "SUN" weekday header
  // directly below the original right-aligned-22pt position.
  ctx.fillStyle = "black";
  ctx.textBaseline = "alphabetic";
  ctx.font = `bold ${pt(40, scale)}px Arial`;
  ctx.textAlign = "center";
  ctx.fillText(monthNames[monthIndex], w / 2, margin + 8 * scale);
  ctx.font = `${pt(16, scale)}px Arial`;
  ctx.textAlign = "right";
  ctx.fillText(String(year), w - margin, margin + 4 * scale);

  // Shading.
  if (zebraWeeks) {
    ctx.fillStyle = rgbCss(shade.zebra);
    for (let r = 1; r < rows; r += 2) ctx.fillRect(gridX, gridY + r * rowH, gridW, rowH);
  }
  if (zebraColumns) {
    ctx.fillStyle = rgbCss(shade.zebra);
    for (let c = 1; c < cols; c += 2) ctx.fillRect(gridX + c * colW, gridY, colW, gridH);
  }
  if (shadeWeekends) {
    ctx.fillStyle = rgbCss(shade.weekend);
    for (const col of [5, 6]) ctx.fillRect(gridX + col * colW, gridY, colW, gridH);
  }
  // In Notes-area mode, paint the merged blocks white so any shading
  // underneath does not bleed into the writing area.
  if (notesArea) {
    ctx.fillStyle = "white";
    for (const run of emptyRuns) {
      ctx.fillRect(gridX + run.colStart * colW, gridY + run.row * rowH, (run.colEnd - run.colStart + 1) * colW, rowH);
    }
  }

  // Weekday header (auto-shrinks if the full names don't fit).
  ctx.fillStyle = "black";
  ctx.textAlign = "center";
  const weekdayLabels = fullDayNames ? fullWeekdayNames : weekdayNames;
  let weekdayPt = 20;
  ctx.font = `bold ${pt(weekdayPt, scale)}px Arial`;
  let widestWeekday = 0;
  for (const label of weekdayLabels) widestWeekday = Math.max(widestWeekday, ctx.measureText(label).width);
  const weekdayMaxW = colW - 4 * scale;
  if (widestWeekday > weekdayMaxW) {
    weekdayPt *= weekdayMaxW / widestWeekday;
    ctx.font = `bold ${pt(weekdayPt, scale)}px Arial`;
  }
  for (let i = 0; i < 7; i++) {
    ctx.fillText(weekdayLabels[i], gridX + i * colW + colW / 2, margin + headerH - 1.5 * scale);
  }

  // Writing guide lines (per-cell, plus full-width per-run in Notes mode).
  // The dashes are equispaced between the day-number baseline (yt + 9) and
  // the bottom cell gridline, creating `lines + 1` natural slots that
  // labels drop into without ever displacing a dash.
  if (guideLines) {
    const lines = baseGuideLines(rows);
    ctx.save();
    ctx.strokeStyle = "#cccccc";
    ctx.lineWidth = 0.6 * scale;
    ctx.setLineDash([2 * scale, 3 * scale]);
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < cols; col++) {
        if (notesArea && emptyCells.has(r * cols + col)) continue;
        const x0 = gridX + col * colW + 3 * scale;
        const x1 = gridX + (col + 1) * colW - 3 * scale;
        const yt = gridY + r * rowH;
        const yb = yt + rowH;
        const yStart = yt + 9 * scale;
        const spacing = (yb - yStart) / (lines + 1);
        for (let k = 1; k <= lines; k++) {
          const y = yStart + k * spacing;
          ctx.beginPath();
          ctx.moveTo(x0, y);
          ctx.lineTo(x1, y);
          ctx.stroke();
        }
      }
    }
    if (notesArea) {
      for (const run of emptyRuns) {
        const x0 = gridX + run.colStart * colW + 3 * scale;
        const x1 = gridX + (run.colEnd + 1) * colW - 3 * scale;
        const yt = gridY + run.row * rowH;
        const yb = yt + rowH;
        const yStart = yt + 9 * scale;
        const yEnd = yb;
        const spacing = (yEnd - yStart) / (lines + 1);
        for (let k = 1; k <= lines; k++) {
          const y = yStart + k * spacing;
          ctx.beginPath();
          ctx.moveTo(x0, y);
          ctx.lineTo(x1, y);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  // Grid borders. In Notes mode the internal vertical between two empty
  // cells in the same row is skipped, merging them into one visual block.
  ctx.strokeStyle = "#222222";
  ctx.lineWidth = 0.7 * scale;
  ctx.strokeRect(gridX, gridY, gridW, gridH);
  if (notesArea) {
    for (let r = 0; r < rows; r++) {
      const yt = gridY + r * rowH;
      const yb = yt + rowH;
      for (let i = 1; i < cols; i++) {
        if (emptyCells.has(r * cols + (i - 1)) && emptyCells.has(r * cols + i)) continue;
        const x = gridX + i * colW;
        ctx.beginPath(); ctx.moveTo(x, yt); ctx.lineTo(x, yb); ctx.stroke();
      }
    }
  } else {
    for (let i = 1; i < cols; i++) {
      const x = gridX + i * colW;
      ctx.beginPath(); ctx.moveTo(x, gridY); ctx.lineTo(x, gridY + gridH); ctx.stroke();
    }
  }
  for (let j = 1; j < rows; j++) {
    const y = gridY + j * rowH;
    ctx.beginPath(); ctx.moveTo(gridX, y); ctx.lineTo(gridX + gridW, y); ctx.stroke();
  }

  // Day numbers + bottom-left labels.
  const first = new Date(year, monthIndex, 1);
  const days = new Date(year, monthIndex + 1, 0).getDate();
  ctx.textAlign = "left";
  for (let day = 1; day <= days; day++) {
    const d = new Date(year, monthIndex, day);
    const offset = (day - 1) + mondayIndex(first);
    const r = Math.floor(offset / cols);
    const col = offset % cols;
    const y = gridY + r * rowH;
    const x = gridX + col * colW;
    ctx.fillStyle = "black";
    ctx.font = `bold ${pt(22, scale)}px Arial`;
    ctx.fillText(String(day), x + 3 * scale, y + 9 * scale);

    // Labels drop into the natural cell slots created by the equispaced
    // guide lines (lines + 1 slots), stacking from the bottom up. Dashes
    // are never removed; if there are more labels than slots, the excess
    // is silently truncated keeping the holiday (always the last item).
    // Each label is uniformly sized (11 pt by default) and its baseline
    // sits just above the slot's bottom line so the text reads as
    // "written on the line". Any label too wide for the column is shrunk
    // to fit, mirroring the weekday-headers pattern.
    const stack = labelStack(labels.get(isoDate(d)));
    if (stack.length) {
      const slots = baseGuideLines(rows) + 1;
      const visible = stack.slice(-slots);
      const slotSpacing = (rowH - 9 * scale) / slots;
      const labelMaxW = colW - 6 * scale;
      visible.forEach((item, i) => {
        const text = shortLabel(item.text);
        const weight = item.custom ? "italic bold" : "bold";
        let labelPt = 12;
        ctx.font = `${weight} ${pt(labelPt, scale)}px Arial`;
        const textW = ctx.measureText(text).width;
        if (textW > labelMaxW) {
          labelPt *= labelMaxW / textW;
          ctx.font = `${weight} ${pt(labelPt, scale)}px Arial`;
        }
        ctx.fillStyle = rgbCss(LABEL_COLOURS[item.colour] || LABEL_COLOURS.black);
        const slotIndex = slots - (visible.length - 1 - i);  // 1..slots from top
        const slotBottom = y + 9 * scale + slotIndex * slotSpacing;
        // Baseline sits 2 mm above the slot's bottom line so descenders
        // (g, p, y, …) keep a visible gap above the line below.
        ctx.fillText(text, x + 3 * scale, slotBottom - 2 * scale);
      });
    }
  }

  // Leading/trailing cells: either a "Notes" tag (Notes-area mode) or the
  // adjacent month's day numbers with a faint Jul/Sep abbreviation.
  if (notesArea && emptyRuns.length) {
    ctx.fillStyle = "#999999";
    ctx.font = `italic ${pt(10, scale)}px Arial`;
    ctx.textAlign = "left";
    for (const run of emptyRuns) {
      const cx = gridX + run.colStart * colW + 3.5 * scale;
      const cy = gridY + run.row * rowH + 6 * scale;
      ctx.fillText("Notes", cx, cy);
    }
  }
  if (!notesArea && emptyRuns.length) {
    const prev = new Date(year, monthIndex, 0);
    const prevLastDay = prev.getDate();
    const prevMonthName = monthNames[prev.getMonth()];
    const nextMonthName = monthNames[(monthIndex + 1) % 12];
    ctx.fillStyle = "#a8a8a8";
    ctx.font = `bold ${pt(22, scale)}px Arial`;
    ctx.textAlign = "left";
    for (const run of emptyRuns) {
      for (let c = run.colStart; c <= run.colEnd; c++) {
        const offset = run.row * cols + c;
        const day = run.type === "leading"
          ? prevLastDay - leadingCount + 1 + offset
          : offset - trailingStart + 1;
        ctx.fillText(String(day), gridX + c * colW + 3 * scale, gridY + run.row * rowH + 9 * scale);
      }
    }
    ctx.fillStyle = "#999999";
    ctx.font = `italic ${pt(14, scale)}px Arial`;
    ctx.textAlign = "right";
    for (const run of emptyRuns) {
      const name = (run.type === "leading" ? prevMonthName : nextMonthName).slice(0, 3);
      for (let c = run.colStart; c <= run.colEnd; c++) {
        const cx = gridX + (c + 1) * colW - 3.5 * scale;
        const cy = gridY + run.row * rowH + 7 * scale;
        ctx.fillText(name, cx, cy);
      }
    }
  }

  // Teaching-week gutter labels.
  if (hasWeeksHere) {
    const monthFirst = new Date(year, monthIndex, 1);
    const row0Monday = addDays(monthFirst, -mondayIndex(monthFirst));
    ctx.fillStyle = "black";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `bold ${pt(16, scale)}px Arial`;
    for (let r = 0; r < rows; r++) {
      const wLabel = teachingWeeks.get(isoDate(addDays(row0Monday, r * 7)));
      if (wLabel) ctx.fillText(wLabel, base.gridX + gutter / 2, gridY + r * rowH + rowH / 2);
    }
  }
}

// ============================================================================
// PDF renderer (downloadable A4 landscape PDF, via jsPDF)
// ============================================================================

// jsPDF's built-in Helvetica only holds Western European letters; anything
// else (ř, ł, ş, emoji) prints as the wrong characters.
const PDF_EXTRA_CHARS = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
function pdfFontCanShow(text) {
  return [...text].every((ch) => ch <= "\u00ff" || PDF_EXTRA_CHARS.includes(ch));
}

// Draws such a label as a 600 dpi picture, sized like drawCalendar sizes it.
function drawPdfLabelImage(doc, text, weight, rgb, x, baseline, maxW) {
  const pxPerMm = 600 / 25.4;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const font = (size) => `${weight} ${pt(size, pxPerMm)}px Arial`;
  ctx.font = font(12);
  const size = 12 * Math.min(1, (maxW * pxPerMm) / ctx.measureText(text).width);
  ctx.font = font(size);
  const ascent = pt(size, pxPerMm) * 1.1;
  canvas.width = Math.ceil(ctx.measureText(text).width) + 8;
  canvas.height = Math.ceil(ascent * 1.4);
  ctx.font = font(size);  // resizing the canvas reset it
  ctx.fillStyle = rgbCss(rgb);
  ctx.fillText(text, 0, ascent);
  doc.addImage(canvas, "PNG", x, baseline - ascent / pxPerMm, canvas.width / pxPerMm, canvas.height / pxPerMm, undefined, "FAST");
}

function drawPdfMonth(doc, year, monthIndex, labels) {
  const teachingWeeks = document.getElementById("teachingWeeks").checked ? teachingWeekMap() : null;
  const lang = document.getElementById("language").value || "en";
  const monthNames = MONTH_NAMES[lang] || MONTH_NAMES.en;
  const weekdayNames = WEEKDAYS[lang] || WEEKDAYS.en;
  const fullWeekdayNames = FULL_WEEKDAYS[lang] || FULL_WEEKDAYS.en;
  const base = layout(1);
  const { w, h, margin, headerH, gridY, gridH } = base;
  const rows = monthRows(year, monthIndex);
  const hasWeeksHere = monthHasTeachingWeeks(teachingWeeks, year, monthIndex, rows);
  const gutter = hasWeeksHere ? 13 : 0;
  const gridX = base.gridX + gutter;
  const gridW = base.gridW - gutter;
  const colW = gridW / 7;
  const rowH = gridH / rows;
  const leadingCount = mondayIndex(new Date(year, monthIndex, 1));
  const trailingStart = leadingCount + new Date(year, monthIndex + 1, 0).getDate();
  const notesArea = document.getElementById("notesArea").checked;
  const emptyRuns = computeEmptyRuns(leadingCount, trailingStart, rows);
  const emptyCells = new Set();
  for (const run of emptyRuns) for (let c = run.colStart; c <= run.colEnd; c++) emptyCells.add(run.row * 7 + c);
  const shadeWeekends = document.getElementById("shadeWeekends").checked;
  const zebraWeeks = document.getElementById("zebraWeeks").checked;
  const zebraColumns = document.getElementById("zebraColumns").checked;
  const guideLines = document.getElementById("guideLines").checked;
  const fullDayNames = document.getElementById("fullDayNames").checked;
  const shade = readShade(
    document.getElementById("shadeColour").value,
    document.getElementById("shadeIntensity").value,
  );

  // Background.
  doc.setFillColor(255, 255, 255);
  doc.rect(0, 0, w, h, "F");

  // Title — bold month centred as the hero. Year is lifted to the top-right
  // corner as a small stamp (16 pt regular, baseline at margin + 4 mm) so it
  // stops competing with the bold "SUN" weekday header directly below.
  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(40);
  doc.text(monthNames[monthIndex], w / 2, margin + 8, { align: "center" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(16);
  doc.text(String(year), w - margin, margin + 4, { align: "right" });

  // Shading.
  if (zebraWeeks) {
    doc.setFillColor(...shade.zebra);
    for (let r = 1; r < rows; r += 2) doc.rect(gridX, gridY + r * rowH, gridW, rowH, "F");
  }
  if (zebraColumns) {
    doc.setFillColor(...shade.zebra);
    for (let c = 1; c < 7; c += 2) doc.rect(gridX + c * colW, gridY, colW, gridH, "F");
  }
  if (shadeWeekends) {
    doc.setFillColor(...shade.weekend);
    for (const col of [5, 6]) doc.rect(gridX + col * colW, gridY, colW, gridH, "F");
  }
  if (notesArea) {
    doc.setFillColor(255, 255, 255);
    for (const run of emptyRuns) {
      doc.rect(gridX + run.colStart * colW, gridY + run.row * rowH, (run.colEnd - run.colStart + 1) * colW, rowH, "F");
    }
  }

  // Weekday header (auto-shrinks if the full names don't fit).
  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "bold");
  const weekdayLabels = fullDayNames ? fullWeekdayNames : weekdayNames;
  let weekdaySize = 20;
  doc.setFontSize(weekdaySize);
  let widestWeekday = 0;
  for (const label of weekdayLabels) widestWeekday = Math.max(widestWeekday, doc.getTextWidth(label));
  const weekdayMaxW = colW - 4;
  if (widestWeekday > weekdayMaxW) {
    weekdaySize *= weekdayMaxW / widestWeekday;
    doc.setFontSize(weekdaySize);
  }
  for (let i = 0; i < 7; i++) doc.text(weekdayLabels[i], gridX + i * colW + colW / 2, margin + headerH - 1.5, { align: "center" });

  // Writing guide lines — see drawCalendar for the slot model.
  if (guideLines) {
    const lines = baseGuideLines(rows);
    doc.setDrawColor(204, 204, 204);
    doc.setLineWidth(0.6);
    doc.setLineDashPattern([2, 3], 0);
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < 7; col++) {
        if (notesArea && emptyCells.has(r * 7 + col)) continue;
        const x0 = gridX + col * colW + 3;
        const x1 = gridX + (col + 1) * colW - 3;
        const yt = gridY + r * rowH;
        const yb = yt + rowH;
        const spacing = (yb - (yt + 9)) / (lines + 1);
        for (let k = 1; k <= lines; k++) doc.line(x0, yt + 9 + k * spacing, x1, yt + 9 + k * spacing);
      }
    }
    if (notesArea) {
      for (const run of emptyRuns) {
        const x0 = gridX + run.colStart * colW + 3;
        const x1 = gridX + (run.colEnd + 1) * colW - 3;
        const yt = gridY + run.row * rowH;
        const yb = yt + rowH;
        const spacing = (yb - (yt + 9)) / (lines + 1);
        for (let k = 1; k <= lines; k++) doc.line(x0, yt + 9 + k * spacing, x1, yt + 9 + k * spacing);
      }
    }
    doc.setLineDashPattern([], 0);
  }

  // Grid borders. In Notes mode the internal vertical between two empty
  // cells in the same row is skipped, merging them into one visual block.
  doc.setDrawColor(34, 34, 34);
  doc.setLineWidth(0.7);
  doc.rect(gridX, gridY, gridW, gridH);
  if (notesArea) {
    for (let r = 0; r < rows; r++) {
      const yt = gridY + r * rowH;
      const yb = yt + rowH;
      for (let i = 1; i < 7; i++) {
        if (emptyCells.has(r * 7 + (i - 1)) && emptyCells.has(r * 7 + i)) continue;
        doc.line(gridX + i * colW, yt, gridX + i * colW, yb);
      }
    }
  } else {
    for (let i = 1; i < 7; i++) doc.line(gridX + i * colW, gridY, gridX + i * colW, gridY + gridH);
  }
  for (let j = 1; j < rows; j++) doc.line(gridX, gridY + j * rowH, gridX + gridW, gridY + j * rowH);

  // Day numbers + bottom-left labels.
  const first = new Date(year, monthIndex, 1);
  const days = new Date(year, monthIndex + 1, 0).getDate();
  for (let day = 1; day <= days; day++) {
    const d = new Date(year, monthIndex, day);
    const offset = (day - 1) + mondayIndex(first);
    const r = Math.floor(offset / 7);
    const col = offset % 7;
    const y = gridY + r * rowH;
    const x = gridX + col * colW;
    doc.setTextColor(0, 0, 0);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(22);
    doc.text(String(day), x + 3, y + 9);

    // Slot the labels into the equispaced cell slots — see drawCalendar.
    const stack = labelStack(labels.get(isoDate(d)));
    if (stack.length) {
      const slots = baseGuideLines(rows) + 1;
      const visible = stack.slice(-slots);
      const slotSpacing = (rowH - 9) / slots;
      const labelMaxW = colW - 6;
      visible.forEach((item, i) => {
        const text = shortLabel(item.text);
        doc.setFont("helvetica", item.custom ? "bolditalic" : "bold");
        const rgb = LABEL_COLOURS[item.colour] || LABEL_COLOURS.black;
        const slotIndex = slots - (visible.length - 1 - i);
        const slotBottom = y + 9 + slotIndex * slotSpacing;
        if (!pdfFontCanShow(text)) {
          drawPdfLabelImage(doc, text, item.custom ? "italic bold" : "bold", rgb, x + 3, slotBottom - 2, labelMaxW);
          return;
        }
        doc.setTextColor(...rgb);
        let fontSize = 12;
        doc.setFontSize(fontSize);
        const textW = doc.getTextWidth(text);
        if (textW > labelMaxW) {
          fontSize *= labelMaxW / textW;
          doc.setFontSize(fontSize);
        }
        doc.text(text, x + 3, slotBottom - 2);
      });
    }
  }

  // Leading/trailing cells: either a "Notes" tag (Notes-area mode) or the
  // adjacent month's day numbers with a faint Jul/Sep abbreviation.
  if (notesArea && emptyRuns.length) {
    doc.setTextColor(153, 153, 153);
    doc.setFont("helvetica", "italic");
    doc.setFontSize(10);
    for (const run of emptyRuns) {
      const cx = gridX + run.colStart * colW + 3.5;
      const cy = gridY + run.row * rowH + 6;
      doc.text("Notes", cx, cy);
    }
  }
  if (!notesArea && emptyRuns.length) {
    const prev = new Date(year, monthIndex, 0);
    const prevLastDay = prev.getDate();
    const prevMonthName = monthNames[prev.getMonth()];
    const nextMonthName = monthNames[(monthIndex + 1) % 12];
    doc.setTextColor(168, 168, 168);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(22);
    for (const run of emptyRuns) {
      for (let c = run.colStart; c <= run.colEnd; c++) {
        const offset = run.row * 7 + c;
        const day = run.type === "leading"
          ? prevLastDay - leadingCount + 1 + offset
          : offset - trailingStart + 1;
        doc.text(String(day), gridX + c * colW + 3, gridY + run.row * rowH + 9);
      }
    }
    doc.setTextColor(153, 153, 153);
    doc.setFont("helvetica", "italic");
    doc.setFontSize(14);
    for (const run of emptyRuns) {
      const name = (run.type === "leading" ? prevMonthName : nextMonthName).slice(0, 3);
      for (let c = run.colStart; c <= run.colEnd; c++) {
        const cx = gridX + (c + 1) * colW - 3.5;
        const cy = gridY + run.row * rowH + 7;
        doc.text(name, cx, cy, { align: "right" });
      }
    }
  }

  // Teaching-week gutter labels.
  if (hasWeeksHere) {
    const monthFirst = new Date(year, monthIndex, 1);
    const row0Monday = addDays(monthFirst, -mondayIndex(monthFirst));
    doc.setTextColor(0, 0, 0);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    for (let r = 0; r < rows; r++) {
      const wLabel = teachingWeeks.get(isoDate(addDays(row0Monday, r * 7)));
      if (wLabel) doc.text(wLabel, base.gridX + gutter / 2, gridY + r * rowH + rowH / 2, { align: "center", baseline: "middle" });
    }
  }
}

// jsPDF loads in the background, so an early click can arrive before it.
function pdfReady() {
  if (window.jspdf) return true;
  showToast("Still loading. Try again in a moment.");
  return false;
}

// Builds the multi-page jsPDF document for the current selection — used by
// Print, which opens it in a new tab with autoPrint. The browser's print
// dialog includes "Save as PDF" as a destination, so this single flow
// covers both "send to a printer" and "save a copy" intents.
function buildPdfDoc() {
  const { jsPDF } = window.jspdf;
  const year = Number(document.getElementById("year").value);
  const monthValue = document.getElementById("month").value;
  const labels = buildLabels(year);
  // Year-at-a-glance mode — a single landscape A4 page with all 12 months as
  // mini-calendars in a 4×3 grid.
  if (monthValue === "overview-landscape") {
    const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
    doc.setProperties({ title: `${year} calendar` });
    drawYearOverviewPdf(doc, year, labels);
    return doc;
  }
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  doc.setProperties({ title: monthValue === "all" ? `${year} calendar` : `${MONTH_NAMES.en[Number(monthValue)]} ${year}` });
  const months = monthValue === "all" ? [...Array(12).keys()] : [Number(monthValue)];
  months.forEach((m, i) => {
    if (i > 0) doc.addPage("a4", "landscape");
    drawPdfMonth(doc, year, m, labels);
  });
  return doc;
}

// Layout maths for the year-at-a-glance modes. Used by both renderers so
// they always agree on cell positions. All values in mm (PDF native).
function yearOverviewLayout() {
  const w = 297;   // A4 landscape — the only year-overview orientation
  const h = 210;
  const cols = 4;
  const rows = 3;
  const margin = 6;
  const titleH = 16;          // band reserved for the big year stamp at top
  const bottomMargin = 6;
  const gridW = w - 2 * margin;
  const gridH = h - margin - titleH - bottomMargin;
  return {
    w, h, cols, rows, margin, titleH,
    gridW, gridH,
    cellW: gridW / cols,
    cellH: gridH / rows,
  };
}

// PDF renderer for the year-at-a-glance pages. One A4 page, 12 mini-month
// cells in a grid, big year stamp at top. Holidays shown by colouring the
// day number red; custom-date labels are intentionally omitted because the
// per-day cell is only a few mm tall.
function drawYearOverviewPdf(doc, year, labels) {
  const lo = yearOverviewLayout();
  const lang = document.getElementById("language").value || "en";
  const monthNames = MONTH_NAMES[lang] || MONTH_NAMES.en;

  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(34);
  doc.text(String(year), lo.w / 2, lo.margin + 11, { align: "center" });

  for (let m = 0; m < 12; m++) {
    const col = m % lo.cols;
    const row = Math.floor(m / lo.cols);
    const x = lo.margin + col * lo.cellW;
    const y = lo.margin + lo.titleH + row * lo.cellH;
    drawMiniMonthPdf(doc, year, m, labels, x, y, lo.cellW, lo.cellH, monthNames);
  }
}

// The Display and Shading choices the 12-month sheet follows. Holidays stay red
// unless another colour is picked: with no room for labels, black would hide them.
function miniMonthStyle() {
  const lang = document.getElementById("language").value;
  const colour = document.getElementById("holidayColour").value;
  return {
    weekdays: (WEEKDAYS[lang] || WEEKDAYS.en).map((name) => name[0]),
    weekend: document.getElementById("shadeWeekends").checked
      ? readShade(document.getElementById("shadeColour").value, document.getElementById("shadeIntensity").value).weekend
      : null,
    holiday: LABEL_COLOURS[colour === "black" ? "red" : colour] || LABEL_COLOURS.red,
  };
}

function drawMiniMonthPdf(doc, year, monthIndex, labels, x, y, w, h, monthNames) {
  const style = miniMonthStyle();
  x += 3; w -= 6;  // gap between neighbouring months
  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.text(monthNames[monthIndex], x + w / 2, y + 4, { align: "center" });

  const colW = w / 7;
  const headerY = y + 8.5;
  const gridTop = y + 11;
  const gridBottom = y + h - 1;
  const rowH = (gridBottom - gridTop) / 6;

  // Weekend shading band behind columns 5+6 (Sat, Sun).
  if (style.weekend) {
    doc.setFillColor(...style.weekend);
    doc.rect(x + colW * 5, gridTop, colW * 2, gridBottom - gridTop, "F");
  }

  // Weekday headers M T W T F S S
  const weekdays = style.weekdays;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  for (let d = 0; d < 7; d++) {
    doc.setTextColor(d >= 5 ? 120 : 60, d >= 5 ? 120 : 60, d >= 5 ? 120 : 60);
    doc.text(weekdays[d], x + colW * (d + 0.5), headerY, { align: "center" });
  }

  // Day numbers in their Monday-first positions.
  const first = new Date(year, monthIndex, 1);
  const firstDay = mondayIndex(first);
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  doc.setFontSize(11);
  for (let day = 1; day <= daysInMonth; day++) {
    const pos = firstDay + day - 1;
    const r = Math.floor(pos / 7);
    const c = pos % 7;
    const cx = x + colW * (c + 0.5);
    const cy = gridTop + rowH * (r + 0.5);
    const iso = isoDate(new Date(year, monthIndex, day));
    const entry = labels.get(iso);
    doc.setFont("helvetica", entry?.holiday ? "bold" : "normal");
    doc.setTextColor(...(entry?.holiday ? style.holiday : [0, 0, 0]));
    doc.text(String(day), cx, cy, { align: "center", baseline: "middle" });
  }
}

// Canvas (preview) twin of the PDF renderer above. Same layout maths via
// yearOverviewLayout(); coordinates multiplied by `scale` (canvas pixels
// per mm) when drawn.
function drawYearOverviewCanvas(ctx, year, labels) {
  const canvas = ctx.canvas;
  const lo = yearOverviewLayout();
  const scale = canvas.width / lo.w;
  const lang = document.getElementById("language").value || "en";
  const monthNames = MONTH_NAMES[lang] || MONTH_NAMES.en;

  // Background.
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Big year stamp at top.
  ctx.fillStyle = "black";
  ctx.font = `bold ${pt(34, scale)}px Arial`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(String(year), canvas.width / 2, (lo.margin + 11) * scale);

  for (let m = 0; m < 12; m++) {
    const col = m % lo.cols;
    const row = Math.floor(m / lo.cols);
    const x = (lo.margin + col * lo.cellW) * scale;
    const y = (lo.margin + lo.titleH + row * lo.cellH) * scale;
    drawMiniMonthCanvas(ctx, year, m, labels, x, y, lo.cellW * scale, lo.cellH * scale, scale, monthNames);
  }
}

function drawMiniMonthCanvas(ctx, year, monthIndex, labels, x, y, w, h, scale, monthNames) {
  const style = miniMonthStyle();
  x += 3 * scale; w -= 6 * scale;  // gap between neighbouring months
  // Month name.
  ctx.fillStyle = "black";
  ctx.font = `bold ${pt(12, scale)}px Arial`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(monthNames[monthIndex], x + w / 2, y + 4 * scale);

  const colW = w / 7;
  const headerY = y + 8.5 * scale;
  const gridTop = y + 11 * scale;
  const gridBottom = y + h - 1 * scale;
  const rowH = (gridBottom - gridTop) / 6;

  // Weekend shading.
  if (style.weekend) {
    ctx.fillStyle = rgbCss(style.weekend);
    ctx.fillRect(x + colW * 5, gridTop, colW * 2, gridBottom - gridTop);
  }

  // Weekday headers.
  const weekdays = style.weekdays;
  ctx.font = `bold ${pt(7, scale)}px Arial`;
  for (let d = 0; d < 7; d++) {
    ctx.fillStyle = d >= 5 ? "#777" : "#3a3a3a";
    ctx.fillText(weekdays[d], x + colW * (d + 0.5), headerY);
  }

  // Day numbers.
  const first = new Date(year, monthIndex, 1);
  const firstDay = mondayIndex(first);
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  ctx.textBaseline = "middle";
  for (let day = 1; day <= daysInMonth; day++) {
    const pos = firstDay + day - 1;
    const r = Math.floor(pos / 7);
    const c = pos % 7;
    const cx = x + colW * (c + 0.5);
    const cy = gridTop + rowH * (r + 0.5);
    const iso = isoDate(new Date(year, monthIndex, day));
    const entry = labels.get(iso);
    ctx.font = `${entry?.holiday ? "bold " : ""}${pt(11, scale)}px Arial`;
    ctx.fillStyle = entry?.holiday ? rgbCss(style.holiday) : "black";
    ctx.fillText(String(day), cx, cy);
  }
}

// Returns a filename slug for the current calendar state. Used by Print's
// (implicit) tab-title and by Download's `doc.save()` call.
function pdfFilename(year, monthValue) {
  if (monthValue === "overview-landscape") return `calendar-${year}-12-months.pdf`;
  if (monthValue === "all")                return `calendar-${year}.pdf`;
  return `calendar-${year}-${String(Number(monthValue) + 1).padStart(2, "0")}.pdf`;
}

// Triggered by the Download bottom-row icon. Builds the PDF and asks the
// browser to save it straight to disk — no print dialog, no extra tab.
// Filename embeds the year and (for single-month exports) the month, so
// repeated downloads don't all collide on the same generic name.
// Shows a confirmation toast so mobile users (who otherwise only get a
// tiny OS-level download pill) know it worked, and disables the button
// for 1.5 s to head off the rapid double-tap → duplicate download trap.
function downloadCalendarPdf(message) {
  if (!pdfReady()) return;
  const doc = buildPdfDoc();
  const year = Number(document.getElementById("year").value);
  const monthValue = document.getElementById("month").value;
  const filename = pdfFilename(year, monthValue);
  doc.save(filename);
  showToast(typeof message === "string" ? message : `Downloaded ${filename}`);
  flashDisable("downloadBtn", 1500);
}

// Build the PDF, drop it into a hidden iframe, and call print() on the
// iframe so the browser's native print dialog opens immediately. The old
// behaviour of opening the PDF in a new tab — which forced the user to
// click Print *again* inside the browser's PDF viewer — is kept only as a
// fallback for browsers that block cross-document print() on PDFs
// (typically mobile Safari). doc.autoPrint() embeds the same intent into
// the PDF itself so the fallback also surfaces the print dialog on its own.
let clearLastPrint = () => {};

function printCalendar() {
  if (!pdfReady()) return;
  // Browsers with no built-in PDF viewer (many phones) can't print a PDF from
  // inside the page: the button would seem dead, so hand over the file.
  if (navigator.pdfViewerEnabled === false) {
    downloadCalendarPdf("Your PDF is saved. Open it, then choose Print.");
    return;
  }
  clearLastPrint();
  const doc = buildPdfDoc();
  doc.autoPrint();
  const blobUrl = URL.createObjectURL(doc.output("blob"));

  const iframe = document.createElement("iframe");
  iframe.style.cssText =
    "position:fixed; right:-9999px; bottom:-9999px; width:1px; height:1px; opacity:0; pointer-events:none; border:0;";
  iframe.src = blobUrl;
  document.body.appendChild(iframe);

  iframe.addEventListener("load", () => {
    // 100 ms gives the PDF viewer time to mount its print machinery; without
    // it Chrome occasionally swallows the print() call silently.
    setTimeout(() => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch (err) {
        window.open(blobUrl, "_blank");
      }
    }, 100);
  });

  // Cleaned up on the next print, so a slow printer picker never loses the PDF.
  clearLastPrint = () => {
    URL.revokeObjectURL(blobUrl);
    iframe.remove();
  };
}

// ============================================================================
// Preview UI: month navigation, click-to-add, recurring-date helper form
// ============================================================================

function renderPreview() {
  const canvas = document.getElementById("preview");
  const ctx = canvas.getContext("2d");
  const year = Number(document.getElementById("year").value);
  const monthValue = document.getElementById("month").value;
  const labels = buildLabels(year);

  // Year-at-a-glance branch: render all 12 months on one landscape page
  // instead of a single month. Day-cell interactions (tap + swipe)
  // early-return in this mode elsewhere.
  if (monthValue === "overview-landscape") {
    sizePreviewCanvas(canvas);
    drawYearOverviewCanvas(ctx, year, labels);
    updateMonthNav();
    liveShareSchedulePush();
    return;
  }

  sizePreviewCanvas(canvas);
  const scale = canvas.width / 297;
  const month = monthValue === "all" ? 0 : Number(monthValue);
  drawCalendar(ctx, year, month, labels, scale, {
    shadeWeekends: document.getElementById("shadeWeekends").checked,
    zebraWeeks: document.getElementById("zebraWeeks").checked,
    zebraColumns: document.getElementById("zebraColumns").checked,
    guideLines: document.getElementById("guideLines").checked,
    fullDayNames: document.getElementById("fullDayNames").checked,
    teachingWeeks: document.getElementById("teachingWeeks").checked ? teachingWeekMap() : null,
    shadeColour: document.getElementById("shadeColour").value,
    shadeIntensity: document.getElementById("shadeIntensity").value,
    holidayColour: document.getElementById("holidayColour").value,
    notesArea: document.getElementById("notesArea").checked,
    lang: document.getElementById("language").value,
  });
  updateMonthNav();
  liveShareSchedulePush();
}

// Sizes the preview canvas bitmap to A4 landscape at 2× (base ~96 dpi is
// 1123×794) so it stays sharp when CSS scales the canvas up to fill large
// displays — the width cap in styles.css allows well past the old 1:1 1120 px
// limit. drawCalendar / drawYearOverviewCanvas derive every font size and
// position from canvas.width, so a bigger bitmap just renders crisper at the
// same layout. Idempotent — only writes when the size actually differs.
function sizePreviewCanvas(canvas) {
  const PREVIEW_RES = 2;
  const wantedW = 1123 * PREVIEW_RES;
  const wantedH = 794 * PREVIEW_RES;
  if (canvas.width !== wantedW) canvas.width = wantedW;
  if (canvas.height !== wantedH) canvas.height = wantedH;
}

// Disables the prev/next arrows in full-year mode (no single month to step
// from). The Year and Month dropdowns serve as the visual label themselves.
function updateMonthNav() {
  const month = document.getElementById("month").value;
  const isFullYear = month === "all" || month.startsWith("overview");
  const monthSelect = document.getElementById("month");
  const shown = month === "all" ? "January, first of 12 pages," : monthSelect.selectedOptions[0]?.textContent || "";
  document.getElementById("preview").setAttribute("aria-label",
    `Calendar preview: ${shown} ${document.getElementById("year").value}.` +
    (isFullYear ? "" : " Press Enter to add or edit dates."));
  document.getElementById("prevMonthBtn").disabled = isFullYear;
  document.getElementById("nextMonthBtn").disabled = isFullYear;
}

// Steps the Month selector by delta months, rolling the Year over at the
// December/January boundary. Clamps at the bounds of the year dropdown.
function stepMonth(delta) {
  const monthSelect = document.getElementById("month");
  // Both "all" (12 pages) and "overview-*" (year-at-a-glance) ignore
  // ‹/› — there's no single month to step in those modes.
  if (monthSelect.value === "all" || monthSelect.value.startsWith("overview")) return;
  const yearInput = document.getElementById("year");
  let month = Number(monthSelect.value) + delta;
  let year = Number(yearInput.value);
  const oldYear = Number(yearInput.value);
  if (month > 11) { month = 0; year += 1; }
  else if (month < 0) { month = 11; year -= 1; }
  if (year < MIN_YEAR || year > MAX_YEAR) return;
  monthSelect.value = String(month);
  yearInput.value = String(year);
  // Crossing a year boundary via ‹/› doesn't fire the year <select>'s
  // change event (we're assigning .value directly), so the auto-fill
  // year-change listener never runs. Do it explicitly so teaching-week
  // labels stay correct for the new year.
  if (year !== oldYear) showTeachingDates();
  renderPreview();
}

// Click on a day in the preview canvas -> prompt for a label, append a
// "DD-MM-YYYY | Label" line to the Custom dates textarea.
// Month-change slide animation. Snapshots the current canvas into an
// <img> overlay, fires stepMonth() to repaint the canvas with the new
// month behind the img, then animates the old-month img out one
// direction and the new-month canvas in from the other. ~280 ms,
// GPU-composited (transform-only). Respects prefers-reduced-motion and
// silently no-ops when stepMonth would (Print Year / overview / year-
// range edges). The body's existing overflow-x: hidden clips the
// off-screen pieces at the viewport edge.
//
// direction = +1 → next month (canvas enters from right, old slides left)
// direction = -1 → previous month (canvas enters from left, old slides right)
function animateMonthSlide(direction) {
  const monthSelect = document.getElementById("month");
  if (monthSelect.value === "all" || monthSelect.value.startsWith("overview")) {
    stepMonth(direction);
    return;
  }
  const yearInput = document.getElementById("year");
  const month = Number(monthSelect.value) + direction;
  let year = Number(yearInput.value);
  if (month > 11) year += 1;
  else if (month < 0) year -= 1;
  if (year < MIN_YEAR || year > MAX_YEAR) return;

  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (reduced) { stepMonth(direction); return; }

  const canvas = document.getElementById("preview");
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) { stepMonth(direction); return; }

  // Copy the OLD month into a position-fixed overlay.
  const img = document.createElement("canvas");
  img.width = canvas.width;
  img.height = canvas.height;
  img.getContext("2d").drawImage(canvas, 0, 0);
  img.style.cssText = [
    "position: fixed",
    `left: ${rect.left}px`,
    `top: ${rect.top}px`,
    `width: ${rect.width}px`,
    `height: ${rect.height}px`,
    "pointer-events: none",
    "z-index: 60",
    "transition: transform 280ms cubic-bezier(.2, .9, .3, 1)",
  ].join(";");
  document.body.appendChild(img);

  // Render the new month into the canvas (hidden behind the img).
  stepMonth(direction);

  // Snap the canvas off-screen in the entering direction, no transition.
  const offset = rect.width;
  const enterFromOffset = direction > 0 ? offset : -offset;
  canvas.style.transition = "none";
  canvas.style.transform = `translateX(${enterFromOffset}px)`;
  void canvas.offsetWidth;

  // Animate both into place.
  requestAnimationFrame(() => {
    canvas.style.transition = "transform 280ms cubic-bezier(.2, .9, .3, 1)";
    canvas.style.transform = "translateX(0)";
    img.style.transform = `translateX(${-enterFromOffset}px)`;
  });

  setTimeout(() => {
    canvas.style.transition = "";
    canvas.style.transform = "";
    img.remove();
  }, 320);
}

// Pointer-event wiring on the calendar canvas. Combines two behaviours:
// - Tap → opens the day editor for that cell (handlePreviewClick)
// - Horizontal swipe (≥ 40 px, mostly horizontal) → advances or retreats
//   the month, just like the ‹/› buttons. Vertical movement is ignored so
//   the page can still scroll on phones.
// The justSwiped flag prevents the click that fires immediately after a
// swipe from also opening the day dialog.
const swipeState = { startX: 0, startY: 0, justSwiped: false, animating: false };

function wireCanvasInteractions(canvas) {
  canvas.addEventListener("pointerdown", (e) => {
    swipeState.startX = e.clientX;
    swipeState.startY = e.clientY;
    // A touch swipe is not followed by a click, so clear the flag here or it
    // would swallow the next real tap.
    swipeState.justSwiped = false;
  });
  canvas.addEventListener("pointerup", (e) => {
    const dx = e.clientX - swipeState.startX;
    const dy = e.clientY - swipeState.startY;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      swipeState.justSwiped = true;
      if (swipeState.animating) return;
      // Swipe right = previous month (calendar "moves" right to reveal it);
      // swipe left = next month. Matches native iOS / Android conventions.
      swipeState.animating = true;
      animateMonthSlide(dx > 0 ? -1 : 1);
      setTimeout(() => { swipeState.animating = false; }, 320);
    }
  });
  canvas.addEventListener("click", (event) => {
    if (swipeState.justSwiped) {
      swipeState.justSwiped = false;
      return;
    }
    handlePreviewClick(event);
  });
}

// Keyboard route to the same things: Enter opens the day editor (on today if
// it's in view, otherwise the 1st) and the arrow keys change month.
function handlePreviewKey(event) {
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    stepMonth(event.key === "ArrowLeft" ? -1 : 1);
    return;
  }
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  const month = document.getElementById("month").value;
  if (month === "all" || month.startsWith("overview")) return;
  const year = Number(document.getElementById("year").value);
  const today = new Date();
  const inView = today.getFullYear() === year && today.getMonth() === Number(month);
  openDayDialog(isoDate(inView ? today : new Date(year, Number(month), 1)));
}

// Left/right arrows move the day editor to the day before or after, within
// the month, unless a label is being typed.
function handleDayDialogKey(event) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  if (event.target instanceof HTMLInputElement) return;
  const dialog = document.getElementById("dayDialog");
  const current = new Date(dialog.dataset.date + "T00:00:00");
  const next = addDays(current, event.key === "ArrowLeft" ? -1 : 1);
  event.preventDefault();
  if (next.getMonth() !== current.getMonth()) return;
  dialog.dataset.date = isoDate(next);
  renderDayDialogCell();
  document.getElementById("dayDialogClose").focus();
}

function handlePreviewClick(event) {
  // Day-cell clicks are only meaningful in single-month mode. In Print Year
  // and year-at-a-glance modes the cells are either non-existent or too
  // small for the editor's UX to make sense.
  const monthValue = document.getElementById("month").value;
  if (monthValue === "all" || monthValue.startsWith("overview")) return;
  const canvas = document.getElementById("preview");
  const rect = canvas.getBoundingClientRect();
  const scale = canvas.width / 297;
  const cx = (event.clientX - rect.left) * (canvas.width / rect.width);
  const cy = (event.clientY - rect.top) * (canvas.height / rect.height);
  const year = Number(document.getElementById("year").value);
  const monthIndex = Number(monthValue);
  const rows = monthRows(year, monthIndex);
  // Same grid as drawCalendar, including the teaching-week gutter.
  const teaching = document.getElementById("teachingWeeks").checked ? teachingWeekMap() : null;
  const gutter = monthHasTeachingWeeks(teaching, year, monthIndex, rows) ? 13 * scale : 0;
  const base = layout(scale);
  const { gridY, gridH } = base;
  const gridX = base.gridX + gutter;
  const gridW = base.gridW - gutter;
  if (cx < gridX || cx > gridX + gridW || cy < gridY || cy > gridY + gridH) return;

  const colW = gridW / 7;
  const rowH = gridH / rows;
  const col = Math.floor((cx - gridX) / colW);
  const row = Math.floor((cy - gridY) / rowH);
  if (col < 0 || col > 6 || row < 0 || row >= rows) return;

  const first = new Date(year, monthIndex, 1);
  const days = new Date(year, monthIndex + 1, 0).getDate();
  const day = row * 7 + col - mondayIndex(first) + 1;
  if (day < 1 || day > days) return;

  // Convert the day-cell's canvas-pixel rect into viewport (CSS) pixels so
  // openDayDialog can FLIP-animate the modal as a zoom out of that cell.
  const cssScaleX = rect.width / canvas.width;
  const cssScaleY = rect.height / canvas.height;
  const cellRect = {
    left: rect.left + (gridX + col * colW) * cssScaleX,
    top: rect.top + (gridY + row * rowH) * cssScaleY,
    width: colW * cssScaleX,
    height: rowH * cssScaleY,
  };
  openDayDialog(isoDate(new Date(year, monthIndex, day)), cellRect);
}

// ============================================================================
// Day editor — modal that mirrors a day cell and lets you click slots to
// add, edit or delete custom-date labels for that day.
// ============================================================================

// Renders ONE day cell into `canvas` using the same drawing rules as
// drawCalendar so the modal preview is pixel-faithful to the printed
// output. Returns the slot rectangles (in canvas-pixel coordinates) so
// the caller can position click-hit zones and inline editors over them.
function drawCellOnCanvas(canvas, year, monthIndex, day, entry, options) {
  const ctx = canvas.getContext("2d");
  const rows = monthRows(year, monthIndex);
  const cellMmW = layout().gridW / 7;
  const cellMmH = layout().gridH / rows;
  const scale = Math.min(canvas.width / cellMmW, canvas.height / cellMmH);
  const cellW = cellMmW * scale;
  const cellH = cellMmH * scale;
  const cellX = (canvas.width - cellW) / 2;
  const cellY = (canvas.height - cellH) / 2;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Where this day sits in the month grid (drives zebra + weekend shading).
  const firstWeekday = mondayIndex(new Date(year, monthIndex, 1));
  const dayOffset = (day - 1) + firstWeekday;
  const cellRow = Math.floor(dayOffset / 7);
  const cellCol = dayOffset % 7;

  // Cell background — white, then layered shading, in the same order as
  // drawCalendar (zebra first, weekend overrides).
  ctx.fillStyle = "white";
  ctx.fillRect(cellX, cellY, cellW, cellH);
  const shade = readShade(options.shadeColour, options.shadeIntensity);
  if (options.zebraWeeks && cellRow % 2 === 1) {
    ctx.fillStyle = rgbCss(shade.zebra);
    ctx.fillRect(cellX, cellY, cellW, cellH);
  }
  if (options.zebraColumns && cellCol % 2 === 1) {
    ctx.fillStyle = rgbCss(shade.zebra);
    ctx.fillRect(cellX, cellY, cellW, cellH);
  }
  if (options.shadeWeekends && cellCol >= 5) {
    ctx.fillStyle = rgbCss(shade.weekend);
    ctx.fillRect(cellX, cellY, cellW, cellH);
  }

  // Writing-guide dashes — equispaced between day-number baseline and bottom.
  const lines = baseGuideLines(rows);
  if (options.guideLines) {
    ctx.save();
    ctx.strokeStyle = "#cccccc";
    ctx.lineWidth = 0.6 * scale;
    ctx.setLineDash([2 * scale, 3 * scale]);
    const x0 = cellX + 3 * scale;
    const x1 = cellX + cellW - 3 * scale;
    const yStart = cellY + 9 * scale;
    const spacing = (cellH - 9 * scale) / (lines + 1);
    for (let k = 1; k <= lines; k++) {
      const y = yStart + k * spacing;
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Cell border.
  ctx.strokeStyle = "#222222";
  ctx.lineWidth = 0.7 * scale;
  ctx.strokeRect(cellX, cellY, cellW, cellH);

  // Day number, top-left.
  ctx.fillStyle = "black";
  ctx.font = `bold ${pt(22, scale)}px Arial`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(String(day), cellX + 3 * scale, cellY + 9 * scale);

  // Labels, slotted from the bottom up — same maths as drawCalendar.
  const stack = labelStack(entry);
  const slots = lines + 1;
  const visible = stack.slice(-slots);
  const slotSpacing = (cellH - 9 * scale) / slots;
  const labelMaxW = cellW - 6 * scale;
  visible.forEach((item, i) => {
    const text = shortLabel(item.text);
    const weight = item.custom ? "italic bold" : "bold";
    let labelPt = 12;
    ctx.font = `${weight} ${pt(labelPt, scale)}px Arial`;
    const textW = ctx.measureText(text).width;
    if (textW > labelMaxW) {
      labelPt *= labelMaxW / textW;
      ctx.font = `${weight} ${pt(labelPt, scale)}px Arial`;
    }
    ctx.fillStyle = rgbCss(LABEL_COLOURS[item.colour] || LABEL_COLOURS.black);
    const slotIndex = slots - (visible.length - 1 - i);
    const slotBottom = cellY + 9 * scale + slotIndex * slotSpacing;
    ctx.fillText(text, cellX + 3 * scale, slotBottom - 2 * scale);
  });

  // Slot rectangles for hit-testing — slot k sits between dash k-1 and dash k
  // (with dash 0 being the day-number baseline and dash N being the cell
  // bottom). All values in canvas-pixel coordinates.
  const slotRects = [];
  for (let k = 1; k <= slots; k++) {
    const yTop = cellY + 9 * scale + (k - 1) * slotSpacing;
    const yBot = cellY + 9 * scale + k * slotSpacing;
    slotRects.push({ x: cellX, y: yTop, w: cellW, h: yBot - yTop, slotIndex: k });
  }
  return { slotRects, cellX, cellY, cellW, cellH };
}

// Parses a single Custom dates textarea line. Returns { date, label, rule }
// or null for blanks, comments, or anything that doesn't match the format.
function parseCustomDateLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  const parts = trimmed.split("|").map((s) => s.trim());
  if (parts.length < 2) return null;
  const date = parseInputDate(parts[0]);
  if (!date || !parts[1]) return null;
  // `date` is the normalised ISO date for lookups. `rawDate` preserves the
  // user's original format (ISO or Irish) so addExceptionToRecurrence can
  // write the line back without surprising them by changing styles.
  const rule = parts.slice(2).join("|") || null;
  const split = splitColour(rule || "");
  // `recurs` is the parsed rule, or null for a one-off (plain, coloured, or
  // with a rule we can't read, which also prints once).
  return { date, rawDate: parts[0], label: parts[1], rule, colour: split.colour, recurs: parseRule(split.rule) };
}

// Index of the textarea line that defines a one-off entry for (date, label),
// or -1 if no such line exists (the label comes from a recurrence expansion
// or a holiday).
function findOneOffLineIndex(date, label) {
  const lines = document.getElementById("customDates").value.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const parsed = parseCustomDateLine(lines[i]);
    if (parsed && parsed.date === date && parsed.label === label && !parsed.recurs) {
      return i;
    }
  }
  return -1;
}

// Locates the recurring textarea line whose expansion produces (date, label).
// Returns { index, parsed, rule } or null. Used by the day editor so the
// user can override or skip one occurrence of a recurring rule without
// rewriting the whole rule text by hand.
function findRecurringSource(date, label) {
  const lines = document.getElementById("customDates").value.split("\n");
  const year = Number(date.slice(0, 4));
  for (let i = 0; i < lines.length; i++) {
    const parsed = parseCustomDateLine(lines[i]);
    if (!parsed || !parsed.recurs) continue;
    const shown = parsed.recurs.birthday
      ? formatBirthdayLabel(parsed.label, year - Number(parsed.date.slice(0, 4)))
      : parsed.label;
    if (shown !== label) continue;
    for (const occ of expandRule(parsed.date, parsed.recurs, year)) {
      if (occ === date) return { index: i, parsed };
      if (occ > date) break;  // expansion is monotonic — no later match possible
    }
  }
  return null;
}

// Appends `dateToExcept` to the recurrence on textarea line `lineIndex`.
// Idempotent: if the date is already in an existing "except …" suffix, the
// line is left unchanged. Re-renders the preview when it's done.
function addExceptionToRecurrence(lineIndex, dateToExcept) {
  const box = document.getElementById("customDates");
  const lines = box.value.split("\n");
  const parsed = parseCustomDateLine(lines[lineIndex]);
  if (!parsed || !parsed.rule) return;
  // Match the source line's style: ISO line gets ISO except, Irish line
  // gets Irish except. dateToExcept arrives as ISO from the canvas click.
  const isIsoLine = /^\d{4}-/.test(parsed.rawDate);
  const fmt = isIsoLine ? (iso) => iso : formatInputDate;
  let ruleText = parsed.rule;
  const existingRe = new RegExp(`\\bexcept\\s+(${DATE_PATTERN_SRC}(?:\\s*,\\s*${DATE_PATTERN_SRC})*)`, "i");
  const existing = ruleText.match(existingRe);
  if (existing) {
    const dates = existing[1].split(/\s*,\s*/).map(parseInputDate).filter(Boolean);
    if (dates.includes(dateToExcept)) return;
    const merged = [...dates, dateToExcept].sort().map(fmt).join(", ");
    ruleText = ruleText.replace(existing[0], `except ${merged}`);
  } else {
    ruleText = `${ruleText} except ${fmt(dateToExcept)}`;
  }
  lines[lineIndex] = `${parsed.rawDate} | ${parsed.label} | ${ruleText}`;
  box.value = lines.join("\n").replace(/\n+$/, "");
  renderPreview();
}

// Replaces (or removes, if `newLine` is empty) one line in the Custom dates
// textarea, then re-renders the preview. Keeps the rest of the textarea
// content — including comments and recurrence rules — exactly as it was.
function replaceCustomDateLine(index, newLine) {
  const box = document.getElementById("customDates");
  const lines = box.value.split("\n");
  if (newLine === "") lines.splice(index, 1);
  else lines[index] = newLine;
  box.value = lines.join("\n").replace(/\n+$/, "");
  renderPreview();
}

function openDayDialog(date, cellRect) {
  const dialog = document.getElementById("dayDialog");
  dialog.dataset.date = date;
  // showModal first so the wrap's clientWidth is measurable when we render.
  if (!dialog.open) {
    dialog.showModal();
    // FLIP: animate the dialog as if it's growing out of the day cell the
    // user tapped. Skipped if the caller didn't pass a cell rect (deep link
    // open) or the user has prefers-reduced-motion enabled.
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (cellRect && !reduced) flipDialogFromCell(dialog, cellRect);
  }
  renderDayDialogCell();
}

function flipDialogFromCell(dialog, cellRect) {
  requestAnimationFrame(() => {
    const final = dialog.getBoundingClientRect();
    if (!final.width || !final.height) return;
    const scale = Math.min(cellRect.width / final.width, cellRect.height / final.height);
    const tx = (cellRect.left + cellRect.width / 2) - (final.left + final.width / 2);
    const ty = (cellRect.top + cellRect.height / 2) - (final.top + final.height / 2);
    dialog.style.transition = "none";
    dialog.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    dialog.style.opacity = "0.6";
    // Force layout flush so the browser commits the jump before the
    // transition starts; otherwise it batches both and skips the animation.
    void dialog.offsetWidth;
    requestAnimationFrame(() => {
      dialog.style.transition = "transform 320ms cubic-bezier(.2, .9, .3, 1), opacity 240ms ease-out";
      dialog.style.transform = "";
      dialog.style.opacity = "";
      // Clean up inline styles once the animation finishes so resize/scroll
      // doesn't snag on leftover transitions.
      setTimeout(() => {
        dialog.style.transition = "";
      }, 360);
    });
  });
}

function closeDayDialog() {
  const dialog = document.getElementById("dayDialog");
  if (dialog.open) dialog.close();
  delete dialog.dataset.date;
}

function renderDayDialogCell() {
  const dialog = document.getElementById("dayDialog");
  const date = dialog.dataset.date;
  if (!date) return;
  const [yStr, mStr, dStr] = date.split("-");
  const year = Number(yStr);
  const monthIndex = Number(mStr) - 1;
  const day = Number(dStr);
  const rows = monthRows(year, monthIndex);

  const lang = document.getElementById("language").value || "en";
  const locale = lang === "ga" ? "ga-IE" : "en-IE";
  document.getElementById("dayDialogTitle").textContent =
    new Date(year, monthIndex, day).toLocaleDateString(locale, {
      weekday: "long", day: "numeric", month: "long", year: "numeric",
    });

  // Size the canvas to the wrap's CSS width, keeping the cell's aspect.
  // The internal canvas buffer is upscaled by devicePixelRatio for crisp
  // text on high-DPI screens.
  const wrap = document.getElementById("dayDialogWrap");
  const canvas = document.getElementById("dayDialogCanvas");
  const aspect = (layout().gridW / 7) / (layout().gridH / rows);
  const cssWidth = wrap.clientWidth || 480;
  const cssHeight = cssWidth / aspect;
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = cssWidth + "px";
  canvas.style.height = cssHeight + "px";
  canvas.width = Math.round(cssWidth * dpr);
  canvas.height = Math.round(cssHeight * dpr);

  const options = {
    shadeWeekends: document.getElementById("shadeWeekends").checked,
    zebraWeeks: document.getElementById("zebraWeeks").checked,
    zebraColumns: document.getElementById("zebraColumns").checked,
    guideLines: document.getElementById("guideLines").checked,
    shadeColour: document.getElementById("shadeColour").value,
    shadeIntensity: document.getElementById("shadeIntensity").value,
    holidayColour: document.getElementById("holidayColour").value,
  };
  const entry = buildLabels(year).get(date) || { holiday: null, custom: [] };
  const result = drawCellOnCanvas(canvas, year, monthIndex, day, entry, options);

  // Build invisible click-hit buttons in CSS-pixel coordinates over each
  // slot. Empty slots reveal "+ Add a reminder" on hover; editable slots
  // tint blue; readonly slots show a tooltip but don't react.
  const overlay = document.getElementById("dayDialogOverlay");
  overlay.innerHTML = "";
  const stack = labelStack(entry);
  const slots = baseGuideLines(rows) + 1;
  const visible = stack.slice(-slots);
  const firstVisibleSlot = slots - visible.length + 1;
  const hidden = stack.length - visible.length;
  const more = document.getElementById("dayDialogMore");
  if (more) {
    more.hidden = hidden === 0;
    more.textContent = `${hidden} more on this day won't fit on the page. Edit them under Custom dates in the menu.`;
  }
  for (const rect of result.slotRects) {
    const slotIndex = rect.slotIndex;
    const indexInVisible = slotIndex - firstVisibleSlot;
    const item = (indexInVisible >= 0 && indexInVisible < visible.length) ? visible[indexInVisible] : null;
    overlay.appendChild(buildSlotHit(date, item, rect, dpr));
  }
}

function buildSlotHit(date, item, rect, dpr) {
  const hit = document.createElement("button");
  hit.type = "button";
  hit.className = "slot-hit";
  // Canvas coords → CSS coords (the canvas is upscaled by dpr internally).
  hit.style.left = (rect.x / dpr) + "px";
  hit.style.top = (rect.y / dpr) + "px";
  hit.style.width = (rect.w / dpr) + "px";
  hit.style.height = (rect.h / dpr) + "px";

  if (!item) {
    hit.classList.add("empty");
    hit.textContent = "+ Add a reminder";
    hit.addEventListener("click", () => beginSlotEdit(hit, "", null));
    return hit;
  }

  if (!item.custom) {
    hit.classList.add("readonly");
    hit.title = "Public holiday";
    hit.setAttribute("aria-label", `${item.text}, public holiday`);
    return hit;
  }

  hit.setAttribute("aria-label", `Edit ${item.text}`);
  // A custom-date label can come from a one-off line OR a recurring rule.
  // Both are editable; the source object tells the editor what to do on save.
  if (findOneOffLineIndex(date, item.text) >= 0) {
    hit.addEventListener("click", () => beginSlotEdit(hit, item.text, item));
    return hit;
  }
  if (findRecurringSource(date, item.text)) {
    hit.title = "Editing only this occurrence of a recurring entry";
    hit.addEventListener("click", () => beginSlotEdit(hit, item.text, item));
    return hit;
  }

  // Orphan label (label doesn't trace back to any textarea line). Shouldn't
  // happen with the current data flow; render as readonly to be safe.
  hit.classList.add("readonly");
  return hit;
}

// Swap the hit button for an inline text input over the same slot region.
// Enter saves, Escape reverts, blur commits whatever's in the input.
// `source` is null for an empty slot, { type: "oneoff", index } for a
// one-off line, or { type: "recurring", index } for one occurrence of a
// recurring rule (in which case Save adds an `except` to that rule and
// optionally a one-off override on this date).
function beginSlotEdit(hitButton, currentValue, source) {
  const editor = document.createElement("div");
  editor.className = "slot-editor";
  editor.style.left = hitButton.style.left;
  editor.style.top = hitButton.style.top;
  editor.style.width = hitButton.style.width;
  editor.style.height = hitButton.style.height;

  const input = document.createElement("input");
  input.type = "text";
  input.value = currentValue;
  input.placeholder = "Reminder";
  input.spellcheck = false;
  input.maxLength = 64;
  if (source) input.style.fontStyle = "italic";
  editor.appendChild(input);

  let committed = false;
  const date = document.getElementById("dayDialog").dataset.date;
  const displayDate = formatInputDate(date);
  const commit = () => {
    if (committed) return;
    committed = true;
    // "|" separates the fields of a line, so it can't be part of a label.
    const next = input.value.trim().replaceAll("|", "/");
    if (next !== currentValue) {
      const colour = source && source.colour !== "black" ? ` | colour ${source.colour}` : "";
      // Find the line again now rather than trusting an index from when the
      // dialog was drawn: a live-share update may have moved it since.
      const index = source ? findOneOffLineIndex(date, currentValue) : -1;
      if (index >= 0) {
        const { rule } = parseCustomDateLine(document.getElementById("customDates").value.split("\n")[index]);
        replaceCustomDateLine(index, next && `${displayDate} | ${next}${rule ? ` | ${rule}` : ""}`);
      } else {
        // Override one occurrence: skip it in the rule, then add a one-off
        // line for any replacement text the user typed. Leaving the input
        // blank just skips the date silently.
        const recurring = source && findRecurringSource(date, currentValue);
        if (recurring) addExceptionToRecurrence(recurring.index, date);
        if (next !== "") appendCustomDateLine(`${displayDate} | ${next}${colour}`);
      }
    }
    renderDayDialogCell();
  };
  const cancel = () => {
    if (committed) return;
    committed = true;
    renderDayDialogCell();
  };

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); commit(); }
    else if (event.key === "Escape") { event.preventDefault(); cancel(); }
  });
  input.addEventListener("blur", commit);

  hitButton.replaceWith(editor);
  setTimeout(() => { input.focus(); input.select(); }, 0);
}

// Builds a custom-date line (with optional recurrence) from the quick-add
// inputs above the textarea and appends it to the Custom dates box.
// Reads the quick-add form (date / label / repeats / ends) and appends one
// `DD-MM-YYYY | Label | rule` line to the custom-dates textarea. The Repeats
// dropdown's option values ARE the rule strings (e.g. "every 2 weeks",
// "first tuesday of month") so the form maps one-to-one onto parseRule's
// grammar — no per-option translation table needed.
function addRecurringDate() {
  const date = document.getElementById("recurDate").value;
  const label = document.getElementById("recurLabel").value.trim();
  const freq = document.getElementById("recurFreq").value;
  const endMode = document.getElementById("recurEnd").value;
  const countRaw = document.getElementById("recurCount").value.trim();
  const untilDate = document.getElementById("recurUntil").value;
  const colour = document.querySelector("#recurColourPalette .label-colour-swatch.active")?.dataset.colour || "black";
  if (!date || !label) {
    window.alert("Pick a date and enter a label first.");
    return;
  }
  // Build the rule part: frequency + optional end clause + optional colour.
  // `colour X` is omitted when black so plain entries stay clean. The parser
  // accepts the clause anywhere in the rule text; we put it last for clarity.
  let rule = "";
  if (freq) {
    rule = freq;
    if (endMode === "count" && Number(countRaw) > 0) rule += ` x ${Number(countRaw)}`;
    else if (endMode === "until" && untilDate) rule += ` until ${formatInputDate(untilDate)}`;
  }
  if (colour && colour !== "black") {
    rule = rule ? `${rule} colour ${colour}` : `colour ${colour}`;
  }
  const displayDate = formatInputDate(date);
  const line = rule ? `${displayDate} | ${label} | ${rule}` : `${displayDate} | ${label}`;
  appendCustomDateLine(line);
  // Reset every input in the quick-add form so the next entry starts fresh
  // and the date picker visually returns to its dd/mm/yyyy placeholder.
  document.getElementById("recurDate").value = "";
  document.getElementById("recurLabel").value = "";
  document.getElementById("recurCount").value = "";
  document.getElementById("recurUntil").value = "";
  document.getElementById("recurFreq").value = "";
  document.getElementById("recurEnd").value = "forever";
  updateQuickAddVisibility();
  // Reset the swatch picker to Black for the next entry.
  const palette = document.getElementById("recurColourPalette");
  selectSwatch(palette, palette.querySelector('[data-colour="black"]'));
}

// Show/hide the contextual sub-controls in the quick-add form:
//   Repeats=Just once  → no Ends row at all
//   Repeats=anything else  → Ends row visible
//     Ends=Forever       → no further input
//     Ends=Stops after…  → number input visible
//     Ends=Stops on date → date input visible
function updateQuickAddVisibility() {
  const freq = document.getElementById("recurFreq").value;
  const endMode = document.getElementById("recurEnd").value;
  document.getElementById("recurEndRow").hidden = !freq;
  document.getElementById("recurCount").hidden = !freq || endMode !== "count";
  document.getElementById("recurUntilShell").hidden = !freq || endMode !== "until";
}

// Shared helper: append one or more lines to the Custom dates textarea and
// re-render the preview.
function appendCustomDateLine(text) {
  const box = document.getElementById("customDates");
  const current = box.value.replace(/\s+$/, "");
  box.value = (current ? current + "\n" : "") + text;
  renderPreview();
}

// ============================================================================
// Persistence: saved calendars and reusable date groups (localStorage)
// ============================================================================

// Generic JSON-object localStorage helpers; the two stores below differ
// only in their key and the shape of values stored.
function readStore(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}
function writeStore(key, data) {
  try { localStorage.setItem(key, JSON.stringify(data)); return true; } catch { return false; }
}

const readSavedCalendars = () => readStore(STORAGE_KEY);
const writeSavedCalendars = (data) => writeStore(STORAGE_KEY, data);
const readGroups = () => readStore(GROUPS_KEY);
const writeGroups = (data) => writeStore(GROUPS_KEY, data);

function currentSettings() {
  return {
    year: document.getElementById("year").value,
    month: document.getElementById("month").value,
    country: document.getElementById("country").value,
    shadeWeekends: document.getElementById("shadeWeekends").checked,
    zebraWeeks: document.getElementById("zebraWeeks").checked,
    zebraColumns: document.getElementById("zebraColumns").checked,
    guideLines: document.getElementById("guideLines").checked,
    fullDayNames: document.getElementById("fullDayNames").checked,
    teachingWeeks: document.getElementById("teachingWeeks").checked,
    s1Start: document.getElementById("s1Start").value,
    s1Break: document.getElementById("s1Break").value,
    s2Start: document.getElementById("s2Start").value,
    s2Break: document.getElementById("s2Break").value,
    shadeColour: document.getElementById("shadeColour").value,
    shadeIntensity: document.getElementById("shadeIntensity").value,
    holidayColour: document.getElementById("holidayColour").value,
    notesArea: document.getElementById("notesArea").checked,
    language: document.getElementById("language").value,
    customDates: document.getElementById("customDates").value,
  };
}

// Used for any field missing from an old save or a hand-made file.
const DEFAULT_SETTINGS = {
  month: "0", country: "IE", shadeWeekends: true, zebraWeeks: false, zebraColumns: false,
  guideLines: true, fullDayNames: false, teachingWeeks: false, customDates: "",
};

function applySettings(saved, view = {}) {
  const settings = { ...DEFAULT_SETTINGS, ...saved };
  // `view` keeps this device on its own year and month during live updates.
  const savedYear = Number(view.year ?? settings.year);
  document.getElementById("year").value = savedYear >= MIN_YEAR && savedYear <= MAX_YEAR ? String(savedYear) : String(MIN_YEAR);
  const monthSelect = document.getElementById("month");
  monthSelect.value = view.month ?? settings.month;
  // Older saves can hold the removed portrait overview.
  if (monthSelect.value === "") monthSelect.value = String(settings.month).startsWith("overview") ? "overview-landscape" : "0";
  document.getElementById("country").value = settings.country;
  document.getElementById("shadeWeekends").checked = settings.shadeWeekends;
  document.getElementById("zebraWeeks").checked = settings.zebraWeeks;
  document.getElementById("zebraColumns").checked = settings.zebraColumns;
  document.getElementById("guideLines").checked = settings.guideLines;
  document.getElementById("fullDayNames").checked = settings.fullDayNames;
  document.getElementById("teachingWeeks").checked = settings.teachingWeeks;
  // A saved schedule belongs to its own year: a 2026 calendar opened in 2027
  // needs 2027's dates, or no week numbers would appear.
  const schedule = TEACHING_DATE_IDS.map((id) => settings[id] || "");
  if (schedule.some((date) => date.startsWith(String(settings.year)))) {
    editedSchedules.set(String(settings.year), schedule);
  }
  showTeachingDates();
  const loadedShade = settings.shadeColour || "grey";
  document.getElementById("shadeColour").value = loadedShade;
  document.getElementById("shadeIntensity").value =
    settings.shadeIntensity != null ? String(settings.shadeIntensity) : "50";
  const shadePalette = document.getElementById("shadeColourPalette");
  selectSwatch(shadePalette, shadePalette.querySelector(`[data-shade="${CSS.escape(loadedShade)}"]`));
  updateShadeSwatches();
  const loadedHoliday = settings.holidayColour || "black";
  document.getElementById("holidayColour").value = loadedHoliday;
  const holidayPalette = document.getElementById("holidayColourPalette");
  selectSwatch(holidayPalette, holidayPalette.querySelector(`[data-colour="${CSS.escape(loadedHoliday)}"]`));
  document.getElementById("notesArea").checked = !!settings.notesArea;
  document.getElementById("language").value = settings.language || "en";
  document.getElementById("customDates").value = settings.customDates;
  updateTeachingPanel();
  applyLanguage();
  renderPreview();
}

// Refreshes a named-items dropdown (saved calendars or date groups). The
// dropdown is disabled along with its dependent buttons when the store is
// empty, and shows a placeholder "no X yet" line.
function refreshNamedList({ selectId, names, emptyText, selectedName, disabledIds }) {
  const select = document.getElementById(selectId);
  select.innerHTML = "";
  const sorted = [...names].sort((a, b) => a.localeCompare(b));
  for (const name of sorted) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name;
    select.appendChild(option);
  }
  if (sorted.length === 0) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = emptyText;
    select.appendChild(option);
  }
  if (selectedName && sorted.includes(selectedName)) select.value = selectedName;
  const empty = sorted.length === 0;
  select.disabled = empty;
  for (const id of disabledIds) document.getElementById(id).disabled = empty;
}

function refreshSavedList(selectedName) {
  refreshNamedList({
    selectId: "savedCalendars",
    names: Object.keys(readSavedCalendars()),
    emptyText: "No saved calendars yet",
    selectedName,
    disabledIds: ["loadBtn", "deleteBtn"],
  });
}

function refreshGroupList(selectedName) {
  refreshNamedList({
    selectId: "customGroups",
    names: Object.keys(readGroups()),
    emptyText: "No saved groups yet",
    selectedName,
    disabledIds: ["addGroupBtn", "deleteGroupBtn"],
  });
}

function saveCalendar() {
  const nameInput = document.getElementById("calendarName");
  const name = nameInput.value.trim();
  if (!name) {
    window.alert("Enter a name for this calendar.");
    nameInput.focus();
    return false;
  }
  const all = readSavedCalendars();
  if (all[name] && !window.confirm(`Replace the saved calendar "${name}"?`)) return false;
  all[name] = currentSettings();
  if (!writeSavedCalendars(all)) {
    window.alert("Could not save — this browser's storage is full or unavailable.");
    return false;
  }
  refreshSavedList(name);
  showToast(`Saved "${name}" in this browser`);
  return true;
}

function loadCalendar() {
  const name = document.getElementById("savedCalendars").value;
  if (!name) return;
  const settings = readSavedCalendars()[name];
  if (!settings) return;
  editedSchedules.clear();
  applySettings(settings);
  document.getElementById("calendarName").value = name;
}

function deleteCalendar() {
  const name = document.getElementById("savedCalendars").value;
  if (!name) return;
  if (!window.confirm(`Delete the saved calendar "${name}"?`)) return;
  const all = readSavedCalendars();
  delete all[name];
  writeSavedCalendars(all);
  refreshSavedList();
}

function saveGroup() {
  const nameInput = document.getElementById("groupName");
  const name = nameInput.value.trim();
  if (!name) {
    window.alert("Enter a name for this date group.");
    nameInput.focus();
    return;
  }
  const text = document.getElementById("customDates").value.trim();
  if (!text) {
    window.alert("There are no custom dates to save as a group.");
    return;
  }
  const all = readGroups();
  if (all[name] && !window.confirm(`Replace the date group "${name}"?`)) return;
  all[name] = text;
  if (!writeGroups(all)) {
    window.alert("Could not save — this browser's storage is full or unavailable.");
    return;
  }
  refreshGroupList(name);
}

function addGroup() {
  const name = document.getElementById("customGroups").value;
  if (!name) return;
  const text = readGroups()[name];
  if (!text) return;
  appendCustomDateLine(text);
}

function deleteGroup() {
  const name = document.getElementById("customGroups").value;
  if (!name) return;
  if (!window.confirm(`Delete the date group "${name}"?`)) return;
  const all = readGroups();
  delete all[name];
  writeGroups(all);
  refreshGroupList();
}

// ============================================================================
// Setup drawer (the mobile slide-in menu)
// ============================================================================

// Keeps Tab inside the open drawer instead of wandering the page behind it.
function setPageInert(inert) {
  for (const selector of [".topbar", ".stage"]) document.querySelector(selector).inert = inert;
}

function openDrawer() {
  document.getElementById("drawer").classList.add("open");
  document.getElementById("scrim").classList.add("show");
  document.getElementById("menuBtn").setAttribute("aria-expanded", "true");
  document.body.classList.add("drawer-open");
  setPageInert(true);
  document.getElementById("drawerCloseBtn").focus();
}

function closeDrawer() {
  document.getElementById("drawer").classList.remove("open");
  document.getElementById("scrim").classList.remove("show");
  document.getElementById("menuBtn").setAttribute("aria-expanded", "false");
  document.body.classList.remove("drawer-open");
  setPageInert(false);
  document.getElementById("menuBtn").focus({ preventScroll: true });
}

function toggleDrawer() {
  if (document.getElementById("drawer").classList.contains("open")) closeDrawer();
  else openDrawer();
}

// ============================================================================
// Init — wires the UI once the DOM is ready.
// ============================================================================

// Form inputs that should trigger a re-render on every input/change event.
const RENDER_TRIGGER_IDS = [
  "year", "month", "country",
  "shadeWeekends", "zebraWeeks", "zebraColumns", "guideLines",
  "shadeColour", "shadeIntensity", "holidayColour", "notesArea",
  "fullDayNames", "teachingWeeks",
  "s1Start", "s1Break", "s2Start", "s2Break",
  "customDates",
];

// ============================================================================
// Sharing: copy-a-URL link + .json file export/import
// ----------------------------------------------------------------------------
// A share payload is just `{ v, name, settings }` (the same `settings` shape
// that saveCalendar persists). It is delivered either as URL-safe base64 in
// `location.hash` or as a downloaded .json file. No third-party service is
// involved — the entire payload travels with the link or the file, keeping
// the user's dates off any server.
// ============================================================================

const SHARE_KEY = "cal";
const SHARE_VERSION = 1;

// URL-safe base64 with full Unicode support (no `+`, `/` or `=` padding).
function shareEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
function shareDecode(str) {
  const pad = (4 - (str.length % 4)) % 4;
  const base = (str + "=".repeat(pad)).replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function buildSharePayload() {
  return {
    v: SHARE_VERSION,
    name: document.getElementById("calendarName").value.trim(),
    settings: currentSettings(),
  };
}

function applySharePayload(payload, { keepView = false } = {}) {
  if (!payload || payload.v !== SHARE_VERSION || !payload.settings) return false;
  const view = keepView
    ? { year: document.getElementById("year").value, month: document.getElementById("month").value }
    : {};
  if (!keepView) editedSchedules.clear();
  applySettings(payload.settings, view);
  if (payload.name) document.getElementById("calendarName").value = payload.name;
  return true;
}

function flashButton(id, message, ms = 1600) {
  const btn = document.getElementById(id);
  const original = btn.textContent;
  btn.textContent = message;
  btn.disabled = true;
  setTimeout(() => { btn.textContent = original; btn.disabled = false; }, ms);
}

function copyShareLink() {
  const encoded = shareEncode(JSON.stringify(buildSharePayload()));
  const url = `${location.origin}${location.pathname}#${SHARE_KEY}=${encoded}`;
  const fallback = () => window.prompt("Copy this link to share the calendar:", url);
  if (!navigator.clipboard?.writeText) { fallback(); return; }
  navigator.clipboard.writeText(url)
    .then(() => flashButton("shareLinkBtn", "Link copied"))
    .catch(fallback);
}

function exportCalendarFile() {
  const payload = buildSharePayload();
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const safeName = (payload.name || "calendar").replaceAll(/[^a-z0-9_-]+/gi, "-") || "calendar";
  const filename = `${safeName}.calendar.json`;
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(`Saved ${filename}`);
}

function importCalendarFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const payload = JSON.parse(reader.result);
      if (!applySharePayload(payload)) throw new Error("not a shareable calendar file");
    } catch (e) {
      window.alert(`Could not read that file — ${e.message}.`);
    }
  };
  reader.onerror = () => window.alert("Could not read that file.");
  reader.readAsText(file);
}

// Returns true if a `#cal=...` payload was found and applied. Always strips
// the hash so the URL doesn't carry the payload around after the first load.
function loadFromHashIfPresent() {
  const hash = location.hash.replace(/^#/, "");
  if (!hash.startsWith(`${SHARE_KEY}=`)) return false;
  const encoded = hash.slice(SHARE_KEY.length + 1);
  let applied = false;
  try {
    applied = applySharePayload(JSON.parse(shareDecode(encoded)));
  } catch { /* malformed or cut-off link: handled below */ }
  if (!applied) showToast("That calendar link is incomplete. Ask for it again, or for the file.");
  history.replaceState(null, "", location.pathname + location.search);
  return applied;
}

// ============================================================================
// Live sharing: poll/push a tiny JSON blob through a Cloudflare Worker so
// two devices can keep the same calendar in sync. The Worker URL is read
// from a <meta name="cal-share-worker"> tag — when empty (default), the
// live-share UI stays hidden and this code is a no-op.
//
// Three modes:
//   "live"    — bidirectional (both pull AND push). ?live=<id>.
//   "publish" — owner only pushes; never pulls. ?publish=<writeId>.
//   "view"    — recipient only pulls; never pushes. ?view=<readId>.
//
// The publish/view pair use a deterministic readId = sha256("view:"+writeId)
// so the worker can refuse writes against the viewer URL — viewers really
// can't edit even if they tamper with the URL.
// ============================================================================

const LIVE_POLL_MS = 5_000;
const LIVE_PUSH_DEBOUNCE_MS = 1_500;
const LIVE_ID_BYTES = 12;  // ≈ 16 chars in url-safe base64 → ~95 bits of entropy

const liveState = {
  mode: "off",  // "off" | "live" | "publish" | "view"
  id: null,
  workerUrl: "",
  lastServerTs: 0,
  pullTimer: null,
  pushTimer: null,
  inFlightPull: false,
  applyingRemote: false,
  lastSyncAt: 0,
  ready: false,     // true once we hold the shared copy; nothing is sent before that
  keepView: false,  // after the first pull, updates leave our own year/month alone
  sharedKey: "",    // the shared content (all but year/month) as last sent or received
  session: 0,       // bumped on every start/stop so late replies are ignored
};

// Matches the worker's deriveReadId so the owner can derive a viewer URL
// client-side without round-tripping the worker.
async function deriveReadId(writeId) {
  const bytes = new TextEncoder().encode("view:" + writeId);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const view = new Uint8Array(hash, 0, 12);
  let binary = "";
  for (const b of view) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function liveShareWorkerUrl() {
  const meta = document.querySelector('meta[name="cal-share-worker"]');
  const raw = (meta && meta.content || "").trim().replace(/\/+$/, "");
  return raw;
}

function randomLiveId() {
  const bytes = new Uint8Array(LIVE_ID_BYTES);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function liveShareWriteEndpoint(id) {
  return `${liveState.workerUrl}/${id}`;
}
function liveShareViewEndpoint(readId) {
  return `${liveState.workerUrl}/view/${readId}`;
}

async function liveSharePull() {
  if (!liveState.id) return;
  if (liveState.mode === "publish" && liveState.ready) return;  // publisher is the source of truth
  if (liveState.pushTimer) return;  // skip while local push pending
  if (liveState.inFlightPull) return;
  const session = liveState.session;
  liveState.inFlightPull = true;
  try {
    const endpoint = liveState.mode === "view"
      ? liveShareViewEndpoint(liveState.id)
      : liveShareWriteEndpoint(liveState.id);
    const res = await fetch(endpoint, { cache: "no-store" });
    if (session !== liveState.session) return;
    if (res.status === 404) {
      // KV can answer 404 for up to a minute after a calendar is first
      // shared, so only a device that already holds the calendar may write.
      if (liveState.mode === "live" && liveState.ready) await liveSharePush();
      else setLiveStatus(liveState.mode === "view" ? "Waiting for publisher" : "Not found yet", true);
      return;
    }
    if (!res.ok) { setLiveStatus("Error", true); return; }
    const data = await res.json();
    // Stopped, or something was typed here, while this reply was on its way.
    if (session !== liveState.session || liveState.pushTimer) return;
    liveState.ready = true;
    if (!data || typeof data.ts !== "number" || data.ts <= liveState.lastServerTs) {
      setLiveStatus(liveSyncedRecency());
      return;
    }
    if (data.payload) {
      liveState.applyingRemote = true;
      try { applySharePayload(data.payload, { keepView: liveState.keepView }); }
      finally { liveState.applyingRemote = false; }
      liveState.keepView = true;
      liveState.sharedKey = sharedContentKey();
      const dialog = document.getElementById("dayDialog");
      if (dialog.open && !dialog.querySelector(".slot-editor")) renderDayDialogCell();
    }
    liveState.lastServerTs = data.ts;
    liveState.lastSyncAt = Date.now();
    setLiveStatus(liveSyncedRecency());
  } catch {
    setLiveStatus("Offline", true);
  } finally {
    liveState.inFlightPull = false;
  }
}

async function liveSharePush() {
  if (!liveState.id) return;
  if (liveState.mode === "view" || !liveState.ready) return;
  const session = liveState.session;
  // Always later than the last version seen, even if this device's clock is slow.
  const ts = Math.max(Date.now(), liveState.lastServerTs + 1);
  const body = JSON.stringify({ ts, payload: buildSharePayload() });
  liveState.sharedKey = sharedContentKey();
  try {
    const res = await fetch(liveShareWriteEndpoint(liveState.id), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: body.length < 60_000,  // lets it finish if the tab is closing
    });
    if (session !== liveState.session) return;
    if (!res.ok) { setLiveStatus("Error", true); liveShareRetryPush(); return; }
    liveState.lastServerTs = Math.max(liveState.lastServerTs, ts);
    liveState.lastSyncAt = Date.now();
    setLiveStatus(liveSyncedRecency());
  } catch {
    if (session !== liveState.session) return;
    setLiveStatus("Offline", true);
    liveShareRetryPush();
  }
}

// A failed push is tried again; pulls wait while it is pending, so another
// device's version can't replace the unsent edit.
function liveShareRetryPush() {
  if (liveState.pushTimer) return;
  liveState.pushTimer = setTimeout(liveShareFlush, 10_000);
}

// Sends a pending edit now instead of waiting for its timer.
function liveShareFlush() {
  clearTimeout(liveState.pushTimer);
  liveState.pushTimer = null;
  liveSharePush();
}

// Debounced from renderPreview: any user-driven change waits 1.5 s for
// keystrokes to settle and then pushes the whole payload. Viewer mode is
// a no-op — recipients' local edits never reach the server.
function liveShareSchedulePush() {
  if (!liveState.id || !liveState.ready || liveState.applyingRemote) return;
  if (liveState.mode === "view") return;
  if (!liveState.pushTimer && sharedContentKey() === liveState.sharedKey) return;
  clearTimeout(liveState.pushTimer);
  liveState.pushTimer = setTimeout(liveShareFlush, LIVE_PUSH_DEBOUNCE_MS);
}

function liveSyncedRecency() {
  if (!liveState.lastSyncAt) return "";
  const ago = Math.round((Date.now() - liveState.lastSyncAt) / 1000);
  if (ago < 5) return "synced just now";
  if (ago < 60) return `synced ${ago}s ago`;
  return `synced ${Math.round(ago / 60)} min ago`;
}

function setLiveStatus(text, isError = false) {
  const status = document.getElementById("liveShareStatus");
  if (status) {
    document.getElementById("liveShareTs").textContent = text;
    status.classList.toggle("live-share-error", !!isError);
  }
  const pub = document.getElementById("publishStatus");
  if (pub && liveState.mode === "publish") {
    document.getElementById("publishTs").textContent = text;
    pub.classList.toggle("live-share-error", !!isError);
  }
  const view = document.getElementById("viewBannerTs");
  if (view && liveState.mode === "view") view.textContent = text;
}

function setLiveModeUi(mode) {
  // Hide the other live mode entirely while one is active, so the dialog
  // reads as "you're doing X" instead of "you could also do Y".
  document.getElementById("publishSection").hidden = mode === "live";
  document.getElementById("liveSection").hidden = mode === "publish";
  // Within each section, swap the start button for its active-state row.
  document.getElementById("publishStartRow").hidden = mode === "publish";
  document.getElementById("publishActiveRow").hidden = mode !== "publish";
  document.getElementById("liveShareStartRow").hidden = mode === "live";
  document.getElementById("liveShareActiveRow").hidden = mode !== "live";
  document.getElementById("viewBanner").hidden = mode !== "view";
  document.body.classList.toggle("is-viewing", mode === "view");
}

// Everything that counts as an edit. Looking at another month doesn't, so it
// isn't sent: it would cost a write and could undo someone's fresh edit.
function sharedContentKey() {
  const { year, month, s1Start, s1Break, s2Start, s2Break, ...rest } = currentSettings();
  return JSON.stringify([rest, [...editedSchedules].sort()]);
}

// Common start for all three modes. `ready` is false when joining something
// that already exists, which holds back every write until it has been read.
function beginSession(mode, id, ready, status) {
  clearInterval(liveState.pullTimer);
  clearTimeout(liveState.pushTimer);
  Object.assign(liveState, {
    mode, id, ready, keepView: false, lastServerTs: 0, lastSyncAt: 0, pushTimer: null,
    session: liveState.session + 1,
  });
  setLiveModeUi(mode);
  setLiveStatus(status);
  setLiveUrlParams({ [mode]: id });
  if (ready) liveSharePush();
  else liveSharePull();
  liveState.pullTimer = setInterval(liveSharePull, LIVE_POLL_MS);
}

function liveShareStart(id, { pushInitial }) {
  beginSession("live", id, pushInitial, "Connecting…");
}

// `resume` = the owner reopened their ?publish= link: load what viewers see
// first, so a blank page can't replace it.
function publishStart(writeId, { resume = false } = {}) {
  beginSession("publish", writeId, !resume, resume ? "Loading…" : "Publishing…");
}

function viewStart(readId) {
  beginSession("view", readId, false, "Loading…");
}

function liveShareStop() {
  if (liveState.pushTimer) liveSharePush();  // don't drop the last edit
  liveState.session += 1;
  clearInterval(liveState.pullTimer);
  clearTimeout(liveState.pushTimer);
  liveState.mode = "off";
  liveState.id = null;
  liveState.pullTimer = null;
  liveState.pushTimer = null;
  setLiveModeUi("off");
  setLiveUrlParams({});
}

// Replaces the current URL's live-mode query params with the given ones
// (others are stripped). Uses history.replaceState so navigation isn't
// affected; the URL is the user-visible record of which mode is active.
function setLiveUrlParams(params) {
  const u = new URL(location.href);
  for (const key of ["live", "publish", "view"]) u.searchParams.delete(key);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  history.replaceState(null, "", u.toString());
}

async function copyLiveLinkToClipboard(url, successMessage) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(url);
      setLiveStatus(successMessage);
      return;
    } catch { /* fall through to prompt */ }
  }
  window.prompt("Copy this link:", url);
}

function wireLiveShare() {
  liveState.workerUrl = liveShareWorkerUrl();
  if (!liveState.workerUrl) return;  // feature disabled when no Worker configured
  document.getElementById("liveShareBlock").hidden = false;

  document.getElementById("liveShareStartBtn").addEventListener("click", () => {
    liveShareStart(randomLiveId(), { pushInitial: true });
  });
  document.getElementById("publishStartBtn").addEventListener("click", () => {
    publishStart(randomLiveId());
  });
  document.getElementById("liveShareStopBtn").addEventListener("click", liveShareStop);
  document.getElementById("publishStopBtn").addEventListener("click", liveShareStop);

  document.getElementById("liveShareCopyBtn").addEventListener("click", () => {
    if (!liveState.id) return;
    const u = new URL(location.href);
    u.searchParams.set("live", liveState.id);
    for (const key of ["publish", "view"]) u.searchParams.delete(key);
    copyLiveLinkToClipboard(u.toString(), "Link copied");
  });
  document.getElementById("publishCopyBtn").addEventListener("click", async () => {
    if (!liveState.id) return;
    const readId = await deriveReadId(liveState.id);
    const u = new URL(location.href);
    u.searchParams.set("view", readId);
    for (const key of ["live", "publish"]) u.searchParams.delete(key);
    copyLiveLinkToClipboard(u.toString(), "Viewer link copied");
  });
  document.getElementById("viewForkBtn").addEventListener("click", () => {
    // Drop view mode but keep the pulled settings — the user now has a
    // local working copy of the publisher's latest version.
    liveShareStop();
  });

  // Send a pending edit as soon as the tab is hidden or closed.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && liveState.pushTimer) liveShareFlush();
  });

  // Pick up an incoming shared-session URL on load.
  const url = new URL(location.href);
  const liveId = url.searchParams.get("live");
  const publishId = url.searchParams.get("publish");
  const viewId = url.searchParams.get("view");
  const valid = (s) => s && /^[A-Za-z0-9_-]{16,40}$/.test(s);
  if (valid(liveId))         liveShareStart(liveId, { pushInitial: false });
  else if (valid(publishId)) publishStart(publishId, { resume: true });
  else if (valid(viewId))    viewStart(viewId);
  else if (liveId || publishId || viewId) setLiveUrlParams({});
}

// ============================================================================
// Deep-link query params:
//   ?m=YYYY-MM       — focus the calendar on that month.
//   ?d=YYYY-MM-DD    — focus on the month containing that day, then open
//                      the day editor for it.
// Parsed AFTER wireLiveShare and AFTER the first renderPreview so they
// stack cleanly on top of ?live=/?publish=/?view= and on top of any
// settings restored from a #cal= hash. Malformed values are silently
// ignored. After applying, both params are stripped from the address bar
// (other params are preserved).
// ============================================================================
function loadFromQueryIfPresent() {
  const url = new URL(location.href);
  const rawMonth = url.searchParams.get("m");
  const rawDay = url.searchParams.get("d");
  if (rawMonth == null && rawDay == null) return;

  // ?d= wins over ?m= when both are present — the day param already implies
  // a month and we want the day editor to open on the right date.
  let targetYear = null;
  let targetMonth = null;  // 0..11
  let openDayIso = null;

  if (rawDay != null) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rawDay);
    if (m) {
      const y = Number(m[1]);
      const mo = Number(m[2]);
      const d = Number(m[3]);
      if (y >= MIN_YEAR && y <= MAX_YEAR && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        // Reject impossible dates like 2026-02-30 by checking the round-trip.
        const probe = new Date(y, mo - 1, d);
        if (probe.getFullYear() === y && probe.getMonth() === mo - 1 && probe.getDate() === d) {
          targetYear = y;
          targetMonth = mo - 1;
          openDayIso = `${m[1]}-${m[2]}-${m[3]}`;
        }
      }
    }
  } else if (rawMonth != null) {
    const m = /^(\d{4})-(\d{2})$/.exec(rawMonth);
    if (m) {
      const y = Number(m[1]);
      const mo = Number(m[2]);
      if (y >= MIN_YEAR && y <= MAX_YEAR && mo >= 1 && mo <= 12) {
        targetYear = y;
        targetMonth = mo - 1;
      }
    }
  }

  if (targetYear != null) {
    const yearSelect = document.getElementById("year");
    const monthSelect = document.getElementById("month");
    let changed = false;
    if (yearSelect.value !== String(targetYear)) {
      yearSelect.value = String(targetYear);
      changed = true;
    }
    if (monthSelect.value !== String(targetMonth)) {
      monthSelect.value = String(targetMonth);
      changed = true;
    }
    if (changed) {
      showTeachingDates();
      renderPreview();
    }
    liveState.keepView = true;  // a later first pull must not move off this month
    if (openDayIso) openDayDialog(openDayIso);
  }

  // Strip ?m and ?d from the URL but keep everything else (?live, ?view, …).
  if (url.searchParams.has("m") || url.searchParams.has("d")) {
    url.searchParams.delete("m");
    url.searchParams.delete("d");
    const qs = url.searchParams.toString();
    history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + location.hash);
  }
}

// First-visit coach bubble — shown once per device (gated by localStorage),
// pointing at the canvas with "Tap any day to add a reminder". Dismissed on
// the first canvas click or after 6 s.
function showCoachBubble() {
  if (readStore("printcal-coached") === 1) return;
  if (document.body.classList.contains("is-viewing")) return;  // viewers can't edit
  if (document.body.classList.contains("drawer-open") || document.querySelector("dialog[open]")) return;

  const canvas = document.getElementById("preview");
  const bubble = document.getElementById("coachBubble");
  if (!canvas || !bubble) return;

  const rect = canvas.getBoundingClientRect();
  bubble.style.left = `${rect.left + rect.width / 2}px`;
  bubble.style.top = `${rect.top + rect.height * 0.32}px`;
  bubble.hidden = false;

  let dismissed = false;
  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    bubble.classList.add("coach-fade-out");
    setTimeout(() => {
      bubble.hidden = true;
      bubble.classList.remove("coach-fade-out");
    }, 260);
    writeStore("printcal-coached", 1);
    document.removeEventListener("pointerdown", dismiss);
    clearTimeout(autoTimer);
  };

  document.addEventListener("pointerdown", dismiss);
  const autoTimer = setTimeout(dismiss, 6000);
}

window.addEventListener("DOMContentLoaded", () => {
  // Bail out when the generator UI isn't present (e.g. the tests.html page
  // loads this script for its pure helpers and has no calendar canvas).
  // The canvas is the cheapest "is this the generator page?" sentinel.
  if (!document.getElementById("preview")) return;

  // Populate the Year dropdown and pick sensible defaults for both year/month.
  const yearSelect = document.getElementById("year");
  for (let y = MIN_YEAR; y <= MAX_YEAR; y++) {
    const opt = document.createElement("option");
    opt.value = String(y);
    opt.textContent = String(y);
    yearSelect.appendChild(opt);
  }
  yearSelect.value = String(MIN_YEAR);
  document.getElementById("month").value = String(new Date().getMonth());

  // Preview controls.
  document.getElementById("printBtn").addEventListener("click", printCalendar);
  wireCanvasInteractions(document.getElementById("preview"));
  document.getElementById("preview").addEventListener("keydown", handlePreviewKey);
  document.getElementById("dayDialog").addEventListener("keydown", handleDayDialogKey);
  document.getElementById("dayDialogClose").addEventListener("click", closeDayDialog);
  // Click on the backdrop (outside the dialog box) closes the dialog.
  document.getElementById("dayDialog").addEventListener("click", (event) => {
    if (event.target.id === "dayDialog") closeDayDialog();
  });

  // Save / Load / Share bottom-row dialogs. Save and Load are mirrored:
  // Save = outbound (browser + file), Load = inbound (browser + file).
  // Each uses the same backdrop-click-to-close pattern as the day editor.
  const saveDialog = document.getElementById("saveDialog");
  const loadDialog = document.getElementById("loadDialog");
  const shareDialog = document.getElementById("shareDialog");
  document.getElementById("openSaveBtn").addEventListener("click", () => {
    if (!saveDialog.open) saveDialog.showModal();
  });
  document.getElementById("saveDialogClose").addEventListener("click", () => saveDialog.close());
  saveDialog.addEventListener("click", (event) => {
    if (event.target === saveDialog) saveDialog.close();
  });
  document.getElementById("openLoadBtn").addEventListener("click", () => {
    if (!loadDialog.open) loadDialog.showModal();
  });
  document.getElementById("loadDialogClose").addEventListener("click", () => loadDialog.close());
  loadDialog.addEventListener("click", (event) => {
    if (event.target === loadDialog) loadDialog.close();
  });
  document.getElementById("openShareBtn").addEventListener("click", () => {
    if (!shareDialog.open) shareDialog.showModal();
  });
  document.getElementById("shareDialogClose").addEventListener("click", () => shareDialog.close());
  shareDialog.addEventListener("click", (event) => {
    if (event.target === shareDialog) shareDialog.close();
  });
  document.getElementById("prevMonthBtn").addEventListener("click", () => {
    if (swipeState.animating) return;
    swipeState.animating = true;
    animateMonthSlide(-1);
    setTimeout(() => { swipeState.animating = false; }, 320);
  });
  document.getElementById("nextMonthBtn").addEventListener("click", () => {
    if (swipeState.animating) return;
    swipeState.animating = true;
    animateMonthSlide(1);
    setTimeout(() => { swipeState.animating = false; }, 320);
  });

  // Long-press ‹/› to fast-cycle months — useful for jumping across
  // several months (or a year) without 12 individual taps. Holds beyond
  // 450 ms start firing stepMonth() at 130 ms intervals; the unanimated
  // path is intentional (the slide animation would queue and look
  // strobed). A short tap is unaffected because the long-press timer
  // hasn't fired yet by the time pointerup arrives.
  function wireLongPress(buttonId, direction) {
    const btn = document.getElementById(buttonId);
    let holdTimer = null;
    let cycleInterval = null;
    let cycled = false;
    // Letting go after a long press also fires a click; don't count it.
    btn.addEventListener("click", (event) => {
      if (cycled) event.stopImmediatePropagation();
      cycled = false;
    }, true);
    const stop = () => {
      clearTimeout(holdTimer); holdTimer = null;
      clearInterval(cycleInterval); cycleInterval = null;
    };
    btn.addEventListener("pointerdown", () => {
      cycled = false;
      holdTimer = setTimeout(() => {
        cycled = true;
        cycleInterval = setInterval(() => stepMonth(direction), 130);
      }, 450);
    });
    btn.addEventListener("pointerup", stop);
    btn.addEventListener("pointerleave", stop);
    btn.addEventListener("pointercancel", stop);
  }
  wireLongPress("prevMonthBtn", -1);
  wireLongPress("nextMonthBtn", 1);

  // Drawer (hamburger menu) controls.
  document.getElementById("menuBtn").addEventListener("click", toggleDrawer);
  document.getElementById("drawerCloseBtn").addEventListener("click", closeDrawer);
  document.getElementById("scrim").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && document.getElementById("drawer").classList.contains("open")) closeDrawer();
  });

  // Drawer accordion: one section open at a time. The native <details>
  // toggle event fires for both open and close; we only react to opens
  // and close every other section.
  const drawerSections = document.querySelectorAll(".drawer-section");
  for (const section of drawerSections) {
    section.addEventListener("toggle", () => {
      if (!section.open) return;
      for (const other of drawerSections) {
        if (other !== section && other.open) other.open = false;
      }
    });
  }

  // Saved-calendar and date-group controls. saveCalendar / loadCalendar /
  // deleteCalendar are wrapped to also close the parent dialog on success
  // so the user lands back on the calendar after the action they came for.
  document.getElementById("saveBtn").addEventListener("click", () => {
    if (saveCalendar()) document.getElementById("saveDialog").close();
  });
  document.getElementById("loadBtn").addEventListener("click", () => {
    loadCalendar();
    document.getElementById("loadDialog").close();
  });
  document.getElementById("deleteBtn").addEventListener("click", deleteCalendar);
  document.getElementById("saveGroupBtn").addEventListener("click", saveGroup);
  document.getElementById("addGroupBtn").addEventListener("click", addGroup);
  document.getElementById("deleteGroupBtn").addEventListener("click", deleteGroup);

  // Bottom-row file actions and their dialog-internal siblings:
  // - Download = PDF download (bottom row, direct)
  // - openLoadBtn = opens Load dialog (bottom row); Load dialog's importBtn
  //   then triggers the actual file picker via importFile.
  // - exportBtn = JSON download (inside Save dialog, "Save as file")
  // - shareLinkBtn = copy share link (inside Share dialog)
  document.getElementById("shareLinkBtn").addEventListener("click", copyShareLink);
  document.getElementById("downloadBtn").addEventListener("click", downloadCalendarPdf);
  document.getElementById("exportBtn").addEventListener("click", () => {
    exportCalendarFile();
    document.getElementById("saveDialog").close();
  });
  document.getElementById("importBtn").addEventListener("click", () => document.getElementById("importFile").click());
  document.getElementById("importFile").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (file) {
      importCalendarFile(file);
      const ld = document.getElementById("loadDialog");
      if (ld?.open) ld.close();
    }
    event.target.value = "";  // allow re-importing the same file
  });
  wireLiveShare();

  // Custom-date quick-add form.
  document.getElementById("recurAddBtn").addEventListener("click", addRecurringDate);
  document.getElementById("recurFreq").addEventListener("change", updateQuickAddVisibility);
  wirePalette("recurColourPalette");
  wirePalette("shadeColourPalette", "shadeColour", "shade");
  // Swatch previews track the intensity slider so users see what they'd
  // actually get on the calendar before picking a colour. `input` fires
  // continuously while dragging — repainting four swatches is cheap.
  document.getElementById("shadeIntensity").addEventListener("input", updateShadeSwatches);
  updateShadeSwatches();
  wirePalette("holidayColourPalette", "holidayColour", "colour");
  document.getElementById("recurEnd").addEventListener("change", updateQuickAddVisibility);
  updateQuickAddVisibility();

  // Teaching-week schedule panel + auto-fill on year change.
  document.getElementById("autoFillWeeksBtn").addEventListener("click", () => {
    editedSchedules.delete(document.getElementById("year").value);
    autoFillTeachingDates();
    renderPreview();
  });
  document.getElementById("teachingWeeks").addEventListener("change", updateTeachingPanel);
  // The preview can only show one page, so say what Print Year will print.
  document.getElementById("month").addEventListener("change", (event) => {
    if (event.target.value === "all") showToast("Print Year prints 12 pages, one for each month");
  });
  // A new year needs its own teaching dates. The render queued below runs a
  // frame later, so it always sees them.
  document.getElementById("year").addEventListener("change", showTeachingDates);
  for (const id of TEACHING_DATE_IDS) {
    document.getElementById(id).addEventListener("change", rememberTeachingDates);
  }
  document.getElementById("language").addEventListener("change", () => {
    applyLanguage();
    renderPreview();
  });

  // Re-render on any setting change.
  // Browsers fire both `input` and `change` for one pick, so renders are
  // merged into one per frame.
  let renderQueued = false;
  const queueRender = () => {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; renderPreview(); });
  };
  for (const id of RENDER_TRIGGER_IDS) {
    document.getElementById(id).addEventListener("input", queueRender);
    document.getElementById(id).addEventListener("change", queueRender);
  }

  refreshSavedList();
  refreshGroupList();
  autoFillTeachingDates();
  updateTeachingPanel();
  applyLanguage();
  // applySettings already calls renderPreview, so only render explicitly when
  // no shared payload was applied — avoids a visible flash of the defaults.
  if (!loadFromHashIfPresent()) renderPreview();
  // A share link pasted into an already-open tab only changes the hash.
  window.addEventListener("hashchange", loadFromHashIfPresent);

  // ?m=YYYY-MM and ?d=YYYY-MM-DD layer on top of the above so external
  // callers can deep-link straight to a month or day.
  loadFromQueryIfPresent();

  // Show the first-visit teaching bubble after the canvas has settled.
  setTimeout(showCoachBubble, 1500);
});
