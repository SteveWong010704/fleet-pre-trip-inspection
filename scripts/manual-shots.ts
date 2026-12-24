/**
 * Takes the user manual screenshots (public/manual/*.jpg) at 2x resolution, cropped to the part of
 * the screen each step talks about, with the buttons to press marked by numbered red boxes.
 *
 * Uses the Microsoft Edge (or Chrome) already installed on this computer, driven over the DevTools
 * protocol: nothing is downloaded. Run it against a LOCAL TEST server with demo data, never the
 * live system:
 *
 *   MANUAL_URL=http://localhost:3999 MANUAL_USER=steve MANUAL_PASSWORD=... \
 *   MANUAL_DRIVER_ID=9002 MANUAL_DRIVER_PIN=... npm run manual:shots
 *
 * Optional: MANUAL_ONLY=add_route,qr  to retake only some screenshots (MANUAL_ONLY=phone for the
 * driver's phone pictures; that run submits one real inspection on the test server).
 *
 * With --pdf (npm run manual:pdf) it instead saves the manuals as PDF into docs/manuals/, exactly as
 * the User Manual tab prints them.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const BASE = (process.env.MANUAL_URL || 'http://localhost:3999').replace(/\/+$/, '');
const USER = process.env.MANUAL_USER || '';
const PASSWORD = process.env.MANUAL_PASSWORD || '';
const DRIVER_ID = process.env.MANUAL_DRIVER_ID || '';
const DRIVER_PIN = process.env.MANUAL_DRIVER_PIN || '';
const ONLY = (process.env.MANUAL_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const OUT = path.join(process.cwd(), 'public', 'manual');
const PORT = 9333;
const PDF_MODE = process.argv.includes('--pdf');
const PDF_OUT = path.join(process.cwd(), 'docs', 'manuals');

if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE) && process.env.MANUAL_ALLOW_REMOTE !== 'yes') {
  console.error(`Refusing to run against ${BASE}: use a local test server (set MANUAL_ALLOW_REMOTE=yes to override).`);
  process.exit(1);
}
if (!USER || !PASSWORD) {
  console.error('Set MANUAL_USER and MANUAL_PASSWORD (a staff account of the local test server).');
  process.exit(1);
}

function findBrowser(): string {
  const candidates = [
    process.env.MANUAL_BROWSER || '',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  const found = candidates.find((c) => c && fs.existsSync(c));
  if (!found) throw new Error('No Edge or Chrome found. Set MANUAL_BROWSER to its path.');
  return found;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Minimal DevTools protocol client over the WebSocket built into Node */
class Cdp {
  private id = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  constructor(private ws: WebSocket) {
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      const p = msg.id && this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
    });
  }
  static async connect(url: string) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
    return new Cdp(ws);
  }
  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async eval<T = any>(expression: string): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  close() { this.ws.close(); }
}

