const { createServer } = require('node:http');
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
  const content = name === null
    ? `<span class="status">Свободно</span>
       <form method="post" action="/walks">
         <input type="hidden" name="date" value="${date}">
         <input type="hidden" name="time" value="${time}">
         <label>ФИО <input name="name" required></label>
         <button>Записаться</button>
       </form>`
    : `<span class="status">Занято</span><p>${escapeHtml(name)}</p>`;
  return `<li class="${name === null ? 'available' : 'booked'}">
    <h3><time datetime="${time}">${time}</time></h3>
    ${content}
  </li>`;
}

function renderFeeding() {
  const feeding = readFeeding.get();
  const summary = feeding
    ? `<p>${escapeHtml(feeding.employee_name)} · <time datetime="${feeding.fed_at}">${feedingDateFormatter.format(new Date(feeding.fed_at))}</time> (МСК)</p>`
    : '<p>Кормление ещё не отмечали.</p>';
  return `<section class="feeding" aria-labelledby="feeding-title">
    <h2 id="feeding-title">Последнее кормление</h2>
    ${summary}
    <form method="post" action="/feedings">
      <label>ФИО <input name="name" required></label>
      <button>Отметить кормление</button>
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
    <style>
      body { font: 1rem/1.5 system-ui, sans-serif; color: #172326; margin: 0; }
      main { max-width: 44rem; margin: auto; padding: 1rem; }
      ul { display: grid; gap: .75rem; list-style: none; padding: 0; }
      li, .feeding { border: 1px solid #b8c9c7; border-radius: .6rem; padding: .8rem 1rem; }
      li h3, li p { margin: 0; overflow-wrap: anywhere; }
      .feeding h2 { margin: 0; }
      .feeding p { margin: .25rem 0; overflow-wrap: anywhere; }
      .available .status { color: #14614e; }
      .booked { background: #e9edef; }
      form { display: flex; flex-wrap: wrap; align-items: end; gap: .5rem; margin-top: .5rem; }
      label { display: grid; flex: 1 1 12rem; min-width: 0; }
      input, button { font: inherit; padding: .35rem .5rem; }
      input { min-width: 0; }
      [role="alert"] { background: #fcece8; color: #832f21; padding: .7rem; }
    </style>
  </head>
  <body>
    <main>
      <h1>Кто выгуливает Бориса</h1>
      <p><time datetime="${walkDate}">${displayDateFormatter.format(now)}</time></p>
      <h2>Прогулки сегодня</h2>
      ${message ? `<p role="alert">${escapeHtml(message)}</p>` : ''}
      <ul>
        ${slots.map((slot) => renderSlot(slot, walkDate)).join('\n        ')}
      </ul>
      ${renderFeeding()}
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
