'use strict';
/*
 * RallyDash account site. Signing in, signing up, two-factor codes and forgotten passwords happen on the RallyDash
 * sign-in page (auth.rally-tracker.co.uk, via rdauth.js), shared with the Rally Tracker. Here: My cars, the
 * public link, Account (two-factor set-up, password, sign out everywhere: Cognito's own API, with the access token),
 * and Admin. The API (/api/...) gets the ID token; AWS checks it before our code runs.
 *
 * Everything shown is put on the page as text (never as HTML), and the content security policy allows scripts from
 * this site only.
 */
const CFG = window.RD_CONFIG || {};
const IDP = CFG.cognitoEndpoint || ('https://cognito-idp.' + CFG.region + '.amazonaws.com/');
const API = CFG.api || '/api';
const $ = id => document.getElementById(id);
const $$ = (sel, el) => Array.from((el || document).querySelectorAll(sel));

// Cognito's own API, for the signed-in user's two-factor, password and sign-out-everywhere (needs the access token)
async function cognito(action, body) {
  const r = await fetch(IDP, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': 'AWSCognitoIdentityProviderService.' + action },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const type = String(j.__type || '').split('#').pop();
    throw new Error(friendly(type, j.message || ''));
  }
  return j;
}

function friendly(type, message) {
  const m = {
    NotAuthorizedException: 'Wrong password, or you have been signed out: sign in again.',
    InvalidPasswordException: 'That password is too weak: at least 6 characters, with upper and lower case letters and a number.',
    CodeMismatchException: "That code isn't right.",
    LimitExceededException: 'Too many tries: wait a while, then try again.',
    TooManyRequestsException: 'Too many tries: wait a while, then try again.',
    EnableSoftwareTokenMFAException: "That code isn't right: check the time on your phone is correct.",
  };
  return m[type] || message || 'Something went wrong. Try again.';
}