/** Helpers available in the page as H.* */
const HELPERS = String.raw`
window.H = {
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  norm: (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase(),
  vis(el) { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; },
  /** Smallest visible element whose text is exactly (or else starts with / contains) the text */
  find(text, within) {
    const t = H.norm(text);
    const root = within || document.body;
    const els = [...root.querySelectorAll('*')].filter((e) => !e.closest('#__marks') && H.vis(e));
    const own = (e) => H.norm(e.innerText || e.value || e.placeholder || '');
    const title = (e) => H.norm(e.getAttribute && e.getAttribute('title'));
    const area = (e) => { const r = e.getBoundingClientRect(); return r.width * r.height; };
    for (const test of [(s) => s === t, (s) => s.startsWith(t), (s) => s.includes(t)]) {
      const hits = els.filter((e) => test(own(e)) || (e.placeholder && test(H.norm(e.placeholder))) || (title(e) && test(title(e))));
      if (hits.length) return hits.sort((a, b) => area(a) - area(b))[0];
    }
    return null;
  },
  get(text, within) { const e = H.find(text, within); if (!e) throw new Error('Not found on screen: ' + text); return e; },
  clickable(e) { return e.closest('button,a,label,summary,[role=button],select,input') || e; },
  async click(text, within) { const e = H.clickable(H.get(text, within)); e.scrollIntoView({ block: 'center' }); e.click(); await H.sleep(600); return e; },
  async wait(text, ms = 10000) { const end = Date.now() + ms; while (Date.now() < end) { if (H.find(text)) return H.find(text); await H.sleep(200); } throw new Error('Timed out waiting for: ' + text); },
  setValue(el, value) {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  },
  /** The form control that belongs to a label text */
  field(labelText) {
    const label = H.get(labelText);
    if (label.htmlFor) return document.getElementById(label.htmlFor);
    let p = label;
    for (let i = 0; i < 4 && p; i++, p = p.parentElement) {
      const c = p.querySelector('input,select,textarea');
      if (c && c !== label) return c;
    }
    throw new Error('No field for label: ' + labelText);
  },
  /** Closest ancestor that looks like a card or dialog */
  card(el, minWidth = 0) {
    let p = typeof el === 'string' ? H.get(el) : el;
    while (p && p !== document.body) {
      const c = String(p.className || '');
      if (/rounded-(2xl|3xl|xl)/.test(c) && /border|shadow/.test(c) && p.getBoundingClientRect().width >= minWidth) return p;
      p = p.parentElement;
    }
    return document.body;
  },
  up(el, n) { let p = typeof el === 'string' ? H.get(el) : el; for (let i = 0; i < n && p.parentElement; i++) p = p.parentElement; return p; },
  rect(el) { const r = (typeof el === 'string' ? H.get(el) : el).getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; },
  union(list, pad = 12) {
    const rs = list.map((e) => H.rect(e));
    const x = Math.min(...rs.map((r) => r.x)) - pad, y = Math.min(...rs.map((r) => r.y)) - pad;
    const x2 = Math.max(...rs.map((r) => r.x + r.w)) + pad, y2 = Math.max(...rs.map((r) => r.y + r.h)) + pad;
    return { x: Math.max(0, x), y: Math.max(0, y), w: x2 - Math.max(0, x), h: y2 - Math.max(0, y) };
  },
  /** The card holding the first anchor, full width, from its top down to the lowest anchor */
  section(anchors, minWidth = 900, pad = 56) {
    const els = anchors.map((a) => (typeof a === 'string' ? H.get(a) : a));
    const card = H.card(els[0], minWidth);
    const c = H.rect(card);
    const top = Math.min(c.y, ...els.map((e) => H.rect(e).y - 24));
    const bottom = Math.max(...els.map((e) => { const r = H.rect(e); return r.y + r.h; })) + pad;
    return { x: c.x, y: top, w: c.w, h: Math.min(Math.max(c.y + c.h, bottom - pad + 8), bottom) - top };
  },
  /** Numbered red box around an element */
  mark(target, n, within) {
    let el = typeof target === 'string' ? H.clickable(H.get(target, within)) : target;
    if (el.tagName === 'LABEL' || (!el.closest('button,a,select,input,summary,[role=button]') && /^(label|span|div|p|h\d)$/i.test(el.tagName))) {
      // A field name: box the name together with its input
      let p = el.parentElement;
      for (let i = 0; i < 3 && p; i++, p = p.parentElement) {
        if (p.querySelector('input,select,textarea') && p.getBoundingClientRect().height < 220) { el = p; break; }
      }
    }
    let layer = document.getElementById('__marks');
    if (!layer) { layer = document.createElement('div'); layer.id = '__marks'; layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none'; document.body.appendChild(layer); }
    const r = H.rect(el);
    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;border:3px solid #e11d48;border-radius:10px;box-shadow:0 0 0 3px rgba(225,29,72,.18)';
    Object.assign(box.style, { left: r.x - 5 + 'px', top: r.y - 5 + 'px', width: r.w + 4 + 'px', height: r.h + 4 + 'px' });
    layer.appendChild(box);
    if (n) {
      const b = document.createElement('div');
      b.textContent = String(n);
      b.style.cssText = 'position:absolute;width:22px;height:22px;border-radius:11px;background:#e11d48;color:#fff;font:700 12px/22px Arial,sans-serif;text-align:center';
      Object.assign(b.style, { left: r.x - 16 + 'px', top: r.y - 16 + 'px' });
      layer.appendChild(b);
    }
  },
  /** Replaces people's names and phone numbers on screen with demo values (the repository is public) */
  anonymise() {
    const map = window.__names || [];
    const fix = (t) => {
      let out = t;
      for (const [real, demo] of map) if (real && out.includes(real)) out = out.split(real).join(demo);
      return out.replace(/\+?60\s?1\d[-\s]?\d{3,4}[-\s]?\d{3,4}/g, '+60 12-000 0000');
    };
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) { const v = fix(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; }
    document.querySelectorAll('input,textarea').forEach((i) => { const v = fix(i.value); if (v !== i.value) i.value = v; });
  },
  /** For people who never used the app: darkens the rest of the screen, boxes the one thing to
   *  press and points a big arrow at it */
  focus(target, n, within) {
    const el = typeof target === 'string' ? H.clickable(H.get(target, within)) : target;
    H.mark(el, n);
    const layer = document.getElementById('__marks');
    const r = H.rect(el);
    const dim = document.createElement('div');
    dim.style.cssText = 'position:absolute;border-radius:12px;box-shadow:0 0 0 4000px rgba(15,23,42,.55)';
    Object.assign(dim.style, { left: r.x - 6 + 'px', top: r.y - 6 + 'px', width: r.w + 12 + 'px', height: r.h + 12 + 'px' });
    layer.insertBefore(dim, layer.firstChild);
    // Arrow above the target pointing down, or below it pointing up when there is no room above
    const up = r.y - scrollY < 110;
    const a = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    a.setAttribute('viewBox', '0 0 60 80');
    a.setAttribute('width', '54'); a.setAttribute('height', '72');
    a.innerHTML = '<path d="M30 76 L4 44 H20 V4 H40 V44 H56 Z" fill="#e11d48" stroke="#fff" stroke-width="4" stroke-linejoin="round"/>';
    const ax = r.x + Math.min(r.w - 40, Math.max(r.w * 0.7, 20)) - 27;
    a.style.cssText = 'position:absolute;filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))' + (up ? ';transform:rotate(180deg)' : '');
    Object.assign(a.style, { left: ax + 'px', top: (up ? r.y + r.h + 8 : r.y - 82) + 'px' });
    layer.appendChild(a);
  },
  clearMarks() { document.getElementById('__marks')?.remove(); },
};
true;
`;

interface Shot {
  key: string;
  /** admin = desktop Admin Portal (signed in), login = admin sign-in page, phone = driver app */
  view: 'admin' | 'login' | 'phone';
  /** Tab button to open first */
  tab?: string;
  /** Page script (async, may use H.*) run before marking */
  prepare?: string;
  /** Fill every card with sample photos and pass it, up to the declaration screen */
  photos?: boolean;
  /** Page expression: the element marks are searched in (default: whole page) */
  scope?: string;
  /** Texts to mark, in step order (numbered) */
  marks?: string[];
  /** Page expression returning the area to keep {x,y,w,h}; default: whole page section */
  clip: string;
}

