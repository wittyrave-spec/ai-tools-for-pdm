const { createServer } = require('node:http');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const slotTimes = ['09:00', '11:00', '13:00', '15:00', '17:00'];
const dateFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Moscow',
  dateStyle: 'short',
});
const displayDateFormatter = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  dateStyle: 'long',
});
const feedingDateFormatter = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  dateStyle: 'short',
  timeStyle: 'short',
});

const dataDirectory = process.env.BORIS_DATA_DIR ?? __dirname;
const bannerImage = readFileSync(join(__dirname, 'boris-banner.jpg'));
const db = new DatabaseSync(join(dataDirectory, 'boris.sqlite'), { timeout: 5000 });
db.exec(`
  CREATE TABLE IF NOT EXISTS walk_slots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    walk_date TEXT NOT NULL,
    slot_time TEXT NOT NULL,
    booked_by TEXT,
    booked_at TEXT,
    UNIQUE (walk_date, slot_time),
    CHECK (
      (booked_by IS NULL AND booked_at IS NULL)
      OR
      (booked_by IS NOT NULL AND booked_at IS NOT NULL)
    )
  );

  CREATE TABLE IF NOT EXISTS feedings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_name TEXT NOT NULL,
    fed_at TEXT NOT NULL
  );
`);

const initializeSlots = db.prepare(`
  INSERT INTO walk_slots (walk_date, slot_time)
  VALUES ${slotTimes.map(() => '(?, ?)').join(', ')}
  ON CONFLICT (walk_date, slot_time) DO NOTHING
`);
const readSlots = db.prepare(`
  SELECT slot_time, booked_by FROM walk_slots WHERE walk_date = ? ORDER BY slot_time
`);
const bookSlot = db.prepare(`
  UPDATE walk_slots SET booked_by = ?, booked_at = ?
  WHERE walk_date = ? AND slot_time = ? AND booked_by IS NULL
`);
const readFeeding = db.prepare(`
  SELECT employee_name, fed_at FROM feedings ORDER BY id DESC LIMIT 1
`);
const addFeeding = db.prepare('INSERT INTO feedings (employee_name, fed_at) VALUES (?, ?)');