// ------------------------------------------------------------------ our API
async function api(method, path, body) {
  const token = await RDAuth.idToken();
  if (!token) { go('welcome'); throw new Error('Sign in first'); }
  const r = await fetch(API + path, {
    method,
    headers: Object.assign({ Authorization: 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { RDAuth.forget(); go('welcome'); }
  if (!r.ok) throw new Error(j.message || 'Something went wrong');
  return j;
}

// ------------------------------------------------------------------ pages
let ME = null, SIGNED_IN = false;

function go(page) {
  if (location.hash !== '#' + page) location.hash = page;
  else route();
}

async function route() {
  // #cars?add (the Rally Tracker's Add First Car): My cars, with the add-car form open
  const [asked, opt] = (location.hash || '').slice(1).split('?');
  let page = asked || 'cars';
  // a page named in the address (a link from the Rally Tracker's menu, which is already signed in): sign in here
  // too and go straight there, rather than stopping at the welcome page. The sign-in page knows them already.
  if (!SIGNED_IN && ['cars', 'recordings', 'services', 'downloads', 'basket', 'account', 'admin'].includes(asked)) {
    RDAuth.signIn('/#' + asked + (opt ? '?' + opt : ''));
    return;
  }
  // #downloads (older links): the controller comes from each car's set-up link now, on My cars
  if (page === 'downloads') page = 'cars';
  if (!SIGNED_IN) page = 'welcome';
  else if (page === 'welcome') page = 'cars';
  // a car's recordings keep the car in the address, so a refresh comes back to them
  const at = '#' + page + (page === 'recordings' && opt ? '?' + opt : '');
  if (location.hash !== at) history.replaceState(null, '', at);
  if (page !== 'recordings') stopRecording();
  $$('[data-page]').forEach(el => { el.hidden = el.dataset.page !== page; });
  $('nav').hidden = true;              // shown once we know who's signed in (customer or the company admin)
  $$('.signed-in-only').forEach(x => { x.hidden = !SIGNED_IN; });
  $$('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === page));
  $$('[data-page="' + page + '"] .msg').forEach(m => { m.textContent = ''; m.classList.remove('ok'); });
  if (!SIGNED_IN) return;
  try {
    ME = await api('GET', '/me');
    $('navadmin').hidden = !ME.admin;
    // the company admin account runs RallyDash: no cars or tracker of its own, just Admin and Account
    $$('.customer-only').forEach(x => { x.hidden = ME.admin; });
    $('nav').hidden = false;
    if (ME.admin && page === 'cars') return go('admin');
    if (ME.admin && (page === 'services' || page === 'basket' || page === 'recordings')) return go('admin');
    basketBadge();
    if (page === 'cars') { await showCars(); if (opt === 'add') openAdd(); }
    else if (page === 'services') {
      await showServices();
    }
    else if (page === 'recordings') await showRecordings(new URLSearchParams(opt || '').get('car'));
    else if (page === 'basket') await showBasket();
    else if (page === 'account') showAccount();
    else if (page === 'admin') await showAdmin();
  } catch (e) {
    console.warn(e);
    $('nav').hidden = false;           // at least Sign out
  }
}
window.addEventListener('hashchange', route);

function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) e.append(k.nodeType ? k : String(k));
  return e;
}
const when = t => t ? new Date(t).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '';
function say(form, text, ok) {
  const m = form.querySelector('.msg');
  m.textContent = text || '';
  m.classList.toggle('ok', !!ok);
}
function busy(form, on) { form.querySelectorAll('button').forEach(b => { b.disabled = on; }); }
function strong(p) { return p.length >= 6 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p); }

/** A form's submit, with its button disabled while it runs and any error shown in its message line. */
function onForm(id, fn) {
  const f = $(id);
  f.addEventListener('submit', async e => {
    e.preventDefault();
    say(f, '');
    busy(f, true);
    try { await fn(Object.fromEntries(new FormData(f)), f); }
    catch (err) { say(f, err.message); }
    finally { busy(f, false); }
  });
}

// ------------------------------------------------------------------ signing in (on the RallyDash sign-in page)
$('signin').addEventListener('click', () => RDAuth.signIn(location.pathname + '#cars'));
$('signup').addEventListener('click', () => RDAuth.signUp(location.pathname + '#cars'));
$('signout').addEventListener('click', () => { ME = null; RDAuth.signOut(); });

// ------------------------------------------------------------------ my cars
async function showCars() {
  $('pendingNote').hidden = ME.status !== 'pending';
  $('suspendedNote').hidden = ME.status !== 'suspended';
  $('carsArea').hidden = ME.status !== 'approved';
  if (ME.status !== 'approved') return;
  const [cars, codes, shop] = await Promise.all([api('GET', '/cars'), api('GET', '/codes'), api('GET', '/shop')]);
  SHOP = shop;
  const svcOf = id => (shop.cars.find(x => x.vehicle_id === id) || { services: {} }).services;
  $('startCard').hidden = cars.cars.length > 0;
  const list = $('carList');
  list.replaceChildren(...cars.cars.map(c => el('div', { class: 'item' },
    el('div', {},
      el('div', { class: 'name' }, c.number ? el('span', { class: 'pill' }, '#' + c.number) : null, c.name, c.status === 'disabled' ? el('span', { class: 'pill bad' }, 'switched off') : null),
      el('div', { class: 'meta' }, c.registered ? 'Registered ' + when(c.registered) : 'Added ' + (when(c.created) || 'before registration codes')
        + (c.registered ? '' : paid(svcOf(c.vehicle_id), shop.free) ? ' \u00b7 paid: next, set up its controller'
          : ' \u00b7 next, choose its services and check out')),
      svcChips(svcOf(c.vehicle_id)),
      ctrlLine(c)),
    el('div', { class: 'row' },
      el('button', { type: 'button', onclick: () => rename(c) }, 'Rename'),
      el('button', { type: 'button', onclick: () => carNumber(c) }, c.number ? 'Car number ' + c.number : 'Car number'),
      c.registered || Object.values(svcOf(c.vehicle_id)).some(x => x.state !== 'off')
        ? el('a', { class: 'button', href: '#services', onclick: () => { FOCUS = c.vehicle_id; } }, 'Services') : null,
      // manage it from anywhere (1.29.0): on the Rally Tracker site, from the car over AWS IoT
      c.registered ? el('a', { class: 'button primary', href: TRACKER + 'manage.html?car=' + encodeURIComponent(c.vehicle_id) }, 'Manage controller') : null,
      c.registered ? el('a', { class: 'button', href: '#recordings?car=' + encodeURIComponent(c.vehicle_id) }, 'Recordings') : null,
      c.registered ? el('button', { type: 'button', onclick: () => replacement(c) }, 'Replacement controller')
        : paid(svcOf(c.vehicle_id), shop.free)
          ? el('button', { type: 'button', class: 'primary', onclick: () => firstCode(c) }, 'Set up the controller')
          : el('a', { class: 'button primary', href: '#services', onclick: () => { FOCUS = c.vehicle_id; } }, 'Choose services'))
  )));
  showLink();
  $('noCars').hidden = cars.cars.length > 0;
  $('codesArea').hidden = codes.codes.length === 0;
  $('codeList').replaceChildren(...codes.codes.map(c => el('div', { class: 'item' },
    el('div', {}, el('div', { class: 'name' }, c.vehicle_name, c.vehicle_id ? el('span', { class: 'pill warn' }, 'replacement') : null),
      el('div', { class: 'meta' }, 'Until ' + when(c.expires))),
    el('button', { type: 'button', class: 'danger', onclick: async () => {
      if (!confirm('Cancel the code for ' + c.vehicle_name + '?')) return;
      try { await api('POST', '/codes/cancel', { code_id: c.code_id }); } catch (e) { alert(e.message); }
      showCars();
    } }, 'Cancel'))));
}

// ------------------------------------------------------------------ a car's camera recordings (1.45.0)
let REC_ASKED = 0;

function stopRecording() {
  const v = $('recVideo');
  $('recPlayer').hidden = true;
  if (v.getAttribute('src')) { v.pause(); v.removeAttribute('src'); v.load(); }
}

async function showRecordings(id) {
  if (!id) return go('cars');
  const asked = ++REC_ASKED;                 // another car opened meanwhile: this answer isn't wanted
  stopRecording();
  $('recTitle').textContent = 'Recordings';
  $('recTotal').textContent = 'Loading\u2026';
  $('recList').replaceChildren();
  let r, cars;
  try {
    [r, cars] = await Promise.all([api('POST', '/recordings', { vehicle_id: id }), api('GET', '/cars')]);
  } catch (e) {
    if (asked === REC_ASKED) { $('recTotal').textContent = ''; $('recMsg').textContent = e.message; }
    return;
  }
  if (asked !== REC_ASKED) return;
  const car = cars.cars.find(c => c.vehicle_id === id);
  if (car) $('recTitle').textContent = 'Recordings: ' + car.name;
  $('recTotal').textContent = !r.count ? 'No recordings yet.'
    : r.count + (r.count === 1 ? ' recording, ' : ' recordings, ') + size(r.bytes)
      + (r.count > r.recordings.length ? '. The newest ' + r.recordings.length + ' are shown.' : '');
  const days = new Map();
  for (const x of r.recordings) {
    const day = new Date(x.start).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(x);
  }
  $('recList').replaceChildren(...[...days].flatMap(([day, list]) => [el('h2', { class: 'sub' }, day),
    el('div', { class: 'list' }, ...list.map(x => recordingRow(id, x)))]));
}

function recordingRow(id, x) {
  const at = new Date(x.start).toLocaleTimeString('en-GB');
  const link = download => api('POST', '/recordings/link', { vehicle_id: id, name: x.name, download });
  const tell = e => { $('recMsg').textContent = e.message; };
  return el('div', { class: 'item' },
    el('div', {}, el('div', { class: 'name' }, at), el('div', { class: 'meta' }, 'Camera ' + x.camera + ' \u00b7 ' + size(x.bytes))),
    el('div', { class: 'row' },
      el('button', { type: 'button', class: 'primary', onclick: async () => {
        $('recMsg').textContent = '';
        try {
          const l = await link(false);
          $('recPlayer').hidden = false;
          $('recPlaying').textContent = 'Camera ' + x.camera + ', ' + when(x.start);
          $('recVideo').src = l.url;
          $('recPlayer').scrollIntoView({ behavior: 'smooth', block: 'start' });
          $('recVideo').play().catch(() => { /* the browser wants a press on the player itself */ });
        } catch (e) { tell(e); }
      } }, 'Play'),
      el('button', { type: 'button', onclick: async () => {
        $('recMsg').textContent = '';
        try { location.assign((await link(true)).url); } catch (e) { tell(e); }
      } }, 'Download'),
      el('button', { type: 'button', class: 'danger', onclick: async () => {
        if (!confirm('Delete the recording from ' + when(x.start) + ', camera ' + x.camera + '? It can\u2019t be brought back.')) return;
        try { await api('POST', '/recordings/delete', { vehicle_id: id, name: x.name }); showRecordings(id); } catch (e) { tell(e); }
      } }, 'Delete')));
}

/** The car's controller, as it last said: its address on the car's Wi-Fi for the dash and trip tablets. */
function ctrlLine(c) {
  const x = c.controller;
  if (!c.registered) return null;
  if (!x || !x.ip) return el('div', { class: 'ctrl meta' }, 'Controller address: not reported yet (it says once it\u2019s online, from version 2.7.0)');
  const ago = x.updated_ms ? Math.round((Date.now() - x.updated_ms) / 60000) : null;
  const seen = ago === null ? '' : ago < 2 ? 'just now' : ago < 120 ? ago + ' min ago' : ago < 2880 ? Math.round(ago / 60) + ' h ago' : Math.round(ago / 1440) + ' days ago';
  return el('div', { class: 'ctrl' },
    el('div', {}, 'Controller \u00b7 dash: ', el('code', {}, x.dash_url), ' \u00b7 trip: ', el('code', {}, x.trip_url)),
    el('div', { class: 'meta' }, 'On the car\u2019s ' + (x.hotspot ? 'Wi-Fi (the controller\u2019s hotspot)' : 'Wi-Fi') + (x.network ? ' ' + x.network : '')
      + (x.key ? ' \u00b7 key ' + x.key : '') + (x.version ? ' \u00b7 version ' + x.version : '') + (seen ? ' \u00b7 said so ' + seen : '')));
}

/** Something on the car is paid up (or in its grace days), or the account is free: its controller can be set up. */
function paid(svc, free) {
  return !!free || Object.values(svc || {}).some(x => ['active', 'cancelled', 'grace', 'free'].includes(x.state));
}

/** A car's set-up link: opened on the controller phone, it installs the app and registers it (the code in it, once). */
function setupUrl(code) { return new URL(API.replace(/\/$/, '') + '/setup/' + code, location.href).href; }

function showCode(r) {
  const url = setupUrl(r.code);
  $('codeFor').textContent = r.vehicle_name;
  $('codeText').textContent = r.code;
  $('codeUntil').textContent = when(r.expires);
  $('setupUrl').textContent = url;
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  $('setupQr').src = qr.createDataURL(4, 2);
  $('setupMail').href = 'mailto:?subject=' + encodeURIComponent('Set up RallyDash Controller for ' + r.vehicle_name)
    + '&body=' + encodeURIComponent('Open this on the Android phone that will be ' + r.vehicle_name + '\u2019s RallyDash controller.'
      + ' It installs the app and registers the phone as the car:\n\n' + url
      + '\n\nOr, in RallyDash Controller, type the code ' + r.code + '.\nIt works once, until ' + when(r.expires) + '.');
  $('codeShow').hidden = false;
  $('f-addcar').hidden = true;
  $('codeShow').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function openAdd() { $('f-addcar').hidden = false; $('codeShow').hidden = true; $('f-addcar').name.focus(); }
$('addCar').addEventListener('click', openAdd);
$('startAdd').addEventListener('click', openAdd);
$('addCancel').addEventListener('click', () => { $('f-addcar').hidden = true; });
$('codeDone').addEventListener('click', () => { $('codeShow').hidden = true; $('codeText').textContent = ''; $('setupUrl').textContent = '';
  $('setupQr').removeAttribute('src'); showCars(); });
$('setupCopy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('setupUrl').textContent); $('setupCopy').textContent = 'Copied'; }
  catch (e) { prompt('Copy the link:', $('setupUrl').textContent); }
  setTimeout(() => { $('setupCopy').textContent = 'Copy link'; }, 2000);
});
onForm('f-addcar', async (v, f) => {
  const r = await api('POST', '/cars/new', { name: v.name.trim() });
  f.reset();
  f.hidden = true;
  FOCUS = r.car.vehicle_id;
  go('services');
  return;
  showCars();
});

async function carNumber(c) {
  const n = prompt('Car number for ' + c.name + ' (its competition number, 1 to 4 letters or digits). It shows on the Rally Tracker\u2019s Control Centre. Leave empty to remove it.', c.number || '');
  if (n === null) return;
  try { await api('POST', '/cars/rename', { vehicle_id: c.vehicle_id, number: n.trim() }); } catch (e) { alert(e.message); }
  showCars();
}

async function rename(c) {
  const name = prompt('New name for ' + c.name, c.name);
  if (!name || name.trim() === c.name) return;
  try { await api('POST', '/cars/rename', { vehicle_id: c.vehicle_id, name: name.trim() }); } catch (e) { alert(e.message); }
  showCars();
}

// ------------------------------------------------------------------ the public link
let LINK = null;
async function showLink() {
  try { LINK = await api('GET', '/link'); } catch (e) { return; }
  // only with Tracking on a car (what a public link shows); a link made before stays listed so it can be switched off
  const show = !!(LINK.allowed || LINK.on);
  $('linkHead').hidden = $('linkCard').hidden = !show;
  $('linkLapsed').hidden = !(LINK.on && !LINK.allowed);
  $('linkNew').hidden = !LINK.allowed;
  $('linkState').textContent = LINK.on ? 'On, since ' + when(LINK.created) + '. The address is shown only when made: make a new one to see it again.' : 'Off.';
  $('linkOff').hidden = !LINK.on;
  $('linkNew').textContent = LINK.on ? 'Make a new link' : 'Make a public link';
}
$('linkNew').addEventListener('click', async () => {
  if (LINK && LINK.on && !confirm('Make a new link? The old one stops working.')) return;
  try {
    const r = await api('POST', '/link/new');
    $('linkUrl').textContent = r.url;
    $('linkUrl').hidden = false;
    $('linkCopy').hidden = false;
    await showLink();
  } catch (e) { alert(e.message); }
});
$('linkCopy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('linkUrl').textContent); $('linkCopy').textContent = 'Copied'; }
  catch (_) { alert('Select the address and copy it.'); }
  setTimeout(() => { $('linkCopy').textContent = 'Copy'; }, 2000);
});
$('linkOff').addEventListener('click', async () => {
  if (!confirm('Switch off the public link? Anyone using it stops seeing your cars.')) return;
  try { await api('POST', '/link/off'); } catch (e) { alert(e.message); }
  $('linkUrl').hidden = true; $('linkCopy').hidden = true; $('linkUrl').textContent = '';
  showLink();
});

async function firstCode(c) {
  try { showCode(await api('POST', '/cars/code', { vehicle_id: c.vehicle_id })); showCars(); } catch (e) { alert(e.message); }
}

async function replacement(c) {
  if (!confirm('Make a set-up link to put a new controller phone in ' + c.name + '?\n\nWhen the new one registers, ' +
    'the old phone stops working for this car (its certificate is switched off).')) return;
  try { showCode(await api('POST', '/cars/code', { vehicle_id: c.vehicle_id })); showCars(); } catch (e) { alert(e.message); }
}

// ------------------------------------------------------------------ services, basket, checkout
let SHOP = null, FOCUS = null;
/** The Rally Tracker's address (its Live map link in the nav), for its Manage controller page. */
const TRACKER = (() => { const a = document.querySelector('nav a[href$="/control.html"]'); return a ? a.href.replace(/control\.html$/, '') : 'https://rally-tracker.co.uk/'; })();

const STATE = {
  free: ['good', 'free'], active: ['good', 'active'], cancelled: ['warn', 'cancelled'], grace: ['bad', 'payment overdue'], off: ['bad', 'stopped'],
};
const day = t => t ? new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
function svcChips(svc) {
  const on = Object.entries(svc || {}).filter(([, x]) => x.state !== 'off');
  if (!on.length) return el('div', { class: 'meta' }, 'No services yet');
  const name = id => ((SHOP && SHOP.catalogue.find(c => c.id === id)) || { name: id }).name;
  return el('div', { class: 'shares' }, ...on.map(([id, x]) => el('span', { class: 'chip ' + (x.state === 'grace' ? 'bad' : '') }, name(id)
    + (x.state === 'grace' ? ' (overdue)' : x.state === 'cancelled' ? ' (until ' + day(x.paid_until) + ')' : ''))));
}

// the basket: kept in this browser, per account
function basketKey() { return 'rd_basket_' + (ME ? ME.sub : ''); }
function basket() { try { return JSON.parse(localStorage.getItem(basketKey()) || '[]'); } catch (e) { return []; } }
function setBasket(b) { try { localStorage.setItem(basketKey(), JSON.stringify(b)); } catch (e) { /* private window */ } basketBadge(); }
const inBasket = (v, sv) => basket().some(x => x.vehicle_id === v && x.service === sv);
function toggleBasket(v, sv) {
  const b = basket();
  setBasket(inBasket(v, sv) ? b.filter(x => !(x.vehicle_id === v && x.service === sv)) : b.concat([{ vehicle_id: v, service: sv }]));
}
/** Camera and Data logging go with Tracking (1.24.0): fine if the car's Tracking renews, or is in the basket too. */
function needOk(car, c) {
  if (!c.needs) return true;
  const x = car.services[c.needs];
  return (x && ['active', 'free'].includes(x.state)) || inBasket(car.vehicle_id, c.needs);
}
/** The basket without what can't be bought: bought already, the car gone, or going with Tracking that isn't there. */
function tidyBasket(shop) {
  const target = id => id === 'account' ? shop.account : shop.cars.find(c => c.vehicle_id === id);
  const cat = id => shop.catalogue.find(k => k.id === id) || {};
  let b = basket().filter(x => { const car = target(x.vehicle_id);
    const st = car && car.services[x.service] ? car.services[x.service].state : 'none';
    return car && !['active', 'cancelled', 'free'].includes(st); });
  setBasket(b);
  b = b.filter(x => { const c = cat(x.service), car = target(x.vehicle_id); return !c.needs || needOk(car, c); });
  setBasket(b);
}

function basketBadge() {
  const n = ME && !ME.admin ? basket().length : 0;
  $('basketCount').textContent = n;
  $('basketCount').hidden = !n;
}

async function showServices() {
  $('svcPending').hidden = ME.status === 'approved';
  $('svcArea').hidden = ME.status !== 'approved';
  if (ME.status !== 'approved') return;
  const shop = SHOP = await api('GET', '/shop');
  $$('.graceDays').forEach(x => { x.textContent = shop.grace_days; });
  const nameOf = id => (shop.catalogue.find(k => k.id === id) || { name: id }).name;
  const ORDER = ['dashboard', 'trip', 'pacenotes', 'tracking', 'camera', 'logging', 'control'];
  shop.catalogue.sort((a, b) => (ORDER.indexOf(a.id) + 1 || 99) - (ORDER.indexOf(b.id) + 1 || 99));
  const metaOf = c => c.scope === 'account' ? 'For your account, not a car'
    : [c.app ? 'Comes with its app' : '', c.needs ? 'Goes with ' + nameOf(c.needs) : ''].filter(Boolean).join(' \u00b7 ');
  $('catalogue').hidden = shop.cars.length > 0;
  $('catalogue').replaceChildren(...shop.catalogue.map(c => el('div', { class: 'card svc' },
    el('div', { class: 'name' }, c.name), el('div', { class: 'price' }, c.price, el('small', {}, ' a month')),
    el('p', { class: 'small' }, c.description), el('div', { class: 'meta' }, metaOf(c)),
    el('div', { class: 'svc-act' }, el('a', { class: 'button primary', href: '#cars?add' }, 'Add a car first')))));
  // drop basket items that no longer make sense (bought already, the car's gone, or Tracking isn't there for them)
  if (shop.free) setBasket([]);
  tidyBasket(shop);
  $('svcNoCars').hidden = shop.cars.length > 0;
  const section = (car, scope) => {
    const rows = shop.catalogue.filter(c => (c.scope || 'car') === scope).map(c => {
      const x = car.services[c.id];
      const st = x ? x.state : 'none';
      const tag = STATE[st] ? el('span', { class: 'pill ' + STATE[st][0] }, STATE[st][1]) : null;
      const ok = needOk(car, c);
      // Tracking cancelled but still running: it can't go in the basket, so "Keep it" on Tracking comes first
      const needEnding = !ok && car.services[c.needs] && car.services[c.needs].state === 'cancelled';
      const deps = shop.catalogue.filter(d => d.needs === c.id && car.services[d.id] && car.services[d.id].state === 'active');
      const info = needEnding ? 'Keep ' + nameOf(c.needs) + ' first'
        : !ok && st !== 'cancelled' ? 'Add ' + nameOf(c.needs) + ' to the basket first'
        : st === 'none' ? null : st === 'free' ? 'Free with your account'
        : st === 'active' ? 'Renews ' + day(x.paid_until)
        : st === 'cancelled' && !ok ? 'Works until ' + day(x.paid_until) + ', then stops with ' + nameOf(c.needs)
        : st === 'cancelled' ? 'Works until ' + day(x.paid_until) + ', then stops'
        : st === 'grace' ? 'The last payment failed: works until ' + day(x.grace_until) + ', then stops'
        : needEnding ? c.price + ' a month \u00b7 goes with ' + nameOf(c.needs) + ': keep ' + nameOf(c.needs) + ' first'
        : st === 'off' ? 'Stopped ' + day(x.grace_until) : c.price + ' a month' + (c.needs ? ' \u00b7 goes with ' + nameOf(c.needs) : '');
      const btn = st === 'free' ? null : st === 'active' ? el('button', { type: 'button', onclick: async () => {
          if (!confirm('Cancel ' + c.name + ' for ' + car.name + '? It keeps working until ' + day(x.paid_until) + ', then stops.'
            + (deps.length ? '\n\n' + deps.map(d => d.name).join(' and ') + ' go' + (deps.length === 1 ? 'es' : '') + ' with it, and stop' + (deps.length === 1 ? 's' : '') + ' too.' : ''))) return;
          try { await api('POST', '/subscriptions/cancel', { vehicle_id: car.vehicle_id, service: c.id }); } catch (e) { alert(e.message); }
          showServices(); } }, 'Cancel')
        : st === 'cancelled' && !ok ? null
        // goes with Tracking, which isn't bought or in the basket: greyed out until it is
        : !ok ? el('button', { type: 'button', class: 'needs', disabled: 'disabled', title: 'Add ' + nameOf(c.needs) + ' first' }, 'Add to basket')
        : st === 'cancelled' ? el('button', { type: 'button', onclick: async () => {
          try { await api('POST', '/subscriptions/resume', { vehicle_id: car.vehicle_id, service: c.id }); } catch (e) { alert(e.message); }
          showServices(); } }, 'Keep it')
        : el('button', { type: 'button', class: inBasket(car.vehicle_id, c.id) ? 'on' : 'primary', onclick: () => {
          const was = basket().length;
          toggleBasket(car.vehicle_id, c.id);
          tidyBasket(shop);                     // taking Tracking out takes out what goes with it
          showServices(); if (!was && basket().length) $('checkoutBar').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } },
          inBasket(car.vehicle_id, c.id) ? '\u2713 In the basket' : st === 'grace' || st === 'off' ? 'Pay again' : 'Add to basket');
      return el('div', { class: 'card svc' + (st === 'none' ? '' : ' st-' + st) + (inBasket(car.vehicle_id, c.id) ? ' inbasket' : '')
                                    + (!ok && st !== 'cancelled' ? ' needs-first' : '') },
        el('div', { class: 'name' }, c.name, tag),
        el('div', { class: 'price' }, c.price, el('small', {}, ' a month')),
        el('p', { class: 'small' }, c.description),
        el('div', { class: 'meta' }, metaOf(c)),
        info ? el('div', { class: 'svc-state' }, info) : null,
        el('div', { class: 'svc-act' }, btn));
    });
    return el('div', { class: 'carsvc' + (FOCUS === car.vehicle_id ? ' focus' : ''), id: 'svc-' + car.vehicle_id },
      el('h2', { class: 'sub' }, scope === 'account' ? 'Your account' : car.name,
        scope === 'car' && !car.registered ? el('span', { class: 'pill warn' }, 'not registered yet') : null),
      el('div', { class: 'grid' }, ...rows));
  };
  $('svcCars').replaceChildren(...shop.cars.map(car => section(car, 'car')),
    ...(shop.account && shop.cars.length ? [section(shop.account, 'account')] : []));
  if (FOCUS) { const f = $('svc-' + FOCUS); if (f) f.scrollIntoView({ behavior: 'smooth', block: 'start' }); FOCUS = null; }
  checkoutBar(shop);
  $('svcFree').hidden = !shop.free;
}

/** Billing, on the Account page (1.28.0; it was at the bottom of Services): the monthly total, the card, the payments. */
async function showBilling() {
  let shop;
  try { shop = await api('GET', '/shop'); } catch (e) { return; }
  const pays = await api('GET', '/payments');
  $('billSummary').textContent = shop.free ? 'Every service is free with your account: nothing to pay.' : (shop.monthly_pence ? 'Your services come to \u00a3' + (shop.monthly_pence / 100).toFixed(2) + ' a month' : 'No services yet')
    + (shop.card ? ', paid with ' + shop.card.brand + ' \u00b7\u00b7\u00b7\u00b7' + shop.card.last4 + ' (expires ' + shop.card.exp + ').' : '.')
    + ' Payments are simulated: nothing is charged.';
  $('payList').replaceChildren(...pays.payments.map(p => el('div', { class: 'item' },
    el('div', {}, el('div', { class: 'name' }, p.amount, el('span', { class: 'pill ' + (p.status === 'paid' ? 'good' : 'bad') }, p.status),
      el('span', { class: 'pill' }, p.kind)),
      el('div', { class: 'meta' }, when(p.at) + ' \u00b7 ' + p.card + ' \u00b7 ' + p.items.map(i => i.car + ': ' + i.name).join(', '))))));
}

/** The Checkout button (top of Services, and the bar that stays at the bottom): what's in the basket and its price. */
function checkoutBar(shop) {
  const items = basket().map(x => (shop.catalogue.find(k => k.id === x.service) || { pence: 0 }));
  const n = items.length, total = items.reduce((t, c) => t + (c.pence || 0), 0);
  const money = '\u00a3' + (total / 100).toFixed(2) + ' a month';
  $('svcToBasket').hidden = $('checkoutBar').hidden = !n;
  $('svcToBasket').textContent = 'Checkout (' + n + ')';
  $('checkoutSum').textContent = n + ' service' + (n === 1 ? '' : 's') + ' in the basket \u00b7 ' + money;
  $('checkoutGo').textContent = 'Checkout \u203a';
}

async function showBasket() {
  $('paidCard').hidden = true;
  $('basketArea').hidden = false;
  if (ME.status !== 'approved') { $('basketEmpty').hidden = false; return; }
  const shop = SHOP = await api('GET', '/shop');
  tidyBasket(shop);
  const items = basket().map(x => {
    const car = x.vehicle_id === 'account' ? shop.account : shop.cars.find(c => c.vehicle_id === x.vehicle_id),
      c = shop.catalogue.find(k => k.id === x.service);
    return car && c ? { x, car, c } : null;
  }).filter(Boolean);
  $('basketList').replaceChildren(...items.map(({ x, car, c }) => el('div', { class: 'item' },
    el('div', {}, el('div', { class: 'name' }, c.name), el('div', { class: 'meta' }, (x.vehicle_id === 'account' ? 'for your account'
      : 'for ' + car.name) + ' \u00b7 ' + c.price + ' a month')),
    el('button', { type: 'button', onclick: () => { toggleBasket(x.vehicle_id, x.service); tidyBasket(shop); showBasket(); } }, 'Remove'))));
  const total = items.reduce((t, i) => t + i.c.pence, 0);
  $('basketEmpty').hidden = items.length > 0;
  $('basketTotal').hidden = $('f-pay').hidden = !items.length;
  $('basketTotal').textContent = 'Total: \u00a3' + (total / 100).toFixed(2) + ' a month';
  $('payNote').textContent = 'You pay \u00a3' + (total / 100).toFixed(2) + ' now, and the same each month until you cancel.';
  $('payBtn').textContent = 'Pay \u00a3' + (total / 100).toFixed(2);
}
onForm('f-pay', async (v, f) => {
  const r = await api('POST', '/checkout', { items: basket(), card: { name: v.cname, number: v.number, expiry: v.expiry, cvc: v.cvc } });
  f.reset();
  setBasket([]);
  $('basketArea').hidden = true;
  $('paidCard').hidden = false;
  $('paidText').textContent = r.message + ' for ' + r.lines.map(l => l.car + ': ' + l.name).join(', ')
    + '. Next payment ' + day(r.paid_until) + '.';
  paidNext();
});

/** After paying: a Set up the controller button for each paid car whose controller isn't registered yet. */
async function paidNext() {
  $('paidNext').hidden = true;
  let cars, shop;
  try { [cars, shop] = await Promise.all([api('GET', '/cars'), api('GET', '/shop')]); } catch (e) { return; }
  const svcOf = id => (shop.cars.find(x => x.vehicle_id === id) || { services: {} }).services;
  const todo = cars.cars.filter(c => !c.registered && paid(svcOf(c.vehicle_id), shop.free));
  $('paidNext').hidden = !todo.length;
  $('paidCars').replaceChildren(...todo.map(c => el('button', { type: 'button', class: 'primary', onclick: async () => {
    go('cars');
    await firstCode(c);
  } }, 'Set up ' + c.name + '\u2019s controller')));
}

// ------------------------------------------------------------------ account: two-factor, password
function showAccount() {
  $('meEmail').textContent = ME.email;
  if (!ME.admin) showBilling();
  $('meStatus').textContent = { approved: 'approved', pending: 'waiting to be approved', suspended: 'suspended' }[ME.status] || ME.status;
  const m = Array.isArray(ME.mfa_methods) ? ME.mfa_methods : [];
  const app = m.includes('SOFTWARE_TOKEN_MFA'), mail = m.includes('EMAIL_OTP');
  $('mfaState').textContent = app ? 'On.' : 'Off.' + (ME.admin && !mail ? ' Admins must switch on the app or email codes.' : '');
  $('mfaStart').hidden = app;
  $('mfaOff').hidden = !app || (ME.admin && !mail);       // an admin keeps at least one
  $('mfaSetup').hidden = true;
  $('emailMfaState').textContent = mail ? 'On: a code is emailed to ' + ME.email + ' each time you sign in.' : 'Off.';
  $('emailMfaOn').hidden = mail;
  $('emailMfaOff').hidden = !mail || (ME.admin && !app);
}

$('mfaStart').addEventListener('click', async () => {
  try {
    const r = await cognito('AssociateSoftwareToken', { AccessToken: await RDAuth.accessToken() });
    const label = encodeURIComponent('RallyDash:' + ME.email);
    const uri = 'otpauth://totp/' + label + '?secret=' + r.SecretCode + '&issuer=RallyDash';
    const qr = qrcode(0, 'M');
    qr.addData(uri);
    qr.make();
    $('mfaQr').src = qr.createDataURL(5, 2);
    $('mfaKey').textContent = r.SecretCode.replace(/(.{4})/g, '$1 ').trim();
    $('mfaSetup').hidden = false;
    $('mfaStart').hidden = true;
  } catch (e) { alert(e.message); }
});

onForm('f-mfaverify', async (v, f) => {
  const at = await RDAuth.accessToken();
  const r = await cognito('VerifySoftwareToken', { AccessToken: at, UserCode: v.code.trim(), FriendlyDeviceName: 'Authenticator' });
  if (r.Status !== 'SUCCESS') throw new Error(friendly('EnableSoftwareTokenMFAException'));
  await cognito('SetUserMFAPreference', { AccessToken: at, SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true } });
  f.reset();
  $('mfaQr').removeAttribute('src');
  $('mfaKey').textContent = '';
  ME = await api('GET', '/me');
  showAccount();
  say(f, '');
  $('mfaState').textContent = 'On: from the next sign-in, it asks for a code from your authenticator app.';
});