const SHOTS: Shot[] = [
  // Getting started
  { key: 'sign_in', view: 'login', prepare: `H.setValue(H.field('Admin Username'), 'your.name');`, marks: ['Admin Username', 'Sign In to Admin Portal'], clip: `H.section(['Admin Portal Access', 'Sign In to Admin Portal'], 300, 40)` },
  { key: 'tabs', view: 'admin', tab: 'Executive Analytics', marks: ['User Manual'], clip: `H.union([H.up(H.clickable(H.get('Executive Analytics')), 1)], 10)` },

  // Daily work
  { key: 'missing', view: 'admin', tab: 'Inspection Audit & Export', prepare: `await H.click('Drivers Missing Inspection Audit'); await H.wait('Uninspected Drivers Only');`,
    marks: ['Today', 'Uninspected Drivers Only', 'Extract Excel (.xlsx)'], clip: `H.section(['Uninspected Drivers Only', 'Extract Excel (.xlsx)', 'Today'])` },
  { key: 'release', view: 'admin', tab: 'Vehicles Catalog', prepare: `const s=[...document.querySelectorAll('select')].find(x=>[...x.options].some(o=>/release to pending/i.test(o.text))); if(!s) throw new Error('No grounded truck in the demo data'); s.scrollIntoView({block:'center'}); window.__row=s.closest('tr');`,
    marks: [], clip: `(()=>{const r=window.__row; H.mark(r.querySelector('select'),1); const t=r.closest('table'); return H.union([t.querySelector('thead'), r],8);})()` },
  { key: 'history', view: 'admin', tab: 'Inspection Audit & Export', prepare: `await H.sleep(2000); const b = document.querySelector('[title="View Full Inspection Audit"]'); if (!b) throw new Error('no inspections'); b.scrollIntoView({ block: 'center', inline: 'end' });`,
    marks: ['View Full Inspection Audit'], clip: `(()=>{const b=document.querySelector('[title="View Full Inspection Audit"]'); const t=b.closest('table'); const rows=[...t.querySelectorAll('tbody tr')].slice(0,4); return H.union([t.querySelector('thead'), ...rows],8);})()` },
  { key: 'qa', view: 'admin', tab: 'Driver QA & Patterns', prepare: `await H.wait('Only Drivers with Mistakes');`,
    marks: ['30 Days', 'Only Drivers with Mistakes'], clip: `H.section(['Only Drivers with Mistakes', '30 Days', 'Export Excel'])` },
  { key: 'export', view: 'admin', tab: 'Inspection Audit & Export', prepare: `await H.wait('From Date');`,
    marks: ['From Date', 'Export Excel (.xlsx)'], clip: `H.section(['From Date', 'Export Excel (.xlsx)', 'Branch / Depot'])` },

  // Fleet
  { key: 'add_truck', view: 'admin', tab: 'Vehicles Catalog', prepare: `await H.click('Add Vehicle'); await H.wait('Vehicle License Plate'); H.setValue(H.field('Vehicle License Plate'),'XAA1001');`,
    marks: ['Vehicle License Plate', 'Depot Branch Code', 'Assigned Route / Delivery Area', 'Vehicle Category'], clip: `H.union([H.card(H.get('Vehicle License Plate'), 500)], 6)` },
  { key: 'edit_truck', view: 'admin', tab: 'Vehicles Catalog', prepare: `const b=document.querySelector('[title="Edit Vehicle Details"]'); if(!b) throw new Error('no edit button'); b.scrollIntoView({block:'center'}); window.__row=b.closest('tr');`,
    clip: `(()=>{const r=window.__row; H.mark(r.querySelector('[title="Edit Vehicle Details"]'),1); return H.union([r.closest('table').querySelector('thead'), r],8);})()` },
  { key: 'add_route', view: 'admin', tab: 'Manage Route, Depo, Region', prepare: `await H.click('Routes ('); await H.click('Add Route'); await H.wait('Route Code');`,
    marks: ['Route Code', 'Home Depot', 'Assigned Fleet Vehicle', 'Route Active'], clip: `H.union([H.card(H.get('Route Code'), 400)], 6)` },
  { key: 'add_depot', view: 'admin', tab: 'Manage Route, Depo, Region', prepare: `await H.click('Depots ('); await H.click('Add Depot'); await H.wait('Create New Depot');`, scope: `H.card('Create New Depot', 200)`,
    marks: ['Depot Code', 'Assigned Region', 'Count in Executive Dashboard & email reports'], clip: `H.union([H.card('Create New Depot', 200)], 6)` },
  { key: 'depot_reports', view: 'admin', tab: 'Manage Route, Depo, Region', prepare: `await H.click('Depots ('); await H.click('Add Depot'); await H.wait('Count from');`,
    marks: ['Count in Executive Dashboard & email reports', 'Count from'], clip: `H.union([H.up(H.get('Count in Executive Dashboard & email reports'),3), H.up(H.get('Count from'),2)], 16)` },
  { key: 'operation_hours', view: 'admin', tab: 'Manage Route, Depo, Region', prepare: `await H.click('Depots ('); await H.sleep(500); const b=[...document.querySelectorAll('tbody [title="Change the operation hours"]')]; (b.find(x=>/Exceptions/.test(x.innerText))||b[0]).click(); await H.wait('Exceptions by date');`,
    clip: `(()=>{const f=(l)=>[...document.querySelectorAll('form input[aria-label$="peration starts"]')].filter(x=>l.test(x.getAttribute('aria-label'))); const own=(a)=>a.find(x=>/bg-blue/.test(x.className))||a[0]; H.mark(f(/^Operation/)[0].parentElement,1); H.mark(own(f(/^Fri,/)),2); H.mark(own(f(/[0-9]/)),3); H.mark(H.clickable(H.get('Save')),4); return H.union([H.card(H.get('Exceptions by date'), 500)], 6);})()` },
  { key: 'qr', view: 'admin', tab: 'QR Label Generator', prepare: `await H.wait('Print Current Tab');`,
    marks: ['Select All Filtered', '4cm Gap (Lamination Safe)', 'Print Current Tab'], clip: `H.section(['Select All Filtered', '4cm Gap (Lamination Safe)', 'Print Current Tab'])` },
  { key: 'bulk', view: 'admin', tab: 'Bulk Upload & Auto-QR', prepare: `await H.wait('Template (.CSV)');`,
    marks: ['Template (.CSV)', 'Select Local .CSV File', 'Upload & Auto-Generate QR Codes'], clip: `H.union([H.card('Template (.CSV)', 300), H.card('Select Local .CSV File', 300)], 8)` },

  // Drivers
  { key: 'add_driver', view: 'admin', tab: 'Drivers & Accounts', prepare: `await H.click('Add New Driver'); await H.wait('Full Legal Name');`,
    marks: ['Full Legal Name', 'Driver Login ID', 'Designation / Role', 'Create Driver Profile'], clip: `H.union([H.card(H.get('Full Legal Name'), 500)], 6)` },
  { key: 'driver_row', view: 'admin', tab: 'Drivers & Accounts', prepare: `const b=document.querySelector('[title="Edit Driver Details"]'); if(!b) throw new Error('no driver'); b.scrollIntoView({block:'center'}); window.__row=b.closest('tr');`,
    clip: `(()=>{const r=window.__row; const lock=r.querySelector('[title*="Unlock"]'); if(lock) H.mark(lock,1); H.mark(r.querySelector('[title="Edit Driver Details"]'), lock?2:1); return H.union([r.closest('table').querySelector('thead'), r],8);})()` },
  { key: 'driver_status', view: 'admin', tab: 'Drivers & Accounts', prepare: `document.querySelector('[title="Edit Driver Details"]').click(); await H.wait('Account Status');`,
    marks: ['Account Status'], clip: `H.union([H.up(H.get('Account Status'),2)], 40)` },
  { key: 'fix_data', view: 'admin', tab: 'Drivers & Accounts', prepare: `await H.click('Check & Fix Data'); await H.sleep(1500);`,
    marks: [], clip: `(()=>{const t=H.find('Set all of them to:'); if(t) H.mark(H.up(t,1),1); const a=[...document.querySelectorAll('button')].find(b=>H.vis(b)&&/^apply fixes/i.test(H.norm(b.innerText))); if(a) H.mark(a,t?2:1); return H.union([H.card(a||H.get('Close'), 500)],6);})()` },

  // Checklist
  { key: 'checklist', view: 'admin', tab: 'Checklist Manager', prepare: `await H.wait('Save draft');`,
    marks: ['Edit', 'Save draft', 'Preview on phone'], clip: `(()=>{const e=H.clickable(H.get('Edit')); return H.union([H.get('Save draft'), H.get('Preview on phone'), H.card(e, 300)], 16);})()` },
  { key: 'branch', view: 'admin', tab: 'Checklist Manager', prepare: `await H.click('Edit'); await H.wait('Branch exceptions');`,
    marks: ['Branch exceptions'], clip: `H.union([H.card(H.get('Branch exceptions'))], 6)` },
  { key: 'publish', view: 'admin', tab: 'Checklist Manager', prepare: `await H.wait('Publish to drivers');`,
    marks: ['Publish to drivers'], clip: `H.union([H.get('Publish to drivers'), H.get('Preview on phone'), H.get('Save draft')], 40)` },
  { key: 'versions', view: 'admin', tab: 'Checklist Manager', prepare: `await H.click('Versions'); await H.wait('Restore to draft');`,
    marks: ['Restore to draft'], clip: `H.union([H.card(H.get('Restore to draft'), 500)], 6)` },

  // Email
  { key: 'email_report', view: 'admin', tab: 'Email Reports', prepare: `await H.wait('Add a report'); const h=[...document.querySelectorAll('button')].find(b=>/daily missing/i.test(b.innerText)); if(h) { h.click(); await H.sleep(800); }`,
    marks: ['Template (the layout)', 'Which dates', 'Time (Malaysia)', 'Who receives it'], clip: `H.section(['Template (the layout)', 'Which dates', 'Who receives it'], 700)` },
  { key: 'holidays', view: 'admin', tab: 'Email Reports', prepare: `await H.click('Settings'); await H.wait('Public holidays');`,
    marks: ['Working days', 'Public holidays'], clip: `H.union([H.card(H.get('Public holidays'), 400)], 6)` },
  { key: 'email_builder', view: 'admin', tab: 'Email Reports', prepare: `await H.click('Templates'); await H.click('Make a copy'); await H.wait('Save template');`,
    marks: ['Save template'], clip: `(()=>{const r=H.union([H.get('Blocks'), H.clickable(H.get('Save template'))], 16); r.h=Math.min(760, innerHeight-r.y); return r;})()` },

  // Staff
  { key: 'staff_form', view: 'admin', tab: 'User Management & RBAC', prepare: `await H.click('Add Staff User'); await H.wait('Generate Strong');`,
    marks: ['Generate Strong', 'Email daily reports', 'Assigned Depot', 'Provision User'], clip: `H.union([H.card(H.get('Generate Strong'), 500)], 6)` },
  { key: 'matrix', view: 'admin', tab: 'User Management & RBAC', prepare: `await H.click('Roles & Permission Matrix'); await H.wait('Save Matrix');`,
    marks: ['Add Position', 'Save Matrix'], clip: `(()=>{const t=document.querySelector('table'); const rows=[...t.querySelectorAll('tr')].slice(0,7); return H.union([H.get('Save Matrix'), H.get('Add Position'), ...rows], 12);})()` },

  // System
  { key: 'backup', view: 'admin', tab: 'Daily Backup', prepare: `await H.wait('Run Backup Now');`,
    marks: ['Select Backup ZIP File', 'Download Full ZIP'], clip: `H.union([H.card(H.get('Select Backup ZIP File'), 400), H.clickable(H.get('Download Full ZIP'))], 12)` },
  { key: 'logs', view: 'admin', tab: 'Security Audit Logs', prepare: `await H.wait('Severity Level');`,
    marks: ['Severity Level', 'Export CSV'], clip: `H.section(['Severity Level', 'Export CSV'], 600)` },
];

