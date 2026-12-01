(function () {
  'use strict';
  const passedCache = {};
  let overlay, box;

  function ensureModal() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.className = 'auth-overlay';
    overlay.hidden = true;
    box = document.createElement('div');
    box.className = 'auth-modal quiz-modal';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.hidden = true; });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') overlay.hidden = true; });
  }
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  async function api(path, body) {
    let r;
    try {
      r = await fetch('/api' + path, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'same-origin'
      });
    } catch (e) { throw new Error('Нет связи с сервером. Запустите сайт через файл «ЗАПУСТИТЬ_САЙТ.bat» (или командой node server.js) и откройте адрес http://127.0.0.1:3000 — не файл index.html напрямую.'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok && !data.maxAttempts) throw new Error(data.error || 'Ошибка сервера.');
    return data;
  }
  function frame(title) {
    box.textContent = '';
    const close = el('button', 'auth-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Закрыть');
    close.addEventListener('click', () => { overlay.hidden = true; });
    box.append(close, el('h2', '', title));
  }
  function message(text, cls) {
    const p = el('p', 'auth-message' + (cls ? ' ' + cls : ''), text);
    box.appendChild(p);
    return p;
  }

  async function load(task, done) {
    frame('Проверка перед заданием');
    message('Загрузка вопросов…');
    let data;
    try { data = await api('/quiz/' + encodeURIComponent(task)); }
    catch (e) { frame('Проверка перед заданием'); message(e.message, 'error'); return; }
    if (data.passed) { passedCache[task] = true; overlay.hidden = true; done(); return; }
    if (!data.questions || !data.questions.length) {
      frame('Попытки закончились');
      message('Вы использовали все ' + data.maxAttempts + ' попыток для этого задания.', 'error');
      return;
    }
    render(task, data, done);
  }

  function render(task, data, done) {
    frame('Проверка перед заданием');
    box.appendChild(el('p', 'quiz-attempt', 'Попытка ' + (data.attemptsUsed + 1) + ' из ' + data.maxAttempts + '. Ответьте правильно на все вопросы, чтобы открыть задание.'));
    const form = el('form', 'quiz-form');
    data.questions.forEach((q, qi) => {
      const fs = el('fieldset', 'quiz-q');
      fs.appendChild(el('legend', '', (qi + 1) + '. ' + q.text));
      q.options.forEach(o => {
        const label = el('label', 'quiz-opt');
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'q' + q.id;
        input.value = o.id;
        input.required = true;
        label.append(input, el('span', '', o.text));
        fs.appendChild(label);
      });
      form.appendChild(fs);
    });
    const submit = el('button', 'auth-submit', 'Проверить');
    submit.type = 'submit';
    form.appendChild(submit);
    const msg = el('p', 'auth-message');
    form.appendChild(msg);
    form.addEventListener('submit', async e => {
      e.preventDefault();
      submit.disabled = true;
      const answers = data.questions.map(q => ({ q: q.id, a: Number(form.querySelector('input[name="q' + q.id + '"]:checked').value) }));
      try {
        const res = await api('/quiz/' + encodeURIComponent(task) + '/answer', { answers });
        if (res.correct) {
          passedCache[task] = true;
          frame('Всё верно!');
          message('Задание открывается…');
          setTimeout(() => { overlay.hidden = true; done(); }, 600);
        } else {
          const right = res.results.filter(r => r.correct).length;
          frame('Не получилось');
          message('Правильных ответов: ' + right + ' из ' + res.results.length + '.', 'error');
          if (res.attemptsLeft > 0) {
            message('Осталось попыток: ' + res.attemptsLeft + '.');
            const retry = el('button', 'auth-submit', 'Попробовать снова');
            retry.type = 'button';
            retry.addEventListener('click', () => load(task, done));
            box.appendChild(retry);
          } else {
            message('Попытки закончились — задание недоступно.', 'error');
          }
        }
      } catch (err) { msg.textContent = err.message; msg.className = 'auth-message error'; submit.disabled = false; }
    });
    box.appendChild(form);
  }

  window.portfolioQuiz = {
    passed: task => !!passedCache[task],
    start(task, done) { ensureModal(); overlay.hidden = false; load(task, done); }
  };
})();