async function emailMfa(on) {
  await cognito('SetUserMFAPreference', { AccessToken: await RDAuth.accessToken(),
    EmailMfaSettings: { Enabled: on, PreferredMfa: false } });
  ME = await api('GET', '/me');
  showAccount();
}
$('emailMfaOn').addEventListener('click', async () => {
  if (!confirm('With codes by email, a forgotten password can\u2019t be reset by email (the same address can\u2019t be used for both). '
    + 'You\u2019d ask the RallyDash admin to reset it. Switch on email codes?')) return;
  try { await emailMfa(true); }
  catch (e) {
    alert(/email/i.test(e.message) && /not|enabled|configur/i.test(e.message)
      ? 'Codes by email aren\u2019t switched on for RallyDash yet: ask the admin.' : e.message);
  }
});
$('emailMfaOff').addEventListener('click', async () => {
  if (!confirm('Stop emailing sign-in codes?')) return;
  try { await emailMfa(false); } catch (e) { alert(e.message); }
});

$('mfaOff').addEventListener('click', async () => {
  if (!confirm('Switch off two-factor sign-in?')) return;
  try {
    await cognito('SetUserMFAPreference', { AccessToken: await RDAuth.accessToken(), SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false } });
    ME = await api('GET', '/me');
    showAccount();
  } catch (e) { alert(e.message); }
});