const SAMPLE_PHOTO = path.join(process.cwd(), 'public', 'sample-photos', 'front_left_tyre.jpg');

/** Puts a sample photo in every photo slot and passes each card until the declaration screen */
async function fillCards(page: Cdp) {
  // The camera button opens one shared file input: answer it with the sample photo instead
  await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
  for (let card = 0; card < 20; card++) {
    if (await page.eval(`!!H.find('Submit Inspection & Issue Road Pass')`)) return;
    const slots = await page.eval<number>(`[...document.querySelectorAll('button')].filter((b) => H.vis(b) && /capture|take meter photo/i.test(b.innerText)).length`);
    for (let i = 0; i < slots; i++) {
      await page.eval(`(() => { const b = [...document.querySelectorAll('button')].filter((b) => H.vis(b) && /capture|take meter photo/i.test(b.innerText))[${i}]; b && b.click(); return true; })()`);
      await sleep(400);
      await page.eval(`(async () => { for (let i = 0; i < 10; i++) { const y = [...document.querySelectorAll('button')].find((b) => H.vis(b) && /engine started/i.test(b.innerText)); if (y) { y.click(); break; } await H.sleep(200); } return true; })()`);
      await sleep(300);
      const { root } = await page.send('DOM.getDocument', { depth: -1 });
      const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
      if (nodeId) await page.send('DOM.setFileInputFiles', { nodeId, files: [SAMPLE_PHOTO] }).catch(() => undefined);
      await sleep(2500);
    }
    await page.eval(`(async () => {
      const p = H.find('Normal (Pass)'); if (p) H.clickable(p).click();
      await H.sleep(300);
      const next = [...document.querySelectorAll('button')].find((b) => H.vis(b) && /^(next \\(card|complete all)/i.test(H.norm(b.innerText)));
      if (next) next.click();
      await H.sleep(1200);
      return true; })()`);
  }
  throw new Error('Could not reach the declaration screen');
}