function escapeHtml(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function ensureSlots(date) {
  initializeSlots.run(...slotTimes.flatMap((time) => [date, time]));
}

function renderSlot({ slot_time: time, booked_by: name }, date) {
  const status = name === null ? 'Свободно' : 'Занято';
  const content = name === null
    ? `<form class="walk-form" method="post" action="/walks">
         <input type="hidden" name="date" value="${date}">
         <input type="hidden" name="time" value="${time}">
         <label>ФИО <input name="name" required></label>
         <button type="submit">Записаться</button>
       </form>`
    : `<p class="booked-name">${escapeHtml(name)}</p>`;
  return `<li class="${name === null ? 'available' : 'booked'}">
    <div class="slot-heading">
      <h3><time datetime="${time}">${time}</time></h3>
      <span class="status">${status}</span>
    </div>
    ${content}
  </li>`;
}

function renderFeeding() {
  const feeding = readFeeding.get();
  const summary = feeding
    ? `<p><strong>${escapeHtml(feeding.employee_name)}</strong>
         <time datetime="${feeding.fed_at}">${feedingDateFormatter.format(new Date(feeding.fed_at))} МСК</time></p>`
    : '<p>Кормление ещё не отмечали.</p>';
  return `<section class="feeding" aria-labelledby="feeding-title">
    <h2 id="feeding-title">Последнее кормление</h2>
    <div class="feeding-summary">${summary}</div>
    <form method="post" action="/feedings">
      <label>ФИО <input name="name" required></label>
      <button type="submit">Отметить кормление</button>
    </form>
  </section>`;
}

function renderPage(response, now, status = 200, message = '') {
  const walkDate = dateFormatter.format(now);
  ensureSlots(walkDate);
  const slots = readSlots.all(walkDate);

  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(`<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Кто выгуливает Бориса</title>
    <link rel="icon" href="data:,">
    <style>
      :root {
        --ink: #1d3127;
        --muted: #506159;
        --paper: #f6f5ee;
        --surface: #fffefa;
        --line: #dce1d7;
        --green: #24543b;
      }
      *, *::before { box-sizing: border-box; }
      body {
        margin: 0;
        background: var(--paper);
        color: var(--ink);
        font: 1rem/1.5 system-ui, sans-serif;
      }
      main { max-width: 75rem; margin: auto; padding: clamp(1rem, 3vw, 2.5rem); }
      h1, h2, h3, p { margin: 0; }
      .hero {
        display: grid;
        align-content: center;
        justify-items: start;
        gap: .85rem;
        min-height: 18rem;
        padding: clamp(1.6rem, 5vw, 4rem);
        border-radius: 1.75rem;
        color: #fffdf6;
        background: linear-gradient(90deg, #10271de8 0%, #10271d7a 45%, transparent 75%),
          #132c22 url('/boris-banner.jpg') center 43% / cover no-repeat;
      }
      .brand { color: #e5efb7; font-size: .85rem; font-weight: 750; letter-spacing: .12em; text-transform: uppercase; }
      h1 {
        font: 500 clamp(2.2rem, 5.3vw, 4.5rem)/.98 Georgia, serif;
        letter-spacing: -.055em;
      }
      .hero time { color: #f0eedf; font-size: .95rem; }
      .dashboard {
        display: grid;
        grid-template-columns: minmax(0, 2.25fr) minmax(15rem, 1fr);
        align-items: start;
        gap: clamp(1rem, 3vw, 2rem);
        margin-top: clamp(1.5rem, 4vw, 2.5rem);
      }
      h2 { font-size: clamp(1.25rem, 3vw, 1.7rem); line-height: 1.15; letter-spacing: -.035em; }
      .slots { display: grid; gap: .65rem; list-style: none; margin: 1rem 0 0; padding: 0; }
      .slots li, .feeding {
        border: 1px solid var(--line);
        border-radius: 1rem;
        background: var(--surface);
      }
      .slots li {
        display: grid;
        grid-template-columns: 6rem minmax(0, 1fr);
        align-items: center;
        gap: .9rem;
        padding: .85rem 1rem;
      }
      .slots .booked { background: #eeeee5; }
      .slot-heading { display: grid; gap: .2rem; justify-items: start; }
      .slot-heading h3 { font-size: 1.6rem; line-height: 1.05; letter-spacing: -.04em; font-variant-numeric: tabular-nums; }
      .status { padding: .16rem .55rem; border-radius: 2rem; font-weight: 700; font-size: .75rem; }
      .available .status { color: #235337; background: #e4efd7; }
      .booked .status { color: #5a452c; background: #ece0c9; }
      .booked-name, .feeding-summary { overflow-wrap: anywhere; }
      .booked-name { font-weight: 650; }
      form { display: grid; gap: .55rem; }
      .walk-form { grid-template-columns: minmax(0, 1fr) auto; align-items: end; }
      label { display: grid; gap: .25rem; min-width: 0; color: var(--muted); font-size: .8rem; font-weight: 700; }
      input:not([type="hidden"]), button {
        min-height: 2.75rem;
        min-width: 0;
        border-radius: .65rem;
        font: 600 .95rem/1.2 system-ui, sans-serif;
      }
      input:not([type="hidden"]) {
        width: 100%;
        border: 1px solid #aeb9ae;
        padding: .55rem .65rem;
        background: #fafbf7;
        color: var(--ink);
        font-size: 1rem;
      }
      button { padding: .6rem .9rem; border: 1px solid transparent; background: var(--green); color: white; cursor: pointer; }
      button:hover { background: #153c28; }
      input:focus-visible, button:focus-visible { outline: 2px solid #285c77; outline-offset: 3px; }
      .feeding { padding: 1.15rem; background: #f1f0e2; }
      .feeding h2 { font-size: 1.3rem; }
      .feeding-summary { margin: .85rem 0 1rem; border-bottom: 1px solid #d6dac9; padding-bottom: .85rem; color: var(--muted); }
      .feeding-summary strong { display: block; color: var(--ink); }
      .feeding-summary time { font-size: .87rem; }
      .feeding button { border-color: #9cae9c; background: #f7faf1; color: #214e36; }
      .feeding button:hover { background: #e3edda; }
      [role="alert"] { margin-top: .85rem; border-radius: .7rem; background: #fbe9e2; color: #7b2c1f; padding: .75rem 1rem; }
      @media (max-width: 46rem) {
        .hero {
          min-height: 14rem;
          border-radius: 1.25rem;
          background-image: linear-gradient(90deg, #10271df2, #10271dc4 35%, transparent 85%), url('/boris-banner.jpg');
        }
        .dashboard { grid-template-columns: minmax(0, 1fr); }
        .slots li { grid-template-columns: minmax(0, 1fr); gap: .6rem; }
        .slot-heading { grid-template-columns: auto 1fr; align-items: center; gap: .55rem; }
      }
      @media (max-width: 23rem) {
        .walk-form { grid-template-columns: minmax(0, 1fr); }
      }
    </style>
  </head>
  <body>
    <main>
      <header class="hero">
        <p class="brand">Догяндекс</p>
        <h1>Кто выгуливает<br>Бориса</h1>
        <time datetime="${walkDate}">${displayDateFormatter.format(now)}</time>
      </header>
      <div class="dashboard">
        <section aria-labelledby="walks-title">
          <h2 id="walks-title">Прогулки сегодня</h2>
          ${message ? `<p role="alert">${escapeHtml(message)}</p>` : ''}
          <ul class="slots" role="list">
            ${slots.map((slot) => renderSlot(slot, walkDate)).join('\n            ')}
          </ul>
        </section>
        ${renderFeeding()}
      </div>
    </main>
  </body>
</html>`);
}

async function submitForm(request, response) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 4096) {
      response.setHeader('Connection', 'close');
      return renderPage(response, new Date(), 413, 'Слишком длинное ФИО.');
    }
    chunks.push(chunk);
  }

  const fields = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  const name = fields.get('name')?.trim();
  const now = new Date();
  if (!name) {
    return renderPage(response, now, 400, 'Введите ФИО.');
  }

  if (request.url === '/feedings') {
    addFeeding.run(name, now.toISOString());
  } else {
    const time = fields.get('time');
    const date = dateFormatter.format(now);
    if (fields.get('date') !== date || !slotTimes.includes(time)) {
      return renderPage(response, now, 400, 'Выберите слот на сегодня.');
    }

    ensureSlots(date);
    const { changes } = bookSlot.run(name, now.toISOString(), date, time);
    if (changes === 0) {
      return renderPage(response, now, 409, `Слот на ${time} уже занят. Выберите другое время.`);
    }
  }

  response.writeHead(303, { Location: '/' });
  response.end();
}

const server = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/boris-banner.jpg') {
    response.writeHead(200, { 'Content-Type': 'image/jpeg' });
    return response.end(bannerImage);
  }
  if (request.method === 'GET' && request.url === '/') {
    return renderPage(response, new Date());
  }
  if (request.method === 'POST' && ['/walks', '/feedings'].includes(request.url)) {
    submitForm(request, response).catch((error) => {
      console.error(error);
      response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Не удалось сохранить данные. Попробуйте ещё раз.');
    });
    return;
  }
  response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end('Страница не найдена');
});

const port = Number(process.env.PORT ?? 4317);
const host = process.env.BORIS_HOST ?? '127.0.0.1';
server.listen(port, host, () => {
  console.log(`http://${host}:${server.address().port}`);
});