onForm('f-password', async (v, f) => {
  if (!strong(v.password)) throw new Error(friendly('InvalidPasswordException'));
  await cognito('ChangePassword', { AccessToken: await RDAuth.accessToken(), PreviousPassword: v.old, ProposedPassword: v.password });
  f.reset();
  say(f, 'Password changed.', true);
});

$('signoutAll').addEventListener('click', async () => {
  if (!confirm('Sign out on every device?')) return;
  try { await cognito('GlobalSignOut', { AccessToken: await RDAuth.accessToken() }); } catch (_) {}
  RDAuth.signOut();
});

// ------------------------------------------------------------------ admin
async function showAdmin() {
  if (!ME.admin) return go('cars');
  $('adminMfa').hidden = ME.mfa;
  $('adminArea').hidden = !ME.mfa;
  if (!ME.mfa) return;
  const [accts, custs, cars, codes, prices, apks] = await Promise.all([api('GET', '/admin/accounts'), api('GET', '/admin/customers'),
    api('GET', '/admin/cars'), api('GET', '/admin/codes'), api('GET', '/admin/prices'), api('GET', '/admin/apks')]);
  showPrices(prices.catalogue);
  showApks(apks);
  const byId = Object.fromEntries(accts.accounts.map(a => [a.sub, a]));
  const pill = st => el('span', { class: 'pill ' + ({ approved: 'good', pending: 'warn', suspended: 'bad' }[st] || '') }, st);
  const act = (label, path, body, ask, cls) => el('button', { type: 'button', class: cls || '', onclick: async () => {
    if (ask && !confirm(ask)) return;
    try { await api('POST', path, body); } catch (e) { alert(e.message); }
    showAdmin();
  } }, label);

  $('acctList').replaceChildren(...custs.customers.map(a => {
    const box = el('div', { class: 'detail', hidden: true });
    const more = el('button', { type: 'button', onclick: async () => {
      if (!box.hidden) { box.hidden = true; more.textContent = 'Details'; return; }
      more.textContent = 'Hide'; box.hidden = false; box.replaceChildren(el('p', { class: 'small' }, 'Loading\u2026'));
      await customerDetail(a.sub, box);
    } }, 'Details');
    const facts = [a.cars + (a.cars === 1 ? ' car' : ' cars') + (a.cars_off ? ' (' + a.cars_off + ' off)' : ''),
      a.codes ? a.codes + (a.codes === 1 ? ' code waiting' : ' codes waiting') : '', 'billing: ' + a.billing,
      a.created ? 'signed up ' + when(a.created) : 'made by the setup'].filter(Boolean).join(' \u00b7 ');
    return el('div', { class: 'item wrap' },
      el('div', {}, el('div', { class: 'name' }, a.email || a.sub, pill(a.status), a.you ? el('span', { class: 'pill' }, 'you') : null),
        el('div', { class: 'meta' }, facts)),
      el('div', { class: 'row' },
        !a.you && a.status !== 'approved' ? act('Approve', '/admin/accounts/approve', { sub: a.sub }, null, 'primary') : null,
        !a.you && a.status !== 'suspended' ? act('Suspend', '/admin/accounts/suspend', { sub: a.sub },
          'Suspend ' + a.email + '? They are signed out and can\u2019t sign in again until approved.', 'danger') : null,
        more),
      box);
  }));

  // all cars: names and owners only. Ownership isn't moved from here: a car's tracking follows its owner, so handing
  // a car to someone else would hand them its history.
  $('adminCarList').replaceChildren(...cars.cars.map(c => {
    const owner = c.owner && byId[c.owner] ? byId[c.owner].email : (c.owner ? 'unknown account' : 'no owner');
    return el('div', { class: 'item' },
      el('div', {}, el('div', { class: 'name' }, c.name, c.status === 'disabled' ? el('span', { class: 'pill bad' }, 'switched off') : null),
        el('div', { class: 'meta' }, owner + ' \u00b7 ' + c.vehicle_id)),
      el('div', { class: 'row' },
        c.status === 'disabled'
          ? act('Switch on', '/admin/cars/enable', { vehicle_id: c.vehicle_id })
          : act('Switch off', '/admin/cars/disable', { vehicle_id: c.vehicle_id },
            'Switch off ' + c.name + '? Its controller stops connecting to RallyDash until it is switched back on.', 'danger')));
  }));

  $('adminCodeList').replaceChildren(...(codes.codes.length ? codes.codes.map(c => el('div', { class: 'item' },
    el('div', {}, el('div', { class: 'name' }, c.vehicle_name),
      el('div', { class: 'meta' }, (c.owner && byId[c.owner] ? byId[c.owner].email : 'made by hand') + ' · until ' + when(c.expires))),
    act('Cancel', '/admin/codes/cancel', { code_id: c.code_id }, 'Cancel the code for ' + c.vehicle_name + '?', 'danger')))
    : [el('p', { class: 'empty' }, 'None.')]));
}