const PHONE_SHOTS = ['m_login', 'm_vehicle', 'm_capture', 'm_photo', 'm_pass', 'm_next', 'm_defect', 'm_defect_part', 'm_defect_tag', 'm_engine', 'm_meter', 'm_odometer', 'm_declare', 'm_done'];

/**
 * The driver manual: one driver goes through a whole inspection on a phone and every screen is
 * photographed with the one thing to press boxed, pointed at, and the rest darkened.
 * The last step really submits an inspection (local test server only).
 */
async function phoneJourney(page: Cdp, snapTo: (key: string, focusJs: string, clipJs?: string) => Promise<void>) {
  const capture = async (index = 0) => {
    await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
    await page.eval(`(() => { const b = [...document.querySelectorAll('button')].filter((b) => H.vis(b) && /capture|take meter photo/i.test(b.innerText))[${index}]; b && b.click(); return true; })()`);
    await sleep(500);
    await page.eval(`(async () => { for (let i = 0; i < 10; i++) { const y = [...document.querySelectorAll('button')].find((b) => H.vis(b) && /engine started/i.test(b.innerText)); if (y) { y.click(); break; } await H.sleep(200); } return true; })()`);
    await sleep(300);
    const { root } = await page.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
    if (nodeId) await page.send('DOM.setFileInputFiles', { nodeId, files: [SAMPLE_PHOTO] }).catch(() => undefined);
    await sleep(2500);
  };
  const captureButtons = `[...document.querySelectorAll('button')].filter((b) => H.vis(b) && /capture|take meter photo/i.test(b.innerText))`;
  const nextButton = `[...document.querySelectorAll('button')].find((b) => H.vis(b) && /^(next \\(card|complete all)/i.test(H.norm(b.innerText)))`;

  // 1. Sign in
  await page.eval(`(async () => { await H.wait('Sign In & Continue Inspection'); H.setValue(H.field('Driver / Employee ID'), window.__driverId); H.setValue(document.querySelector('input[type=password]'), '••••'); return true; })()`);
  await snapTo('m_login', `H.mark(H.field('Driver / Employee ID'), 1); H.mark(document.querySelector('input[type=password]'), 2); H.focus('Sign In & Continue Inspection', 3);`);
  await page.eval(`(async () => { await window.__driverLogin(); await H.wait('Next'); return true; })()`);

  // 2. The truck
  await snapTo('m_vehicle', `H.mark(H.up(H.get('Vehicle plate'), 1)); H.focus('Next', 0);`);
  await page.eval(`(async () => { await H.click('Next'); await H.wait('Normal (Pass)'); return true; })()`);

  // 3. First card: take the photo
  await snapTo('m_capture', `const b = ${captureButtons}[0]; b.scrollIntoView({ block: 'center' }); H.focus(b, 0);`);
  await capture(0);
  await snapTo('m_photo', `const img = [...document.querySelectorAll('img')].filter((i) => H.vis(i) && i.getBoundingClientRect().width > 60 && /^data:|^blob:/.test(i.src)).pop(); if (!img) throw new Error('no photo shown'); img.scrollIntoView({ block: 'center' }); H.mark(img);`);
  for (let i = 0, n = await page.eval<number>(`${captureButtons}.length`); i < n; i++) await capture(0);

  // 4. A defect, shown and then taken back
  await snapTo('m_defect', `const b = H.clickable(H.get('Defect (Fail)')); b.scrollIntoView({ block: 'center' }); H.focus(b, 0);`);
  await page.eval(`(async () => { H.clickable(H.get('Defect (Fail)')).click(); await H.sleep(600); return true; })()`);
  await snapTo('m_defect_part', `const t = H.get('Choose which photo slot / part failed'); t.scrollIntoView({ block: 'start' }); scrollBy(0, -60); const chip = [...H.up(t, 2).querySelectorAll('button')].find((b) => H.vis(b)); if (!chip) throw new Error('no part'); H.focus(chip, 0);`);
  await page.eval(`(async () => { const t = H.get('Choose which photo slot / part failed'); const chip = [...H.up(t, 2).querySelectorAll('button')].find((b) => H.vis(b)); chip.click(); await H.sleep(600); return true; })()`);
  await snapTo('m_defect_tag', `const t = H.get('Tap any defect reason'); t.scrollIntoView({ block: 'start' }); scrollBy(0, -260); const tag = [...document.querySelectorAll('button')].find((x) => H.vis(x) && /overflow-y-auto/.test(x.parentElement.className) && x.getBoundingClientRect().top > t.getBoundingClientRect().bottom); if (!tag) throw new Error('no tag'); H.focus(tag, 0);`);
  await page.eval(`(async () => { H.clickable(H.get('Normal (Pass)')).click(); await H.sleep(600); return true; })()`);

  // 5. Pass and go to the next card
  await snapTo('m_pass', `const b = H.clickable(H.get('Normal (Pass)')); b.scrollIntoView({ block: 'center' }); H.focus(b, 0);`);
  await snapTo('m_next', `const b = ${nextButton}; if (!b) throw new Error('no next button'); b.scrollIntoView({ block: 'center' }); H.focus(b, 0);`);

  // 6. The other cards; the engine card is photographed on the way
  for (let card = 0; card < 25; card++) {
    if (await page.eval(`!!H.find('Submit Inspection & Issue Road Pass')`)) break;
    await page.eval(`(async () => { const b = ${nextButton}; b && b.click(); await H.sleep(1200); return true; })()`);
    if (await page.eval(`!!H.find('Submit Inspection & Issue Road Pass')`)) break;
    const isKey = await page.eval<boolean>(`!!H.find('Start Engine & Take Meter Photo')`);
    if (isKey) {
      await snapTo('m_meter', `const b = H.clickable(H.get('Start Engine & Take Meter Photo')); b.scrollIntoView({ block: 'center' }); H.focus(b, 0);`);
      await page.eval(`(async () => { H.clickable(H.get('Start Engine & Take Meter Photo')).click(); await H.sleep(700); return true; })()`);
      await snapTo('m_engine', `const y = [...document.querySelectorAll('button')].find((b) => H.vis(b) && /engine started/i.test(b.innerText)); if (!y) throw new Error('no engine prompt'); H.focus(y, 0);`);
      await page.eval(`(async () => { const y = [...document.querySelectorAll('button')].find((b) => H.vis(b) && /engine started/i.test(b.innerText)); y && y.click(); await H.sleep(300); return true; })()`);
      const { root } = await page.send('DOM.getDocument', { depth: -1 });
      const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
      if (nodeId) await page.send('DOM.setFileInputFiles', { nodeId, files: [SAMPLE_PHOTO] }).catch(() => undefined);
      await sleep(2500);
    }
    for (let i = 0, n = await page.eval<number>(`${captureButtons}.length`); i < n; i++) await capture(0);
    await page.eval(`(async () => { const p = H.find('Normal (Pass)'); if (p) H.clickable(p).click(); await H.sleep(300); document.querySelectorAll('input[type=checkbox]').forEach((c) => { if (!c.checked && H.vis(c) && c.closest('label')) c.click(); }); await H.sleep(300); return true; })()`);
  }
  if (!(await page.eval(`!!H.find('Submit Inspection & Issue Road Pass')`))) throw new Error('Could not reach the declaration screen');

  // 7. Odometer, fuel, declaration, submit
  await snapTo('m_odometer', `const o = H.field('Current Odometer Reading (KM)'); o.scrollIntoView({ block: 'center' }); scrollBy(0, 60); H.mark(o, 1); const f = document.querySelector('input[type=range]'); if (f) H.mark(f, 2);`);
  await snapTo('m_declare', `const c = [...document.querySelectorAll('input[type=checkbox]')].filter((x) => H.vis(x)).pop(); const s = H.clickable(H.get('Submit Inspection & Issue Road Pass')); s.scrollIntoView({ block: 'end' }); scrollBy(0, 40); if (c) H.mark(H.up(c, 1), 1); H.focus(s, 2);`);
  await page.eval(`(async () => { const c = [...document.querySelectorAll('input[type=checkbox]')].filter((x) => H.vis(x)).pop(); if (c && !c.checked) c.click(); await H.sleep(300); H.clickable(H.get('Submit Inspection & Issue Road Pass')).click(); await H.wait('Done & Exit Now', 20000); await H.sleep(800); return true; })()`);
  await snapTo('m_done', `const b = H.clickable(H.get('Done & Exit Now')); window.scrollTo(0, 0); H.focus(b, 0);`);
}

async function api(pathname: string, init: RequestInit = {}, token = '') {
  const res = await fetch(`${BASE}${pathname}`, { ...init, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers || {}) } });
  return res.json();
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const login = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ username: USER, password: PASSWORD }) });
  if (!login.success) throw new Error(`Admin login failed: ${login.message || login.error}`);
  const vehicles = await api('/api/vehicles', {}, login.token);
  const list = (vehicles.vehicles || vehicles || []) as any[];
  // Names of drivers and staff, replaced by demo names in every screenshot
  const people = [
    ...(((await api('/api/drivers', {}, login.token)).drivers || []) as any[]).map((d) => String(d.name || '')),
    ...(((await api('/api/rbac/users', {}, login.token)).users || []) as any[]).map((u) => String(u.name || '')),
  ].filter((n) => n.trim().length > 3);
  const names = [...new Set(people)].sort((a, b) => b.length - a.length).map((n, i) => [n, n === n.toUpperCase() ? `DEMO DRIVER ${i + 1}` : `Demo User ${i + 1}`]);
  let truck: any = list.find((v) => v.vehicleNo === process.env.MANUAL_PLATE);
  for (const v of list) {
    if (truck) break;
    const check = await api(`/api/vehicles/daily-check/${encodeURIComponent(v.vehicleNo)}`, {}, login.token);
    if (v.qrToken && !check.hasInspectedToday) truck = v;
  }
  if (!truck) console.log('  (every truck was inspected today: the phone screenshots will fail; set MANUAL_PLATE)');
  truck = truck || list[0];

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-shots-'));
  const browser = spawn(findBrowser(), [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', '--window-size=1440,1000',
  ], { stdio: 'ignore' });
  let page: Cdp | null = null;
  const failed: string[] = [];
  try {
    let target: any;
    for (let i = 0; i < 50 && !target; i++) {
      await sleep(200);
      target = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json()).then((l: any[]) => l.find((t) => t.type === 'page')).catch(() => undefined);
    }
    if (!target) throw new Error('The browser did not start');
    page = await Cdp.connect(target.webSocketDebuggerUrl);
    await page.send('Page.enable');
    await page.send('Browser.grantPermissions', { permissions: ['geolocation'] }).catch(() => undefined);
    await page.send('Emulation.setGeolocationOverride', { latitude: 3.0738, longitude: 101.7266, accuracy: 20 });
    await page.send('Runtime.enable');

    const open = async (url: string, phone: boolean) => {
      await page!.send('Emulation.setDeviceMetricsOverride', phone
        ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }
        : { width: 1200, height: 1600, deviceScaleFactor: 2, mobile: false });
      await page!.send('Page.navigate', { url });
      for (let i = 0; i < 100; i++) {
        await sleep(150);
        if (await page!.eval(`document.readyState === 'complete' && !!document.querySelector('#root *')`).catch(() => false)) break;
      }
      await sleep(1200);
      await page!.eval(HELPERS);
    };

    if (PDF_MODE) {
      fs.mkdirSync(PDF_OUT, { recursive: true });
      for (const lang of ['en', 'ms'] as const) {
        for (const edition of ['staff', 'driver'] as const) {
          await open(`${BASE}/`, false);
          await page.eval(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('FLEET_ADMIN_JWT', ${JSON.stringify(login.token)}); sessionStorage.setItem('FLEET_ADMIN_JWT', ${JSON.stringify(login.token)}); sessionStorage.setItem('FLEET_ACTIVE_ADMIN', ${JSON.stringify(JSON.stringify(login.admin))}); true`);
          await open(`${BASE}/`, false);
          const button = edition === 'driver' ? (lang === 'ms' ? 'Manual pemandu (PDF)' : 'Driver manual (PDF)') : (lang === 'ms' ? 'Manual admin (PDF)' : 'Admin manual (PDF)');
          await page.eval(`(async () => {
            window.print = () => {};
            await H.wait('User Manual'); await H.click('User Manual'); await H.sleep(800);
            ${lang === 'ms' ? `await H.click('Bahasa Melayu');` : ''}
            await H.click(${JSON.stringify(button)});
            for (let i = 0; i < 100; i++) { const imgs = [...document.querySelectorAll('#manual-print-root img')]; if (imgs.length && imgs.every((i) => i.complete)) break; await H.sleep(200); }
            // This copy goes into the public repository: no system address in it
            const cover = document.querySelector('#manual-print-root .break-all');
            if (cover) cover.textContent = ${JSON.stringify(lang === 'ms' ? 'Tanya admin anda' : 'Ask your administrator')};
            const here = location.origin + location.pathname;
            const walk = document.createTreeWalker(document.getElementById('manual-print-root'), NodeFilter.SHOW_TEXT);
            for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue.includes(here)) n.nodeValue = n.nodeValue.split(here).join(${JSON.stringify(lang === 'ms' ? 'alamat sistem (tanya admin anda)' : 'the system address (ask your administrator)')});
            await H.sleep(500);
            return true; })()`);
          const pdf = await page.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true, displayHeaderFooter: false });
          const file = path.join(PDF_OUT, `${edition === 'driver' ? 'Driver' : 'Admin'}_Manual_${lang === 'ms' ? 'BM' : 'EN'}.pdf`);
          fs.writeFileSync(file, Buffer.from(pdf.data, 'base64'));
          console.log(`  wrote ${path.relative(process.cwd(), file)}`);
        }
      }
      return;
    }

    for (const shot of SHOTS) {
      if (ONLY.length && !ONLY.includes(shot.key)) continue;
      try {
        if (shot.view === 'phone') {
          await open(`${BASE}/`, true);
          await page.eval(`localStorage.clear(); sessionStorage.clear(); true`);
          await open(`${BASE}/?plate=${encodeURIComponent(truck.vehicleNo)}&token=${encodeURIComponent(truck.qrToken || '')}&view=driver`, true);
          await page.eval(`
            window.__driverId = ${JSON.stringify(DRIVER_ID)};
            window.__driverLogin = async () => {
              await H.wait('Sign In & Continue Inspection');
              H.setValue(H.field('Driver / Employee ID'), ${JSON.stringify(DRIVER_ID)});
              H.setValue(document.querySelector('input[type=password]'), ${JSON.stringify(DRIVER_PIN)});
              await H.click('Sign In & Continue Inspection');
              await H.sleep(1500);
            };
            true;`);
        } else {
          await open(`${BASE}/`, false);
          await page.eval(`localStorage.clear(); sessionStorage.clear(); true`);
          if (shot.view === 'admin') {
            await page.eval(`localStorage.setItem('FLEET_ADMIN_JWT', ${JSON.stringify(login.token)}); sessionStorage.setItem('FLEET_ADMIN_JWT', ${JSON.stringify(login.token)}); sessionStorage.setItem('FLEET_ACTIVE_ADMIN', ${JSON.stringify(JSON.stringify(login.admin))}); true`);
          }
          await open(`${BASE}/`, false);
          if (shot.tab) await page.eval(`(async () => { await H.wait(${JSON.stringify(shot.tab)}); await H.click(${JSON.stringify(shot.tab)}); await H.sleep(1500); return true; })()`);
        }
        if (shot.prepare) await page.eval(`(async () => { ${shot.prepare}; return true; })()`);
        if (shot.photos) await fillCards(page);
        await page.eval(`window.__names = ${JSON.stringify(names)}; H.anonymise(); true`);
        const clip = await page.eval<{ x: number; y: number; w: number; h: number }>(`(async () => { const c = ${shot.clip}; return c; })()`);
        await page.eval(`(async () => { const scope = ${shot.scope || 'undefined'}; ${(shot.marks || []).map((m, i) => `H.mark(${JSON.stringify(m)}, ${i + 1}, scope);`).join(' ')} return true; })()`);
        if (!clip || clip.w < 20 || clip.h < 20) throw new Error('Empty area');
        const shotRes = await page.send('Page.captureScreenshot', {
          format: 'jpeg', quality: 86, captureBeyondViewport: false,
          clip: { x: Math.round(clip.x), y: Math.round(clip.y), width: Math.round(Math.min(clip.w, 1200)), height: Math.round(Math.min(clip.h, 1800)), scale: 1 },
        });
        fs.writeFileSync(path.join(OUT, `${shot.key}.jpg`), Buffer.from(shotRes.data, 'base64'));
        console.log(`  ok  ${shot.key}`);
      } catch (err: any) {
        failed.push(shot.key);
        try {
          const dbg = await page!.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 });
          fs.writeFileSync(path.join(os.tmpdir(), `manual-shot-failed-${shot.key}.jpg`), Buffer.from(dbg.data, 'base64'));
        } catch { /* ignore */ }
        console.log(`  FAIL ${shot.key}: ${String(err.message || err).split('\n')[0]}`);
      }
    }

    const wantPhone = !ONLY.length || ONLY.some((k) => PHONE_SHOTS.includes(k) || k === 'phone');
    if (wantPhone) {
      try {
        await open(`${BASE}/`, true);
        await page.eval(`localStorage.clear(); sessionStorage.clear(); true`);
        await open(`${BASE}/?plate=${encodeURIComponent(truck.vehicleNo)}&token=${encodeURIComponent(truck.qrToken || '')}&view=driver`, true);
        await page.eval(`
          window.__driverId = ${JSON.stringify(DRIVER_ID)};
          window.__driverLogin = async () => {
            H.setValue(H.field('Driver / Employee ID'), ${JSON.stringify(DRIVER_ID)});
            H.setValue(document.querySelector('input[type=password]'), ${JSON.stringify(DRIVER_PIN)});
            await H.click('Sign In & Continue Inspection');
            await H.sleep(1500);
          };
          true;`);
        await phoneJourney(page, async (key, focusJs) => {
          await page!.eval(`window.__names = ${JSON.stringify(names)}; H.anonymise(); H.clearMarks(); true`);
          await page!.eval(`(async () => { ${focusJs}; return true; })()`);
          await sleep(250);
          const vp = await page!.eval<{ y: number; w: number; h: number }>(`({ y: scrollY, w: innerWidth, h: innerHeight })`);
          const res = await page!.send('Page.captureScreenshot', { format: 'jpeg', quality: 86, clip: { x: 0, y: vp.y, width: vp.w, height: vp.h, scale: 1 } });
          fs.writeFileSync(path.join(OUT, `${key}.jpg`), Buffer.from(res.data, 'base64'));
          await page!.eval(`H.clearMarks(); true`);
          console.log(`  ok  ${key}`);
        });
      } catch (err: any) {
        failed.push('phone journey');
        try {
          const dbg = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 });
          fs.writeFileSync(path.join(os.tmpdir(), 'manual-shot-failed-phone.jpg'), Buffer.from(dbg.data, 'base64'));
        } catch { /* ignore */ }
        console.log(`  FAIL phone journey: ${String(err.message || err).split('\n')[0]}`);
      }
    }
  } finally {
    page?.close();
    browser.kill();
    await sleep(500);
    fs.rmSync(profile, { recursive: true, force: true });
  }
  console.log(failed.length ? `\n${failed.length} screenshot(s) failed: ${failed.join(', ')}` : '\nAll screenshots saved to public/manual/');
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exit(1); });