function size(b) {
  if (!b) return '0';
  const u = ['bytes', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return (i ? b.toFixed(b < 10 ? 1 : 0) : b) + ' ' + u[i];
}

function showPrices(cat) {
  $('priceList').replaceChildren(...cat.map(c => el('div', { class: 'item' },
    el('div', {}, el('div', { class: 'name' }, c.name), el('div', { class: 'meta' }, c.description)),
    el('label', { class: 'price-in' }, '\u00a3', el('input', { type: 'number', min: '0', max: '1000', step: '0.01', value: (c.pence / 100).toFixed(2),
      'data-svc': c.id }), el('small', {}, ' a month')))));
}
$('pricesSave').addEventListener('click', async () => {
  const prices = {};
  $$('#priceList input').forEach(i => { prices[i.dataset.svc] = Math.round(Number(i.value) * 100); });
  try { const r = await api('POST', '/admin/prices', { prices }); showPrices(r.catalogue); alert(r.message); } catch (e) { alert(e.message); }
});
$('renewNow').addEventListener('click', async () => {
  if (!confirm('Run the renewals that are due now? (They also run once a day by themselves.)')) return;
  try { alert((await api('POST', '/admin/billing/renew', {})).message); } catch (e) { alert(e.message); }
});
function showApks(a) {
  $('apkList').replaceChildren(...a.apps.map(x => {
    const file = el('input', { type: 'file', accept: '.apk,application/vnd.android.package-archive' });
    const ver = el('input', { type: 'text', placeholder: 'version, e.g. 2.5.0', maxlength: '20', class: 'ver' });
    const go = el('button', { type: 'button', class: 'primary', onclick: async () => {
      const f = file.files[0];
      if (!f) return alert('Choose the APK file first');
      if (!ver.value.trim()) return alert('Give its version, e.g. 2.5.0');
      go.disabled = true; go.textContent = 'Uploading\u2026';
      try {
        const u = await api('POST', '/admin/apks/upload', { app: x.app, version: ver.value.trim() });
        const r = await fetch(u.url, { method: 'PUT', body: f, headers: { 'Content-Type': 'application/vnd.android.package-archive' } });
        if (!r.ok) throw new Error('The upload was refused (' + r.status + ')');
        alert((await api('POST', '/admin/apks/done', { app: x.app, version: ver.value.trim() })).message);
        showApks(await api('GET', '/admin/apks'));
      } catch (e) { alert(e.message); go.disabled = false; go.textContent = 'Upload'; }
    } }, 'Upload');
    return el('div', { class: 'item wrap' },
      el('div', {}, el('div', { class: 'name' }, x.name), el('div', { class: 'meta' }, x.version
        ? 'Version ' + x.version + ' \u00b7 ' + ((x.size || 0) / 1048576).toFixed(1) + ' MB \u00b7 uploaded ' + when(x.uploaded) : 'Nothing uploaded yet')),
      el('div', { class: 'row' }, file, ver, go));
  }));
  if (!a.bucket) $('apkList').prepend(el('p', { class: 'small' }, 'No APK bucket yet: run the site step of deploy.ps1.'));
}

// "free (all services)", "3 active, 1 lapsed", "none": as on the customers list
function billLine(b) {
  if (!b) return 'none';
  if (b.free) return 'free (all services)';
  const n = { active: 0, lapsed: 0 };
  (b.subscriptions || []).forEach(x => { if (x.state === 'grace' || x.state === 'off') { if (x.renews) n.lapsed++; } else n.active++; });
  return Object.entries(n).filter(([, v]) => v).map(([k, v]) => v + ' ' + k).join(', ') || 'none';
}

// one customer: sign-in, cars with storage, codes, and the resets
async function customerDetail(sub, box) {
  let c;
  try { c = await api('POST', '/admin/customer', { sub }); } catch (e) { box.replaceChildren(el('p', { class: 'small' }, e.message)); return; }
  const again = () => customerDetail(sub, box);
  const doit = (label, path, body, ask, cls) => el('button', { type: 'button', class: cls || '', onclick: async () => {
    if (ask && !confirm(ask)) return;
    try { const r = await api('POST', path, body); alert(r.code ? 'Code for ' + r.vehicle_name + ': ' + r.code
      + '\n\nGive it to the customer: typed into the new or reset controller, it takes over this car and the old '
      + 'controller stops working. Valid until ' + when(r.expires) + '. It is also in their My cars.' : r.message); }
    catch (e) { alert(e.message); }
    again();
  } }, label);
  const row = box.closest('.item');
  const meta = row && row.querySelector(':scope > div > .meta');
  if (meta) meta.textContent = meta.textContent.replace(/billing: [^\u00b7]*/, 'billing: ' + billLine(c.billing) + ' ');
  const si = c.sign_in;
  const mfa = !si ? '' : (si.mfa.length ? si.mfa.map(m => m === 'EMAIL_OTP' ? 'email codes' : 'authenticator app').join(' and ') : 'off');
  const state = !si ? 'no sign-in' : ({ CONFIRMED: 'active', FORCE_CHANGE_PASSWORD: 'hasn\u2019t set a password yet',
    RESET_REQUIRED: 'password reset, waiting for them', UNCONFIRMED: 'email not confirmed' }[si.state] || si.state)
    + (si.enabled ? '' : ', sign-in disabled');
  box.replaceChildren(
    el('dl', { class: 'facts' },
      el('dt', {}, 'Sign-in'), el('dd', {}, state),
      el('dt', {}, 'Two-factor'), el('dd', {}, mfa || '\u2014'),
      el('dt', {}, 'Approved'), el('dd', {}, c.approved ? when(c.approved) + (c.approved_by ? ' by ' + c.approved_by : '') : '\u2014'),
      el('dt', {}, 'Public link'), el('dd', {}, c.public_link ? 'on' : 'off'),
      el('dt', {}, 'Billing'), el('dd', {}, billLine(c.billing)),
      el('dt', {}, 'Storage'), el('dd', {}, size(c.usage.bytes) + ' in ' + c.usage.files + (c.usage.files === 1 ? ' file' : ' files') + ' (the cars\u2019 logs, camera recordings and settings backups)')),
    c.you ? el('p', { class: 'small' }, 'Your own account: change it on the Account page.') : el('div', { class: 'row' },
      doit('Reset password', '/admin/customer/reset-password', { sub }, 'Reset ' + c.email + '\u2019s password? Their password stops '
        + 'working and they\u2019re signed out; their next sign-in emails them a code to choose a new one.'),
      doit('Reset two-factor', '/admin/customer/reset-mfa', { sub }, 'Switch off ' + c.email + '\u2019s two-factor sign-in '
        + '(for a lost phone)? They can switch it on again themselves.'),
      doit('Sign out everywhere', '/admin/customer/sign-out', { sub }, 'Sign ' + c.email + ' out on every device?')),
    el('h3', {}, 'Cars'),
    c.cars.length ? el('div', { class: 'list' }, ...c.cars.map(v => el('div', { class: 'item' },
      el('div', {}, el('div', { class: 'name' }, v.name, v.status === 'disabled' ? el('span', { class: 'pill bad' }, 'switched off') : null),
        el('div', { class: 'meta' }, [v.registered ? 'registered ' + when(v.registered) : 'not registered yet',
          'logs ' + size((v.usage.logs || {}).bytes),
          'recordings ' + size((v.usage.video || {}).bytes),
          'backups ' + size((v.usage.backups || {}).bytes), v.vehicle_id].filter(Boolean).join(' \u00b7 '))),
      el('div', { class: 'row' },
        doit('Replace controller', '/admin/cars/replace', { vehicle_id: v.vehicle_id }, 'Make a code for a new or reset '
          + 'controller for ' + v.name + '? Once it\u2019s used, the old controller stops working.'),
        v.status === 'disabled' ? doit('Switch on', '/admin/cars/enable', { vehicle_id: v.vehicle_id })
          : doit('Switch off', '/admin/cars/disable', { vehicle_id: v.vehicle_id }, 'Switch off ' + v.name
            + '? Its controller stops connecting to RallyDash until it is switched back on.', 'danger')))))
      : el('p', { class: 'empty' }, 'No cars.'),
    el('h3', {}, 'Services and billing'),
    (() => { const b = c.billing || { subscriptions: [], payments: [] };
      const st = { active: 'good', cancelled: 'warn', grace: 'bad', off: 'bad' };
      return el('div', {},
        b.free ? el('div', { class: 'banner good' }, el('b', {}, 'Free for all services'),
          ' since ' + when(b.free_changed) + (b.free_by ? ' (' + b.free_by + ')' : '') + ': every car has everything, nothing is charged.') : null,
        el('p', { class: 'small' }, (b.card ? 'Card: ' + b.card.brand + ' ····' + b.card.last4 + ' (expires ' + b.card.exp + '). ' : 'No card yet. ')
          + (b.billing_fail ? 'Their renewals are set to be declined (testing).' : '')),
        b.subscriptions.length ? el('div', { class: 'list' }, ...b.subscriptions.map(x => el('div', { class: 'item' },
          el('div', {}, el('div', { class: 'name' }, x.car + ': ' + x.name, el('span', { class: 'pill ' + (st[x.state] || '') }, x.state)),
            el('div', { class: 'meta' }, 'Paid until ' + day(x.paid_until) + (x.renews ? ', renews' : ', won’t renew')
              + (x.last_renewal_failed ? ' · last renewal failed' : '')))))) : el('p', { class: 'empty' }, 'No services.'),
        b.payments.length ? el('div', { class: 'list' }, ...b.payments.slice(0, 6).map(p => el('div', { class: 'item' },
          el('div', {}, el('div', { class: 'name' }, p.amount, el('span', { class: 'pill ' + (p.status === 'paid' ? 'good' : 'bad') }, p.status),
            el('span', { class: 'pill' }, p.kind)), el('div', { class: 'meta' }, when(p.at) + ' · ' + p.card))))) : null,
        c.you ? null : el('div', { class: 'row' },
          doit(b.free ? 'End free access' : 'Make free for all services', '/admin/billing/free', { sub, on: !b.free },
            b.free ? 'End free access for ' + c.email + '? Their cars then keep only what they pay for: anything else goes off once each car has stopped.'
              : 'Make every service free for ' + c.email + '? All their cars (and new ones) get everything, nothing is charged, and renewals are skipped.',
            b.free ? 'danger' : 'primary'),
          b.free ? null : doit(b.billing_fail ? 'Let renewals go through' : 'Make renewals fail (testing)',
          '/admin/billing/fail', { sub, on: !b.billing_fail }, b.billing_fail ? null : 'Decline this customer’s renewals until '
          + 'switched back? Their services then run into their grace days and stop. For trying out lapses.')));
    })(),
    el('h3', {}, 'Codes waiting'),
    c.codes.length ? el('div', { class: 'list' }, ...c.codes.map(x => el('div', { class: 'item' },
      el('div', {}, el('div', { class: 'name' }, x.vehicle_name), el('div', { class: 'meta' }, 'until ' + when(x.expires))),
      doit('Cancel', '/admin/codes/cancel', { code_id: x.code_id }, 'Cancel the code for ' + x.vehicle_name + '?', 'danger'))))
      : el('p', { class: 'empty' }, 'None.'));
}

// ------------------------------------------------------------------ start
RDAuth.init({ domain: CFG.authDomain, clientId: CFG.clientId, redirect: location.origin + '/', key: 'rd_account' })
  .then(ok => { SIGNED_IN = ok; route(); });
